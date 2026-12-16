-- Local-only application adapter for academic structure and student records.
-- Repository migration only. Requires local DB setting:
-- ALTER DATABASE postgres SET edunexa.local_import_guard = 'enabled';
-- Do not apply to a hosted Supabase project.
create table if not exists public.edunexa_local_import_mappings (
  batch_id uuid not null references public.edunexa_local_import_batches(id) on delete cascade,
  dataset text not null,
  source_key text not null,
  target_type text not null,
  target_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(batch_id,dataset,source_key)
);
alter table public.edunexa_local_import_mappings enable row level security;
revoke all on public.edunexa_local_import_mappings from public,anon,authenticated;

-- Cross-batch external identity registry. Prevents the same CSV code from
-- silently pointing to a second institutional row in a later package.
create table if not exists public.edunexa_local_import_entity_registry (
  institution_id uuid not null references public.institutions(id) on delete cascade,
  dataset text not null check(dataset in (
    'ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
    'materias_por_curso','periodos_calificacion_propuesta'
  )),
  source_key text not null,
  target_type text not null,
  target_id uuid not null,
  payload_sha256 text not null check(payload_sha256 ~ '^[0-9a-f]{64}
create or replace function public.edunexa_local_import_apply_dataset(
  p_batch_id uuid,
  p_dataset text,
  p_limit integer default 25,
  p_retry_failed boolean default false,
  p_retry_deferred boolean default false,
  p_after_row_id bigint default 0
) returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_payload jsonb;
  v_key text;
  v_target uuid;
  v_level uuid;
  v_course uuid;
  v_subject uuid;
  v_year uuid;
  v_campus uuid;
  v_division uuid;
  v_student uuid;
  v_existing uuid;
  v_count integer:=0;
  v_last_id bigint:=coalesce(p_after_row_id,0);
  v_applied integer:=0;
  v_deferred integer:=0;
  v_failed integer:=0;
  v_remaining integer:=0;
  v_state text;
  v_error text;
  v_grade integer;
  v_number text;
  v_external text;
  v_first text;
  v_last text;
  v_birth date;
  v_email text;
  v_shift text;
  v_division_key text;
  v_registry_target uuid;
  v_registry_hash text;
  v_has_enrollment boolean;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_dataset is null or p_limit is null or p_limit<1 or p_limit>100
    or p_dataset not in ('ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
      'materias_por_curso','periodos_calificacion_propuesta','alumnos') then
    raise exception using errcode='22023',message='invalid_local_import_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;

  update public.edunexa_local_import_batches set status='applying',updated_at=now()
    where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset
      and id>coalesce(p_after_row_id,0)
      and (state='pending' or (state='failed' and p_retry_failed) or (state='deferred' and p_retry_deferred))
    order by id limit p_limit
    for update
  loop
    v_count:=v_count+1;
    v_last_id:=v_row.id;
    v_payload:=v_row.payload;
    v_state:='applied'; v_error:=null; v_target:=null;
    begin
      if p_dataset='ciclos_lectivos' then
        v_key:=nullif(btrim(v_payload->>'academic_year'),'');
        if v_key is null or nullif(v_payload->>'starts_on','') is null or nullif(v_payload->>'ends_on','') is null
          or (v_payload->>'ends_on')::date <= (v_payload->>'starts_on')::date then
          raise exception using errcode='22023',message='invalid_academic_year_row';
        end if;
        select id into v_target from public.academic_years
          where institution_id=v_batch.institution_id and name=v_key;
        if v_target is null then
          insert into public.academic_years(institution_id,name,starts_on,ends_on,status)
          values(v_batch.institution_id,v_key,(v_payload->>'starts_on')::date,(v_payload->>'ends_on')::date,
            case when lower(btrim(coalesce(v_payload->>'status','')))='closed' then 'closed' when lower(btrim(coalesce(v_payload->>'status','')))='active' then 'active' else 'planned' end)
          returning id into v_target;
        elsif not exists(select 1 from public.academic_years where id=v_target
          and starts_on=(v_payload->>'starts_on')::date and ends_on=(v_payload->>'ends_on')::date) then
          raise exception using errcode='23505',message='academic_year_identity_conflict';
        end if;
      elsif p_dataset='sedes' then
        v_key:=upper(nullif(btrim(v_payload->>'campus_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 100 then
          raise exception using errcode='22023',message='invalid_campus_row';
        end if;
        select id into v_target from public.campuses
          where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          if lower(coalesce(v_payload->>'is_main','false')) in ('true','1','si','sí','yes') then
            update public.campuses set is_main=false where institution_id=v_batch.institution_id and is_main=true;
          end if;
          insert into public.campuses(institution_id,name,code,address,phone,is_main)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key,
            nullif(btrim(v_payload->>'address'),''),nullif(btrim(v_payload->>'phone'),''),
            lower(coalesce(v_payload->>'is_main','false')) in ('true','1','si','sí'))
          returning id into v_target;
        elsif not exists(select 1 from public.campuses where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='campus_code_name_conflict';
        end if;
      elsif p_dataset='niveles' then
        v_key:=upper(nullif(btrim(v_payload->>'level_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          raise exception using errcode='22023',message='invalid_education_level_row';
        end if;
        select id into v_target from public.education_levels
          where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          insert into public.education_levels(institution_id,name,code,sort_order)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key,
            greatest(1,coalesce(nullif(v_payload->>'sort_order','')::integer,1)))
          returning id into v_target;
        elsif not exists(select 1 from public.education_levels where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='education_level_code_name_conflict';
        end if;
      elsif p_dataset='cursos' then
        v_key:=nullif(btrim(v_payload->>'course_code'),'');
        select id into v_level from public.education_levels
          where institution_id=v_batch.institution_id and upper(code)=upper(coalesce(v_payload->>'level_code',''));
        v_grade:=nullif(v_payload->>'grade_number','')::integer;
        v_shift:=case lower(nullif(btrim(v_payload->>'shift'),''))
          when 'mañana' then 'morning' when 'manana' then 'morning' when 'morning' then 'morning'
          when 'tarde' then 'afternoon' when 'afternoon' then 'afternoon'
          when 'noche' then 'evening' when 'evening' then 'evening'
          when 'jornada completa' then 'full_day' when 'completa' then 'full_day' when 'full_day' then 'full_day'
          when 'otro' then 'other' when 'other' then 'other'
          else null end;
        if nullif(v_payload->>'shift','') is not null and v_shift is null then
          raise exception using errcode='22023',message='unsupported_course_shift';
        end if;
        if v_level is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          v_state:='deferred'; raise exception using errcode='P0001',message='course_level_dependency_missing';
        end if;
        select id into v_target from public.courses where institution_id=v_batch.institution_id
          and level_id=v_level and coalesce(grade_number,0)=coalesce(v_grade,0)
          and coalesce(shift,'')=coalesce(v_shift,'') and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.courses(institution_id,level_id,name,grade_number,shift)
          values(v_batch.institution_id,v_level,btrim(v_payload->>'name'),v_grade,v_shift)
          returning id into v_target;
        end if;
      elsif p_dataset='materias' then
        v_key:=upper(nullif(btrim(v_payload->>'subject_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          raise exception using errcode='22023',message='invalid_subject_row';
        end if;
        select id into v_target from public.subjects where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          insert into public.subjects(institution_id,name,code)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key) returning id into v_target;
        elsif not exists(select 1 from public.subjects where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='subject_code_name_conflict';
        end if;
      elsif p_dataset='divisiones' then
        if nullif(btrim(v_payload->>'division_code'),'') is null
          or nullif(btrim(v_payload->>'course_code'),'') is null
          or nullif(btrim(v_payload->>'academic_year'),'') is null
          or nullif(btrim(v_payload->>'name'),'') is null then
          raise exception using errcode='22023',message='invalid_division_contract';
        end if;
        select c.id into v_course from public.edunexa_local_import_mappings im
          join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
          join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
          where im.batch_id=p_batch_id and im.dataset='cursos'
            and im.source_key=upper(btrim(v_payload->>'course_code')) and im.target_type='cursos'
            and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
            and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''));
        if v_course is null then v_state:='deferred'; raise exception using errcode='P0001',message='division_course_code_or_reference_mismatch'; end if;
        select id into v_year from public.academic_years where institution_id=v_batch.institution_id and name=btrim(v_payload->>'academic_year');
        if v_year is null then v_state:='deferred'; raise exception using errcode='P0001',message='division_academic_year_dependency_missing'; end if;
        select id into v_campus from public.campuses where institution_id=v_batch.institution_id and upper(code)=upper(nullif(v_payload->>'campus_code',''));
        if nullif(v_payload->>'campus_code','') is not null and v_campus is null then
          v_state:='deferred'; raise exception using errcode='P0001',message='division_campus_dependency_missing';
        end if;
        select id into v_target from public.divisions where institution_id=v_batch.institution_id
          and course_id=v_course and academic_year_id=v_year and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.divisions(institution_id,course_id,academic_year_id,campus_id,name,capacity)
          values(v_batch.institution_id,v_course,v_year,v_campus,btrim(v_payload->>'name'),
            nullif(v_payload->>'capacity','')::integer) returning id into v_target;
        end if;
      elsif p_dataset='materias_por_curso' then
        select c.id into v_course from public.edunexa_local_import_mappings im
          join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
          join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
          where im.batch_id=p_batch_id and im.dataset='cursos'
            and im.source_key=btrim(v_payload->>'course_code') and im.target_type='cursos'
            and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
            and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''));
        select s.id into v_subject from public.edunexa_local_import_mappings im
          join public.subjects s on s.id=im.target_id and s.institution_id=v_batch.institution_id
          where im.batch_id=p_batch_id and im.dataset='materias'
            and im.source_key=upper(btrim(v_payload->>'subject_code')) and im.target_type='materias';
        if v_course is null or v_subject is null then
          v_state:='deferred'; raise exception using errcode='P0001',message='course_subject_dependency_missing';
        end if;
        insert into public.course_subjects(institution_id,course_id,subject_id,weekly_hours)
        values(v_batch.institution_id,v_course,v_subject,nullif(replace(btrim(v_payload->>'weekly_hours'),',','.'),'')::numeric)
        on conflict(institution_id,course_id,subject_id) do update set weekly_hours=excluded.weekly_hours
        returning id into v_target;
      elsif p_dataset='periodos_calificacion_propuesta' then
        select id into v_year from public.academic_years where institution_id=v_batch.institution_id and name=btrim(v_payload->>'academic_year');
        if v_year is null then v_state:='deferred'; raise exception using errcode='P0001',message='grading_period_year_dependency_missing'; end if;
        select id into v_target from public.grading_periods where institution_id=v_batch.institution_id
          and academic_year_id=v_year and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.grading_periods(institution_id,academic_year_id,name,starts_on,ends_on,sort_order)
          values(v_batch.institution_id,v_year,btrim(v_payload->>'name'),(v_payload->>'starts_on')::date,
            (v_payload->>'ends_on')::date,greatest(1,coalesce(nullif(v_payload->>'sort_order','')::integer,1)))
          returning id into v_target;
        end if;
      elsif p_dataset='alumnos' then
        v_external:=nullif(btrim(v_payload->>'external_id'),'');
        v_number:=nullif(btrim(v_payload->>'student_number'),'');
        v_first:=btrim(coalesce(v_payload->>'first_name',''));
        v_last:=btrim(coalesce(v_payload->>'last_name',''));
        v_birth:=nullif(v_payload->>'birth_date','')::date;
        v_email:=nullif(lower(btrim(v_payload->>'email')),'');
        if v_external is null or v_external like '%@%' or length(v_external)>128
          or length(v_first) not between 2 and 100 or length(v_last) not between 2 and 100
          or v_number is null or length(v_number)>40 then
          raise exception using errcode='22023',message='invalid_student_identity_row';
        end if;
        select id into v_existing from public.students where institution_id=v_batch.institution_id
          and lower(external_id)=lower(v_external);
        if v_existing is not null and exists(select 1 from public.students where institution_id=v_batch.institution_id
          and lower(student_number)=lower(v_number) and id<>v_existing) then
          raise exception using errcode='23505',message='student_number_owned_by_other_identity';
        end if;
        if v_existing is null then
          select id into v_existing from public.students where institution_id=v_batch.institution_id
            and lower(student_number)=lower(v_number);
          if v_existing is not null and exists(select 1 from public.students where id=v_existing
            and external_id is not null and lower(external_id) not in (lower(v_external),lower(student_number))) then
            raise exception using errcode='23505',message='student_external_identity_conflict';
          end if;
        end if;
        if v_existing is null then
          insert into public.students(institution_id,external_id,student_number,first_name,last_name,birth_date,email,status)
          values(v_batch.institution_id,v_external,v_number,v_first,v_last,v_birth,v_email,'active')
          returning id into v_student;
        else
          update public.students set external_id=v_external,student_number=v_number,first_name=v_first,
            last_name=v_last,birth_date=v_birth,email=v_email,updated_at=now()
          where id=v_existing and institution_id=v_batch.institution_id returning id into v_student;
        end if;
        v_target:=v_student;
        insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
        values(p_batch_id,'alumnos',v_row.source_key,'student',v_student)
        on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
        -- A student without enrollment fields is a valid standalone legajo.
        -- Enrollment is created only by the separate actor-audited stage.
        v_has_enrollment:=nullif(btrim(v_payload->>'course_level_code'),'') is not null
          or nullif(btrim(v_payload->>'course_grade_number'),'') is not null
          or nullif(btrim(v_payload->>'division_code'),'') is not null
          or nullif(btrim(v_payload->>'academic_year'),'') is not null;
        if not v_has_enrollment then
          v_state:='applied'; v_error:=null;
        elsif nullif(btrim(v_payload->>'course_level_code'),'') is null
          or nullif(btrim(v_payload->>'course_grade_number'),'') is null
          or nullif(btrim(v_payload->>'division_code'),'') is null
          or nullif(btrim(v_payload->>'academic_year'),'') is null then
          raise exception using errcode='22023',message='incomplete_student_enrollment_contract';
        else
          v_division:=null;
          if nullif(btrim(v_payload->>'course_code'),'') is not null then
            v_division_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_payload->>'course_code')),btrim(v_payload->>'academic_year'),upper(btrim(v_payload->>'division_code')))::text,'UTF8'),'sha256'),'hex');
            select d.id into v_division from public.edunexa_local_import_mappings im
              join public.divisions d on d.id=im.target_id and d.institution_id=v_batch.institution_id
              join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where im.batch_id=p_batch_id and im.dataset='divisiones'
                and im.source_key=v_division_key and im.target_type='divisiones'
                and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
                and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''));
          else
            select case when count(*)=1 then (array_agg(d.id))[1] else null end into v_division
              from public.divisions d
              join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
              where d.institution_id=v_batch.institution_id
                and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
                and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''))
                and lower(right(btrim(d.name),1))=lower(right(btrim(v_payload->>'division_code'),1))
                and ay.name=btrim(v_payload->>'academic_year');
          end if;
          if v_division is null then
            v_state:='deferred'; v_error:='student_division_dependency_missing_or_ambiguous';
          elsif exists(select 1 from public.enrollments e where e.institution_id=v_batch.institution_id
            and e.student_id=v_student and e.status='active' and e.ended_on is null and e.division_id=v_division) then
            v_state:='applied';
          elsif exists(select 1 from public.enrollments e where e.institution_id=v_batch.institution_id
            and e.student_id=v_student and e.status='active' and e.ended_on is null) then
            v_state:='deferred'; v_error:='active_enrollment_requires_review';
          else
            v_state:='deferred'; v_error:='enrollment_requires_membership_audit_actor';
          end if;
        end if;
      end if;

      if v_state='applied' then
        if p_dataset<>'alumnos' then
          insert into public.edunexa_local_import_entity_registry(
            institution_id,dataset,source_key,target_type,target_id,payload_sha256
          ) values(v_batch.institution_id,p_dataset,v_row.source_key,p_dataset,v_target,v_row.payload_sha256)
          on conflict(institution_id,dataset,source_key) do nothing;
          select target_id,payload_sha256 into v_registry_target,v_registry_hash
            from public.edunexa_local_import_entity_registry
            where institution_id=v_batch.institution_id and dataset=p_dataset and source_key=v_row.source_key;
          if v_registry_target is distinct from v_target or v_registry_hash is distinct from v_row.payload_sha256 then
            raise exception using errcode='23505',message='institutional_external_code_payload_conflict';
          end if;
        end if;
        insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
        values(p_batch_id,p_dataset,v_row.source_key,p_dataset,v_target)
        on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
        update public.edunexa_local_import_stage_rows set state='applied',error_code=null,updated_at=now()
          where id=v_row.id;
        v_applied:=v_applied+1;
      else
        update public.edunexa_local_import_stage_rows set state='deferred',error_code=coalesce(v_error,'dependency_or_enrollment_pending'),updated_at=now()
          where id=v_row.id;
        v_deferred:=v_deferred+1;
      end if;
    exception when others then
      if v_state='deferred' then
        update public.edunexa_local_import_stage_rows set state='deferred',error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now()
          where id=v_row.id;
        v_deferred:=v_deferred+1;
      else
        update public.edunexa_local_import_stage_rows set state='failed',error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now()
          where id=v_row.id;
        v_failed:=v_failed+1;
      end if;
    end;
  end loop;

  select count(*)::integer into v_remaining from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset and state='pending';
  update public.edunexa_local_import_batches b set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now()
    where b.id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last_id,
    'applied',v_applied,'deferred',v_deferred,'failed',v_failed,
    'pending_remaining',v_remaining);
end;
$function$;

revoke all on function public.edunexa_local_import_apply_dataset(uuid,text,integer,boolean,boolean,bigint)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_dataset(uuid,text,integer,boolean,boolean,bigint)
  to service_role;
grant all on public.edunexa_local_import_mappings to service_role;

-- All staging/apply/progress RPCs fail closed unless the database itself is explicitly
-- marked as the local EDUNEXA import target. Hosted projects do not receive this setting.
create or replace function public.edunexa_local_import_guard_check()
returns boolean language sql stable security definer set search_path=''
as $function$
  select coalesce(auth.role(),'')='service_role'
    and coalesce(current_setting('edunexa.local_import_guard',true),'')='enabled';
$function$;
revoke all on function public.edunexa_local_import_guard_check() from public,anon,authenticated;
grant execute on function public.edunexa_local_import_guard_check() to service_role;

),
  created_at timestamptz not null default now(),
  primary key(institution_id,dataset,source_key),
  unique(institution_id,dataset,target_id)
);
alter table public.edunexa_local_import_entity_registry enable row level security;
revoke all on public.edunexa_local_import_entity_registry from public,anon,authenticated;
grant all on public.edunexa_local_import_entity_registry to service_role;

create or replace function public.edunexa_local_import_apply_dataset(
  p_batch_id uuid,
  p_dataset text,
  p_limit integer default 25,
  p_retry_failed boolean default false,
  p_retry_deferred boolean default false,
  p_after_row_id bigint default 0
) returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_payload jsonb;
  v_key text;
  v_target uuid;
  v_level uuid;
  v_course uuid;
  v_subject uuid;
  v_year uuid;
  v_campus uuid;
  v_division uuid;
  v_student uuid;
  v_existing uuid;
  v_count integer:=0;
  v_last_id bigint:=coalesce(p_after_row_id,0);
  v_applied integer:=0;
  v_deferred integer:=0;
  v_failed integer:=0;
  v_remaining integer:=0;
  v_state text;
  v_error text;
  v_grade integer;
  v_number text;
  v_external text;
  v_first text;
  v_last text;
  v_birth date;
  v_email text;
  v_shift text;
  v_division_key text;
  v_has_enrollment boolean;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_dataset is null or p_limit is null or p_limit<1 or p_limit>100
    or p_dataset not in ('ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
      'materias_por_curso','periodos_calificacion_propuesta','alumnos') then
    raise exception using errcode='22023',message='invalid_local_import_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;

  update public.edunexa_local_import_batches set status='applying',updated_at=now()
    where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset
      and id>coalesce(p_after_row_id,0)
      and (state='pending' or (state='failed' and p_retry_failed) or (state='deferred' and p_retry_deferred))
    order by id limit p_limit
    for update
  loop
    v_count:=v_count+1;
    v_last_id:=v_row.id;
    v_payload:=v_row.payload;
    v_state:='applied'; v_error:=null; v_target:=null;
    begin
      if p_dataset='ciclos_lectivos' then
        v_key:=nullif(btrim(v_payload->>'academic_year'),'');
        if v_key is null or nullif(v_payload->>'starts_on','') is null or nullif(v_payload->>'ends_on','') is null
          or (v_payload->>'ends_on')::date <= (v_payload->>'starts_on')::date then
          raise exception using errcode='22023',message='invalid_academic_year_row';
        end if;
        select id into v_target from public.academic_years
          where institution_id=v_batch.institution_id and name=v_key;
        if v_target is null then
          insert into public.academic_years(institution_id,name,starts_on,ends_on,status)
          values(v_batch.institution_id,v_key,(v_payload->>'starts_on')::date,(v_payload->>'ends_on')::date,
            case when v_payload->>'status'='closed' then 'closed' when v_payload->>'status'='planned' then 'planned' else 'active' end)
          returning id into v_target;
        elsif not exists(select 1 from public.academic_years where id=v_target
          and starts_on=(v_payload->>'starts_on')::date and ends_on=(v_payload->>'ends_on')::date) then
          raise exception using errcode='23505',message='academic_year_identity_conflict';
        end if;
      elsif p_dataset='sedes' then
        v_key:=upper(nullif(btrim(v_payload->>'campus_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 100 then
          raise exception using errcode='22023',message='invalid_campus_row';
        end if;
        select id into v_target from public.campuses
          where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          if lower(coalesce(v_payload->>'is_main','false')) in ('true','1','si','sí') then
            update public.campuses set is_main=false where institution_id=v_batch.institution_id and is_main=true;
          end if;
          insert into public.campuses(institution_id,name,code,address,phone,is_main)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key,
            nullif(btrim(v_payload->>'address'),''),nullif(btrim(v_payload->>'phone'),''),
            lower(coalesce(v_payload->>'is_main','false')) in ('true','1','si','sí'))
          returning id into v_target;
        elsif not exists(select 1 from public.campuses where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='campus_code_name_conflict';
        end if;
      elsif p_dataset='niveles' then
        v_key:=upper(nullif(btrim(v_payload->>'level_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          raise exception using errcode='22023',message='invalid_education_level_row';
        end if;
        select id into v_target from public.education_levels
          where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          insert into public.education_levels(institution_id,name,code,sort_order)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key,
            greatest(1,coalesce(nullif(v_payload->>'sort_order','')::integer,1)))
          returning id into v_target;
        elsif not exists(select 1 from public.education_levels where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='education_level_code_name_conflict';
        end if;
      elsif p_dataset='cursos' then
        v_key:=nullif(btrim(v_payload->>'course_code'),'');
        select id into v_level from public.education_levels
          where institution_id=v_batch.institution_id and upper(code)=upper(coalesce(v_payload->>'level_code',''));
        v_grade:=nullif(v_payload->>'grade_number','')::integer;
        v_shift:=case lower(nullif(btrim(v_payload->>'shift'),''))
          when 'mañana' then 'morning' when 'manana' then 'morning' when 'morning' then 'morning'
          when 'tarde' then 'afternoon' when 'afternoon' then 'afternoon'
          when 'noche' then 'evening' when 'evening' then 'evening'
          when 'jornada completa' then 'full_day' when 'completa' then 'full_day' when 'full_day' then 'full_day'
          when 'otro' then 'other' when 'other' then 'other'
          else null end;
        if nullif(v_payload->>'shift','') is not null and v_shift is null then
          raise exception using errcode='22023',message='unsupported_course_shift';
        end if;
        if v_level is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          v_state:='deferred'; raise exception using errcode='P0001',message='course_level_dependency_missing';
        end if;
        select id into v_target from public.courses where institution_id=v_batch.institution_id
          and level_id=v_level and coalesce(grade_number,0)=coalesce(v_grade,0)
          and coalesce(shift,'')=coalesce(v_shift,'') and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.courses(institution_id,level_id,name,grade_number,shift)
          values(v_batch.institution_id,v_level,btrim(v_payload->>'name'),v_grade,v_shift)
          returning id into v_target;
        end if;
      elsif p_dataset='materias' then
        v_key:=upper(nullif(btrim(v_payload->>'subject_code'),''));
        if v_key is null or length(btrim(v_payload->>'name')) not between 2 and 80 then
          raise exception using errcode='22023',message='invalid_subject_row';
        end if;
        select id into v_target from public.subjects where institution_id=v_batch.institution_id and upper(code)=v_key;
        if v_target is null then
          insert into public.subjects(institution_id,name,code)
          values(v_batch.institution_id,btrim(v_payload->>'name'),v_key) returning id into v_target;
        elsif not exists(select 1 from public.subjects where id=v_target and lower(name)=lower(btrim(v_payload->>'name'))) then
          raise exception using errcode='23505',message='subject_code_name_conflict';
        end if;
      elsif p_dataset='divisiones' then
        if nullif(btrim(v_payload->>'division_code'),'') is null
          or nullif(btrim(v_payload->>'course_code'),'') is null
          or nullif(btrim(v_payload->>'academic_year'),'') is null
          or nullif(btrim(v_payload->>'name'),'') is null then
          raise exception using errcode='22023',message='invalid_division_contract';
        end if;
        select c.id into v_course from public.edunexa_local_import_mappings im
          join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
          join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
          where im.batch_id=p_batch_id and im.dataset='cursos'
            and im.source_key=upper(btrim(v_payload->>'course_code')) and im.target_type='cursos'
            and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
            and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''));
        if v_course is null then v_state:='deferred'; raise exception using errcode='P0001',message='division_course_code_or_reference_mismatch'; end if;
        select id into v_year from public.academic_years where institution_id=v_batch.institution_id and name=btrim(v_payload->>'academic_year');
        if v_year is null then v_state:='deferred'; raise exception using errcode='P0001',message='division_academic_year_dependency_missing'; end if;
        select id into v_campus from public.campuses where institution_id=v_batch.institution_id and upper(code)=upper(nullif(v_payload->>'campus_code',''));
        if nullif(v_payload->>'campus_code','') is not null and v_campus is null then
          v_state:='deferred'; raise exception using errcode='P0001',message='division_campus_dependency_missing';
        end if;
        select id into v_target from public.divisions where institution_id=v_batch.institution_id
          and course_id=v_course and academic_year_id=v_year and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.divisions(institution_id,course_id,academic_year_id,campus_id,name,capacity)
          values(v_batch.institution_id,v_course,v_year,v_campus,btrim(v_payload->>'name'),
            nullif(v_payload->>'capacity','')::integer) returning id into v_target;
        end if;
      elsif p_dataset='materias_por_curso' then
        select c.id into v_course from public.edunexa_local_import_mappings im
          join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
          join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
          where im.batch_id=p_batch_id and im.dataset='cursos'
            and im.source_key=btrim(v_payload->>'course_code') and im.target_type='cursos'
            and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
            and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''));
        select s.id into v_subject from public.edunexa_local_import_mappings im
          join public.subjects s on s.id=im.target_id and s.institution_id=v_batch.institution_id
          where im.batch_id=p_batch_id and im.dataset='materias'
            and im.source_key=upper(btrim(v_payload->>'subject_code')) and im.target_type='materias';
        if v_course is null or v_subject is null then
          v_state:='deferred'; raise exception using errcode='P0001',message='course_subject_dependency_missing';
        end if;
        insert into public.course_subjects(institution_id,course_id,subject_id,weekly_hours)
        values(v_batch.institution_id,v_course,v_subject,nullif(v_payload->>'weekly_hours','')::numeric)
        on conflict(institution_id,course_id,subject_id) do update set weekly_hours=excluded.weekly_hours
        returning id into v_target;
      elsif p_dataset='periodos_calificacion_propuesta' then
        select id into v_year from public.academic_years where institution_id=v_batch.institution_id and name=btrim(v_payload->>'academic_year');
        if v_year is null then v_state:='deferred'; raise exception using errcode='P0001',message='grading_period_year_dependency_missing'; end if;
        select id into v_target from public.grading_periods where institution_id=v_batch.institution_id
          and academic_year_id=v_year and lower(name)=lower(btrim(v_payload->>'name'));
        if v_target is null then
          insert into public.grading_periods(institution_id,academic_year_id,name,starts_on,ends_on,sort_order)
          values(v_batch.institution_id,v_year,btrim(v_payload->>'name'),(v_payload->>'starts_on')::date,
            (v_payload->>'ends_on')::date,greatest(1,coalesce(nullif(v_payload->>'sort_order','')::integer,1)))
          returning id into v_target;
        end if;
      elsif p_dataset='alumnos' then
        v_external:=nullif(btrim(v_payload->>'external_id'),'');
        v_number:=nullif(btrim(v_payload->>'student_number'),'');
        v_first:=btrim(coalesce(v_payload->>'first_name',''));
        v_last:=btrim(coalesce(v_payload->>'last_name',''));
        v_birth:=nullif(v_payload->>'birth_date','')::date;
        v_email:=nullif(lower(btrim(v_payload->>'email')),'');
        if v_external is null or v_external like '%@%' or length(v_external)>128
          or length(v_first) not between 2 and 100 or length(v_last) not between 2 and 100
          or v_number is null or length(v_number)>40 then
          raise exception using errcode='22023',message='invalid_student_identity_row';
        end if;
        select id into v_existing from public.students where institution_id=v_batch.institution_id
          and lower(external_id)=lower(v_external);
        if v_existing is not null and exists(select 1 from public.students where institution_id=v_batch.institution_id
          and lower(student_number)=lower(v_number) and id<>v_existing) then
          raise exception using errcode='23505',message='student_number_owned_by_other_identity';
        end if;
        if v_existing is null then
          select id into v_existing from public.students where institution_id=v_batch.institution_id
            and lower(student_number)=lower(v_number);
          if v_existing is not null and exists(select 1 from public.students where id=v_existing
            and external_id is not null and lower(external_id) not in (lower(v_external),lower(student_number))) then
            raise exception using errcode='23505',message='student_external_identity_conflict';
          end if;
        end if;
        if v_existing is null then
          insert into public.students(institution_id,external_id,student_number,first_name,last_name,birth_date,email,status)
          values(v_batch.institution_id,v_external,v_number,v_first,v_last,v_birth,v_email,'active')
          returning id into v_student;
        else
          update public.students set external_id=v_external,student_number=v_number,first_name=v_first,
            last_name=v_last,birth_date=v_birth,email=v_email,updated_at=now()
          where id=v_existing and institution_id=v_batch.institution_id returning id into v_student;
        end if;
        v_target:=v_student;
        insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
        values(p_batch_id,'alumnos',v_row.source_key,'student',v_student)
        on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
        -- A student without enrollment fields is a valid standalone legajo.
        -- Enrollment is created only by the separate actor-audited stage.
        v_has_enrollment:=nullif(btrim(v_payload->>'course_level_code'),'') is not null
          or nullif(btrim(v_payload->>'course_grade_number'),'') is not null
          or nullif(btrim(v_payload->>'division_code'),'') is not null
          or nullif(btrim(v_payload->>'academic_year'),'') is not null;
        if not v_has_enrollment then
          v_state:='applied'; v_error:=null;
        elsif nullif(btrim(v_payload->>'course_level_code'),'') is null
          or nullif(btrim(v_payload->>'course_grade_number'),'') is null
          or nullif(btrim(v_payload->>'division_code'),'') is null
          or nullif(btrim(v_payload->>'academic_year'),'') is null then
          raise exception using errcode='22023',message='incomplete_student_enrollment_contract';
        else
          v_division:=null;
          if nullif(btrim(v_payload->>'course_code'),'') is not null then
            v_division_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_payload->>'course_code')),btrim(v_payload->>'academic_year'),upper(btrim(v_payload->>'division_code')))::text,'UTF8'),'sha256'),'hex');
            select d.id into v_division from public.edunexa_local_import_mappings im
              join public.divisions d on d.id=im.target_id and d.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='divisiones'
                and im.source_key=v_division_key and im.target_type='divisiones';
          else
            select case when count(*)=1 then (array_agg(d.id))[1] else null end into v_division
              from public.divisions d
              join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
              where d.institution_id=v_batch.institution_id
                and c.grade_number=nullif(v_payload->>'course_grade_number','')::integer
                and upper(el.code)=upper(coalesce(v_payload->>'course_level_code',''))
                and lower(right(btrim(d.name),1))=lower(right(btrim(v_payload->>'division_code'),1))
                and ay.name=btrim(v_payload->>'academic_year');
          end if;
          if v_division is null then
            v_state:='deferred'; v_error:='student_division_dependency_missing_or_ambiguous';
          elsif exists(select 1 from public.enrollments e where e.institution_id=v_batch.institution_id
            and e.student_id=v_student and e.status='active' and e.ended_on is null and e.division_id=v_division) then
            v_state:='applied';
          elsif exists(select 1 from public.enrollments e where e.institution_id=v_batch.institution_id
            and e.student_id=v_student and e.status='active' and e.ended_on is null) then
            v_state:='deferred'; v_error:='active_enrollment_requires_review';
          else
            v_state:='deferred'; v_error:='enrollment_requires_membership_audit_actor';
          end if;
        end if;
      end if;

      if v_state='applied' then
        insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
        values(p_batch_id,p_dataset,v_row.source_key,p_dataset,v_target)
        on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
        update public.edunexa_local_import_stage_rows set state='applied',error_code=null,updated_at=now()
          where id=v_row.id;
        v_applied:=v_applied+1;
      else
        update public.edunexa_local_import_stage_rows set state='deferred',error_code=coalesce(v_error,'dependency_or_enrollment_pending'),updated_at=now()
          where id=v_row.id;
        v_deferred:=v_deferred+1;
      end if;
    exception when others then
      if v_state='deferred' then
        update public.edunexa_local_import_stage_rows set state='deferred',error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now()
          where id=v_row.id;
        v_deferred:=v_deferred+1;
      else
        update public.edunexa_local_import_stage_rows set state='failed',error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now()
          where id=v_row.id;
        v_failed:=v_failed+1;
      end if;
    end;
  end loop;

  select count(*)::integer into v_remaining from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset and state='pending';
  update public.edunexa_local_import_batches b set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now()
    where b.id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last_id,
    'applied',v_applied,'deferred',v_deferred,'failed',v_failed,
    'pending_remaining',v_remaining);
end;
$function$;

revoke all on function public.edunexa_local_import_apply_dataset(uuid,text,integer,boolean,boolean,bigint)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_dataset(uuid,text,integer,boolean,boolean,bigint)
  to service_role;
grant all on public.edunexa_local_import_mappings to service_role;

-- All staging/apply/progress RPCs fail closed unless the database itself is explicitly
-- marked as the local EDUNEXA import target. Hosted projects do not receive this setting.
create or replace function public.edunexa_local_import_guard_check()
returns boolean language sql stable security definer set search_path=''
as $function$
  select coalesce(auth.role(),'')='service_role'
    and coalesce(current_setting('edunexa.local_import_guard',true),'')='enabled';
$function$;
revoke all on function public.edunexa_local_import_guard_check() from public,anon,authenticated;
grant execute on function public.edunexa_local_import_guard_check() to service_role;


-- Local-only audited continuation for enrollments and identity-dependent import stages.
-- Never apply to hosted Supabase. Every RPC requires service_role plus the DB-local guard.
create table if not exists public.edunexa_local_import_auth_mappings (
  batch_id uuid not null references public.edunexa_local_import_batches(id) on delete cascade,
  dataset text not null check(dataset in ('personal_institucional','tutores')),
  source_key text not null,
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  registered_at timestamptz not null default now(),
  primary key(batch_id,dataset,source_key),
  unique(batch_id,dataset,auth_user_id)
);
alter table public.edunexa_local_import_auth_mappings enable row level security;
revoke all on public.edunexa_local_import_auth_mappings from public,anon,authenticated;
grant all on public.edunexa_local_import_auth_mappings to service_role;

create or replace function public.edunexa_local_import_register_auth_identity(
  p_batch_id uuid,p_dataset text,p_external_id text,p_auth_user_id uuid
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare v_batch public.edunexa_local_import_batches%rowtype; v_email text; v_slug text; v_key text; v_existing uuid;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_dataset not in ('personal_institucional','tutores') or nullif(btrim(p_external_id),'') is null
    or p_auth_user_id is null then
    raise exception using errcode='22023',message='invalid_auth_identity_mapping';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;
  v_key:=upper(btrim(p_external_id));
  select i.slug into v_slug from public.institutions i where i.id=v_batch.institution_id;
  select lower(u.email::text) into v_email from auth.users u
    where u.id=p_auth_user_id
      and coalesce(u.raw_app_meta_data->>'edunexa_synthetic','')='true'
      and u.raw_app_meta_data->>'synthetic_institution_slug'=v_slug
      and coalesce(u.raw_app_meta_data->>'platform_role','')<>'superadmin';
  if v_email is null or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.]test
  if exists(select 1 from public.memberships m where m.user_id=p_auth_user_id
    and m.institution_id<>v_batch.institution_id) then
    raise exception using errcode='23505',message='auth_identity_already_belongs_to_another_institution';
  end if;
  select auth_user_id into v_existing from public.edunexa_local_import_auth_mappings
    where batch_id=p_batch_id and dataset=p_dataset and source_key=v_key;
  if v_existing is not null and v_existing<>p_auth_user_id then
    raise exception using errcode='23505',message='auth_identity_mapping_conflict';
  end if;
  insert into public.edunexa_local_import_auth_mappings(batch_id,dataset,source_key,auth_user_id)
  values(p_batch_id,p_dataset,v_key,p_auth_user_id)
  on conflict(batch_id,dataset,source_key) do nothing;
  return jsonb_build_object('ok',true,'dataset',p_dataset,'source_key',v_key,'registered',true);
end;
$function$;
revoke all on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) to service_role;

create or replace function public.edunexa_local_import_apply_enrollments(
  p_batch_id uuid,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_year_start date;
  v_year_end date;
  v_year_status text;
  v_effective date;
  v_enrollment_id uuid;
  v_division_key text;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_enrollment_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='students.manage'
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_with_students_manage_required';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset='alumnos' and id>coalesce(p_after_row_id,0)
      and (state='deferred' and p_retry_deferred or state='failed' and p_retry_failed)
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null;
    begin
      select target_id into v_student_id from public.edunexa_local_import_mappings
        where batch_id=p_batch_id and dataset='alumnos' and source_key=v_row.source_key
          and target_type in ('alumnos','student');
      if v_student_id is null then raise exception using errcode='P0002',message='student_identity_mapping_missing'; end if;

      v_division_id:=null; v_year_start:=null; v_year_end:=null; v_year_status:=null;
      if nullif(btrim(v_row.payload->>'course_code'),'') is not null then
        v_division_key:=encode(extensions.digest(convert_to(
          jsonb_build_array(upper(btrim(v_row.payload->>'course_code')),btrim(v_row.payload->>'academic_year'),upper(btrim(v_row.payload->>'division_code')))::text,'UTF8'),'sha256'),'hex');
        select d.id,ay.starts_on,ay.ends_on,ay.status
          into v_division_id,v_year_start,v_year_end,v_year_status
          from public.edunexa_local_import_mappings im
          join public.divisions d on d.id=im.target_id and d.institution_id=v_batch.institution_id
          join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
          join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
          join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
          where im.batch_id=p_batch_id and im.dataset='divisiones'
            and im.source_key=v_division_key and im.target_type='divisiones'
            and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer
            and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''));
      else
        select case when count(*)=1 then (array_agg(d.id))[1] else null end,
          min(ay.starts_on),max(ay.ends_on),min(ay.status)
        into v_division_id,v_year_start,v_year_end,v_year_status
        from public.divisions d
        join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
        join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
        join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
        where d.institution_id=v_batch.institution_id
          and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer
          and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
          and lower(right(btrim(d.name),1))=lower(right(btrim(v_row.payload->>'division_code'),1))
          and ay.name=btrim(v_row.payload->>'academic_year');
      end if;
      if v_division_id is null then
        v_state:='deferred'; v_error:='student_division_dependency_missing';
      else
        v_effective:=coalesce(nullif(v_row.payload->>'enrolled_on','')::date,v_year_start);
        if v_year_status='closed' or v_effective is null or v_effective>current_date
          or (v_year_start is not null and v_effective<v_year_start)
          or (v_year_end is not null and v_effective>v_year_end) then
          v_state:='deferred'; v_error:='enrollment_date_or_academic_year_not_available';
        else
          select id into v_enrollment_id from public.enrollments
            where institution_id=v_batch.institution_id and student_id=v_student_id
              and status='active' and ended_on is null;
          if v_enrollment_id is not null then
            if exists(select 1 from public.enrollments where id=v_enrollment_id and division_id=v_division_id) then
              null; -- Already enrolled in the exact target: idempotent success.
            else
              v_state:='deferred'; v_error:='active_enrollment_in_different_division_requires_review';
            end if;
          else
            perform private.assert_division_available_for_enrollment(v_batch.institution_id,v_division_id,v_effective);
            insert into public.enrollments(institution_id,student_id,division_id,enrolled_on,status,ended_on)
            values(v_batch.institution_id,v_student_id,v_division_id,v_effective,'active',null)
            returning id into v_enrollment_id;
            insert into public.enrollment_events(
              institution_id,student_id,enrollment_id,actor_membership_id,event_type,
              effective_on,to_division_id,reason
            ) values (
              v_batch.institution_id,v_student_id,v_enrollment_id,p_actor_membership_id,'enrolled',
              v_effective,v_division_id,left('Importación EDUNEXA aprobada: '||btrim(p_approval_reason),500)
            );
          end if;
          if v_state='applied' then
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,'alumnos_enrollments',v_row.source_key,'enrollment',v_enrollment_id)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1; else v_deferred:=v_deferred+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'dataset','alumnos_enrollments','processed',v_count,
    'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) to service_role;

create or replace function public.edunexa_local_import_apply_identity_dataset(
  p_batch_id uuid,p_dataset text,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_user_id uuid;
  v_membership_id uuid;
  v_guardian_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
  v_course_id uuid;
  v_subject_id uuid;
  v_division_key text;
  v_course_subject_key text;
  v_existing_assignment_starts date;
  v_existing_assignment_ends date;
  v_role_key text;
  v_director_subprofile text;
  v_existing_subprofile text;
  v_assignment_type text;
  v_key text;
  v_existing uuid;
  v_target uuid;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
  v_permission text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or p_dataset is null or p_dataset not in ('personal_institucional','tutores','vinculos_tutor_alumno','asignaciones_personal_propuesta')
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_identity_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;

  v_permission:=case
    when p_dataset='vinculos_tutor_alumno' then 'students.manage'
    when p_dataset='asignaciones_personal_propuesta' then 'institution.manage'
    else 'memberships.manage' end;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key=v_permission
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_permission_required';
  end if;
  if p_dataset='asignaciones_personal_propuesta' and not exists(
    select 1 from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='memberships.manage') then
    raise exception using errcode='42501',message='actor_memberships_manage_required_for_staff_assignments';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset and id>coalesce(p_after_row_id,0)
      and (state='pending' or (state='deferred' and p_retry_deferred) or (state='failed' and p_retry_failed))
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null; v_target:=null;
    v_user_id:=null; v_membership_id:=null; v_guardian_id:=null; v_student_id:=null;
    v_division_id:=null; v_course_subject_id:=null; v_course_id:=null; v_subject_id:=null;
    v_role_key:=null; v_director_subprofile:=null; v_existing_subprofile:=null;
    v_assignment_type:=null; v_existing:=null; v_key:=null; v_division_key:=null; v_course_subject_key:=null;
    begin
      if p_dataset in ('personal_institucional','tutores') then
        select au.id into v_user_id from public.edunexa_local_import_auth_mappings am
          join auth.users au on au.id=am.auth_user_id
          join public.institutions i on i.id=v_batch.institution_id
          where am.batch_id=p_batch_id and am.dataset=p_dataset and am.source_key=v_row.source_key
            and coalesce(au.raw_app_meta_data->>'edunexa_synthetic','')='true'
            and au.raw_app_meta_data->>'synthetic_institution_slug'=i.slug
            and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
            and lower(au.email::text)=lower(v_row.payload->>'email')
            and lower(au.email::text) ~ '^[^[:space:]@]+@[^[:space:]@]+[.]test
        if v_user_id is null then v_state:='deferred'; v_error:='local_auth_identity_mapping_missing';
        else
          if p_dataset='tutores' then v_role_key:='guardian';
          else
            v_role_key:=lower(nullif(btrim(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol')),''));
            v_director_subprofile:=lower(nullif(btrim(v_row.payload->>'director_subprofile'),''));
            v_director_subprofile:=case v_director_subprofile
              when 'director de proyectos' then 'director_proyectos'
              when 'director de deportes' then 'director_deportes'
              when 'representante legal' then 'representante_legal'
              else v_director_subprofile end;
            v_role_key:=case v_role_key
              when 'docente' then 'teacher' when 'preceptor' then 'prefect'
              when 'directivo' then 'director' when 'administrativo' then 'administrative'
              when 'administrador' then 'institution_admin'
              when 'administrador_institucional' then 'institution_admin'
              when 'administrador institucional' then 'institution_admin'
              when 'rector' then 'director' when 'vicerrector' then 'director'
              when 'secretary' then 'director' when 'secretaria' then 'director'
              when 'director_proyectos' then 'director' when 'director de proyectos' then 'director'
              when 'director_deportes' then 'director' when 'director de deportes' then 'director'
              when 'representante_legal' then 'director' when 'representante legal' then 'director' when 'pedagoga' then 'director'
              else v_role_key end;
            if v_director_subprofile is null then
              v_director_subprofile:=case lower(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol',''))
                when 'rector' then 'rector' when 'vicerrector' then 'vicerrector'
                when 'secretary' then 'secretaria' when 'secretaria' then 'secretaria'
                when 'director_proyectos' then 'director_proyectos' when 'director de proyectos' then 'director_proyectos'
                when 'director_deportes' then 'director_deportes' when 'director de deportes' then 'director_deportes'
                when 'representante_legal' then 'representante_legal' when 'representante legal' then 'representante_legal'
                when 'pedagoga' then 'pedagoga'
                else null end;
            end if;
          end if;
          if v_role_key is null or v_role_key not in ('teacher','prefect','director','administrative','institution_admin') then
            v_state:='failed'; v_error:='unsupported_or_missing_institution_role_key';
          elsif v_role_key<>'director' and v_director_subprofile is not null then
            v_state:='failed'; v_error:='director_subprofile_requires_director_role';
          else
            select id into v_existing from public.memberships
              where institution_id=v_batch.institution_id and user_id=v_user_id;
            if exists(select 1 from public.memberships where user_id=v_user_id
              and institution_id<>v_batch.institution_id) then
              v_state:='failed'; v_error:='auth_user_has_membership_in_another_institution';
            else
              if v_existing is null then
                if v_role_key='director' and v_director_subprofile is not null
                  and v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  raise exception using errcode='22023',message='invalid_director_subprofile';
                end if;
                insert into public.memberships(institution_id,user_id,status,director_subprofile)
                values(v_batch.institution_id,v_user_id,'active',
                  case when v_role_key='director' then v_director_subprofile else null end)
                returning id into v_membership_id;
              else
                v_membership_id:=v_existing;
                if not exists(select 1 from public.memberships where id=v_existing and status='active') then
                  v_state:='deferred'; v_error:='existing_membership_not_active_requires_review';
                end if;
              end if;
              if v_state='applied' and v_role_key='director' and v_director_subprofile is not null then
                if v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  v_state:='failed'; v_error:='invalid_director_subprofile';
                else
                  select director_subprofile into v_existing_subprofile from public.memberships
                    where id=v_membership_id and institution_id=v_batch.institution_id;
                  if v_existing_subprofile is not null and v_existing_subprofile<>v_director_subprofile then
                    v_state:='failed'; v_error:='director_subprofile_conflict';
                  else
                    update public.memberships set director_subprofile=coalesce(director_subprofile,v_director_subprofile)
                      where id=v_membership_id and institution_id=v_batch.institution_id;
                  end if;
                end if;
              end if;
              if v_state='applied' then
                if not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
                  where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id and r.key=v_role_key) then
                  select id into v_existing from public.roles where key=v_role_key;
                  if v_existing is null then raise exception using errcode='23503',message='institution_role_not_found'; end if;
                  insert into public.membership_roles(membership_id,institution_id,role_id)
                  values(v_membership_id,v_batch.institution_id,v_existing);
                end if;
                if p_dataset='tutores' then
                  insert into public.guardians(institution_id,membership_id,relationship_label,receives_notifications)
                  values(v_batch.institution_id,v_membership_id,
                    nullif(btrim(v_row.payload->>'relationship_label'),''),false)
                  on conflict(institution_id,membership_id) do nothing;
                  select id into v_guardian_id from public.guardians
                    where institution_id=v_batch.institution_id and membership_id=v_membership_id;
                  v_target:=v_guardian_id;
                else v_target:=v_membership_id; end if;
                insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
                values(p_batch_id,p_dataset,v_row.source_key,
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target)
                on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
                insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
                values(v_batch.institution_id,v_actor_user_id,'institution.local_import.identity_approved',
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target::text,
                  jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                    'role_key',v_role_key,'synthetic_local',true,'approval_reason',btrim(p_approval_reason)));
              end if;
            end if;
          end if;
        end if;
      elsif p_dataset='vinculos_tutor_alumno' then
        select target_id into v_student_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='alumnos' and source_key=upper(btrim(v_row.payload->>'student_external_id'))
            and target_type in ('alumnos','student');
        select target_id into v_guardian_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='tutores' and source_key=upper(btrim(v_row.payload->>'guardian_external_id'))
            and target_type='guardian';
        if v_student_id is null or v_guardian_id is null then
          v_state:='deferred'; v_error:='student_or_guardian_mapping_missing';
        elsif not exists(select 1 from public.students st
          where st.id=v_student_id and st.institution_id=v_batch.institution_id and st.status='active')
          or not exists(select 1 from public.guardians g
            join public.memberships m on m.id=g.membership_id and m.institution_id=g.institution_id
            where g.id=v_guardian_id and g.institution_id=v_batch.institution_id and m.status='active') then
          v_state:='deferred'; v_error:='student_or_guardian_not_active_in_institution';
        else
          if not exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id) then
            insert into public.student_guardians(institution_id,student_id,guardian_id,is_primary,
              can_view_grades,can_view_attendance,can_authorize)
            values(v_batch.institution_id,v_student_id,v_guardian_id,
              lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes'));
          elsif exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id
              and (is_primary is distinct from (lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'))
                or can_view_grades is distinct from (lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'))
                or can_view_attendance is distinct from (lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'))
                or can_authorize is distinct from (lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes')))) then
            raise exception using errcode='23505',message='existing_student_guardian_link_conflict';
          end if;
          v_target:=v_student_id;
          insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
          values(p_batch_id,p_dataset,v_row.source_key,'student_guardian',v_target)
          on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
          values(v_batch.institution_id,v_actor_user_id,'institution.local_import.guardian_link_approved',
            'student_guardian',v_student_id::text||':'||v_guardian_id::text,
            jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
              'approval_reason',btrim(p_approval_reason)));
        end if;
      elsif p_dataset='asignaciones_personal_propuesta' then
        v_course_id:=null; v_division_id:=null; v_course_subject_id:=null;
        select target_id into v_membership_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='personal_institucional' and source_key=upper(btrim(v_row.payload->>'staff_external_id'))
            and target_type='membership';
        v_assignment_type:=lower(nullif(btrim(v_row.payload->>'assignment_type'),''));
        v_assignment_type:=case v_assignment_type
          when 'docente' then 'teacher' when 'preceptor' then 'prefect'
          when 'directivo' then 'director' when 'administrativo' then 'administrative'
          else v_assignment_type end;
        if v_membership_id is null then v_state:='deferred'; v_error:='staff_membership_mapping_missing';
        elsif not exists(select 1 from public.memberships m
          where m.id=v_membership_id and m.institution_id=v_batch.institution_id and m.status='active') then
          v_state:='deferred'; v_error:='staff_membership_not_active';
        elsif v_assignment_type is null or v_assignment_type not in ('teacher','prefect','director','administrative') then
          v_state:='failed'; v_error:='unsupported_staff_assignment_type';
        else
          v_course_id:=null;
          if nullif(btrim(v_row.payload->>'course_code'),'') is not null then
            select c.id into v_course_id from public.edunexa_local_import_mappings im
              join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where im.batch_id=p_batch_id and im.dataset='cursos'
                and im.source_key=upper(btrim(v_row.payload->>'course_code')) and im.target_type='cursos'
                and (nullif(v_row.payload->>'course_level_code','') is null or upper(el.code)=upper(v_row.payload->>'course_level_code'))
                and (nullif(v_row.payload->>'course_grade_number','') is null or c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer);
          else
            select case when count(*)=1 then (array_agg(c.id))[1] else null end into v_course_id
              from public.courses c
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where c.institution_id=v_batch.institution_id
                and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
                and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer;
          end if;
          if nullif(btrim(v_row.payload->>'division_code'),'') is not null and v_course_id is not null then
            v_division_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_row.payload->>'course_code')),btrim(v_row.payload->>'academic_year'),upper(btrim(v_row.payload->>'division_code')))::text,'UTF8'),'sha256'),'hex');
            select d.id into v_division_id from public.edunexa_local_import_mappings im
              join public.divisions d on d.id=im.target_id and d.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='divisiones'
                and im.source_key=v_division_key and im.target_type='divisiones' and d.course_id=v_course_id;
          end if;
          if nullif(btrim(v_row.payload->>'subject_code'),'') is not null and v_course_id is not null then
            v_course_subject_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_row.payload->>'course_code')),upper(btrim(v_row.payload->>'subject_code')))::text,'UTF8'),'sha256'),'hex');
            select cs.id into v_course_subject_id from public.edunexa_local_import_mappings im
              join public.course_subjects cs on cs.id=im.target_id and cs.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='materias_por_curso'
                and im.source_key=v_course_subject_key and im.target_type='materias_por_curso'
                and cs.course_id=v_course_id;
          end if;
          if ((nullif(v_row.payload->>'course_code','') is not null or nullif(v_row.payload->>'course_grade_number','') is not null)
                and v_course_id is null)
            or (nullif(v_row.payload->>'division_code','') is not null and v_division_id is null)
            or (nullif(v_row.payload->>'subject_code','') is not null and v_course_subject_id is null) then
            v_state:='deferred'; v_error:='staff_assignment_academic_target_missing';
          elsif (v_assignment_type='teacher' and v_division_id is null and v_course_subject_id is null)
            or (v_assignment_type='prefect' and (v_division_id is null or v_course_subject_id is not null))
            or (v_assignment_type in ('director','administrative') and v_course_subject_id is not null) then
            v_state:='failed'; v_error:='staff_assignment_target_incompatible_with_role';
          elsif not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
            where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id
              and r.key=v_assignment_type) then
            v_state:='failed'; v_error:='staff_membership_role_mismatch';
          elsif nullif(v_row.payload->>'ends_on','') is not null
            and (nullif(v_row.payload->>'ends_on','')::date < coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date)) then
            v_state:='failed'; v_error:='staff_assignment_end_before_start';
          else
            select id,starts_on,ends_on into v_target,v_existing_assignment_starts,v_existing_assignment_ends
              from public.staff_assignments
              where institution_id=v_batch.institution_id and membership_id=v_membership_id
                and assignment_type=v_assignment_type and division_id is not distinct from v_division_id
                and course_subject_id is not distinct from v_course_subject_id
              order by created_at desc limit 1;
            if v_target is null then
              insert into public.staff_assignments(institution_id,membership_id,assignment_type,
                division_id,course_subject_id,starts_on,ends_on)
              values(v_batch.institution_id,v_membership_id,v_assignment_type,v_division_id,v_course_subject_id,
                coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date),
                nullif(v_row.payload->>'ends_on','')::date)
              returning id into v_target;
            elsif v_existing_assignment_starts is distinct from coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date)
              or v_existing_assignment_ends is distinct from nullif(v_row.payload->>'ends_on','')::date then
              v_state:='failed'; v_error:='existing_staff_assignment_date_conflict';
            end if;
            if v_state='applied' then
              insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
              values(p_batch_id,p_dataset,v_row.source_key,'staff_assignment',v_target)
              on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
              insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
              values(v_batch.institution_id,v_actor_user_id,'institution.local_import.staff_assignment_approved',
                'staff_assignment',v_target::text,
                jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                  'assignment_type',v_assignment_type,'approval_reason',btrim(p_approval_reason)));
            end if;
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1;
      elsif v_state='deferred' then v_deferred:=v_deferred+1;
      else v_failed:=v_failed+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) to service_role;

 then
    raise exception using errcode='42501',message='auth_identity_not_verified_synthetic_test_user';
  end if;
  if not exists(select 1 from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset=p_dataset and s.source_key=v_key
      and lower(s.payload->>'email')=v_email) then
    raise exception using errcode='23503',message='auth_identity_source_row_or_email_mismatch';
  end if;
  if exists(select 1 from public.memberships m where m.user_id=p_auth_user_id
    and m.institution_id<>v_batch.institution_id) then
    raise exception using errcode='23505',message='auth_identity_already_belongs_to_another_institution';
  end if;
  select auth_user_id into v_existing from public.edunexa_local_import_auth_mappings
    where batch_id=p_batch_id and dataset=p_dataset and source_key=v_key;
  if v_existing is not null and v_existing<>p_auth_user_id then
    raise exception using errcode='23505',message='auth_identity_mapping_conflict';
  end if;
  insert into public.edunexa_local_import_auth_mappings(batch_id,dataset,source_key,auth_user_id)
  values(p_batch_id,p_dataset,v_key,p_auth_user_id)
  on conflict(batch_id,dataset,source_key) do nothing;
  return jsonb_build_object('ok',true,'dataset',p_dataset,'source_key',v_key,'registered',true);
end;
$function$;
revoke all on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) to service_role;

create or replace function public.edunexa_local_import_apply_enrollments(
  p_batch_id uuid,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_year_start date;
  v_year_end date;
  v_year_status text;
  v_effective date;
  v_enrollment_id uuid;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_enrollment_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='students.manage'
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_with_students_manage_required';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset='alumnos' and id>coalesce(p_after_row_id,0)
      and (state='deferred' and p_retry_deferred or state='failed' and p_retry_failed)
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null;
    begin
      select target_id into v_student_id from public.edunexa_local_import_mappings
        where batch_id=p_batch_id and dataset='alumnos' and source_key=v_row.source_key
          and target_type in ('alumnos','student');
      if v_student_id is null then raise exception using errcode='P0002',message='student_identity_mapping_missing'; end if;

      select case when count(*)=1 then (array_agg(d.id))[1] else null end,
        min(ay.starts_on),max(ay.ends_on),min(ay.status)
      into v_division_id,v_year_start,v_year_end,v_year_status
      from public.divisions d
      join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
      join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
      join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
      where d.institution_id=v_batch.institution_id
        and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer
        and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
        and lower(d.name)=lower(right(btrim(v_row.payload->>'division_code'),1))
        and ay.name=btrim(v_row.payload->>'academic_year');
      if v_division_id is null then
        v_state:='deferred'; v_error:='student_division_dependency_missing';
      else
        v_effective:=coalesce(nullif(v_row.payload->>'enrolled_on','')::date,v_year_start);
        if v_year_status='closed' or v_effective is null or v_effective>current_date
          or (v_year_start is not null and v_effective<v_year_start)
          or (v_year_end is not null and v_effective>v_year_end) then
          v_state:='deferred'; v_error:='enrollment_date_or_academic_year_not_available';
        else
          select id into v_enrollment_id from public.enrollments
            where institution_id=v_batch.institution_id and student_id=v_student_id
              and status='active' and ended_on is null;
          if v_enrollment_id is not null then
            if exists(select 1 from public.enrollments where id=v_enrollment_id and division_id=v_division_id) then
              null; -- Already enrolled in the exact target: idempotent success.
            else
              v_state:='deferred'; v_error:='active_enrollment_in_different_division_requires_review';
            end if;
          else
            perform private.assert_division_available_for_enrollment(v_batch.institution_id,v_division_id,v_effective);
            insert into public.enrollments(institution_id,student_id,division_id,enrolled_on,status,ended_on)
            values(v_batch.institution_id,v_student_id,v_division_id,v_effective,'active',null)
            returning id into v_enrollment_id;
            insert into public.enrollment_events(
              institution_id,student_id,enrollment_id,actor_membership_id,event_type,
              effective_on,to_division_id,reason
            ) values (
              v_batch.institution_id,v_student_id,v_enrollment_id,p_actor_membership_id,'enrolled',
              v_effective,v_division_id,left('Importación EDUNEXA aprobada: '||btrim(p_approval_reason),500)
            );
          end if;
          if v_state='applied' then
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,'alumnos_enrollments',v_row.source_key,'enrollment',v_enrollment_id)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1; else v_deferred:=v_deferred+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'dataset','alumnos_enrollments','processed',v_count,
    'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) to service_role;

create or replace function public.edunexa_local_import_apply_identity_dataset(
  p_batch_id uuid,p_dataset text,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_user_id uuid;
  v_membership_id uuid;
  v_guardian_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
  v_course_id uuid;
  v_subject_id uuid;
  v_role_key text;
  v_director_subprofile text;
  v_existing_subprofile text;
  v_assignment_type text;
  v_key text;
  v_existing uuid;
  v_target uuid;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
  v_permission text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or p_dataset is null or p_dataset not in ('personal_institucional','tutores','vinculos_tutor_alumno','asignaciones_personal_propuesta')
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_identity_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;

  v_permission:=case
    when p_dataset='vinculos_tutor_alumno' then 'students.manage'
    when p_dataset='asignaciones_personal_propuesta' then 'institution.manage'
    else 'memberships.manage' end;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key=v_permission
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_permission_required';
  end if;
  if p_dataset='asignaciones_personal_propuesta' and not exists(
    select 1 from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='memberships.manage') then
    raise exception using errcode='42501',message='actor_memberships_manage_required_for_staff_assignments';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset and id>coalesce(p_after_row_id,0)
      and (state='pending' or (state='deferred' and p_retry_deferred) or (state='failed' and p_retry_failed))
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null; v_target:=null;
    begin
      if p_dataset in ('personal_institucional','tutores') then
        select auth_user_id into v_user_id from public.edunexa_local_import_auth_mappings
          where batch_id=p_batch_id and dataset=p_dataset and source_key=v_row.source_key;
        if v_user_id is null then v_state:='deferred'; v_error:='local_auth_identity_mapping_missing';
        else
          if p_dataset='tutores' then v_role_key:='guardian';
          else
            v_role_key:=lower(nullif(btrim(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol')),''));
            v_director_subprofile:=lower(nullif(btrim(v_row.payload->>'director_subprofile'),''));
            v_role_key:=case v_role_key
              when 'docente' then 'teacher' when 'preceptor' then 'prefect'
              when 'directivo' then 'director' when 'administrativo' then 'administrative'
              when 'administrador' then 'institution_admin'
              when 'rector' then 'director' when 'vicerrector' then 'director'
              when 'secretary' then 'director' when 'secretaria' then 'director'
              when 'director_proyectos' then 'director' when 'director_deportes' then 'director'
              when 'representante_legal' then 'director' when 'pedagoga' then 'director'
              else v_role_key end;
            if v_director_subprofile is null then
              v_director_subprofile:=case lower(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol',''))
                when 'rector' then 'rector' when 'vicerrector' then 'vicerrector'
                when 'secretary' then 'secretaria' when 'secretaria' then 'secretaria'
                when 'director_proyectos' then 'director_proyectos' when 'director_deportes' then 'director_deportes'
                when 'representante_legal' then 'representante_legal' when 'pedagoga' then 'pedagoga'
                else null end;
            end if;
          end if;
          if v_role_key is null or v_role_key not in ('teacher','prefect','director','administrative','institution_admin','guardian') then
            v_state:='failed'; v_error:='unsupported_or_missing_institution_role_key';
          else
            select id into v_existing from public.memberships
              where institution_id=v_batch.institution_id and user_id=v_user_id;
            if exists(select 1 from public.memberships where user_id=v_user_id
              and institution_id<>v_batch.institution_id) then
              v_state:='failed'; v_error:='auth_user_has_membership_in_another_institution';
            else
              if v_existing is null then
                if v_role_key='director' and v_director_subprofile is not null
                  and v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  raise exception using errcode='22023',message='invalid_director_subprofile';
                end if;
                insert into public.memberships(institution_id,user_id,status,director_subprofile)
                values(v_batch.institution_id,v_user_id,'active',
                  case when v_role_key='director' then v_director_subprofile else null end)
                returning id into v_membership_id;
              else
                v_membership_id:=v_existing;
                if not exists(select 1 from public.memberships where id=v_existing and status='active') then
                  v_state:='deferred'; v_error:='existing_membership_not_active_requires_review';
                end if;
              end if;
              if v_state='applied' and v_role_key='director' and v_director_subprofile is not null then
                if v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  v_state:='failed'; v_error:='invalid_director_subprofile';
                else
                  select director_subprofile into v_existing_subprofile from public.memberships
                    where id=v_membership_id and institution_id=v_batch.institution_id;
                  if v_existing_subprofile is not null and v_existing_subprofile<>v_director_subprofile then
                    v_state:='failed'; v_error:='director_subprofile_conflict';
                  else
                    update public.memberships set director_subprofile=coalesce(director_subprofile,v_director_subprofile)
                      where id=v_membership_id and institution_id=v_batch.institution_id;
                  end if;
                end if;
              end if;
              if v_state='applied' then
                if not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
                  where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id and r.key=v_role_key) then
                  select id into v_existing from public.roles where key=v_role_key;
                  if v_existing is null then raise exception using errcode='23503',message='institution_role_not_found'; end if;
                  insert into public.membership_roles(membership_id,institution_id,role_id)
                  values(v_membership_id,v_batch.institution_id,v_existing);
                end if;
                if p_dataset='tutores' then
                  insert into public.guardians(institution_id,membership_id,relationship_label,receives_notifications)
                  values(v_batch.institution_id,v_membership_id,
                    nullif(btrim(v_row.payload->>'relationship_label'),''),false)
                  on conflict(institution_id,membership_id) do nothing;
                  select id into v_guardian_id from public.guardians
                    where institution_id=v_batch.institution_id and membership_id=v_membership_id;
                  v_target:=v_guardian_id;
                else v_target:=v_membership_id; end if;
                insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
                values(p_batch_id,p_dataset,v_row.source_key,
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target)
                on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
                insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
                values(v_batch.institution_id,v_actor_user_id,'institution.local_import.identity_approved',
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target::text,
                  jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                    'role_key',v_role_key,'synthetic_local',true,'approval_reason',btrim(p_approval_reason)));
              end if;
            end if;
          end if;
        end if;
      elsif p_dataset='vinculos_tutor_alumno' then
        select target_id into v_student_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='alumnos' and source_key=upper(btrim(v_row.payload->>'student_external_id'))
            and target_type in ('alumnos','student');
        select target_id into v_guardian_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='tutores' and source_key=upper(btrim(v_row.payload->>'guardian_external_id'))
            and target_type='guardian';
        if v_student_id is null or v_guardian_id is null then
          v_state:='deferred'; v_error:='student_or_guardian_mapping_missing';
        else
          if not exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id) then
            insert into public.student_guardians(institution_id,student_id,guardian_id,is_primary,
              can_view_grades,can_view_attendance,can_authorize)
            values(v_batch.institution_id,v_student_id,v_guardian_id,
              lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes'));
          elsif exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id
              and (is_primary is distinct from (lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'))
                or can_view_grades is distinct from (lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'))
                or can_view_attendance is distinct from (lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'))
                or can_authorize is distinct from (lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes')))) then
            raise exception using errcode='23505',message='existing_student_guardian_link_conflict';
          end if;
          v_target:=v_student_id;
          insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
          values(p_batch_id,p_dataset,v_row.source_key,'student_guardian',v_target)
          on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
          values(v_batch.institution_id,v_actor_user_id,'institution.local_import.guardian_link_approved',
            'student_guardian',v_student_id::text||':'||v_guardian_id::text,
            jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
              'approval_reason',btrim(p_approval_reason)));
        end if;
      elsif p_dataset='asignaciones_personal_propuesta' then
        v_course_id:=null; v_division_id:=null; v_course_subject_id:=null;
        select target_id into v_membership_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='personal_institucional' and source_key=upper(btrim(v_row.payload->>'staff_external_id'))
            and target_type='membership';
        v_assignment_type:=lower(nullif(btrim(v_row.payload->>'assignment_type'),''));
        v_assignment_type:=case v_assignment_type
          when 'docente' then 'teacher' when 'preceptor' then 'prefect'
          when 'directivo' then 'director' when 'administrativo' then 'administrative'
          else v_assignment_type end;
        if v_membership_id is null then v_state:='deferred'; v_error:='staff_membership_mapping_missing';
        elsif v_assignment_type is null or v_assignment_type not in ('teacher','prefect','director','administrative') then
          v_state:='failed'; v_error:='unsupported_staff_assignment_type';
        else
          v_course_id:=null;
          if nullif(btrim(v_row.payload->>'course_code'),'') is not null then
            select c.id into v_course_id from public.edunexa_local_import_mappings im
              join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='cursos'
                and im.source_key=upper(btrim(v_row.payload->>'course_code')) and im.target_type='cursos';
          else
            select case when count(*)=1 then (array_agg(c.id))[1] else null end into v_course_id
              from public.courses c
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where c.institution_id=v_batch.institution_id
                and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
                and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer;
          end if;
          if nullif(btrim(v_row.payload->>'division_code'),'') is not null and v_course_id is not null then
            select case when count(*)=1 then (array_agg(d.id))[1] else null end into v_division_id
              from public.divisions d
              join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
              where d.institution_id=v_batch.institution_id and d.course_id=v_course_id
                and ay.name=btrim(v_row.payload->>'academic_year')
                and lower(d.name)=lower(right(btrim(v_row.payload->>'division_code'),1));
          end if;
          if nullif(btrim(v_row.payload->>'subject_code'),'') is not null and v_course_id is not null then
            select cs.id into v_course_subject_id from public.course_subjects cs
              join public.subjects s on s.id=cs.subject_id and s.institution_id=cs.institution_id
              where cs.institution_id=v_batch.institution_id and cs.course_id=v_course_id
                and upper(s.code)=upper(v_row.payload->>'subject_code');
          end if;
          if ((nullif(v_row.payload->>'course_code','') is not null or nullif(v_row.payload->>'course_grade_number','') is not null)
                and v_course_id is null)
            or (nullif(v_row.payload->>'division_code','') is not null and v_division_id is null)
            or (nullif(v_row.payload->>'subject_code','') is not null and v_course_subject_id is null) then
            v_state:='deferred'; v_error:='staff_assignment_academic_target_missing';
          elsif (v_assignment_type='teacher' and v_division_id is null and v_course_subject_id is null)
            or (v_assignment_type='prefect' and (v_division_id is null or v_course_subject_id is not null))
            or (v_assignment_type in ('director','administrative') and v_course_subject_id is not null) then
            v_state:='failed'; v_error:='staff_assignment_target_incompatible_with_role';
          elsif not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
            where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id
              and r.key=v_assignment_type) then
            v_state:='failed'; v_error:='staff_membership_role_mismatch';
          else
            select id into v_target from public.staff_assignments
              where institution_id=v_batch.institution_id and membership_id=v_membership_id
                and assignment_type=v_assignment_type and division_id is not distinct from v_division_id
                and course_subject_id is not distinct from v_course_subject_id
                and ends_on is null;
            if v_target is null then
              insert into public.staff_assignments(institution_id,membership_id,assignment_type,
                division_id,course_subject_id,starts_on,ends_on)
              values(v_batch.institution_id,v_membership_id,v_assignment_type,v_division_id,v_course_subject_id,
                coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date),
                nullif(v_row.payload->>'ends_on','')::date)
              returning id into v_target;
            end if;
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,p_dataset,v_row.source_key,'staff_assignment',v_target)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
            insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
            values(v_batch.institution_id,v_actor_user_id,'institution.local_import.staff_assignment_approved',
              'staff_assignment',v_target::text,
              jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                'assignment_type',v_assignment_type,'approval_reason',btrim(p_approval_reason)));
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1;
      elsif v_state='deferred' then v_deferred:=v_deferred+1;
      else v_failed:=v_failed+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) to service_role;

;
        if v_user_id is null then v_state:='deferred'; v_error:='local_auth_identity_mapping_missing';
        else
          if p_dataset='tutores' then v_role_key:='guardian';
          else
            v_role_key:=lower(nullif(btrim(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol')),''));
            v_director_subprofile:=lower(nullif(btrim(v_row.payload->>'director_subprofile'),''));
            v_role_key:=case v_role_key
              when 'docente' then 'teacher' when 'preceptor' then 'prefect'
              when 'directivo' then 'director' when 'administrativo' then 'administrative'
              when 'administrador' then 'institution_admin'
              when 'rector' then 'director' when 'vicerrector' then 'director'
              when 'secretary' then 'director' when 'secretaria' then 'director'
              when 'director_proyectos' then 'director' when 'director de proyectos' then 'director'
              when 'director_deportes' then 'director' when 'director de deportes' then 'director'
              when 'representante_legal' then 'director' when 'representante legal' then 'director' when 'pedagoga' then 'director'
              else v_role_key end;
            if v_director_subprofile is null then
              v_director_subprofile:=case lower(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol',''))
                when 'rector' then 'rector' when 'vicerrector' then 'vicerrector'
                when 'secretary' then 'secretaria' when 'secretaria' then 'secretaria'
                when 'director_proyectos' then 'director_proyectos' when 'director de proyectos' then 'director_proyectos'
                when 'director_deportes' then 'director_deportes' when 'director de deportes' then 'director_deportes'
                when 'representante_legal' then 'representante_legal' when 'representante legal' then 'representante_legal'
                when 'pedagoga' then 'pedagoga'
                else null end;
            end if;
          end if;
          if v_role_key is null or v_role_key not in ('teacher','prefect','director','administrative','institution_admin') then
            v_state:='failed'; v_error:='unsupported_or_missing_institution_role_key';
          elsif v_role_key<>'director' and v_director_subprofile is not null then
            v_state:='failed'; v_error:='director_subprofile_requires_director_role';
          else
            select id into v_existing from public.memberships
              where institution_id=v_batch.institution_id and user_id=v_user_id;
            if exists(select 1 from public.memberships where user_id=v_user_id
              and institution_id<>v_batch.institution_id) then
              v_state:='failed'; v_error:='auth_user_has_membership_in_another_institution';
            else
              if v_existing is null then
                if v_role_key='director' and v_director_subprofile is not null
                  and v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  raise exception using errcode='22023',message='invalid_director_subprofile';
                end if;
                insert into public.memberships(institution_id,user_id,status,director_subprofile)
                values(v_batch.institution_id,v_user_id,'active',
                  case when v_role_key='director' then v_director_subprofile else null end)
                returning id into v_membership_id;
              else
                v_membership_id:=v_existing;
                if not exists(select 1 from public.memberships where id=v_existing and status='active') then
                  v_state:='deferred'; v_error:='existing_membership_not_active_requires_review';
                end if;
              end if;
              if v_state='applied' and v_role_key='director' and v_director_subprofile is not null then
                if v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  v_state:='failed'; v_error:='invalid_director_subprofile';
                else
                  select director_subprofile into v_existing_subprofile from public.memberships
                    where id=v_membership_id and institution_id=v_batch.institution_id;
                  if v_existing_subprofile is not null and v_existing_subprofile<>v_director_subprofile then
                    v_state:='failed'; v_error:='director_subprofile_conflict';
                  else
                    update public.memberships set director_subprofile=coalesce(director_subprofile,v_director_subprofile)
                      where id=v_membership_id and institution_id=v_batch.institution_id;
                  end if;
                end if;
              end if;
              if v_state='applied' then
                if not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
                  where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id and r.key=v_role_key) then
                  select id into v_existing from public.roles where key=v_role_key;
                  if v_existing is null then raise exception using errcode='23503',message='institution_role_not_found'; end if;
                  insert into public.membership_roles(membership_id,institution_id,role_id)
                  values(v_membership_id,v_batch.institution_id,v_existing);
                end if;
                if p_dataset='tutores' then
                  insert into public.guardians(institution_id,membership_id,relationship_label,receives_notifications)
                  values(v_batch.institution_id,v_membership_id,
                    nullif(btrim(v_row.payload->>'relationship_label'),''),false)
                  on conflict(institution_id,membership_id) do nothing;
                  select id into v_guardian_id from public.guardians
                    where institution_id=v_batch.institution_id and membership_id=v_membership_id;
                  v_target:=v_guardian_id;
                else v_target:=v_membership_id; end if;
                insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
                values(p_batch_id,p_dataset,v_row.source_key,
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target)
                on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
                insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
                values(v_batch.institution_id,v_actor_user_id,'institution.local_import.identity_approved',
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target::text,
                  jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                    'role_key',v_role_key,'synthetic_local',true,'approval_reason',btrim(p_approval_reason)));
              end if;
            end if;
          end if;
        end if;
      elsif p_dataset='vinculos_tutor_alumno' then
        select target_id into v_student_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='alumnos' and source_key=upper(btrim(v_row.payload->>'student_external_id'))
            and target_type in ('alumnos','student');
        select target_id into v_guardian_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='tutores' and source_key=upper(btrim(v_row.payload->>'guardian_external_id'))
            and target_type='guardian';
        if v_student_id is null or v_guardian_id is null then
          v_state:='deferred'; v_error:='student_or_guardian_mapping_missing';
        else
          if not exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id) then
            insert into public.student_guardians(institution_id,student_id,guardian_id,is_primary,
              can_view_grades,can_view_attendance,can_authorize)
            values(v_batch.institution_id,v_student_id,v_guardian_id,
              lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes'));
          elsif exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id
              and (is_primary is distinct from (lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'))
                or can_view_grades is distinct from (lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'))
                or can_view_attendance is distinct from (lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'))
                or can_authorize is distinct from (lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes')))) then
            raise exception using errcode='23505',message='existing_student_guardian_link_conflict';
          end if;
          v_target:=v_student_id;
          insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
          values(p_batch_id,p_dataset,v_row.source_key,'student_guardian',v_target)
          on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
          values(v_batch.institution_id,v_actor_user_id,'institution.local_import.guardian_link_approved',
            'student_guardian',v_student_id::text||':'||v_guardian_id::text,
            jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
              'approval_reason',btrim(p_approval_reason)));
        end if;
      elsif p_dataset='asignaciones_personal_propuesta' then
        v_course_id:=null; v_division_id:=null; v_course_subject_id:=null;
        select target_id into v_membership_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='personal_institucional' and source_key=upper(btrim(v_row.payload->>'staff_external_id'))
            and target_type='membership';
        v_assignment_type:=lower(nullif(btrim(v_row.payload->>'assignment_type'),''));
        v_assignment_type:=case v_assignment_type
          when 'docente' then 'teacher' when 'preceptor' then 'prefect'
          when 'directivo' then 'director' when 'administrativo' then 'administrative'
          else v_assignment_type end;
        if v_membership_id is null then v_state:='deferred'; v_error:='staff_membership_mapping_missing';
        elsif v_assignment_type is null or v_assignment_type not in ('teacher','prefect','director','administrative') then
          v_state:='failed'; v_error:='unsupported_staff_assignment_type';
        else
          v_course_id:=null;
          if nullif(btrim(v_row.payload->>'course_code'),'') is not null then
            select c.id into v_course_id from public.edunexa_local_import_mappings im
              join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='cursos'
                and im.source_key=upper(btrim(v_row.payload->>'course_code')) and im.target_type='cursos';
          else
            select case when count(*)=1 then (array_agg(c.id))[1] else null end into v_course_id
              from public.courses c
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where c.institution_id=v_batch.institution_id
                and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
                and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer;
          end if;
          if nullif(btrim(v_row.payload->>'division_code'),'') is not null and v_course_id is not null then
            v_division_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_row.payload->>'course_code')),btrim(v_row.payload->>'academic_year'),upper(btrim(v_row.payload->>'division_code')))::text,'UTF8'),'sha256'),'hex');
            select d.id into v_division_id from public.edunexa_local_import_mappings im
              join public.divisions d on d.id=im.target_id and d.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='divisiones'
                and im.source_key=v_division_key and im.target_type='divisiones' and d.course_id=v_course_id;
          end if;
          if nullif(btrim(v_row.payload->>'subject_code'),'') is not null and v_course_id is not null then
            v_course_subject_key:=encode(extensions.digest(convert_to(
              jsonb_build_array(upper(btrim(v_row.payload->>'course_code')),upper(btrim(v_row.payload->>'subject_code')))::text,'UTF8'),'sha256'),'hex');
            select cs.id into v_course_subject_id from public.edunexa_local_import_mappings im
              join public.course_subjects cs on cs.id=im.target_id and cs.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='materias_por_curso'
                and im.source_key=v_course_subject_key and im.target_type='materias_por_curso'
                and cs.course_id=v_course_id;
          end if;
          if ((nullif(v_row.payload->>'course_code','') is not null or nullif(v_row.payload->>'course_grade_number','') is not null)
                and v_course_id is null)
            or (nullif(v_row.payload->>'division_code','') is not null and v_division_id is null)
            or (nullif(v_row.payload->>'subject_code','') is not null and v_course_subject_id is null) then
            v_state:='deferred'; v_error:='staff_assignment_academic_target_missing';
          elsif (v_assignment_type='teacher' and v_division_id is null and v_course_subject_id is null)
            or (v_assignment_type='prefect' and (v_division_id is null or v_course_subject_id is not null))
            or (v_assignment_type in ('director','administrative') and v_course_subject_id is not null) then
            v_state:='failed'; v_error:='staff_assignment_target_incompatible_with_role';
          elsif not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
            where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id
              and r.key=v_assignment_type) then
            v_state:='failed'; v_error:='staff_membership_role_mismatch';
          else
            select id into v_target from public.staff_assignments
              where institution_id=v_batch.institution_id and membership_id=v_membership_id
                and assignment_type=v_assignment_type and division_id is not distinct from v_division_id
                and course_subject_id is not distinct from v_course_subject_id
                and ends_on is null;
            if v_target is null then
              insert into public.staff_assignments(institution_id,membership_id,assignment_type,
                division_id,course_subject_id,starts_on,ends_on)
              values(v_batch.institution_id,v_membership_id,v_assignment_type,v_division_id,v_course_subject_id,
                coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date),
                nullif(v_row.payload->>'ends_on','')::date)
              returning id into v_target;
            end if;
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,p_dataset,v_row.source_key,'staff_assignment',v_target)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
            insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
            values(v_batch.institution_id,v_actor_user_id,'institution.local_import.staff_assignment_approved',
              'staff_assignment',v_target::text,
              jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                'assignment_type',v_assignment_type,'approval_reason',btrim(p_approval_reason)));
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1;
      elsif v_state='deferred' then v_deferred:=v_deferred+1;
      else v_failed:=v_failed+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) to service_role;

 then
    raise exception using errcode='42501',message='auth_identity_not_verified_synthetic_test_user';
  end if;
  if not exists(select 1 from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset=p_dataset and s.source_key=v_key
      and lower(s.payload->>'email')=v_email) then
    raise exception using errcode='23503',message='auth_identity_source_row_or_email_mismatch';
  end if;
  if exists(select 1 from public.memberships m where m.user_id=p_auth_user_id
    and m.institution_id<>v_batch.institution_id) then
    raise exception using errcode='23505',message='auth_identity_already_belongs_to_another_institution';
  end if;
  select auth_user_id into v_existing from public.edunexa_local_import_auth_mappings
    where batch_id=p_batch_id and dataset=p_dataset and source_key=v_key;
  if v_existing is not null and v_existing<>p_auth_user_id then
    raise exception using errcode='23505',message='auth_identity_mapping_conflict';
  end if;
  insert into public.edunexa_local_import_auth_mappings(batch_id,dataset,source_key,auth_user_id)
  values(p_batch_id,p_dataset,v_key,p_auth_user_id)
  on conflict(batch_id,dataset,source_key) do nothing;
  return jsonb_build_object('ok',true,'dataset',p_dataset,'source_key',v_key,'registered',true);
end;
$function$;
revoke all on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_register_auth_identity(uuid,text,text,uuid) to service_role;

create or replace function public.edunexa_local_import_apply_enrollments(
  p_batch_id uuid,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_year_start date;
  v_year_end date;
  v_year_status text;
  v_effective date;
  v_enrollment_id uuid;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_enrollment_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='students.manage'
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_with_students_manage_required';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset='alumnos' and id>coalesce(p_after_row_id,0)
      and (state='deferred' and p_retry_deferred or state='failed' and p_retry_failed)
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null;
    begin
      select target_id into v_student_id from public.edunexa_local_import_mappings
        where batch_id=p_batch_id and dataset='alumnos' and source_key=v_row.source_key
          and target_type in ('alumnos','student');
      if v_student_id is null then raise exception using errcode='P0002',message='student_identity_mapping_missing'; end if;

      select case when count(*)=1 then (array_agg(d.id))[1] else null end,
        min(ay.starts_on),max(ay.ends_on),min(ay.status)
      into v_division_id,v_year_start,v_year_end,v_year_status
      from public.divisions d
      join public.courses c on c.id=d.course_id and c.institution_id=d.institution_id
      join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
      join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
      where d.institution_id=v_batch.institution_id
        and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer
        and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
        and lower(d.name)=lower(right(btrim(v_row.payload->>'division_code'),1))
        and ay.name=btrim(v_row.payload->>'academic_year');
      if v_division_id is null then
        v_state:='deferred'; v_error:='student_division_dependency_missing';
      else
        v_effective:=coalesce(nullif(v_row.payload->>'enrolled_on','')::date,v_year_start);
        if v_year_status='closed' or v_effective is null or v_effective>current_date
          or (v_year_start is not null and v_effective<v_year_start)
          or (v_year_end is not null and v_effective>v_year_end) then
          v_state:='deferred'; v_error:='enrollment_date_or_academic_year_not_available';
        else
          select id into v_enrollment_id from public.enrollments
            where institution_id=v_batch.institution_id and student_id=v_student_id
              and status='active' and ended_on is null;
          if v_enrollment_id is not null then
            if exists(select 1 from public.enrollments where id=v_enrollment_id and division_id=v_division_id) then
              null; -- Already enrolled in the exact target: idempotent success.
            else
              v_state:='deferred'; v_error:='active_enrollment_in_different_division_requires_review';
            end if;
          else
            perform private.assert_division_available_for_enrollment(v_batch.institution_id,v_division_id,v_effective);
            insert into public.enrollments(institution_id,student_id,division_id,enrolled_on,status,ended_on)
            values(v_batch.institution_id,v_student_id,v_division_id,v_effective,'active',null)
            returning id into v_enrollment_id;
            insert into public.enrollment_events(
              institution_id,student_id,enrollment_id,actor_membership_id,event_type,
              effective_on,to_division_id,reason
            ) values (
              v_batch.institution_id,v_student_id,v_enrollment_id,p_actor_membership_id,'enrolled',
              v_effective,v_division_id,left('Importación EDUNEXA aprobada: '||btrim(p_approval_reason),500)
            );
          end if;
          if v_state='applied' then
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,'alumnos_enrollments',v_row.source_key,'enrollment',v_enrollment_id)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1; else v_deferred:=v_deferred+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'dataset','alumnos_enrollments','processed',v_count,
    'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_enrollments(uuid,uuid,text,integer,bigint,boolean,boolean) to service_role;

create or replace function public.edunexa_local_import_apply_identity_dataset(
  p_batch_id uuid,p_dataset text,p_actor_membership_id uuid,p_approval_reason text,p_limit integer default 100,
  p_after_row_id bigint default 0,p_retry_deferred boolean default false,p_retry_failed boolean default false
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_row public.edunexa_local_import_stage_rows%rowtype;
  v_actor_user_id uuid;
  v_user_id uuid;
  v_membership_id uuid;
  v_guardian_id uuid;
  v_student_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
  v_course_id uuid;
  v_subject_id uuid;
  v_role_key text;
  v_director_subprofile text;
  v_existing_subprofile text;
  v_assignment_type text;
  v_key text;
  v_existing uuid;
  v_target uuid;
  v_count integer:=0; v_applied integer:=0; v_deferred integer:=0; v_failed integer:=0;
  v_last bigint:=coalesce(p_after_row_id,0); v_state text; v_error text;
  v_permission text;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_actor_membership_id is null or p_limit is null or p_limit not between 1 and 100
    or p_dataset is null or p_dataset not in ('personal_institucional','tutores','vinculos_tutor_alumno','asignaciones_personal_propuesta')
    or length(btrim(coalesce(p_approval_reason,''))) not between 12 and 500 then
    raise exception using errcode='22023',message='invalid_identity_apply_request';
  end if;
  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying') for update;
  if not found then raise exception using errcode='P0002',message='local_import_batch_not_staged'; end if;

  v_permission:=case
    when p_dataset='vinculos_tutor_alumno' then 'students.manage'
    when p_dataset='asignaciones_personal_propuesta' then 'institution.manage'
    else 'memberships.manage' end;
  select m.user_id into v_actor_user_id
    from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key=v_permission
    limit 1;
  if v_actor_user_id is null then
    raise exception using errcode='42501',message='active_institution_actor_permission_required';
  end if;
  if p_dataset='asignaciones_personal_propuesta' and not exists(
    select 1 from public.memberships m
    join public.institutions i on i.id=m.institution_id and i.status='active'
    join auth.users au on au.id=m.user_id and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.id=p_actor_membership_id and m.institution_id=v_batch.institution_id
      and m.status='active' and p.key='memberships.manage') then
    raise exception using errcode='42501',message='actor_memberships_manage_required_for_staff_assignments';
  end if;
  update public.edunexa_local_import_batches set status='applying',updated_at=now() where id=p_batch_id;

  for v_row in
    select * from public.edunexa_local_import_stage_rows
    where batch_id=p_batch_id and dataset=p_dataset and id>coalesce(p_after_row_id,0)
      and (state='pending' or (state='deferred' and p_retry_deferred) or (state='failed' and p_retry_failed))
    order by id limit p_limit for update
  loop
    v_count:=v_count+1; v_last:=v_row.id; v_state:='applied'; v_error:=null; v_target:=null;
    begin
      if p_dataset in ('personal_institucional','tutores') then
        select auth_user_id into v_user_id from public.edunexa_local_import_auth_mappings
          where batch_id=p_batch_id and dataset=p_dataset and source_key=v_row.source_key;
        if v_user_id is null then v_state:='deferred'; v_error:='local_auth_identity_mapping_missing';
        else
          if p_dataset='tutores' then v_role_key:='guardian';
          else
            v_role_key:=lower(nullif(btrim(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol')),''));
            v_director_subprofile:=lower(nullif(btrim(v_row.payload->>'director_subprofile'),''));
            v_role_key:=case v_role_key
              when 'docente' then 'teacher' when 'preceptor' then 'prefect'
              when 'directivo' then 'director' when 'administrativo' then 'administrative'
              when 'administrador' then 'institution_admin'
              when 'rector' then 'director' when 'vicerrector' then 'director'
              when 'secretary' then 'director' when 'secretaria' then 'director'
              when 'director_proyectos' then 'director' when 'director_deportes' then 'director'
              when 'representante_legal' then 'director' when 'pedagoga' then 'director'
              else v_role_key end;
            if v_director_subprofile is null then
              v_director_subprofile:=case lower(coalesce(v_row.payload->>'role_key',v_row.payload->>'role',v_row.payload->>'rol',''))
                when 'rector' then 'rector' when 'vicerrector' then 'vicerrector'
                when 'secretary' then 'secretaria' when 'secretaria' then 'secretaria'
                when 'director_proyectos' then 'director_proyectos' when 'director_deportes' then 'director_deportes'
                when 'representante_legal' then 'representante_legal' when 'pedagoga' then 'pedagoga'
                else null end;
            end if;
          end if;
          if v_role_key is null or v_role_key not in ('teacher','prefect','director','administrative','institution_admin','guardian') then
            v_state:='failed'; v_error:='unsupported_or_missing_institution_role_key';
          else
            select id into v_existing from public.memberships
              where institution_id=v_batch.institution_id and user_id=v_user_id;
            if exists(select 1 from public.memberships where user_id=v_user_id
              and institution_id<>v_batch.institution_id) then
              v_state:='failed'; v_error:='auth_user_has_membership_in_another_institution';
            else
              if v_existing is null then
                if v_role_key='director' and v_director_subprofile is not null
                  and v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  raise exception using errcode='22023',message='invalid_director_subprofile';
                end if;
                insert into public.memberships(institution_id,user_id,status,director_subprofile)
                values(v_batch.institution_id,v_user_id,'active',
                  case when v_role_key='director' then v_director_subprofile else null end)
                returning id into v_membership_id;
              else
                v_membership_id:=v_existing;
                if not exists(select 1 from public.memberships where id=v_existing and status='active') then
                  v_state:='deferred'; v_error:='existing_membership_not_active_requires_review';
                end if;
              end if;
              if v_state='applied' and v_role_key='director' and v_director_subprofile is not null then
                if v_director_subprofile not in ('rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga') then
                  v_state:='failed'; v_error:='invalid_director_subprofile';
                else
                  select director_subprofile into v_existing_subprofile from public.memberships
                    where id=v_membership_id and institution_id=v_batch.institution_id;
                  if v_existing_subprofile is not null and v_existing_subprofile<>v_director_subprofile then
                    v_state:='failed'; v_error:='director_subprofile_conflict';
                  else
                    update public.memberships set director_subprofile=coalesce(director_subprofile,v_director_subprofile)
                      where id=v_membership_id and institution_id=v_batch.institution_id;
                  end if;
                end if;
              end if;
              if v_state='applied' then
                if not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
                  where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id and r.key=v_role_key) then
                  select id into v_existing from public.roles where key=v_role_key;
                  if v_existing is null then raise exception using errcode='23503',message='institution_role_not_found'; end if;
                  insert into public.membership_roles(membership_id,institution_id,role_id)
                  values(v_membership_id,v_batch.institution_id,v_existing);
                end if;
                if p_dataset='tutores' then
                  insert into public.guardians(institution_id,membership_id,relationship_label,receives_notifications)
                  values(v_batch.institution_id,v_membership_id,
                    nullif(btrim(v_row.payload->>'relationship_label'),''),false)
                  on conflict(institution_id,membership_id) do nothing;
                  select id into v_guardian_id from public.guardians
                    where institution_id=v_batch.institution_id and membership_id=v_membership_id;
                  v_target:=v_guardian_id;
                else v_target:=v_membership_id; end if;
                insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
                values(p_batch_id,p_dataset,v_row.source_key,
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target)
                on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
                insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
                values(v_batch.institution_id,v_actor_user_id,'institution.local_import.identity_approved',
                  case when p_dataset='tutores' then 'guardian' else 'membership' end,v_target::text,
                  jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                    'role_key',v_role_key,'synthetic_local',true,'approval_reason',btrim(p_approval_reason)));
              end if;
            end if;
          end if;
        end if;
      elsif p_dataset='vinculos_tutor_alumno' then
        select target_id into v_student_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='alumnos' and source_key=upper(btrim(v_row.payload->>'student_external_id'))
            and target_type in ('alumnos','student');
        select target_id into v_guardian_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='tutores' and source_key=upper(btrim(v_row.payload->>'guardian_external_id'))
            and target_type='guardian';
        if v_student_id is null or v_guardian_id is null then
          v_state:='deferred'; v_error:='student_or_guardian_mapping_missing';
        else
          if not exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id) then
            insert into public.student_guardians(institution_id,student_id,guardian_id,is_primary,
              can_view_grades,can_view_attendance,can_authorize)
            values(v_batch.institution_id,v_student_id,v_guardian_id,
              lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'),
              lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes'));
          elsif exists(select 1 from public.student_guardians
            where institution_id=v_batch.institution_id and student_id=v_student_id and guardian_id=v_guardian_id
              and (is_primary is distinct from (lower(coalesce(v_row.payload->>'is_primary','false')) in ('true','1','si','sí','yes'))
                or can_view_grades is distinct from (lower(coalesce(v_row.payload->>'can_view_grades','true')) in ('true','1','si','sí','yes'))
                or can_view_attendance is distinct from (lower(coalesce(v_row.payload->>'can_view_attendance','true')) in ('true','1','si','sí','yes'))
                or can_authorize is distinct from (lower(coalesce(v_row.payload->>'can_authorize','false')) in ('true','1','si','sí','yes')))) then
            raise exception using errcode='23505',message='existing_student_guardian_link_conflict';
          end if;
          v_target:=v_student_id;
          insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
          values(p_batch_id,p_dataset,v_row.source_key,'student_guardian',v_target)
          on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
          insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
          values(v_batch.institution_id,v_actor_user_id,'institution.local_import.guardian_link_approved',
            'student_guardian',v_student_id::text||':'||v_guardian_id::text,
            jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
              'approval_reason',btrim(p_approval_reason)));
        end if;
      elsif p_dataset='asignaciones_personal_propuesta' then
        v_course_id:=null; v_division_id:=null; v_course_subject_id:=null;
        select target_id into v_membership_id from public.edunexa_local_import_mappings
          where batch_id=p_batch_id and dataset='personal_institucional' and source_key=upper(btrim(v_row.payload->>'staff_external_id'))
            and target_type='membership';
        v_assignment_type:=lower(nullif(btrim(v_row.payload->>'assignment_type'),''));
        v_assignment_type:=case v_assignment_type
          when 'docente' then 'teacher' when 'preceptor' then 'prefect'
          when 'directivo' then 'director' when 'administrativo' then 'administrative'
          else v_assignment_type end;
        if v_membership_id is null then v_state:='deferred'; v_error:='staff_membership_mapping_missing';
        elsif v_assignment_type is null or v_assignment_type not in ('teacher','prefect','director','administrative') then
          v_state:='failed'; v_error:='unsupported_staff_assignment_type';
        else
          v_course_id:=null;
          if nullif(btrim(v_row.payload->>'course_code'),'') is not null then
            select c.id into v_course_id from public.edunexa_local_import_mappings im
              join public.courses c on c.id=im.target_id and c.institution_id=v_batch.institution_id
              where im.batch_id=p_batch_id and im.dataset='cursos'
                and im.source_key=upper(btrim(v_row.payload->>'course_code')) and im.target_type='cursos';
          else
            select case when count(*)=1 then (array_agg(c.id))[1] else null end into v_course_id
              from public.courses c
              join public.education_levels el on el.id=c.level_id and el.institution_id=c.institution_id
              where c.institution_id=v_batch.institution_id
                and upper(el.code)=upper(coalesce(v_row.payload->>'course_level_code',''))
                and c.grade_number=nullif(v_row.payload->>'course_grade_number','')::integer;
          end if;
          if nullif(btrim(v_row.payload->>'division_code'),'') is not null and v_course_id is not null then
            select case when count(*)=1 then (array_agg(d.id))[1] else null end into v_division_id
              from public.divisions d
              join public.academic_years ay on ay.id=d.academic_year_id and ay.institution_id=d.institution_id
              where d.institution_id=v_batch.institution_id and d.course_id=v_course_id
                and ay.name=btrim(v_row.payload->>'academic_year')
                and lower(d.name)=lower(right(btrim(v_row.payload->>'division_code'),1));
          end if;
          if nullif(btrim(v_row.payload->>'subject_code'),'') is not null and v_course_id is not null then
            select cs.id into v_course_subject_id from public.course_subjects cs
              join public.subjects s on s.id=cs.subject_id and s.institution_id=cs.institution_id
              where cs.institution_id=v_batch.institution_id and cs.course_id=v_course_id
                and upper(s.code)=upper(v_row.payload->>'subject_code');
          end if;
          if ((nullif(v_row.payload->>'course_code','') is not null or nullif(v_row.payload->>'course_grade_number','') is not null)
                and v_course_id is null)
            or (nullif(v_row.payload->>'division_code','') is not null and v_division_id is null)
            or (nullif(v_row.payload->>'subject_code','') is not null and v_course_subject_id is null) then
            v_state:='deferred'; v_error:='staff_assignment_academic_target_missing';
          elsif (v_assignment_type='teacher' and v_division_id is null and v_course_subject_id is null)
            or (v_assignment_type='prefect' and (v_division_id is null or v_course_subject_id is not null))
            or (v_assignment_type in ('director','administrative') and v_course_subject_id is not null) then
            v_state:='failed'; v_error:='staff_assignment_target_incompatible_with_role';
          elsif not exists(select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
            where mr.membership_id=v_membership_id and mr.institution_id=v_batch.institution_id
              and r.key=v_assignment_type) then
            v_state:='failed'; v_error:='staff_membership_role_mismatch';
          else
            select id into v_target from public.staff_assignments
              where institution_id=v_batch.institution_id and membership_id=v_membership_id
                and assignment_type=v_assignment_type and division_id is not distinct from v_division_id
                and course_subject_id is not distinct from v_course_subject_id
                and ends_on is null;
            if v_target is null then
              insert into public.staff_assignments(institution_id,membership_id,assignment_type,
                division_id,course_subject_id,starts_on,ends_on)
              values(v_batch.institution_id,v_membership_id,v_assignment_type,v_division_id,v_course_subject_id,
                coalesce(nullif(v_row.payload->>'starts_on','')::date,current_date),
                nullif(v_row.payload->>'ends_on','')::date)
              returning id into v_target;
            end if;
            insert into public.edunexa_local_import_mappings(batch_id,dataset,source_key,target_type,target_id)
            values(p_batch_id,p_dataset,v_row.source_key,'staff_assignment',v_target)
            on conflict(batch_id,dataset,source_key) do update set target_id=excluded.target_id,target_type=excluded.target_type;
            insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
            values(v_batch.institution_id,v_actor_user_id,'institution.local_import.staff_assignment_approved',
              'staff_assignment',v_target::text,
              jsonb_build_object('batch_id',p_batch_id,'dataset',p_dataset,'source_key',v_row.source_key,
                'assignment_type',v_assignment_type,'approval_reason',btrim(p_approval_reason)));
          end if;
        end if;
      end if;
      update public.edunexa_local_import_stage_rows set state=v_state,error_code=v_error,updated_at=now()
        where id=v_row.id;
      if v_state='applied' then v_applied:=v_applied+1;
      elsif v_state='deferred' then v_deferred:=v_deferred+1;
      else v_failed:=v_failed+1; end if;
    exception when others then
      update public.edunexa_local_import_stage_rows set state='failed',
        error_code=sqlstate||':'||left(sqlerrm,160),updated_at=now() where id=v_row.id;
      v_failed:=v_failed+1;
    end;
  end loop;
  update public.edunexa_local_import_batches set
    applied_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id and s.state='applied'),
    updated_at=now() where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'processed',v_count,'last_processed_id',v_last,'applied',v_applied,'deferred',v_deferred,'failed',v_failed);
end;
$function$;
revoke all on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.edunexa_local_import_apply_identity_dataset(uuid,text,uuid,text,integer,bigint,boolean,boolean) to service_role;


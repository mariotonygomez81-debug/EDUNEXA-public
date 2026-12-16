create extension if not exists pgcrypto with schema extensions;

-- EDUNEXA local import journal.
-- Repository-only migration: do not apply to hosted Supabase without explicit authorization.
-- This migration persists resumable, idempotent staging only. It does NOT apply rows
-- to institutional tables and deliberately does not touch Auth, memberships or relations.

create table if not exists public.edunexa_local_import_batches (
  id uuid primary key,
  institution_id uuid not null references public.institutions(id) on delete cascade,
  package_sha256 text not null check (package_sha256 ~ '^[0-9a-f]{64}$'),
  process_version text not null,
  status text not null default 'staging'
    check (status in ('staging','staged','applying','completed','failed')),
  total_rows integer not null default 0 check (total_rows >= 0),
  staged_rows integer not null default 0 check (staged_rows >= 0),
  applied_rows integer not null default 0 check (applied_rows >= 0),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id,institution_id)
);

create table if not exists public.edunexa_local_import_stage_rows (
  id bigint generated always as identity primary key,
  batch_id uuid not null,
  institution_id uuid not null,
  dataset text not null check (dataset in (
    'ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
    'materias_por_curso','periodos_calificacion_propuesta','alumnos',
    'personal_institucional','tutores','vinculos_tutor_alumno',
    'asignaciones_personal_propuesta','personas_resumen'
  )),
  source_key text not null check (length(source_key) between 1 and 160),
  payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
  payload jsonb not null check (jsonb_typeof(payload)='object'),
  state text not null default 'pending'
    check (state in ('pending','applied','deferred','failed')),
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (batch_id,institution_id)
    references public.edunexa_local_import_batches(id,institution_id) on delete cascade,
  unique (batch_id,dataset,source_key)
);

create index if not exists edunexa_local_import_batches_scope_idx
  on public.edunexa_local_import_batches(institution_id,created_at desc);
create index if not exists edunexa_local_import_stage_resume_idx
  on public.edunexa_local_import_stage_rows(batch_id,dataset,state,id);

alter table public.edunexa_local_import_batches enable row level security;
alter table public.edunexa_local_import_stage_rows enable row level security;
revoke all on public.edunexa_local_import_batches, public.edunexa_local_import_stage_rows
  from public, anon, authenticated;

create or replace function public.edunexa_local_import_stage_batch(
  p_batch_id uuid,
  p_institution_id uuid,
  p_package_sha256 text,
  p_process_version text,
  p_dataset text,
  p_rows jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row jsonb;
  v_key text;
  v_hash text;
  v_existing text;
  v_inserted integer := 0;
  v_seen integer := 0;
  v_allowed_datasets constant text[] := array[
    'ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
    'materias_por_curso','periodos_calificacion_propuesta','alumnos',
    'personal_institucional','tutores','vinculos_tutor_alumno',
    'asignaciones_personal_propuesta','personas_resumen'
  ];
begin
  if coalesce(auth.role(),'') <> 'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'') <> 'enabled' then
    raise exception using errcode='42501', message='local_import_guard_required';
  end if;
  if p_batch_id is null or p_institution_id is null
    or p_package_sha256 !~ '^[0-9a-f]{64}$'
    or p_process_version is distinct from '1.0.0'
    or p_dataset is null or not (p_dataset = any(v_allowed_datasets))
    or jsonb_typeof(p_rows) is distinct from 'array'
    or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 100 then
    raise exception using errcode='22023', message='invalid_local_import_stage_request';
  end if;

  insert into public.edunexa_local_import_batches(
    id,institution_id,package_sha256,process_version
  ) values (p_batch_id,p_institution_id,p_package_sha256,p_process_version)
  on conflict (id) do nothing;

  perform 1 from public.edunexa_local_import_batches b
    where b.id=p_batch_id and b.institution_id=p_institution_id
      and b.package_sha256=p_package_sha256 and b.process_version=p_process_version
      and b.status in ('staging','staged')
    for update;
  if not found then
    raise exception using errcode='23505', message='local_import_batch_identity_or_state_conflict';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows)
  loop
    if jsonb_typeof(v_row) is distinct from 'object' then
      raise exception using errcode='22023', message='local_import_row_must_be_object';
    end if;
    v_key := case p_dataset
      when 'ciclos_lectivos' then nullif(btrim(v_row->>'academic_year'),'')
      when 'sedes' then upper(nullif(btrim(v_row->>'campus_code'),''))
      when 'niveles' then upper(nullif(btrim(v_row->>'level_code'),''))
      when 'cursos' then upper(nullif(btrim(v_row->>'course_code'),''))
      when 'materias' then upper(nullif(btrim(v_row->>'subject_code'),''))
      when 'alumnos' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'personal_institucional' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'tutores' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'personas_resumen' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'divisiones' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'course_code'),'')),nullif(btrim(v_row->>'academic_year'),''),upper(nullif(btrim(v_row->>'division_code'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'materias_por_curso' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'course_code'),'')),upper(nullif(btrim(v_row->>'subject_code'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'periodos_calificacion_propuesta' then encode(extensions.digest(convert_to(
        jsonb_build_array(nullif(btrim(v_row->>'academic_year'),''),lower(nullif(btrim(v_row->>'name'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'vinculos_tutor_alumno' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'guardian_external_id'),'')),upper(nullif(btrim(v_row->>'student_external_id'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'asignaciones_personal_propuesta' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'staff_external_id'),'')),lower(nullif(btrim(v_row->>'assignment_type'),'')),upper(nullif(btrim(v_row->>'course_code'),'')),upper(nullif(btrim(v_row->>'division_code'),'')),upper(nullif(btrim(v_row->>'subject_code'),'')))::text,'UTF8'),'sha256'),'hex')
      else null
    end;
    if (p_dataset='divisiones' and (nullif(btrim(v_row->>'course_code'),'') is null or nullif(btrim(v_row->>'academic_year'),'') is null or nullif(btrim(v_row->>'division_code'),'') is null))
      or (p_dataset='materias_por_curso' and (nullif(btrim(v_row->>'course_code'),'') is null or nullif(btrim(v_row->>'subject_code'),'') is null))
      or (p_dataset='periodos_calificacion_propuesta' and (nullif(btrim(v_row->>'academic_year'),'') is null or nullif(btrim(v_row->>'name'),'') is null))
      or (p_dataset='vinculos_tutor_alumno' and (nullif(btrim(v_row->>'guardian_external_id'),'') is null or nullif(btrim(v_row->>'student_external_id'),'') is null))
      or (p_dataset='asignaciones_personal_propuesta' and (nullif(btrim(v_row->>'staff_external_id'),'') is null or nullif(btrim(v_row->>'assignment_type'),'') is null or nullif(btrim(v_row->>'course_code'),'') is null)) then
      raise exception using errcode='22023',message='local_import_row_missing_composite_key_component';
    end if;
    if v_key is null or length(v_key)>160 then
      raise exception using errcode='22023', message='local_import_row_missing_stable_key';
    end if;
    v_hash := encode(extensions.digest(convert_to(
      coalesce((select jsonb_object_agg(e.key,e.value) from jsonb_each(v_row) e where e.value <> '""'::jsonb),'{}'::jsonb)::text,
      'UTF8'),'sha256'),'hex');
    select s.payload_sha256 into v_existing
    from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset=p_dataset and s.source_key=v_key;
    if found then
      if v_existing is distinct from v_hash then
        raise exception using errcode='23505', message='local_import_idempotency_payload_conflict';
      end if;
    else
      insert into public.edunexa_local_import_stage_rows(
        batch_id,institution_id,dataset,source_key,payload_sha256,payload
      ) values (p_batch_id,p_institution_id,p_dataset,v_key,v_hash,v_row);
      v_inserted := v_inserted + 1;
    end if;
    v_seen := v_seen + 1;
  end loop;

  update public.edunexa_local_import_batches b
  set staged_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id),
      updated_at=now()
  where b.id=p_batch_id;
  return jsonb_build_object(
    'ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'received_rows',v_seen,'new_rows',v_inserted,
    'staged_rows',(select b.staged_rows from public.edunexa_local_import_batches b where b.id=p_batch_id)
  );
end;
$function$;

create or replace function public.edunexa_local_import_batch_progress(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if coalesce(auth.role(),'') <> 'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'') <> 'enabled' then
    raise exception using errcode='42501', message='local_import_guard_required';
  end if;
  return (
    select jsonb_build_object(
      'batch_id',b.id,'institution_id',b.institution_id,'package_sha256',b.package_sha256,'process_version',b.process_version,'status',b.status,
      'total_rows',b.total_rows,'staged_rows',b.staged_rows,'applied_rows',b.applied_rows,
      'last_error',b.last_error,'updated_at',b.updated_at,
      'datasets',coalesce((
        select jsonb_agg(jsonb_build_object(
          'dataset',d.dataset,'total',d.total,'pending',d.pending,
          'applied',d.applied,'deferred',d.deferred,'failed',d.failed
        ) order by d.dataset)
        from (
          select s.dataset,count(*)::integer total,
            count(*) filter(where s.state='pending')::integer pending,
            count(*) filter(where s.state='applied')::integer applied,
            count(*) filter(where s.state='deferred')::integer deferred,
            count(*) filter(where s.state='failed')::integer failed
          from public.edunexa_local_import_stage_rows s
          where s.batch_id=b.id group by s.dataset
        ) d
      ),'[]'::jsonb)
    )
    from public.edunexa_local_import_batches b where b.id=p_batch_id
  );
end;
$function$;

revoke all on function public.edunexa_local_import_stage_batch(uuid,uuid,text,text,text,jsonb)
  from public,anon,authenticated;
revoke all on function public.edunexa_local_import_batch_progress(uuid)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_stage_batch(uuid,uuid,text,text,text,jsonb)
  to service_role;
grant execute on function public.edunexa_local_import_batch_progress(uuid)
  to service_role;

comment on table public.edunexa_local_import_batches is
  'Local-only import journal. Service-role access is intended exclusively for the loopback-guarded local executor.';
comment on table public.edunexa_local_import_stage_rows is
  'Local-only idempotent row staging; contains source payloads and must never be exposed to browser roles.';

create or replace function public.edunexa_local_import_finalize_staging(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_total integer;
begin
  if coalesce(auth.role(),'') <> 'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'') <> 'enabled' then
    raise exception using errcode='42501', message='local_import_guard_required';
  end if;
  perform 1 from public.edunexa_local_import_batches b
    where b.id=p_batch_id and b.status in ('staging','staged')
    for update;
  if not found then
    raise exception using errcode='P0002', message='local_import_batch_not_resumable';
  end if;
  select count(*)::integer into v_total
    from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id;
  update public.edunexa_local_import_batches
    set total_rows=v_total,staged_rows=v_total,status='staged',
        updated_at=now(),last_error=null
    where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'status','staged','total_rows',v_total);
end;
$function$;

revoke all on function public.edunexa_local_import_finalize_staging(uuid)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_finalize_staging(uuid)
  to service_role;

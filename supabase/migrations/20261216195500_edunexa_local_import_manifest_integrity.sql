-- EDUNEXA P0: manifest, global dataset completeness and immutable staged batches.
-- Repository-only migration. Do not apply without separate explicit authorization.
alter table public.edunexa_local_import_batches
  add column if not exists contract_version text,
  add column if not exists package_manifest jsonb;

create or replace function public.edunexa_local_import_set_manifest(
  p_batch_id uuid,
  p_institution_id uuid,
  p_package_sha256 text,
  p_process_version text,
  p_contract_version text,
  p_manifest jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_existing jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'') <> 'enabled' then
    raise exception using errcode='42501', message='local_import_guard_required';
  end if;
  if p_contract_version is distinct from '1.1'
    or p_process_version is distinct from '1.0.0'
    or jsonb_typeof(p_manifest) is distinct from 'object'
    or p_manifest->>'contract_version' is distinct from p_contract_version
    or p_manifest->>'executor_version' is distinct from p_process_version
    or p_manifest->>'package_sha256' is distinct from p_package_sha256
    or jsonb_typeof(p_manifest->'datasets') is distinct from 'array'
    or jsonb_array_length(p_manifest->'datasets') <> 14 then
    raise exception using errcode='22023', message='invalid_local_import_manifest';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_manifest->'datasets') d
    where coalesce(d->>'dataset','') not in (
      'ciclos_lectivos','sedes','niveles','cursos','materias','divisiones',
      'materias_por_curso','periodos_calificacion_propuesta','alumnos',
      'personal_institucional','tutores','vinculos_tutor_alumno',
      'asignaciones_personal_propuesta','personas_resumen'
    )
    or coalesce(d->>'filename','') !~ '^[a-z_]+\.csv$'
    or coalesce(d->>'sha256','') !~ '^[0-9a-f]{64}$'
    or coalesce(d->>'row_count','') !~ '^[0-9]+$'
  ) then
    raise exception using errcode='22023', message='invalid_local_import_manifest_dataset';
  end if;
  if (select count(distinct d->>'dataset') from jsonb_array_elements(p_manifest->'datasets') d) <> 14
    or (select sum((d->>'row_count')::integer) from jsonb_array_elements(p_manifest->'datasets') d)
       <> (p_manifest->>'total_rows')::integer then
    raise exception using errcode='22023', message='incomplete_local_import_manifest';
  end if;
  insert into public.edunexa_local_import_batches(
    id,institution_id,package_sha256,process_version
  ) values (p_batch_id,p_institution_id,p_package_sha256,p_process_version)
  on conflict (id) do nothing;
  select b.package_manifest into v_existing
    from public.edunexa_local_import_batches b
    where b.id=p_batch_id and b.institution_id=p_institution_id
      and b.package_sha256=p_package_sha256 and b.process_version=p_process_version
      and b.status='staging'
    for update;
  if not found then
    raise exception using errcode='P0002', message='local_import_batch_not_open';
  end if;
  if v_existing is not null and v_existing is distinct from p_manifest then
    raise exception using errcode='23505', message='local_import_manifest_conflict';
  end if;
  update public.edunexa_local_import_batches
    set contract_version=p_contract_version,package_manifest=p_manifest,updated_at=now()
    where id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'manifest_registered',true);
end;
$function$;

revoke all on function public.edunexa_local_import_set_manifest(uuid,uuid,text,text,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_set_manifest(uuid,uuid,text,text,text,jsonb)
  to service_role;

-- Batch identity and manifest cannot be rewritten after the batch is sealed.
create or replace function public.edunexa_local_import_guard_batch_manifest()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.status <> 'staging' and (
    new.id is distinct from old.id
    or new.institution_id is distinct from old.institution_id
    or new.package_sha256 is distinct from old.package_sha256
    or new.process_version is distinct from old.process_version
    or new.contract_version is distinct from old.contract_version
    or new.package_manifest is distinct from old.package_manifest
  ) then
    raise exception using errcode='55000', message='local_import_batch_manifest_immutable';
  end if;
  if old.status <> 'staging' and new.status='staging' then
    raise exception using errcode='55000', message='local_import_batch_cannot_reopen';
  end if;
  return new;
end;
$function$;

drop trigger if exists edunexa_local_import_batches_manifest_guard
  on public.edunexa_local_import_batches;
create trigger edunexa_local_import_batches_manifest_guard
  before update on public.edunexa_local_import_batches
  for each row execute function public.edunexa_local_import_guard_batch_manifest();

-- Payload/source identity is immutable after staging. State transitions used by
-- the academic/identity executors remain allowed because they update only state fields.
create or replace function public.edunexa_local_import_guard_stage_row_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare v_batch_id uuid;
begin
  v_batch_id := case when tg_op='DELETE' then old.batch_id else new.batch_id end;
  if tg_op='UPDATE' and (
    new.batch_id is distinct from old.batch_id
    or new.institution_id is distinct from old.institution_id
    or new.dataset is distinct from old.dataset
    or new.source_key is distinct from old.source_key
    or new.payload_sha256 is distinct from old.payload_sha256
    or new.payload is distinct from old.payload
  ) then
    raise exception using errcode='55000', message='local_import_stage_payload_immutable';
  end if;
  if tg_op in ('INSERT','DELETE') or (tg_op='UPDATE' and (
    new.batch_id is distinct from old.batch_id
    or new.institution_id is distinct from old.institution_id
    or new.dataset is distinct from old.dataset
    or new.source_key is distinct from old.source_key
    or new.payload_sha256 is distinct from old.payload_sha256
    or new.payload is distinct from old.payload
  )) then
    if exists (
      select 1 from public.edunexa_local_import_batches b
      where b.id=v_batch_id and b.status <> 'staging'
    ) then
      raise exception using errcode='55000', message='local_import_batch_is_immutable';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$function$;

drop trigger if exists edunexa_local_import_stage_rows_immutable
  on public.edunexa_local_import_stage_rows;
create trigger edunexa_local_import_stage_rows_immutable
  before insert or update or delete on public.edunexa_local_import_stage_rows
  for each row execute function public.edunexa_local_import_guard_stage_row_mutation();

create or replace function public.edunexa_local_import_finalize_staging(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_total integer;
  v_expected integer;
  v_manifest_count integer;
  v_actual_count integer;
begin
  if coalesce(auth.role(),'') <> 'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'') <> 'enabled' then
    raise exception using errcode='42501', message='local_import_guard_required';
  end if;
  select * into v_batch from public.edunexa_local_import_batches b
    where b.id=p_batch_id and b.status in ('staging','staged')
    for update;
  if not found then
    raise exception using errcode='P0002', message='local_import_batch_not_open';
  end if;
  if v_batch.contract_version is distinct from '1.1'
    or v_batch.package_manifest is null
    or jsonb_array_length(v_batch.package_manifest->'datasets') <> 14 then
    raise exception using errcode='22023', message='local_import_manifest_required';
  end if;
  select count(*)::integer into v_manifest_count
    from jsonb_array_elements(v_batch.package_manifest->'datasets');
  if v_manifest_count <> 14 then
    raise exception using errcode='22023', message='local_import_manifest_incomplete';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(v_batch.package_manifest->'datasets') m
    left join lateral (
      select count(*)::integer as row_count
      from public.edunexa_local_import_stage_rows s
      where s.batch_id=p_batch_id and s.dataset=m->>'dataset'
    ) actual on true
    where actual.row_count <> (m->>'row_count')::integer
  ) then
    raise exception using errcode='22023', message='local_import_dataset_count_mismatch';
  end if;
  select coalesce(sum((m->>'row_count')::integer),0)::integer into v_expected
    from jsonb_array_elements(v_batch.package_manifest->'datasets') m;
  select count(*)::integer into v_total
    from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id;
  if v_total <> v_expected or v_total <> (v_batch.package_manifest->>'total_rows')::integer then
    raise exception using errcode='22023', message='local_import_total_count_mismatch';
  end if;
  if v_batch.status='staged' then
    return jsonb_build_object('ok',true,'batch_id',p_batch_id,'status','staged','total_rows',v_total,'idempotent',true);
  end if;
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

-- EDUNEXA P0 integration correction: exact manifest mapping and staging-only writes.
-- Versioned migration only. Do not apply without separate explicit authorization.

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
    or p_package_sha256 !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_manifest) is distinct from 'object'
    or p_manifest->>'contract_version' is distinct from p_contract_version
    or p_manifest->>'executor_version' is distinct from p_process_version
    or p_manifest->>'package_sha256' is distinct from p_package_sha256
    or jsonb_typeof(p_manifest->'datasets') is distinct from 'array'
    or jsonb_array_length(p_manifest->'datasets') <> 14
    or coalesce(p_manifest->>'total_rows','') !~ '^[0-9]+$' then
    raise exception using errcode='22023', message='invalid_local_import_manifest';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_manifest->'datasets') d
    where (coalesce(d->>'dataset',''),coalesce(d->>'filename','')) not in (
      ('ciclos_lectivos','ciclos_lectivos.csv'),
      ('sedes','sedes.csv'),
      ('niveles','niveles.csv'),
      ('cursos','cursos.csv'),
      ('materias','materias.csv'),
      ('divisiones','divisiones.csv'),
      ('materias_por_curso','materias_por_curso.csv'),
      ('periodos_calificacion_propuesta','periodos_calificacion_propuesta.csv'),
      ('alumnos','alumnos.csv'),
      ('personal_institucional','personal_institucional.csv'),
      ('tutores','tutores.csv'),
      ('vinculos_tutor_alumno','vinculos_tutor_alumno.csv'),
      ('asignaciones_personal_propuesta','asignaciones_personal_propuesta.csv'),
      ('personas_resumen','personas_resumen.csv')
    )
    or coalesce(d->>'sha256','') !~ '^[0-9a-f]{64}$'
    or coalesce(d->>'row_count','') !~ '^[0-9]+$'
  ) then
    raise exception using errcode='22023', message='invalid_local_import_manifest_dataset';
  end if;
  if (select count(distinct d->>'dataset') from jsonb_array_elements(p_manifest->'datasets') d) <> 14
    or (select sum((d->>'row_count')::bigint) from jsonb_array_elements(p_manifest->'datasets') d)
       <> (p_manifest->>'total_rows')::bigint then
    raise exception using errcode='22023', message='incomplete_local_import_manifest';
  end if;

  insert into public.edunexa_local_import_batches(id,institution_id,package_sha256,process_version)
  values(p_batch_id,p_institution_id,p_package_sha256,p_process_version)
  on conflict(id) do nothing;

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
  v_assignment_type text;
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

  insert into public.edunexa_local_import_batches(id,institution_id,package_sha256,process_version)
  values(p_batch_id,p_institution_id,p_package_sha256,p_process_version)
  on conflict(id) do nothing;

  perform 1 from public.edunexa_local_import_batches b
  where b.id=p_batch_id and b.institution_id=p_institution_id
    and b.package_sha256=p_package_sha256 and b.process_version=p_process_version
    and b.status='staging'
  for update;
  if not found then
    raise exception using errcode='55000', message='local_import_batch_not_open_for_staging';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows)
  loop
    if jsonb_typeof(v_row) is distinct from 'object' then
      raise exception using errcode='22023', message='local_import_row_must_be_object';
    end if;

    v_assignment_type:=lower(nullif(btrim(v_row->>'assignment_type'),''));
    v_assignment_type:=case v_assignment_type
      when 'docente' then 'teacher'
      when 'preceptor' then 'prefect'
      when 'directivo' then 'director'
      when 'administrativo' then 'administrative'
      else v_assignment_type end;

    v_key:=case p_dataset
      when 'ciclos_lectivos' then upper(nullif(btrim(v_row->>'academic_year'),''))
      when 'sedes' then upper(nullif(btrim(v_row->>'campus_code'),''))
      when 'niveles' then upper(nullif(btrim(v_row->>'level_code'),''))
      when 'cursos' then upper(nullif(btrim(v_row->>'course_code'),''))
      when 'materias' then upper(nullif(btrim(v_row->>'subject_code'),''))
      when 'alumnos' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'personal_institucional' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'tutores' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'personas_resumen' then upper(nullif(btrim(v_row->>'external_id'),''))
      when 'divisiones' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'course_code'),'')),upper(nullif(btrim(v_row->>'academic_year'),'')),upper(nullif(btrim(v_row->>'division_code'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'materias_por_curso' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'course_code'),'')),upper(nullif(btrim(v_row->>'subject_code'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'periodos_calificacion_propuesta' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'academic_year'),'')),lower(nullif(btrim(v_row->>'name'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'vinculos_tutor_alumno' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'guardian_external_id'),'')),upper(nullif(btrim(v_row->>'student_external_id'),'')))::text,'UTF8'),'sha256'),'hex')
      when 'asignaciones_personal_propuesta' then encode(extensions.digest(convert_to(
        jsonb_build_array(upper(nullif(btrim(v_row->>'staff_external_id'),'')),v_assignment_type,upper(nullif(btrim(v_row->>'course_code'),'')),upper(nullif(btrim(v_row->>'division_code'),'')),upper(nullif(btrim(v_row->>'subject_code'),'')))::text,'UTF8'),'sha256'),'hex')
      else null
    end;
    if p_dataset='asignaciones_personal_propuesta' then
      v_row:=jsonb_set(v_row,'{assignment_type}',to_jsonb(v_assignment_type),true);
    end if;
    if (p_dataset='divisiones' and (nullif(btrim(v_row->>'course_code'),'') is null or nullif(btrim(v_row->>'academic_year'),'') is null or nullif(btrim(v_row->>'division_code'),'') is null))
      or (p_dataset='materias_por_curso' and (nullif(btrim(v_row->>'course_code'),'') is null or nullif(btrim(v_row->>'subject_code'),'') is null))
      or (p_dataset='periodos_calificacion_propuesta' and (nullif(btrim(v_row->>'academic_year'),'') is null or nullif(btrim(v_row->>'name'),'') is null))
      or (p_dataset='vinculos_tutor_alumno' and (nullif(btrim(v_row->>'guardian_external_id'),'') is null or nullif(btrim(v_row->>'student_external_id'),'') is null))
      or (p_dataset='asignaciones_personal_propuesta' and (nullif(btrim(v_row->>'staff_external_id'),'') is null or v_assignment_type is null or nullif(btrim(v_row->>'course_code'),'') is null)) then
      raise exception using errcode='22023',message='local_import_row_missing_composite_key_component';
    end if;
    if v_key is null or length(v_key)>160 then
      raise exception using errcode='22023', message='local_import_row_missing_stable_key';
    end if;

    v_hash:=encode(extensions.digest(convert_to(
      coalesce((select jsonb_object_agg(e.key,e.value) from jsonb_each(v_row) e where e.value <> '""'::jsonb),'{}'::jsonb)::text,
      'UTF8'),'sha256'),'hex');
    select s.payload_sha256 into v_existing
    from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset=p_dataset and s.source_key=v_key;
    if found then
      if v_existing is distinct from v_hash then
        raise exception using errcode='23505',message='local_import_idempotency_payload_conflict';
      end if;
    else
      insert into public.edunexa_local_import_stage_rows(
        batch_id,institution_id,dataset,source_key,payload_sha256,payload
      ) values(p_batch_id,p_institution_id,p_dataset,v_key,v_hash,v_row);
      v_inserted:=v_inserted+1;
    end if;
    v_seen:=v_seen+1;
  end loop;

  update public.edunexa_local_import_batches b
  set staged_rows=(select count(*) from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id),
      updated_at=now()
  where b.id=p_batch_id;
  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'dataset',p_dataset,
    'received_rows',v_seen,'new_rows',v_inserted,
    'staged_rows',(select b.staged_rows from public.edunexa_local_import_batches b where b.id=p_batch_id));
end;
$function$;

revoke all on function public.edunexa_local_import_stage_batch(uuid,uuid,text,text,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_stage_batch(uuid,uuid,text,text,text,jsonb)
  to service_role;

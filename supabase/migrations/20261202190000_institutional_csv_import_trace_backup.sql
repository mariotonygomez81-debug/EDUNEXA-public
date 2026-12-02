-- Institutional CSV import trace for backup/restore.
-- Repository-only migration. Do not apply to hosted Supabase without explicit authorization.
-- Trace metadata excludes emails, Auth user IDs, credentials and tokens.

create or replace function public.record_institution_import_trace(
  p_institution_id uuid, p_batch_id uuid, p_trace jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_membership uuid;
  v_dataset text := p_trace->>'dataset';
begin
  if v_actor is null or coalesce(auth.jwt()->'app_metadata'->>'platform_role','')='superadmin' then
    raise exception using errcode='42501', message='institution_session_required';
  end if;
  if p_batch_id is null
    or jsonb_typeof(p_trace) is distinct from 'object'
    or coalesce(p_trace->>'process_version','')<>'1.0.0'
    or coalesce(v_dataset,'') not in ('ciclos_lectivos','sedes','niveles','cursos','materias','divisiones','materias_por_curso','periodos_calificacion_propuesta','alumnos','personal_institucional','tutores','vinculos_tutor_alumno','asignaciones_personal_propuesta','personas_resumen')
    or jsonb_typeof(p_trace->'errors') is distinct from 'array'
    or jsonb_typeof(p_trace->'external_to_internal') is distinct from 'array'
    or pg_catalog.pg_column_size(p_trace)>1048576
    or p_trace::text ~* '"(password|access_token|refresh_token|token|secret|authorization|email|auth_user_id)"[[:space:]]*:' then
    raise exception using errcode='22023', message='unsafe_or_invalid_import_trace';
  end if;

  select m.id into v_membership
  from public.memberships m
  where m.institution_id=p_institution_id and m.user_id=v_actor and m.status='active'
    and (
      (v_dataset in ('alumnos','vinculos_tutor_alumno') and exists(
        select 1 from public.membership_roles mr
        join public.role_permissions rp on rp.role_id=mr.role_id
        join public.permissions p on p.id=rp.permission_id
        where mr.membership_id=m.id and mr.institution_id=m.institution_id and p.key='students.manage'
      ))
      or (v_dataset in ('personal_institucional','tutores') and exists(
        select 1 from public.membership_roles mr
        join public.role_permissions rp on rp.role_id=mr.role_id
        join public.permissions p on p.id=rp.permission_id
        where mr.membership_id=m.id and mr.institution_id=m.institution_id and p.key='memberships.manage'
      ))
      or v_dataset='personas_resumen'
      or (v_dataset in ('ciclos_lectivos','sedes','niveles','cursos','materias','divisiones','materias_por_curso','periodos_calificacion_propuesta') and exists(
        select 1 from public.membership_roles mr
        join public.role_permissions rp on rp.role_id=mr.role_id
        join public.permissions p on p.id=rp.permission_id
        where mr.membership_id=m.id and mr.institution_id=m.institution_id and p.key='institution.manage'
      ))
      or (v_dataset='asignaciones_personal_propuesta'
        and exists(
          select 1 from public.membership_roles mr
          join public.role_permissions rp on rp.role_id=mr.role_id
          join public.permissions p on p.id=rp.permission_id
          where mr.membership_id=m.id and mr.institution_id=m.institution_id and p.key='institution.manage'
        )
        and exists(
          select 1 from public.membership_roles mr
          join public.role_permissions rp on rp.role_id=mr.role_id
          join public.permissions p on p.id=rp.permission_id
          where mr.membership_id=m.id and mr.institution_id=m.institution_id and p.key='memberships.manage'
        ))
    )
  limit 1;
  if v_membership is null then
    raise exception using errcode='42501', message='import_trace_permission_required';
  end if;

  if exists(
    select 1 from public.audit_logs a
    where a.institution_id=p_institution_id
      and a.action='institution.import.batch_completed'
      and a.entity_type='institution_import_batch'
      and a.entity_id=p_batch_id::text
  ) then
    return jsonb_build_object('ok',true,'duplicate',true);
  end if;
  insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_institution_id,v_actor,'institution.import.batch_completed','institution_import_batch',p_batch_id::text,p_trace);
  return jsonb_build_object('ok',true,'duplicate',false);
end;
$$;

create or replace function public.export_institution_import_trace(p_institution_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean;
  v_result jsonb;
begin
  select exists(
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id
    where m.institution_id=p_institution_id and m.user_id=v_actor
      and m.status='active' and r.key='institution_admin'
  ) into v_allowed;
  if not v_allowed or coalesce(auth.jwt()->'app_metadata'->>'platform_role','')='superadmin' then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'batch_id',a.entity_id,'created_at',a.created_at,'trace',a.metadata
  ) order by a.created_at),'[]'::jsonb)
  into v_result
  from public.audit_logs a
  where a.institution_id=p_institution_id
    and a.action='institution.import.batch_completed'
    and a.entity_type='institution_import_batch';
  return v_result;
end;
$$;

create or replace function public.restore_institution_import_trace(
  p_institution_id uuid, p_trace jsonb, p_source_checksum text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean;
  v_item jsonb;
  v_mapping jsonb;
  v_count integer := 0;
  v_student_id uuid;
  v_guardian_id uuid;
  v_membership_id uuid;
  v_assignment_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
begin
  select exists(
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id
    where m.institution_id=p_institution_id and m.user_id=v_actor
      and m.status='active' and r.key='institution_admin'
  ) into v_allowed;
  if not v_allowed or coalesce(auth.jwt()->'app_metadata'->>'platform_role','')='superadmin' then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;
  if p_source_checksum is null or length(p_source_checksum)<>64
    or p_source_checksum !~ '^[0-9a-f]{64}'
    or jsonb_typeof(p_trace) is distinct from 'array'
    or pg_catalog.pg_column_size(p_trace)>1048576 then
    raise exception using errcode='22023', message='invalid_import_trace_archive';
  end if;

  for v_item in select value from jsonb_array_elements(p_trace)
  loop
    if length(coalesce(v_item->>'batch_id',''))<>36
      or coalesce(v_item->>'batch_id','') !~ '^[0-9a-f-]{36}'
      or jsonb_typeof(v_item->'trace') is distinct from 'object'
      or coalesce(v_item->'trace'->>'process_version','')<>'1.0.0'
      or coalesce(v_item->'trace'->>'dataset','') not in ('ciclos_lectivos','sedes','niveles','cursos','materias','divisiones','materias_por_curso','periodos_calificacion_propuesta','alumnos','personal_institucional','tutores','vinculos_tutor_alumno','asignaciones_personal_propuesta','personas_resumen')
      or jsonb_typeof(v_item->'trace'->'errors') is distinct from 'array'
      or jsonb_typeof(v_item->'trace'->'external_to_internal') is distinct from 'array'
      or (v_item->'trace')::text ~* '"(password|access_token|refresh_token|token|secret|authorization|email|auth_user_id)"[[:space:]]*:' then
      raise exception using errcode='22023', message='unsafe_import_trace_entry';
    end if;

    for v_mapping in select value from jsonb_array_elements(v_item->'trace'->'external_to_internal')
    loop
      if v_mapping->>'target_type'='student_guardian' then
        if length(coalesce(v_mapping->>'target_student_id',''))<>36
          or coalesce(v_mapping->>'target_student_id','') !~* '^[0-9a-f-]{36}'
          or length(coalesce(v_mapping->>'target_guardian_id',''))<>36
          or coalesce(v_mapping->>'target_guardian_id','') !~* '^[0-9a-f-]{36}'
          or length(coalesce(v_mapping->>'target_membership_id',''))<>36
          or coalesce(v_mapping->>'target_membership_id','') !~* '^[0-9a-f-]{36}'
          or v_mapping->>'target_id' is distinct from (v_mapping->>'target_student_id') || ':' || (v_mapping->>'target_guardian_id') then
          raise exception using errcode='23503', message='invalid_import_trace_guardian_link_ids';
        end if;
        v_student_id := (v_mapping->>'target_student_id')::uuid;
        v_guardian_id := (v_mapping->>'target_guardian_id')::uuid;
        v_membership_id := (v_mapping->>'target_membership_id')::uuid;
        if not exists(
          select 1 from public.student_guardians sg
          join public.students st on st.id=sg.student_id and st.institution_id=sg.institution_id
          join public.guardians g on g.id=sg.guardian_id and g.institution_id=sg.institution_id
          where sg.institution_id=p_institution_id
            and sg.student_id=v_student_id and sg.guardian_id=v_guardian_id
            and g.membership_id=v_membership_id
        ) then
          raise exception using errcode='23503', message='import_trace_guardian_link_outside_institution';
        end if;
      elsif v_mapping->>'target_type'='staff_assignment' then
        if length(coalesce(v_mapping->>'target_id',''))<>36
          or coalesce(v_mapping->>'target_id','') !~* '^[0-9a-f-]{36}'
          or length(coalesce(v_mapping->>'target_membership_id',''))<>36
          or coalesce(v_mapping->>'target_membership_id','') !~* '^[0-9a-f-]{36}'
          or coalesce(v_mapping->>'assignment_type','') not in ('teacher','prefect') then
          raise exception using errcode='23503', message='invalid_import_trace_staff_assignment_ids';
        end if;
        v_assignment_id := (v_mapping->>'target_id')::uuid;
        v_membership_id := (v_mapping->>'target_membership_id')::uuid;
        v_division_id := case when nullif(v_mapping->>'target_division_id','') is null then null::uuid else (v_mapping->>'target_division_id')::uuid end;
        v_course_subject_id := case when nullif(v_mapping->>'target_course_subject_id','') is null then null::uuid else (v_mapping->>'target_course_subject_id')::uuid end;
        if not exists(
          select 1 from public.staff_assignments sa
          where sa.id=v_assignment_id and sa.institution_id=p_institution_id
            and sa.membership_id=v_membership_id
            and sa.assignment_type=v_mapping->>'assignment_type'
            and sa.division_id is not distinct from v_division_id
            and sa.course_subject_id is not distinct from v_course_subject_id
        ) then
          raise exception using errcode='23503', message='import_trace_staff_assignment_outside_institution';
        end if;
      end if;
    end loop;

    if not exists(
      select 1 from public.audit_logs a
      where a.institution_id=p_institution_id
        and a.action='institution.import.batch_completed'
        and a.entity_type='institution_import_batch'
        and a.entity_id=(v_item->>'batch_id')
    ) then
      insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
      values(p_institution_id,v_actor,'institution.import.batch_completed','institution_import_batch',
        v_item->>'batch_id',
        (v_item->'trace') || jsonb_build_object(
          'restored_from_checksum',p_source_checksum,
          'original_created_at',v_item->>'created_at'
        ));
      v_count:=v_count+1;
    end if;
  end loop;
  return jsonb_build_object('ok',true,'trace_batches_restored',v_count);
end;
$$;

create or replace function public.resolve_institution_import_mappings(
  p_institution_id uuid, p_datasets text[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_result jsonb;
begin
  if v_actor is null or coalesce(auth.jwt()->'app_metadata'->>'platform_role','')='superadmin'
    or p_datasets is null or cardinality(p_datasets)<1 or cardinality(p_datasets)>5
    or exists(select 1 from unnest(p_datasets) as requested(dataset)
      where requested.dataset not in ('alumnos','tutores','personal_institucional','divisiones','materias_por_curso')) then
    raise exception using errcode='42501', message='invalid_import_mapping_scope';
  end if;
  if exists(
    select 1 from unnest(p_datasets) as requested(dataset)
    where not exists(
      select 1 from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id
      join public.role_permissions rp on rp.role_id=mr.role_id
      join public.permissions p on p.id=rp.permission_id
      where m.institution_id=p_institution_id and m.user_id=v_actor and m.status='active'
        and p.key=case
          when requested.dataset in ('alumnos','tutores') then 'students.manage'
          when requested.dataset='personal_institucional' then 'memberships.manage'
          when requested.dataset in ('divisiones','materias_por_curso') then 'institution.manage'
          else null
        end
    )
  ) then
    raise exception using errcode='42501', message='import_mapping_permission_required';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'batch_id',a.entity_id,'created_at',a.created_at,'trace',a.metadata
  ) order by a.created_at),'[]'::jsonb)
  into v_result
  from public.audit_logs a
  where a.institution_id=p_institution_id
    and a.action='institution.import.batch_completed'
    and a.entity_type='institution_import_batch'
    and a.metadata->>'dataset'=any(p_datasets);
  return v_result;
end;
$$;

revoke all on function public.record_institution_import_trace(uuid,uuid,jsonb) from public,anon;
revoke all on function public.export_institution_import_trace(uuid) from public,anon;
revoke all on function public.restore_institution_import_trace(uuid,jsonb,text) from public,anon;
revoke all on function public.resolve_institution_import_mappings(uuid,text[]) from public,anon;
grant execute on function public.record_institution_import_trace(uuid,uuid,jsonb) to authenticated;
grant execute on function public.export_institution_import_trace(uuid) to authenticated;
grant execute on function public.restore_institution_import_trace(uuid,jsonb,text) to authenticated;
grant execute on function public.resolve_institution_import_mappings(uuid,text[]) to authenticated;

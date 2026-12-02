-- Audit read-only Superadmin access to individual student records.
create or replace function public.platform_audit_workspace_student_read(
  p_institution_id uuid,
  p_student_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id, 'students.read') then
    raise exception 'Active Superadmin workspace with students.read required'
      using errcode = '42501';
  end if;

  if p_student_id is not null and not exists (
    select 1 from public.students s
    where s.id = p_student_id and s.institution_id = p_institution_id
  ) then
    raise exception 'Student is outside the active institution workspace'
      using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.students.read',
    'institution_workspace',
    p_institution_id::text,
    p_institution_id,
    case when p_student_id is null
      then 'Consulta del listado de alumnos en contexto institucional Superadministrador'
      else 'Consulta de un legajo de alumno en contexto institucional Superadministrador'
    end,
    'superadmin-students-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'student_id', p_student_id,
      'read_only', true,
      'identity_mode', 'global_superadmin'
    )
  );
  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_student_read(uuid, uuid) from public, anon;
grant execute on function public.platform_audit_workspace_student_read(uuid, uuid) to authenticated;

comment on function public.platform_audit_workspace_student_read(uuid, uuid) is
  'Audits read-only Superadmin access to institution-scoped student lists or individual records; does not create memberships or institutional roles.';

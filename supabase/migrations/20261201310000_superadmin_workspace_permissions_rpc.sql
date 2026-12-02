-- Resolve the effective Superadmin workspace capabilities on the server.
-- This returns allowlisted capabilities only; it never creates institutional roles or memberships.
create or replace function public.platform_list_workspace_permissions(
  p_institution_id uuid
)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_permissions text[];
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.has_active_superadmin_workspace(p_institution_id) then
    raise exception 'Active global Superadmin workspace required'
      using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.array_agg(candidate.permission_key order by candidate.permission_key),
    array[]::text[]
  )
  into v_permissions
  from pg_catalog.unnest(array[
    'institution.read','institution.manage','memberships.manage',
    'classroom.read','classroom.manage','classroom.grade','classroom.submit',
    'classroom.materials.edit','classroom.assignments.edit',
    'students.read','students.manage','students.link_membership',
    'attendance.read','attendance.manage','grades.read','grades.manage','reports.read',
    'prefect_notes.manage',
    'administrative_records.read','administrative_records.manage',
    'announcements.manage','admin_documents.read','admin_documents.manage',
    'academic_calendar.manage','academic_structure.manage','grading_scales.manage',
    'appointments.read','appointments.manage','messages.read','messages.manage',
    'notifications.read','notifications.manage','support.create','support.manage'
  ]::text[]) as candidate(permission_key)
  where private.has_institution_permission(p_institution_id, candidate.permission_key);

  return v_permissions;
end;
$function$;

revoke all on function public.platform_list_workspace_permissions(uuid) from public, anon;
grant execute on function public.platform_list_workspace_permissions(uuid) to authenticated;

comment on function public.platform_list_workspace_permissions(uuid) is
  'Returns only server-authorized allowlisted capabilities for the actor active global Superadmin workspace; does not create or impersonate institutional memberships or roles.';

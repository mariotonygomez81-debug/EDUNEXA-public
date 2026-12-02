-- Read-only institutional attendance oversight for Directivos and the
-- time-bounded global Superadmin workspace.
-- Repository migration only; never apply to hosted Supabase without approval.

create or replace function private.can_supervise_attendance(p_institution_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and private.has_institution_permission(p_institution_id, 'attendance.read')
  ) or exists (
    select 1
    from public.memberships m
    join public.institutions i
      on i.id = m.institution_id
     and i.status = 'active'
    join public.membership_roles mr
      on mr.membership_id = m.id
     and mr.institution_id = m.institution_id
    join public.roles r on r.id = mr.role_id
    where m.user_id = (select auth.uid())
      and m.institution_id = p_institution_id
      and m.status = 'active'
      and r.key in ('institution_admin', 'administrative', 'director')
      and private.has_institution_permission(p_institution_id, 'attendance.read')
  );
$function$;

revoke all on function private.can_supervise_attendance(uuid) from public, anon;
grant execute on function private.can_supervise_attendance(uuid) to authenticated;

comment on function private.can_supervise_attendance(uuid) is
  'Read-only attendance supervision for authorized institutional leadership or a live, institution-bound Superadmin workspace with attendance.read.';

create or replace function public.platform_audit_workspace_attendance_read(p_institution_id uuid)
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
    or not private.has_institution_permission(p_institution_id, 'attendance.read') then
    raise exception 'Active Superadmin workspace with attendance.read required'
      using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.attendance.read',
    'attendance',
    p_institution_id::text,
    p_institution_id,
    'Consulta de asistencia institucional y de Preceptoría en contexto Superadministrador',
    'superadmin-attendance-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'scope', 'institution',
      'access_mode', 'read_only'
    )
  );
  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_attendance_read(uuid) from public, anon;
grant execute on function public.platform_audit_workspace_attendance_read(uuid) to authenticated;

comment on function public.platform_audit_workspace_attendance_read(uuid) is
  'Appends an audit event before global Superadmin reads institutional attendance; requires the active institution workspace and attendance.read.';

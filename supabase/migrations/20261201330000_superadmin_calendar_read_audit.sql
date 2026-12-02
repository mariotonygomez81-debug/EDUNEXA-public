-- Permit audited read-only calendar supervision in the active global Superadmin workspace.
drop policy if exists academic_calendar_events_member_read on public.academic_calendar_events;
create policy academic_calendar_events_member_read
  on public.academic_calendar_events for select to authenticated
  using (
    private.can_read_academic_calendar_audience(institution_id, audience)
    or (
      private.has_active_superadmin_workspace(institution_id)
      and private.has_institution_permission(institution_id, 'academic_calendar.manage')
    )
  );

create or replace function public.platform_audit_workspace_calendar_read(
  p_institution_id uuid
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
    or not private.has_institution_permission(p_institution_id, 'academic_calendar.manage') then
    raise exception 'Active Superadmin workspace with calendar access required'
      using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.academic_calendar.read',
    'institution_workspace',
    p_institution_id::text,
    p_institution_id,
    'Consulta de calendario académico en contexto institucional Superadministrador',
    'superadmin-calendar-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'read_only', true,
      'identity_mode', 'global_superadmin',
      'audience_scope', 'all_institutional_events'
    )
  );
  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_calendar_read(uuid) from public, anon;
grant execute on function public.platform_audit_workspace_calendar_read(uuid) to authenticated;

comment on function public.platform_audit_workspace_calendar_read(uuid) is
  'Audits read-only Superadmin calendar access and requires the active institution workspace; it does not create or impersonate memberships or roles.';

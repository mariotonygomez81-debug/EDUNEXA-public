-- Permit audited, read-only access to published institutional announcements
-- from an active global Superadmin workspace. No membership or role is created.
drop policy if exists announcements_scoped_read on public.announcements;
create policy announcements_scoped_read
on public.announcements
for select
to authenticated
using (
  private.can_read_announcement(id, institution_id)
  or (
    private.has_active_superadmin_workspace(institution_id)
    and private.has_institution_permission(institution_id, 'announcements.manage')
    and published_at is not null
    and published_at <= now()
    and (expires_at is null or expires_at > now())
  )
);

create or replace function public.platform_audit_workspace_announcements_read(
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
    or not private.has_institution_permission(p_institution_id, 'announcements.manage') then
    raise exception 'Active global Superadmin workspace with announcements.manage required'
      using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.announcements.read',
    'institution_workspace',
    p_institution_id::text,
    p_institution_id,
    'Consulta de anuncios publicados en contexto global Superadministrador',
    'superadmin-announcements-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'identity_mode', 'global_superadmin',
      'read_only', true,
      'scope', 'published_nonexpired_announcements'
    )
  );

  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_announcements_read(uuid) from public, anon;
grant execute on function public.platform_audit_workspace_announcements_read(uuid) to authenticated;

comment on function public.platform_audit_workspace_announcements_read(uuid) is
  'Audits read-only access to published, non-expired announcements in an active global Superadmin workspace; does not create or impersonate institutional memberships or roles.';

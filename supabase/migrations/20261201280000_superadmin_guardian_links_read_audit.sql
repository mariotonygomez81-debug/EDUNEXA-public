-- Audit Superadmin access to student identities and student–guardian links.
-- Repository-only migration. Do not apply to hosted Supabase without explicit approval.

create or replace function public.platform_audit_workspace_guardian_links_read(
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
    or not private.has_institution_permission(p_institution_id, 'students.read') then
    raise exception 'Active Superadmin workspace with students.read required' using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.guardian_links.read',
    'institution_workspace',
    p_institution_id::text,
    p_institution_id,
    'Consulta de identidades de alumnos y vínculos familiares desde el portal Tutor',
    'superadmin-guardian-links-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'identity_mode', 'global_superadmin',
      'access_mode', 'read_only'
    )
  );

  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_guardian_links_read(uuid) from public, anon;
grant execute on function public.platform_audit_workspace_guardian_links_read(uuid) to authenticated;

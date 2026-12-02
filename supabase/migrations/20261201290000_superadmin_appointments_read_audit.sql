-- Audit Superadmin reads of institutional appointments.
-- Repository-only migration. Do not apply to hosted Supabase without explicit approval.

create or replace function public.platform_audit_workspace_appointments_read(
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
    or not private.has_institution_permission(p_institution_id, 'appointments.read') then
    raise exception 'Active Superadmin workspace with appointments.read required' using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.appointments.read',
    'institution_workspace',
    p_institution_id::text,
    p_institution_id,
    'Consulta de citaciones institucionales en contexto Superadministrador',
    'superadmin-appointments-read-' || pg_catalog.gen_random_uuid()::text,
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

revoke all on function public.platform_audit_workspace_appointments_read(uuid) from public, anon;
grant execute on function public.platform_audit_workspace_appointments_read(uuid) to authenticated;

-- Audited read access for the global Superadmin in the Aula Virtual.
-- This is repository-only; it must not be applied to hosted Supabase without authorization.
create or replace function public.platform_audit_workspace_classroom_read(
  p_institution_id uuid,
  p_classroom_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_classroom_institution_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id, 'classroom.read') then
    raise exception 'Active Superadmin workspace with classroom.read required'
      using errcode = '42501';
  end if;

  if p_classroom_id is not null then
    select vc.institution_id
      into v_classroom_institution_id
    from public.virtual_classrooms vc
    where vc.id = p_classroom_id;

    if v_classroom_institution_id is distinct from p_institution_id then
      raise exception 'Classroom does not belong to the active institution workspace'
        using errcode = '42501';
    end if;
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.classroom.read',
    case when p_classroom_id is null then 'classroom_workspace' else 'virtual_classroom' end,
    coalesce(p_classroom_id::text, p_institution_id::text),
    p_institution_id,
    'Consulta de Aula Virtual en contexto institucional Superadministrador',
    'superadmin-classroom-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'institution_id', p_institution_id,
      'classroom_id', p_classroom_id
    )
  );
  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_classroom_read(uuid,uuid) from public, anon;
grant execute on function public.platform_audit_workspace_classroom_read(uuid,uuid) to authenticated;

comment on function public.platform_audit_workspace_classroom_read(uuid,uuid) is
  'Audits global Superadmin access to Aula Virtual only within an active, authorized institution workspace; does not grant membership or classroom capabilities.';

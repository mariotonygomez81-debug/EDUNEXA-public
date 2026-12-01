-- Append-only audit entries for rejected Superadmin institutional actions in
-- Citations, Messaging, Preceptoría and Administrativos.
-- Repository-only migration. Do not apply to hosted Supabase without explicit authorization.

create or replace function public.platform_audit_rejected_module_action(
  p_module_key text,
  p_action_key text,
  p_institution_slug text,
  p_request_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_institution_id uuid;
begin
  if p_module_key is null
    or p_action_key is null
    or p_module_key not in ('appointments','messages','administrative_records','prefect_novelties')
    or p_action_key not in (
      'appointments.respond',
      'appointments.create',
      'appointments.update_invalid',
      'appointments.update',
      'messages.conversation.create',
      'messages.send',
      'messages.mark_read',
      'administrative_records.create',
      'administrative_records.update',
      'prefect_novelties.create',
      'prefect_novelties.update'
    )
    or pg_catalog.length(coalesce(p_institution_slug,'')) > 80
    or p_request_id is null
    or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
    or (p_module_key='appointments' and p_action_key not like 'appointments.%')
    or (p_module_key='messages' and p_action_key not like 'messages.%')
    or (p_module_key='administrative_records' and p_action_key not like 'administrative_records.%')
    or (p_module_key='prefect_novelties' and p_action_key not like 'prefect_novelties.%') then
    raise exception using errcode='22023', message='invalid_rejected_module_action_audit';
  end if;

  select i.id into v_institution_id
  from public.institutions i
  where i.slug = nullif(pg_catalog.btrim(p_institution_slug),'')
  limit 1;

  perform private.platform_audit_append(
    'platform.superadmin.module_action.denied',
    p_module_key,
    v_institution_id::text,
    null,
    'Intento de acción institucional no permitida al Superadministrador',
    p_request_id,
    'denied',
    pg_catalog.jsonb_build_object(
      'actor_user_id',v_actor,
      'module',p_module_key,
      'attempted_action',p_action_key,
      'institution_slug',nullif(pg_catalog.btrim(p_institution_slug),''),
      'institution_resolved',v_institution_id is not null
    )
  );
  return true;
end;
$$;

revoke all on function public.platform_audit_rejected_module_action(text,text,text,text) from public,anon;
grant execute on function public.platform_audit_rejected_module_action(text,text,text,text) to authenticated;

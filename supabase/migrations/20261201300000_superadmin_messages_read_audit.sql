-- Audit global Superadmin reads of institutional messaging without creating memberships.
create or replace function public.platform_audit_workspace_messages_read(
  p_institution_id uuid,
  p_conversation_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_action text;
  v_target_type text;
  v_target_id text;
begin
  if v_actor is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.has_active_superadmin_workspace(p_institution_id)
     or not private.has_institution_permission(p_institution_id, 'messages.read') then
    raise exception 'Active Superadmin workspace with messages.read required'
      using errcode = '42501';
  end if;

  if p_conversation_id is not null and not exists (
    select 1
    from public.conversations c
    where c.id = p_conversation_id
      and c.institution_id = p_institution_id
  ) then
    raise exception 'Conversation is outside the active institution workspace'
      using errcode = '42501';
  end if;

  if p_conversation_id is null then
    v_action := 'platform.superadmin.messages.list.read';
    v_target_type := 'institution_workspace';
    v_target_id := p_institution_id::text;
  else
    v_action := 'platform.superadmin.messages.conversation.read';
    v_target_type := 'conversation';
    v_target_id := p_conversation_id::text;
  end if;

  perform private.platform_audit_append(
    v_action,
    v_target_type,
    v_target_id,
    p_institution_id,
    'Consulta de mensajería institucional en contexto global Superadministrador',
    'superadmin-messages-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', v_actor,
      'identity_mode', 'global_superadmin',
      'access_mode', 'read_only',
      'conversation_id', p_conversation_id
    )
  );

  return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_messages_read(uuid, uuid) from public, anon;
grant execute on function public.platform_audit_workspace_messages_read(uuid, uuid) to authenticated;

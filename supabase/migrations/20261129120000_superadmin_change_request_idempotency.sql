-- Add durable idempotency to Superadministrator grant/revoke requests.
-- Versioned only: do not apply to hosted Supabase without explicit authorization.

drop function if exists public.platform_create_superadmin_change(uuid,text,text,text);

create or replace function public.platform_create_superadmin_change(
  p_target_user_id uuid,
  p_action text,
  p_reason text,
  p_request_id text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_claim jsonb;
  v_id uuid;
  v_result jsonb;
begin
  if p_action not in ('grant','revoke')
    or p_target_user_id is null
    or p_target_user_id = v_actor
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) < 12
    or pg_catalog.length(p_reason) > 1000 then
    raise exception using errcode='22023',message='invalid_superadmin_change_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'superadmin.change.request',
    pg_catalog.jsonb_build_object(
      'target_user_id',p_target_user_id,
      'action',p_action,
      'reason',pg_catalog.btrim(p_reason)
    )
  );
  if v_claim->>'claimed'='false' then
    return (v_claim->'result'->>'request_id')::uuid;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('edunexa-platform-superadmin-global'));

  if not exists(select 1 from auth.users where id=p_target_user_id) then
    raise exception using errcode='P0002',message='auth_user_not_found';
  end if;
  if p_action='grant' and exists(
    select 1 from auth.users where id=p_target_user_id
      and raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='23505',message='user_is_already_superadmin';
  end if;
  if p_action='revoke' and not exists(
    select 1 from auth.users where id=p_target_user_id
      and raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='23514',message='target_is_not_superadmin';
  end if;
  if p_action='revoke' and (
    select count(*) from auth.users where raw_app_meta_data->>'platform_role'='superadmin'
  ) <= 1 then
    raise exception using errcode='23514',message='cannot_revoke_last_superadmin';
  end if;

  insert into private.platform_superadmin_change_requests(
    target_user_id,requested_action,requested_by,reason
  )
  values(p_target_user_id,p_action,v_actor,pg_catalog.btrim(p_reason))
  returning id into v_id;

  perform private.platform_audit_append(
    'platform.superadmin.change.request',
    'superadmin_change',
    v_id::text,
    null,
    p_reason,
    p_request_id,
    'success',
    pg_catalog.jsonb_build_object('target_user_id',p_target_user_id,'requested_action',p_action)
  );

  v_result := pg_catalog.jsonb_build_object('request_id',v_id);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_id;
end;
$$;

revoke all on function public.platform_create_superadmin_change(uuid,text,text,text,text) from public,anon;
grant execute on function public.platform_create_superadmin_change(uuid,text,text,text,text) to authenticated;

-- Approval is also replay-safe: the same actor/key returns the original approval result.
drop function if exists public.platform_approve_superadmin_change(uuid,text);

create or replace function public.platform_approve_superadmin_change(
  p_request_id uuid,
  p_audit_request_id text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_row private.platform_superadmin_change_requests%rowtype;
  v_claim jsonb;
  v_result jsonb;
begin
  if p_request_id is null then
    raise exception using errcode='22023',message='invalid_superadmin_request_id';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'superadmin.change.approve',
    pg_catalog.jsonb_build_object('request_id',p_request_id)
  );
  if v_claim->>'claimed'='false' then
    return v_claim->'result';
  end if;

  select * into v_row
  from private.platform_superadmin_change_requests
  where id=p_request_id
  for update;

  if not found or v_row.status<>'pending' then
    raise exception using errcode='P0002',message='pending_superadmin_request_not_found';
  end if;
  if v_row.requested_by=v_actor or v_row.target_user_id=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;

  update private.platform_superadmin_change_requests
  set status='approved',approved_by=v_actor,approved_at=pg_catalog.now()
  where id=p_request_id;

  v_result := pg_catalog.jsonb_build_object(
    'id',p_request_id,'status','approved',
    'target_user_id',v_row.target_user_id,'action',v_row.requested_action
  );

  perform private.platform_audit_append(
    'platform.superadmin.change.approve',
    'superadmin_change',
    p_request_id::text,
    null,
    'Aprobación independiente de cambio de privilegio global',
    p_audit_request_id,
    'success',
    pg_catalog.jsonb_build_object('target_user_id',v_row.target_user_id,'requested_action',v_row.requested_action)
  );

  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_approve_superadmin_change(uuid,text,text) from public,anon;
grant execute on function public.platform_approve_superadmin_change(uuid,text,text) to authenticated;

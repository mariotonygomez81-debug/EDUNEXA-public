-- Add replay-safe independent approval for global Superadmin privilege changes.
-- Versioned migration; apply to the configured hosted project only through the approved deploy flow.

create or replace function public.platform_approve_superadmin_change_idempotent(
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
  v_claim jsonb;
  v_result jsonb;
begin
  if p_request_id is null
    or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128 then
    raise exception using errcode='22023',message='invalid_superadmin_approval_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'platform.superadmin.change.approve',
    pg_catalog.jsonb_build_object('request_id',p_request_id)
  );
  if coalesce((v_claim->>'claimed')::boolean,false) is false then
    return v_claim->'result';
  end if;

  v_result := public.platform_approve_superadmin_change(p_request_id,p_audit_request_id);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_approve_superadmin_change_idempotent(uuid,text,text) from public,anon;
grant execute on function public.platform_approve_superadmin_change_idempotent(uuid,text,text) to authenticated;

comment on function public.platform_approve_superadmin_change_idempotent(uuid,text,text) is
'Idempotent wrapper for two-person Superadmin privilege approval; preserves the original independent-approver checks.';

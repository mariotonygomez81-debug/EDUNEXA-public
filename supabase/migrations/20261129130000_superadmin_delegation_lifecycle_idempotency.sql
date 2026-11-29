-- Delegated access: replay-safe approval/revocation and complete lifecycle projection.
-- Repository-only migration. Do not apply to hosted Supabase without explicit authorization.

create or replace function public.platform_approve_delegation_idempotent(
  p_delegation_id uuid,
  p_request_id text,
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
  if p_delegation_id is null or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128 then
    raise exception using errcode='22023',message='invalid_delegation_approval_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'platform.delegation.approve',
    pg_catalog.jsonb_build_object('delegation_id',p_delegation_id)
  );
  if coalesce((v_claim->>'claimed')::boolean,false) is false then
    return v_claim->'result';
  end if;

  v_result := public.platform_approve_delegation(p_delegation_id,p_request_id);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_revoke_delegation_idempotent(
  p_delegation_id uuid,
  p_reason text,
  p_request_id text,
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
  if p_delegation_id is null
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) < 12
    or pg_catalog.length(p_reason) > 1000
    or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128 then
    raise exception using errcode='22023',message='invalid_delegation_revocation_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'platform.delegation.revoke',
    pg_catalog.jsonb_build_object(
      'delegation_id',p_delegation_id,
      'reason',pg_catalog.btrim(p_reason)
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false) is false then
    return v_claim->'result';
  end if;

  v_result := public.platform_revoke_delegation(
    p_delegation_id,
    pg_catalog.btrim(p_reason),
    p_request_id
  );
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

-- Return the full lifecycle facts already stored on the delegation row.
-- Expiration remains a derived display state; this read does not mutate records.
create or replace function public.platform_list_delegations()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',d.id,
    'institution_id',d.institution_id,
    'institution_name',i.display_name,
    'institution_slug',i.slug,
    'requested_by',d.requested_by,
    'approved_by',d.approved_by,
    'reason',d.reason,
    'status',case
      when d.status='active' and d.expires_at<=pg_catalog.now() then 'expired'
      else d.status
    end,
    'expires_at',d.expires_at,
    'module_scope',d.module_scope,
    'created_at',d.created_at,
    'approved_at',d.approved_at,
    'revoked_at',d.revoked_at
  ) order by d.created_at desc),'[]'::jsonb)
  into v_result
  from private.platform_delegations d
  join public.institutions i on i.id=d.institution_id;

  perform private.platform_audit_append(
    'platform.delegations.list',
    'delegations',
    null,
    null,
    'Consulta del registro de accesos delegados',
    'delegations-list-'||pg_catalog.txid_current()::text,
    'success',
    pg_catalog.jsonb_build_object('count',pg_catalog.jsonb_array_length(v_result))
  );
  return v_result;
end;
$$;

revoke all on function public.platform_approve_delegation_idempotent(uuid,text,text) from public,anon;
revoke all on function public.platform_revoke_delegation_idempotent(uuid,text,text,text) from public,anon;
grant execute on function public.platform_approve_delegation_idempotent(uuid,text,text) to authenticated;
grant execute on function public.platform_revoke_delegation_idempotent(uuid,text,text,text) to authenticated;

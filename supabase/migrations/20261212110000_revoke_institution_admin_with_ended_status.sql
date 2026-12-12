-- Revoke an institution administrator using the membership lifecycle's canonical terminal state.
-- public.memberships.memberships_status_check permits 'ended', not 'inactive'.
create or replace function public.platform_revoke_institution_admin(
  p_institution_id uuid,p_membership_id uuid,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid:=private.require_platform_superadmin();
  v_claim jsonb;
  v_target uuid;
  v_role_id uuid;
  v_count integer;
  v_result jsonb;
begin
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,'')))<12 then
    raise exception using errcode='22023',message='reason_required';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'institution.admin.revoke',
    pg_catalog.jsonb_build_object('institution',p_institution_id,'membership',p_membership_id,'reason',p_reason));
  if v_claim->>'claimed'='false' then return v_claim->'result'; end if;
  perform 1 from public.institutions where id=p_institution_id for update;
  if not found then raise exception using errcode='P0002',message='institution_not_found'; end if;
  select user_id into v_target
  from public.memberships
  where id=p_membership_id and institution_id=p_institution_id and status='active'
  for update;
  if not found then raise exception using errcode='P0002',message='active_admin_membership_not_found'; end if;
  if v_target=v_actor then raise exception using errcode='42501',message='self_revocation_forbidden'; end if;
  select id into v_role_id from public.roles where key='institution_admin';
  if not exists(
    select 1 from public.membership_roles
    where membership_id=p_membership_id and institution_id=p_institution_id and role_id=v_role_id
  ) then
    raise exception using errcode='42501',message='membership_is_not_institution_admin';
  end if;
  select count(*) into v_count
  from public.memberships m
  join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
  where m.institution_id=p_institution_id and m.status='active' and mr.role_id=v_role_id;
  if v_count<=1 then
    raise exception using errcode='23514',message='cannot_revoke_last_institution_admin';
  end if;

  update public.memberships set status='ended'
  where id=p_membership_id and institution_id=p_institution_id;
  v_result:=pg_catalog.jsonb_build_object(
    'membership_id',p_membership_id,'institution_id',p_institution_id,'status','ended'
  );
  perform private.platform_audit_append(
    'platform.institution.admin.revoke','membership',p_membership_id::text,p_institution_id,p_reason,p_request_id,'success',
    pg_catalog.jsonb_build_object('target_user_id',v_target,'role','institution_admin')
  );
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_revoke_institution_admin(uuid,uuid,text,text,text) from public,anon;
grant execute on function public.platform_revoke_institution_admin(uuid,uuid,text,text,text) to authenticated;

-- Exact, read-only audit lookup for institutional membership targets.
-- Repository migration only; do not apply to hosted Supabase without explicit authorization.

create index if not exists platform_audit_events_membership_target_cursor_idx
  on private.platform_audit_events (target_type, target_id, occurred_at desc, id desc)
  where target_type = 'membership';

create or replace function public.platform_list_audit_events_by_membership_v1(
  p_membership_id uuid,
  p_limit integer default 50,
  p_before timestamptz default null,
  p_before_id uuid default null,
  p_request_id text default null
)
returns table(
  id uuid,
  occurred_at timestamptz,
  actor_user_id uuid,
  action text,
  target_type text,
  target_id text,
  institution_id uuid,
  reason text,
  request_id text,
  outcome text,
  metadata_redacted jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_institution_id uuid;
  v_request_id text := coalesce(p_request_id, 'audit-membership-' || pg_catalog.gen_random_uuid()::text);
begin
  if p_membership_id is null
    or p_limit is null or p_limit < 1 or p_limit > 100
    or (p_before_id is not null and p_before is null)
    or v_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode = '22023', message = 'invalid_membership_audit_filters';
  end if;

  select m.institution_id into v_institution_id
  from public.memberships m
  where m.id = p_membership_id;

  if not found then
    raise exception using errcode = 'P0002', message = 'membership_not_found';
  end if;

  perform private.platform_audit_append(
    'platform.audit.membership.read',
    'membership_audit_collection',
    p_membership_id::text,
    v_institution_id,
    'Consulta exacta de eventos auditados por membresía',
    v_request_id,
    'success',
    pg_catalog.jsonb_build_object('limit', p_limit, 'cursor_used', p_before is not null)
  );

  return query
  select e.id, e.occurred_at, e.actor_user_id, e.action, e.target_type, e.target_id,
    e.institution_id, e.reason, e.request_id, e.outcome, e.metadata_redacted
  from private.platform_audit_events e
  where e.target_type = 'membership'
    and e.target_id = p_membership_id::text
    and (
      p_before is null
      or (p_before_id is null and e.occurred_at < p_before)
      or (p_before_id is not null and (e.occurred_at, e.id) < (p_before, p_before_id))
    )
  order by e.occurred_at desc, e.id desc
  limit p_limit;
end;
$$;

revoke all on function public.platform_list_audit_events_by_membership_v1(uuid,integer,timestamptz,uuid,text) from public, anon;
grant execute on function public.platform_list_audit_events_by_membership_v1(uuid,integer,timestamptz,uuid,text) to authenticated;

comment on function public.platform_list_audit_events_by_membership_v1(uuid,integer,timestamptz,uuid,text) is
  'Superadmin-only exact lookup of append-only audit events with target_type=membership and target_id=membership UUID; every query is itself audited.';

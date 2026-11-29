-- EDUNEXA: versioned, idempotent audit registration and exact history for identity coverage exports.
-- Repository migration only. Do not apply to hosted Supabase without explicit authorization.

create index if not exists platform_audit_identity_coverage_exports_cursor_idx
  on private.platform_audit_events (target_type, target_id, action, occurred_at desc, id desc)
  where target_type = 'auth_user'
    and action = 'platform.identity.coverage.export.registered';

create or replace function public.platform_register_identity_coverage_export_v1(
  p_identity_user_id uuid,
  p_scope text,
  p_counts jsonb,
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
  v_event_id uuid;
  v_occurred_at timestamptz;
  v_counts jsonb := coalesce(p_counts, '{}'::jsonb);
  v_key text;
  v_allowed_keys text[] := array[
    'actor_events_loaded',
    'actor_queries_total',
    'actor_pages_pending',
    'actor_errors',
    'membership_queries_total',
    'membership_queries_loaded',
    'membership_queries_not_queried',
    'membership_queries_in_progress',
    'membership_queries_errors',
    'membership_queries_pending_pages',
    'membership_events_loaded_by_source',
    'membership_errors_with_detail',
    'memberships_loaded',
    'memberships_pages_pending',
    'memberships_query_loading',
    'memberships_query_errors',
    'unique_timeline_events'
  ];
  v_required_reason constant text := 'Registro de exportación de cobertura de identidad';
  v_result jsonb;
begin
  if p_identity_user_id is null
    or p_scope is distinct from 'coverage_summary'
    or pg_catalog.jsonb_typeof(v_counts) is distinct from 'object'
    or pg_catalog.jsonb_object_length(v_counts) <> pg_catalog.array_length(v_allowed_keys, 1)
    or coalesce(p_request_id, '') !~ '^[0-9a-fA-F-]{36}$'
    or p_idempotency_key is null
    or p_idempotency_key !~ '^[A-Za-z0-9._:-]{16,128}$' then
    raise exception using errcode = '22023', message = 'invalid_identity_coverage_export';
  end if;

  if not exists (select 1 from auth.users u where u.id = p_identity_user_id) then
    raise exception using errcode = 'P0002', message = 'identity_user_not_found';
  end if;

  for v_key in select pg_catalog.jsonb_object_keys(v_counts)
  loop
    if not (v_key = any(v_allowed_keys))
      or pg_catalog.jsonb_typeof(v_counts -> v_key) is distinct from 'number'
      or (v_counts ->> v_key) !~ '^[0-9]{1,10}$'
      or (v_counts ->> v_key)::numeric > 2147483647 then
      raise exception using errcode = '22023', message = 'invalid_identity_coverage_export_counts';
    end if;
  end loop;

  foreach v_key in array v_allowed_keys
  loop
    if not (v_counts ? v_key) then
      raise exception using errcode = '22023', message = 'incomplete_identity_coverage_export_counts';
    end if;
  end loop;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'platform.identity.coverage.export.register',
    pg_catalog.jsonb_build_object(
      'identity_user_id', p_identity_user_id,
      'scope', p_scope,
      'counts', v_counts
    )
  );

  if coalesce((v_claim ->> 'claimed')::boolean, false) = false then
    return v_claim -> 'result';
  end if;

  v_event_id := private.platform_audit_append(
    'platform.identity.coverage.export.registered',
    'auth_user',
    p_identity_user_id::text,
    null,
    v_required_reason,
    p_request_id,
    'success',
    pg_catalog.jsonb_build_object(
      'scope', p_scope,
      'format', 'csv',
      'counts', v_counts,
      'registration_status', 'recorded'
    )
  );

  select e.occurred_at into v_occurred_at
  from private.platform_audit_events e
  where e.id = v_event_id;

  v_result := pg_catalog.jsonb_build_object(
    'id', v_event_id,
    'occurred_at', v_occurred_at,
    'actor_user_id', v_actor,
    'action', 'platform.identity.coverage.export.registered',
    'target_type', 'auth_user',
    'target_id', p_identity_user_id::text,
    'institution_id', null,
    'reason', v_required_reason,
    'request_id', p_request_id,
    'outcome', 'success',
    'metadata_redacted', pg_catalog.jsonb_build_object(
      'scope', p_scope,
      'format', 'csv',
      'counts', v_counts,
      'registration_status', 'recorded'
    ),
    'registration_status', 'recorded'
  );

  perform private.platform_idempotency_complete(v_actor, p_idempotency_key, v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_register_identity_coverage_export_v1(uuid,text,jsonb,text,text) from public, anon;
grant execute on function public.platform_register_identity_coverage_export_v1(uuid,text,jsonb,text,text) to authenticated;

create or replace function public.platform_list_identity_coverage_exports_v1(
  p_identity_user_id uuid,
  p_limit integer default 20,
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
  v_request_id text := coalesce(p_request_id, 'identity-export-history-' || pg_catalog.gen_random_uuid()::text);
begin
  if p_identity_user_id is null
    or p_limit is null or p_limit < 1 or p_limit > 51
    or (p_before_id is not null and p_before is null)
    or v_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode = '22023', message = 'invalid_identity_coverage_export_history_filters';
  end if;

  perform private.platform_audit_append(
    'platform.identity.coverage.export.history.read',
    'auth_user',
    p_identity_user_id::text,
    null,
    'Consulta del historial de exportaciones de cobertura por identidad',
    v_request_id,
    'success',
    pg_catalog.jsonb_build_object('limit', p_limit, 'cursor_used', p_before is not null)
  );

  return query
  select e.id, e.occurred_at, e.actor_user_id, e.action, e.target_type, e.target_id,
    e.institution_id, e.reason, e.request_id, e.outcome, e.metadata_redacted
  from private.platform_audit_events e
  where e.action = 'platform.identity.coverage.export.registered'
    and e.target_type = 'auth_user'
    and e.target_id = p_identity_user_id::text
    and (
      p_before is null
      or (p_before_id is null and e.occurred_at < p_before)
      or (p_before_id is not null and (e.occurred_at, e.id) < (p_before, p_before_id))
    )
  order by e.occurred_at desc, e.id desc
  limit p_limit;
end;
$$;

revoke all on function public.platform_list_identity_coverage_exports_v1(uuid,integer,timestamptz,uuid,text) from public, anon;
grant execute on function public.platform_list_identity_coverage_exports_v1(uuid,integer,timestamptz,uuid,text) to authenticated;

comment on function public.platform_register_identity_coverage_export_v1(uuid,text,jsonb,text,text) is
  'Registers a server-confirmed identity coverage export manifest in the append-only platform audit log. Success confirms registration, not that the browser saved the file.';
comment on function public.platform_list_identity_coverage_exports_v1(uuid,integer,timestamptz,uuid,text) is
  'Superadmin-only exact, paginated lookup of registered identity coverage exports; every history query is itself appended to the platform audit log.';

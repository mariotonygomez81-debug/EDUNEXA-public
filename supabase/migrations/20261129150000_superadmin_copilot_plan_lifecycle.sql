-- Complete the existing Groq Copilot persistence/read contract and make
-- plan creation and independent approval replay-safe.
-- Repository-only migration. Do not apply to hosted Supabase without explicit authorization.

create or replace function public.platform_list_ai_change_plans()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.require_platform_superadmin();

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,
    'provider',p.provider,
    'instruction',p.instruction_redacted,
    'status',p.status,
    'created_at',p.created_at,
    'requested_by',p.requested_by,
    'approved_by',p.approved_by,
    'approved_at',p.approved_at,
    'executed_at',p.executed_at,
    'execution_summary',p.execution_summary,
    'plan',p.plan
  ) order by p.created_at desc,p.id desc),'[]'::jsonb)
  into v_result
  from private.platform_ai_change_plans p;

  perform private.platform_audit_append(
    'platform.copilot.plan.list',
    'ai_change_plans',
    null,
    null,
    'Consulta del historial de planes del Copiloto EDUNEXA',
    'copilot-plan-list-'||pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object('count',pg_catalog.jsonb_array_length(v_result))
  );
  return v_result;
end;
$$;

create or replace function public.platform_create_ai_change_plan_idempotent(
  p_instruction_redacted text,
  p_plan jsonb,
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
  v_id uuid;
  v_result jsonb;
begin
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_instruction_redacted,''))) not between 12 and 4000
    or pg_catalog.jsonb_typeof(p_plan)<>'object'
    or p_plan->>'provider'<>'groq'
    or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128
    or p_request_id is null
    or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode='22023',message='invalid_groq_change_plan_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'copilot.plan.create',
    pg_catalog.jsonb_build_object(
      'instruction',p_instruction_redacted,
      'plan',p_plan
    )
  );
  if v_claim->>'claimed'='false' then
    return v_claim->'result';
  end if;

  v_id := public.platform_create_ai_change_plan(p_instruction_redacted,p_plan);
  select pg_catalog.jsonb_build_object(
    'id',p.id,
    'provider',p.provider,
    'instruction',p.instruction_redacted,
    'status',p.status,
    'created_at',p.created_at,
    'requested_by',p.requested_by,
    'approved_by',p.approved_by,
    'approved_at',p.approved_at,
    'executed_at',p.executed_at,
    'execution_summary',p.execution_summary,
    'plan',p.plan
  ) into v_result
  from private.platform_ai_change_plans p
  where p.id=v_id;

  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_ai_change_plan_idempotent(
  p_plan_id uuid,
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
  if p_plan_id is null
    or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128
    or p_request_id is null
    or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode='22023',message='invalid_ai_plan_approval_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'copilot.plan.approve',
    pg_catalog.jsonb_build_object('plan_id',p_plan_id)
  );
  if v_claim->>'claimed'='false' then
    return v_claim->'result';
  end if;

  v_result := public.platform_approve_ai_change_plan(p_plan_id,p_request_id);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_ai_change_plans() from public,anon;
revoke all on function public.platform_create_ai_change_plan_idempotent(text,jsonb,text,text) from public,anon;
revoke all on function public.platform_approve_ai_change_plan_idempotent(uuid,text,text) from public,anon;
grant execute on function public.platform_list_ai_change_plans() to authenticated;
grant execute on function public.platform_create_ai_change_plan_idempotent(text,jsonb,text,text) to authenticated;
grant execute on function public.platform_approve_ai_change_plan_idempotent(uuid,text,text) to authenticated;

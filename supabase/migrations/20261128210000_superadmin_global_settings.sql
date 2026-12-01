-- EDUNEXA global settings: persistent, versioned, audited and Superadmin-only.
-- Repository migration only. Do not apply to hosted Supabase without explicit authorization.

create table if not exists private.platform_global_settings (
  setting_key text primary key,
  setting_value jsonb not null,
  value_version bigint not null default 1 check (value_version > 0),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default pg_catalog.now(),
  reason text not null,
  request_id text not null
);
alter table private.platform_global_settings enable row level security;
revoke all on private.platform_global_settings from public, anon, authenticated;

create table if not exists private.platform_global_setting_change_requests (
  id uuid primary key default gen_random_uuid(),
  setting_key text not null,
  setting_value jsonb not null,
  expected_version bigint not null check (expected_version >= 0),
  requested_by uuid not null references auth.users(id) on delete restrict,
  approved_by uuid references auth.users(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','approved','applied','conflict','rejected')),
  reason text not null,
  request_id text not null,
  created_at timestamptz not null default pg_catalog.now(),
  approved_at timestamptz,
  applied_at timestamptz
);
create index if not exists platform_global_setting_requests_status_idx
  on private.platform_global_setting_change_requests(status,created_at desc);
alter table private.platform_global_setting_change_requests enable row level security;
revoke all on private.platform_global_setting_change_requests from public, anon, authenticated;

create or replace function private.platform_global_setting_is_sensitive(p_key text)
returns boolean language sql immutable set search_path=''
as $$
  select p_key in ('defaults.locale','defaults.timezone','platform.feature_defaults',
    'platform.upload_limits','platform.notification_defaults','platform.maintenance_mode');
$$;
revoke all on function private.platform_global_setting_is_sensitive(text) from public,anon,authenticated;

create or replace function private.platform_validate_global_setting(p_key text,p_value jsonb)
returns boolean language plpgsql immutable set search_path=''
as $$
begin
  if p_key='defaults.locale' then
    return jsonb_typeof(p_value)='string' and p_value#>>'{}' in ('es-AR','es','en');
  elsif p_key='defaults.timezone' then
    return jsonb_typeof(p_value)='string' and length(p_value#>>'{}') between 3 and 80;
  elsif p_key='platform.support_contact' then
    return jsonb_typeof(p_value)='string' and length(btrim(p_value#>>'{}')) between 3 and 160;
  elsif p_key='platform.maintenance_notice' then
    return jsonb_typeof(p_value)='string' and length(p_value#>>'{}')<=1000;
  elsif p_key in ('platform.feature_defaults','platform.upload_limits','platform.notification_defaults') then
    return jsonb_typeof(p_value)='object' and octet_length(p_value::text)<=12000;
  elsif p_key='platform.maintenance_mode' then
    return jsonb_typeof(p_value)='boolean';
  end if;
  return false;
end;
$$;
revoke all on function private.platform_validate_global_setting(text,jsonb) from public,anon,authenticated;

create or replace function public.platform_list_global_settings()
returns table(setting_key text,setting_value jsonb,value_version bigint,updated_by uuid,updated_at timestamptz,reason text)
language plpgsql security definer set search_path=''
as $$
begin
  perform private.require_platform_superadmin();
  perform private.platform_audit_append('platform.settings.read','global_settings',null,null,
    'Consulta de configuración global','settings-read-'||gen_random_uuid()::text,'success','{}'::jsonb);
  return query select s.setting_key,s.setting_value,s.value_version,s.updated_by,s.updated_at,s.reason
    from private.platform_global_settings s order by s.setting_key;
end;
$$;

create or replace function public.platform_list_global_setting_requests()
returns table(id uuid,setting_key text,setting_value jsonb,expected_version bigint,requested_by uuid,
  approved_by uuid,status text,reason text,request_id text,created_at timestamptz,approved_at timestamptz)
language plpgsql security definer set search_path=''
as $$
begin
  perform private.require_platform_superadmin();
  perform private.platform_audit_append('platform.settings.requests.read','global_setting_requests',null,null,
    'Consulta de solicitudes de configuración global','settings-requests-read-'||gen_random_uuid()::text,'success','{}'::jsonb);
  return query select r.id,r.setting_key,r.setting_value,r.expected_version,r.requested_by,
    r.approved_by,r.status,r.reason,r.request_id,r.created_at,r.approved_at
    from private.platform_global_setting_change_requests r
    order by r.created_at desc limit 100;
end;
$$;

create or replace function public.platform_request_global_setting_change(
  p_setting_key text,p_setting_value jsonb,p_expected_version bigint,p_reason text,
  p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=private.require_platform_superadmin();
  v_claim jsonb;
  v_current_version bigint:=0;
  v_sensitive boolean;
  v_request_id uuid;
  v_result jsonb;
begin
  if p_setting_key is null or p_expected_version is null or p_expected_version<0
    or length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
    or not private.platform_validate_global_setting(p_setting_key,p_setting_value) then
    raise exception using errcode='22023',message='invalid_global_setting';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.settings.update',
    jsonb_build_object('key',p_setting_key,'value',p_setting_value,'version',p_expected_version,'reason',p_reason));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;

  select value_version into v_current_version from private.platform_global_settings
    where setting_key=p_setting_key for update;
  v_current_version:=coalesce(v_current_version,0);
  if v_current_version<>p_expected_version then
    v_result:=jsonb_build_object('conflict',true,'code','global_setting_version_conflict','current_version',v_current_version);
    perform private.platform_audit_append('platform.settings.update.conflict','global_setting',p_setting_key,null,
      p_reason,p_request_id,'rejected',jsonb_build_object('expected_version',p_expected_version,'current_version',v_current_version));
    perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
    return v_result;
  end if;
  v_sensitive:=private.platform_global_setting_is_sensitive(p_setting_key);
  if v_sensitive then
    insert into private.platform_global_setting_change_requests(setting_key,setting_value,expected_version,requested_by,reason,request_id)
    values(p_setting_key,p_setting_value,p_expected_version,v_actor,btrim(p_reason),p_request_id)
    returning id into v_request_id;
    v_result:=jsonb_build_object('request_id',v_request_id,'status','pending','requires_second_approval',true);
    perform private.platform_audit_append('platform.settings.update.request','global_setting_request',v_request_id::text,null,
      p_reason,p_request_id,'started',jsonb_build_object('setting_key',p_setting_key,'expected_version',p_expected_version));
  else
    insert into private.platform_global_settings(setting_key,setting_value,value_version,updated_by,reason,request_id)
    values(p_setting_key,p_setting_value,1,v_actor,btrim(p_reason),p_request_id)
    on conflict(setting_key) do update set setting_value=excluded.setting_value,
      value_version=private.platform_global_settings.value_version+1,updated_by=excluded.updated_by,
      updated_at=pg_catalog.now(),reason=excluded.reason,request_id=excluded.request_id
    returning value_version into v_current_version;
    v_result:=jsonb_build_object('setting_key',p_setting_key,'value_version',v_current_version,'status','applied');
    perform private.platform_audit_append('platform.settings.update.apply','global_setting',p_setting_key,null,
      p_reason,p_request_id,'success',jsonb_build_object('value_version',v_current_version));
  end if;
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_global_setting_change(
  p_change_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid:=private.require_platform_superadmin();
  v_claim jsonb;
  v_change private.platform_global_setting_change_requests%rowtype;
  v_version bigint:=0;
  v_result jsonb;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.settings.approve',
    jsonb_build_object('change_id',p_change_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_change from private.platform_global_setting_change_requests where id=p_change_id for update;
  if not found or v_change.status<>'pending' then
    raise exception using errcode='P0002',message='global_setting_request_not_found';
  end if;
  if v_change.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  select value_version into v_version from private.platform_global_settings where setting_key=v_change.setting_key for update;
  v_version:=coalesce(v_version,0);
  if v_version<>v_change.expected_version then
    update private.platform_global_setting_change_requests set status='conflict',approved_by=v_actor,approved_at=pg_catalog.now()
      where id=p_change_id;
    perform private.platform_audit_append('platform.settings.update.conflict','global_setting_request',p_change_id::text,null,
      v_change.reason,p_request_id,'rejected',jsonb_build_object('setting_key',v_change.setting_key,
      'expected_version',v_change.expected_version,'current_version',v_version));
    v_result:=jsonb_build_object('id',p_change_id,'status','conflict','current_version',v_version);
    perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
    return v_result;
  end if;
  if not private.platform_validate_global_setting(v_change.setting_key,v_change.setting_value)
    or not private.platform_global_setting_is_sensitive(v_change.setting_key) then
    raise exception using errcode='22023',message='invalid_global_setting_request';
  end if;
  insert into private.platform_global_settings(setting_key,setting_value,value_version,updated_by,reason,request_id)
  values(v_change.setting_key,v_change.setting_value,1,v_actor,v_change.reason,p_request_id)
  on conflict(setting_key) do update set setting_value=excluded.setting_value,
    value_version=private.platform_global_settings.value_version+1,updated_by=excluded.updated_by,
    updated_at=pg_catalog.now(),reason=excluded.reason,request_id=excluded.request_id
  returning value_version into v_version;
  update private.platform_global_setting_change_requests set status='applied',approved_by=v_actor,
    approved_at=pg_catalog.now(),applied_at=pg_catalog.now() where id=p_change_id;
  perform private.platform_audit_append('platform.settings.update.approve','global_setting_request',p_change_id::text,null,
    v_change.reason,p_request_id,'success',jsonb_build_object('setting_key',v_change.setting_key,'value_version',v_version));
  v_result:=jsonb_build_object('id',p_change_id,'setting_key',v_change.setting_key,'status','applied','value_version',v_version);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_global_settings() from public,anon;
revoke all on function public.platform_list_global_setting_requests() from public,anon;
revoke all on function public.platform_request_global_setting_change(text,jsonb,bigint,text,text,text) from public,anon;
revoke all on function public.platform_approve_global_setting_change(uuid,text,text) from public,anon;
grant execute on function public.platform_list_global_settings() to authenticated;
grant execute on function public.platform_list_global_setting_requests() to authenticated;
grant execute on function public.platform_request_global_setting_change(text,jsonb,bigint,text,text,text) to authenticated;
grant execute on function public.platform_approve_global_setting_change(uuid,text,text) to authenticated;

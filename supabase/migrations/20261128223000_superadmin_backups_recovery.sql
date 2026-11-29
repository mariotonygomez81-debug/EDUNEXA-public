-- EDUNEXA backup and isolated recovery control plane.
-- Repository migration only. DO NOT apply to hosted Supabase without explicit authorization.
-- No storage provider, worker, artifact, retention policy or restore target is assumed to exist.

create table if not exists private.platform_backup_jobs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('platform','institution')),
  institution_id uuid references public.institutions(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  status text not null default 'pending_approval'
    check (status in ('pending_approval','blocked_configuration','queued','running','completed','failed','cancelled')),
  reason text not null,
  request_id text not null,
  idempotency_key text not null,
  retention_days integer check (retention_days is null or retention_days between 1 and 3650),
  failure_code text,
  failure_message text,
  created_at timestamptz not null default pg_catalog.now(),
  started_at timestamptz,
  finished_at timestamptz,
  check ((scope='platform' and institution_id is null) or (scope='institution' and institution_id is not null)),
  check ((approved_by is null and approved_at is null) or (approved_by is not null and approved_at is not null)),
  unique (requested_by,idempotency_key)
);
create index if not exists platform_backup_jobs_status_created_idx
  on private.platform_backup_jobs(status,created_at desc);
create index if not exists platform_backup_jobs_scope_created_idx
  on private.platform_backup_jobs(scope,institution_id,created_at desc);
alter table private.platform_backup_jobs enable row level security;
revoke all on private.platform_backup_jobs from public,anon,authenticated;

create table if not exists private.platform_backup_artifacts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references private.platform_backup_jobs(id) on delete restrict,
  scope text not null check (scope in ('platform','institution')),
  institution_id uuid references public.institutions(id) on delete restrict,
  storage_provider text not null,
  storage_namespace text not null,
  object_key text not null,
  object_version text,
  checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes > 0),
  format text not null,
  schema_version text not null,
  status text not null default 'verified' check (status in ('verified','integrity_failed','expired')),
  created_at timestamptz not null default pg_catalog.now(),
  verified_at timestamptz not null,
  retention_until timestamptz,
  encryption_key_reference text,
  check ((scope='platform' and institution_id is null) or (scope='institution' and institution_id is not null))
);
create index if not exists platform_backup_artifacts_created_idx
  on private.platform_backup_artifacts(created_at desc,id);
create index if not exists platform_backup_artifacts_retention_idx
  on private.platform_backup_artifacts(retention_until);
alter table private.platform_backup_artifacts enable row level security;
revoke all on private.platform_backup_artifacts from public,anon,authenticated;

create table if not exists private.platform_restore_jobs (
  id uuid primary key default gen_random_uuid(),
  backup_artifact_id uuid not null references private.platform_backup_artifacts(id) on delete restrict,
  target_kind text not null default 'isolated_new_environment'
    check (target_kind='isolated_new_environment'),
  target_reference text,
  requested_by uuid not null references auth.users(id) on delete restrict,
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  status text not null default 'pending_approval'
    check (status in ('pending_approval','preflight_blocked','blocked_configuration','queued','running','completed','failed','cancelled')),
  preflight_report jsonb not null default '{}'::jsonb,
  reason text not null,
  request_id text not null,
  created_at timestamptz not null default pg_catalog.now(),
  started_at timestamptz,
  finished_at timestamptz,
  failure_code text,
  check ((approved_by is null and approved_at is null) or (approved_by is not null and approved_at is not null))
);
create index if not exists platform_restore_jobs_status_created_idx
  on private.platform_restore_jobs(status,created_at desc);
alter table private.platform_restore_jobs enable row level security;
revoke all on private.platform_restore_jobs from public,anon,authenticated;

create table if not exists private.platform_restore_preflights (
  id uuid primary key default gen_random_uuid(),
  backup_artifact_id uuid not null references private.platform_backup_artifacts(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  ready boolean not null default false,
  preflight_report jsonb not null,
  reason text not null,
  request_id text not null,
  created_at timestamptz not null default pg_catalog.now()
);
create index if not exists platform_restore_preflights_artifact_created_idx
  on private.platform_restore_preflights(backup_artifact_id,created_at desc);
alter table private.platform_restore_preflights enable row level security;
revoke all on private.platform_restore_preflights from public,anon,authenticated;

-- This explicit gate stays false until a reviewed storage adapter and worker are implemented.
-- It deliberately does not infer provider availability from Supabase or Render.
create or replace function private.platform_backup_storage_ready()
returns boolean language sql stable set search_path=''
as $$ select false; $$;
revoke all on function private.platform_backup_storage_ready() from public,anon,authenticated;

create or replace function public.platform_list_backup_center()
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_result jsonb;
begin
  perform private.require_platform_superadmin();
  perform private.platform_audit_append('platform.backup.center.read','backup_center',null,null,
    'Consulta del Centro de Backups y Recuperación','backup-center-'||pg_catalog.gen_random_uuid()::text,'success','{}'::jsonb);
  select jsonb_build_object(
    'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by j.created_at desc)
      from (select id,scope,institution_id,requested_by,approved_by,approved_at,status,reason,
        request_id,retention_days,failure_code,failure_message,created_at,started_at,finished_at
        from private.platform_backup_jobs order by created_at desc limit 100) j),'[]'::jsonb),
    'artifacts',coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc)
      from (select id,job_id,scope,institution_id,storage_provider,storage_namespace,object_version,
        checksum_sha256,size_bytes,format,schema_version,status,created_at,verified_at,retention_until,
        encryption_key_reference from private.platform_backup_artifacts order by created_at desc limit 100) a),'[]'::jsonb),
    'restores',coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc)
      from (select id,backup_artifact_id,target_kind,target_reference,requested_by,approved_by,
        approved_at,status,preflight_report,reason,request_id,created_at,started_at,finished_at,failure_code
        from private.platform_restore_jobs order by created_at desc limit 100) r),'[]'::jsonb),
    'storage',jsonb_build_object('configured',private.platform_backup_storage_ready(),
      'provider',null,'reason','No hay proveedor ni adaptador de almacenamiento configurado.'),
    'retention',jsonb_build_object('policy_configured',false,'policy_days',null,
      'reason','No existe una política de retención aprobada; se informa únicamente la retención de cada artefacto real.')
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.platform_request_backup(
  p_scope text,p_institution_id uuid,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb; v_id uuid; v_result jsonb;
begin
  if p_scope is distinct from 'platform' or p_institution_id is not null then
    raise exception using errcode='22023',message='institution_backup_not_enabled_until_isolation_is_proven';
  end if;
  if length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode='22023',message='invalid_backup_request';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.backup.request',
    jsonb_build_object('scope',p_scope,'institution_id',p_institution_id,'reason',p_reason));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  insert into private.platform_backup_jobs(scope,institution_id,requested_by,reason,request_id,idempotency_key,status)
  values('platform',null,v_actor,btrim(p_reason),p_request_id,p_idempotency_key,'pending_approval')
  returning id into v_id;
  v_result:=jsonb_build_object('id',v_id,'status','pending_approval','requires_second_approval',true);
  perform private.platform_audit_append('platform.backup.request','backup_job',v_id::text,null,p_reason,p_request_id,
    'started',jsonb_build_object('scope','platform','storage_configured',private.platform_backup_storage_ready()));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_backup(
  p_job_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_job private.platform_backup_jobs%rowtype; v_result jsonb; v_status text;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.backup.approve',
    jsonb_build_object('job_id',p_job_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_job from private.platform_backup_jobs where id=p_job_id for update;
  if not found or v_job.status<>'pending_approval' then
    raise exception using errcode='P0002',message='backup_job_not_pending';
  end if;
  if v_job.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  v_status:=case when private.platform_backup_storage_ready() then 'queued' else 'blocked_configuration' end;
  update private.platform_backup_jobs set approved_by=v_actor,approved_at=pg_catalog.now(),status=v_status
    where id=p_job_id;
  v_result:=jsonb_build_object('id',p_job_id,'status',v_status,
    'message',case when v_status='queued' then 'Aprobado y encolado.' else 'Aprobado, pero bloqueado: falta proveedor, almacenamiento privado y worker.' end);
  perform private.platform_audit_append('platform.backup.approve','backup_job',p_job_id::text,null,
    v_job.reason,p_request_id,'success',jsonb_build_object('status',v_status,'storage_configured',private.platform_backup_storage_ready()));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_preflight_restore(
  p_artifact_id uuid,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb; v_preflight_id uuid;
  v_artifact private.platform_backup_artifacts%rowtype; v_ready boolean; v_report jsonb;
begin
  if length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}
  if not found then raise exception using errcode='P0002',message='backup_artifact_not_found'; end if;
  v_ready:=v_artifact.status='verified' and private.platform_backup_storage_ready();
  v_report:=jsonb_build_object('ready',v_ready,'artifact_id',p_artifact_id,
    'artifact_status',v_artifact.status,'checksum_present',v_artifact.checksum_sha256 is not null,
    'isolated_target_only',true,'production_target_allowed',false,
    'blockers',case when not private.platform_backup_storage_ready()
      then jsonb_build_array('storage_adapter_unconfigured','restore_worker_unavailable')
      else '[]'::jsonb end);
  insert into private.platform_restore_preflights(backup_artifact_id,requested_by,ready,preflight_report,reason,request_id)
  values(p_artifact_id,v_actor,v_ready,v_report,btrim(p_reason),p_request_id)
  returning id into v_preflight_id;
  v_report:=v_report || jsonb_build_object('preflight_id',v_preflight_id);
  update private.platform_restore_preflights set preflight_report=v_report where id=v_preflight_id;
  perform private.platform_audit_append('platform.restore.preflight','backup_artifact',p_artifact_id::text,
    v_artifact.institution_id,p_reason,p_request_id,case when v_ready then 'success' else 'rejected' end,
    jsonb_build_object('ready',v_ready,'preflight_id',v_preflight_id,'artifact_status',v_artifact.status,'target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_report);
  return v_report;
end;
$;

create or replace function public.platform_request_restore(
  p_artifact_id uuid,p_preflight_id uuid,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_artifact private.platform_backup_artifacts%rowtype; v_preflight private.platform_restore_preflights%rowtype;
  v_id uuid; v_result jsonb;
begin
  if length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}
  v_result:=jsonb_build_object('id',v_id,'status','pending_approval','target_kind','isolated_new_environment',
    'requires_second_approval',true);
  perform private.platform_audit_append('platform.restore.request','restore_job',v_id::text,
    v_artifact.institution_id,p_reason,p_request_id,'started',jsonb_build_object('artifact_id',p_artifact_id,
    'target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_restore(
  p_restore_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_restore private.platform_restore_jobs%rowtype; v_result jsonb;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.approve',
    jsonb_build_object('restore_id',p_restore_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_restore from private.platform_restore_jobs where id=p_restore_id for update;
  if not found or v_restore.status<>'pending_approval' then
    raise exception using errcode='P0002',message='restore_request_not_pending';
  end if;
  if v_restore.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  if v_restore.target_kind<>'isolated_new_environment'
    or coalesce((v_restore.preflight_report->>'ready')::boolean,false) is not true
    or not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='isolated_restore_prerequisites_not_met';
  end if;
  update private.platform_restore_jobs set approved_by=v_actor,approved_at=pg_catalog.now(),status='queued'
    where id=p_restore_id;
  v_result:=jsonb_build_object('id',p_restore_id,'status','queued','target_kind','isolated_new_environment');
  perform private.platform_audit_append('platform.restore.approve','restore_job',p_restore_id::text,null,
    v_restore.reason,p_request_id,'success',jsonb_build_object('target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_backup_center() from public,anon;
revoke all on function public.platform_request_backup(text,uuid,text,text,text) from public,anon;
revoke all on function public.platform_approve_backup(uuid,text,text) from public,anon;
revoke all on function public.platform_preflight_restore(uuid,text,text,text) from public,anon;
revoke all on function public.platform_request_restore(uuid,uuid,text,text,text) from public,anon;
revoke all on function public.platform_approve_restore(uuid,text,text) from public,anon;
grant execute on function public.platform_list_backup_center() to authenticated;
grant execute on function public.platform_request_backup(text,uuid,text,text,text) to authenticated;
grant execute on function public.platform_approve_backup(uuid,text,text) to authenticated;
grant execute on function public.platform_preflight_restore(uuid,text,text,text) to authenticated;
grant execute on function public.platform_request_restore(uuid,uuid,text,text,text) to authenticated;
grant execute on function public.platform_approve_restore(uuid,text,text) to authenticated;
 then
    raise exception using errcode='22023',message='invalid_restore_preflight';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.preflight',
    jsonb_build_object('artifact_id',p_artifact_id,'reason',p_reason));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_artifact from private.platform_backup_artifacts where id=p_artifact_id;
  if not found then raise exception using errcode='P0002',message='backup_artifact_not_found'; end if;
  v_ready:=v_artifact.status='verified' and private.platform_backup_storage_ready();
  v_report:=jsonb_build_object('ready',v_ready,'artifact_id',p_artifact_id,
    'artifact_status',v_artifact.status,'checksum_present',v_artifact.checksum_sha256 is not null,
    'isolated_target_only',true,'production_target_allowed',false,
    'blockers',case when not private.platform_backup_storage_ready()
      then jsonb_build_array('storage_adapter_unconfigured','restore_worker_unavailable')
      else '[]'::jsonb end);
  perform private.platform_audit_append('platform.restore.preflight','backup_artifact',p_artifact_id::text,
    v_artifact.institution_id,p_reason,p_request_id,case when v_ready then 'success' else 'rejected' end,
    jsonb_build_object('ready',v_ready,'artifact_status',v_artifact.status,'target_kind','isolated_new_environment'));
  return v_report;
end;
$$;

create or replace function public.platform_request_restore(
  p_artifact_id uuid,p_preflight_report jsonb,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_artifact private.platform_backup_artifacts%rowtype; v_id uuid; v_result jsonb;
begin
  if length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
    or coalesce((p_preflight_report->>'ready')::boolean,false) is not true
    or coalesce((p_preflight_report->>'artifact_id')::uuid,null) is distinct from p_artifact_id then
    raise exception using errcode='22023',message='restore_preflight_not_ready';
  end if;
  select * into v_artifact from private.platform_backup_artifacts where id=p_artifact_id and status='verified';
  if not found then raise exception using errcode='P0002',message='verified_backup_artifact_not_found'; end if;
  if not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='restore_storage_adapter_unconfigured';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.request',
    jsonb_build_object('artifact_id',p_artifact_id,'reason',p_reason,'preflight',p_preflight_report));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  insert into private.platform_restore_jobs(backup_artifact_id,requested_by,status,preflight_report,reason,request_id)
  values(p_artifact_id,v_actor,'pending_approval',p_preflight_report,btrim(p_reason),p_request_id)
  returning id into v_id;
  v_result:=jsonb_build_object('id',v_id,'status','pending_approval','target_kind','isolated_new_environment',
    'requires_second_approval',true);
  perform private.platform_audit_append('platform.restore.request','restore_job',v_id::text,
    v_artifact.institution_id,p_reason,p_request_id,'started',jsonb_build_object('artifact_id',p_artifact_id,
    'target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_restore(
  p_restore_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_restore private.platform_restore_jobs%rowtype; v_result jsonb;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.approve',
    jsonb_build_object('restore_id',p_restore_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_restore from private.platform_restore_jobs where id=p_restore_id for update;
  if not found or v_restore.status<>'pending_approval' then
    raise exception using errcode='P0002',message='restore_request_not_pending';
  end if;
  if v_restore.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  if v_restore.target_kind<>'isolated_new_environment'
    or coalesce((v_restore.preflight_report->>'ready')::boolean,false) is not true
    or not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='isolated_restore_prerequisites_not_met';
  end if;
  update private.platform_restore_jobs set approved_by=v_actor,approved_at=pg_catalog.now(),status='queued'
    where id=p_restore_id;
  v_result:=jsonb_build_object('id',p_restore_id,'status','queued','target_kind','isolated_new_environment');
  perform private.platform_audit_append('platform.restore.approve','restore_job',p_restore_id::text,null,
    v_restore.reason,p_request_id,'success',jsonb_build_object('target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_backup_center() from public,anon;
revoke all on function public.platform_request_backup(text,uuid,text,text,text) from public,anon;
revoke all on function public.platform_approve_backup(uuid,text,text) from public,anon;
revoke all on function public.platform_preflight_restore(uuid,text,text) from public,anon;
revoke all on function public.platform_request_restore(uuid,jsonb,text,text,text) from public,anon;
revoke all on function public.platform_approve_restore(uuid,text,text) from public,anon;
grant execute on function public.platform_list_backup_center() to authenticated;
grant execute on function public.platform_request_backup(text,uuid,text,text,text) to authenticated;
grant execute on function public.platform_approve_backup(uuid,text,text) to authenticated;
grant execute on function public.platform_preflight_restore(uuid,text,text) to authenticated;
grant execute on function public.platform_request_restore(uuid,jsonb,text,text,text) to authenticated;
grant execute on function public.platform_approve_restore(uuid,text,text) to authenticated;
 then
    raise exception using errcode='22023',message='invalid_restore_request';
  end if;
  select * into v_preflight from private.platform_restore_preflights
    where id=p_preflight_id and backup_artifact_id=p_artifact_id and requested_by=v_actor and ready=true;
  if not found then raise exception using errcode='22023',message='restore_preflight_not_ready'; end if;
  select * into v_artifact from private.platform_backup_artifacts where id=p_artifact_id and status='verified';
  if not found then raise exception using errcode='P0002',message='verified_backup_artifact_not_found'; end if;
  if not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='restore_storage_adapter_unconfigured';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.request',
    jsonb_build_object('artifact_id',p_artifact_id,'preflight_id',p_preflight_id,'reason',p_reason));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  insert into private.platform_restore_jobs(backup_artifact_id,requested_by,status,preflight_report,reason,request_id)
  values(p_artifact_id,v_actor,'pending_approval',v_preflight.preflight_report,btrim(p_reason),p_request_id)
  returning id into v_id;
  v_result:=jsonb_build_object('id',v_id,'status','pending_approval','target_kind','isolated_new_environment',
    'requires_second_approval',true);
  perform private.platform_audit_append('platform.restore.request','restore_job',v_id::text,
    v_artifact.institution_id,p_reason,p_request_id,'started',jsonb_build_object('artifact_id',p_artifact_id,
    'target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_restore(
  p_restore_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_restore private.platform_restore_jobs%rowtype; v_result jsonb;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.approve',
    jsonb_build_object('restore_id',p_restore_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_restore from private.platform_restore_jobs where id=p_restore_id for update;
  if not found or v_restore.status<>'pending_approval' then
    raise exception using errcode='P0002',message='restore_request_not_pending';
  end if;
  if v_restore.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  if v_restore.target_kind<>'isolated_new_environment'
    or coalesce((v_restore.preflight_report->>'ready')::boolean,false) is not true
    or not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='isolated_restore_prerequisites_not_met';
  end if;
  update private.platform_restore_jobs set approved_by=v_actor,approved_at=pg_catalog.now(),status='queued'
    where id=p_restore_id;
  v_result:=jsonb_build_object('id',p_restore_id,'status','queued','target_kind','isolated_new_environment');
  perform private.platform_audit_append('platform.restore.approve','restore_job',p_restore_id::text,null,
    v_restore.reason,p_request_id,'success',jsonb_build_object('target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_backup_center() from public,anon;
revoke all on function public.platform_request_backup(text,uuid,text,text,text) from public,anon;
revoke all on function public.platform_approve_backup(uuid,text,text) from public,anon;
revoke all on function public.platform_preflight_restore(uuid,text,text,text) from public,anon;
revoke all on function public.platform_request_restore(uuid,jsonb,text,text,text) from public,anon;
revoke all on function public.platform_approve_restore(uuid,text,text) from public,anon;
grant execute on function public.platform_list_backup_center() to authenticated;
grant execute on function public.platform_request_backup(text,uuid,text,text,text) to authenticated;
grant execute on function public.platform_approve_backup(uuid,text,text) to authenticated;
grant execute on function public.platform_preflight_restore(uuid,text,text,text) to authenticated;
grant execute on function public.platform_request_restore(uuid,jsonb,text,text,text) to authenticated;
grant execute on function public.platform_approve_restore(uuid,text,text) to authenticated;
 then
    raise exception using errcode='22023',message='invalid_restore_preflight';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.preflight',
    jsonb_build_object('artifact_id',p_artifact_id,'reason',p_reason));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_artifact from private.platform_backup_artifacts where id=p_artifact_id;
  if not found then raise exception using errcode='P0002',message='backup_artifact_not_found'; end if;
  v_ready:=v_artifact.status='verified' and private.platform_backup_storage_ready();
  v_report:=jsonb_build_object('ready',v_ready,'artifact_id',p_artifact_id,
    'artifact_status',v_artifact.status,'checksum_present',v_artifact.checksum_sha256 is not null,
    'isolated_target_only',true,'production_target_allowed',false,
    'blockers',case when not private.platform_backup_storage_ready()
      then jsonb_build_array('storage_adapter_unconfigured','restore_worker_unavailable')
      else '[]'::jsonb end);
  perform private.platform_audit_append('platform.restore.preflight','backup_artifact',p_artifact_id::text,
    v_artifact.institution_id,p_reason,p_request_id,case when v_ready then 'success' else 'rejected' end,
    jsonb_build_object('ready',v_ready,'artifact_status',v_artifact.status,'target_kind','isolated_new_environment'));
  return v_report;
end;
$$;

create or replace function public.platform_request_restore(
  p_artifact_id uuid,p_preflight_report jsonb,p_reason text,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_artifact private.platform_backup_artifacts%rowtype; v_id uuid; v_result jsonb;
begin
  if length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
    or coalesce((p_preflight_report->>'ready')::boolean,false) is not true
    or coalesce((p_preflight_report->>'artifact_id')::uuid,null) is distinct from p_artifact_id then
    raise exception using errcode='22023',message='restore_preflight_not_ready';
  end if;
  select * into v_artifact from private.platform_backup_artifacts where id=p_artifact_id and status='verified';
  if not found then raise exception using errcode='P0002',message='verified_backup_artifact_not_found'; end if;
  if not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='restore_storage_adapter_unconfigured';
  end if;
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.request',
    jsonb_build_object('artifact_id',p_artifact_id,'reason',p_reason,'preflight',p_preflight_report));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  insert into private.platform_restore_jobs(backup_artifact_id,requested_by,status,preflight_report,reason,request_id)
  values(p_artifact_id,v_actor,'pending_approval',p_preflight_report,btrim(p_reason),p_request_id)
  returning id into v_id;
  v_result:=jsonb_build_object('id',v_id,'status','pending_approval','target_kind','isolated_new_environment',
    'requires_second_approval',true);
  perform private.platform_audit_append('platform.restore.request','restore_job',v_id::text,
    v_artifact.institution_id,p_reason,p_request_id,'started',jsonb_build_object('artifact_id',p_artifact_id,
    'target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_approve_restore(
  p_restore_id uuid,p_request_id text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid:=private.require_platform_superadmin(); v_claim jsonb;
  v_restore private.platform_restore_jobs%rowtype; v_result jsonb;
begin
  v_claim:=private.platform_idempotency_claim(v_actor,p_idempotency_key,'platform.restore.approve',
    jsonb_build_object('restore_id',p_restore_id));
  if coalesce((v_claim->>'claimed')::boolean,false)=false then return v_claim->'result'; end if;
  select * into v_restore from private.platform_restore_jobs where id=p_restore_id for update;
  if not found or v_restore.status<>'pending_approval' then
    raise exception using errcode='P0002',message='restore_request_not_pending';
  end if;
  if v_restore.requested_by=v_actor then
    raise exception using errcode='42501',message='independent_approval_required';
  end if;
  if v_restore.target_kind<>'isolated_new_environment'
    or coalesce((v_restore.preflight_report->>'ready')::boolean,false) is not true
    or not private.platform_backup_storage_ready() then
    raise exception using errcode='55000',message='isolated_restore_prerequisites_not_met';
  end if;
  update private.platform_restore_jobs set approved_by=v_actor,approved_at=pg_catalog.now(),status='queued'
    where id=p_restore_id;
  v_result:=jsonb_build_object('id',p_restore_id,'status','queued','target_kind','isolated_new_environment');
  perform private.platform_audit_append('platform.restore.approve','restore_job',p_restore_id::text,null,
    v_restore.reason,p_request_id,'success',jsonb_build_object('target_kind','isolated_new_environment'));
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_list_backup_center() from public,anon;
revoke all on function public.platform_request_backup(text,uuid,text,text,text) from public,anon;
revoke all on function public.platform_approve_backup(uuid,text,text) from public,anon;
revoke all on function public.platform_preflight_restore(uuid,text,text) from public,anon;
revoke all on function public.platform_request_restore(uuid,jsonb,text,text,text) from public,anon;
revoke all on function public.platform_approve_restore(uuid,text,text) from public,anon;
grant execute on function public.platform_list_backup_center() to authenticated;
grant execute on function public.platform_request_backup(text,uuid,text,text,text) to authenticated;
grant execute on function public.platform_approve_backup(uuid,text,text) to authenticated;
grant execute on function public.platform_preflight_restore(uuid,text,text) to authenticated;
grant execute on function public.platform_request_restore(uuid,jsonb,text,text,text) to authenticated;
grant execute on function public.platform_approve_restore(uuid,text,text) to authenticated;

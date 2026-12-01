-- Superadmin administrative record operations require a human-entered reason.
-- The real Auth user remains the actor; no membership is created or impersonated.

create or replace function private.audit_superadmin_administrative_record()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_reason text;
  v_request_id text;
begin
  if private.has_active_superadmin_workspace(new.institution_id) then
    v_reason := nullif(pg_catalog.btrim(pg_catalog.current_setting('edunexa.superadmin_reason', true)), '');
    v_request_id := nullif(pg_catalog.btrim(pg_catalog.current_setting('edunexa.superadmin_request_id', true)), '');
    if v_reason is null or pg_catalog.length(v_reason) not between 12 and 1000
      or v_request_id is null or v_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
      raise exception 'Superadmin administrative changes require an audit reason and request id'
        using errcode='22023';
    end if;
    perform private.platform_audit_append(
      case when tg_op='INSERT'
        then 'platform.superadmin.administrative_record.create'
        else 'platform.superadmin.administrative_record.update' end,
      'administrative_record',new.id::text,new.institution_id,
      v_reason,v_request_id,'success',
      pg_catalog.jsonb_build_object(
        'actor_user_id',(select auth.uid()),
        'status',new.status,
        'operation',tg_op
      )
    );
  end if;
  return new;
end;
$function$;

drop trigger if exists administrative_records_superadmin_audit on public.administrative_records;
create trigger administrative_records_superadmin_audit
after insert or update on public.administrative_records
for each row execute function private.audit_superadmin_administrative_record();

revoke all on function private.audit_superadmin_administrative_record() from public,anon,authenticated;

create or replace function public.platform_create_administrative_record(
  p_institution_id uuid,
  p_category text,
  p_record_code text,
  p_title text,
  p_description text,
  p_record_date date,
  p_due_date date,
  p_reason text,
  p_request_id text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare v_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id,'administrative_records.manage') then
    raise exception 'Active Superadmin workspace with administrative_records.manage required' using errcode='42501';
  end if;
  if p_category not in ('documentacion','tramites','personal','compras','mantenimiento','inventario','otro')
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_title,''))) not between 3 and 160
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_description,''))) not between 1 and 5000
    or pg_catalog.length(coalesce(p_record_code,'')) > 50
    or p_record_date is null or (p_due_date is not null and p_due_date < p_record_date)
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception 'Invalid administrative record payload' using errcode='22023';
  end if;
  perform pg_catalog.set_config('edunexa.superadmin_reason',pg_catalog.btrim(p_reason),true);
  perform pg_catalog.set_config('edunexa.superadmin_request_id',p_request_id,true);
  insert into public.administrative_records(
    institution_id,created_by_membership_id,created_by_user_id,category,record_code,
    title,description,status,record_date,due_date
  ) values (
    p_institution_id,null,(select auth.uid()),p_category,nullif(pg_catalog.btrim(coalesce(p_record_code,'')),''),
    pg_catalog.btrim(p_title),pg_catalog.btrim(p_description),'open',p_record_date,p_due_date
  ) returning id into v_id;
  return v_id;
end;
$function$;

create or replace function public.platform_update_administrative_record(
  p_institution_id uuid,
  p_record_id uuid,
  p_status text,
  p_resolution_notes text,
  p_reason text,
  p_request_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_updated integer;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id,'administrative_records.manage') then
    raise exception 'Active Superadmin workspace with administrative_records.manage required' using errcode='42501';
  end if;
  if p_record_id is null or p_status not in ('open','in_progress','closed')
    or pg_catalog.length(coalesce(p_resolution_notes,'')) > 3000
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception 'Invalid administrative record update' using errcode='22023';
  end if;
  perform pg_catalog.set_config('edunexa.superadmin_reason',pg_catalog.btrim(p_reason),true);
  perform pg_catalog.set_config('edunexa.superadmin_request_id',p_request_id,true);
  update public.administrative_records
  set status=p_status,
      resolution_notes=nullif(pg_catalog.btrim(coalesce(p_resolution_notes,'')),''),
      updated_by_membership_id=null,
      updated_by_user_id=(select auth.uid()),
      updated_at=pg_catalog.now()
  where id=p_record_id and institution_id=p_institution_id;
  get diagnostics v_updated=row_count;
  if v_updated=0 then
    raise exception 'Administrative record not found in active workspace' using errcode='P0002';
  end if;
  return true;
end;
$function$;

revoke all on function public.platform_create_administrative_record(uuid,text,text,text,text,date,date,text,text) from public,anon;
revoke all on function public.platform_update_administrative_record(uuid,uuid,text,text,text,text) from public,anon;
grant execute on function public.platform_create_administrative_record(uuid,text,text,text,text,date,date,text,text) to authenticated;
grant execute on function public.platform_update_administrative_record(uuid,uuid,text,text,text,text) to authenticated;

comment on function public.platform_create_administrative_record(uuid,text,text,text,text,date,date,text,text) is
  'Creates an administrative record as the real Superadmin Auth actor with a required reason captured by the audit trigger.';
comment on function public.platform_update_administrative_record(uuid,uuid,text,text,text,text) is
  'Updates an administrative record as the real Superadmin Auth actor with a required reason captured by the audit trigger.';

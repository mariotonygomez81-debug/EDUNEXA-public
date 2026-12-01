-- Audited write operations for prefect novelties in a Superadmin workspace.
-- The actor remains the authenticated global Superadmin; no membership is fabricated.

create or replace function public.platform_create_prefect_novelty(
  p_institution_id uuid,
  p_division_id uuid,
  p_student_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_event_date date,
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
    or not private.can_manage_division(p_division_id,p_institution_id,'prefect_notes.manage') then
    raise exception 'Active Superadmin workspace and division scope required' using errcode='42501';
  end if;
  if p_category not in ('convivencia','asistencia','academica','familia','salud','otra')
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_title,''))) not between 3 and 120
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_description,''))) not between 1 and 5000
    or p_event_date is null
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception 'Invalid prefect novelty payload' using errcode='22023';
  end if;
  if p_student_id is not null and not exists (
    select 1 from public.enrollments e
    where e.institution_id=p_institution_id and e.division_id=p_division_id
      and e.student_id=p_student_id and e.status='active'
      and e.enrolled_on<=current_date and (e.ended_on is null or e.ended_on>=current_date)
  ) then
    raise exception 'Student is not actively enrolled in the selected division' using errcode='23514';
  end if;
  insert into public.prefect_novelties(
    institution_id,division_id,student_id,category,title,description,event_date,created_by
  ) values (
    p_institution_id,p_division_id,p_student_id,p_category,pg_catalog.btrim(p_title),
    pg_catalog.btrim(p_description),p_event_date,(select auth.uid())
  ) returning id into v_id;
  perform private.platform_audit_append(
    'platform.superadmin.prefect_novelty.create','prefect_novelty',v_id::text,
    p_institution_id,p_reason,p_request_id,'success',
    pg_catalog.jsonb_build_object('division_id',p_division_id,'student_id',p_student_id,'category',p_category)
  );
  return v_id;
end;
$function$;

create or replace function public.platform_update_prefect_novelty(
  p_institution_id uuid,
  p_novelty_id uuid,
  p_status text,
  p_follow_up text,
  p_reason text,
  p_request_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare v_division_id uuid; v_updated integer;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id) then
    raise exception 'Active Superadmin institutional workspace required' using errcode='42501';
  end if;
  if p_status not in ('open','in_progress','resolved')
    or pg_catalog.length(coalesce(p_follow_up,''))>3000
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception 'Invalid prefect novelty update' using errcode='22023';
  end if;
  select n.division_id into v_division_id
  from public.prefect_novelties n
  where n.id=p_novelty_id and n.institution_id=p_institution_id;
  if not found or not private.can_manage_division(v_division_id,p_institution_id,'prefect_notes.manage') then
    raise exception 'Prefect novelty not found in active workspace' using errcode='42501';
  end if;
  update public.prefect_novelties
  set status=p_status,follow_up=nullif(pg_catalog.btrim(coalesce(p_follow_up,'')),'')
  where id=p_novelty_id and institution_id=p_institution_id;
  get diagnostics v_updated=row_count;
  if v_updated=0 then raise exception 'Prefect novelty update failed' using errcode='42501'; end if;
  perform private.platform_audit_append(
    'platform.superadmin.prefect_novelty.update','prefect_novelty',p_novelty_id::text,
    p_institution_id,p_reason,p_request_id,'success',
    pg_catalog.jsonb_build_object('division_id',v_division_id,'status',p_status)
  );
  return true;
end;
$function$;

revoke all on function public.platform_create_prefect_novelty(uuid,uuid,uuid,text,text,text,date,text,text) from public,anon;
revoke all on function public.platform_update_prefect_novelty(uuid,uuid,text,text,text,text) from public,anon;
grant execute on function public.platform_create_prefect_novelty(uuid,uuid,uuid,text,text,text,date,text,text) to authenticated;
grant execute on function public.platform_update_prefect_novelty(uuid,uuid,text,text,text,text) to authenticated;

comment on function public.platform_create_prefect_novelty(uuid,uuid,uuid,text,text,text,date,text,text) is
  'Creates a division-scoped prefect novelty as the real Superadmin actor and appends an immutable audit event.';
comment on function public.platform_update_prefect_novelty(uuid,uuid,text,text,text,text) is
  'Updates a division-scoped prefect novelty as the real Superadmin actor and appends an immutable audit event.';

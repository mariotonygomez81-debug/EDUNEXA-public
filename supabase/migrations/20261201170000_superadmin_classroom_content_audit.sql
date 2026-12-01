-- Superadmin classroom content mutations require a reason and immutable audit entry.
-- Institutional teachers retain their existing scoped workflow; the global actor is never
-- represented by a teacher membership and cannot submit or grade student work.

create or replace function private.create_classroom_material_impl(
  p_classroom_id uuid,p_title text,p_body text,p_publish boolean default false,
  p_reason text default null,p_request_id text default null
)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_institution_id uuid; v_id uuid; v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_title is null or pg_catalog.length(pg_catalog.btrim(p_title)) not between 3 and 160
    or coalesce(pg_catalog.length(p_body),0)>20000 then
    raise exception 'Invalid material content' using errcode='22023';
  end if;
  select vc.institution_id into v_institution_id from public.virtual_classrooms vc where vc.id=p_classroom_id;
  if v_institution_id is null or not private.can_access_classroom(p_classroom_id,v_institution_id,'classroom.manage') then
    raise exception 'Classroom management not permitted' using errcode='42501';
  end if;
  if private.has_active_superadmin_workspace(v_institution_id) and (
    pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
  ) then raise exception 'Superadmin classroom changes require audit reason and request id' using errcode='22023'; end if;
  insert into public.classroom_materials(institution_id,classroom_id,title,body,published_at,created_by)
  values(v_institution_id,p_classroom_id,pg_catalog.btrim(p_title),nullif(pg_catalog.btrim(p_body),''),
    case when coalesce(p_publish,false) then pg_catalog.now() else null end,v_user_id)
  returning id into v_id;
  if private.has_active_superadmin_workspace(v_institution_id) then
    perform private.platform_audit_append('platform.superadmin.classroom.material.create','classroom_material',v_id::text,
      v_institution_id,pg_catalog.btrim(p_reason),p_request_id,'success',
      pg_catalog.jsonb_build_object('actor_user_id',v_user_id,'classroom_id',p_classroom_id,'published',coalesce(p_publish,false)));
  end if;
  return v_id;
end;
$function$;

create or replace function public.create_classroom_material(
  p_classroom_id uuid,p_title text,p_body text,p_publish boolean default false,
  p_reason text default null,p_request_id text default null
)
returns uuid language sql security invoker set search_path=''
as $function$
  select private.create_classroom_material_impl(p_classroom_id,p_title,p_body,p_publish,p_reason,p_request_id);
$function$;

create or replace function private.create_classroom_assignment_impl(
  p_classroom_id uuid,p_title text,p_instructions text,p_due_at timestamptz,
  p_max_score numeric,p_publish boolean default false,p_reason text default null,p_request_id text default null
)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_institution_id uuid; v_id uuid; v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_title is null or pg_catalog.length(pg_catalog.btrim(p_title)) not between 3 and 160
    or coalesce(pg_catalog.length(p_instructions),0)>20000
    or (p_max_score is not null and (p_max_score<=0 or p_max_score>10000)) then
    raise exception 'Invalid assignment content' using errcode='22023';
  end if;
  select vc.institution_id into v_institution_id from public.virtual_classrooms vc where vc.id=p_classroom_id;
  if v_institution_id is null or not private.can_access_classroom(p_classroom_id,v_institution_id,'classroom.manage') then
    raise exception 'Classroom management not permitted' using errcode='42501';
  end if;
  if private.has_active_superadmin_workspace(v_institution_id) and (
    pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
  ) then raise exception 'Superadmin classroom changes require audit reason and request id' using errcode='22023'; end if;
  insert into public.assignments(institution_id,classroom_id,title,instructions,due_at,max_score,published_at,created_by)
  values(v_institution_id,p_classroom_id,pg_catalog.btrim(p_title),nullif(pg_catalog.btrim(p_instructions),''),
    p_due_at,p_max_score,case when coalesce(p_publish,false) then pg_catalog.now() else null end,v_user_id)
  returning id into v_id;
  if private.has_active_superadmin_workspace(v_institution_id) then
    perform private.platform_audit_append('platform.superadmin.classroom.assignment.create','classroom_assignment',v_id::text,
      v_institution_id,pg_catalog.btrim(p_reason),p_request_id,'success',
      pg_catalog.jsonb_build_object('actor_user_id',v_user_id,'classroom_id',p_classroom_id,'published',coalesce(p_publish,false)));
  end if;
  return v_id;
end;
$function$;

create or replace function public.create_classroom_assignment(
  p_classroom_id uuid,p_title text,p_instructions text,p_due_at timestamptz,
  p_max_score numeric,p_publish boolean default false,p_reason text default null,p_request_id text default null
)
returns uuid language sql security invoker set search_path=''
as $function$
  select private.create_classroom_assignment_impl(p_classroom_id,p_title,p_instructions,p_due_at,p_max_score,p_publish,p_reason,p_request_id);
$function$;

create or replace function private.update_classroom_material_impl(
  p_classroom_id uuid,p_material_id uuid,p_title text,p_body text,p_publish boolean,
  p_reason text default null,p_request_id text default null
)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_institution_id uuid; v_published_at timestamptz; v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_title is null or pg_catalog.length(pg_catalog.btrim(p_title)) not between 3 and 160 or coalesce(pg_catalog.length(p_body),0)>20000 then
    raise exception 'Invalid material content' using errcode='22023';
  end if;
  select vc.institution_id into v_institution_id from public.virtual_classrooms vc where vc.id=p_classroom_id;
  if v_institution_id is null or not private.can_access_classroom(p_classroom_id,v_institution_id,'classroom.manage') then
    raise exception 'Material editing not permitted' using errcode='42501';
  end if;
  if private.has_active_superadmin_workspace(v_institution_id) and (
    pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
  ) then raise exception 'Superadmin classroom changes require audit reason and request id' using errcode='22023'; end if;
  select cm.published_at into v_published_at from public.classroom_materials cm
    where cm.id=p_material_id and cm.classroom_id=p_classroom_id and cm.institution_id=v_institution_id for update;
  if not found then raise exception 'Material not found in this classroom' using errcode='P0002'; end if;
  update public.classroom_materials set title=pg_catalog.btrim(p_title),body=nullif(pg_catalog.btrim(p_body),''),
    published_at=case when coalesce(p_publish,false) then coalesce(v_published_at,pg_catalog.now()) else null end
  where id=p_material_id and classroom_id=p_classroom_id and institution_id=v_institution_id;
  if private.has_active_superadmin_workspace(v_institution_id) then
    perform private.platform_audit_append('platform.superadmin.classroom.material.update','classroom_material',p_material_id::text,
      v_institution_id,pg_catalog.btrim(p_reason),p_request_id,'success',
      pg_catalog.jsonb_build_object('actor_user_id',v_user_id,'classroom_id',p_classroom_id,'published',coalesce(p_publish,false)));
  end if;
  return p_material_id;
end;
$function$;

create or replace function public.update_classroom_material(
  p_classroom_id uuid,p_material_id uuid,p_title text,p_body text,p_publish boolean,
  p_reason text default null,p_request_id text default null
)
returns uuid language sql security invoker set search_path=''
as $function$
  select private.update_classroom_material_impl(p_classroom_id,p_material_id,p_title,p_body,p_publish,p_reason,p_request_id);
$function$;

create or replace function private.update_classroom_assignment_impl(
  p_classroom_id uuid,p_assignment_id uuid,p_title text,p_instructions text,
  p_due_at timestamptz,p_max_score numeric,p_publish boolean,
  p_reason text default null,p_request_id text default null
)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_institution_id uuid; v_published_at timestamptz; v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if p_title is null or pg_catalog.length(pg_catalog.btrim(p_title)) not between 3 and 160
    or coalesce(pg_catalog.length(p_instructions),0)>20000
    or (p_max_score is not null and (p_max_score<=0 or p_max_score>10000)) then
    raise exception 'Invalid assignment content' using errcode='22023';
  end if;
  select vc.institution_id into v_institution_id from public.virtual_classrooms vc where vc.id=p_classroom_id;
  if v_institution_id is null or not private.can_access_classroom(p_classroom_id,v_institution_id,'classroom.manage') then
    raise exception 'Assignment editing not permitted' using errcode='42501';
  end if;
  if private.has_active_superadmin_workspace(v_institution_id) and (
    pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 12 and 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$'
  ) then raise exception 'Superadmin classroom changes require audit reason and request id' using errcode='22023'; end if;
  select a.published_at into v_published_at from public.assignments a
    where a.id=p_assignment_id and a.classroom_id=p_classroom_id and a.institution_id=v_institution_id for update;
  if not found then raise exception 'Assignment not found in this classroom' using errcode='P0002'; end if;
  if exists(select 1 from public.submissions s where s.assignment_id=p_assignment_id and s.institution_id=v_institution_id
      and s.score is not null and (p_max_score is null or s.score>p_max_score)) then
    raise exception 'Maximum score cannot be reduced below an existing grade' using errcode='23514';
  end if;
  if not coalesce(p_publish,false) and exists(select 1 from public.submissions s
      where s.assignment_id=p_assignment_id and s.institution_id=v_institution_id and s.score is not null) then
    raise exception 'An assignment with graded submissions cannot be unpublished' using errcode='23514';
  end if;
  update public.assignments set title=pg_catalog.btrim(p_title),instructions=nullif(pg_catalog.btrim(p_instructions),''),
    due_at=p_due_at,max_score=p_max_score,
    published_at=case when coalesce(p_publish,false) then coalesce(v_published_at,pg_catalog.now()) else null end
  where id=p_assignment_id and classroom_id=p_classroom_id and institution_id=v_institution_id;
  if private.has_active_superadmin_workspace(v_institution_id) then
    perform private.platform_audit_append('platform.superadmin.classroom.assignment.update','classroom_assignment',p_assignment_id::text,
      v_institution_id,pg_catalog.btrim(p_reason),p_request_id,'success',
      pg_catalog.jsonb_build_object('actor_user_id',v_user_id,'classroom_id',p_classroom_id,'published',coalesce(p_publish,false)));
  end if;
  return p_assignment_id;
end;
$function$;

create or replace function public.update_classroom_assignment(
  p_classroom_id uuid,p_assignment_id uuid,p_title text,p_instructions text,
  p_due_at timestamptz,p_max_score numeric,p_publish boolean,
  p_reason text default null,p_request_id text default null
)
returns uuid language sql security invoker set search_path=''
as $function$
  select private.update_classroom_assignment_impl(p_classroom_id,p_assignment_id,p_title,p_instructions,p_due_at,p_max_score,p_publish,p_reason,p_request_id);
$function$;

revoke all on function private.create_classroom_material_impl(uuid,text,text,boolean,text,text) from public,anon;
revoke all on function private.create_classroom_assignment_impl(uuid,text,text,timestamptz,numeric,boolean,text,text) from public,anon;
revoke all on function private.update_classroom_material_impl(uuid,uuid,text,text,boolean,text,text) from public,anon;
revoke all on function private.update_classroom_assignment_impl(uuid,uuid,text,text,timestamptz,numeric,boolean,text,text) from public,anon;
grant execute on function private.create_classroom_material_impl(uuid,text,text,boolean,text,text) to authenticated;
grant execute on function private.create_classroom_assignment_impl(uuid,text,text,timestamptz,numeric,boolean,text,text) to authenticated;
grant execute on function private.update_classroom_material_impl(uuid,uuid,text,text,boolean,text,text) to authenticated;
grant execute on function private.update_classroom_assignment_impl(uuid,uuid,text,text,timestamptz,numeric,boolean,text,text) to authenticated;

revoke all on function public.create_classroom_material(uuid,text,text,boolean,text,text) from public,anon;
revoke all on function public.create_classroom_assignment(uuid,text,text,timestamptz,numeric,boolean,text,text) from public,anon;
revoke all on function public.update_classroom_material(uuid,uuid,text,text,boolean,text,text) from public,anon;
revoke all on function public.update_classroom_assignment(uuid,uuid,text,text,timestamptz,numeric,boolean,text,text) from public,anon;
grant execute on function public.create_classroom_material(uuid,text,text,boolean,text,text) to authenticated;
grant execute on function public.create_classroom_assignment(uuid,text,text,timestamptz,numeric,boolean,text,text) to authenticated;
grant execute on function public.update_classroom_material(uuid,uuid,text,text,boolean,text,text) to authenticated;
grant execute on function public.update_classroom_assignment(uuid,uuid,text,text,timestamptz,numeric,boolean,text,text) to authenticated;

-- EDUNEXA: time-bounded full institutional workspace for global Superadmins.
-- Repository migration only. Never apply to hosted production without explicit approval.
-- The global Auth identity is preserved; no institutional membership is created or impersonated.

create table if not exists private.platform_superadmin_workspaces (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  institution_id uuid not null references public.institutions(id) on delete restrict,
  reason text not null,
  status text not null default 'active'
    check (status in ('active','revoked','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at),
  check (char_length(btrim(reason)) between 12 and 1000),
  check ((status = 'revoked') = (revoked_at is not null))
);

create index if not exists platform_superadmin_workspaces_actor_active_idx
  on private.platform_superadmin_workspaces(actor_user_id, expires_at desc)
  where status = 'active';
create index if not exists platform_superadmin_workspaces_institution_idx
  on private.platform_superadmin_workspaces(institution_id, expires_at desc);

alter table private.platform_superadmin_workspaces enable row level security;
revoke all on private.platform_superadmin_workspaces from public, anon, authenticated;

create or replace function private.has_active_superadmin_workspace(p_institution_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.platform_superadmin_workspaces w
    join public.institutions i on i.id = w.institution_id and i.status = 'active'
    join auth.users u on u.id = w.actor_user_id
    where w.actor_user_id = (select auth.uid())
      and w.institution_id = p_institution_id
      and w.status = 'active'
      and w.expires_at > pg_catalog.now()
      and u.raw_app_meta_data ->> 'platform_role' = 'superadmin'
  );
$$;

revoke all on function private.has_active_superadmin_workspace(uuid) from public, anon;
grant execute on function private.has_active_superadmin_workspace(uuid) to authenticated;

-- Preserve ordinary membership authorization and add a narrowly-scoped,
-- actor-bound, institution-bound, expiring Superadmin workspace.
create or replace function private.has_institution_permission(
  p_institution_id uuid,
  p_permission_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
      private.has_active_superadmin_workspace(p_institution_id)
      and p_permission_key = any (array[
        'institution.read','institution.manage','memberships.manage',
        'classroom.read','classroom.manage','classroom.grade','classroom.submit',
        'students.read','students.manage','students.link_membership',
        'attendance.read','attendance.manage','grades.read','grades.manage','reports.read',
        'administrative_records.read','administrative_records.manage',
        'announcements.manage','admin_documents.read','admin_documents.manage',
        'academic_calendar.manage','academic_structure.manage','grading_scales.manage',
        'appointments.read','appointments.manage','messages.read','messages.manage',
        'notifications.read','notifications.manage','support.create','support.manage'
      ]::text[])
    ) or exists (
      select 1
      from public.memberships m
      join public.membership_roles mr
        on mr.membership_id = m.id and mr.institution_id = m.institution_id
      join public.role_permissions rp on rp.role_id = mr.role_id
      join public.permissions p on p.id = rp.permission_id
      where m.user_id = (select auth.uid())
        and m.institution_id = p_institution_id
        and m.status = 'active'
        and p.key = p_permission_key
    );
$$;

revoke all on function private.has_institution_permission(uuid,text) from public, anon;
grant execute on function private.has_institution_permission(uuid,text) to authenticated;

create or replace function public.platform_start_institution_workspace(
  p_institution_id uuid,
  p_reason text,
  p_expires_at timestamptz,
  p_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_id uuid;
  v_now timestamptz := pg_catalog.now();
begin
  if p_institution_id is null
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) < 12
    or pg_catalog.length(p_reason) > 1000
    or p_expires_at is null
    or p_expires_at <= v_now + interval '5 minutes'
    or p_expires_at > v_now + interval '4 hours'
    or p_request_id is null
    or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode='22023', message='invalid_superadmin_workspace_request';
  end if;

  perform 1 from public.institutions
   where id=p_institution_id and status='active'
   for share;
  if not found then
    raise exception using errcode='P0002', message='active_institution_not_found';
  end if;

  update private.platform_superadmin_workspaces
     set status='expired'
   where actor_user_id=v_actor and status='active';

  insert into private.platform_superadmin_workspaces(
    actor_user_id,institution_id,reason,expires_at
  ) values (v_actor,p_institution_id,pg_catalog.btrim(p_reason),p_expires_at)
  returning id into v_id;

  perform private.platform_audit_append(
    'platform.superadmin.workspace.start','institution_workspace',v_id::text,
    p_institution_id,p_reason,p_request_id,'success',
    jsonb_build_object('expires_at',p_expires_at,'identity_mode','global_superadmin')
  );

  return jsonb_build_object(
    'workspace_id',v_id,'institution_id',p_institution_id,
    'status','active','expires_at',p_expires_at,'identity_mode','global_superadmin'
  );
end;
$$;

create or replace function public.platform_resolve_institution_workspace(p_institution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_row private.platform_superadmin_workspaces%rowtype;
  v_institution record;
begin
  update private.platform_superadmin_workspaces
     set status='expired'
   where actor_user_id=v_actor and status='active' and expires_at <= pg_catalog.now();

  select * into v_row
    from private.platform_superadmin_workspaces
   where actor_user_id=v_actor and institution_id=p_institution_id
     and status='active' and expires_at > pg_catalog.now()
   order by created_at desc limit 1;

  if not found then
    select * into v_row
      from private.platform_superadmin_workspaces
     where actor_user_id=v_actor and institution_id=p_institution_id
       and status='expired'
     order by expires_at desc limit 1;
    if found then
      perform private.platform_audit_append(
        'platform.superadmin.workspace.expire','institution_workspace',v_row.id::text,
        v_row.institution_id,'El contexto institucional alcanzó su vencimiento',
        'superadmin-workspace-expire-'||pg_catalog.gen_random_uuid()::text,
        'success',jsonb_build_object('expired_at',v_row.expires_at)
      );
      return jsonb_build_object(
        'workspace_id',v_row.id,'institution_id',v_row.institution_id,
        'reason',v_row.reason,'status','expired','expires_at',v_row.expires_at,
        'identity_mode','global_superadmin'
      );
    end if;
    raise exception using errcode='42501', message='superadmin_workspace_expired_or_missing';
  end if;

  select id,display_name,slug into v_institution
    from public.institutions where id=v_row.institution_id and status='active';
  if not found then
    raise exception using errcode='P0002', message='active_institution_not_found';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.workspace.resolve','institution_workspace',v_row.id::text,
    v_row.institution_id,'Resolución del contexto institucional Superadministrador',
    'superadmin-workspace-resolve-'||pg_catalog.gen_random_uuid()::text,
    'success',jsonb_build_object('expires_at',v_row.expires_at)
  );

  return jsonb_build_object(
    'workspace_id',v_row.id,'institution_id',v_row.institution_id,
    'institution',jsonb_build_object('id',v_institution.id,'display_name',v_institution.display_name,'slug',v_institution.slug),
    'reason',v_row.reason,'status',v_row.status,'expires_at',v_row.expires_at,
    'identity_mode','global_superadmin'
  );
end;
$$;

create or replace function public.platform_resolve_institution_workspace_by_slug(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_institution public.institutions%rowtype;
  v_row private.platform_superadmin_workspaces%rowtype;
begin
  if p_slug is null or pg_catalog.length(p_slug) > 80 then
    raise exception using errcode='22023', message='invalid_institution_slug';
  end if;

  select * into v_institution from public.institutions
   where slug=p_slug and status='active';
  if not found then
    raise exception using errcode='P0002', message='active_institution_not_found';
  end if;

  update private.platform_superadmin_workspaces
     set status='expired'
   where actor_user_id=v_actor and institution_id=v_institution.id
     and status='active' and expires_at <= pg_catalog.now()
  returning * into v_row;

  if found then
    perform private.platform_audit_append(
      'platform.superadmin.workspace.expire','institution_workspace',v_row.id::text,
      v_row.institution_id,'El contexto institucional alcanzó su vencimiento',
      'superadmin-workspace-expire-'||pg_catalog.gen_random_uuid()::text,
      'success',jsonb_build_object('expired_at',v_row.expires_at)
    );
    return jsonb_build_object(
      'workspace_id',v_row.id,'institution_id',v_row.institution_id,
      'institution',jsonb_build_object('id',v_institution.id,'display_name',v_institution.display_name,'slug',v_institution.slug),
      'reason',v_row.reason,'status','expired','expires_at',v_row.expires_at,
      'identity_mode','global_superadmin'
    );
  end if;

  select * into v_row from private.platform_superadmin_workspaces
   where actor_user_id=v_actor and institution_id=v_institution.id
     and status='active' and expires_at > pg_catalog.now()
   order by created_at desc limit 1;

  if not found then
    return jsonb_build_object('status','none','identity_mode','global_superadmin');
  end if;

  return jsonb_build_object(
    'workspace_id',v_row.id,'institution_id',v_row.institution_id,
    'institution',jsonb_build_object('id',v_institution.id,'display_name',v_institution.display_name,'slug',v_institution.slug),
    'reason',v_row.reason,'status','active','expires_at',v_row.expires_at,
    'identity_mode','global_superadmin'
  );
end;
end;
$$;
revoke all on function public.platform_resolve_institution_workspace_by_slug(text) from public,anon;
grant execute on function public.platform_resolve_institution_workspace_by_slug(text) to authenticated;

create or replace function public.platform_revoke_institution_workspace(
  p_workspace_id uuid,
  p_reason text,
  p_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_row private.platform_superadmin_workspaces%rowtype;
begin
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) < 12
    or pg_catalog.length(p_reason) > 1000
    or p_request_id is null
    or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode='22023', message='invalid_superadmin_workspace_request';
  end if;

  select * into v_row from private.platform_superadmin_workspaces
   where id=p_workspace_id and actor_user_id=v_actor and status='active'
   for update;
  if not found then
    raise exception using errcode='P0002', message='active_superadmin_workspace_not_found';
  end if;

  update private.platform_superadmin_workspaces
     set status='revoked',revoked_at=pg_catalog.now()
   where id=v_row.id;

  perform private.platform_audit_append(
    'platform.superadmin.workspace.revoke','institution_workspace',v_row.id::text,
    v_row.institution_id,p_reason,p_request_id,'success',
    jsonb_build_object('previous_expires_at',v_row.expires_at)
  );

  return jsonb_build_object('workspace_id',v_row.id,'status','revoked');
end;
$$;

revoke all on function public.platform_start_institution_workspace(uuid,text,timestamptz,text) from public,anon;
revoke all on function public.platform_resolve_institution_workspace(uuid) from public,anon;
revoke all on function public.platform_revoke_institution_workspace(uuid,text,text) from public,anon;
grant execute on function public.platform_start_institution_workspace(uuid,text,timestamptz,text) to authenticated;
grant execute on function public.platform_resolve_institution_workspace(uuid) to authenticated;
grant execute on function public.platform_revoke_institution_workspace(uuid,text,text) to authenticated;

-- Extend scoped academic and classroom guards for the active Superadmin context.
-- The context itself is actor-bound, institution-bound, time-bounded and revoked independently.
create or replace function private.can_access_student(
  p_student_id uuid, p_institution_id uuid, p_permission_key text
) returns boolean
language sql stable security definer set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and p_permission_key in ('students.read','attendance.read','grades.read')
  ) or exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.institution_id = m.institution_id
    join public.roles r on r.id = mr.role_id
    where m.user_id = (select auth.uid()) and m.institution_id = p_institution_id and m.status = 'active'
      and private.has_institution_permission(p_institution_id, p_permission_key)
      and (
        r.key in ('institution_admin','administrative','director')
        or (r.key in ('teacher','prefect') and exists (
          select 1 from public.staff_assignments sa
          join public.enrollments e on e.institution_id = sa.institution_id and e.division_id = sa.division_id
          where sa.membership_id = m.id and sa.institution_id = p_institution_id
            and e.student_id = p_student_id and e.status = 'active'
            and (sa.ends_on is null or sa.ends_on >= current_date)
            and (sa.starts_on is null or sa.starts_on <= current_date)
        ))
        or (r.key = 'guardian' and exists (
          select 1 from public.guardians g
          join public.student_guardians sg on sg.guardian_id = g.id and sg.institution_id = g.institution_id
          where g.membership_id = m.id and g.institution_id = p_institution_id and sg.student_id = p_student_id
            and (p_permission_key not in ('grades.read','attendance.read')
              or (p_permission_key = 'grades.read' and sg.can_view_grades)
              or (p_permission_key = 'attendance.read' and sg.can_view_attendance))
        ))
        or (r.key = 'student' and exists (
          select 1 from public.student_memberships sm
          where sm.membership_id = m.id and sm.institution_id = p_institution_id and sm.student_id = p_student_id
        ))
      )
  );
$function$;

create or replace function private.can_manage_division(
  p_division_id uuid, p_institution_id uuid, p_permission_key text
) returns boolean
language sql stable security definer set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and p_permission_key in ('students.read','students.manage','attendance.read','attendance.manage',
      'grades.read','grades.manage','classroom.read','classroom.manage','classroom.grade')
  ) or exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id and mr.institution_id = m.institution_id
    join public.roles r on r.id = mr.role_id
    where m.user_id = (select auth.uid()) and m.institution_id = p_institution_id and m.status = 'active'
      and private.has_institution_permission(p_institution_id, p_permission_key)
      and (
        r.key in ('institution_admin','administrative')
        or (r.key in ('teacher','prefect') and exists (
          select 1 from public.staff_assignments sa
          where sa.membership_id = m.id and sa.institution_id = p_institution_id
            and sa.division_id = p_division_id
            and (sa.ends_on is null or sa.ends_on >= current_date)
            and (sa.starts_on is null or sa.starts_on <= current_date)
        ))
      )
  );
$function$;

create or replace function private.can_access_classroom(
  p_classroom_id uuid, p_institution_id uuid, p_permission_key text
) returns boolean
language sql stable security definer set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and p_permission_key in ('classroom.read','classroom.manage','classroom.grade')
    and exists (
      select 1 from public.virtual_classrooms vc
      where vc.id = p_classroom_id and vc.institution_id = p_institution_id
    )
  ) or exists (
    select 1
    from public.virtual_classrooms vc
    join public.memberships m on m.institution_id = vc.institution_id
      and m.user_id = (select auth.uid()) and m.status = 'active'
    join public.membership_roles mr on mr.membership_id = m.id and mr.institution_id = m.institution_id
    join public.roles r on r.id = mr.role_id
    where vc.id = p_classroom_id and vc.institution_id = p_institution_id
      and private.has_institution_permission(p_institution_id, p_permission_key)
      and (
        (r.key = 'institution_admin' and p_permission_key in ('classroom.read','classroom.manage','classroom.grade'))
        or (r.key = 'director' and p_permission_key = 'classroom.read')
        or (r.key = 'teacher' and p_permission_key in ('classroom.read','classroom.manage','classroom.grade')
          and exists (
            select 1 from public.staff_assignments sa
            where sa.membership_id = m.id and sa.institution_id = vc.institution_id
              and (sa.division_id = vc.division_id
                or (vc.course_subject_id is not null and sa.course_subject_id = vc.course_subject_id))
              and (sa.starts_on is null or sa.starts_on <= current_date)
              and (sa.ends_on is null or sa.ends_on >= current_date)
          ))
        or (r.key = 'student' and p_permission_key in ('classroom.read','classroom.submit')
          and exists (
            select 1 from public.student_memberships sm
            join public.enrollments e on e.student_id = sm.student_id and e.institution_id = sm.institution_id
            where sm.membership_id = m.id and sm.institution_id = vc.institution_id
              and e.division_id = vc.division_id and e.status = 'active'
          ))
        or (r.key = 'guardian' and p_permission_key = 'classroom.read'
          and exists (
            select 1 from public.guardians g
            join public.student_guardians sg on sg.guardian_id = g.id and sg.institution_id = g.institution_id
            join public.enrollments e on e.student_id = sg.student_id and e.institution_id = sg.institution_id
            where g.membership_id = m.id and g.institution_id = vc.institution_id
              and e.division_id = vc.division_id and e.status = 'active'
          ))
      )
  );
$function$;

revoke all on function private.can_access_student(uuid,uuid,text) from public,anon;
revoke all on function private.can_manage_division(uuid,uuid,text) from public,anon;
revoke all on function private.can_access_classroom(uuid,uuid,text) from public,anon;
grant execute on function private.can_access_student(uuid,uuid,text) to authenticated;
grant execute on function private.can_manage_division(uuid,uuid,text) to authenticated;
grant execute on function private.can_access_classroom(uuid,uuid,text) to authenticated;

comment on function public.platform_resolve_institution_workspace_by_slug(text) is
  'Resolves an active Superadmin institutional workspace by slug without creating or impersonating a membership.';

comment on table private.platform_superadmin_workspaces is
  'Time-bounded full institutional context for global Superadmins; preserves global identity and is audited on start, resolve and revoke.';

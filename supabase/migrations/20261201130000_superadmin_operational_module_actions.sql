-- Superadmin workspace support for operational modules.
-- All operations remain bound to the actor's active, audited, expiring workspace.
-- No institutional membership or participant identity is created for a Superadmin.

-- The prefect follow-up feature uses division-scoped authorization rather than role impersonation.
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
        'notifications.read','notifications.manage','support.create','support.manage',
        'prefect_notes.manage'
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

create or replace function private.can_manage_division(
  p_division_id uuid, p_institution_id uuid, p_permission_key text
) returns boolean
language sql stable security definer set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and p_permission_key in (
      'students.read','students.manage','attendance.read','attendance.manage',
      'grades.read','grades.manage','classroom.read','classroom.manage',
      'classroom.grade','prefect_notes.manage'
    )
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

revoke all on function private.has_institution_permission(uuid,text) from public,anon;
grant execute on function private.has_institution_permission(uuid,text) to authenticated;
revoke all on function private.can_manage_division(uuid,uuid,text) from public,anon;
grant execute on function private.can_manage_division(uuid,uuid,text) to authenticated;

-- Administrative records must be attributable to the real Auth actor even when that
-- actor is a global Superadmin without an institutional membership.
alter table public.administrative_records
  alter column created_by_membership_id drop not null,
  alter column updated_by_membership_id drop not null,
  add column if not exists created_by_user_id uuid references auth.users(id) on delete restrict,
  add column if not exists updated_by_user_id uuid references auth.users(id) on delete restrict;

update public.administrative_records ar
set created_by_user_id = m.user_id
from public.memberships m
where ar.created_by_membership_id = m.id
  and ar.created_by_user_id is null;

update public.administrative_records ar
set updated_by_user_id = m.user_id
from public.memberships m
where ar.updated_by_membership_id = m.id
  and ar.updated_by_user_id is null;

alter table public.administrative_records
  alter column created_by_user_id set default auth.uid();

alter table public.administrative_records
  drop constraint if exists administrative_records_creator_identity_check,
  add constraint administrative_records_creator_identity_check check (
    (created_by_membership_id is not null and created_by_user_id is not null)
    or (created_by_membership_id is null and created_by_user_id is not null)
  );

grant insert(institution_id,created_by_membership_id,created_by_user_id,category,record_code,title,description,status,record_date,due_date)
  on public.administrative_records to authenticated;
grant update(updated_by_membership_id,updated_by_user_id,category,record_code,title,description,status,record_date,due_date,resolution_notes,updated_at)
  on public.administrative_records to authenticated;

drop policy if exists administrative_records_scoped_insert on public.administrative_records;
create policy administrative_records_scoped_insert on public.administrative_records
for insert to authenticated
with check (
  private.has_institution_permission(institution_id,'administrative_records.manage')
  and created_by_user_id = (select auth.uid())
  and (
    (created_by_membership_id is not null and exists (
      select 1 from public.memberships m
      where m.id=administrative_records.created_by_membership_id
        and m.institution_id=administrative_records.institution_id
        and m.user_id=(select auth.uid()) and m.status='active'
    ))
    or
    (created_by_membership_id is null
      and private.has_active_superadmin_workspace(institution_id))
  )
);

drop policy if exists administrative_records_scoped_update on public.administrative_records;
create policy administrative_records_scoped_update on public.administrative_records
for update to authenticated
using (private.has_institution_permission(institution_id,'administrative_records.manage'))
with check (
  private.has_institution_permission(institution_id,'administrative_records.manage')
  and updated_by_user_id = (select auth.uid())
  and (
    (updated_by_membership_id is not null and exists (
      select 1 from public.memberships m
      where m.id=administrative_records.updated_by_membership_id
        and m.institution_id=administrative_records.institution_id
        and m.user_id=(select auth.uid()) and m.status='active'
    ))
    or
    (updated_by_membership_id is null
      and private.has_active_superadmin_workspace(institution_id))
  )
);

create or replace function private.audit_superadmin_administrative_record()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if private.has_active_superadmin_workspace(new.institution_id) then
    perform private.platform_audit_append(
      case when tg_op='INSERT'
        then 'platform.superadmin.administrative_record.create'
        else 'platform.superadmin.administrative_record.update' end,
      'administrative_record',new.id::text,new.institution_id,
      case when tg_op='INSERT'
        then 'Registro administrativo creado en contexto institucional Superadministrador'
        else 'Registro administrativo actualizado en contexto institucional Superadministrador' end,
      'superadmin-admin-record-'||pg_catalog.gen_random_uuid()::text,
      'success',
      jsonb_build_object('actor_user_id',(select auth.uid()),'status',new.status)
    );
  end if;
  return new;
end;
$function$;

drop trigger if exists administrative_records_superadmin_audit on public.administrative_records;
create trigger administrative_records_superadmin_audit
after insert or update on public.administrative_records
for each row execute function private.audit_superadmin_administrative_record();

-- Superadmin appointment supervision is explicitly scoped to the active workspace.
create or replace function public.platform_list_workspace_appointments(p_institution_id uuid)
returns table(
  appointment_id uuid, student_id uuid, student_name text, guardian_name text,
  scheduled_at timestamptz, reason text, status text, created_at timestamptz, updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id,'appointments.read') then
    raise exception 'Active Superadmin workspace with appointments.read required' using errcode='42501';
  end if;
  perform private.platform_audit_append(
    'platform.superadmin.appointments.read','institution_workspace',p_institution_id::text,
    p_institution_id,'Consulta de citaciones en contexto institucional Superadministrador',
    'superadmin-appointments-read-'||pg_catalog.gen_random_uuid()::text,
    'success',jsonb_build_object('actor_user_id',(select auth.uid()))
  );
  return query
  select a.id,a.student_id,concat_ws(' ',st.last_name,st.first_name),
    coalesce(nullif(btrim(gp.display_name),''),concat_ws(' ',gp.first_name,gp.last_name),'Tutor'),
    a.scheduled_at,a.reason,a.status,a.created_at,a.updated_at
  from public.teacher_guardian_appointments a
  join public.students st on st.id=a.student_id and st.institution_id=a.institution_id
  join public.memberships gm on gm.id=a.guardian_membership_id
    and gm.institution_id=a.institution_id and gm.status='active'
  join public.profiles gp on gp.id=gm.user_id
  where a.institution_id=p_institution_id
  order by a.scheduled_at desc
  limit 500;
end;
$function$;

create or replace function public.platform_update_workspace_appointment(
  p_institution_id uuid,p_appointment_id uuid,p_status text,p_reason text,p_request_id text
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
    or not private.has_institution_permission(p_institution_id,'appointments.manage') then
    raise exception 'Active Superadmin workspace with appointments.manage required' using errcode='42501';
  end if;
  if p_appointment_id is null or p_status not in ('completed','cancelled')
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) < 12
    or pg_catalog.length(p_reason) > 1000
    or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception 'Invalid Superadmin appointment update' using errcode='22023';
  end if;
  update public.teacher_guardian_appointments a
  set status=p_status,updated_at=pg_catalog.now()
  where a.id=p_appointment_id and a.institution_id=p_institution_id
    and ((p_status='completed' and a.status='confirmed')
      or (p_status='cancelled' and a.status in ('requested','confirmed')));
  get diagnostics v_updated=row_count;
  if v_updated=0 then
    raise exception 'Appointment not found or invalid status transition' using errcode='42501';
  end if;
  perform private.platform_audit_append(
    'platform.superadmin.appointment.update','teacher_guardian_appointment',p_appointment_id::text,
    p_institution_id,p_reason,p_request_id,'success',
    jsonb_build_object('status',p_status,'actor_user_id',(select auth.uid()))
  );
  return true;
end;
$function$;

revoke all on function public.platform_list_workspace_appointments(uuid) from public,anon;
revoke all on function public.platform_update_workspace_appointment(uuid,uuid,text,text,text) from public,anon;
grant execute on function public.platform_list_workspace_appointments(uuid) to authenticated;
grant execute on function public.platform_update_workspace_appointment(uuid,uuid,text,text,text) to authenticated;

-- Messaging supervision is read-only: a Superadmin never becomes a conversation participant
-- and cannot send or mark messages as another institutional member.
create or replace function public.platform_list_workspace_conversations(p_institution_id uuid)
returns table(
  conversation_id uuid, subject text, participants text[],
  last_message_body text, last_message_at timestamptz, message_count bigint
)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id,'messages.read') then
    raise exception 'Active Superadmin workspace with messages.read required' using errcode='42501';
  end if;
  perform private.platform_audit_append(
    'platform.superadmin.messages.list','institution_workspace',p_institution_id::text,
    p_institution_id,'Consulta de conversaciones en contexto institucional Superadministrador',
    'superadmin-messages-list-'||pg_catalog.gen_random_uuid()::text,
    'success',jsonb_build_object('actor_user_id',(select auth.uid()))
  );
  return query
  select c.id,c.subject,
    coalesce(array_agg(distinct coalesce(nullif(btrim(p.display_name),''),nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),'Usuario escolar'))
      filter (where cm.membership_id is not null),array[]::text[]),
    latest.body,latest.sent_at,count(distinct m.id)::bigint
  from public.conversations c
  left join public.conversation_members cm
    on cm.conversation_id=c.id and cm.institution_id=c.institution_id
  left join public.memberships member
    on member.id=cm.membership_id and member.institution_id=cm.institution_id
  left join public.profiles p on p.id=member.user_id
  left join public.messages m on m.conversation_id=c.id and m.institution_id=c.institution_id
  left join lateral (
    select msg.body,msg.sent_at from public.messages msg
    where msg.conversation_id=c.id and msg.institution_id=c.institution_id
    order by msg.sent_at desc limit 1
  ) latest on true
  where c.institution_id=p_institution_id
  group by c.id,latest.body,latest.sent_at
  order by coalesce(latest.sent_at,c.created_at) desc
  limit 250;
end;
$function$;

create or replace function public.platform_list_workspace_conversation_messages(
  p_institution_id uuid,p_conversation_id uuid,p_limit integer default 100
)
returns table(id uuid,sender_name text,body text,sent_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;
  if not private.has_active_superadmin_workspace(p_institution_id)
    or not private.has_institution_permission(p_institution_id,'messages.read') then
    raise exception 'Active Superadmin workspace with messages.read required' using errcode='42501';
  end if;
  if p_conversation_id is null or p_limit not between 1 and 100 then
    raise exception 'Invalid conversation request' using errcode='22023';
  end if;
  if not exists(select 1 from public.conversations c
    where c.id=p_conversation_id and c.institution_id=p_institution_id) then
    raise exception 'Conversation not found' using errcode='P0002';
  end if;
  perform private.platform_audit_append(
    'platform.superadmin.messages.read','conversation',p_conversation_id::text,
    p_institution_id,'Consulta de mensajes de una conversación en contexto institucional Superadministrador',
    'superadmin-messages-read-'||pg_catalog.gen_random_uuid()::text,
    'success',jsonb_build_object('actor_user_id',(select auth.uid()),'limit',p_limit)
  );
  return query
  select recent.id,recent.sender_name,recent.body,recent.sent_at
  from (
    select msg.id,
      coalesce(nullif(btrim(p.display_name),''),nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),'Usuario escolar') as sender_name,
      msg.body,msg.sent_at
    from public.messages msg
    join public.memberships sender on sender.id=msg.sender_membership_id
      and sender.institution_id=msg.institution_id
    left join public.profiles p on p.id=sender.user_id
    where msg.institution_id=p_institution_id and msg.conversation_id=p_conversation_id
    order by msg.sent_at desc
    limit p_limit
  ) recent
  order by recent.sent_at asc;
end;
$function$;

revoke all on function public.platform_list_workspace_conversations(uuid) from public,anon;
revoke all on function public.platform_list_workspace_conversation_messages(uuid,uuid,integer) from public,anon;
grant execute on function public.platform_list_workspace_conversations(uuid) to authenticated;
grant execute on function public.platform_list_workspace_conversation_messages(uuid,uuid,integer) to authenticated;

comment on function public.platform_list_workspace_conversations(uuid) is
  'Audited, read-only Superadmin inspection of institutional conversations; never adds a participant.';

-- Global Superadmin may supervise and manage classroom content inside an active
-- institution workspace, but never submit work or grade as an institutional member.

create or replace function private.has_institution_permission(
  p_institution_id uuid,
  p_permission_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (
      private.has_active_superadmin_workspace(p_institution_id)
      and p_permission_key = any (array[
        'institution.read','institution.manage','memberships.manage',
        'classroom.read','classroom.manage',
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
$function$;

revoke all on function private.has_institution_permission(uuid,text) from public,anon;
grant execute on function private.has_institution_permission(uuid,text) to authenticated;

create or replace function private.can_access_classroom(
  p_classroom_id uuid,
  p_institution_id uuid,
  p_permission_key text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    p_permission_key in ('classroom.read','classroom.manage','classroom.materials.edit','classroom.assignments.edit')
    and private.has_active_superadmin_workspace(p_institution_id)
    and exists (
      select 1 from public.virtual_classrooms vc
      where vc.id=p_classroom_id and vc.institution_id=p_institution_id
    )
  ) or exists (
    select 1
    from public.virtual_classrooms vc
    join public.memberships m
      on m.institution_id=vc.institution_id
     and m.user_id=(select auth.uid())
     and m.status='active'
    join public.membership_roles mr
      on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.roles r on r.id=mr.role_id
    where vc.id=p_classroom_id and vc.institution_id=p_institution_id
      and private.has_institution_permission(p_institution_id,p_permission_key)
      and (
        (r.key='institution_admin' and p_permission_key in ('classroom.read','classroom.manage','classroom.grade'))
        or (r.key='director' and p_permission_key='classroom.read')
        or (
          r.key='teacher' and p_permission_key in ('classroom.read','classroom.manage','classroom.grade')
          and exists (
            select 1 from public.staff_assignments sa
            where sa.membership_id=m.id and sa.institution_id=vc.institution_id
              and sa.assignment_type='teacher'
              and (sa.starts_on is null or sa.starts_on<=current_date)
              and (sa.ends_on is null or sa.ends_on>=current_date)
              and (
                (sa.course_subject_id is null and sa.division_id=vc.division_id)
                or (vc.course_subject_id is not null and sa.division_id=vc.division_id
                  and sa.course_subject_id=vc.course_subject_id)
              )
          )
        )
        or (
          r.key='student' and p_permission_key in ('classroom.read','classroom.submit')
          and exists (
            select 1 from public.student_memberships sm
            join public.enrollments e on e.student_id=sm.student_id and e.institution_id=sm.institution_id
            where sm.membership_id=m.id and sm.institution_id=vc.institution_id
              and e.division_id=vc.division_id and e.status='active'
              and (e.enrolled_on is null or e.enrolled_on<=current_date)
              and (e.ended_on is null or e.ended_on>=current_date)
          )
        )
        or (
          r.key='guardian' and p_permission_key='classroom.read'
          and exists (
            select 1 from public.guardians g
            join public.student_guardians sg on sg.guardian_id=g.id and sg.institution_id=g.institution_id
            join public.enrollments e on e.student_id=sg.student_id and e.institution_id=sg.institution_id
            where g.membership_id=m.id and g.institution_id=vc.institution_id
              and e.division_id=vc.division_id and e.status='active'
              and (e.enrolled_on is null or e.enrolled_on<=current_date)
              and (e.ended_on is null or e.ended_on>=current_date)
          )
        )
      )
  );
$function$;

revoke all on function private.can_access_classroom(uuid,uuid,text) from public,anon;
grant execute on function private.can_access_classroom(uuid,uuid,text) to authenticated;

comment on function private.can_access_classroom(uuid,uuid,text) is
  'Allows active global Superadmin workspace read and audited content edits without membership; attendance, grading, student submission, invitations and membership management remain role-bound.';

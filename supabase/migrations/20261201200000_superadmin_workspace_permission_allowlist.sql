-- Keep the active workspace capability allowlist aligned with the audited module actions.
create or replace function private.has_institution_permission(
 p_institution_id uuid,p_permission_key text
) returns boolean
language sql stable security definer set search_path=''
as $function$
 select (
   private.has_active_superadmin_workspace(p_institution_id)
   and p_permission_key = any (array[
     'institution.read','institution.manage','memberships.manage',
     'classroom.read','classroom.manage','classroom.grade','classroom.submit',
     'classroom.materials.edit','classroom.assignments.edit',
     'students.read','students.manage','students.link_membership',
     'attendance.read','attendance.manage','grades.read','grades.manage','reports.read',
     'prefect_notes.manage',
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
     on mr.membership_id=m.id and mr.institution_id=m.institution_id
   join public.role_permissions rp on rp.role_id=mr.role_id
   join public.permissions p on p.id=rp.permission_id
   where m.user_id=(select auth.uid())
     and m.institution_id=p_institution_id
     and m.status='active'
     and p.key=p_permission_key
 );
$function$;

revoke all on function private.has_institution_permission(uuid,text) from public,anon;
grant execute on function private.has_institution_permission(uuid,text) to authenticated;

-- Keep the recorded actor of every Preceptoría attendance row bound to
-- the authenticated user. The session owner and division scope remain enforced
-- by the existing policy; institutional supervisors retain read-only access.
-- Repository migration only. Do not apply to hosted Supabase without approval.

drop policy if exists prefect_attendance_records_write on public.prefect_attendance_records;

create policy prefect_attendance_records_write
on public.prefect_attendance_records
for all
to authenticated
using (
  exists (
    select 1
    from public.prefect_attendance_sessions s
    where s.id = prefect_attendance_records.session_id
      and s.institution_id = prefect_attendance_records.institution_id
      and s.created_by = (select auth.uid())
      and s.status = 'open'
      and private.can_manage_division(s.division_id, s.institution_id, 'attendance.manage')
  )
)
with check (
  recorded_by = (select auth.uid())
  and exists (
    select 1
    from public.prefect_attendance_sessions s
    where s.id = prefect_attendance_records.session_id
      and s.institution_id = prefect_attendance_records.institution_id
      and s.created_by = (select auth.uid())
      and s.status = 'open'
      and private.can_manage_division(s.division_id, s.institution_id, 'attendance.manage')
  )
  and exists (
    select 1
    from public.enrollments e
    join public.prefect_attendance_sessions s
      on s.id = prefect_attendance_records.session_id
     and s.institution_id = prefect_attendance_records.institution_id
    where e.institution_id = prefect_attendance_records.institution_id
      and e.division_id = s.division_id
      and e.student_id = prefect_attendance_records.student_id
      and e.status = 'active'
      and e.enrolled_on <= s.held_on
      and (e.ended_on is null or e.ended_on >= s.held_on)
  )
);

comment on policy prefect_attendance_records_write on public.prefect_attendance_records is
  'Writes are limited to the owner of an open session, an assigned division, an enrolled student, and the authenticated actor recorded_by.';

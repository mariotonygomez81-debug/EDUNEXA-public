-- Teachers and other scoped academic readers need to resolve the student's
-- enrollment division when assembling a report card. The previous policy only
-- accepted students.read, so a teacher with grades.read could see the student
-- through list_students_for_grades() but received no enrollment rows here.
-- Keep the same student/role/division scope and permit either explicit domain
-- permission; this does not grant enrollment writes or broaden student access.
drop policy if exists enrollments_scoped_read on public.enrollments;

create policy enrollments_scoped_read on public.enrollments
for select to authenticated
using (
  private.can_access_student(student_id, institution_id, 'students.read')
  or private.can_access_student(student_id, institution_id, 'grades.read')
);

begin;

-- Campuses had SELECT grants but no dedicated member-read policy in the
-- reviewed migrations. Enable RLS and preserve active-member visibility.
alter table public.campuses enable row level security;

drop policy if exists campuses_member_read on public.campuses;
create policy campuses_member_read
on public.campuses
for select
to authenticated
using (
  exists (
    select 1
    from public.memberships m
    where m.institution_id = campuses.institution_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

drop policy if exists campuses_superadmin_workspace_read on public.campuses;
create policy campuses_superadmin_workspace_read
on public.campuses
for select
to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

-- Add narrowly scoped SELECT policies for the active audited Superadmin
-- workspace. Existing active-membership SELECT policies remain untouched.
drop policy if exists academic_years_superadmin_workspace_read on public.academic_years;
create policy academic_years_superadmin_workspace_read
on public.academic_years
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists education_levels_superadmin_workspace_read on public.education_levels;
create policy education_levels_superadmin_workspace_read
on public.education_levels
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists courses_superadmin_workspace_read on public.courses;
create policy courses_superadmin_workspace_read
on public.courses
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists divisions_superadmin_workspace_read on public.divisions;
create policy divisions_superadmin_workspace_read
on public.divisions
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists subjects_superadmin_workspace_read on public.subjects;
create policy subjects_superadmin_workspace_read
on public.subjects
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists course_subjects_superadmin_workspace_read on public.course_subjects;
create policy course_subjects_superadmin_workspace_read
on public.course_subjects
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists grading_periods_superadmin_workspace_read on public.grading_periods;
create policy grading_periods_superadmin_workspace_read
on public.grading_periods
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

-- Staff assignment visibility additionally requires memberships.manage.
drop policy if exists staff_assignments_superadmin_workspace_read on public.staff_assignments;
create policy staff_assignments_superadmin_workspace_read
on public.staff_assignments
for select to authenticated
using (
  private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'memberships.manage')
);

-- Calendar write policies must not grant direct table writes to a global
-- Superadmin. Institutional administrators retain their existing permission.
drop policy if exists academic_years_institution_admin_insert on public.academic_years;
create policy academic_years_institution_admin_insert
on public.academic_years
for insert to authenticated
with check (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists academic_years_institution_admin_update on public.academic_years;
create policy academic_years_institution_admin_update
on public.academic_years
for update to authenticated
using (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
)
with check (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists grading_periods_institution_admin_insert on public.grading_periods;
create policy grading_periods_institution_admin_insert
on public.grading_periods
for insert to authenticated
with check (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

drop policy if exists grading_periods_institution_admin_update on public.grading_periods;
create policy grading_periods_institution_admin_update
on public.grading_periods
for update to authenticated
using (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
)
with check (
  not private.has_active_superadmin_workspace(institution_id)
  and private.has_institution_permission(institution_id, 'institution.manage')
);

commit;

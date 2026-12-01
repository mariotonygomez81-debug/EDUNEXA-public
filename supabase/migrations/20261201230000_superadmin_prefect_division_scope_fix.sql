-- EDUNEXA: align global Superadmin prefect novelty permissions with the
-- audited RPCs, while enforcing that every division belongs to the selected
-- institution. Repository migration only; do not apply remotely without approval.

create or replace function private.can_manage_division(
  p_division_id uuid,
  p_institution_id uuid,
  p_permission_key text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    private.has_active_superadmin_workspace(p_institution_id)
    and p_permission_key = any (array[
      'students.read','students.manage',
      'attendance.read','attendance.manage',
      'grades.read','grades.manage',
      'classroom.read','classroom.manage','classroom.grade',
      'prefect_notes.manage'
    ]::text[])
    and exists (
      select 1
      from public.divisions d
      where d.id = p_division_id
        and d.institution_id = p_institution_id
    )
  ) or exists (
    select 1
    from public.memberships m
    join public.membership_roles mr
      on mr.membership_id = m.id and mr.institution_id = m.institution_id
    join public.roles r on r.id = mr.role_id
    where m.user_id = (select auth.uid())
      and m.institution_id = p_institution_id
      and m.status = 'active'
      and private.has_institution_permission(p_institution_id, p_permission_key)
      and (
        r.key in ('institution_admin','administrative')
        or (r.key in ('teacher','prefect') and exists (
          select 1
          from public.staff_assignments sa
          where sa.membership_id = m.id
            and sa.institution_id = p_institution_id
            and sa.division_id = p_division_id
            and (sa.ends_on is null or sa.ends_on >= current_date)
            and (sa.starts_on is null or sa.starts_on <= current_date)
        ))
      )
  );
$function$;

revoke all on function private.can_manage_division(uuid,uuid,text) from public, anon;
grant execute on function private.can_manage_division(uuid,uuid,text) to authenticated;

comment on function private.can_manage_division(uuid,uuid,text) is
  'Checks institution and division scope for staff, administrators, and active global Superadmin workspaces; Superadmin prefect notes require an existing division in the selected institution.';

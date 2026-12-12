-- Minimal self-scoped read access required to resolve the authenticated school workspace.
-- This grants no cross-tenant visibility and no client-side write capability.
grant select on public.institutions, public.memberships, public.membership_roles,
  public.roles, public.role_permissions, public.permissions to authenticated;

drop policy if exists memberships_self_active_read on public.memberships;
create policy memberships_self_active_read on public.memberships
for select to authenticated
using (user_id = (select auth.uid()) and status = 'active');

drop policy if exists institutions_active_member_read on public.institutions;
create policy institutions_active_member_read on public.institutions
for select to authenticated
using (
  status = 'active'
  and exists (
    select 1 from public.memberships m
    where m.institution_id = institutions.id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

drop policy if exists membership_roles_self_active_read on public.membership_roles;
create policy membership_roles_self_active_read on public.membership_roles
for select to authenticated
using (
  exists (
    select 1 from public.memberships m
    where m.id = membership_roles.membership_id
      and m.institution_id = membership_roles.institution_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

drop policy if exists roles_assigned_active_member_read on public.roles;
create policy roles_assigned_active_member_read on public.roles
for select to authenticated
using (
  exists (
    select 1
    from public.membership_roles mr
    join public.memberships m
      on m.id = mr.membership_id
     and m.institution_id = mr.institution_id
    where mr.role_id = roles.id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

drop policy if exists role_permissions_assigned_member_read on public.role_permissions;
create policy role_permissions_assigned_member_read on public.role_permissions
for select to authenticated
using (
  exists (
    select 1
    from public.membership_roles mr
    join public.memberships m
      on m.id = mr.membership_id
     and m.institution_id = mr.institution_id
    where mr.role_id = role_permissions.role_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

drop policy if exists permissions_assigned_member_read on public.permissions;
create policy permissions_assigned_member_read on public.permissions
for select to authenticated
using (
  exists (
    select 1
    from public.role_permissions rp
    join public.membership_roles mr on mr.role_id = rp.role_id
    join public.memberships m
      on m.id = mr.membership_id
     and m.institution_id = mr.institution_id
    where rp.permission_id = permissions.id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  )
);

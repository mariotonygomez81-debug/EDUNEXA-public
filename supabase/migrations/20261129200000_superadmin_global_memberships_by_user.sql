-- EDUNEXA: exact Auth-user membership lookup for the global identity detail.
-- Repository migration only. Do not apply to hosted Supabase without explicit authorization.
-- Read-only, Superadministrator-only, cursor-paginated and audited.

create index if not exists memberships_user_created_cursor_idx
  on public.memberships (user_id, created_at desc, id desc);

create or replace function public.platform_list_global_memberships_by_user_v1(
  p_user_id uuid,
  p_limit integer default 50,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_reason text default 'Consulta de membresías asociadas a una cuenta Auth',
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_request_id text := coalesce(
    nullif(pg_catalog.btrim(p_request_id), ''),
    'identities-user-' || pg_catalog.gen_random_uuid()::text
  );
  v_result jsonb;
  v_item_count integer;
  v_has_more boolean;
begin
  if p_user_id is null
    or p_limit is null or p_limit < 1 or p_limit > 100
    or ((p_before_created_at is null) <> (p_before_id is null))
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_reason, ''))) not between 12 and 1000
    or v_request_id !~ '^[A-Za-z0-9._:-]{12,128}$' then
    raise exception using errcode = '22023', message = 'invalid_global_memberships_by_user_filters';
  end if;

  with candidates as (
    select
      m.id,
      m.institution_id,
      i.display_name as institution_name,
      i.slug as institution_slug,
      m.user_id,
      u.email::text as email,
      p.first_name,
      p.last_name,
      p.display_name,
      m.status as membership_status,
      m.director_subprofile,
      m.created_at,
      m.updated_at,
      coalesce(role_data.roles, '[]'::jsonb) as roles,
      pg_catalog.row_number() over (order by m.created_at desc, m.id desc) as row_number
    from public.memberships m
    join public.institutions i on i.id = m.institution_id
    join auth.users u on u.id = m.user_id
    left join public.profiles p on p.id = m.user_id
    left join lateral (
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('key', r.key, 'name', r.name)
        order by r.key
      ) as roles
      from public.membership_roles mr
      join public.roles r on r.id = mr.role_id
      where mr.membership_id = m.id
        and mr.institution_id = m.institution_id
    ) role_data on true
    where m.user_id = p_user_id
      and (
        p_before_created_at is null
        or (m.created_at, m.id) < (p_before_created_at, p_before_id)
      )
    order by m.created_at desc, m.id desc
    limit p_limit + 1
  ),
  page_rows as (
    select * from candidates where row_number <= p_limit
  ),
  page_stats as (
    select pg_catalog.count(*) > p_limit as has_more from candidates
  ),
  last_page_row as (
    select created_at, id
    from page_rows
    order by row_number desc
    limit 1
  )
  select pg_catalog.jsonb_build_object(
    'user_id', p_user_id,
    'items',
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'membership_id', q.id,
          'institution_id', q.institution_id,
          'institution_name', q.institution_name,
          'institution_slug', q.institution_slug,
          'user_id', q.user_id,
          'email', q.email,
          'first_name', q.first_name,
          'last_name', q.last_name,
          'display_name', q.display_name,
          'membership_status', q.membership_status,
          'director_subprofile', q.director_subprofile,
          'roles', q.roles,
          'created_at', q.created_at,
          'updated_at', q.updated_at
        ) order by q.row_number
      )
      from page_rows q
    ), '[]'::jsonb),
    'page',
    pg_catalog.jsonb_build_object(
      'limit', p_limit,
      'has_more', (select s.has_more from page_stats s),
      'next_cursor', case
        when (select s.has_more from page_stats s) then (
          select pg_catalog.jsonb_build_object(
            'created_at', l.created_at,
            'id', l.id
          ) from last_page_row l
        )
        else null
      end
    )
  )
  into v_result;

  v_item_count := pg_catalog.jsonb_array_length(v_result -> 'items');
  v_has_more := coalesce((v_result #>> '{page,has_more}')::boolean, false);

  -- Audit metadata intentionally excludes the Auth user ID and personal data.
  perform private.platform_audit_append(
    'platform.identities.memberships.by_user.list',
    'global_membership_collection',
    null,
    null,
    pg_catalog.btrim(p_reason),
    v_request_id,
    'success',
    pg_catalog.jsonb_build_object(
      'limit', p_limit,
      'returned_count', v_item_count,
      'has_more', v_has_more,
      'cursor_used', p_before_id is not null,
      'lookup_mode', 'exact_auth_user_id'
    )
  );

  return v_result;
end;
$$;

revoke all on function public.platform_list_global_memberships_by_user_v1(
  uuid, integer, timestamptz, uuid, text, text
) from public, anon;

grant execute on function public.platform_list_global_memberships_by_user_v1(
  uuid, integer, timestamptz, uuid, text, text
) to authenticated;

comment on function public.platform_list_global_memberships_by_user_v1(
  uuid, integer, timestamptz, uuid, text, text
) is 'Superadministrator-only exact Auth user membership reader. Returns memberships for one exact user_id with keyset pagination and append-only audited reads; does not mutate Auth accounts, shared profiles, or memberships.';

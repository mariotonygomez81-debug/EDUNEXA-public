-- Audited, read-only Director dashboard for the global Superadmin workspace.
-- Avoids direct table reads that depend on institutional membership RLS.

create or replace function public.platform_get_workspace_director_dashboard(
  p_institution_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_permissions text[];
  v_result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  v_permissions := public.platform_list_workspace_permissions(p_institution_id);
  if not (
    'students.read' = any(v_permissions)
    and 'attendance.read' = any(v_permissions)
    and 'grades.read' = any(v_permissions)
    and 'reports.read' = any(v_permissions)
  ) then
    raise exception 'Active Superadmin workspace with Director dashboard permissions required'
      using errcode = '42501';
  end if;

  perform private.platform_audit_append(
    'platform.superadmin.director_dashboard.read',
    'director_dashboard',
    p_institution_id::text,
    p_institution_id,
    'Consulta de indicadores directivos y últimas sesiones de asistencia en modo de solo lectura',
    'superadmin-director-dashboard-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'institution_id', p_institution_id,
      'scope', 'institution',
      'access_mode', 'read_only'
    )
  );

  select pg_catalog.jsonb_build_object(
    'students_count', (
      select count(*) from public.students
      where institution_id = p_institution_id and status = 'active'
    ),
    'enrollments_count', (
      select count(*) from public.enrollments
      where institution_id = p_institution_id and status = 'active'
    ),
    'courses_count', (
      select count(*) from public.courses
      where institution_id = p_institution_id
    ),
    'divisions_count', (
      select count(*) from public.divisions
      where institution_id = p_institution_id
    ),
    'attendance_sessions_count', (
      select count(*) from public.attendance_sessions
      where institution_id = p_institution_id
        and held_on >= (current_date - 30)
    ),
    'absences_count', (
      select count(*) from public.attendance_records
      where institution_id = p_institution_id and status = 'absent'
    ),
    'assessments_count', (
      select count(*) from public.assessments
      where institution_id = p_institution_id
    ),
    'grade_records_count', (
      select count(*) from public.grade_records
      where institution_id = p_institution_id
    ),
    'recent_sessions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', s.id,
          'division_id', s.division_id,
          'held_on', s.held_on,
          'period_label', s.period_label,
          'status', s.status,
          'division_name', d.name,
          'course_name', c.name
        ) order by s.held_on desc, s.created_at desc
      )
      from (
        select id, institution_id, division_id, held_on, period_label, status, created_at
        from public.attendance_sessions
        where institution_id = p_institution_id
        order by held_on desc, created_at desc
        limit 8
      ) s
      left join public.divisions d
        on d.id = s.division_id and d.institution_id = s.institution_id
      left join public.courses c
        on c.id = d.course_id and c.institution_id = d.institution_id
    ), '[]'::jsonb),
    'recent_prefect_sessions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', s.id,
          'division_id', s.division_id,
          'held_on', s.held_on,
          'period_label', s.period_label,
          'status', s.status,
          'division_name', d.name,
          'course_name', c.name
        ) order by s.held_on desc, s.created_at desc
      )
      from (
        select id, institution_id, division_id, held_on, period_label, status, created_at
        from public.prefect_attendance_sessions
        where institution_id = p_institution_id
        order by held_on desc, created_at desc
        limit 8
      ) s
      left join public.divisions d
        on d.id = s.division_id and d.institution_id = s.institution_id
      left join public.courses c
        on c.id = d.course_id and c.institution_id = d.institution_id
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$function$;

revoke all on function public.platform_get_workspace_director_dashboard(uuid)
  from public, anon;
grant execute on function public.platform_get_workspace_director_dashboard(uuid)
  to authenticated;

comment on function public.platform_get_workspace_director_dashboard(uuid) is
  'Returns only aggregate indicators and recent session metadata for an active global Superadmin workspace with students.read, attendance.read, grades.read and reports.read. Appends a read audit event and does not expose student-level records.';

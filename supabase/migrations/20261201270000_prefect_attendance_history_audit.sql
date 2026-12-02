-- Audited, paginated, read-only historical supervision of Preceptoría attendance.
-- Repository migration only. Do not apply to hosted Supabase without explicit approval.

create or replace function public.audit_prefect_attendance_history_read(
  p_institution_id uuid,
  p_from_date date default null,
  p_to_date date default null,
  p_course_id uuid default null,
  p_division_id uuid default null,
  p_page integer default 1,
  p_page_size integer default 20
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_is_superadmin boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.can_supervise_attendance(p_institution_id)
    or not private.has_institution_permission(p_institution_id, 'students.read') then
    raise exception 'Attendance and student read permissions required' using errcode = '42501';
  end if;

  if p_page is null or p_page < 1 or p_page > 100000
    or p_page_size is null or p_page_size not between 1 and 50 then
    raise exception 'Invalid pagination parameters' using errcode = '22023';
  end if;

  if p_from_date is not null and p_to_date is not null and p_from_date > p_to_date then
    raise exception 'Invalid date range' using errcode = '22023';
  end if;

  if p_course_id is not null and not exists (
    select 1 from public.courses c
    where c.id = p_course_id and c.institution_id = p_institution_id
  ) then
    raise exception 'Course not found in selected institution' using errcode = 'P0002';
  end if;

  if p_division_id is not null and not exists (
    select 1 from public.divisions d
    where d.id = p_division_id and d.institution_id = p_institution_id
      and (p_course_id is null or d.course_id = p_course_id)
  ) then
    raise exception 'Division not found in selected institution/course' using errcode = 'P0002';
  end if;

  v_is_superadmin := private.has_active_superadmin_workspace(p_institution_id)
    and private.has_institution_permission(p_institution_id, 'attendance.read');

  perform private.platform_audit_append(
    case when v_is_superadmin
      then 'platform.superadmin.prefect_attendance.history.read'
      else 'institution.prefect_attendance.history.read'
    end,
    'prefect_attendance_history',
    p_institution_id::text,
    p_institution_id,
    'Consulta histórica paginada de planillas de Preceptoría en modo de solo lectura',
    'prefect-attendance-history-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'institution_id', p_institution_id,
      'from_date', p_from_date,
      'to_date', p_to_date,
      'course_id', p_course_id,
      'division_id', p_division_id,
      'page', p_page,
      'page_size', p_page_size,
      'access_mode', 'read_only'
    )
  );

  return true;
end;
$function$;

revoke all on function public.audit_prefect_attendance_history_read(uuid,date,date,uuid,uuid,integer,integer) from public, anon;
grant execute on function public.audit_prefect_attendance_history_read(uuid,date,date,uuid,uuid,integer,integer) to authenticated;

comment on function public.audit_prefect_attendance_history_read(uuid,date,date,uuid,uuid,integer,integer) is
  'Audits each filtered and paginated read of historical Preceptoría attendance for authorized leadership and an active institution-bound Superadmin workspace.';

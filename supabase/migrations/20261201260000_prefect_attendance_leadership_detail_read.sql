-- Detailed read-only Preceptoría attendance for authorized leadership.
-- Repository migration only; do not apply to hosted Supabase without approval.

drop policy if exists prefect_attendance_sessions_read on public.prefect_attendance_sessions;
create policy prefect_attendance_sessions_read on public.prefect_attendance_sessions
for select to authenticated
using (
  private.can_manage_division(division_id, institution_id, 'attendance.manage')
  or private.can_supervise_attendance(institution_id)
);

drop policy if exists prefect_attendance_records_read on public.prefect_attendance_records;
create policy prefect_attendance_records_read on public.prefect_attendance_records
for select to authenticated
using (
  exists (
    select 1
    from public.prefect_attendance_sessions s
    where s.id = prefect_attendance_records.session_id
      and s.institution_id = prefect_attendance_records.institution_id
      and (
        private.can_manage_division(s.division_id, s.institution_id, 'attendance.manage')
        or private.can_supervise_attendance(s.institution_id)
      )
  )
);

create or replace function public.audit_prefect_attendance_detail_read(
  p_institution_id uuid,
  p_session_id uuid
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_division_id uuid;
  v_is_superadmin boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.can_supervise_attendance(p_institution_id)
    or not private.has_institution_permission(p_institution_id, 'students.read') then
    raise exception 'Attendance and student read permissions required' using errcode = '42501';
  end if;

  select s.division_id
    into v_division_id
  from public.prefect_attendance_sessions s
  where s.id = p_session_id
    and s.institution_id = p_institution_id;

  if v_division_id is null then
    raise exception 'Attendance session not found in selected institution'
      using errcode = 'P0002';
  end if;

  v_is_superadmin := private.has_active_superadmin_workspace(p_institution_id)
    and private.has_institution_permission(p_institution_id, 'attendance.read');

  perform private.platform_audit_append(
    case when v_is_superadmin
      then 'platform.superadmin.prefect_attendance.detail.read'
      else 'institution.prefect_attendance.detail.read'
    end,
    'prefect_attendance_session',
    p_session_id::text,
    p_institution_id,
    'Consulta detallada de planilla de asistencia de Preceptoría en modo de solo lectura',
    'prefect-attendance-detail-read-' || pg_catalog.gen_random_uuid()::text,
    'success',
    pg_catalog.jsonb_build_object(
      'actor_user_id', (select auth.uid()),
      'institution_id', p_institution_id,
      'division_id', v_division_id,
      'session_id', p_session_id,
      'access_mode', 'read_only'
    )
  );

  return true;
end;
$function$;

revoke all on function public.audit_prefect_attendance_detail_read(uuid, uuid) from public, anon;
grant execute on function public.audit_prefect_attendance_detail_read(uuid, uuid) to authenticated;

comment on function public.audit_prefect_attendance_detail_read(uuid, uuid) is
  'Audits every detailed Preceptoría attendance read by authorized institutional leadership or a live institution-bound Superadmin workspace.';

-- EDUNEXA institutional analysis export v2.
-- Repository migration only: requires explicit authorization before remote application.
-- Read-only, paginated, institution-scoped export; restoration RPCs are untouched.

create or replace function public.export_institutional_analysis_page(
  p_institution_id uuid,
  p_module text,
  p_offset integer default 0,
  p_limit integer default 500
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean;
  v_total bigint;
  v_rows jsonb;
  v_table text;
begin
  if v_actor is null
    or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin'
    or p_offset < 0 or p_limit < 1 or p_limit > 1000 then
    raise exception using errcode='42501', message='institutional_analysis_export_denied';
  end if;

  select exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.roles r on r.id=mr.role_id
    where m.institution_id=p_institution_id and m.user_id=v_actor
      and m.status='active' and r.key='institution_admin'
  ) into v_allowed;
  if not v_allowed then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;

  if p_module = 'import_trace' then
    select count(*) into v_total
    from public.audit_logs a
    where a.institution_id=p_institution_id
      and a.action='institution.import.batch_completed'
      and a.entity_type='institution_import_batch';
    select coalesce(jsonb_agg(q.row_data order by q.created_at, q.entity_id),'[]'::jsonb)
      into v_rows
    from (
      select jsonb_build_object('batch_id',a.entity_id,'created_at',a.created_at,'trace',a.metadata) as row_data,
        a.created_at, a.entity_id
      from public.audit_logs a
      where a.institution_id=p_institution_id
        and a.action='institution.import.batch_completed'
        and a.entity_type='institution_import_batch'
      order by a.created_at,a.entity_id
      offset p_offset limit p_limit
    ) q;
    return jsonb_build_object('rows',coalesce(v_rows,'[]'::jsonb),'total_count',v_total);
  end if;

  v_table := case p_module
    when 'campuses' then 'campuses'
    when 'grading_scales' then 'grading_scales'
    when 'grading_scale_levels' then 'grading_scale_levels'
    when 'academic_years' then 'academic_years'
    when 'education_levels' then 'education_levels'
    when 'courses' then 'courses'
    when 'subjects' then 'subjects'
    when 'divisions' then 'divisions'
    when 'course_subjects' then 'course_subjects'
    when 'students' then 'students'
    when 'student_memberships' then 'student_memberships'
    when 'guardians' then 'guardians'
    when 'enrollments' then 'enrollments'
    when 'enrollment_events' then 'enrollment_events'
    when 'student_guardians' then 'student_guardians'
    when 'staff_assignments' then 'staff_assignments'
    when 'administrative_records' then 'administrative_records'
    when 'admin_documents' then 'admin_documents'
    when 'prefect_novelties' then 'prefect_novelties'
    when 'teacher_guardian_appointments' then 'teacher_guardian_appointments'
    when 'prefect_attendance_sessions' then 'prefect_attendance_sessions'
    when 'prefect_attendance_records' then 'prefect_attendance_records'
    when 'notifications' then 'notifications'
    when 'notification_preferences' then 'notification_preferences'
    when 'grading_periods' then 'grading_periods'
    when 'grading_period_events' then 'grading_period_events'
    when 'report_card_workflows' then 'report_card_workflows'
    when 'report_card_workflow_events' then 'report_card_workflow_events'
    when 'report_card_snapshots' then 'report_card_snapshots'
    when 'student_period_observations' then 'student_period_observations'
    when 'academic_calendar_events' then 'academic_calendar_events'
    when 'attendance_sessions' then 'attendance_sessions'
    when 'attendance_records' then 'attendance_records'
    when 'assessments' then 'assessments'
    when 'grade_records' then 'grade_records'
    when 'grade_record_events' then 'grade_record_events'
    when 'virtual_classrooms' then 'virtual_classrooms'
    when 'classroom_members' then 'classroom_members'
    when 'classroom_teacher_permissions' then 'classroom_teacher_permissions'
    when 'classroom_teacher_permission_events' then 'classroom_teacher_permission_events'
    when 'classroom_materials' then 'classroom_materials'
    when 'classroom_assignment_resources' then 'classroom_assignment_resources'
    when 'classroom_file_objects' then 'classroom_file_objects'
    when 'assignments' then 'assignments'
    when 'submissions' then 'submissions'
    when 'submission_revisions' then 'submission_revisions'
    when 'submission_grade_events' then 'submission_grade_events'
    when 'submission_file_events' then 'submission_file_events'
    when 'classroom_term_feedback' then 'classroom_term_feedback'
    when 'classroom_term_feedback_events' then 'classroom_term_feedback_events'
    when 'announcements' then 'announcements'
    when 'conversations' then 'conversations'
    when 'conversation_members' then 'conversation_members'
    when 'messages' then 'messages'
    when 'public_site_pages' then 'public_site_pages'
    else null
  end;
  if v_table is null then
    raise exception using errcode='22023', message='institutional_analysis_module_not_allowed';
  end if;

  execute pg_catalog.format('select count(*) from public.%I where institution_id=$1',v_table)
    into v_total using p_institution_id;
  execute pg_catalog.format(
    'select coalesce(jsonb_agg(row_data order by row_id),''[]''::jsonb) from (' ||
    'select id as row_id, (to_jsonb(t) - array[' ||
    '''file_path'',''object_path'',''bucket_id'',''email'',''phone'',''phone_number'',' ||
    '''auth_user_id'',''user_id'',''changed_by'',''graded_by'',''uploaded_by'',' ||
    '''created_by_user_id'',''updated_by_user_id'',''access_token'',''refresh_token'',' ||
    '''password'',''secret'',''authorization'']) as row_data ' ||
    'from public.%I t where institution_id=$1 order by id offset $2 limit $3) page',
    v_table
  ) into v_rows using p_institution_id,p_offset,p_limit;

  return jsonb_build_object('rows',coalesce(v_rows,'[]'::jsonb),'total_count',v_total);
end;
$$;

create or replace function public.audit_institutional_analysis_export(
  p_institution_id uuid,
  p_manifest jsonb
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null
    or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin'
    or jsonb_typeof(p_manifest) is distinct from 'object'
    or pg_catalog.pg_column_size(p_manifest)>16384 then
    raise exception using errcode='42501', message='institutional_analysis_audit_rejected';
  end if;
  if not exists (
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
    join public.roles r on r.id=mr.role_id
    where m.institution_id=p_institution_id and m.user_id=v_actor
      and m.status='active' and r.key='institution_admin'
  ) then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;
  insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_institution_id,v_actor,'institution.analysis.exported','institutional_analysis_export',
    coalesce(p_manifest->>'checksum_sha256',p_manifest->>'module','analysis'),
    p_manifest || jsonb_build_object('exported_at',pg_catalog.now()));
  return true;
end;
$$;

revoke all on function public.export_institutional_analysis_page(uuid,text,integer,integer) from public,anon;
revoke all on function public.audit_institutional_analysis_export(uuid,jsonb) from public,anon;
grant execute on function public.export_institutional_analysis_page(uuid,text,integer,integer) to authenticated;
grant execute on function public.audit_institutional_analysis_export(uuid,jsonb) to authenticated;

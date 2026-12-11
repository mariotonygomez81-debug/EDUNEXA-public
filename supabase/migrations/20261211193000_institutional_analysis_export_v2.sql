-- EDUNEXA institutional analysis export v2.1.
-- Repository migration only. Requires explicit authorization before remote application.
-- Read-only, institution-scoped and paginated. Backup/restore functions are not modified.

create or replace function private.redact_institutional_export_jsonb(p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_result jsonb;
  v_key text;
  v_value jsonb;
  v_excluded constant text[] := array[
    'email','phone','phone_number','mobile','telephone','national_id_encrypted',
    'auth_user_id','user_id','actor_user_id','created_by','updated_by','changed_by',
    'graded_by','uploaded_by','recorded_by','sender_user_id','recipient_user_id',
    'created_by_user_id','updated_by_user_id','previous_graded_by','new_graded_by',
    'access_token','refresh_token','token','password','secret','authorization',
    'file_path','object_path','bucket_id','storage_path','storage_key','ip_address'
  ];
begin
  if p_value is null then return null; end if;
  case jsonb_typeof(p_value)
    when 'object' then
      v_result := '{}'::jsonb;
      for v_key, v_value in select key, value from jsonb_each(p_value)
      loop
        if not (lower(v_key) = any(v_excluded))
          and lower(v_key) !~ '(email|phone|token|password|secret|authorization|auth_user|ip_address|file_path|object_path|bucket)' then
          v_result := v_result || jsonb_build_object(v_key, private.redact_institutional_export_jsonb(v_value));
        end if;
      end loop;
      return v_result;
    when 'array' then
      select coalesce(jsonb_agg(private.redact_institutional_export_jsonb(value)), '[]'::jsonb)
        into v_result from jsonb_array_elements(p_value);
      return v_result;
    else
      return p_value;
  end case;
end;
$function$;

revoke all on function private.redact_institutional_export_jsonb(jsonb) from public, anon, authenticated;

create or replace function public.export_institutional_analysis_page(
  p_institution_id uuid,
  p_module text,
  p_offset integer default 0,
  p_limit integer default 500
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_is_superadmin boolean := coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin';
  v_authorized boolean := false;
  v_table text;
  v_total bigint;
  v_rows jsonb;
  v_has_table boolean;
  v_has_institution_id boolean;
  v_order_by text;
begin
  if v_actor is null or p_institution_id is null
    or p_offset is null or p_offset < 0 or p_offset > 1000000
    or p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception using errcode='42501', message='institutional_analysis_export_denied';
  end if;

  if v_is_superadmin then
    v_authorized := private.has_active_superadmin_workspace(p_institution_id)
      and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  else
    v_authorized := exists (
      select 1
      from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
      join public.roles r on r.id=mr.role_id
      where m.institution_id=p_institution_id and m.user_id=v_actor
        and m.status='active' and r.key='institution_admin'
    ) and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  end if;

  if not coalesce(v_authorized,false) then
    raise exception using errcode='42501', message='institutional_analysis_export_scope_or_permission_required';
  end if;

  if p_module = 'import_trace' then
    select count(*) into v_total
    from public.audit_logs a
    where a.institution_id=p_institution_id
      and a.action='institution.import.batch_completed'
      and a.entity_type='institution_import_batch';
    select coalesce(jsonb_agg(q.row_data order by q.ordinal),'[]'::jsonb)
      into v_rows
    from (
      select row_number() over (order by a.created_at, a.id) as ordinal,
        private.redact_institutional_export_jsonb(jsonb_build_object(
          'batch_id',a.entity_id,'created_at',a.created_at,'trace',a.metadata
        )) as row_data
      from public.audit_logs a
      where a.institution_id=p_institution_id
        and a.action='institution.import.batch_completed'
        and a.entity_type='institution_import_batch'
      order by a.created_at, a.id
      offset p_offset limit p_limit
    ) q;
    return jsonb_build_object('available',true,'rows',coalesce(v_rows,'[]'::jsonb),'total_count',v_total);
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
    when 'memberships' then 'memberships'
    when 'membership_roles' then 'membership_roles'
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
    when 'audit_logs' then 'audit_logs'
    else null
  end;

  if v_table is null then
    raise exception using errcode='22023', message='institutional_analysis_module_not_allowed';
  end if;

  select exists (
    select 1 from information_schema.tables
    where table_schema='public' and table_name=v_table
  ) into v_has_table;
  if not v_has_table then
    return jsonb_build_object('available',false,'reason','La tabla '||v_table||' no existe en el esquema aplicado.','rows','[]'::jsonb,'total_count',0);
  end if;

  select exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name=v_table and column_name='institution_id'
  ) into v_has_institution_id;
  if not v_has_institution_id then
    return jsonb_build_object('available',false,'reason','La tabla '||v_table||' no tiene columna institution_id y no puede aislarse de forma segura.','rows','[]'::jsonb,'total_count',0);
  end if;

  select coalesce(string_agg(format('t.%I',a.attname), ', ' order by key_column.ordinality), 't.ctid')
    into v_order_by
  from pg_index i
  cross join lateral unnest(i.indkey) with ordinality as key_column(attnum, ordinality)
  join pg_attribute a on a.attrelid=i.indrelid and a.attnum=key_column.attnum
  where i.indrelid=to_regclass(format('public.%I',v_table))
    and i.indisprimary;

  execute format('select count(*) from public.%I t where t.institution_id=$1',v_table)
    into v_total using p_institution_id;

  execute format(
    'select coalesce(jsonb_agg(q.row_data order by q.ordinal), ''[]''::jsonb) from (' ||
    'select row_number() over (order by %s) as ordinal, ' ||
    'private.redact_institutional_export_jsonb(to_jsonb(t)) as row_data ' ||
    'from public.%I t where t.institution_id=$1 order by %s offset $2 limit $3' ||
    ') q',
    v_order_by, v_table, v_order_by
  ) into v_rows using p_institution_id,p_offset,p_limit;

  return jsonb_build_object('available',true,'rows',coalesce(v_rows,'[]'::jsonb),'total_count',v_total);
end;
$function$;

create or replace function public.audit_institutional_analysis_export(
  p_institution_id uuid,
  p_manifest jsonb
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_is_superadmin boolean := coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin';
  v_authorized boolean := false;
begin
  if v_actor is null or p_institution_id is null
    or jsonb_typeof(p_manifest) is distinct from 'object'
    or pg_catalog.pg_column_size(p_manifest)>16384 then
    raise exception using errcode='42501', message='institutional_analysis_audit_rejected';
  end if;

  if v_is_superadmin then
    v_authorized := private.has_active_superadmin_workspace(p_institution_id)
      and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  else
    v_authorized := exists (
      select 1 from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
      join public.roles r on r.id=mr.role_id
      where m.institution_id=p_institution_id and m.user_id=v_actor
        and m.status='active' and r.key='institution_admin'
    ) and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  end if;

  if not coalesce(v_authorized,false) then
    raise exception using errcode='42501', message='institutional_analysis_audit_scope_or_permission_required';
  end if;

  insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_institution_id,v_actor,'institution.analysis.exported','institutional_analysis_export',
    coalesce(p_manifest->>'checksum_sha256',p_manifest->>'module','analysis'),
    private.redact_institutional_export_jsonb(p_manifest) || jsonb_build_object('exported_at',pg_catalog.now()));
  return true;
end;
$function$;

revoke all on function public.export_institutional_analysis_page(uuid,text,integer,integer) from public,anon;
revoke all on function public.audit_institutional_analysis_export(uuid,jsonb) from public,anon;
grant execute on function public.export_institutional_analysis_page(uuid,text,integer,integer) to authenticated;
grant execute on function public.audit_institutional_analysis_export(uuid,jsonb) to authenticated;

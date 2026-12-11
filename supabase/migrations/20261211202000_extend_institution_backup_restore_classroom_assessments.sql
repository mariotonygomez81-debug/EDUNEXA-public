-- Extend institutional backup/restore for Etapa 7 without breaking older 1.0.0 archives.
-- New datasets are exported; absent new arrays in historical archives are treated as empty.
-- Restore remains tenant-scoped, idempotent, and restricted to existing Auth identities.

create or replace function public.export_institution_backup(p_institution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_institution record;
  v_membership_id uuid;
  v_table text;
  v_rows jsonb;
  v_data jsonb := '{}'::jsonb;
  v_expected text[] := array[
    'campuses','grading_scales','grading_scale_levels','academic_years','education_levels','courses','subjects','divisions',
    'course_subjects','students','student_memberships','guardians','enrollments','enrollment_events','student_guardians','staff_assignments',
    'administrative_records','admin_documents','prefect_novelties','teacher_guardian_appointments',
    'prefect_attendance_sessions','prefect_attendance_records','notifications','notification_preferences',
    'grading_periods','report_card_workflows','report_card_workflow_events','report_card_snapshots','academic_calendar_events',
    'attendance_sessions','attendance_records','assessments','grade_records','grade_record_events',
    'virtual_classrooms','classroom_members','classroom_materials','classroom_term_feedback','classroom_term_feedback_events',
    'assignments','submissions','classroom_assignment_assessments','classroom_assignment_assessment_events',
    'announcements','conversations','conversation_members','messages','public_site_pages'
  ];
  v_memberships jsonb;
  v_roles jsonb;
  v_profiles jsonb;
begin
  if v_actor is null or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin' then
    raise exception using errcode='42501', message='institution_admin_session_required';
  end if;
  select i.id,i.slug,i.display_name into v_institution
    from public.institutions i where i.id=p_institution_id and i.status='active';
  if v_institution.id is null then
    raise exception using errcode='P0002', message='institution_not_found';
  end if;
  select m.id into v_membership_id
    from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id
    where m.institution_id=p_institution_id and m.user_id=v_actor
      and m.status='active' and r.key='institution_admin'
    limit 1;
  if v_membership_id is null then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;

  foreach v_table in array v_expected loop
    execute pg_catalog.format(
      'select coalesce(jsonb_agg(case when $2 in (''classroom_materials'',''submissions'') then to_jsonb(t)-''file_path'' else to_jsonb(t) end), ''[]''::jsonb) from public.%I t where t.institution_id = $1',
      v_table
    ) into v_rows using p_institution_id,v_table;
    v_data := v_data || jsonb_build_object(v_table,coalesce(v_rows,'[]'::jsonb));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',m.id,'institution_id',m.institution_id,'user_id',m.user_id,'status',m.status
  )),'[]'::jsonb) into v_memberships
  from public.memberships m
  join auth.users au on au.id=m.user_id
  where m.institution_id=p_institution_id
    and coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin';

  select coalesce(jsonb_agg(jsonb_build_object(
    'membership_id',mr.membership_id,'role_id',mr.role_id
  )),'[]'::jsonb) into v_roles
  from public.membership_roles mr
  join public.memberships m on m.id=mr.membership_id and m.institution_id=p_institution_id
  join auth.users au on au.id=m.user_id
  where coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'first_name',p.first_name,'last_name',p.last_name,'display_name',p.display_name
  )),'[]'::jsonb) into v_profiles
  from public.profiles p
  join public.memberships m on m.user_id=p.id and m.institution_id=p_institution_id
  join auth.users au on au.id=p.id
  where coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin';

  return jsonb_build_object(
    'format','EDUNEXA_INSTITUTION_BACKUP',
    'schema_version','1.0.0',
    'institution',jsonb_build_object('id',v_institution.id,'slug',v_institution.slug,'display_name',v_institution.display_name),
    'created_at',pg_catalog.now(),
    'created_by',v_actor,
    'data',v_data,
    'memberships',v_memberships,
    'membership_roles',v_roles,
    'profile_snapshots',v_profiles
  );
end;
$$;

create or replace function public.restore_institution_backup(
  p_institution_id uuid,
  p_archive jsonb,
  p_checksum text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_slug text;
  v_membership_id uuid;
  v_count bigint;
  v_total integer := 0;
  v_counts jsonb := '{}'::jsonb;
  v_table text;
  v_expected text[] := array[
    'campuses','grading_scales','grading_scale_levels','academic_years','education_levels','courses','subjects','divisions',
    'course_subjects','students','student_memberships','guardians','enrollments','enrollment_events','student_guardians','staff_assignments',
    'administrative_records','admin_documents','prefect_novelties','teacher_guardian_appointments',
    'prefect_attendance_sessions','prefect_attendance_records','notifications','notification_preferences',
    'grading_periods','report_card_workflows','report_card_workflow_events','report_card_snapshots','academic_calendar_events',
    'attendance_sessions','attendance_records','assessments','grade_records','grade_record_events',
    'virtual_classrooms','classroom_members','classroom_materials','classroom_term_feedback','classroom_term_feedback_events',
    'assignments','submissions','classroom_assignment_assessments','classroom_assignment_assessment_events',
    'announcements','conversations','conversation_members','messages','public_site_pages'
  ];
  v_row jsonb;
  v_membership jsonb;
  v_role jsonb;
begin
  if v_actor is null or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin' then
    raise exception using errcode='42501', message='institution_admin_session_required';
  end if;
  if p_checksum is null or p_checksum !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_archive) <> 'object'
    or p_archive->>'format' <> 'EDUNEXA_INSTITUTION_BACKUP'
    or p_archive->>'schema_version' <> '1.0.0'
    or p_archive->'manifest'->>'checksum_sha256' is distinct from p_checksum
    or jsonb_typeof(p_archive->'manifest'->'counts') <> 'object'
    or pg_catalog.pg_column_size(p_archive) > 12582912
    or (p_archive->'institution'->>'id')::uuid is distinct from p_institution_id
    or jsonb_typeof(p_archive->'data') <> 'object' then
    raise exception using errcode='22023', message='invalid_institution_backup_archive';
  end if;

  select i.slug into v_slug from public.institutions i
    where i.id=p_institution_id and i.status='active';
  if v_slug is null then
    raise exception using errcode='P0002', message='institution_not_found';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  join public.membership_roles mr on mr.membership_id=m.id
  join public.roles r on r.id=mr.role_id
  where m.institution_id=p_institution_id and m.user_id=v_actor
    and m.status='active' and r.key='institution_admin'
  limit 1;
  if v_membership_id is null then
    raise exception using errcode='42501', message='institution_admin_role_required';
  end if;

  -- Every archived membership must still resolve to the exact same Auth identity.
  if jsonb_typeof(p_archive->'memberships') <> 'array' then
    raise exception using errcode='22023', message='backup_memberships_missing';
  end if;
  for v_membership in select value from jsonb_array_elements(p_archive->'memberships')
  loop
    if (v_membership->>'institution_id')::uuid is distinct from p_institution_id
      or coalesce(v_membership->>'id','') !~ '^[0-9a-f-]{36}$'
      or coalesce(v_membership->>'user_id','') !~ '^[0-9a-f-]{36}$'
      or not exists (select 1 from auth.users au where au.id=(v_membership->>'user_id')::uuid)
      or exists (select 1 from auth.users au where au.id=(v_membership->>'user_id')::uuid
        and au.raw_app_meta_data->>'platform_role'='superadmin') then
      raise exception using errcode='23503', message='archived_auth_identity_missing_or_protected';
    end if;
    if exists (select 1 from public.memberships m
      where m.id=(v_membership->>'id')::uuid
        and (m.institution_id<>p_institution_id or m.user_id<>(v_membership->>'user_id')::uuid)) then
      raise exception using errcode='23503', message='archived_membership_id_conflict';
    end if;
  end loop;

  -- Recreate missing memberships only for Auth users that already exist.
  -- Active in the archive becomes ended, requiring a separate manual reactivation.
  insert into public.memberships(id,institution_id,user_id,status)
  select (item.value->>'id')::uuid,p_institution_id,(item.value->>'user_id')::uuid,
    case when item.value->>'status'='active' then 'ended'
         when item.value->>'status' in ('invited','suspended','ended') then item.value->>'status'
         else 'ended' end
  from jsonb_array_elements(p_archive->'memberships') item
  where not exists (select 1 from public.memberships m
    where m.id=(item.value->>'id')::uuid
       or (m.institution_id=p_institution_id and m.user_id=(item.value->>'user_id')::uuid));
  get diagnostics v_count = row_count;
  v_counts:=v_counts||jsonb_build_object('memberships_recreated_inactive',v_count);

  -- Restore missing profile rows only; existing profile data is never overwritten.
  insert into public.profiles(id,first_name,last_name,display_name)
  select (item.value->>'id')::uuid,
    nullif(item.value->>'first_name',''),nullif(item.value->>'last_name',''),
    nullif(item.value->>'display_name','')
  from jsonb_array_elements(p_archive->'profile_snapshots') item
  join auth.users au on au.id=(item.value->>'id')::uuid
  where coalesce(au.raw_app_meta_data->>'platform_role','')<>'superadmin'
    and exists (select 1 from public.memberships m
      where m.institution_id=p_institution_id and m.user_id=au.id)
    and not exists (select 1 from public.profiles p where p.id=au.id);
  get diagnostics v_count = row_count;
  v_counts:=v_counts||jsonb_build_object('profiles_recreated',v_count);

  -- Verify that the profile snapshots refer only to users already linked to this tenant.
  if jsonb_typeof(p_archive->'profile_snapshots') <> 'array' then
    raise exception using errcode='22023', message='backup_profiles_missing';
  end if;
  for v_row in select value from jsonb_array_elements(p_archive->'profile_snapshots')
  loop
    if not exists (
      select 1 from public.memberships m
      where m.institution_id=p_institution_id and m.user_id=(v_row->>'id')::uuid
    ) then
      raise exception using errcode='23503', message='profile_snapshot_outside_institution';
    end if;
  end loop;

  -- Validate all data arrays and institution boundaries before making any changes.
  foreach v_table in array v_expected loop
    if jsonb_typeof(p_archive->'data'->v_table) <> 'array' then
      if v_table in ('grade_record_events','classroom_term_feedback','classroom_term_feedback_events',
        'classroom_assignment_assessments','classroom_assignment_assessment_events')
        and p_archive->'data'->v_table is null then
        continue;
      end if;
      raise exception using errcode='22023', message='backup_table_missing: ' || v_table;
    end if;
    if (p_archive->'manifest'->'counts'->>v_table)::integer is distinct from
      jsonb_array_length(p_archive->'data'->v_table) then
      raise exception using errcode='22023', message='backup_manifest_count_mismatch: ' || v_table;
    end if;
    v_total := v_total + jsonb_array_length(p_archive->'data'->v_table);
    for v_row in select value from jsonb_array_elements(p_archive->'data'->v_table)
    loop
      if (v_row->>'institution_id')::uuid is distinct from p_institution_id then
        raise exception using errcode='42501', message='cross_institution_row_blocked: ' || v_table;
      end if;
    end loop;
  end loop;
  if (p_archive->'manifest'->'counts'->>'memberships')::integer is distinct from jsonb_array_length(p_archive->'memberships')
    or (p_archive->'manifest'->'counts'->>'membership_roles')::integer is distinct from jsonb_array_length(p_archive->'membership_roles')
    or (p_archive->'manifest'->'counts'->>'profile_snapshots')::integer is distinct from jsonb_array_length(p_archive->'profile_snapshots') then
    raise exception using errcode='22023', message='backup_manifest_identity_count_mismatch';
  end if;
  v_total := v_total + jsonb_array_length(p_archive->'memberships')
    + jsonb_array_length(p_archive->'membership_roles') + jsonb_array_length(p_archive->'profile_snapshots');
  if v_total > 50000 then
    raise exception using errcode='22023', message='backup_record_limit_exceeded';
  end if;

  insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_institution_id,v_actor,'institution.backup.restore_started','institution_backup',p_checksum,
    jsonb_build_object('checksum_sha256',p_checksum,'source_created_at',p_archive->>'created_at'));

  insert into public.campuses select * from jsonb_populate_recordset(null::public.campuses,p_archive->'data'->'campuses') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('campuses',v_count);
  insert into public.grading_scales select * from jsonb_populate_recordset(null::public.grading_scales,p_archive->'data'->'grading_scales') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('grading_scales',v_count);
  insert into public.grading_scale_levels select * from jsonb_populate_recordset(null::public.grading_scale_levels,p_archive->'data'->'grading_scale_levels') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('grading_scale_levels',v_count);
  insert into public.academic_years select * from jsonb_populate_recordset(null::public.academic_years,p_archive->'data'->'academic_years') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('academic_years',v_count);
  insert into public.education_levels select * from jsonb_populate_recordset(null::public.education_levels,p_archive->'data'->'education_levels') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('education_levels',v_count);
  insert into public.courses select * from jsonb_populate_recordset(null::public.courses,p_archive->'data'->'courses') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('courses',v_count);
  insert into public.subjects select * from jsonb_populate_recordset(null::public.subjects,p_archive->'data'->'subjects') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('subjects',v_count);
  insert into public.divisions select * from jsonb_populate_recordset(null::public.divisions,p_archive->'data'->'divisions') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('divisions',v_count);
  insert into public.course_subjects select * from jsonb_populate_recordset(null::public.course_subjects,p_archive->'data'->'course_subjects') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('course_subjects',v_count);
  insert into public.students select * from jsonb_populate_recordset(null::public.students,p_archive->'data'->'students') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('students',v_count);
  insert into public.student_memberships select * from jsonb_populate_recordset(null::public.student_memberships,p_archive->'data'->'student_memberships') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('student_memberships',v_count);
  insert into public.guardians select * from jsonb_populate_recordset(null::public.guardians,p_archive->'data'->'guardians') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('guardians',v_count);
  insert into public.enrollments select * from jsonb_populate_recordset(null::public.enrollments,p_archive->'data'->'enrollments') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('enrollments',v_count);
  insert into public.enrollment_events select * from jsonb_populate_recordset(null::public.enrollment_events,p_archive->'data'->'enrollment_events') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('enrollment_events',v_count);
  insert into public.student_guardians select * from jsonb_populate_recordset(null::public.student_guardians,p_archive->'data'->'student_guardians') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('student_guardians',v_count);
  insert into public.staff_assignments select * from jsonb_populate_recordset(null::public.staff_assignments,p_archive->'data'->'staff_assignments') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('staff_assignments',v_count);
  insert into public.administrative_records select * from jsonb_populate_recordset(null::public.administrative_records,p_archive->'data'->'administrative_records') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('administrative_records',v_count);
  insert into public.admin_documents select * from jsonb_populate_recordset(null::public.admin_documents,p_archive->'data'->'admin_documents') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('admin_documents',v_count);
  insert into public.prefect_novelties select * from jsonb_populate_recordset(null::public.prefect_novelties,p_archive->'data'->'prefect_novelties') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('prefect_novelties',v_count);
  insert into public.teacher_guardian_appointments select * from jsonb_populate_recordset(null::public.teacher_guardian_appointments,p_archive->'data'->'teacher_guardian_appointments') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('teacher_guardian_appointments',v_count);
  insert into public.prefect_attendance_sessions select * from jsonb_populate_recordset(null::public.prefect_attendance_sessions,p_archive->'data'->'prefect_attendance_sessions') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('prefect_attendance_sessions',v_count);
  insert into public.prefect_attendance_records select * from jsonb_populate_recordset(null::public.prefect_attendance_records,p_archive->'data'->'prefect_attendance_records') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('prefect_attendance_records',v_count);
  insert into public.notifications select * from jsonb_populate_recordset(null::public.notifications,p_archive->'data'->'notifications') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('notifications',v_count);
  insert into public.notification_preferences select * from jsonb_populate_recordset(null::public.notification_preferences,p_archive->'data'->'notification_preferences') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('notification_preferences',v_count);
  insert into public.grading_periods select * from jsonb_populate_recordset(null::public.grading_periods,p_archive->'data'->'grading_periods') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('grading_periods',v_count);
  insert into public.report_card_workflows select * from jsonb_populate_recordset(null::public.report_card_workflows,p_archive->'data'->'report_card_workflows') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('report_card_workflows',v_count);
  insert into public.report_card_workflow_events select * from jsonb_populate_recordset(null::public.report_card_workflow_events,p_archive->'data'->'report_card_workflow_events') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('report_card_workflow_events',v_count);
  insert into public.report_card_snapshots select * from jsonb_populate_recordset(null::public.report_card_snapshots,p_archive->'data'->'report_card_snapshots') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('report_card_snapshots',v_count);
  insert into public.academic_calendar_events select * from jsonb_populate_recordset(null::public.academic_calendar_events,p_archive->'data'->'academic_calendar_events') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('academic_calendar_events',v_count);
  insert into public.attendance_sessions select * from jsonb_populate_recordset(null::public.attendance_sessions,p_archive->'data'->'attendance_sessions') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('attendance_sessions',v_count);
  insert into public.attendance_records select * from jsonb_populate_recordset(null::public.attendance_records,p_archive->'data'->'attendance_records') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('attendance_records',v_count);
  insert into public.assessments select * from jsonb_populate_recordset(null::public.assessments,p_archive->'data'->'assessments') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('assessments',v_count);
  insert into public.grade_records select * from jsonb_populate_recordset(null::public.grade_records,p_archive->'data'->'grade_records') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('grade_records',v_count);
  insert into public.virtual_classrooms select * from jsonb_populate_recordset(null::public.virtual_classrooms,p_archive->'data'->'virtual_classrooms') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('virtual_classrooms',v_count);
  insert into public.classroom_members select * from jsonb_populate_recordset(null::public.classroom_members,p_archive->'data'->'classroom_members') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_members',v_count);
  insert into public.classroom_materials select * from jsonb_populate_recordset(null::public.classroom_materials,p_archive->'data'->'classroom_materials') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_materials',v_count);
  insert into public.classroom_term_feedback select * from jsonb_populate_recordset(null::public.classroom_term_feedback,coalesce(p_archive->'data'->'classroom_term_feedback','[]'::jsonb)) on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_term_feedback',v_count);
  insert into public.classroom_term_feedback_events select * from jsonb_populate_recordset(null::public.classroom_term_feedback_events,coalesce(p_archive->'data'->'classroom_term_feedback_events','[]'::jsonb)) on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_term_feedback_events',v_count);
  insert into public.assignments select * from jsonb_populate_recordset(null::public.assignments,p_archive->'data'->'assignments') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('assignments',v_count);
  insert into public.submissions select * from jsonb_populate_recordset(null::public.submissions,p_archive->'data'->'submissions') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('submissions',v_count);
  insert into public.classroom_assignment_assessments select * from jsonb_populate_recordset(null::public.classroom_assignment_assessments,coalesce(p_archive->'data'->'classroom_assignment_assessments','[]'::jsonb)) on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_assignment_assessments',v_count);
  insert into public.classroom_assignment_assessment_events select * from jsonb_populate_recordset(null::public.classroom_assignment_assessment_events,coalesce(p_archive->'data'->'classroom_assignment_assessment_events','[]'::jsonb)) on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('classroom_assignment_assessment_events',v_count);
  insert into public.grade_record_events select * from jsonb_populate_recordset(null::public.grade_record_events,coalesce(p_archive->'data'->'grade_record_events','[]'::jsonb)) on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('grade_record_events',v_count);
  insert into public.announcements select * from jsonb_populate_recordset(null::public.announcements,p_archive->'data'->'announcements') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('announcements',v_count);
  insert into public.conversations select * from jsonb_populate_recordset(null::public.conversations,p_archive->'data'->'conversations') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('conversations',v_count);
  insert into public.conversation_members select * from jsonb_populate_recordset(null::public.conversation_members,p_archive->'data'->'conversation_members') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('conversation_members',v_count);
  insert into public.messages select * from jsonb_populate_recordset(null::public.messages,p_archive->'data'->'messages') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('messages',v_count);
  insert into public.public_site_pages select * from jsonb_populate_recordset(null::public.public_site_pages,p_archive->'data'->'public_site_pages') on conflict do nothing;
  get diagnostics v_count = row_count; v_counts:=v_counts||jsonb_build_object('public_site_pages',v_count);

  -- Restore missing non-privileged role links even on recreated ended memberships.
  -- Ended status blocks access until separate institutional approval.
  if jsonb_typeof(p_archive->'membership_roles') <> 'array' then
    raise exception using errcode='22023', message='backup_membership_roles_missing';
  end if;
  for v_role in select value from jsonb_array_elements(p_archive->'membership_roles')
  loop
    if not exists (
      select 1 from public.memberships m
      where m.id=(v_role->>'membership_id')::uuid and m.institution_id=p_institution_id
    ) or not exists (select 1 from public.roles r where r.id=(v_role->>'role_id')::uuid) then
      raise exception using errcode='23503', message='membership_role_reference_not_found';
    end if;
  end loop;
  insert into public.membership_roles(membership_id,institution_id,role_id)
    select (archived_role.value->>'membership_id')::uuid,p_institution_id,(archived_role.value->>'role_id')::uuid
    from jsonb_array_elements(p_archive->'membership_roles') archived_role
    join public.memberships m on m.id=(archived_role.value->>'membership_id')::uuid
      and m.institution_id=p_institution_id
    join public.roles r on r.id=(archived_role.value->>'role_id')::uuid
      and r.key not in ('institution_admin','superadmin')
    on conflict do nothing;
  get diagnostics v_count = row_count;
  v_counts:=v_counts||jsonb_build_object(
    'membership_roles_restored',v_count,
    'membership_roles_skipped',jsonb_array_length(p_archive->'membership_roles')-v_count
  );

  v_counts:=v_counts||jsonb_build_object(
    'memberships_snapshot_only',jsonb_array_length(p_archive->'memberships'),
    'profile_snapshots_only',jsonb_array_length(p_archive->'profile_snapshots')
  );
  insert into public.audit_logs(institution_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_institution_id,v_actor,'institution.backup.restored','institution_backup',p_checksum,
    jsonb_build_object('checksum_sha256',p_checksum,'restored_counts',v_counts,
      'auth_accounts_created',false,'membership_status_activated',false,'existing_profiles_overwritten',false,'global_profiles_changed',false));
  return jsonb_build_object('ok',true,'checksum_sha256',p_checksum,'restored',v_counts,
    'message','Restauración completada. Las membresías recuperadas quedaron inactivas y requieren habilitación manual.');
end;
$$;

revoke all on function public.export_institution_backup(uuid) from public, anon;
grant execute on function public.export_institution_backup(uuid) to authenticated;
revoke all on function public.restore_institution_backup(uuid,jsonb,text) from public, anon;
grant execute on function public.restore_institution_backup(uuid,jsonb,text) to authenticated;

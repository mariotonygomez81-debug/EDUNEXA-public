-- Complete the existing configuration-only institution clone workflow.
-- Adds a non-mutating preview, richer lifecycle projection and replay-safe approval.
-- Repository-only migration: do not apply to hosted Supabase without explicit authorization.

create or replace function public.platform_preview_clone_configuration(p_source_institution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_categories jsonb;
  v_result jsonb;
  v_profile jsonb;
  v_calendar jsonb;
  v_scales jsonb;
  v_structure jsonb;
  v_snapshot_updated_at timestamptz;
begin
  if p_source_institution_id is null then
    raise exception using errcode='22023',message='clone_source_required';
  end if;

  if not exists (
    select 1 from public.institutions i
    where i.id=p_source_institution_id and i.status='active'
  ) then
    raise exception using errcode='P0002',message='active_source_institution_not_found';
  end if;

  select c.config_value into v_profile
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id and c.config_key='institution_profile';
  select c.config_value into v_calendar
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id and c.config_key='academic_calendar';
  select c.config_value into v_scales
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id and c.config_key='grading_scales';
  select c.config_value into v_structure
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id and c.config_key='academic_structure';
  select max(c.updated_at) into v_snapshot_updated_at
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id;

  if v_profile is null or v_calendar is null or v_scales is null or v_structure is null
    or coalesce(v_profile->>'locale','')=''
    or coalesce(v_profile->>'timezone','')='' then
    raise exception using errcode='23514',message='clone_configuration_snapshot_incomplete';
  end if;
  if exists (
    select 1 from private.platform_institution_clone_config c
    where c.institution_id=p_source_institution_id
      and not private.platform_clone_json_is_safe(c.config_value)
  ) then
    raise exception using errcode='23514',message='unsafe_clone_configuration_rejected';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'key',c.config_key,
    'available',true,
    'top_level_items',case
      when jsonb_typeof(c.config_value)='array' then jsonb_array_length(c.config_value)
      when jsonb_typeof(c.config_value)='object' then jsonb_object_length(c.config_value)
      else 1 end
  ) order by c.config_key),'[]'::jsonb)
  into v_categories
  from private.platform_institution_clone_config c
  where c.institution_id=p_source_institution_id
    and c.config_key in (
      'branding','academic_calendar','grading_scales','academic_structure',
      'timetable_templates','notification_templates','module_settings'
    )
    and private.platform_clone_json_is_safe(c.config_value);

  v_result := jsonb_build_object(
    'source_institution_id',p_source_institution_id,
    'copy_mode','configuration_only',
    'snapshot_updated_at',v_snapshot_updated_at,
    'preview_generated_at',pg_catalog.now(),
    'categories',v_categories,
    'counts',jsonb_build_object(
      'academic_years',jsonb_array_length(coalesce(v_calendar->'academic_years','[]'::jsonb)),
      'grading_periods',jsonb_array_length(coalesce(v_calendar->'grading_periods','[]'::jsonb)),
      'grading_scales',jsonb_array_length(coalesce(v_scales->'scales','[]'::jsonb)),
      'grading_scale_levels',coalesce((
        select sum(jsonb_array_length(coalesce(s.value->'levels','[]'::jsonb)))
        from jsonb_array_elements(coalesce(v_scales->'scales','[]'::jsonb)) s(value)
      ),0),
      'education_levels',jsonb_array_length(coalesce(v_structure->'education_levels','[]'::jsonb)),
      'courses',jsonb_array_length(coalesce(v_structure->'courses','[]'::jsonb)),
      'campuses',jsonb_array_length(coalesce(v_structure->'campuses','[]'::jsonb)),
      'divisions',jsonb_array_length(coalesce(v_structure->'divisions','[]'::jsonb)),
      'subjects',jsonb_array_length(coalesce(v_structure->'subjects','[]'::jsonb)),
      'course_subjects',jsonb_array_length(coalesce(v_structure->'course_subjects','[]'::jsonb))
    ),
    'excluded_data',jsonb_build_array(
      'memberships','auth_users','students','guardians','enrollments',
      'attendance','grades','report_cards','messages','support_tickets','personal_files'
    ),
    'personal_data_copied',false,
    'preview_only',true
  );

  perform private.platform_audit_append(
    'platform.clone.preview',
    'institution_clone_configuration',
    p_source_institution_id::text,
    p_source_institution_id,
    'Vista previa de configuración institucional permitida para clonación',
    'clone-preview-'||p_source_institution_id::text||'-'||pg_catalog.txid_current()::text,
    'success',
    jsonb_build_object(
      'category_count',jsonb_array_length(v_categories),
      'copy_mode','configuration_only',
      'personal_data_included',false
    )
  );
  return v_result;
end;
$$;

create or replace function public.platform_approve_clone_job_idempotent(
  p_job_id uuid,
  p_request_id text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_claim jsonb;
  v_result jsonb;
begin
  if p_job_id is null
    or pg_catalog.length(coalesce(p_idempotency_key,'')) not between 1 and 128 then
    raise exception using errcode='22023',message='invalid_clone_approval_request';
  end if;

  v_claim := private.platform_idempotency_claim(
    v_actor,
    p_idempotency_key,
    'platform.clone.approve',
    jsonb_build_object('job_id',p_job_id)
  );
  if coalesce((v_claim->>'claimed')::boolean,false) is false then
    return v_claim->'result';
  end if;

  v_result := public.platform_approve_clone_job(p_job_id,p_request_id);
  perform private.platform_idempotency_complete(v_actor,p_idempotency_key,v_result);
  return v_result;
end;
$$;

create or replace function public.platform_list_clone_jobs()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',j.id,
    'source_institution_id',j.source_institution_id,
    'source_name',src.display_name,
    'target_institution_id',j.target_institution_id,
    'target_name',dst.display_name,
    'requested_by',j.requested_by,
    'approved_by',j.approved_by,
    'status',j.status,
    'copy_mode',j.copy_mode,
    'attempt_count',j.attempt_count,
    'lease_expires_at',j.lease_expires_at,
    'last_error_code',j.last_error_code,
    'reason',j.reason,
    'created_at',j.created_at,
    'approved_at',j.approved_at,
    'completed_at',j.completed_at,
    'result_summary',j.result_summary,
    'source_status',src.status,
    'target_status',dst.status
  ) order by j.created_at desc,j.id desc),'[]'::jsonb)
  into v_result
  from (
    select * from private.platform_clone_jobs
    order by created_at desc,id desc
    limit 100
  ) j
  join public.institutions src on src.id=j.source_institution_id
  join public.institutions dst on dst.id=j.target_institution_id;

  perform private.platform_audit_append(
    'platform.clone_jobs.list',
    'clone_jobs',
    null,
    null,
    'Consulta del historial de trabajos de clonación',
    'clone-jobs-list-'||pg_catalog.txid_current()::text,
    'success',
    jsonb_build_object('count',jsonb_array_length(v_result))
  );
  return v_result;
end;
$$;

revoke all on function public.platform_preview_clone_configuration(uuid) from public,anon;
revoke all on function public.platform_approve_clone_job_idempotent(uuid,text,text) from public,anon;
revoke all on function public.platform_list_clone_jobs() from public,anon;
grant execute on function public.platform_preview_clone_configuration(uuid) to authenticated;
grant execute on function public.platform_approve_clone_job_idempotent(uuid,text,text) to authenticated;
grant execute on function public.platform_list_clone_jobs() to authenticated;

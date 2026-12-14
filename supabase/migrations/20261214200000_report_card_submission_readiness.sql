-- Authoritative readiness check for the teacher report-card submission action.
-- Avoid deriving this gate from multiple independently RLS-filtered page queries.
create or replace function private.can_submit_report_card_impl(
  p_student_id uuid,
  p_grading_period_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_institution_id uuid;
  v_starts_on date;
  v_ends_on date;
  v_period_status text;
  v_membership_id uuid;
  v_latest_status text;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode='28000';
  end if;

  select gp.institution_id,gp.starts_on,gp.ends_on,gp.status
    into v_institution_id,v_starts_on,v_ends_on,v_period_status
  from public.grading_periods gp
  join public.students st
    on st.id=p_student_id and st.institution_id=gp.institution_id
  where gp.id=p_grading_period_id;

  if v_institution_id is null then
    raise exception 'Student or grading period not found' using errcode='22023';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  where m.user_id=v_user_id
    and m.institution_id=v_institution_id
    and m.status='active'
  limit 1;

  if v_membership_id is null
     or not private.has_institution_permission(v_institution_id,'grades.manage') then
    raise exception 'Report-card submission permission denied' using errcode='42501';
  end if;

  if v_period_status is distinct from 'closed' or v_ends_on>current_date then
    return false;
  end if;

  if not exists (
    select 1
    from public.enrollments e
    join public.assessments a
      on a.institution_id=e.institution_id
     and a.division_id=e.division_id
     and a.grading_period_id=p_grading_period_id
    where e.institution_id=v_institution_id
      and e.student_id=p_student_id
      and e.enrolled_on<=v_ends_on
      and (e.ended_on is null or e.ended_on>=v_starts_on)
      and private.can_manage_division(e.division_id,e.institution_id,'grades.manage')
  ) then
    return false;
  end if;

  if exists (
    select 1
    from public.enrollments e
    join public.assessments a
      on a.institution_id=e.institution_id
     and a.division_id=e.division_id
     and a.grading_period_id=p_grading_period_id
    left join public.grade_records gr
      on gr.institution_id=a.institution_id
     and gr.assessment_id=a.id
     and gr.student_id=e.student_id
    where e.institution_id=v_institution_id
      and e.student_id=p_student_id
      and e.enrolled_on<=v_ends_on
      and (e.ended_on is null or e.ended_on>=v_starts_on)
      and private.can_manage_division(e.division_id,e.institution_id,'grades.manage')
      and gr.score is null
  ) then
    return false;
  end if;

  select w.status into v_latest_status
  from public.report_card_workflows w
  where w.institution_id=v_institution_id
    and w.student_id=p_student_id
    and w.grading_period_id=p_grading_period_id
  order by w.version_number desc
  limit 1;

  return v_latest_status is null or v_latest_status='published';
end;
$function$;

revoke all on function private.can_submit_report_card_impl(uuid,uuid) from public,anon,authenticated;
grant execute on function private.can_submit_report_card_impl(uuid,uuid) to authenticated;

create or replace function public.can_submit_report_card(
  p_student_id uuid,
  p_grading_period_id uuid
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select private.can_submit_report_card_impl(p_student_id,p_grading_period_id);
$function$;

revoke all on function public.can_submit_report_card(uuid,uuid) from public,anon;
grant execute on function public.can_submit_report_card(uuid,uuid) to authenticated;

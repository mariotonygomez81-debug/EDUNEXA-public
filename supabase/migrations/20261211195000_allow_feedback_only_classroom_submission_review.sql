-- Allow teacher feedback-only reviews for ungraded assignments.
-- A NULL score means "leave the existing score unchanged"; it never clears a grade.
-- Scope, publication state, assignment maximum, and classroom.grade authorization
-- remain enforced by the existing private.can_access_submission guard.

create or replace function private.grade_classroom_submission_impl(
  p_submission_id uuid,
  p_score numeric,
  p_feedback text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_institution_id uuid;
  v_max_score numeric;
  v_published_at timestamptz;
  v_existing_score numeric;
  v_feedback text := nullif(btrim(p_feedback), '');
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_score is not null and p_score < 0 then
    raise exception 'Score must be zero or greater' using errcode = '22023';
  end if;
  if p_score is null and v_feedback is null then
    raise exception 'A score or feedback is required' using errcode = '22023';
  end if;
  if p_feedback is not null and length(p_feedback) > 5000 then
    raise exception 'Feedback cannot exceed 5000 characters' using errcode = '22023';
  end if;

  select s.institution_id, a.max_score, a.published_at, s.score
    into v_institution_id, v_max_score, v_published_at, v_existing_score
  from public.submissions s
  join public.assignments a on a.id = s.assignment_id and a.institution_id = s.institution_id
  where s.id = p_submission_id
  for update of s;

  if v_institution_id is null
     or not private.can_access_submission(p_submission_id, v_institution_id, 'classroom.grade') then
    raise exception 'Submission grading access denied' using errcode = '42501';
  end if;
  if v_published_at is null then
    raise exception 'A published assignment is required' using errcode = '23514';
  end if;
  if p_score is not null and v_max_score is null then
    raise exception 'A maximum score is required to record a grade' using errcode = '23514';
  end if;
  if p_score is not null and p_score > v_max_score then
    raise exception 'Score exceeds assignment maximum' using errcode = '23514';
  end if;

  update public.submissions
     set score = coalesce(p_score, v_existing_score),
         feedback = case when p_score is not null then v_feedback else coalesce(v_feedback, feedback) end,
         graded_by = v_user_id
   where id = p_submission_id and institution_id = v_institution_id;

  return p_submission_id;
end;
$function$;

revoke all on function private.grade_classroom_submission_impl(uuid,numeric,text) from public, anon;
grant execute on function private.grade_classroom_submission_impl(uuid,numeric,text) to authenticated;

-- Keep the public RPC signature and invoker-security contract unchanged.
create or replace function public.grade_classroom_submission(
  p_submission_id uuid,
  p_score numeric,
  p_feedback text default null
)
returns uuid
language sql
security invoker
set search_path = ''
as $function$
  select private.grade_classroom_submission_impl(p_submission_id, p_score, p_feedback);
$function$;

revoke all on function public.grade_classroom_submission(uuid,numeric,text) from public, anon;
grant execute on function public.grade_classroom_submission(uuid,numeric,text) to authenticated;

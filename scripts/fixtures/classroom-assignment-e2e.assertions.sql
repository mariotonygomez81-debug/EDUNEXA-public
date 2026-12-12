-- Post-browser assertions against the disposable local Supabase database only.
DO $$
DECLARE
  v_submission uuid;
  v_score numeric;
  v_feedback text;
  v_revision_count integer;
  v_ready_file_count integer;
  v_draft_count integer;
BEGIN
  SELECT s.id,s.score,s.feedback INTO v_submission,v_score,v_feedback
  FROM public.submissions s
  WHERE s.assignment_id='20000000-0000-4000-8000-000000000009'
    AND s.student_id='20000000-0000-4000-8000-000000000007';
  IF v_submission IS NULL THEN
    RAISE EXCEPTION 'E2E failed: submission was not persisted';
  END IF;
  IF v_score IS DISTINCT FROM 95::numeric
     OR v_feedback IS DISTINCT FROM 'Excelente trabajo. Revisá la bibliografía.' THEN
    RAISE EXCEPTION 'E2E failed: teacher grade/feedback were not persisted (score %, feedback %)',v_score,v_feedback;
  END IF;

  SELECT count(*) INTO v_revision_count
  FROM public.submission_revisions WHERE submission_id=v_submission;
  IF v_revision_count <> 1 THEN
    RAISE EXCEPTION 'E2E failed: expected exactly one submission revision after PDF retry, got %',v_revision_count;
  END IF;

  SELECT count(*) INTO v_ready_file_count
  FROM public.classroom_file_objects
  WHERE submission_id=v_submission AND purpose='submission' AND status='ready';
  IF v_ready_file_count <> 1 THEN
    RAISE EXCEPTION 'E2E failed: expected one finalized submission PDF, got %',v_ready_file_count;
  END IF;

  SELECT count(*) INTO v_draft_count
  FROM public.student_assignment_drafts
  WHERE assignment_id='20000000-0000-4000-8000-000000000009'
    AND student_id='20000000-0000-4000-8000-000000000007';
  IF v_draft_count <> 0 THEN
    RAISE EXCEPTION 'E2E failed: private draft was not cleared after submission';
  END IF;
  RAISE NOTICE 'PASS: submission, single revision, finalized PDF, grade, feedback and draft cleanup persisted';
END;
$$;

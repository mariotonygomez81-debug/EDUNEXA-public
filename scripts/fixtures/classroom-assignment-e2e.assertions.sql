-- Post-browser assertions against the disposable local Supabase database only.
DO $$
DECLARE
  v_submission uuid;
  v_score numeric;
  v_feedback text;
  v_revision_count integer;
  v_ready_file_count integer;
  v_draft_count integer;
  v_assessment_score numeric;
  v_grade_source_submission uuid;
  v_link_count integer;
  v_link_event_count integer;
  v_workflow_id uuid;
  v_workflow_status text;
  v_workflow_event_count integer;
  v_snapshot jsonb;
  v_snapshot_count integer;
  v_snapshot_assessment_found boolean;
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
  SELECT count(*) INTO v_link_count
  FROM public.classroom_assignment_assessments
  WHERE institution_id='10000000-0000-4000-8000-000000000001'
    AND assignment_id='20000000-0000-4000-8000-000000000009'
    AND assessment_id='20000000-0000-4000-8000-000000000011';
  IF v_link_count <> 1 THEN
    RAISE EXCEPTION 'E2E failed: expected exactly one task-to-assessment link, got %',v_link_count;
  END IF;

  SELECT count(*) INTO v_link_event_count
  FROM public.classroom_assignment_assessment_events
  WHERE institution_id='10000000-0000-4000-8000-000000000001'
    AND assignment_id='20000000-0000-4000-8000-000000000009'
    AND assessment_id='20000000-0000-4000-8000-000000000011'
    AND action='linked';
  IF v_link_event_count <> 1 THEN
    RAISE EXCEPTION 'E2E failed: expected one append-only assessment link event, got %',v_link_event_count;
  END IF;

  SELECT gr.score,gr.source_submission_id INTO v_assessment_score,v_grade_source_submission
  FROM public.grade_records gr
  WHERE gr.institution_id='10000000-0000-4000-8000-000000000001'
    AND gr.assessment_id='20000000-0000-4000-8000-000000000011'
    AND gr.student_id='20000000-0000-4000-8000-000000000007';
  IF v_assessment_score IS DISTINCT FROM 9.5::numeric
     OR v_grade_source_submission IS DISTINCT FROM v_submission THEN
    RAISE EXCEPTION 'E2E failed: task score 95/100 did not sync as 9.5/10 to grade_records (score %, source %)',
      v_assessment_score,v_grade_source_submission;
  END IF;

  SELECT w.id,w.status INTO v_workflow_id,v_workflow_status
  FROM public.report_card_workflows w
  WHERE w.institution_id='10000000-0000-4000-8000-000000000001'
    AND w.student_id='20000000-0000-4000-8000-000000000007'
    AND w.grading_period_id='20000000-0000-4000-8000-000000000010';
  IF v_workflow_id IS NULL OR v_workflow_status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'E2E failed: expected a published report card workflow, got %',v_workflow_status;
  END IF;

  SELECT count(*) INTO v_workflow_event_count
  FROM public.report_card_workflow_events
  WHERE workflow_id=v_workflow_id AND to_status IN ('submitted','approved','published');
  IF v_workflow_event_count <> 3 THEN
    RAISE EXCEPTION 'E2E failed: expected submitted, approved and published workflow events, got %',v_workflow_event_count;
  END IF;

  SELECT count(*) INTO v_snapshot_count
  FROM public.report_card_snapshots WHERE workflow_id=v_workflow_id;
  SELECT snapshot INTO v_snapshot
  FROM public.report_card_snapshots WHERE workflow_id=v_workflow_id;
  IF v_snapshot_count <> 1 OR v_snapshot->>'schema_version' IS DISTINCT FROM '3'
     OR v_snapshot->>'publication_audience' IS DISTINCT FROM 'both' THEN
    RAISE EXCEPTION 'E2E failed: expected one immutable v3 snapshot published to student and guardian; count %, schema %, audience %',
      v_snapshot_count,v_snapshot->>'schema_version',v_snapshot->>'publication_audience';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(v_snapshot->'subjects','[]'::jsonb)) AS subject(value)
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(subject.value->'assessments','[]'::jsonb)) AS assessment(value)
    WHERE assessment.value->>'title'='Evaluación integradora E2E'
      AND nullif(assessment.value->>'score','')::numeric=9.5
  ) INTO v_snapshot_assessment_found;
  IF NOT v_snapshot_assessment_found THEN
    RAISE EXCEPTION 'E2E failed: published report-card snapshot does not contain the synchronized 9.5/10 assessment';
  END IF;

  RAISE NOTICE 'PASS: submission, single revision, finalized PDF, feedback, 9.5/10 assessment sync, closed-period report workflow, v3 immutable snapshot and private draft cleanup persisted';
END;
$$;

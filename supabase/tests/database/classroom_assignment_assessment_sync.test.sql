-- Structural pgTAP checks for Etapa 7. Run only against an isolated database
-- after replaying the complete migration history; this file is not a production test.
set search_path to public, extensions;
begin;
select plan(32);

select ok((select c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname='classroom_assignment_assessments'),
 'assignment-assessment link table has RLS enabled');
select ok((select c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname='classroom_assignment_assessment_events'),
 'assignment-assessment audit table has RLS enabled');

select ok(not has_table_privilege('authenticated','public.classroom_assignment_assessments','SELECT'),
 'authenticated cannot read link rows directly');
select ok(not has_table_privilege('authenticated','public.classroom_assignment_assessments','INSERT'),
 'authenticated cannot create link rows directly');
select ok(not has_table_privilege('anon','public.classroom_assignment_assessments','SELECT'),
 'anon cannot read link rows');
select ok(not has_table_privilege('authenticated','public.classroom_assignment_assessment_events','UPDATE'),
 'audit events cannot be updated directly');

select ok(exists(select 1 from pg_attribute where attrelid='public.grade_records'::regclass
 and attname='source_submission_id' and not attisdropped),
 'grade records carry the source submission identity');
select ok(exists(select 1 from pg_attribute where attrelid='public.grade_record_events'::regclass
 and attname='source_submission_id' and not attisdropped),
 'grade events carry the source submission identity');

select ok(exists(select 1 from pg_index i join pg_class c on c.oid=i.indexrelid
 where c.relname='classroom_assignment_assessments_assignment_unique' and i.indisunique),
 'one assessment link per assignment is enforced');
select ok(exists(select 1 from pg_index i join pg_class c on c.oid=i.indexrelid
 where c.relname='classroom_assignment_assessments_assessment_unique' and i.indisunique),
 'one assignment per assessment is enforced');
select ok(exists(select 1 from pg_index i join pg_class c on c.oid=i.indexrelid
 where c.relname='grade_records_source_submission_unique' and i.indisunique and i.indpred is not null),
 'a submission cannot create duplicate grade records');

select ok(to_regprocedure('public.list_classroom_assignment_assessment_options(uuid)') is not null,
 'teacher assessment options RPC exists');
select ok(to_regprocedure('public.link_classroom_assignment_assessment(uuid,uuid)') is not null,
 'teacher link RPC exists');
select ok((select prosecdef from pg_proc where oid='private.link_classroom_assignment_assessment_impl(uuid,uuid)'::regprocedure),
 'private link implementation is SECURITY DEFINER');
select ok(not (select prosecdef from pg_proc where oid='public.link_classroom_assignment_assessment(uuid,uuid)'::regprocedure),
 'public link wrapper is SECURITY INVOKER');
select ok(has_function_privilege('authenticated','public.link_classroom_assignment_assessment(uuid,uuid)','EXECUTE'),
 'authenticated can execute the link RPC');
select ok(not has_function_privilege('anon','public.link_classroom_assignment_assessment(uuid,uuid)','EXECUTE'),
 'anon cannot execute the link RPC');

select ok(position('''schema_version'', 3' in pg_get_functiondef('private.create_report_card_snapshot_on_publish()'::regprocedure))>0
 and position('classroom_feedback' in pg_get_functiondef('private.create_report_card_snapshot_on_publish()'::regprocedure))>0,
 'published snapshot builder emits version 3 and classroom feedback');
select ok(exists(select 1 from pg_trigger where tgrelid='public.report_card_snapshots'::regclass
 and tgname='report_card_snapshot_immutable' and not tgisinternal),
 'published report snapshots remain immutable');
select ok(exists(select 1 from pg_trigger where tgrelid='public.report_card_workflows'::regclass
 and tgname='report_card_snapshot_on_publish' and not tgisinternal),
 'publication still invokes immutable snapshot generation');
select ok(exists(select 1 from pg_trigger where tgrelid='public.virtual_classrooms'::regclass
 and tgname='virtual_classrooms_preserve_assessment_links' and not tgisinternal),
 'classroom edits cannot silently invalidate a task-assessment link');
select ok(exists(select 1 from pg_trigger
 where tgrelid='public.assessments'::regclass and tgname='assessments_preserve_classroom_link'
 and not tgisinternal and position('max_score' in pg_get_triggerdef(oid))>0),
 'linked assessment maximum changes are checked before they can invalidate synchronization');
select ok((select condeferrable and condeferred from pg_constraint
 where conname='grade_records_source_submission_fk'),
 'submission source FK is deferred so historical backups can restore in dependency order');
select ok(position('classroom_assignment_assessments' in pg_get_functiondef('public.export_institution_backup(uuid)'::regprocedure))>0,
 'institutional backup export includes task-assessment links');
select ok(position('existing manual grades cannot be linked' in pg_get_functiondef('private.link_classroom_assignment_assessment_impl(uuid,uuid)'::regprocedure))>0,
 'task linking refuses assessments with existing manual grades');
select ok(position('correct the source task instead' in pg_get_functiondef('private.save_grade_records_batch_impl(uuid,jsonb,text)'::regprocedure))>0,
 'manual grade batch cannot overwrite a task-synchronized grade');
select ok(position('correct the source task instead' in pg_get_functiondef('private.save_classroom_term_gradebook_impl(uuid,uuid,jsonb)'::regprocedure))>0,
 'term gradebook cannot overwrite a task-synchronized grade');
select ok(position('source_submission_id' in pg_get_functiondef('private.grade_classroom_submission_impl(uuid,numeric,text)'::regprocedure))>0
 and position('grade_record_events' in pg_get_functiondef('private.grade_classroom_submission_impl(uuid,numeric,text)'::regprocedure))>0,
 'task grading records an idempotent, auditable academic source');
select ok(position('classroom_assignment_assessments' in pg_get_functiondef('public.restore_institution_backup(uuid,jsonb,text)'::regprocedure))>0
 and position('p_archive->''data''->v_table is null' in pg_get_functiondef('public.restore_institution_backup(uuid,jsonb,text)'::regprocedure))>0,
 'restore includes new relations and accepts legacy archives without them');

select ok(to_regprocedure('public.can_submit_report_card(uuid,uuid)') is not null,
 'authoritative report-card submission readiness RPC exists');
select ok((select prosecdef from pg_proc where oid='private.can_submit_report_card_impl(uuid,uuid)'::regprocedure),
 'private report-card readiness implementation is SECURITY DEFINER');
select ok(not (select prosecdef from pg_proc where oid='public.can_submit_report_card(uuid,uuid)'::regprocedure)
 and has_function_privilege('authenticated','public.can_submit_report_card(uuid,uuid)','EXECUTE')
 and not has_function_privilege('anon','public.can_submit_report_card(uuid,uuid)','EXECUTE'),
 'report-card readiness wrapper is SECURITY INVOKER and authenticated-only');

select * from finish();
rollback;

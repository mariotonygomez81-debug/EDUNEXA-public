\set ON_ERROR_STOP on

CREATE TEMP TABLE workspace_test_ids (
  institution_id uuid NOT NULL,
  other_institution_id uuid NOT NULL,
  workspace_id uuid
);

INSERT INTO auth.users(id,raw_app_meta_data)
VALUES ('00000000-0000-4000-8000-000000000001','{"platform_role":"superadmin"}'::jsonb)
ON CONFLICT(id) DO UPDATE SET raw_app_meta_data=auth.users.raw_app_meta_data || EXCLUDED.raw_app_meta_data;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","app_metadata":{"platform_role":"superadmin"}}',false);
DO $$
BEGIN
  IF auth.uid() IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid
    OR (SELECT raw_app_meta_data->>'platform_role' FROM auth.users WHERE id=auth.uid()) IS DISTINCT FROM 'superadmin' THEN
    RAISE EXCEPTION 'synthetic Superadmin Auth identity was not seeded correctly';
  END IF;
END $$;

INSERT INTO public.institutions(display_name,legal_name,slug,status)
VALUES ('Workspace sintético','Workspace sintético S.A.','workspace-sintetico','active')
RETURNING id \gset ws_
INSERT INTO public.institutions(display_name,legal_name,slug,status)
VALUES ('Workspace aislado','Workspace aislado S.A.','workspace-aislado','active')
RETURNING id \gset other_
INSERT INTO workspace_test_ids(institution_id,other_institution_id)
VALUES (:'ws_id', :'other_id');

-- Starting the workspace must preserve the global identity and create no membership.
DO $$
DECLARE v_institution uuid; v_other uuid; v_result jsonb; v_workspace uuid; v_actor uuid; v_student uuid; v_classroom uuid; v_division uuid;
BEGIN
  SELECT institution_id,other_institution_id INTO v_institution,v_other FROM workspace_test_ids;
  v_result:=public.platform_start_institution_workspace(
    v_institution,'Auditoría funcional sintética del contexto','now'::timestamptz + interval '1 hour',
    'workspace-start-test-0001'
  );
  v_workspace:=(v_result->>'workspace_id')::uuid;
  UPDATE workspace_test_ids SET workspace_id=v_workspace;
  IF v_result->>'identity_mode'<>'global_superadmin' OR v_result->>'status'<>'active' THEN
    RAISE EXCEPTION 'workspace must preserve global Superadmin identity';
  END IF;
  IF private.has_active_superadmin_workspace(v_institution) IS NOT TRUE
    OR private.has_institution_permission(v_institution,'classroom.manage') IS NOT TRUE
    OR private.has_institution_permission(v_institution,'students.read') IS NOT TRUE THEN
    RAISE EXCEPTION 'active workspace must grant allowlisted institution module permissions';
  END IF;
  IF private.has_institution_permission(v_institution,'arbitrary.module.permission') IS TRUE THEN
    RAISE EXCEPTION 'workspace must not grant arbitrary unlisted permission keys';
  END IF;
  INSERT INTO public.students(institution_id) VALUES(v_institution) RETURNING id INTO v_student;
  v_division:=gen_random_uuid();
  INSERT INTO public.virtual_classrooms(institution_id,division_id) VALUES(v_institution,v_division) RETURNING id INTO v_classroom;
  IF private.can_access_student(v_student,v_institution,'students.read') IS NOT TRUE
    OR private.can_manage_division(v_division,v_institution,'attendance.manage') IS NOT TRUE
    OR private.can_access_classroom(v_classroom,v_institution,'classroom.read') IS NOT TRUE
    OR private.can_access_classroom(v_classroom,v_institution,'classroom.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'active workspace must pass academic, division and classroom scoped guards';
  END IF;
  IF private.can_access_student(v_student,v_other,'students.read') IS TRUE
    OR private.can_manage_division(v_division,v_other,'attendance.manage') IS TRUE
    OR private.can_access_classroom(v_classroom,v_other,'classroom.read') IS TRUE THEN
    RAISE EXCEPTION 'academic and classroom guards must preserve tenant isolation';
  END IF;
  IF private.has_active_superadmin_workspace(v_other) IS TRUE
    OR private.has_institution_permission(v_other,'institution.manage') IS TRUE THEN
    RAISE EXCEPTION 'workspace permissions must not cross institution boundaries';
  END IF;
  SELECT auth.uid() INTO v_actor;
  IF EXISTS(SELECT 1 FROM public.memberships WHERE user_id=v_actor AND institution_id=v_institution) THEN
    RAISE EXCEPTION 'workspace must not create a synthetic institution membership';
  END IF;
  v_result:=public.platform_resolve_institution_workspace(v_institution);
  IF v_result->>'identity_mode'<>'global_superadmin'
    OR (v_result->>'institution_id')::uuid<>v_institution THEN
    RAISE EXCEPTION 'workspace resolution must return the selected institution and global identity mode';
  END IF;
  v_result:=public.platform_resolve_institution_workspace_by_slug('workspace-sintetico');
  IF v_result->>'status'<>'active' OR v_result->>'identity_mode'<>'global_superadmin'
    OR (v_result->>'institution_id')::uuid<>v_institution THEN
    RAISE EXCEPTION 'workspace slug resolution must return the active institution context';
  END IF;
END $$;

-- A non-Superadmin cannot inherit another actor's workspace.
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',false);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000004","app_metadata":{}}',false);
DO $$
DECLARE v_institution uuid;
BEGIN
  SELECT institution_id INTO v_institution FROM workspace_test_ids;
  IF private.has_active_superadmin_workspace(v_institution) IS TRUE
    OR private.has_institution_permission(v_institution,'institution.manage') IS TRUE THEN
    RAISE EXCEPTION 'ordinary identity must not inherit a Superadmin workspace';
  END IF;
END $$;

-- Expiration revokes effective authorization even if the row has not yet been swept.
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","app_metadata":{"platform_role":"superadmin"}}',false);
DO $$
DECLARE v_institution uuid; v_workspace uuid; v_resolved jsonb;
BEGIN
  SELECT institution_id,workspace_id INTO v_institution,v_workspace FROM workspace_test_ids;
  UPDATE private.platform_superadmin_workspaces
     SET created_at=now()-interval '2 seconds',expires_at=now()-interval '1 second'
   WHERE id=v_workspace;
  IF private.has_active_superadmin_workspace(v_institution) IS TRUE
    OR private.has_institution_permission(v_institution,'classroom.read') IS TRUE THEN
    RAISE EXCEPTION 'expired workspace must no longer authorize access';
  END IF;
  v_resolved:=public.platform_resolve_institution_workspace(v_institution);
  IF v_resolved->>'status'<>'expired' OR v_resolved->>'identity_mode'<>'global_superadmin' THEN
    RAISE EXCEPTION 'expired workspace resolution must return an expired context without granting access';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.platform_superadmin_workspaces WHERE id=v_workspace AND status='expired') THEN
    RAISE EXCEPTION 'expired workspace must be marked expired on resolution';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.platform_audit_events WHERE institution_id=v_institution
    AND action='platform.superadmin.workspace.expire' AND target_id=v_workspace::text) THEN
    RAISE EXCEPTION 'workspace expiry must be audited';
  END IF;
END $$;

-- Explicit revocation removes access and emits an append-only audit event.
DO $$
DECLARE v_institution uuid; v_workspace uuid; v_result jsonb;
BEGIN
  SELECT institution_id INTO v_institution FROM workspace_test_ids;
  v_result:=public.platform_start_institution_workspace(
    v_institution,'Prueba sintética de revocación inmediata','now'::timestamptz + interval '1 hour',
    'workspace-start-test-0002'
  );
  v_workspace:=(v_result->>'workspace_id')::uuid;
  PERFORM public.platform_revoke_institution_workspace(
    v_workspace,'Revocación sintética de contexto institucional','workspace-revoke-test-0001'
  );
  IF private.has_active_superadmin_workspace(v_institution) IS TRUE
    OR private.has_institution_permission(v_institution,'institution.manage') IS TRUE THEN
    RAISE EXCEPTION 'revoked workspace must immediately remove authorization';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.platform_superadmin_workspaces WHERE id=v_workspace
    AND status='revoked' AND revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'revocation state and timestamp must persist';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.platform_audit_events WHERE actor_user_id=auth.uid()
    AND institution_id=v_institution AND action='platform.superadmin.workspace.revoke'
    AND target_id=v_workspace::text AND outcome='success') THEN
    RAISE EXCEPTION 'workspace revocation must be audited with actor and institution';
  END IF;
END $$;

-- Start, resolve and revoke events must all be recorded, and audit rows cannot be mutated.
DO $$
DECLARE v_institution uuid; v_event_id uuid; v_before timestamptz; v_after timestamptz;
BEGIN
  SELECT institution_id INTO v_institution FROM workspace_test_ids;
  IF NOT EXISTS(SELECT 1 FROM private.platform_audit_events WHERE institution_id=v_institution
    AND action='platform.superadmin.workspace.start' AND actor_user_id=auth.uid())
    OR NOT EXISTS(SELECT 1 FROM private.platform_audit_events WHERE institution_id=v_institution
    AND action='platform.superadmin.workspace.resolve' AND actor_user_id=auth.uid()) THEN
    RAISE EXCEPTION 'workspace start and resolve must be audited';
  END IF;
  SELECT id,occurred_at INTO v_event_id,v_before FROM private.platform_audit_events
    WHERE institution_id=v_institution AND action='platform.superadmin.workspace.start'
    ORDER BY occurred_at DESC LIMIT 1;
  BEGIN
    UPDATE private.platform_audit_events SET reason='tampering attempt' WHERE id=v_event_id;
    RAISE EXCEPTION 'audit update unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM='audit update unexpectedly succeeded' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM private.platform_audit_events WHERE id=v_event_id;
    RAISE EXCEPTION 'audit delete unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM='audit delete unexpectedly succeeded' THEN RAISE; END IF;
  END;
  SELECT occurred_at INTO v_after FROM private.platform_audit_events WHERE id=v_event_id;
  IF v_after IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'audit event changed after tampering attempts'; END IF;
END $$;

SELECT 'PASS: synthetic Superadmin workspace authorization, tenant isolation, expiry, revocation and append-only audit' AS result;

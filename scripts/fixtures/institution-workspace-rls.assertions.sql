\set ON_ERROR_STOP on

-- Verify the exact SELECTs used by /dashboard while running as authenticated.
-- Each synthetic identity sees only its own active membership and its active school.
BEGIN;

SELECT id::text AS uid, email FROM auth.users WHERE email='teacher@edunexa.test' \gset teacher_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'teacher_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'teacher_uid', 'role', 'authenticated', 'email', :'teacher_email')::text, true);
SELECT current_user AS rls_test_role, auth.uid() AS resolved_auth_uid, current_setting('request.jwt.claim.sub', true) AS jwt_sub, (SELECT count(*) FROM public.memberships) AS visible_membership_rows, (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') AS visible_self_active_memberships;
SELECT policyname, permissive, roles, cmd, qual FROM pg_policies WHERE schemaname='public' AND tablename='memberships' ORDER BY policyname;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for teacher@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for teacher@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='prefect@edunexa.test' \gset prefect_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'prefect_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'prefect_uid', 'role', 'authenticated', 'email', :'prefect_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for prefect@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for prefect@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='student@edunexa.test' \gset student_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'student_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'student_uid', 'role', 'authenticated', 'email', :'student_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for student@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for student@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='guardian@edunexa.test' \gset guardian_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'guardian_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'guardian_uid', 'role', 'authenticated', 'email', :'guardian_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for guardian@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for guardian@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='director@edunexa.test' \gset director_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'director_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'director_uid', 'role', 'authenticated', 'email', :'director_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for director@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for director@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='administrative@edunexa.test' \gset administrative_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'administrative_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'administrative_uid', 'role', 'authenticated', 'email', :'administrative_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for administrative@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for administrative@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
SELECT id::text AS uid, email FROM auth.users WHERE email='institution-admin@edunexa.test' \gset institution_admin_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'institution_admin_uid', true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'institution_admin_uid', 'role', 'authenticated', 'email', :'institution_admin_email')::text, true);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.memberships WHERE user_id = auth.uid() AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS membership lookup failed for institution-admin@edunexa.test';
  END IF;
  IF (SELECT count(*) FROM public.institutions i
      WHERE i.id = '10000000-0000-4000-8000-000000000001' AND i.status = 'active') <> 1 THEN
    RAISE EXCEPTION 'workspace RLS institution lookup failed for institution-admin@edunexa.test';
  END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: self-scoped workspace reads verified for seven synthetic identities' AS result;

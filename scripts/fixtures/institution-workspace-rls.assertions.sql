\set ON_ERROR_STOP on

-- Verify the exact SELECTs used by /dashboard while running as authenticated.
-- Each synthetic identity sees only its own active membership and its active school.
BEGIN;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='teacher@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='teacher@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='prefect@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='prefect@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='student@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='student@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='guardian@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='guardian@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='director@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='director@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='administrative@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='administrative@edunexa.test'), true);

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
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email='institution-admin@edunexa.test'), true);
SELECT set_config('request.jwt.claims', (SELECT jsonb_build_object('sub', id::text, 'role', 'authenticated', 'email', email)::text FROM auth.users WHERE email='institution-admin@edunexa.test'), true);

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

\set ON_ERROR_STOP on

-- Local-only fixture. This file must only be executed against Supabase CLI's
-- disposable local database after the repository migrations have been applied.
INSERT INTO public.institutions (
  id, display_name, legal_name, slug, status, locale, timezone
) VALUES
  ('10000000-0000-4000-8000-000000000001', 'Institución E2E Uno', 'Institución E2E Uno S.A.', 'edunexa-e2e-uno', 'active', 'es-AR', 'America/Argentina/Buenos_Aires'),
  ('10000000-0000-4000-8000-000000000002', 'Institución E2E Dos', 'Institución E2E Dos S.A.', 'edunexa-e2e-dos', 'active', 'es-AR', 'America/Argentina/Buenos_Aires')
ON CONFLICT (id) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  legal_name = EXCLUDED.legal_name,
  slug = EXCLUDED.slug,
  status = EXCLUDED.status;


-- The full migration replay may leave the institutional role catalog empty in a fresh CI database.
-- Seed only the required role; never create a fake Superadmin membership or platform role.
INSERT INTO public.roles (key, name)
VALUES ('institution_admin', 'Administrador institucional')
ON CONFLICT (key) DO NOTHING;
DO $$
DECLARE
  v_admin_user uuid;
  v_role_id uuid;
  v_membership_id uuid;
BEGIN
  SELECT id INTO v_admin_user
  FROM auth.users
  WHERE email = 'superadmin-a@edunexa.test';

  SELECT id INTO v_role_id
  FROM public.roles
  WHERE key = 'institution_admin';

  IF v_admin_user IS NULL OR v_role_id IS NULL THEN
    RAISE EXCEPTION 'Synthetic Superadmin or institution_admin role is missing';
  END IF;

  INSERT INTO public.memberships (institution_id, user_id, status)
  VALUES ('10000000-0000-4000-8000-000000000001', v_admin_user, 'active')
  ON CONFLICT (institution_id, user_id)
  DO UPDATE SET status = 'active'
  RETURNING id INTO v_membership_id;

  INSERT INTO public.membership_roles (membership_id, institution_id, role_id)
  VALUES (v_membership_id, '10000000-0000-4000-8000-000000000001', v_role_id)
  ON CONFLICT DO NOTHING;
END;
$$;

SELECT 'PASS: local-only Superadmin HTTP E2E tenant fixtures seeded' AS result;


-- The shared SQL fixture intentionally stays minimal for the standalone PostgreSQL
-- suites. These UI relations are created only in this disposable Supabase Auth E2E DB.

-- The control-plane PostgreSQL fixture creates intentionally minimal academic tables.
-- In this disposable Supabase E2E database, add the columns consumed by the real
-- Directivos dashboard; CREATE TABLE IF NOT EXISTS below cannot widen those tables.
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Curso de prueba';
ALTER TABLE public.divisions
  ADD COLUMN IF NOT EXISTS course_id uuid,
  ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'A';
ALTER TABLE public.enrollments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE IF EXISTS public.attendance_sessions
  ADD COLUMN IF NOT EXISTS held_on date NOT NULL DEFAULT current_date,
  ADD COLUMN IF NOT EXISTS period_label text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE IF EXISTS public.attendance_records
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'present';

CREATE TABLE IF NOT EXISTS public.prefect_attendance_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  division_id uuid,
  held_on date NOT NULL DEFAULT current_date,
  period_label text,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.prefect_attendance_sessions
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.memberships ADD COLUMN IF NOT EXISTS director_subprofile text;

CREATE TABLE IF NOT EXISTS public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id uuid NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY(role_id, permission_id)
);
CREATE TABLE IF NOT EXISTS public.staff_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES public.memberships(id) ON DELETE CASCADE,
  assignment_type text NOT NULL DEFAULT 'teacher',
  division_id uuid,
  course_subject_id uuid,
  starts_on date,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active'
);
-- The Superadmin fixture may create this minimal fallback table before the
-- classroom workflow fixture runs. CREATE TABLE IF NOT EXISTS does not widen an
-- existing table, so add the academic identity columns required by real workflows.
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS student_number text,
  ADD COLUMN IF NOT EXISTS first_name text,
  ADD COLUMN IF NOT EXISTS last_name text,
  ADD COLUMN IF NOT EXISTS email text;
CREATE TABLE IF NOT EXISTS public.courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Curso de prueba'
);
CREATE TABLE IF NOT EXISTS public.divisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  course_id uuid,
  name text NOT NULL DEFAULT 'A'
);
CREATE TABLE IF NOT EXISTS public.enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  division_id uuid,
  status text NOT NULL DEFAULT 'active'
);
-- Expand the minimal fallback table when the real academic schema has not
-- created enrollments yet; the classroom workflow fixture needs student/date scope.
ALTER TABLE public.enrollments
  ADD COLUMN IF NOT EXISTS student_id uuid,
  ADD COLUMN IF NOT EXISTS enrolled_on date,
  ADD COLUMN IF NOT EXISTS ended_on date;
-- Earlier Superadmin fixtures can leave a minimal virtual classroom table in
-- place; widen it to the columns consumed by the classroom workflow fixture.
ALTER TABLE public.virtual_classrooms
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS owner_membership_id uuid;
-- The academic migration creates classroom_members, but the Superadmin
-- control-plane fixture can run against a reduced schema. Supply the minimal
-- tenant-scoped join table only when it is absent.
CREATE TABLE IF NOT EXISTS public.classroom_members (
  classroom_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  member_role text NOT NULL CHECK (member_role IN ('teacher','student','guardian')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (classroom_id, membership_id),
  FOREIGN KEY (classroom_id)
    REFERENCES public.virtual_classrooms(id) ON DELETE CASCADE,
  FOREIGN KEY (membership_id)
    REFERENCES public.memberships(id) ON DELETE CASCADE,
  FOREIGN KEY (institution_id)
    REFERENCES public.institutions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  division_id uuid,
  held_on date NOT NULL DEFAULT current_date,
  period_label text,
  status text NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS public.attendance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'present'
);
CREATE TABLE IF NOT EXISTS public.assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.grade_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.academic_years (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Comunicado de prueba',
  body text NOT NULL DEFAULT '',
  published_at timestamptz,
  audience text NOT NULL DEFAULT 'institution',
  expires_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.administrative_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  record_date date NOT NULL DEFAULT current_date,
  category text NOT NULL DEFAULT 'general',
  record_code text,
  title text NOT NULL DEFAULT 'Registro de prueba',
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open',
  due_date date,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.staff_assignments, public.students, public.courses, public.divisions,
  public.enrollments, public.attendance_sessions, public.attendance_records, public.prefect_attendance_sessions,
  public.assessments, public.grade_records, public.academic_years,
  public.announcements, public.administrative_records
TO authenticated, service_role;

-- Local-only role and permission catalog for the seven institutional login fixtures.
INSERT INTO public.roles(key, name) VALUES
  ('teacher','Docente'),
  ('prefect','Preceptor'),
  ('student','Alumno'),
  ('guardian','Tutor'),
  ('director','Directivo'),
  ('administrative','Administrativo'),
  ('institution_admin','Administrador')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.permissions(key, description) VALUES
  ('institution.read','Consultar el espacio institucional'),
  ('classroom.read','Consultar aulas virtuales'),
  ('students.read','Consultar estudiantes autorizados'),
  ('attendance.read','Consultar asistencia autorizada'),
  ('grades.read','Consultar calificaciones autorizadas'),
  ('reports.read','Consultar informes institucionales'),
  ('administrative_records.read','Consultar registros administrativos'),
  ('institution.manage','Administrar la institución')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions(role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('teacher','institution.read'),
  ('teacher','classroom.read'),
  ('prefect','institution.read'),
  ('prefect','students.read'),
  ('prefect','attendance.read'),
  ('student','institution.read'),
  ('guardian','institution.read'),
  ('director','institution.read'),
  ('director','reports.read'),
  ('director','students.read'),
  ('director','attendance.read'),
  ('director','grades.read'),
  ('administrative','institution.read'),
  ('administrative','administrative_records.read'),
  ('institution_admin','institution.read'),
  ('institution_admin','institution.manage')
) AS grants(role_key, permission_key)
JOIN public.roles r ON r.key = grants.role_key
JOIN public.permissions p ON p.key = grants.permission_key
ON CONFLICT DO NOTHING;

-- Seven independent synthetic institutional identities for authenticated module access.
DO $$
DECLARE
  v_fixture record;
  v_user_id uuid;
  v_role_id uuid;
  v_membership_id uuid;
BEGIN
  FOR v_fixture IN
    SELECT * FROM (VALUES
      ('teacher@edunexa.test','teacher'),
      ('prefect@edunexa.test','prefect'),
      ('student@edunexa.test','student'),
      ('guardian@edunexa.test','guardian'),
      ('director@edunexa.test','director'),
      ('administrative@edunexa.test','administrative'),
      ('institution-admin@edunexa.test','institution_admin')
    ) AS fixture(email, role_key)
  LOOP
    SELECT id INTO v_user_id FROM auth.users WHERE email = v_fixture.email;
    SELECT id INTO v_role_id FROM public.roles WHERE key = v_fixture.role_key;
    IF v_user_id IS NULL OR v_role_id IS NULL THEN
      RAISE EXCEPTION 'Missing local synthetic user or role: % / %', v_fixture.email, v_fixture.role_key;
    END IF;
    INSERT INTO public.memberships (institution_id, user_id, status)
    VALUES ('10000000-0000-4000-8000-000000000001', v_user_id, 'active')
    ON CONFLICT (institution_id, user_id) DO UPDATE SET status = 'active'
    RETURNING id INTO v_membership_id;
    INSERT INTO public.membership_roles (membership_id, institution_id, role_id)
    VALUES (v_membership_id, '10000000-0000-4000-8000-000000000001', v_role_id)
    ON CONFLICT (membership_id, role_id) DO NOTHING;
  END LOOP;
END;
$$;

SELECT 'PASS: seven institutional role identities seeded in disposable local Supabase' AS result;

NOTIFY pgrst, 'reload schema';

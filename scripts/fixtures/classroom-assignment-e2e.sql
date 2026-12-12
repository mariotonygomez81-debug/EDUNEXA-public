-- Local-only classroom workflow fixture. Apply after all migrations and the
-- synthetic Auth/membership fixture. Never run against a hosted Supabase project.
DO $$
DECLARE
  v_institution uuid := '10000000-0000-4000-8000-000000000001';
  v_academic_year uuid := '20000000-0000-4000-8000-000000000001';
  v_level uuid := '20000000-0000-4000-8000-000000000002';
  v_course uuid := '20000000-0000-4000-8000-000000000003';
  v_division uuid := '20000000-0000-4000-8000-000000000004';
  v_subject uuid := '20000000-0000-4000-8000-000000000005';
  v_course_subject uuid := '20000000-0000-4000-8000-000000000006';
  v_student uuid := '20000000-0000-4000-8000-000000000007';
  v_classroom uuid := '20000000-0000-4000-8000-000000000008';
  v_assignment uuid := '20000000-0000-4000-8000-000000000009';
  v_teacher_user uuid;
  v_student_user uuid;
  v_teacher_membership uuid;
  v_student_membership uuid;
  v_teacher_role uuid;
  v_student_role uuid;
BEGIN
  SELECT id INTO v_teacher_user FROM auth.users WHERE email='teacher@edunexa.test';
  SELECT id INTO v_student_user FROM auth.users WHERE email='student@edunexa.test';
  SELECT id INTO v_teacher_role FROM public.roles WHERE key='teacher';
  SELECT id INTO v_student_role FROM public.roles WHERE key='student';
  IF v_teacher_user IS NULL OR v_student_user IS NULL
     OR v_teacher_role IS NULL OR v_student_role IS NULL THEN
    RAISE EXCEPTION 'Synthetic teacher/student Auth identities or role catalog are missing';
  END IF;

  SELECT id INTO v_teacher_membership FROM public.memberships
  WHERE institution_id=v_institution AND user_id=v_teacher_user AND status='active';
  SELECT id INTO v_student_membership FROM public.memberships
  WHERE institution_id=v_institution AND user_id=v_student_user AND status='active';
  IF v_teacher_membership IS NULL OR v_student_membership IS NULL THEN
    RAISE EXCEPTION 'Synthetic teacher/student institutional memberships are missing';
  END IF;

  INSERT INTO public.permissions(key,description) VALUES
    ('classroom.read','Read classroom content in the isolated E2E fixture'),
    ('classroom.manage','Manage classroom content in the isolated E2E fixture'),
    ('classroom.grade','Grade classroom submissions in the isolated E2E fixture'),
    ('classroom.submit','Submit student classroom work in the isolated E2E fixture')
  ON CONFLICT (key) DO NOTHING;

  INSERT INTO public.role_permissions(role_id,permission_id)
  SELECT v_teacher_role,p.id FROM public.permissions p
  WHERE p.key IN ('classroom.read','classroom.manage','classroom.grade')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.role_permissions(role_id,permission_id)
  SELECT v_student_role,p.id FROM public.permissions p
  WHERE p.key IN ('classroom.read','classroom.submit')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.academic_years(id,institution_id,name,starts_on,ends_on,status)
  VALUES(v_academic_year,v_institution,'Ciclo E2E',current_date-30,current_date+365,'active')
  ON CONFLICT(id) DO UPDATE SET starts_on=EXCLUDED.starts_on,ends_on=EXCLUDED.ends_on,status='active';
  INSERT INTO public.education_levels(id,institution_id,name,code,sort_order)
  VALUES(v_level,v_institution,'Nivel E2E','E2E',1)
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.courses(id,institution_id,level_id,name,grade_number,shift)
  VALUES(v_course,v_institution,v_level,'Curso E2E',1,'morning')
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.divisions(id,institution_id,course_id,academic_year_id,name)
  VALUES(v_division,v_institution,v_course,v_academic_year,'A')
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.subjects(id,institution_id,name,code)
  VALUES(v_subject,v_institution,'Tecnología E2E','TEC-E2E')
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.course_subjects(id,institution_id,course_id,subject_id,weekly_hours)
  VALUES(v_course_subject,v_institution,v_course,v_subject,3)
  ON CONFLICT(id) DO NOTHING;

  INSERT INTO public.staff_assignments(
    institution_id,membership_id,course_subject_id,division_id,assignment_type,starts_on,ends_on
  ) VALUES(v_institution,v_teacher_membership,v_course_subject,v_division,'teacher',current_date-1,current_date+365)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.students(id,institution_id,student_number,first_name,last_name,email,status)
  VALUES(v_student,v_institution,'E2E-0001','Alumno','Prueba','student@edunexa.test','active')
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.enrollments(institution_id,student_id,division_id,enrolled_on,ended_on,status)
  VALUES(v_institution,v_student,v_division,current_date-1,current_date+365,'active')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.student_memberships(institution_id,student_id,membership_id)
  VALUES(v_institution,v_student,v_student_membership)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.virtual_classrooms(
    id,institution_id,division_id,course_subject_id,title,description,created_by,owner_membership_id
  ) VALUES(
    v_classroom,v_institution,v_division,v_course_subject,
    'Aula E2E de Tecnología','Aula sintética para probar entregas y devoluciones',
    v_teacher_user,v_teacher_membership
  )
  ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,owner_membership_id=EXCLUDED.owner_membership_id;
  INSERT INTO public.classroom_members(classroom_id,institution_id,membership_id,member_role)
  VALUES
    (v_classroom,v_institution,v_teacher_membership,'teacher'),
    (v_classroom,v_institution,v_student_membership,'student')
  ON CONFLICT(classroom_id,membership_id) DO UPDATE SET member_role=EXCLUDED.member_role;

  INSERT INTO public.assignments(
    id,institution_id,classroom_id,title,instructions,due_at,max_score,published_at,created_by
  ) VALUES(
    v_assignment,v_institution,v_classroom,'E2E - Entrega con reintento PDF',
    'Redactá una respuesta y adjuntá el PDF generado desde el editor.',
    now()+interval '10 days',100,now(),v_teacher_user
  )
  ON CONFLICT(id) DO UPDATE SET
    title=EXCLUDED.title,instructions=EXCLUDED.instructions,due_at=EXCLUDED.due_at,
    max_score=EXCLUDED.max_score,published_at=EXCLUDED.published_at;

  RAISE NOTICE 'PASS: isolated classroom, teacher assignment, student enrollment, membership and published task seeded';
END;
$$;
NOTIFY pgrst, 'reload schema';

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
  v_grading_period uuid := '20000000-0000-4000-8000-000000000010';
  v_assessment uuid := '20000000-0000-4000-8000-000000000011';
  v_grading_scale uuid := '20000000-0000-4000-8000-000000000012';
  v_grading_scale_level uuid := '20000000-0000-4000-8000-000000000013';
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

  -- Real academic permissions for the task-to-report-card workflow.
  INSERT INTO public.permissions(key,description) VALUES
    ('grades.read','Read grades and report cards in the isolated E2E fixture'),
    ('grades.manage','Manage grades in the isolated E2E fixture'),
    ('grades.close_period','Close grading periods in the isolated E2E fixture'),
    ('report_cards.approve','Approve report cards in the isolated E2E fixture'),
    ('report_cards.publish','Publish report cards in the isolated E2E fixture')
  ON CONFLICT (key) DO NOTHING;
  INSERT INTO public.role_permissions(role_id,permission_id)
  SELECT v_teacher_role,p.id FROM public.permissions p
  WHERE p.key IN ('grades.read','grades.manage')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.role_permissions(role_id,permission_id)
  SELECT r.id,p.id
  FROM public.roles r CROSS JOIN public.permissions p
  WHERE r.key='institution_admin'
    AND p.key IN ('grades.read','grades.close_period','report_cards.approve','report_cards.publish')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.academic_years(id,institution_id,name,starts_on,ends_on,status)
  VALUES(v_academic_year,v_institution,'Ciclo E2E',current_date-30,current_date+365,'active')
  ON CONFLICT(id) DO UPDATE SET starts_on=EXCLUDED.starts_on,ends_on=EXCLUDED.ends_on,status='active';
  INSERT INTO public.grading_periods(id,institution_id,academic_year_id,name,starts_on,ends_on,sort_order)
  VALUES(v_grading_period,v_institution,v_academic_year,'Trimestre E2E',current_date-30,current_date-1,1)
  ON CONFLICT(id) DO UPDATE SET academic_year_id=EXCLUDED.academic_year_id,
    name=EXCLUDED.name,starts_on=EXCLUDED.starts_on,ends_on=EXCLUDED.ends_on,sort_order=EXCLUDED.sort_order;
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

  INSERT INTO public.grading_scales(
    id,institution_id,name,description,display_mode,minimum_value,maximum_value,passing_value
  ) VALUES(
    v_grading_scale,v_institution,'Escala E2E','Escala sintética para validar el boletín','both',1,10,6
  ) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,display_mode=EXCLUDED.display_mode,
    minimum_value=EXCLUDED.minimum_value,maximum_value=EXCLUDED.maximum_value,passing_value=EXCLUDED.passing_value;
  INSERT INTO public.grading_scale_levels(
    id,institution_id,grading_scale_id,minimum_percentage,maximum_percentage,label,grade_value,is_passing,sort_order
  ) VALUES(v_grading_scale_level,v_institution,v_grading_scale,0,100,'Aprobado',10,true,1)
  ON CONFLICT(id) DO UPDATE SET grading_scale_id=EXCLUDED.grading_scale_id,
    minimum_percentage=EXCLUDED.minimum_percentage,maximum_percentage=EXCLUDED.maximum_percentage,
    label=EXCLUDED.label,grade_value=EXCLUDED.grade_value,is_passing=EXCLUDED.is_passing,sort_order=EXCLUDED.sort_order;
  UPDATE public.academic_years SET grading_scale_id=v_grading_scale
  WHERE id=v_academic_year AND institution_id=v_institution;

  INSERT INTO public.assessments(
    id,institution_id,course_subject_id,division_id,grading_period_id,title,assessment_date,max_score,description,created_by
  ) VALUES(
    v_assessment,v_institution,v_course_subject,v_division,v_grading_period,
    'Evaluación integradora E2E',current_date-2,10,'Evaluación trimestral vinculada a una tarea virtual',v_teacher_user
  ) ON CONFLICT(id) DO UPDATE SET course_subject_id=EXCLUDED.course_subject_id,
    division_id=EXCLUDED.division_id,grading_period_id=EXCLUDED.grading_period_id,
    title=EXCLUDED.title,assessment_date=EXCLUDED.assessment_date,max_score=EXCLUDED.max_score,
    description=EXCLUDED.description,created_by=EXCLUDED.created_by;

  INSERT INTO public.staff_assignments(
    institution_id,membership_id,course_subject_id,division_id,assignment_type,starts_on,ends_on
  ) VALUES(v_institution,v_teacher_membership,v_course_subject,v_division,'teacher',current_date-1,current_date+365)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.students(id,institution_id,student_number,first_name,last_name,email,status)
  VALUES(v_student,v_institution,'E2E-0001','Alumno','Prueba','student@edunexa.test','active')
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.enrollments(institution_id,student_id,division_id,enrolled_on,ended_on,status)
  VALUES(v_institution,v_student,v_division,current_date-1,NULL,'active')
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

  RAISE NOTICE 'PASS: isolated classroom, teacher assignment, student enrollment, grading period, assessment, grading scale and published task seeded';
END;
$$;
NOTIFY pgrst, 'reload schema';

-- Enforce institution-wide case-insensitive student-number uniqueness.
-- Empty/whitespace-only values remain optional and are excluded.
-- Existing data was checked for normalized collisions before adding this index.
create unique index if not exists students_institution_student_number_ci_uidx
  on public.students (institution_id, lower(btrim(student_number)))
  where nullif(btrim(student_number), '') is not null;

comment on index public.students_institution_student_number_ci_uidx
  is 'Prevents duplicate student numbers within an institution regardless of case or surrounding whitespace.';

alter table public.students
  add column if not exists external_id text;

-- Give existing legajos a stable legacy key before enforcing institution-scoped uniqueness.
update public.students
set external_id = nullif(btrim(student_number), '')
where external_id is null
  and nullif(btrim(student_number), '') is not null;

create unique index if not exists students_institution_external_id_uidx
  on public.students (institution_id, lower(external_id))
  where external_id is not null;

alter table public.students
  add constraint students_external_id_format
  check (
    external_id is null
    or (
      external_id = btrim(external_id)
      and length(external_id) between 1 and 128
      and position('@' in external_id) = 0
    )
  );

comment on column public.students.external_id is
  'Stable institution-scoped identity from the source roster; student_number remains an editable school record number.';

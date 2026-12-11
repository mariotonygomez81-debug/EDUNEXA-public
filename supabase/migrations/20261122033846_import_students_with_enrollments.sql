-- Atomic bulk creation of student records and their first enrollment.
-- The caller must be an authenticated institutional member with students.manage.
create or replace function private.import_students_with_enrollments_impl(
  p_institution_id uuid,
  p_division_id uuid,
  p_students jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_membership_id uuid;
  v_item jsonb;
  v_first_name text;
  v_last_name text;
  v_student_number text;
  v_email text;
  v_birth_date date;
  v_student_id uuid;
  v_count integer := 0;
  v_today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  where m.user_id = (select auth.uid())
    and m.institution_id = p_institution_id
    and m.status = 'active'
  limit 1;

  if v_membership_id is null
    or not private.has_institution_permission(p_institution_id, 'students.manage') then
    raise exception 'Student management permission required' using errcode = '42501';
  end if;

  if p_division_id is null or jsonb_typeof(p_students) is distinct from 'array' then
    raise exception 'Invalid import payload or row count' using errcode = '22023';
  end if;
  if jsonb_array_length(p_students) < 1 or jsonb_array_length(p_students) > 300 then
    raise exception 'Invalid import payload or row count' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('student-import:' || p_institution_id::text));

  if not exists (
    select 1
    from public.divisions d
    join public.academic_years ay
      on ay.id = d.academic_year_id
     and ay.institution_id = d.institution_id
    where d.id = p_division_id
      and d.institution_id = p_institution_id
      and ay.status <> 'closed'
      and ay.starts_on <= v_today
      and ay.ends_on >= v_today
  ) then
    raise exception 'Selected division is not available in this institution' using errcode = '23503';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_students) as rows(item)
    where nullif(btrim(rows.item ->> 'student_number'), '') is not null
    group by lower(nullif(btrim(rows.item ->> 'student_number'), ''))
    having count(*) > 1
  ) then
    raise exception 'Duplicate student numbers in import file' using errcode = '23505';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_students) as rows(item)
    join public.students s
      on s.institution_id = p_institution_id
     and lower(btrim(s.student_number)) = lower(nullif(btrim(rows.item ->> 'student_number'), ''))
    where nullif(btrim(rows.item ->> 'student_number'), '') is not null
  ) then
    raise exception 'A student number already exists in this institution' using errcode = '23505';
  end if;

  for v_item in select value from jsonb_array_elements(p_students)
  loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or jsonb_typeof(v_item -> 'first_name') is distinct from 'string'
      or jsonb_typeof(v_item -> 'last_name') is distinct from 'string'
      or jsonb_typeof(v_item -> 'student_number') is distinct from 'string'
      or jsonb_typeof(v_item -> 'birth_date') is distinct from 'string'
      or jsonb_typeof(v_item -> 'email') is distinct from 'string' then
      raise exception 'Each row must contain a first name and last name' using errcode = '22023';
    end if;

    v_first_name := btrim(v_item ->> 'first_name');
    v_last_name := btrim(v_item ->> 'last_name');
    v_student_number := nullif(btrim(v_item ->> 'student_number'), '');
    v_email := nullif(lower(btrim(v_item ->> 'email')), '');

    if length(v_first_name) < 2 or length(v_first_name) > 100
      or length(v_last_name) < 2 or length(v_last_name) > 100
      or (v_student_number is not null and length(v_student_number) > 40)
      or (v_email is not null and (
        length(v_email) > 254
        or v_email !~ '^[^[:space:]@]+@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}\Z'
      )) then
      raise exception 'Invalid student data in import row %', v_count + 1 using errcode = '22023';
    end if;

    v_birth_date := null;
    if nullif(btrim(v_item ->> 'birth_date'), '') is not null then
      begin
        v_birth_date := (btrim(v_item ->> 'birth_date'))::date;
      exception
        when invalid_datetime_format or datetime_field_overflow then
          raise exception 'Invalid birth date in import row %', v_count + 1 using errcode = '22007';
      end;
      if v_birth_date > v_today then
        raise exception 'Birth date cannot be in the future (import row %)', v_count + 1 using errcode = '22023';
      end if;
    end if;

    insert into public.students(
      institution_id, first_name, last_name, student_number, birth_date, email, status
    ) values (
      p_institution_id, v_first_name, v_last_name, v_student_number, v_birth_date, v_email, 'active'
    )
    returning id into v_student_id;

    perform private.create_student_enrollment_impl(
      p_institution_id, v_student_id, p_division_id, v_today, 'Importación masiva CSV'
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

create or replace function public.import_students_with_enrollments(
  p_institution_id uuid,
  p_division_id uuid,
  p_students jsonb
)
returns integer
language sql
security invoker
set search_path = ''
as $function$
  select private.import_students_with_enrollments_impl(
    p_institution_id, p_division_id, p_students
  );
$function$;

revoke all on function private.import_students_with_enrollments_impl(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function private.import_students_with_enrollments_impl(uuid, uuid, jsonb)
  to authenticated;
revoke all on function public.import_students_with_enrollments(uuid, uuid, jsonb)
  from public, anon;
grant execute on function public.import_students_with_enrollments(uuid, uuid, jsonb)
  to authenticated;

comment on function public.import_students_with_enrollments(uuid, uuid, jsonb)
is 'Atomically imports up to 300 students and creates their first enrollment in one institution division.';

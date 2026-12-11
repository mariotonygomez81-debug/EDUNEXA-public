-- Etapa 7: relación explícita tarea-evaluación y sincronización transaccional.
-- Una evaluación puede recibir una única tarea; las demás actividades siguen siendo formativas.

create table public.classroom_assignment_assessments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  assignment_id uuid not null,
  assessment_id uuid not null,
  created_by_membership_id uuid not null,
  created_at timestamptz not null default now(),
  constraint classroom_assignment_assessments_assignment_fk
    foreign key (assignment_id, institution_id)
    references public.assignments(id, institution_id) on delete restrict,
  constraint classroom_assignment_assessments_assessment_fk
    foreign key (assessment_id, institution_id)
    references public.assessments(id, institution_id) on delete restrict,
  constraint classroom_assignment_assessments_actor_fk
    foreign key (created_by_membership_id, institution_id)
    references public.memberships(id, institution_id) on delete restrict,
  constraint classroom_assignment_assessments_assignment_unique unique (assignment_id, institution_id),
  constraint classroom_assignment_assessments_assessment_unique unique (assessment_id, institution_id),
  constraint classroom_assignment_assessments_id_scope_unique unique (id, institution_id)
);

create index classroom_assignment_assessments_assessment_idx
  on public.classroom_assignment_assessments (institution_id, assessment_id);

alter table public.classroom_assignment_assessments enable row level security;
revoke all on public.classroom_assignment_assessments from public, anon, authenticated;

create table public.classroom_assignment_assessment_events (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  assignment_id uuid not null,
  assessment_id uuid not null,
  actor_membership_id uuid not null,
  action text not null check (action = 'linked'),
  created_at timestamptz not null default now(),
  constraint classroom_assignment_assessment_events_assignment_fk
    foreign key (assignment_id, institution_id)
    references public.assignments(id, institution_id) on delete restrict,
  constraint classroom_assignment_assessment_events_assessment_fk
    foreign key (assessment_id, institution_id)
    references public.assessments(id, institution_id) on delete restrict,
  constraint classroom_assignment_assessment_events_actor_fk
    foreign key (actor_membership_id, institution_id)
    references public.memberships(id, institution_id) on delete restrict
);
create index classroom_assignment_assessment_events_assignment_idx
  on public.classroom_assignment_assessment_events (institution_id, assignment_id, created_at desc);
alter table public.classroom_assignment_assessment_events enable row level security;
revoke all on public.classroom_assignment_assessment_events from public, anon, authenticated;

alter table public.grade_records
  add column source_submission_id uuid;
alter table public.grade_records
  add constraint grade_records_source_submission_fk
  foreign key (source_submission_id, institution_id)
  references public.submissions(id, institution_id) on delete no action deferrable initially deferred;
create unique index grade_records_source_submission_unique
  on public.grade_records (institution_id, source_submission_id)
  where source_submission_id is not null;

alter table public.grade_record_events
  add column source_submission_id uuid;
alter table public.grade_record_events
  add constraint grade_record_events_source_submission_fk
  foreign key (source_submission_id, institution_id)
  references public.submissions(id, institution_id) on delete restrict;

create or replace function private.prevent_classroom_assignment_assessment_event_mutation()
returns trigger language plpgsql set search_path = ''
as $function$
begin
  raise exception 'Classroom assignment assessment events are append-only'
    using errcode = '42501';
end;
$function$;
revoke all on function private.prevent_classroom_assignment_assessment_event_mutation() from public, anon, authenticated;
create trigger classroom_assignment_assessment_events_append_only
before update or delete on public.classroom_assignment_assessment_events
for each row execute function private.prevent_classroom_assignment_assessment_event_mutation();

-- Preserve the link invariant if an assignment, classroom, assessment or period
-- is later edited through another authorized workflow.
create or replace function private.classroom_assignment_assessment_link_is_valid(
  p_assignment_id uuid,
  p_assessment_id uuid,
  p_institution_id uuid
)
returns boolean
language sql stable security definer set search_path = ''
as $function$
  select exists (
    select 1
    from public.assignments a
    join public.virtual_classrooms vc
      on vc.id = a.classroom_id and vc.institution_id = a.institution_id
    join public.assessments ev
      on ev.id = p_assessment_id and ev.institution_id = a.institution_id
    join public.grading_periods gp
      on gp.id = ev.grading_period_id and gp.institution_id = ev.institution_id
    join public.divisions d
      on d.id = vc.division_id and d.institution_id = vc.institution_id
    join public.course_subjects cs
      on cs.id = vc.course_subject_id and cs.institution_id = vc.institution_id
     and cs.course_id = d.course_id
    where a.id = p_assignment_id
      and a.institution_id = p_institution_id
      and ev.division_id = vc.division_id
      and ev.course_subject_id = vc.course_subject_id
      and ev.classroom_component_key is null
      and ev.max_score is not null and ev.max_score > 0
      and gp.academic_year_id = d.academic_year_id
      and a.max_score is not null and a.max_score > 0
  );
$function$;
revoke all on function private.classroom_assignment_assessment_link_is_valid(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function private.guard_linked_classroom_assignment_assessment()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_link record;
begin
  if tg_table_name = 'assignments' then
    for v_link in
      select l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      where l.assignment_id = new.id and l.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  elsif tg_table_name = 'virtual_classrooms' then
    for v_link in
      select l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      join public.assignments a on a.id = l.assignment_id and a.institution_id = l.institution_id
      where a.classroom_id = new.id and a.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  elsif tg_table_name = 'divisions' then
    for v_link in
      select l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      join public.assignments a on a.id = l.assignment_id and a.institution_id = l.institution_id
      join public.virtual_classrooms vc on vc.id = a.classroom_id and vc.institution_id = a.institution_id
      where vc.division_id = new.id and vc.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  elsif tg_table_name = 'course_subjects' then
    for v_link in
      select distinct l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      join public.assignments a on a.id = l.assignment_id and a.institution_id = l.institution_id
      join public.virtual_classrooms vc on vc.id = a.classroom_id and vc.institution_id = a.institution_id
      join public.assessments ev on ev.id = l.assessment_id and ev.institution_id = l.institution_id
      where (vc.course_subject_id = new.id or ev.course_subject_id = new.id)
        and vc.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  elsif tg_table_name = 'assessments' then
    for v_link in
      select l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      where l.assessment_id = new.id and l.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  elsif tg_table_name = 'grading_periods' then
    for v_link in
      select l.assignment_id, l.assessment_id, l.institution_id
      from public.classroom_assignment_assessments l
      join public.assessments ev on ev.id = l.assessment_id and ev.institution_id = l.institution_id
      where ev.grading_period_id = new.id and ev.institution_id = new.institution_id
    loop
      if not private.classroom_assignment_assessment_link_is_valid(
        v_link.assignment_id, v_link.assessment_id, v_link.institution_id
      ) then raise exception 'Edit would invalidate the linked classroom assessment' using errcode = '23514'; end if;
    end loop;
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_linked_classroom_assignment_assessment() from public, anon, authenticated;

create trigger assignments_preserve_assessment_link
after update of classroom_id, institution_id, max_score on public.assignments
for each row execute function private.guard_linked_classroom_assignment_assessment();
create trigger virtual_classrooms_preserve_assessment_links
after update of division_id, course_subject_id, institution_id on public.virtual_classrooms
for each row execute function private.guard_linked_classroom_assignment_assessment();
create trigger divisions_preserve_classroom_links
after update of course_id, academic_year_id, institution_id on public.divisions
for each row execute function private.guard_linked_classroom_assignment_assessment();
create trigger course_subjects_preserve_classroom_links
after update of course_id, institution_id on public.course_subjects
for each row execute function private.guard_linked_classroom_assignment_assessment();
create trigger assessments_preserve_classroom_link
after update of division_id, course_subject_id, grading_period_id, institution_id, classroom_component_key, max_score on public.assessments
for each row execute function private.guard_linked_classroom_assignment_assessment();
create trigger grading_periods_preserve_classroom_links
after update of academic_year_id, institution_id on public.grading_periods
for each row execute function private.guard_linked_classroom_assignment_assessment();

create or replace function private.list_classroom_assignment_assessment_options_impl(
  p_classroom_id uuid
)
returns table (
  assignment_id uuid,
  assignment_title text,
  assignment_max_score numeric,
  linked_assessment_id uuid,
  assessment_id uuid,
  assessment_title text,
  grading_period_id uuid,
  grading_period_name text,
  assessment_max_score numeric
)
language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_institution_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select vc.institution_id, vc.division_id, vc.course_subject_id
    into v_institution_id, v_division_id, v_course_subject_id
  from public.virtual_classrooms vc
  where vc.id = p_classroom_id;

  if v_institution_id is null or v_course_subject_id is null
     or not private.can_manage_course_subject(
       v_division_id, v_course_subject_id, v_institution_id, 'grades.manage'
     ) then
    raise exception 'Assessment linking permission denied' using errcode = '42501';
  end if;

  return query
  select a.id, a.title, a.max_score, link.assessment_id,
         candidate.id, candidate.title, candidate.grading_period_id,
         gp.name, candidate.max_score
  from public.assignments a
  left join public.classroom_assignment_assessments link
    on link.assignment_id = a.id and link.institution_id = a.institution_id
  left join lateral (
    select ev.id, ev.title, ev.grading_period_id, ev.max_score
    from public.assessments ev
    join public.grading_periods gp0
      on gp0.id = ev.grading_period_id and gp0.institution_id = ev.institution_id
    join public.divisions d0
      on d0.id = ev.division_id and d0.institution_id = ev.institution_id
    where ev.institution_id = v_institution_id
      and ev.division_id = v_division_id
      and ev.course_subject_id = v_course_subject_id
      and ev.classroom_component_key is null
      and d0.academic_year_id = gp0.academic_year_id
      and a.max_score is not null and a.max_score > 0
      and (
        (link.assessment_id is not null and ev.id = link.assessment_id)
        or
        (link.assessment_id is null and gp0.status = 'open'
          and not exists (
            select 1 from public.grade_records existing_grade
            where existing_grade.institution_id = ev.institution_id
              and existing_grade.assessment_id = ev.id
          )
          and not exists (
          select 1 from public.classroom_assignment_assessments occupied
          where occupied.institution_id = ev.institution_id
            and occupied.assessment_id = ev.id
        ))
      )
    order by gp0.sort_order, ev.assessment_date nulls last, ev.title
  ) candidate on true
  left join public.grading_periods gp
    on gp.id = candidate.grading_period_id and gp.institution_id = v_institution_id
  where a.classroom_id = p_classroom_id and a.institution_id = v_institution_id
  order by a.created_at desc, gp.sort_order nulls last, candidate.title;
end;
$function$;

revoke all on function private.list_classroom_assignment_assessment_options_impl(uuid) from public, anon;
grant execute on function private.list_classroom_assignment_assessment_options_impl(uuid) to authenticated;

create or replace function public.list_classroom_assignment_assessment_options(p_classroom_id uuid)
returns table (
  assignment_id uuid,
  assignment_title text,
  assignment_max_score numeric,
  linked_assessment_id uuid,
  assessment_id uuid,
  assessment_title text,
  grading_period_id uuid,
  grading_period_name text,
  assessment_max_score numeric
)
language sql stable security invoker set search_path = ''
as $function$
  select * from private.list_classroom_assignment_assessment_options_impl(p_classroom_id);
$function$;
revoke all on function public.list_classroom_assignment_assessment_options(uuid) from public, anon;
grant execute on function public.list_classroom_assignment_assessment_options(uuid) to authenticated;

create or replace function private.link_classroom_assignment_assessment_impl(
  p_assignment_id uuid,
  p_assessment_id uuid
)
returns uuid
language plpgsql security definer set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_membership_id uuid;
  v_institution_id uuid;
  v_division_id uuid;
  v_course_subject_id uuid;
  v_assignment_max numeric;
  v_existing_assessment_id uuid;
  v_assessment_institution_id uuid;
  v_assessment_division_id uuid;
  v_assessment_subject_id uuid;
  v_assessment_period_id uuid;
  v_assessment_max numeric;
  v_assessment_component_key text;
  v_period_status text;
  v_academic_year_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select a.institution_id, vc.division_id, vc.course_subject_id, a.max_score
    into v_institution_id, v_division_id, v_course_subject_id, v_assignment_max
  from public.assignments a
  join public.virtual_classrooms vc
    on vc.id = a.classroom_id and vc.institution_id = a.institution_id
  join public.divisions d
    on d.id = vc.division_id and d.institution_id = vc.institution_id
  join public.course_subjects cs
    on cs.id = vc.course_subject_id and cs.institution_id = vc.institution_id
   and cs.course_id = d.course_id
  where a.id = p_assignment_id
  for update of a, vc, d, cs;

  if v_institution_id is null or v_course_subject_id is null
     or v_assignment_max is null or v_assignment_max <= 0 then
    raise exception 'A scored assignment in a subject classroom is required' using errcode = '23514';
  end if;

  if not private.can_manage_course_subject(
    v_division_id, v_course_subject_id, v_institution_id, 'grades.manage'
  ) then
    raise exception 'Assessment linking permission denied' using errcode = '42501';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  where m.user_id = v_user_id and m.institution_id = v_institution_id and m.status = 'active'
  limit 1;
  if v_membership_id is null then
    raise exception 'Active institutional membership required' using errcode = '42501';
  end if;

  select d.academic_year_id into v_academic_year_id
  from public.divisions d
  where d.id = v_division_id and d.institution_id = v_institution_id;

  select a.institution_id, a.division_id, a.course_subject_id, a.grading_period_id,
         a.max_score, a.classroom_component_key, gp.status
    into v_assessment_institution_id, v_assessment_division_id, v_assessment_subject_id,
         v_assessment_period_id, v_assessment_max, v_assessment_component_key, v_period_status
  from public.assessments a
  join public.grading_periods gp
    on gp.id = a.grading_period_id and gp.institution_id = a.institution_id
  where a.id = p_assessment_id
  for update of a, gp;

  if v_assessment_institution_id is distinct from v_institution_id
     or v_assessment_division_id is distinct from v_division_id
     or v_assessment_subject_id is distinct from v_course_subject_id
     or v_assessment_max is null or v_assessment_max <= 0
     or v_assessment_component_key is not null
     or v_period_status is distinct from 'open'
     or not exists (
       select 1 from public.grading_periods gp
       where gp.id = v_assessment_period_id
         and gp.institution_id = v_institution_id
         and gp.academic_year_id = v_academic_year_id
     ) then
    raise exception 'Assessment must match the classroom subject, division and academic year, and be open' using errcode = '23514';
  end if;

  select link.assessment_id into v_existing_assessment_id
  from public.classroom_assignment_assessments link
  where link.assignment_id = p_assignment_id and link.institution_id = v_institution_id
  for update;

  if v_existing_assessment_id is not null then
    if v_existing_assessment_id = p_assessment_id then
      return p_assignment_id;
    end if;
    raise exception 'An assignment assessment link cannot be replaced after creation' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.grade_records gr
    where gr.institution_id = v_institution_id and gr.assessment_id = p_assessment_id
  ) then
    raise exception 'An assessment with existing manual grades cannot be linked to a task' using errcode = '23514';
  end if;

  if exists (
    select 1 from public.submissions s
    where s.assignment_id = p_assignment_id and s.institution_id = v_institution_id
      and s.score is not null
  ) then
    raise exception 'Task has existing numeric submissions; clear those scores before linking. Historical scores are not backfilled.' using errcode = '23514';
  end if;

  insert into public.classroom_assignment_assessments(
    institution_id, assignment_id, assessment_id, created_by_membership_id
  ) values (
    v_institution_id, p_assignment_id, p_assessment_id, v_membership_id
  );

  insert into public.classroom_assignment_assessment_events(
    institution_id, assignment_id, assessment_id, actor_membership_id, action
  ) values (
    v_institution_id, p_assignment_id, p_assessment_id, v_membership_id, 'linked'
  );

  return p_assignment_id;
end;
$function$;
revoke all on function private.link_classroom_assignment_assessment_impl(uuid, uuid) from public, anon;
grant execute on function private.link_classroom_assignment_assessment_impl(uuid, uuid) to authenticated;

create or replace function public.link_classroom_assignment_assessment(
  p_assignment_id uuid,
  p_assessment_id uuid
)
returns uuid
language sql security invoker set search_path = ''
as $function$
  select private.link_classroom_assignment_assessment_impl(p_assignment_id, p_assessment_id);
$function$;
revoke all on function public.link_classroom_assignment_assessment(uuid, uuid) from public, anon;
grant execute on function public.link_classroom_assignment_assessment(uuid, uuid) to authenticated;

create or replace function private.grade_classroom_submission_impl(
  p_submission_id uuid,
  p_score numeric,
  p_feedback text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_membership_id uuid;
  v_institution_id uuid;
  v_assignment_id uuid;
  v_student_id uuid;
  v_assignment_max numeric;
  v_published_at timestamptz;
  v_existing_submission_score numeric;
  v_division_id uuid;
  v_course_subject_id uuid;
  v_assessment_id uuid;
  v_assessment_max numeric;
  v_period_id uuid;
  v_period_status text;
  v_period_starts date;
  v_period_ends date;
  v_grade_record public.grade_records%rowtype;
  v_synced_score numeric;
  v_feedback text := nullif(btrim(p_feedback), '');
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_score is not null and p_score < 0 then
    raise exception 'Score must be zero or greater' using errcode = '22023';
  end if;
  if p_score is null and v_feedback is null then
    raise exception 'A score or feedback is required' using errcode = '22023';
  end if;
  if p_feedback is not null and length(p_feedback) > 5000 then
    raise exception 'Feedback cannot exceed 5000 characters' using errcode = '22023';
  end if;

  select s.institution_id, s.assignment_id, s.student_id, s.score,
         a.max_score, a.published_at, vc.division_id, vc.course_subject_id,
         link.assessment_id, ev.max_score, ev.grading_period_id, gp.status,
         gp.starts_on, gp.ends_on
    into v_institution_id, v_assignment_id, v_student_id, v_existing_submission_score,
         v_assignment_max, v_published_at, v_division_id, v_course_subject_id,
         v_assessment_id, v_assessment_max, v_period_id, v_period_status,
         v_period_starts, v_period_ends
  from public.submissions s
  join public.assignments a
    on a.id = s.assignment_id and a.institution_id = s.institution_id
  join public.virtual_classrooms vc
    on vc.id = a.classroom_id and vc.institution_id = a.institution_id
  left join public.classroom_assignment_assessments link
    on link.assignment_id = a.id and link.institution_id = a.institution_id
  left join public.assessments ev
    on ev.id = link.assessment_id and ev.institution_id = link.institution_id
  left join public.grading_periods gp
    on gp.id = ev.grading_period_id and gp.institution_id = ev.institution_id
  where s.id = p_submission_id
  for update of s, a;

  if v_institution_id is null
     or not private.can_access_submission(p_submission_id, v_institution_id, 'classroom.grade') then
    raise exception 'Submission grading access denied' using errcode = '42501';
  end if;
  if v_published_at is null then
    raise exception 'A published assignment is required' using errcode = '23514';
  end if;
  if p_score is not null and (v_assignment_max is null or p_score > v_assignment_max) then
    raise exception 'Score exceeds or has no assignment maximum' using errcode = '23514';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  where m.user_id = v_user_id and m.institution_id = v_institution_id and m.status = 'active'
  limit 1;
  if v_membership_id is null then
    raise exception 'Active institutional membership required' using errcode = '42501';
  end if;

  if p_score is not null and v_assessment_id is not null then
    if v_period_status is distinct from 'open' then
      raise exception 'The linked grading period is closed' using errcode = '23514';
    end if;
    if v_assessment_max is null or v_assessment_max <= 0
       or not private.can_manage_course_subject(
         v_division_id, v_course_subject_id, v_institution_id, 'grades.manage'
       ) then
      raise exception 'Linked assessment grading permission denied' using errcode = '42501';
    end if;
    if not exists (
      select 1 from public.enrollments e
      where e.institution_id = v_institution_id
        and e.student_id = v_student_id
        and e.division_id = v_division_id
        and e.enrolled_on <= v_period_ends
        and (e.ended_on is null or e.ended_on >= v_period_starts)
    ) then
      raise exception 'Student was not enrolled in the linked assessment division during its period' using errcode = '42501';
    end if;

    v_synced_score := round((p_score / v_assignment_max) * v_assessment_max, 2);

    select * into v_grade_record
    from public.grade_records gr
    where gr.institution_id = v_institution_id
      and gr.assessment_id = v_assessment_id
      and gr.student_id = v_student_id
    for update;

    if v_grade_record.id is not null and v_grade_record.source_submission_id is distinct from p_submission_id then
      raise exception 'A manually entered grade or another task already occupies this assessment; it will not be overwritten' using errcode = '23505';
    end if;

    if v_grade_record.id is null then
      insert into public.grade_records(
        institution_id, assessment_id, student_id, score, comment,
        entered_by, entered_at, updated_at, source_submission_id
      ) values (
        v_institution_id, v_assessment_id, v_student_id, v_synced_score, null,
        v_user_id, now(), now(), p_submission_id
      );
      insert into public.grade_record_events(
        institution_id, assessment_id, student_id, actor_membership_id, action,
        old_score, new_score, old_comment, new_comment, change_reason, source_submission_id
      ) values (
        v_institution_id, v_assessment_id, v_student_id, v_membership_id, 'created',
        null, v_synced_score, null, null, null, p_submission_id
      );
    elsif v_grade_record.score is distinct from v_synced_score then
      update public.grade_records
      set score = v_synced_score, entered_by = v_user_id, updated_at = now()
      where id = v_grade_record.id;
      insert into public.grade_record_events(
        institution_id, assessment_id, student_id, actor_membership_id, action,
        old_score, new_score, old_comment, new_comment, change_reason, source_submission_id
      ) values (
        v_institution_id, v_assessment_id, v_student_id, v_membership_id, 'updated',
        v_grade_record.score, v_synced_score, v_grade_record.comment, v_grade_record.comment,
        'Sincronización automática desde tarea.', p_submission_id
      );
    end if;
  end if;

  update public.submissions
  set score = coalesce(p_score, v_existing_submission_score),
      feedback = case when p_score is not null then v_feedback else coalesce(v_feedback, feedback) end,
      graded_by = v_user_id
  where id = p_submission_id and institution_id = v_institution_id;

  return p_submission_id;
end;
$function$;
revoke all on function private.grade_classroom_submission_impl(uuid, numeric, text) from public, anon;
grant execute on function private.grade_classroom_submission_impl(uuid, numeric, text) to authenticated;

create or replace function public.grade_classroom_submission(
  p_submission_id uuid,
  p_score numeric,
  p_feedback text default null
)
returns uuid
language sql security invoker set search_path = ''
as $function$
  select private.grade_classroom_submission_impl(p_submission_id, p_score, p_feedback);
$function$;
revoke all on function public.grade_classroom_submission(uuid, numeric, text) from public, anon;
grant execute on function public.grade_classroom_submission(uuid, numeric, text) to authenticated;


-- A linked assessment is owned by its source task. Manual gradebook RPCs must
-- not overwrite the synchronized score; corrections are made on the task itself.
create or replace function private.save_grade_records_batch_impl(
  p_assessment_id uuid,p_rows jsonb,p_change_reason text default null
)
returns integer language plpgsql security definer set search_path=''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_membership_id uuid;
  v_assessment record;
  v_row jsonb;
  v_student_id uuid;
  v_score numeric;
  v_comment text;
  v_existing public.grade_records%rowtype;
  v_reason text;
  v_action text;
  v_changed integer := 0;
  v_total integer;
  v_distinct integer;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Grade batch must be a JSON array' using errcode='22023';
  end if;
  v_total:=jsonb_array_length(p_rows);
  if v_total<1 or v_total>100 then raise exception 'Grade batch must contain between 1 and 100 rows' using errcode='22023'; end if;
  select count(distinct value->>'student_id') into v_distinct from jsonb_array_elements(p_rows);
  if v_distinct<>v_total then raise exception 'A student may appear only once in a grade batch' using errcode='22023'; end if;

  select a.id,a.institution_id,a.division_id,a.grading_period_id,a.max_score,
         gp.starts_on,gp.ends_on,gp.status
  into v_assessment
  from public.assessments a
  join public.grading_periods gp on gp.id=a.grading_period_id and gp.institution_id=a.institution_id
  where a.id=p_assessment_id
  for update of a;
  if v_assessment.id is null then raise exception 'Assessment not found' using errcode='P0002'; end if;
  if v_assessment.status is distinct from 'open' then
    raise exception 'The grading period is closed' using errcode='23514';
  end if;

  select m.id into v_membership_id
  from public.memberships m
  where m.user_id=v_user_id and m.institution_id=v_assessment.institution_id and m.status='active'
  limit 1;
  if v_membership_id is null
    or not private.has_institution_permission(v_assessment.institution_id,'grades.manage')
    or not private.can_manage_division(v_assessment.division_id,v_assessment.institution_id,'grades.manage') then
    raise exception 'Grade management permission denied for this division' using errcode='42501';
  end if;

  if exists (
    select 1 from public.classroom_assignment_assessments link
    where link.institution_id = v_assessment.institution_id
      and link.assessment_id = p_assessment_id
  ) then
    raise exception 'This assessment is linked to a classroom task; grade its submissions instead' using errcode='23514';
  end if;

  v_reason:=nullif(btrim(p_change_reason),'');
  for v_row in select value from jsonb_array_elements(p_rows)
  loop
    v_student_id:=nullif(v_row->>'student_id','')::uuid;
    v_score:=nullif(v_row->>'score','')::numeric;
    v_comment:=nullif(btrim(v_row->>'comment'),'');
    if v_student_id is null then raise exception 'Student id is required' using errcode='22023'; end if;
    if v_score is not null and (v_score<0 or v_score>v_assessment.max_score) then
      raise exception 'Score must be between 0 and the assessment maximum' using errcode='23514';
    end if;
    if v_comment is not null and length(v_comment)>1000 then
      raise exception 'Grade comment is too long' using errcode='22023';
    end if;
    if not exists (
      select 1 from public.enrollments e
      where e.institution_id=v_assessment.institution_id
        and e.student_id=v_student_id and e.division_id=v_assessment.division_id
        and e.enrolled_on<=v_assessment.ends_on
        and (e.ended_on is null or e.ended_on>=v_assessment.starts_on)
    ) then
      raise exception 'Student is not enrolled in the assessment division during the grading period' using errcode='42501';
    end if;

    select * into v_existing from public.grade_records gr
    where gr.institution_id=v_assessment.institution_id
      and gr.assessment_id=p_assessment_id and gr.student_id=v_student_id
    for update;

    if v_existing.id is not null then
      if v_existing.source_submission_id is not null
         and (v_existing.score is distinct from v_score or v_existing.comment is distinct from v_comment) then
        raise exception 'This grade is synchronized from a classroom submission; correct the source task instead' using errcode='23514';
      end if;
      if v_existing.score is distinct from v_score or v_existing.comment is distinct from v_comment then
        if v_reason is null or length(v_reason)<10 or length(v_reason)>500 then
          raise exception 'A reason between 10 and 500 characters is required to correct an existing grade' using errcode='22023';
        end if;
        v_action:=case when v_score is null and v_existing.score is not null then 'cleared' else 'updated' end;
        insert into public.grade_record_events(
          institution_id,assessment_id,student_id,actor_membership_id,action,
          old_score,new_score,old_comment,new_comment,change_reason
        ) values (
          v_assessment.institution_id,p_assessment_id,v_student_id,v_membership_id,v_action,
          v_existing.score,v_score,v_existing.comment,v_comment,v_reason
        );
        update public.grade_records
        set score=v_score,comment=v_comment,entered_by=v_user_id,updated_at=now()
        where id=v_existing.id;
        v_changed:=v_changed+1;
      end if;
    elsif v_score is not null or v_comment is not null then
      insert into public.grade_records(
        institution_id,assessment_id,student_id,score,comment,entered_by,entered_at,updated_at
      ) values (
        v_assessment.institution_id,p_assessment_id,v_student_id,v_score,v_comment,v_user_id,now(),now()
      );
      insert into public.grade_record_events(
        institution_id,assessment_id,student_id,actor_membership_id,action,
        old_score,new_score,old_comment,new_comment,change_reason
      ) values (
        v_assessment.institution_id,p_assessment_id,v_student_id,v_membership_id,'created',
        null,v_score,null,v_comment,null
      );
      v_changed:=v_changed+1;
    end if;
  end loop;
  return v_changed;
end;
$function$;



create or replace function private.save_classroom_term_gradebook_impl(p_classroom_id uuid,p_grading_period_id uuid,p_rows jsonb)
returns integer language plpgsql volatile security definer set search_path=''
as $$
declare v_user_id uuid := (select auth.uid()); v_membership_id uuid; v_institution_id uuid;
 v_division_id uuid; v_subject_id uuid; v_period record; v_expected integer; v_received integer;
 v_row jsonb; v_student_id uuid; v_component text; v_score numeric; v_assessment_id uuid;
 v_old public.grade_records%rowtype; v_old_feedback jsonb; v_new_feedback jsonb; v_feedback_id uuid;
 v_changed integer:=0; v_conduct text; v_observation text;
begin
 if v_user_id is null then raise exception 'Autenticación requerida' using errcode='28000'; end if;
 select vc.institution_id,vc.division_id,vc.course_subject_id into v_institution_id,v_division_id,v_subject_id
 from public.virtual_classrooms vc where vc.id=p_classroom_id;
 if v_institution_id is null or v_subject_id is null then raise exception 'Aula o materia no encontrada'; end if;
 select gp.id as grading_period_id,gp.status,gp.starts_on,gp.ends_on into v_period
 from public.grading_periods gp join public.divisions d on d.academic_year_id=gp.academic_year_id and d.id=v_division_id
 where gp.id=p_grading_period_id and gp.institution_id=v_institution_id;
 if v_period.grading_period_id is null then raise exception 'El trimestre no corresponde al ciclo lectivo del aula'; end if;
 if v_period.status<>'open' then raise exception 'El trimestre está cerrado y no admite modificaciones'; end if;
 if not private.can_manage_course_subject(v_division_id,v_subject_id,v_institution_id,'grades.manage') then
   raise exception 'No tenés permiso para cargar notas en esta materia' using errcode='42501';
 end if;
 select m.id into v_membership_id from public.memberships m
 where m.user_id=v_user_id and m.institution_id=v_institution_id and m.status='active' limit 1;
 if v_membership_id is null then raise exception 'Membresía institucional inactiva'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)<1 or jsonb_array_length(p_rows)>100 then
   raise exception 'La planilla debe contener entre 1 y 100 alumnos';
 end if;
 select count(*) into v_expected from public.enrollments e join public.students st on st.id=e.student_id and st.institution_id=e.institution_id
 where e.institution_id=v_institution_id and e.division_id=v_division_id and e.enrolled_on<=v_period.ends_on and (e.ended_on is null or e.ended_on>=v_period.starts_on);
 select count(distinct value->>'student_id') into v_received from jsonb_array_elements(p_rows);
 if v_received<>jsonb_array_length(p_rows) or v_received<>v_expected then
   raise exception 'La planilla debe incluir una sola fila por cada alumno matriculado del trimestre';
 end if;
 foreach v_component in array array['orientadora_1','orientadora_2','orientadora_3','trimestral','recuperacion']
 loop
  insert into public.assessments(institution_id,course_subject_id,division_id,grading_period_id,title,max_score,description,created_by,classroom_component_key)
  values(v_institution_id,v_subject_id,v_division_id,p_grading_period_id,
   case v_component when 'orientadora_1' then 'Nota orientadora 1' when 'orientadora_2' then 'Nota orientadora 2'
    when 'orientadora_3' then 'Nota orientadora 3' when 'trimestral' then 'Nota trimestral' else 'Recuperación' end,
   10,'Calificación de la planilla trimestral del Aula Virtual',v_user_id,v_component)
  on conflict(institution_id,division_id,course_subject_id,grading_period_id,classroom_component_key)
   where classroom_component_key is not null do nothing;
 end loop;
 for v_row in select value from jsonb_array_elements(p_rows)
 loop
  v_student_id:=nullif(v_row->>'student_id','')::uuid;
  if v_student_id is null or not exists(select 1 from public.enrollments e
   where e.institution_id=v_institution_id and e.division_id=v_division_id and e.student_id=v_student_id
    and e.enrolled_on<=v_period.ends_on and (e.ended_on is null or e.ended_on>=v_period.starts_on)) then
   raise exception 'La planilla contiene un alumno ajeno a esta división';
  end if;
  v_conduct:=nullif(v_row->>'conduct','');
  if v_conduct is not null and v_conduct not in ('regular','buena','muy_buena','excelente') then raise exception 'Concepto de conducta inválido'; end if;
  v_observation:=nullif(btrim(v_row->>'observation'),'');
  if length(coalesce(v_observation,''))>3000 then raise exception 'La observación supera los 3000 caracteres'; end if;
  foreach v_component in array array['orientadora_1','orientadora_2','orientadora_3','trimestral','recuperacion']
  loop
   v_score:=nullif(v_row->>v_component,'')::numeric;
   if v_score is not null and (v_score<1 or v_score>10) then raise exception 'Las notas deben ser valores entre 1 y 10'; end if;
   select id into v_assessment_id from public.assessments where institution_id=v_institution_id
    and division_id=v_division_id and course_subject_id=v_subject_id and grading_period_id=p_grading_period_id
    and classroom_component_key=v_component
    for update;
   if exists (
    select 1 from public.classroom_assignment_assessments link
    where link.institution_id=v_institution_id and link.assessment_id=v_assessment_id
   ) then
    raise exception 'This assessment is linked to a classroom task; grade its submissions instead' using errcode='23514';
   end if;
   select * into v_old from public.grade_records where institution_id=v_institution_id
    and assessment_id=v_assessment_id and student_id=v_student_id for update;
   if v_old.id is null then
    if v_score is not null then
     insert into public.grade_records(institution_id,assessment_id,student_id,score,entered_by)
      values(v_institution_id,v_assessment_id,v_student_id,v_score,v_user_id);
     insert into public.grade_record_events(institution_id,assessment_id,student_id,actor_membership_id,action,new_score)
      values(v_institution_id,v_assessment_id,v_student_id,v_membership_id,'created',v_score);
     v_changed:=v_changed+1;
    end if;
   elsif v_old.score is distinct from v_score then
    if v_old.source_submission_id is not null then
     raise exception 'This grade is synchronized from a classroom submission; correct the source task instead' using errcode='23514';
    end if;
    insert into public.grade_record_events(institution_id,assessment_id,student_id,actor_membership_id,action,old_score,new_score,change_reason)
     values(v_institution_id,v_assessment_id,v_student_id,v_membership_id,case when v_score is null then 'cleared' else 'updated' end,
      v_old.score,v_score,'Actualización de planilla trimestral del Aula Virtual');
    update public.grade_records set score=v_score,entered_by=v_user_id,updated_at=now() where id=v_old.id;
    v_changed:=v_changed+1;
   end if;
  end loop;
  select jsonb_build_object('conduct',conduct,'participates_in_class',participates_in_class,
   'submits_practical_work',submits_practical_work,'demonstrates_interest',demonstrates_interest,'observation',observation)
  into v_old_feedback from public.classroom_term_feedback
  where classroom_id=p_classroom_id and grading_period_id=p_grading_period_id and student_id=v_student_id for update;
  v_new_feedback:=jsonb_build_object('conduct',v_conduct,
   'participates_in_class',coalesce((v_row->>'participates_in_class')::boolean,false),
   'submits_practical_work',coalesce((v_row->>'submits_practical_work')::boolean,false),
   'demonstrates_interest',coalesce((v_row->>'demonstrates_interest')::boolean,false),'observation',v_observation);
  insert into public.classroom_term_feedback(institution_id,classroom_id,grading_period_id,student_id,conduct,
   participates_in_class,submits_practical_work,demonstrates_interest,observation,updated_by,updated_at)
  values(v_institution_id,p_classroom_id,p_grading_period_id,v_student_id,v_conduct,
   coalesce((v_row->>'participates_in_class')::boolean,false),coalesce((v_row->>'submits_practical_work')::boolean,false),
   coalesce((v_row->>'demonstrates_interest')::boolean,false),v_observation,v_user_id,now())
  on conflict(classroom_id,grading_period_id,student_id) do update set conduct=excluded.conduct,
   participates_in_class=excluded.participates_in_class,submits_practical_work=excluded.submits_practical_work,
   demonstrates_interest=excluded.demonstrates_interest,observation=excluded.observation,updated_by=excluded.updated_by,updated_at=now();
  if v_old_feedback is distinct from v_new_feedback then
   insert into public.classroom_term_feedback_events(institution_id,classroom_id,grading_period_id,student_id,
    actor_membership_id,old_values,new_values)
   values(v_institution_id,p_classroom_id,p_grading_period_id,v_student_id,v_membership_id,v_old_feedback,v_new_feedback);
  end if;
 end loop;
 return v_changed;
end; $$;



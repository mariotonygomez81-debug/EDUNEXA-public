-- Extend the existing interview RPC contracts to prefects without changing their public signatures.
-- pg_get_functiondef keeps the deployed function structure and applies narrowly scoped body changes.
alter table public.teacher_guardian_appointment_commitments
  drop constraint if exists teacher_guardian_appointment_commitments_responsible_check;
alter table public.teacher_guardian_appointment_commitments
  add constraint teacher_guardian_appointment_commitments_responsible_check
  check (responsible in ('teacher','prefect','guardian','student','family'));

do $migration$
declare
  v_definition text;
  v_original text;
begin
  -- Final observation: teacher or prefect, with prefect access limited to active division assignments.
  v_definition := pg_get_functiondef('private.save_teacher_guardian_appointment_observation_impl(uuid,text)'::regprocedure);
  v_original := v_definition;
  v_definition := replace(v_definition,
    'declare v_membership_id uuid; v_institution_id uuid; v_rows integer;',
    'declare v_membership_id uuid; v_institution_id uuid; v_rows integer; v_role text;');
  v_definition := replace(v_definition,
    'select m.id,m.institution_id into v_membership_id,v_institution_id',
    'select m.id,m.institution_id,r.key into v_membership_id,v_institution_id,v_role');
  v_definition := replace(v_definition,
    'where m.user_id=(select auth.uid()) and m.status=''active'' and r.key=''teacher''\n  limit 1;',
    'where m.user_id=(select auth.uid()) and m.status=''active'' and r.key in (''teacher'',''prefect'')\n  order by case when r.key=''teacher'' then 0 else 1 end limit 1;');
  v_definition := replace(v_definition,
    'and a.teacher_membership_id=v_membership_id and a.status=''completed''',
    'and a.teacher_membership_id=v_membership_id and a.status=''completed''\n      and (v_role=''teacher'' or exists(\n        select 1 from public.staff_assignments sa\n        where sa.membership_id=v_membership_id and sa.institution_id=a.institution_id\n          and sa.assignment_type=''prefect'' and sa.division_id=a.division_id\n          and (sa.starts_on is null or sa.starts_on<=current_date)\n          and (sa.ends_on is null or sa.ends_on>=current_date)\n      ))');
  if v_definition=v_original then raise exception 'Could not extend final-observation function'; end if;
  execute v_definition;

  -- List commitments: include the assigned prefect's own interview commitments only.
  v_definition := pg_get_functiondef('private.list_my_teacher_guardian_appointment_commitments_impl()'::regprocedure);
  v_original := v_definition;
  v_definition := replace(v_definition,
    'r.key in (''teacher'',''guardian'')\n  order by case when r.key=''guardian'' then 0 else 1 end limit 1;',
    'r.key in (''teacher'',''prefect'',''guardian'')\n  order by case when r.key=''guardian'' then 0 when r.key=''teacher'' then 1 else 2 end limit 1;');
  v_definition := replace(v_definition,
    'or (v_role=''guardian'' and a.guardian_membership_id=v_membership_id))',
    'or (v_role=''guardian'' and a.guardian_membership_id=v_membership_id)\n      or (v_role=''prefect'' and a.teacher_membership_id=v_membership_id and exists(\n        select 1 from public.staff_assignments sa\n        where sa.membership_id=v_membership_id and sa.institution_id=a.institution_id\n          and sa.assignment_type=''prefect'' and sa.division_id=a.division_id\n          and (sa.starts_on is null or sa.starts_on<=current_date)\n          and (sa.ends_on is null or sa.ends_on>=current_date)\n      )))');
  if v_definition=v_original then raise exception 'Could not extend commitment-list function'; end if;
  execute v_definition;

  -- Create commitment: only completed interviews in the prefect's active assigned divisions.
  v_definition := pg_get_functiondef('private.create_teacher_guardian_appointment_commitment_impl(uuid,text,text,text,date)'::regprocedure);
  v_original := v_definition;
  v_definition := replace(v_definition,
    'declare v_membership_id uuid; v_institution_id uuid; v_commitment_id uuid;',
    'declare v_membership_id uuid; v_institution_id uuid; v_commitment_id uuid; v_role text;');
  v_definition := replace(v_definition,
    'p_responsible not in (''teacher'',''guardian'',''student'',''family'')',
    'p_responsible not in (''teacher'',''prefect'',''guardian'',''student'',''family'')');
  v_definition := replace(v_definition,
    'select m.id,m.institution_id into v_membership_id,v_institution_id',
    'select m.id,m.institution_id,r.key into v_membership_id,v_institution_id,v_role');
  v_definition := replace(v_definition,
    'where m.user_id=(select auth.uid()) and m.status=''active'' and r.key=''teacher''\n  limit 1;',
    'where m.user_id=(select auth.uid()) and m.status=''active'' and r.key in (''teacher'',''prefect'')\n  order by case when r.key=''teacher'' then 0 else 1 end limit 1;');
  v_definition := replace(v_definition,
    'and a.teacher_membership_id=v_membership_id and a.status=''completed''',
    'and a.teacher_membership_id=v_membership_id and a.status=''completed''\n      and (v_role=''teacher'' or exists(\n        select 1 from public.staff_assignments sa\n        where sa.membership_id=v_membership_id and sa.institution_id=a.institution_id\n          and sa.assignment_type=''prefect'' and sa.division_id=a.division_id\n          and (sa.starts_on is null or sa.starts_on<=current_date)\n          and (sa.ends_on is null or sa.ends_on>=current_date)\n      ))');
  if v_definition=v_original then raise exception 'Could not extend commitment-create function'; end if;
  execute v_definition;

  -- Status updates: prefects can progress/cancel assigned commitments and complete their own.
  v_definition := pg_get_functiondef('private.update_teacher_guardian_appointment_commitment_status_impl(uuid,text)'::regprocedure);
  v_original := v_definition;
  v_definition := replace(v_definition,
    'r.key in (''teacher'',''guardian'')\n  order by case when r.key=''guardian'' then 0 else 1 end limit 1;',
    'r.key in (''teacher'',''prefect'',''guardian'')\n  order by case when r.key=''guardian'' then 0 when r.key=''teacher'' then 1 else 2 end limit 1;');
  v_definition := replace(v_definition,
    'or (v_role=''guardian'' and a.guardian_membership_id=v_membership_id))',
    'or (v_role=''guardian'' and a.guardian_membership_id=v_membership_id)\n      or (v_role=''prefect'' and a.teacher_membership_id=v_membership_id and exists(\n        select 1 from public.staff_assignments sa\n        where sa.membership_id=v_membership_id and sa.institution_id=a.institution_id\n          and sa.assignment_type=''prefect'' and sa.division_id=a.division_id\n          and (sa.starts_on is null or sa.starts_on<=current_date)\n          and (sa.ends_on is null or sa.ends_on>=current_date)\n      )))');
  v_definition := replace(v_definition,
    '(c.responsible=''teacher'' and v_role=''teacher''));',
    '(c.responsible=''teacher'' and v_role=''teacher'') or\n      (c.responsible=''prefect'' and v_role=''prefect''));');
  if v_definition=v_original then raise exception 'Could not extend commitment-status function'; end if;
  execute v_definition;

  -- Use neutral wording because the final observation may now be written by Preceptoría.
  v_definition := pg_get_functiondef('private.notify_teacher_guardian_final_observation()'::regprocedure);
  v_original := v_definition;
  v_definition := replace(v_definition,
    'El docente registró la observación final',
    'El equipo institucional registró la observación final');
  if v_definition=v_original then raise exception 'Could not update final-observation notification wording'; end if;
  execute v_definition;
end;
$migration$;

-- Preserve the existing RPC grants; ensure the authenticated role retains the intended entry points.
revoke all on function public.save_teacher_guardian_appointment_observation(uuid,text) from public,anon;
grant execute on function public.save_teacher_guardian_appointment_observation(uuid,text) to authenticated;
revoke all on function public.list_my_teacher_guardian_appointment_commitments() from public,anon;
revoke all on function public.create_teacher_guardian_appointment_commitment(uuid,text,text,text,date) from public,anon;
revoke all on function public.update_teacher_guardian_appointment_commitment_status(uuid,text) from public,anon;
grant execute on function public.list_my_teacher_guardian_appointment_commitments() to authenticated;
grant execute on function public.create_teacher_guardian_appointment_commitment(uuid,text,text,text,date) to authenticated;
grant execute on function public.update_teacher_guardian_appointment_commitment_status(uuid,text) to authenticated;

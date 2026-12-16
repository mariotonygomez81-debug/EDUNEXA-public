-- Enable audited calendar writes in an active global Superadmin workspace.
drop policy if exists academic_years_institution_admin_insert on public.academic_years;
create policy academic_years_institution_admin_insert on public.academic_years
for insert to authenticated with check (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
);
drop policy if exists academic_years_institution_admin_update on public.academic_years;
create policy academic_years_institution_admin_update on public.academic_years
for update to authenticated using (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
) with check (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
);
drop policy if exists grading_periods_institution_admin_insert on public.grading_periods;
create policy grading_periods_institution_admin_insert on public.grading_periods
for insert to authenticated with check (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
);
drop policy if exists grading_periods_institution_admin_update on public.grading_periods;
create policy grading_periods_institution_admin_update on public.grading_periods
for update to authenticated using (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
) with check (
 (private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'academic_calendar.manage'))
 or (not private.has_active_superadmin_workspace(institution_id) and private.has_institution_permission(institution_id,'institution.manage'))
);

grant update (academic_year_id,name,starts_on,ends_on,sort_order) on public.grading_periods to authenticated;

create or replace function private.audit_academic_calendar_mutation()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare
 v_institution_id uuid;
 v_is_superadmin boolean;
 v_action text;
 v_payload jsonb;
begin
 if (select auth.uid()) is null then
   raise exception 'Authenticated actor required' using errcode='28000';
 end if;
 v_institution_id := new.institution_id;
 v_is_superadmin := private.has_active_superadmin_workspace(v_institution_id);
 if v_is_superadmin then
   if not private.has_institution_permission(v_institution_id,'academic_calendar.manage') then
     raise exception 'Calendar workspace permission required' using errcode='42501';
   end if;
 elsif not private.has_institution_permission(v_institution_id,'institution.manage') then
   raise exception 'Institution calendar permission required' using errcode='42501';
 end if;
 if tg_op='INSERT' then
   v_action := case when v_is_superadmin then
     case when tg_table_name='academic_years' then 'platform.superadmin.academic_year.create' else 'platform.superadmin.grading_period.create' end
   else case when tg_table_name='academic_years' then 'institution.academic_year.create' else 'institution.grading_period.create' end end;
   v_payload := jsonb_build_object('after',to_jsonb(new));
 else
   v_action := case when v_is_superadmin then
     case when tg_table_name='academic_years' then 'platform.superadmin.academic_year.update' else 'platform.superadmin.grading_period.update' end
   else case when tg_table_name='academic_years' then 'institution.academic_year.update' else 'institution.grading_period.update' end end;
   v_payload := jsonb_build_object('before',to_jsonb(old),'after',to_jsonb(new));
 end if;
 perform private.platform_audit_append(
   v_action,tg_table_name,new.id::text,v_institution_id,
   case when v_is_superadmin then 'Cambio de calendario desde contexto remoto Superadministrador' else 'Cambio de calendario por administrador institucional' end,
   'academic-calendar-'||gen_random_uuid()::text,'success',
   jsonb_build_object('actor_user_id',(select auth.uid()),
     'identity_mode',case when v_is_superadmin then 'global_superadmin' else 'institution_member' end,
     'operation',lower(tg_op),'record',v_payload)
 );
 return new;
end;
$function$;
revoke all on function private.audit_academic_calendar_mutation() from public,anon,authenticated;
drop trigger if exists academic_years_audit_mutation on public.academic_years;
create trigger academic_years_audit_mutation after insert or update on public.academic_years
for each row execute function private.audit_academic_calendar_mutation();
drop trigger if exists grading_periods_audit_mutation on public.grading_periods;
create trigger grading_periods_audit_mutation after insert or update on public.grading_periods
for each row execute function private.audit_academic_calendar_mutation();

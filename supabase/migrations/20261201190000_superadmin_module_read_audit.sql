-- Record Superadmin access to sensitive Preceptoría and Administrative workspaces.
create or replace function public.platform_audit_workspace_prefect_novelties_read(p_institution_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $function$
begin
 if (select auth.uid()) is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if not private.has_active_superadmin_workspace(p_institution_id)
   or not private.has_institution_permission(p_institution_id,'prefect_notes.manage') then
  raise exception 'Active Superadmin workspace with prefect_notes.manage required' using errcode='42501';
 end if;
 perform private.platform_audit_append(
  'platform.superadmin.prefect_novelties.read','institution_workspace',p_institution_id::text,
  p_institution_id,'Consulta de novedades de Preceptoría en contexto institucional Superadministrador',
  'superadmin-prefect-novelties-read-'||pg_catalog.gen_random_uuid()::text,'success',
  pg_catalog.jsonb_build_object('actor_user_id',(select auth.uid()))
 );
 return true;
end;
$function$;

create or replace function public.platform_audit_workspace_administrative_records_read(p_institution_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $function$
begin
 if (select auth.uid()) is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if not private.has_active_superadmin_workspace(p_institution_id)
   or not private.has_institution_permission(p_institution_id,'administrative_records.read') then
  raise exception 'Active Superadmin workspace with administrative_records.read required' using errcode='42501';
 end if;
 perform private.platform_audit_append(
  'platform.superadmin.administrative_records.read','institution_workspace',p_institution_id::text,
  p_institution_id,'Consulta de registros administrativos en contexto institucional Superadministrador',
  'superadmin-administrative-records-read-'||pg_catalog.gen_random_uuid()::text,'success',
  pg_catalog.jsonb_build_object('actor_user_id',(select auth.uid()))
 );
 return true;
end;
$function$;

revoke all on function public.platform_audit_workspace_prefect_novelties_read(uuid) from public,anon;
revoke all on function public.platform_audit_workspace_administrative_records_read(uuid) from public,anon;
grant execute on function public.platform_audit_workspace_prefect_novelties_read(uuid) to authenticated;
grant execute on function public.platform_audit_workspace_administrative_records_read(uuid) to authenticated;

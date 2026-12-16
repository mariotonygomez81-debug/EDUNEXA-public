-- EDUNEXA: global Superadmin export scoped to one institution and one academic year.
-- Repository migration only. Do not apply to hosted Supabase without separate authorization.
begin;

create or replace function public.platform_list_institution_export_years_v1(p_institution_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_rows jsonb;
begin
  if v_actor is null
    or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') <> 'superadmin'
    or p_institution_id is null
    or not exists (select 1 from public.institutions i where i.id=p_institution_id) then
    raise exception using errcode='42501', message='platform_institution_export_denied';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',ay.id,'name',ay.name,'status',ay.status,
    'starts_on',ay.starts_on,'ends_on',ay.ends_on
  ) order by ay.starts_on desc,ay.name desc),'[]'::jsonb)
  into v_rows
  from public.academic_years ay
  where ay.institution_id=p_institution_id;

  return jsonb_build_object('institution_id',p_institution_id,'academic_years',v_rows);
end;
$function$;

create or replace function public.platform_preview_institutional_year_export_v1(
  p_institution_id uuid,
  p_academic_year_id uuid,
  p_modules text[]
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_counts jsonb := '{}'::jsonb;
  v_module text;
  v_allowed constant text[] := array['classroom_attendance_sessions','classroom_attendance_records'];
begin
  if v_actor is null
    or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') <> 'superadmin'
    or p_institution_id is null or p_academic_year_id is null
    or p_modules is null or cardinality(p_modules)=0
    or cardinality(p_modules)>2
    or exists(select 1 from unnest(p_modules) x where not (x=any(v_allowed)))
    or not exists(select 1 from public.academic_years ay
      where ay.id=p_academic_year_id and ay.institution_id=p_institution_id) then
    raise exception using errcode='42501', message='platform_institution_export_scope_invalid';
  end if;

  foreach v_module in array p_modules loop
    if v_module='classroom_attendance_sessions' then
      select jsonb_build_object('count',count(*),'available',true)
      into v_counts
      from public.classroom_attendance_sessions s
      join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
      where s.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id;
    elsif v_module='classroom_attendance_records' then
      select jsonb_build_object('count',count(*),'available',true)
      into v_counts
      from public.classroom_attendance_records r
      join public.classroom_attendance_sessions s on s.id=r.session_id and s.institution_id=r.institution_id
      join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
      where r.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id;
    end if;
    v_counts := v_counts || jsonb_build_object(v_module,
      case when v_module='classroom_attendance_sessions' then
        (select jsonb_build_object('count',count(*),'available',true)
         from public.classroom_attendance_sessions s
         join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
         where s.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id)
      else
        (select jsonb_build_object('count',count(*),'available',true)
         from public.classroom_attendance_records r
         join public.classroom_attendance_sessions s on s.id=r.session_id and s.institution_id=r.institution_id
         join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
         where r.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id)
      end);
  end loop;

  return jsonb_build_object(
    'institution_id',p_institution_id,
    'academic_year_id',p_academic_year_id,
    'modules',v_counts,
    'scope','one_institution_one_academic_year',
    'not_exportable',jsonb_build_array(jsonb_build_object(
      'key','admin_document_files',
      'reason','Los metadatos de documentos administrativos no tienen una relación verificable con el ciclo lectivo seleccionado.'
    ))
  );
end;
$function$;

create or replace function public.platform_export_institutional_year_page_v1(
  p_institution_id uuid,
  p_academic_year_id uuid,
  p_module text,
  p_after_id uuid default null,
  p_limit integer default 500
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_rows jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_next uuid;
  v_more boolean := false;
begin
  if v_actor is null
    or coalesce(auth.jwt()->'app_metadata'->>'platform_role','') <> 'superadmin'
    or p_institution_id is null or p_academic_year_id is null
    or p_limit is null or p_limit<1 or p_limit>500
    or p_module not in ('classroom_attendance_sessions','classroom_attendance_records')
    or not exists(select 1 from public.academic_years ay
      where ay.id=p_academic_year_id and ay.institution_id=p_institution_id) then
    raise exception using errcode='42501', message='platform_institution_export_denied';
  end if;

  if p_module='classroom_attendance_sessions' then
    select count(*) into v_total
    from public.classroom_attendance_sessions s
    join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
    where s.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id;

    with page as (
      select s.id,row_number() over(order by s.id) rn,
        jsonb_build_object('id',s.id,'institution_id',s.institution_id,
          'classroom_id',s.classroom_id,'division_id',s.division_id,
          'held_on',s.held_on,'status',s.status,'created_at',s.created_at,'updated_at',s.updated_at) row_data
      from public.classroom_attendance_sessions s
      join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
      where s.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id
        and (p_after_id is null or s.id>p_after_id)
      order by s.id limit p_limit+1
    )
    select coalesce(jsonb_agg(row_data order by rn) filter(where rn<=p_limit),'[]'::jsonb),
      max(id) filter(where rn<=p_limit),count(*)>p_limit
    into v_rows,v_next,v_more from page;
  else
    select count(*) into v_total
    from public.classroom_attendance_records r
    join public.classroom_attendance_sessions s on s.id=r.session_id and s.institution_id=r.institution_id
    join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
    where r.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id;

    with page as (
      select r.id,row_number() over(order by r.id) rn,
        jsonb_build_object('id',r.id,'session_id',r.session_id,
          'institution_id',r.institution_id,'student_id',r.student_id,
          'status',r.status,'recorded_at',r.recorded_at,'updated_at',r.updated_at) row_data
      from public.classroom_attendance_records r
      join public.classroom_attendance_sessions s on s.id=r.session_id and s.institution_id=r.institution_id
      join public.divisions d on d.id=s.division_id and d.institution_id=s.institution_id
      where r.institution_id=p_institution_id and d.academic_year_id=p_academic_year_id
        and (p_after_id is null or r.id>p_after_id)
      order by r.id limit p_limit+1
    )
    select coalesce(jsonb_agg(row_data order by rn) filter(where rn<=p_limit),'[]'::jsonb),
      max(id) filter(where rn<=p_limit),count(*)>p_limit
    into v_rows,v_next,v_more from page;
  end if;

  return jsonb_build_object('available',true,'rows',coalesce(v_rows,'[]'::jsonb),
    'total_count',v_total,'has_more',v_more,
    'next_cursor',case when v_more then v_next::text else null end);
end;
$function$;

create or replace function public.platform_register_institutional_year_export_v1(
  p_institution_id uuid,
  p_academic_year_id uuid,
  p_modules text[],
  p_counts jsonb,
  p_checksum_sha256 text,
  p_archive_bytes bigint,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := private.require_platform_superadmin();
  v_event uuid;
  v_reason constant text := 'Exportación masiva de una institución para un ciclo lectivo';
begin
  if p_institution_id is null or p_academic_year_id is null
    or not exists(select 1 from public.academic_years ay where ay.id=p_academic_year_id and ay.institution_id=p_institution_id)
    or p_modules is null or cardinality(p_modules)=0
    or exists(select 1 from unnest(p_modules) x where x not in ('classroom_attendance_sessions','classroom_attendance_records'))
    or jsonb_typeof(p_counts) is distinct from 'object'
    or p_checksum_sha256 !~ '^[a-f0-9]{64}$'
    or p_archive_bytes is null or p_archive_bytes<1 or p_archive_bytes>52428800
    or coalesce(p_request_id,'') !~ '^[0-9a-fA-F-]{36}$' then
    raise exception using errcode='22023',message='invalid_platform_institution_export_audit';
  end if;

  v_event := private.platform_audit_append(
    'platform.institutional.export.completed',
    'institution',
    p_institution_id::text,
    p_institution_id,
    v_reason,
    p_request_id,
    'success',
    jsonb_build_object('academic_year_id',p_academic_year_id,'modules',to_jsonb(p_modules),
      'counts',p_counts,'format','zip','checksum_sha256',p_checksum_sha256,
      'archive_bytes',p_archive_bytes,'actor_user_id',v_actor)
  );

  return jsonb_build_object('audit_event_id',v_event,'institution_id',p_institution_id,
    'academic_year_id',p_academic_year_id,'actor_user_id',v_actor,'outcome','success');
end;
$function$;

revoke all on function public.platform_list_institution_export_years_v1(uuid) from public,anon;
revoke all on function public.platform_preview_institutional_year_export_v1(uuid,uuid,text[]) from public,anon;
revoke all on function public.platform_export_institutional_year_page_v1(uuid,uuid,text,uuid,integer) from public,anon;
revoke all on function public.platform_register_institutional_year_export_v1(uuid,uuid,text[],jsonb,text,bigint,text) from public,anon;
grant execute on function public.platform_list_institution_export_years_v1(uuid) to authenticated;
grant execute on function public.platform_preview_institutional_year_export_v1(uuid,uuid,text[]) to authenticated;
grant execute on function public.platform_export_institutional_year_page_v1(uuid,uuid,text,uuid,integer) to authenticated;
grant execute on function public.platform_register_institutional_year_export_v1(uuid,uuid,text[],jsonb,text,bigint,text) to authenticated;

comment on function public.platform_export_institutional_year_page_v1(uuid,uuid,text,uuid,integer) is
  'Global Superadmin-only keyset export. Every page is constrained to exactly one institution and its selected academic year; only fixed redacted projections are returned.';

commit;

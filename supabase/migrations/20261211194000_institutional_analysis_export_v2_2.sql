-- EDUNEXA institutional analysis export v2.2.
-- Repository migration only. Do not apply to hosted Supabase without a separate authorization.
-- Explicit allowlist: only tables whose complete relevant DDL and primary key are versioned.
-- The institutional backup/restore functions and restore migrations are intentionally untouched.

-- Disable the v2.1 offset/recursive-row export RPC. The API now uses the v2.2 keyset RPC.
revoke all on function public.export_institutional_analysis_page(uuid,text,integer,integer)
  from public, anon, authenticated;

create or replace function public.export_institutional_analysis_page_v2(
  p_institution_id uuid,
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
  v_is_superadmin boolean := coalesce(auth.jwt()->'app_metadata'->>'platform_role','') = 'superadmin';
  v_authorized boolean := false;
  v_table text;
  v_projection text;
  v_total bigint := 0;
  v_rows jsonb := '[]'::jsonb;
  v_next_cursor uuid;
  v_has_more boolean := false;
begin
  if v_actor is null or p_institution_id is null
    or p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception using errcode='42501', message='institutional_analysis_export_denied';
  end if;

  if v_is_superadmin then
    v_authorized := private.has_active_superadmin_workspace(p_institution_id)
      and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  else
    v_authorized := exists (
      select 1
      from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id and mr.institution_id=m.institution_id
      join public.roles r on r.id=mr.role_id
      where m.institution_id=p_institution_id and m.user_id=v_actor
        and m.status='active' and r.key='institution_admin'
    ) and private.has_institution_permission(p_institution_id, 'institution.manage')
      and private.has_institution_permission(p_institution_id, 'memberships.manage')
      and private.has_institution_permission(p_institution_id, 'students.read');
  end if;

  if not coalesce(v_authorized,false) then
    raise exception using errcode='42501', message='institutional_analysis_export_scope_or_permission_required';
  end if;

  -- Every projection is a fixed, reviewed list. No to_jsonb(table_row), dynamic
  -- column discovery, blacklist sanitization, or ctid fallback is used.
  case p_module
    when 'classroom_attendance_sessions' then
      v_table := 'classroom_attendance_sessions';
      v_projection := 'jsonb_build_object(
        ''id'',t.id,''institution_id'',t.institution_id,''classroom_id'',t.classroom_id,
        ''division_id'',t.division_id,''held_on'',t.held_on,''status'',t.status,
        ''created_at'',t.created_at,''updated_at'',t.updated_at
      )';
    when 'classroom_attendance_records' then
      v_table := 'classroom_attendance_records';
      v_projection := 'jsonb_build_object(
        ''id'',t.id,''session_id'',t.session_id,''institution_id'',t.institution_id,
        ''student_id'',t.student_id,''status'',t.status,
        ''recorded_at'',t.recorded_at,''updated_at'',t.updated_at
      )';
    when 'admin_document_files' then
      v_table := 'admin_document_files';
      v_projection := 'jsonb_build_object(
        ''id'',t.id,''institution_id'',t.institution_id,''document_id'',t.document_id,
        ''mime_type'',t.mime_type,''byte_size'',t.byte_size,
        ''upload_status'',t.upload_status,''uploaded_at'',t.uploaded_at,''created_at'',t.created_at
      )';
    else
      return jsonb_build_object(
        'available',false,
        'reason','El módulo no pertenece a la lista positiva v2.2; su esquema y clave primaria no fueron habilitados para exportación.',
        'rows','[]'::jsonb,'total_count',0,'has_more',false,'next_cursor',null
      );
  end case;

  -- Confirm the versioned table and required columns exist in the applied schema.
  -- A missing/partial deployment is reported unavailable, never guessed.
  if to_regclass(format('public.%I',v_table)) is null then
    return jsonb_build_object('available',false,'reason','La tabla no existe en el esquema aplicado.','rows','[]'::jsonb,
      'total_count',0,'has_more',false,'next_cursor',null);
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name=v_table and column_name='institution_id'
  ) or not exists (
    select 1 from pg_catalog.pg_index i
    join pg_catalog.pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
    where i.indrelid=to_regclass(format('public.%I',v_table)) and i.indisprimary and a.attname='id'
  ) then
    return jsonb_build_object('available',false,'reason','No se verificó institution_id y PK id en el esquema aplicado.','rows','[]'::jsonb,
      'total_count',0,'has_more',false,'next_cursor',null);
  end if;

  execute format('select count(*) from public.%I t where t.institution_id=$1',v_table)
    into v_total using p_institution_id;

  execute format($query$
    with page as (
      select t.id, row_number() over (order by t.id) as rn, %s as row_data
      from public.%I t
      where t.institution_id=$1 and ($2 is null or t.id>$2)
      order by t.id
      limit $3
    )
    select
      coalesce(jsonb_agg(row_data order by rn) filter (where rn<=$4),'[]'::jsonb),
      max(id) filter (where rn<=$4),
      count(*)>$4
    from page
  $query$,v_projection,v_table)
  into v_rows,v_next_cursor,v_has_more
  using p_institution_id,p_after_id,p_limit+1,p_limit;

  return jsonb_build_object(
    'available',true,
    'rows',coalesce(v_rows,'[]'::jsonb),
    'total_count',v_total,
    'has_more',v_has_more,
    'next_cursor',case when v_has_more then v_next_cursor::text else null end
  );
end;
$function$;

revoke all on function public.export_institutional_analysis_page_v2(uuid,text,uuid,integer)
  from public, anon;
grant execute on function public.export_institutional_analysis_page_v2(uuid,text,uuid,integer)
  to authenticated;

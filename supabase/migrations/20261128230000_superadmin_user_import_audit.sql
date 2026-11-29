-- EDUNEXA: audited, idempotent Superadministrador CSV invitation rows.
-- Reuses the existing manage-institution-users invitation lifecycle; no new roles or membership states.

create or replace function public.platform_user_import_claim(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_director_subprofile text,
  p_first_name text,
  p_last_name text,
  p_reason text,
  p_request_id text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_claim jsonb;
  v_institution_status text;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if p_institution_id is null
    or p_email is null or length(p_email)>254 or p_email<>lower(btrim(p_email))
    or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or length(btrim(coalesce(p_first_name,'')))<2 or length(p_first_name)>80
    or length(btrim(coalesce(p_last_name,'')))<2 or length(p_last_name)>80
    or length(btrim(coalesce(p_reason,'')))<12 or length(p_reason)>1000
    or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200 then
    raise exception using errcode='22023',message='invalid_platform_user_import_row';
  end if;
  if not exists(select 1 from public.roles r where r.key=p_role_key) then
    raise exception using errcode='22023',message='institution_role_not_configured';
  end if;
  if (p_role_key='director' and coalesce(p_director_subprofile,'') not in (
    'rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga'
  )) or (p_role_key<>'director' and coalesce(p_director_subprofile,'')<>'') then
    raise exception using errcode='22023',message='invalid_director_subprofile';
  end if;
  select i.status into v_institution_status
  from public.institutions i where i.id=p_institution_id;
  if not found or v_institution_status<>'active' then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.invite',
    jsonb_build_object(
      'institution_id',p_institution_id,'email_hash',md5(p_email),
      'role_key',p_role_key,'director_subprofile',nullif(p_director_subprofile,''),
      'first_name_hash',md5(lower(btrim(p_first_name))),
      'last_name_hash',md5(lower(btrim(p_last_name)))
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim;
  end if;

  perform private.platform_audit_append(
    'platform.user_import.row.request','user_import_row',p_request_id,p_institution_id,
    p_reason,p_request_id,'started',
    jsonb_build_object('email_hash',md5(p_email),'role_key',p_role_key,
      'director_subprofile',nullif(p_director_subprofile,''),'actor_id',p_actor_id)
  );
  return jsonb_build_object('claimed',true,'request_id',p_request_id);
end;
$$;

create or replace function public.platform_user_import_complete(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_outcome text,
  p_detail text,
  p_user_id uuid,
  p_membership_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if coalesce(p_outcome,'') not in ('success','failed') or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200 then
    raise exception using errcode='22023',message='invalid_platform_user_import_row';
  end if;
  if not exists(select 1 from public.roles r where r.key=p_role_key) then
    raise exception using errcode='22023',message='institution_role_not_configured';
  end if;
  if (p_role_key='director' and coalesce(p_director_subprofile,'') not in (
    'rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga'
  )) or (p_role_key<>'director' and coalesce(p_director_subprofile,'')<>'') then
    raise exception using errcode='22023',message='invalid_director_subprofile';
  end if;
  select i.status into v_institution_status
  from public.institutions i where i.id=p_institution_id;
  if not found or v_institution_status<>'active' then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.invite',
    jsonb_build_object(
      'institution_id',p_institution_id,'email_hash',md5(p_email),
      'role_key',p_role_key,'director_subprofile',nullif(p_director_subprofile,''),
      'first_name_hash',md5(lower(btrim(p_first_name))),
      'last_name_hash',md5(lower(btrim(p_last_name)))
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim;
  end if;

  perform private.platform_audit_append(
    'platform.user_import.row.request','user_import_row',p_request_id,p_institution_id,
    p_reason,p_request_id,'started',
    jsonb_build_object('email_hash',md5(p_email),'role_key',p_role_key,
      'director_subprofile',nullif(p_director_subprofile,''),'actor_id',p_actor_id)
  );
  return jsonb_build_object('claimed',true,'request_id',p_request_id);
end;
$$;

create or replace function public.platform_user_import_complete(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_outcome text,
  p_detail text,
  p_user_id uuid,
  p_membership_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if coalesce(p_outcome,'') not in ('success','failed') or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200 then
    raise exception using errcode='22023',message='invalid_platform_user_import_row';
  end if;
  if not exists(select 1 from public.roles r where r.key=p_role_key) then
    raise exception using errcode='22023',message='institution_role_not_configured';
  end if;
  if (p_role_key='director' and coalesce(p_director_subprofile,'') not in (
    'rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga'
  )) or (p_role_key<>'director' and coalesce(p_director_subprofile,'')<>'') then
    raise exception using errcode='22023',message='invalid_director_subprofile';
  end if;
  select i.status into v_institution_status
  from public.institutions i where i.id=p_institution_id;
  if not found or v_institution_status<>'active' then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.invite',
    jsonb_build_object(
      'institution_id',p_institution_id,'email_hash',md5(p_email),
      'role_key',p_role_key,'director_subprofile',nullif(p_director_subprofile,''),
      'first_name_hash',md5(lower(btrim(p_first_name))),
      'last_name_hash',md5(lower(btrim(p_last_name)))
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim;
  end if;

  perform private.platform_audit_append(
    'platform.user_import.row.request','user_import_row',p_request_id,p_institution_id,
    p_reason,p_request_id,'started',
    jsonb_build_object('email_hash',md5(p_email),'role_key',p_role_key,
      'director_subprofile',nullif(p_director_subprofile,''),'actor_id',p_actor_id)
  );
  return jsonb_build_object('claimed',true,'request_id',p_request_id);
end;
$$;

create or replace function public.platform_user_import_complete(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_outcome text,
  p_detail text,
  p_user_id uuid,
  p_membership_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if coalesce(p_outcome,'') not in ('success','failed') or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200 then
    raise exception using errcode='22023',message='invalid_platform_user_import_row';
  end if;
  if not exists(select 1 from public.roles r where r.key=p_role_key) then
    raise exception using errcode='22023',message='institution_role_not_configured';
  end if;
  if (p_role_key='director' and coalesce(p_director_subprofile,'') not in (
    'rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga'
  )) or (p_role_key<>'director' and coalesce(p_director_subprofile,'')<>'') then
    raise exception using errcode='22023',message='invalid_director_subprofile';
  end if;
  select i.status into v_institution_status
  from public.institutions i where i.id=p_institution_id;
  if not found or v_institution_status<>'active' then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.invite',
    jsonb_build_object(
      'institution_id',p_institution_id,'email_hash',md5(p_email),
      'role_key',p_role_key,'director_subprofile',nullif(p_director_subprofile,''),
      'first_name_hash',md5(lower(btrim(p_first_name))),
      'last_name_hash',md5(lower(btrim(p_last_name)))
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim;
  end if;

  perform private.platform_audit_append(
    'platform.user_import.row.request','user_import_row',p_request_id,p_institution_id,
    p_reason,p_request_id,'started',
    jsonb_build_object('email_hash',md5(p_email),'role_key',p_role_key,
      'director_subprofile',nullif(p_director_subprofile,''),'actor_id',p_actor_id)
  );
  return jsonb_build_object('claimed',true,'request_id',p_request_id);
end;
$$;

create or replace function public.platform_user_import_complete(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_outcome text,
  p_detail text,
  p_user_id uuid,
  p_membership_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if coalesce(p_outcome,'') not in ('success','failed') or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}$'
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200 then
    raise exception using errcode='22023',message='invalid_platform_user_import_row';
  end if;
  if not exists(select 1 from public.roles r where r.key=p_role_key) then
    raise exception using errcode='22023',message='institution_role_not_configured';
  end if;
  if (p_role_key='director' and coalesce(p_director_subprofile,'') not in (
    'rector','vicerrector','secretaria','director_proyectos','director_deportes','representante_legal','pedagoga'
  )) or (p_role_key<>'director' and coalesce(p_director_subprofile,'')<>'') then
    raise exception using errcode='22023',message='invalid_director_subprofile';
  end if;
  select i.status into v_institution_status
  from public.institutions i where i.id=p_institution_id;
  if not found or v_institution_status<>'active' then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.invite',
    jsonb_build_object(
      'institution_id',p_institution_id,'email_hash',md5(p_email),
      'role_key',p_role_key,'director_subprofile',nullif(p_director_subprofile,''),
      'first_name_hash',md5(lower(btrim(p_first_name))),
      'last_name_hash',md5(lower(btrim(p_last_name)))
    )
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim;
  end if;

  perform private.platform_audit_append(
    'platform.user_import.row.request','user_import_row',p_request_id,p_institution_id,
    p_reason,p_request_id,'started',
    jsonb_build_object('email_hash',md5(p_email),'role_key',p_role_key,
      'director_subprofile',nullif(p_director_subprofile,''),'actor_id',p_actor_id)
  );
  return jsonb_build_object('claimed',true,'request_id',p_request_id);
end;
$$;

create or replace function public.platform_user_import_complete(
  p_actor_id uuid,
  p_institution_id uuid,
  p_email text,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_outcome text,
  p_detail text,
  p_user_id uuid,
  p_membership_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if coalesce(p_outcome,'') not in ('success','failed') or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}$'
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_role_key not in ('institution_admin','director','administrative','teacher','prefect','student','guardian')
    or p_detail is null or length(p_detail)>1000 then
    raise exception using errcode='22023',message='invalid_platform_user_import_result';
  end if;

  v_result:=jsonb_build_object(
    'ok',p_outcome='success',
    'status',case when p_outcome='success' then 'sent' else 'error' end,
    'request_id',p_request_id,
    'membership_id',p_membership_id,
    'user_id',p_user_id,
    'detail',p_detail
  );
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  perform private.platform_audit_append(
    'platform.user_import.row.result','user_import_row',coalesce(p_membership_id::text,p_request_id),
    p_institution_id,p_detail,p_request_id,p_outcome,
    jsonb_build_object('email_hash',md5(lower(btrim(p_email))),'role_key',p_role_key,
      'membership_id',p_membership_id,'user_id',p_user_id,'detail',p_detail)
  );
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_user_import_claim(uuid,uuid,text,text,text,text,text,text,text,text) to service_role;
grant execute on function public.platform_user_import_complete(uuid,uuid,text,text,text,text,text,text,uuid,uuid) to service_role;

create or replace function public.platform_user_import_validation_audit(
  p_actor_id uuid,
  p_institution_id uuid,
  p_role_key text,
  p_request_id text,
  p_idempotency_key text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_claim jsonb;
  v_row jsonb;
  v_row_number_text text;
  v_row_number integer;
  v_status text;
  v_ready integer:=0;
  v_errors integer:=0;
  v_result jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception using errcode='42501',message='platform_user_import_service_only';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id=p_actor_id and u.raw_app_meta_data->>'platform_role'='superadmin'
  ) then
    raise exception using errcode='42501',message='platform_superadmin_required';
  end if;
  if p_institution_id is null or p_role_key not in (
    'institution_admin','director','administrative','teacher','prefect','student','guardian'
  ) or not exists(select 1 from public.roles r where r.key=p_role_key)
    or coalesce(p_request_id,'') !~ '^[0-9a-f-]{36}$'
    or p_idempotency_key is null or length(p_idempotency_key)<16 or length(p_idempotency_key)>200
    or p_rows is null or pg_catalog.jsonb_typeof(p_rows)<>'array'
    or pg_catalog.jsonb_array_length(p_rows)<1 or pg_catalog.jsonb_array_length(p_rows)>20 then
    raise exception using errcode='22023',message='invalid_platform_user_import_validation';
  end if;
  if not exists(select 1 from public.institutions i where i.id=p_institution_id and i.status='active') then
    raise exception using errcode='P0002',message='active_institution_not_found';
  end if;

  v_claim:=private.platform_idempotency_claim(
    p_actor_id,p_idempotency_key,'platform.user_import.validation',
    pg_catalog.jsonb_build_object('institution_id',p_institution_id,'role_key',p_role_key,
      'rows_hash',md5(p_rows::text))
  );
  if coalesce((v_claim->>'claimed')::boolean,false)=false then
    return v_claim->'result';
  end if;

  for v_row in select value from pg_catalog.jsonb_array_elements(p_rows)
  loop
    v_row_number_text:=v_row->>'row_number';
    if coalesce(v_row_number_text,'') !~ '^[0-9]{2,6}$' then
      raise exception using errcode='22023',message='invalid_platform_user_import_row_number';
    end if;
    v_row_number:=v_row_number_text::integer;
    v_status:=v_row->>'status';
    if coalesce(v_status,'') not in ('ready','error') then
      raise exception using errcode='22023',message='invalid_platform_user_import_row_status';
    end if;
    if v_status='ready' then v_ready:=v_ready+1; else v_errors:=v_errors+1; end if;
    perform private.platform_audit_append(
      'platform.user_import.row.validation','user_import_row',p_request_id||':'||v_row_number,
      p_institution_id,'CSV validation preview',p_request_id,
      case when v_status='ready' then 'success' else 'rejected' end,
      pg_catalog.jsonb_build_object(
        'row_number',v_row_number,'email_hash',md5(lower(coalesce(v_row->>'email',''))),
        'role_key',p_role_key,'status',v_status,'detail',left(coalesce(v_row->>'detail',''),1000)
      )
    );
  end loop;
  v_result:=pg_catalog.jsonb_build_object('recorded_rows',pg_catalog.jsonb_array_length(p_rows),
    'ready_rows',v_ready,'error_rows',v_errors,'request_id',p_request_id);
  perform private.platform_idempotency_complete(p_actor_id,p_idempotency_key,v_result);
  return v_result;
end;
$$;

revoke all on function public.platform_user_import_validation_audit(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_user_import_validation_audit(uuid,uuid,text,text,text,jsonb) to service_role;

-- Superadmin resource links and private file uploads in an active classroom workspace.
-- The global identity is stored directly; no institutional membership is fabricated.
alter table public.classroom_assignment_resources
  add column if not exists created_by_user_id uuid references auth.users(id) on delete set null,
  add column if not exists superadmin_reason text,
  add column if not exists superadmin_request_id text;

alter table public.classroom_assignment_resources
  alter column created_by_membership_id drop not null;

alter table public.classroom_assignment_resources
  drop constraint if exists classroom_assignment_resource_creator_identity_check;
alter table public.classroom_assignment_resources
  add constraint classroom_assignment_resource_creator_identity_check
  check ((created_by_membership_id is not null) <> (created_by_user_id is not null));

create or replace function private.can_upload_classroom_assignment_resource(p_bucket_id text,p_object_path text)
returns boolean language sql stable security definer set search_path=''
as $function$
 select exists(
  select 1 from public.classroom_assignment_resources r
  where r.bucket_id=p_bucket_id and r.object_path=p_object_path and r.kind='file'
    and r.status='pending' and r.expires_at>now()
    and (
      (r.created_by_membership_id is not null and exists(
        select 1 from public.memberships m
        where m.id=r.created_by_membership_id and m.institution_id=r.institution_id
          and m.user_id=(select auth.uid()) and m.status='active'
      ))
      or (r.created_by_user_id=(select auth.uid())
        and private.has_active_superadmin_workspace(r.institution_id))
    )
    and private.can_access_classroom(r.classroom_id,r.institution_id,'classroom.manage')
 );
$function$;

drop function if exists public.add_classroom_assignment_link(uuid,text,text);
drop function if exists public.create_classroom_assignment_resource_upload(uuid,text,text,bigint);
drop function if exists public.finalize_classroom_assignment_resource_upload(uuid);
drop function if exists private.add_classroom_assignment_link_impl(uuid,text,text);
drop function if exists private.create_classroom_assignment_resource_upload_impl(uuid,text,text,bigint);
drop function if exists private.finalize_classroom_assignment_resource_upload_impl(uuid);

create function private.add_classroom_assignment_link_impl(
 p_assignment_id uuid,p_title text,p_url text,p_reason text default null,p_request_id text default null
) returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_institution_id uuid; v_classroom_id uuid; v_membership_id uuid; v_id uuid; v_user_id uuid:=(select auth.uid());
 v_superadmin boolean;
begin
 if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_title is null or length(btrim(p_title)) not between 1 and 180
   or p_url is null or length(p_url)>2048 or p_url !~ '^https://[^[:space:]]+$' then
  raise exception 'Invalid resource title or URL' using errcode='22023';
 end if;
 select a.institution_id,a.classroom_id into v_institution_id,v_classroom_id
 from public.assignments a where a.id=p_assignment_id;
 if v_institution_id is null or not private.can_access_classroom(v_classroom_id,v_institution_id,'classroom.manage') then
  raise exception 'Assignment management not permitted' using errcode='42501';
 end if;
 v_superadmin:=private.has_active_superadmin_workspace(v_institution_id);
 if v_superadmin and (
   length(btrim(coalesce(p_reason,''))) not between 12 and 1000
   or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,110}$'
 ) then raise exception 'Superadmin resource changes require audit reason and request id' using errcode='22023'; end if;
 if not v_superadmin then
  select m.id into v_membership_id from public.memberships m
  where m.user_id=v_user_id and m.institution_id=v_institution_id and m.status='active' limit 1;
  if v_membership_id is null then raise exception 'Active membership required' using errcode='42501'; end if;
 end if;
 insert into public.classroom_assignment_resources(
  institution_id,classroom_id,assignment_id,created_by_membership_id,created_by_user_id,
  kind,title,url,superadmin_reason,superadmin_request_id
 ) values(
  v_institution_id,v_classroom_id,p_assignment_id,v_membership_id,
  case when v_superadmin then v_user_id else null end,
  'link',btrim(p_title),btrim(p_url),
  case when v_superadmin then btrim(p_reason) else null end,
  case when v_superadmin then p_request_id else null end
 ) returning id into v_id;
 if v_superadmin then
  perform private.platform_audit_append('platform.superadmin.classroom.assignment_resource.link.create',
   'classroom_assignment_resource',v_id::text,v_institution_id,btrim(p_reason),p_request_id,'success',
   jsonb_build_object('actor_user_id',v_user_id,'classroom_id',v_classroom_id,'assignment_id',p_assignment_id));
 end if;
 return v_id;
end;
$function$;

create function private.create_classroom_assignment_resource_upload_impl(
 p_assignment_id uuid,p_original_filename text,p_mime_type text,p_byte_size bigint,
 p_reason text default null,p_request_id text default null
) returns table(resource_id uuid,object_path text)
language plpgsql security definer set search_path=''
as $function$
declare
 v_institution_id uuid; v_classroom_id uuid; v_membership_id uuid; v_extension text;
 v_id uuid:=gen_random_uuid(); v_path text; v_user_id uuid:=(select auth.uid()); v_superadmin boolean;
begin
 if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_original_filename is null or length(btrim(p_original_filename)) not between 1 and 180
  or position('/' in p_original_filename)>0 or position(chr(92) in p_original_filename)>0
  or p_original_filename ~ '[[:cntrl:]]' then raise exception 'Invalid file name' using errcode='22023'; end if;
 if p_byte_size is null or p_byte_size<1 or p_byte_size>10485760 then raise exception 'File must be at most 10 MB' using errcode='22023'; end if;
 v_extension:=case p_mime_type
  when 'application/pdf' then 'pdf' when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
  when 'text/plain' then 'txt'
  when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'docx'
  when 'application/vnd.openxmlformats-officedocument.presentationml.presentation' then 'pptx'
  when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'xlsx'
  else null end;
 if v_extension is null then raise exception 'File type not allowed' using errcode='22023'; end if;
 select a.institution_id,a.classroom_id into v_institution_id,v_classroom_id
 from public.assignments a where a.id=p_assignment_id;
 if v_institution_id is null or not private.can_access_classroom(v_classroom_id,v_institution_id,'classroom.manage') then
  raise exception 'Assignment management not permitted' using errcode='42501'; end if;
 v_superadmin:=private.has_active_superadmin_workspace(v_institution_id);
 if v_superadmin and (
   length(btrim(coalesce(p_reason,''))) not between 12 and 1000
   or p_request_id is null or p_request_id !~ '^[A-Za-z0-9._:-]{12,110}$'
 ) then raise exception 'Superadmin resource changes require audit reason and request id' using errcode='22023'; end if;
 if not v_superadmin then
  select m.id into v_membership_id from public.memberships m
  where m.user_id=v_user_id and m.institution_id=v_institution_id and m.status='active' limit 1;
  if v_membership_id is null then raise exception 'Active membership required' using errcode='42501'; end if;
 end if;
 v_path:=format('institutions/%s/classrooms/%s/assignments/%s/resources/%s.%s',
  v_institution_id,v_classroom_id,p_assignment_id,v_id,v_extension);
 insert into public.classroom_assignment_resources(
  id,institution_id,classroom_id,assignment_id,created_by_membership_id,created_by_user_id,
  kind,title,bucket_id,object_path,original_filename,mime_type,byte_size,status,expires_at,
  superadmin_reason,superadmin_request_id
 ) values(
  v_id,v_institution_id,v_classroom_id,p_assignment_id,v_membership_id,
  case when v_superadmin then v_user_id else null end,
  'file',btrim(p_original_filename),'classroom-files',v_path,btrim(p_original_filename),
  p_mime_type,p_byte_size,'pending',now()+interval '1 hour',
  case when v_superadmin then btrim(p_reason) else null end,
  case when v_superadmin then p_request_id else null end
 );
 if v_superadmin then
  perform private.platform_audit_append('platform.superadmin.classroom.assignment_resource.upload_intent',
   'classroom_assignment_resource',v_id::text,v_institution_id,btrim(p_reason),p_request_id,'success',
   jsonb_build_object('actor_user_id',v_user_id,'classroom_id',v_classroom_id,'assignment_id',p_assignment_id,
    'mime_type',p_mime_type,'byte_size',p_byte_size));
 end if;
 return query select v_id,v_path;
end;
$function$;

create function private.finalize_classroom_assignment_resource_upload_impl(
 p_resource_id uuid,p_reason text default null,p_request_id text default null
) returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_resource public.classroom_assignment_resources%rowtype; v_size bigint; v_mime text;
 v_user_id uuid:=(select auth.uid()); v_updated integer; v_superadmin boolean;
begin
 if v_user_id is null then raise exception 'Authentication required' using errcode='28000'; end if;
 select r.* into v_resource from public.classroom_assignment_resources r
 where r.id=p_resource_id and r.kind='file' and r.status='pending' and r.expires_at>now()
  and ((r.created_by_user_id=v_user_id and private.has_active_superadmin_workspace(r.institution_id))
   or exists(select 1 from public.memberships m
    where m.id=r.created_by_membership_id and m.institution_id=r.institution_id
      and m.user_id=v_user_id and m.status='active'))
 for update of r;
 if not found then raise exception 'Upload intent not found or expired' using errcode='42501'; end if;
 v_superadmin:=v_resource.created_by_user_id is not null;
 if not private.can_access_classroom(v_resource.classroom_id,v_resource.institution_id,'classroom.manage') then
  raise exception 'Assignment management permission is no longer active' using errcode='42501'; end if;
 if v_superadmin and (
   p_reason is distinct from v_resource.superadmin_reason
   or p_request_id is distinct from v_resource.superadmin_request_id
 ) then raise exception 'Superadmin upload audit context mismatch' using errcode='22023'; end if;
 select nullif(o.metadata->>'size','')::bigint,lower(coalesce(o.metadata->>'mimetype',o.metadata->>'contentType'))
 into v_size,v_mime from storage.objects o
 where o.bucket_id=v_resource.bucket_id and o.name=v_resource.object_path;
 if not found or v_size is null or v_mime is null or v_size<>v_resource.byte_size or v_mime<>v_resource.mime_type then
  raise exception 'Uploaded object metadata mismatch' using errcode='23514'; end if;
 update public.classroom_assignment_resources set status='ready',expires_at=null where id=p_resource_id;
 get diagnostics v_updated=row_count;
 if v_updated<>1 then raise exception 'Resource could not be finalized' using errcode='23514'; end if;
 if v_superadmin then
  perform private.platform_audit_append('platform.superadmin.classroom.assignment_resource.upload_finalize',
   'classroom_assignment_resource',p_resource_id::text,v_resource.institution_id,
   v_resource.superadmin_reason,v_resource.superadmin_request_id||'-finalize','success',
   jsonb_build_object('actor_user_id',v_user_id,'assignment_id',v_resource.assignment_id,
    'mime_type',v_resource.mime_type,'byte_size',v_resource.byte_size));
 end if;
 return p_resource_id;
end;
$function$;

create function public.add_classroom_assignment_link(
 p_assignment_id uuid,p_title text,p_url text,p_reason text default null,p_request_id text default null
) returns uuid language sql security invoker set search_path=''
as $function$ select private.add_classroom_assignment_link_impl(p_assignment_id,p_title,p_url,p_reason,p_request_id); $function$;

create function public.create_classroom_assignment_resource_upload(
 p_assignment_id uuid,p_original_filename text,p_mime_type text,p_byte_size bigint,
 p_reason text default null,p_request_id text default null
) returns table(resource_id uuid,object_path text) language sql security invoker set search_path=''
as $function$ select * from private.create_classroom_assignment_resource_upload_impl(
 p_assignment_id,p_original_filename,p_mime_type,p_byte_size,p_reason,p_request_id); $function$;

create function public.finalize_classroom_assignment_resource_upload(
 p_resource_id uuid,p_reason text default null,p_request_id text default null
) returns uuid language sql security invoker set search_path=''
as $function$ select private.finalize_classroom_assignment_resource_upload_impl(p_resource_id,p_reason,p_request_id); $function$;

revoke all on function private.add_classroom_assignment_link_impl(uuid,text,text,text,text) from public,anon;
revoke all on function private.create_classroom_assignment_resource_upload_impl(uuid,text,text,bigint,text,text) from public,anon;
revoke all on function private.finalize_classroom_assignment_resource_upload_impl(uuid,text,text) from public,anon;
grant execute on function private.add_classroom_assignment_link_impl(uuid,text,text,text,text) to authenticated;
grant execute on function private.create_classroom_assignment_resource_upload_impl(uuid,text,text,bigint,text,text) to authenticated;
grant execute on function private.finalize_classroom_assignment_resource_upload_impl(uuid,text,text) to authenticated;
revoke all on function public.add_classroom_assignment_link(uuid,text,text,text,text) from public,anon;
revoke all on function public.create_classroom_assignment_resource_upload(uuid,text,text,bigint,text,text) from public,anon;
revoke all on function public.finalize_classroom_assignment_resource_upload(uuid,text,text) from public,anon;
grant execute on function public.add_classroom_assignment_link(uuid,text,text,text,text) to authenticated;
grant execute on function public.create_classroom_assignment_resource_upload(uuid,text,text,bigint,text,text) to authenticated;
grant execute on function public.finalize_classroom_assignment_resource_upload(uuid,text,text) to authenticated;

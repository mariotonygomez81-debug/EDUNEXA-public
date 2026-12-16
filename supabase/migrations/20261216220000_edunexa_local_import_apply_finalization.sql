-- EDUNEXA local import: explicit completion gate after all applicable datasets are applied.
-- Repository-only migration. Do not apply without separate explicit authorization.

create or replace function public.edunexa_local_import_finalize_apply(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_batch public.edunexa_local_import_batches%rowtype;
  v_expected integer;
  v_actual integer;
  v_applied integer;
  v_reference_only integer;
begin
  if coalesce(auth.role(),'')<>'service_role'
    or coalesce(current_setting('edunexa.local_import_guard',true),'')<>'enabled' then
    raise exception using errcode='42501',message='local_import_guard_required';
  end if;
  if p_batch_id is null then
    raise exception using errcode='22023',message='batch_id_required';
  end if;

  select * into v_batch from public.edunexa_local_import_batches
    where id=p_batch_id and status in ('staged','applying','completed')
    for update;
  if not found then
    raise exception using errcode='P0002',message='local_import_batch_not_finalizable';
  end if;
  if v_batch.status='completed' then
    return jsonb_build_object('ok',true,'batch_id',p_batch_id,'status','completed',
      'applied_rows',v_batch.applied_rows,'idempotent',true);
  end if;
  if v_batch.contract_version is distinct from '1.1'
    or v_batch.package_manifest is null
    or jsonb_typeof(v_batch.package_manifest->'datasets') is distinct from 'array'
    or jsonb_array_length(v_batch.package_manifest->'datasets')<>14 then
    raise exception using errcode='22023',message='local_import_manifest_required_for_completion';
  end if;

  select coalesce(sum((d->>'row_count')::integer),0)::integer
    into v_expected
    from jsonb_array_elements(v_batch.package_manifest->'datasets') d;
  select count(*)::integer into v_actual
    from public.edunexa_local_import_stage_rows s where s.batch_id=p_batch_id;
  if v_actual<>v_expected or v_actual<>v_batch.total_rows then
    raise exception using errcode='22023',message='local_import_staged_row_count_changed';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_batch.package_manifest->'datasets') d
    left join lateral (
      select count(*)::integer as row_count
      from public.edunexa_local_import_stage_rows s
      where s.batch_id=p_batch_id and s.dataset=d->>'dataset'
    ) actual on true
    where actual.row_count<>(d->>'row_count')::integer
  ) or exists (
    select 1 from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id
      and not exists(select 1 from jsonb_array_elements(v_batch.package_manifest->'datasets') d
        where d->>'dataset'=s.dataset)
  ) then
    raise exception using errcode='22023',message='local_import_dataset_manifest_mismatch';
  end if;

  -- personas_resumen is explicitly reference-only: validated and sealed, never applied.
  if exists (
    select 1 from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset<>'personas_resumen' and s.state<>'applied'
  ) then
    raise exception using errcode='55000',message='local_import_has_unresolved_rows';
  end if;
  if exists (
    select 1 from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset='personas_resumen' and s.state<>'pending'
  ) then
    raise exception using errcode='55000',message='reference_only_dataset_state_invalid';
  end if;

  select count(*)::integer into v_applied
    from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset<>'personas_resumen' and s.state='applied';
  select count(*)::integer into v_reference_only
    from public.edunexa_local_import_stage_rows s
    where s.batch_id=p_batch_id and s.dataset='personas_resumen';

  update public.edunexa_local_import_batches
    set status='completed',applied_rows=v_applied,updated_at=now(),last_error=null
    where id=p_batch_id;

  return jsonb_build_object('ok',true,'batch_id',p_batch_id,'status','completed',
    'applied_rows',v_applied,'reference_only_rows',v_reference_only,
    'total_staged_rows',v_actual);
end;
$function$;

revoke all on function public.edunexa_local_import_finalize_apply(uuid)
  from public,anon,authenticated;
grant execute on function public.edunexa_local_import_finalize_apply(uuid)
  to service_role;

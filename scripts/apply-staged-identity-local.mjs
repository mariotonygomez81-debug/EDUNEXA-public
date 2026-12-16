#!/usr/bin/env node
/**
 * Continúa las fases dependientes de una identidad institucional real.
 * Auth se provisiona aparte; este ejecutor no crea Auth ni envía correo.
 */
import { createClient } from "@supabase/supabase-js";
import { assertLocalSupabaseTarget } from "./lib/assert-local-supabase-target.mjs";

const DATASETS=["personal_institucional","tutores","vinculos_tutor_alumno","asignaciones_personal_propuesta"];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=(m)=>{throw new Error(m);};

async function runDataset(client,batchId,actorId,approvalReason,dataset,retryDeferred,retryFailed,reports){
  let cursor=0,processed=100,guard=0;
  while(processed>0){
    const {data,error}=await client.rpc("edunexa_local_import_apply_identity_dataset",{
      p_batch_id:batchId,p_dataset:dataset,p_actor_membership_id:actorId,p_approval_reason:approvalReason,
      p_limit:100,p_after_row_id:cursor,p_retry_deferred:retryDeferred,p_retry_failed:retryFailed,
    });
    if(error)fail("Etapa "+dataset+" detenida: "+error.message);
    processed=Number(data?.processed)||0;
    cursor=Number(data?.last_processed_id)||cursor;
    if(processed)reports.push({...data,retry_pass:retryDeferred?"deferred":retryFailed?"failed":"initial"});
    if(++guard>1000)fail("Se superó el límite de lotes de "+dataset+".");
  }
}

async function main(){
  if(process.env.EDUNEXA_LOCAL_IMPORT_ENABLED!=="true")fail("Ejecutor deshabilitado: falta EDUNEXA_LOCAL_IMPORT_ENABLED=true.");
  const {url}=assertLocalSupabaseTarget(process.env.EDUNEXA_LOCAL_SUPABASE_URL);
  const key=process.env.EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  const batchId=process.argv[2];
  const retryFailed=process.argv.includes("--retry-failed");
  const actorId=process.env.EDUNEXA_LOCAL_IMPORT_ACTOR_MEMBERSHIP_ID;
  const approvalReason=(process.env.EDUNEXA_LOCAL_IMPORT_APPROVAL_REASON||"").trim();
  if(!key||!UUID.test(batchId||"")||!UUID.test(actorId||"")||approvalReason.length<12||approvalReason.length>500||process.argv.slice(3).some(arg=>arg!=="--retry-failed"))
    fail("Uso: node scripts/apply-staged-identity-local.mjs <batch-uuid> [--retry-failed]; requiere actor membership UUID real y EDUNEXA_LOCAL_IMPORT_APPROVAL_REASON (12-500 caracteres).");

  const client=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
  const {data:batch,error:batchError}=await client.rpc("edunexa_local_import_batch_progress",{p_batch_id:batchId});
  if(batchError||!batch||!["staged","applying"].includes(batch.status))
    fail("El lote no existe o no está preparado en la base local.");

  const reports=[];
  let cursor=0,processed=100,guard=0;
  while(processed>0){
    const {data,error}=await client.rpc("edunexa_local_import_apply_enrollments",{
      p_batch_id:batchId,p_actor_membership_id:actorId,p_approval_reason:approvalReason,p_limit:100,
      p_after_row_id:cursor,p_retry_deferred:true,p_retry_failed:false,
    });
    if(error)fail("Etapa de matrículas detenida: "+error.message);
    processed=Number(data?.processed)||0;
    cursor=Number(data?.last_processed_id)||cursor;
    if(processed)reports.push({...data,retry_pass:"audited_enrollment"});
    if(++guard>1000)fail("Se superó el límite de lotes de matrículas.");
  }

  for(const dataset of DATASETS)await runDataset(client,batchId,actorId,approvalReason,dataset,false,false,reports);
  // Retry only deferred dependencies after every upstream identity/relationship stage had a pass.
  for(const dataset of DATASETS)await runDataset(client,batchId,actorId,approvalReason,dataset,true,false,reports);
  if(retryFailed){
    let enrollmentCursor=0,enrollmentProcessed=100,enrollmentGuard=0;
    while(enrollmentProcessed>0){
      const {data,error}=await client.rpc("edunexa_local_import_apply_enrollments",{
        p_batch_id:batchId,p_actor_membership_id:actorId,p_approval_reason:approvalReason,p_limit:100,
        p_after_row_id:enrollmentCursor,p_retry_deferred:false,p_retry_failed:true,
      });
      if(error)fail("Reintento de matrículas fallidas detenido: "+error.message);
      enrollmentProcessed=Number(data?.processed)||0;
      enrollmentCursor=Number(data?.last_processed_id)||enrollmentCursor;
      if(enrollmentProcessed)reports.push({...data,retry_pass:"failed"});
      if(++enrollmentGuard>1000)fail("Se superó el límite de reintentos fallidos de matrículas.");
    }
    for(const dataset of DATASETS)await runDataset(client,batchId,actorId,approvalReason,dataset,false,true,reports);
  }

  const {data:progress,error}=await client.rpc("edunexa_local_import_batch_progress",{p_batch_id:batchId});
  if(error)fail("No se pudo consultar el progreso final: "+error.message);
  const unresolved=(progress?.datasets??[]).filter(item=>
    item.dataset!=="personas_resumen" &&
    (Number(item.pending)+Number(item.deferred)+Number(item.failed)>0)
  );
  let completion={completed:false,reason:"Hay filas aplicables pendientes, diferidas o fallidas.",unresolved};
  if(unresolved.length===0){
    const {data:finalized,error:finalizeError}=await client.rpc("edunexa_local_import_finalize_apply",{p_batch_id:batchId});
    if(finalizeError)fail("No se pudo cerrar el lote aplicado: "+finalizeError.message);
    completion=finalized;
  }
  process.stdout.write(JSON.stringify({
    mode:"local_audited_identity_apply",batch_id:batchId,
    actor_membership_id:actorId,
    approval_reason_recorded:true,
    auth_users_created:0,emails_sent:0,
    memberships_and_guardians:"solo con actor activo y permiso memberships.manage",
    enrollments:"solo con actor activo y permiso students.manage; se registran enrollment_events",
    tutor_student_links:"solo con mappings de alumno y tutor existentes",
    staff_assignments:"solo con membership/rol y estructura académica coincidentes",
    reports,progress,completion,
    note:"No se crean identidades Auth; se requiere ejecutar antes el provisionador Auth local con mapeos del mismo lote. Los casos ambiguos quedan diferidos o fallidos; el lote solo se marca completed cuando todas las filas operativas están aplicadas.",
  },null,2)+"\n");
}
main().catch(e=>{process.stderr.write((e instanceof Error?e.message:"Aplicación local detenida.")+"\n");process.exitCode=1;});

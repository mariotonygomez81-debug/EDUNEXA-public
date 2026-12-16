#!/usr/bin/env node
/**
 * Applies only academic structure, grading periods, student records and initial enrollments.
 * Local Supabase only. Auth, memberships, guardians, links and staff assignments are excluded.
 */
import { createClient } from "@supabase/supabase-js";
import { assertLocalSupabaseTarget } from "./lib/assert-local-supabase-target.mjs";

const DATASETS=[
  "ciclos_lectivos","sedes","niveles","cursos","materias","divisiones",
  "materias_por_curso","periodos_calificacion_propuesta","alumnos",
];
const fail=(message)=>{throw new Error(message);};
async function main(){
  if(process.env.EDUNEXA_LOCAL_IMPORT_ENABLED!=="true")fail("Ejecutor deshabilitado: falta EDUNEXA_LOCAL_IMPORT_ENABLED=true.");
  const {url}=assertLocalSupabaseTarget(process.env.EDUNEXA_LOCAL_SUPABASE_URL);
  const key=process.env.EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  const batchId=process.argv[2];
  const retryFailed=process.argv.includes("--retry-failed");
  if(!key||!batchId||process.argv.slice(3).some(arg=>arg!=="--retry-failed")||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batchId)){
    fail("Uso: node scripts/apply-staged-academic-local.mjs <batch-uuid> [--retry-failed] (con clave service-role LOCAL).");
  }
  const client=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
  const reports=[];
  for(const dataset of DATASETS){
    let pending=true,guard=0,cursor=0;
    while(pending){
      const {data,error}=await client.rpc("edunexa_local_import_apply_dataset",{
        p_batch_id:batchId,p_dataset:dataset,p_limit:100,
        p_retry_failed:false,p_retry_deferred:false,p_after_row_id:cursor,
      });
      if(error)fail("Aplicación detenida en "+dataset+": "+error.message);
      reports.push(data);
      cursor=Number(data?.last_processed_id)||cursor;
      pending=Number(data?.pending_remaining)>0;
      guard++;
      if(guard>1000)fail("Se superó el límite de lotes para "+dataset+".");
      if(Number(data?.processed)===0&&pending)fail("El conjunto "+dataset+" no avanzó aunque quedan filas pendientes.");
    }
  }
  // One explicit retry pass after all academic dependencies have been processed.
  for(const dataset of DATASETS){
    let cursor=0,processed=100,guard=0;
    while(processed===100){
      const {data,error}=await client.rpc("edunexa_local_import_apply_dataset",{
        p_batch_id:batchId,p_dataset:dataset,p_limit:100,
        p_retry_failed:false,p_retry_deferred:true,p_after_row_id:cursor,
      });
      if(error)fail("Reintento de dependencias detenido en "+dataset+": "+error.message);
      processed=Number(data?.processed)||0;
      cursor=Number(data?.last_processed_id)||cursor;
      if(processed>0)reports.push({...data,retry_pass:"deferred"});
      if(++guard>1000)fail("Se superó el límite de reintentos para "+dataset+".");
    }
  }
  if(retryFailed){
    for(const dataset of DATASETS){
      let cursor=0,processed=100,guard=0;
      while(processed===100){
        const {data,error}=await client.rpc("edunexa_local_import_apply_dataset",{
          p_batch_id:batchId,p_dataset:dataset,p_limit:100,
          p_retry_failed:true,p_retry_deferred:false,p_after_row_id:cursor,
        });
        if(error)fail("Reintento de errores detenido en "+dataset+": "+error.message);
        processed=Number(data?.processed)||0;
        cursor=Number(data?.last_processed_id)||cursor;
        if(processed>0)reports.push({...data,retry_pass:"failed"});
        if(++guard>1000)fail("Se superó el límite de reintentos fallidos para "+dataset+".");
      }
    }
  }
  const {data:progress,error}=await client.rpc("edunexa_local_import_batch_progress",{p_batch_id:batchId});
  if(error)fail("No se pudo consultar el progreso final: "+error.message);
  process.stdout.write(JSON.stringify({
    mode:"local_academic_apply",
    batch_id:batchId,
    datasets:DATASETS,
    auth_users_created:0,
    memberships_created:0,
    guardians_created:0,
    tutor_student_links_created:0,
    staff_assignments_created:0,
    emails_sent:0,
    reports,
    progress,
    note:"Se aplican conjuntos académicos y legajos. No se crean matrículas nuevas en esta fase porque el historial exige un actor membership institucional real; quedan diferidas para la fase auditada. No se realizan transferencias.",
  },null,2)+"\n");
}
main().catch(error=>{process.stderr.write((error instanceof Error?error.message:"Aplicación local detenida.")+"\n");process.exitCode=1;});

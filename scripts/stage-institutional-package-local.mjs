#!/usr/bin/env node
/**
 * Etapa segura de recepción: valida y guarda las 14 fuentes en el journal local.
 * NO aplica registros académicos/alumnos y NO toca Auth, memberships ni relaciones.
 * Requiere aplicar manualmente la migración local edunexa_local_import_staging_journal.
 */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { promisify } from "node:util";
import { execFile as execFileCallback } from "node:child_process";
import { assertLocalSupabaseTarget } from "./lib/assert-local-supabase-target.mjs";
import { DATASETS, validateDatasetCsv } from "./lib/institutional-import-contract.mjs";
import { validateInstitutionalPackage } from "./lib/institutional-import-preflight.mjs";

const execFile = promisify(execFileCallback);
const fail = (message) => { throw new Error(message); };
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function batchUuid(institutionId, packageHash) {
  const bytes = createHash("sha256").update(institutionId + ":" + packageHash).digest().subarray(0,16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20);
}
async function main(){
  if(process.env.EDUNEXA_LOCAL_IMPORT_ENABLED!=="true") fail("Ejecutor deshabilitado: falta EDUNEXA_LOCAL_IMPORT_ENABLED=true.");
  const {url:target}=assertLocalSupabaseTarget(process.env.EDUNEXA_LOCAL_SUPABASE_URL);
  const serviceKey=process.env.EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  const institutionId=process.env.EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID;
  if(!serviceKey||!institutionId||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(institutionId)){
    fail("Se requiere clave service-role local e ID UUID de una única institución.");
  }
  const archive=process.argv[2];
  if(!archive||process.argv.length!==3) fail("Uso: node scripts/stage-institutional-package-local.mjs paquete.zip");
  const stat=await fs.lstat(archive);
  if(stat.isSymbolicLink()||!stat.isFile()||stat.size>20*1024*1024) fail("ZIP inválido, symlink o superior a 20 MB.");
  const zip=await execFile("unzip",["-Z1",archive],{maxBuffer:2*1024*1024});
  const entries=zip.stdout.split(/\r?\n/).filter(Boolean);
  if(entries.some(n=>n.startsWith("/")||n.includes("\\")||n.split("/").includes("..")||/^[A-Za-z]:/.test(n))) fail("ZIP contiene rutas inseguras.");
  const expected=DATASETS.map(d=>d.file);
  for(const name of expected) if(entries.filter(e=>e===name).length!==1) fail("Se requiere exactamente un archivo "+name+".");
  if(entries.some(e=>!expected.includes(e))) fail("El ZIP contiene archivos no previstos; no se procesan entradas adicionales.");
  const packageHash=sha256(await fs.readFile(archive));
  const batchId=batchUuid(institutionId,packageHash);
  const client=createClient(target,serviceKey,{auth:{autoRefreshToken:false,persistSession:false}});
  const manifest=[];
  // Validar los 14 CSV completos antes de iniciar cualquier llamada de escritura al journal.
  const validated=[];
  for(const spec of DATASETS){
    const result=await execFile("unzip",["-p",archive,spec.file],{maxBuffer:20*1024*1024});
    const rows=validateDatasetCsv(result.stdout,spec);
    validated.push({spec,rows});
  }
  const preflight=validateInstitutionalPackage(datasetRows);\n  const packageManifest={contract_version:"1.1",executor_version:"1.0.0",package_sha256:packageHash,datasets:manifestEntries,total_rows:preflight.rows};\n  const {error:manifestError}=await client.rpc("edunexa_local_import_set_manifest",{p_batch_id:batchId,p_institution_id:institutionId,p_package_sha256:packageHash,p_process_version:"1.0.0",p_contract_version:"1.1",p_manifest:packageManifest});\n  if(manifestError) fail("No se pudo registrar el manifiesto antes del staging: "+manifestError.message);\n  for(const {spec,rows} of validated){
    for(let offset=0;offset<rows.length;offset+=100){
      const chunk=rows.slice(offset,offset+100);
      const {data,error}=await client.rpc("edunexa_local_import_stage_batch",{
        p_batch_id:batchId,p_institution_id:institutionId,p_package_sha256:packageHash,
        p_process_version:"1.0.0",p_dataset:spec.name,
        p_rows:chunk,
      });
      if(error) fail("No se pudo guardar etapa "+spec.name+"; se conserva lo ya registrado para reanudar: "+error.message);
      manifest.push({dataset:spec.name,received:chunk.length,result:data});
    }
  }
  const {data:finalized,error:finalizeError}=await client.rpc("edunexa_local_import_finalize_staging",{p_batch_id:batchId});
  if(finalizeError) fail("No se pudo cerrar la etapa de staging; el lote permanece reanudable: "+finalizeError.message);
  const {data:progress,error}=await client.rpc("edunexa_local_import_batch_progress",{p_batch_id:batchId});
  if(error) fail("Las filas se guardaron, pero no se pudo leer el progreso: "+error.message);
  process.stdout.write(JSON.stringify({
    mode:"local_staging_only",destination:"127.0.0.1:54321",batch_id:batchId,
    package_sha256:packageHash,institution_id:institutionId,preflight,package_manifest:packageManifest,
    target_rows_applied:0,auth_users_created:0,memberships_created:0,
    relationships_created:0,emails_sent:0,manifest,finalized,progress,
    next_step:"La carga quedó en staging. No se aplicaron filas a tablas institucionales.",
  },null,2)+"\n");
}
main().catch(error=>{process.stderr.write((error instanceof Error?error.message:"Importación local detenida.")+"\n");process.exitCode=1;});

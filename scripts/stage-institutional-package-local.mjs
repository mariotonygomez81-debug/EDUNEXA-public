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

const execFile = promisify(execFileCallback);
const DATASETS = [
  ["ciclos_lectivos.csv","ciclos_lectivos","academic_year"],
  ["sedes.csv","sedes","campus_code"],
  ["niveles.csv","niveles","level_code"],
  ["cursos.csv","cursos","course_code"],
  ["materias.csv","materias","subject_code"],
  ["divisiones.csv","divisiones",null],
  ["materias_por_curso.csv","materias_por_curso",null],
  ["periodos_calificacion_propuesta.csv","periodos_calificacion_propuesta",null],
  ["alumnos.csv","alumnos","external_id"],
  ["personal_institucional.csv","personal_institucional","external_id"],
  ["tutores.csv","tutores","external_id"],
  ["vinculos_tutor_alumno.csv","vinculos_tutor_alumno",null],
  ["asignaciones_personal_propuesta.csv","asignaciones_personal_propuesta",null],
  ["personas_resumen.csv","personas_resumen","external_id"],
];
const fail = (message) => { throw new Error(message); };
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function batchUuid(institutionId, packageHash) {
  const bytes = createHash("sha256").update(institutionId + ":" + packageHash).digest().subarray(0,16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20);
}
function parseCsv(source) {
  const first=source.split(/\r?\n/,1)[0]??"";
  let quoted=false,commas=0,semicolons=0;
  for(let i=0;i<first.length;i++){
    if(first[i]==='"'){if(quoted&&first[i+1]==='"')i++;else quoted=!quoted;}
    else if(!quoted&&first[i]===",")commas++;
    else if(!quoted&&first[i]===";")semicolons++;
  }
  const delimiter=semicolons>commas?";":",";
  const rows=[]; let row=[],field="",quotedField=false;
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quotedField){
      if(ch==='"'&&source[i+1]==='"'){field+='"';i++;}
      else if(ch==='"') quotedField=false;
      else field+=ch;
    } else if(ch==='"'&&field.length===0) quotedField=true;
    else if(ch===delimiter){row.push(field);field="";}
    else if(ch==="\n"){row.push(field.replace(/\r$/,""));rows.push(row);row=[];field="";}
    else field+=ch;
  }
  if(quotedField) fail("CSV inválido: comillas sin cerrar.");
  if(field||row.length){row.push(field.replace(/\r$/,""));rows.push(row);}
  return rows.filter(r=>r.some(v=>v.trim()));
}
function rowsFromCsv(source, filename, compositeFields, singleKey) {
  const matrix=parseCsv(source);
  if(!matrix.length) fail(filename+" está vacío.");
  const headers=matrix[0].map(v=>v.trim().toLowerCase());
  if(new Set(headers).size!==headers.length) fail(filename+": encabezados duplicados.");
  const records=matrix.slice(1).map((values,index)=>{
    if(values.length>headers.length) fail(filename+": columnas excedentes en fila "+(index+2)+".");
    return Object.fromEntries(headers.map((h,i)=>[h,(values[i]??"").trim()]));
  });
  const keyFields=singleKey?[singleKey]:compositeFields;
  if(keyFields.some(k=>!headers.includes(k))) fail(filename+": faltan columnas para clave estable ("+keyFields.join(", ")+").");
  const seen=new Set();
  return records.map((record,index)=>{
    const keyParts=keyFields.map(k=>(record[k]??"").trim());
    if(filename==="asignaciones_personal_propuesta.csv"){
      if(!keyParts[0]||!keyParts[1]||!keyParts.slice(2).some(Boolean))
        fail(filename+": fila "+(index+2)+" sin identidad de personal/tipo o destino de asignación.");
    } else if(keyParts.some(part=>!part)) {
      fail(filename+": fila "+(index+2)+" sin todos los campos de su clave idempotente ("+keyFields.join(", ")+").");
    }
    const key=keyParts.join(":");
    if(seen.has(key)) fail(filename+": clave duplicada "+key+".");
    seen.add(key);
    return {key,payload:record};
  });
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
  const expected=DATASETS.map(d=>d[0]);
  for(const name of expected) if(entries.filter(e=>e===name).length!==1) fail("Se requiere exactamente un archivo "+name+".");
  if(entries.some(e=>!expected.includes(e))) fail("El ZIP contiene archivos no previstos; no se procesan entradas adicionales.");
  const packageHash=sha256(await fs.readFile(archive));
  const batchId=batchUuid(institutionId,packageHash);
  const client=createClient(target,serviceKey,{auth:{autoRefreshToken:false,persistSession:false}});
  const manifest=[];
  for(const [filename,dataset,singleKey] of DATASETS){
    const result=await execFile("unzip",["-p",archive,filename],{maxBuffer:20*1024*1024});
    const composite=dataset==="divisiones"?["course_grade_number","course_level_code","academic_year","division_code"]:
      dataset==="materias_por_curso"?["course_grade_number","course_level_code","subject_code"]:
      dataset==="periodos_calificacion_propuesta"?["academic_year","name"]:
      dataset==="vinculos_tutor_alumno"?["guardian_external_id","student_external_id"]:
      dataset==="asignaciones_personal_propuesta"?["staff_external_id","assignment_type","course_code","division_code","subject_code"]:[];
    const records=rowsFromCsv(result.stdout,filename,composite,singleKey);
    for(let offset=0;offset<records.length;offset+=100){
      const chunk=records.slice(offset,offset+100);
      const {data,error}=await client.rpc("edunexa_local_import_stage_batch",{
        p_batch_id:batchId,p_institution_id:institutionId,p_package_sha256:packageHash,
        p_process_version:"1.0.0",p_dataset:dataset,
        p_rows:chunk.map(x=>x.payload),
      });
      if(error) fail("No se pudo guardar etapa "+dataset+"; se conserva lo ya registrado para reanudar: "+error.message);
      manifest.push({dataset,received:chunk.length,result:data});
    }
  }
  const {data:finalized,error:finalizeError}=await client.rpc("edunexa_local_import_finalize_staging",{p_batch_id:batchId});
  if(finalizeError) fail("No se pudo cerrar la etapa de staging; el lote permanece reanudable: "+finalizeError.message);
  const {data:progress,error}=await client.rpc("edunexa_local_import_batch_progress",{p_batch_id:batchId});
  if(error) fail("Las filas se guardaron, pero no se pudo leer el progreso: "+error.message);
  process.stdout.write(JSON.stringify({
    mode:"local_staging_only",destination:"127.0.0.1:54321",batch_id:batchId,
    package_sha256:packageHash,institution_id:institutionId,
    target_rows_applied:0,auth_users_created:0,memberships_created:0,
    relationships_created:0,emails_sent:0,manifest,finalized,progress,
    next_step:"La carga quedó en staging. No se aplicaron filas a tablas institucionales.",
  },null,2)+"\n");
}
main().catch(error=>{process.stderr.write((error instanceof Error?error.message:"Importación local detenida.")+"\n");process.exitCode=1;});

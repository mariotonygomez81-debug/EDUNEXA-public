"use client";
import {useMemo,useState} from "react";
import {useRouter} from "next/navigation";
import {AlertCircle,CheckCircle2,FileSpreadsheet,FileUp,Loader2,ShieldCheck} from "lucide-react";
import {importInstitutionalRows} from "./actions";
type Row=Record<string,string>;
type Def={key:string;file:string;label:string;detail:string;stage:string;permission:string;required:string[];unique:string};
const defs:Def[]=[
{key:"ciclos_lectivos",file:"ciclos_lectivos.csv",label:"Ciclos lectivos",detail:"Años y fechas académicas.",stage:"1 · Base académica",permission:"institution.manage",required:["academic_year","starts_on","ends_on"],unique:"academic_year"},
{key:"sedes",file:"sedes.csv",label:"Sedes",detail:"Sedes institucionales.",stage:"1 · Base académica",permission:"institution.manage",required:["campus_code","name"],unique:"campus_code"},
{key:"niveles",file:"niveles.csv",label:"Niveles",detail:"Niveles educativos.",stage:"2 · Estructura",permission:"institution.manage",required:["level_code","name","sort_order"],unique:"level_code"},
{key:"cursos",file:"cursos.csv",label:"Cursos",detail:"Cursos asociados a niveles.",stage:"2 · Estructura",permission:"institution.manage",required:["course_code","level_code","name","grade_number"],unique:"course_code"},
{key:"materias",file:"materias.csv",label:"Materias",detail:"Catálogo de materias.",stage:"2 · Estructura",permission:"institution.manage",required:["subject_code","name"],unique:"subject_code"},
{key:"divisiones",file:"divisiones.csv",label:"Divisiones",detail:"Divisiones por curso y ciclo.",stage:"3 · Organización",permission:"institution.manage",required:["division_code","course_code","academic_year","name"],unique:"division_code"},
{key:"materias_por_curso",file:"materias_por_curso.csv",label:"Materias por curso",detail:"Carga horaria por curso.",stage:"3 · Organización",permission:"institution.manage",required:["course_code","subject_code","weekly_hours"],unique:"course_code+subject_code"},
{key:"periodos_calificacion_propuesta",file:"periodos_calificacion_propuesta.csv",label:"Trimestres",detail:"Períodos de calificación.",stage:"3 · Organización",permission:"institution.manage",required:["academic_year","name","starts_on","ends_on"],unique:"academic_year+name"},
{key:"alumnos",file:"alumnos.csv",label:"Alumnos",detail:"Legajos y matrícula en divisiones existentes.",stage:"4 · Alumnos",permission:"students.manage",required:["student_number","first_name","last_name","course_code","division_code"],unique:"student_number"},
{key:"personal_institucional",file:"personal_institucional.csv",label:"Personal",detail:"Invitaciones de docentes, preceptores, directivos y administrativos.",stage:"5 · Invitaciones",permission:"memberships.manage",required:["first_name","last_name","email","role_key"],unique:"email"},
{key:"tutores",file:"tutores.csv",label:"Tutores",detail:"Invitaciones con perfil Tutor.",stage:"5 · Invitaciones",permission:"memberships.manage",required:["first_name","last_name","email"],unique:"email"},
{key:"vinculos_tutor_alumno",file:"vinculos_tutor_alumno.csv",label:"Vínculos tutor-alumno",detail:"Quedan pendientes hasta que la cuenta esté activa y aprobada.",stage:"6 · Relaciones",permission:"students.manage",required:["guardian_external_id","student_external_id"],unique:"guardian_external_id+student_external_id"},
{key:"asignaciones_personal_propuesta",file:"asignaciones_personal_propuesta.csv",label:"Asignaciones de personal",detail:"Propuestas que requieren membresías activas.",stage:"6 · Relaciones",permission:"institution.manage",required:["staff_external_id","assignment_type"],unique:"staff_external_id+assignment_type+division_code+subject_code"},
{key:"personas_resumen",file:"personas_resumen.csv",label:"Padrón consolidado",detail:"Solo referencia; no duplica entidades.",stage:"Referencia",permission:"none",required:["external_id","tipo","first_name","last_name"],unique:"external_id"}
];
function parseCsv(s:string):Row[]{const matrix:string[][]=[];let row:string[]=[],cell="",quoted=false;for(let i=0;i<s.length;i++){const c=s[i];if(c==='"'){if(quoted&&s[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===","&&!quoted){row.push(cell);cell="";}else if((c==="\n"||c==="\r")&&!quoted){if(c==="\r"&&s[i+1]==="\n")i++;row.push(cell);if(row.some(v=>v.trim()))matrix.push(row);row=[];cell="";}else cell+=c;}row.push(cell);if(row.some(v=>v.trim()))matrix.push(row);if(!matrix.length)return[];const headers=matrix[0].map(v=>v.replace(/^\uFEFF/,"").trim());return matrix.slice(1).map(r=>Object.fromEntries(headers.map((h,i)=>[h,(r[i]??"").trim()])));}
const uniqueKey=(r:Row,key:string)=>key.split("+").map(k=>r[k]??"").join("|").toLowerCase();
export default function InstitutionalImporter({slug,permissions}:{slug:string;permissions:string[]}){
 const router=useRouter();const [files,setFiles]=useState<Record<string,{rows:Row[];name:string}>>({});const [outcomes,setOutcomes]=useState<Record<string,Awaited<ReturnType<typeof importInstitutionalRows>>>>({});const [busy,setBusy]=useState("");const [error,setError]=useState("");const [progress,setProgress]=useState<{dataset:string;completed:number;total:number;imported:number;skipped:number;deferred:number;errors:number;label:string}|null>(null);
 const permitted=useMemo(()=>new Set(permissions),[permissions]);const visible=defs.filter(d=>d.permission==="none"||permitted.has(d.permission));
 async function selectFiles(list:FileList|null){if(!list)return;const next={...files};setError("");for(const f of Array.from(list)){const d=defs.find(x=>x.file===f.name);if(!d){setError("Archivo no reconocido: "+f.name);continue;}if(f.size>2*1024*1024){setError(f.name+" supera 2 MB.");continue;}try{const rows=parseCsv(await f.text());if(!rows.length){setError(f.name+" no contiene registros.");continue;}next[d.key]={rows,name:f.name};}catch{setError("No se pudo leer "+f.name);}}setFiles(next);setOutcomes({});setProgress(null);}
 function validate(d:Def,rows:Row[]){const issues:string[]=[];const seen=new Set<string>();rows.forEach((r,i)=>{for(const k of d.required)if(!String(r[k]??"").trim())issues.push(`Fila ${i+2}: falta ${k}.`);const key=uniqueKey(r,d.unique);if(key.replaceAll("|","")){if(seen.has(key))issues.push(`Fila ${i+2}: clave duplicada (${d.unique}).`);seen.add(key);}});return issues;}
 function dependencies(d:Def){const has=(k:string)=>Boolean(files[k]);const e:string[]=[];if(d.key==="cursos"&&!has("niveles"))e.push("Primero cargá niveles.csv.");if(d.key==="divisiones"&&(!has("cursos")||!has("ciclos_lectivos")))e.push("Primero cargá cursos.csv y ciclos_lectivos.csv.");if(d.key==="materias_por_curso"&&(!has("cursos")||!has("materias")))e.push("Primero cargá cursos.csv y materias.csv.");if(d.key==="periodos_calificacion_propuesta"&&!has("ciclos_lectivos"))e.push("Primero cargá ciclos_lectivos.csv.");if(d.key==="alumnos"&&!has("divisiones"))e.push("Primero cargá divisiones.csv.");if(d.key==="vinculos_tutor_alumno"&&(!has("tutores")||!has("alumnos")))e.push("Cargá tutores.csv y alumnos.csv.");if(d.key==="vinculos_tutor_alumno"&&has("tutores")&&has("alumnos")){const tutorIds=new Set(files.tutores.rows.map(r=>r.external_id));const studentIds=new Set(files.alumnos.rows.map(r=>r.external_id));files.vinculos_tutor_alumno?.rows.forEach((r,i)=>{if(!tutorIds.has(r.guardian_external_id)||!studentIds.has(r.student_external_id))e.push("Fila "+(i+2)+": referencia externa de tutor o alumno no encontrada.");});}if(d.key==="asignaciones_personal_propuesta"&&(!has("personal_institucional")||!has("materias_por_curso")||!has("divisiones")))e.push("Cargá personal_institucional.csv, materias_por_curso.csv y divisiones.csv.");if(d.key==="asignaciones_personal_propuesta"&&has("personal_institucional")){const staffIds=new Set(files.personal_institucional.rows.map(r=>r.external_id));files.asignaciones_personal_propuesta?.rows.forEach((r,i)=>{if(!staffIds.has(r.staff_external_id))e.push("Fila "+(i+2)+": integrante externo no encontrado.");});}if(d.key==="alumnos"&&files.divisiones){const codes=new Set(files.divisiones.rows.map(r=>r.division_code));files.alumnos?.rows.forEach((r,i)=>{if(!codes.has(r.division_code))e.push(`Fila ${i+2}: división ${r.division_code} no encontrada.`);});}return e;}
 async function run(d:Def){
  const entry=files[d.key];if(!entry)return;
  const issues=[...validate(d,entry.rows),...dependencies(d)];
  if(issues.length){setError(issues.slice(0,8).join(" "));return;}
  const isInvite=["personal_institucional","tutores"].includes(d.key);
  const batchSize=isInvite?20:25;
  const total=entry.rows.length;
  const accumulated={imported:0,skipped:0,deferred:0,errors:[] as {row:number;message:string}[]};
  let processedRows=0,failedInviteRows:Row[]=[];
  setBusy(d.key);setError("");
  setProgress({dataset:d.key,completed:0,total,imported:0,skipped:0,deferred:0,errors:0,label:"Preparando importación…"});
  try{
   for(let offset=0;offset<total;offset+=batchSize){
    const batch=entry.rows.slice(offset,offset+batchSize);
    let payload=batch;
    if(d.key==="vinculos_tutor_alumno"){
     const tutors=files.tutores?.rows??[],students=files.alumnos?.rows??[];
     const tutorEmail=new Map(tutors.map(r=>[r.external_id,r.email]));
     const studentNumber=new Map(students.map(r=>[r.external_id,r.student_number]));
     payload=batch.map(r=>({...r,tutor_email:tutorEmail.get(r.guardian_external_id)??"",student_number:studentNumber.get(r.student_external_id)??""}));
    }
    if(d.key==="asignaciones_personal_propuesta"){
     const staff=files.personal_institucional?.rows??[];
     const staffEmail=new Map(staff.map(r=>[r.external_id,r.email]));
     payload=batch.map(r=>({...r,staff_email:staffEmail.get(r.staff_external_id)??""}));
    }
    setProgress({dataset:d.key,completed:processedRows,total,imported:accumulated.imported,skipped:accumulated.skipped,deferred:accumulated.deferred,errors:accumulated.errors.length,label:"Procesando "+d.label+" · lote "+(Math.floor(offset/batchSize)+1)});
    const result=await importInstitutionalRows(slug,d.key,payload);
    accumulated.imported+=result.imported;
    accumulated.skipped+=result.skipped;
    accumulated.deferred+=result.deferred;
    accumulated.errors.push(...result.errors.map(e=>({...e,row:e.row>0?e.row+offset:e.row})));
    if(!result.ok&&result.errors.length===0)accumulated.errors.push({row:0,message:result.message});
    if(isInvite){
     const failedIndexes=new Set(result.errors.filter(e=>e.row>0).map(e=>e.row-2));
     batch.forEach((row,index)=>{if(failedIndexes.has(index))failedInviteRows.push(row);});
     if(result.errors.some(e=>e.row===0))failedInviteRows.push(...batch);
    }
    processedRows+=batch.length;
    setProgress({dataset:d.key,completed:processedRows,total,imported:accumulated.imported,skipped:accumulated.skipped,deferred:accumulated.deferred,errors:accumulated.errors.length,label:"Procesados "+processedRows+" de "+total+" registros"});
   }
   const summary={ok:accumulated.errors.length===0,dataset:d.key,imported:accumulated.imported,skipped:accumulated.skipped,deferred:accumulated.deferred,errors:accumulated.errors,message:accumulated.errors.length?"Importación parcial: revisá los errores indicados.":"Importación completada correctamente."};
   setOutcomes(o=>({...o,[d.key]:summary}));
   if(isInvite)setFiles(old=>({...old,[d.key]:{...entry,rows:failedInviteRows}}));
   if(accumulated.imported)router.refresh();
   setProgress({dataset:d.key,completed:total,total,imported:accumulated.imported,skipped:accumulated.skipped,deferred:accumulated.deferred,errors:accumulated.errors.length,label:accumulated.errors.length?"Importación finalizada con observaciones":"Importación finalizada correctamente"});
  }catch(e){
   setError(e instanceof Error?e.message:"No se pudo completar la importación.");
   setProgress(p=>p?{...p,label:"Proceso interrumpido; revisá el resultado antes de reintentar"}:p);
  }finally{setBusy("");}
 }

 const stages=[...new Set(visible.map(d=>d.stage))];
 return <div className="space-y-6">
  <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-950"><div className="flex items-center gap-2 font-semibold"><ShieldCheck size={18}/> Alcance institucional</div><p className="mt-1 leading-6">Los permisos se verifican nuevamente en el servidor. Los datos se cargan solo en esta institución; no se crean contraseñas.</p></div>
  <label className="flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-white px-5 py-8 text-center hover:border-violet-400"><FileUp size={30} className="text-violet-700"/><span className="font-semibold">Seleccionar archivos CSV</span><span className="text-sm text-slate-500">Podés elegir varios archivos del paquete. Máximo 2 MB cada uno.</span><input type="file" accept=".csv,text/csv" multiple className="sr-only" onChange={e=>{void selectFiles(e.target.files);e.currentTarget.value="";}}/></label>
  {error&&<p role="alert" className="flex gap-2 text-sm text-rose-700"><AlertCircle size={17}/>{error}</p>}
  {progress&&<section aria-live="polite" className="rounded-2xl border border-violet-200 bg-white p-4 shadow-sm">
   <div className="flex items-center justify-between gap-3"><div className="font-semibold text-slate-900">{busy?"Importación en curso":"Estado de la importación"}</div><span className="text-sm font-bold tabular-nums text-violet-800">{Math.round(progress.completed/progress.total*100)}%</span></div>
   <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Avance de importación" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.completed/progress.total*100)}><div className="h-full rounded-full bg-violet-600 transition-all duration-300" style={{width:Math.round(progress.completed/progress.total*100)+"%"}}/></div>
   <p className="mt-2 text-sm text-slate-600">{progress.label}</p>
   <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.imported}</strong>Importados</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.skipped}</strong>Omitidos</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.deferred}</strong>Pendientes</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.errors}</strong>Errores</div></div>
   {!busy&&<p className={`mt-3 rounded-lg px-3 py-2 text-sm font-medium ${progress.errors?"bg-amber-50 text-amber-900":"bg-emerald-50 text-emerald-800"}`}>{progress.errors?"La etapa terminó con observaciones. Consultá el detalle de errores en el resultado de abajo.":"La etapa terminó correctamente. Se procesaron todos los registros seleccionados."}</p>}
  </section>}
  {stages.map(stage=><section key={stage} className="space-y-3"><h2 className="text-xs font-bold uppercase tracking-widest text-slate-500">{stage}</h2><div className="grid gap-3 lg:grid-cols-2">{visible.filter(d=>d.stage===stage).map(d=>{const entry=files[d.key],issues=entry?validate(d,entry.rows):[],deps=entry?dependencies(d):[],out=outcomes[d.key];return <article key={d.key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-900">{d.label}</h3><p className="mt-1 text-sm text-slate-500">{d.detail}</p></div><FileSpreadsheet size={20} className="text-slate-400"/></div><p className="mt-3 text-xs text-slate-500">{d.file}</p>{entry?<div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm"><strong>{entry.rows.length}</strong> filas disponibles · {issues.length+deps.length===0?<span className="text-emerald-700">Validación local sin errores</span>:<span className="text-rose-700">{issues.length+deps.length} observaciones</span>}{[...issues,...deps].slice(0,4).map((v,i)=><p key={i} className="mt-1 text-xs text-rose-700">{v}</p>)}</div>:<p className="mt-3 text-xs text-slate-400">Archivo no seleccionado</p>}{entry&&entry.rows.length>0&&<details className="mt-2 rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-xs font-semibold text-slate-700">Previsualizar primeras 3 filas</summary><div className="mt-2 overflow-x-auto"><table className="min-w-full text-left text-xs"><thead><tr>{Object.keys(entry.rows[0]).slice(0,5).map(k=><th key={k} className="border-b px-2 py-1 font-semibold text-slate-500">{k}</th>)}</tr></thead><tbody>{entry.rows.slice(0,3).map((row,i)=><tr key={i}>{Object.keys(entry.rows[0]).slice(0,5).map(k=><td key={k} className="max-w-32 truncate border-b px-2 py-1 text-slate-700">{row[k]}</td>)}</tr>)}</tbody></table></div></details>}{out&&<div className={`mt-3 rounded-lg p-3 text-sm ${out.ok?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-900"}`}><div className="flex items-center gap-2 font-semibold">{out.ok?<CheckCircle2 size={16}/>:<AlertCircle size={16}/>} {out.message}</div><p className="mt-1">Importados {out.imported} · Omitidos {out.skipped} · Pendientes {out.deferred} · Errores {out.errors.length}</p>{out.errors.slice(0,4).map((x,i)=><p key={i} className="mt-1 text-xs">Fila {x.row}: {x.message}</p>)}</div>}<button type="button" disabled={!entry||entry.rows.length===0||Boolean(busy)||issues.length>0||deps.length>0} onClick={()=>void run(d)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300">{busy===d.key?<Loader2 size={16} className="animate-spin"/>:null}{["personal_institucional","tutores"].includes(d.key)?"Enviar siguiente lote de invitaciones":"Importar esta etapa"}</button></article>;})}</div></section>)}
  <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600"><summary className="cursor-pointer font-semibold text-slate-800">Reglas, orden y límites de importación</summary><ul className="mt-3 list-disc space-y-1 pl-5"><li>Importá por orden de etapas: ciclos/sedes, niveles/cursos/materias, divisiones, asignaciones académicas y alumnos.</li><li>Los duplicados se omiten o informan; no se sobrescriben automáticamente.</li><li>Las invitaciones crean cuentas pendientes mediante el flujo existente. Se procesan hasta 20 por lote y además rige el límite horario del servicio.</li><li>Los vínculos tutor-alumno quedan pendientes hasta que la cuenta esté confirmada y aprobada.</li><li>Las asignaciones de personal son propuestas; requieren asociación con membresías activas.</li><li>El proceso no es una transacción global. Revisá los resultados antes de reintentar.</li><li>Los DNI ficticios marcados NO-VALIDO-PRUEBA no se importan.</li></ul></details>
 </div>;
}

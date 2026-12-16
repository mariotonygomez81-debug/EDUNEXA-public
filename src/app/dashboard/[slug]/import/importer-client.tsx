"use client";
import {useEffect,useMemo,useState} from "react";
import ExcelJS from "exceljs";
import {useRouter} from "next/navigation";
import {AlertCircle,CheckCircle2,FileSpreadsheet,FileUp,Loader2,ShieldCheck} from "lucide-react";
import {importInstitutionalRows,previewInstitutionalImport} from "./actions";
type Row=Record<string,string>;
type Def={key:string;file:string;label:string;detail:string;stage:string;permission:string;required:string[];unique:string};
const defs:Def[]=[
{key:"ciclos_lectivos",file:"ciclos_lectivos.csv",label:"Ciclos lectivos",detail:"Años y fechas académicas.",stage:"1 · Base académica",permission:"institution.manage",required:["academic_year","starts_on","ends_on"],unique:"academic_year"},
{key:"sedes",file:"sedes.csv",label:"Sedes",detail:"Sedes institucionales.",stage:"1 · Base académica",permission:"institution.manage",required:["campus_code","name"],unique:"campus_code"},
{key:"niveles",file:"niveles.csv",label:"Niveles",detail:"Niveles educativos.",stage:"2 · Estructura",permission:"institution.manage",required:["level_code","name","sort_order"],unique:"level_code"},
{key:"cursos",file:"cursos.csv",label:"Cursos",detail:"Cursos asociados a niveles.",stage:"2 · Estructura",permission:"institution.manage",required:["course_code","level_code","name","grade_number"],unique:"course_code"},
{key:"materias",file:"materias.csv",label:"Materias",detail:"Catálogo de materias.",stage:"2 · Estructura",permission:"institution.manage",required:["subject_code","name"],unique:"subject_code"},
{key:"divisiones",file:"divisiones.csv",label:"Divisiones",detail:"Divisiones por curso y ciclo.",stage:"3 · Organización",permission:"institution.manage",required:["division_code","course_code","course_level_code","course_grade_number","academic_year","name"],unique:"division_code"},
{key:"materias_por_curso",file:"materias_por_curso.csv",label:"Materias por curso",detail:"Carga horaria por curso.",stage:"3 · Organización",permission:"institution.manage",required:["course_code","course_level_code","course_grade_number","subject_code","weekly_hours"],unique:"course_code+subject_code"},
{key:"periodos_calificacion_propuesta",file:"periodos_calificacion_propuesta.csv",label:"Trimestres",detail:"Períodos de calificación.",stage:"3 · Organización",permission:"institution.manage",required:["academic_year","name","starts_on","ends_on"],unique:"academic_year+name"},
{key:"alumnos",file:"alumnos.csv",label:"Alumnos",detail:"Identidad estable por external_id; el número de legajo puede actualizarse y las matrículas anteriores se conservan.",stage:"4 · Alumnos",permission:"students.manage",required:["external_id","student_number","first_name","last_name"],unique:"external_id"},
{key:"personal_institucional",file:"personal_institucional.csv",label:"Personal",detail:"Invitaciones de docentes, preceptores, directivos y administrativos.",stage:"5 · Invitaciones",permission:"memberships.manage",required:["external_id","first_name","last_name","email","role_key"],unique:"email"},
{key:"tutores",file:"tutores.csv",label:"Tutores",detail:"Invitaciones con perfil Tutor.",stage:"5 · Invitaciones",permission:"memberships.manage",required:["external_id","first_name","last_name","email"],unique:"email"},
{key:"vinculos_tutor_alumno",file:"vinculos_tutor_alumno.csv",label:"Vínculos tutor-alumno",detail:"Quedan pendientes hasta que la cuenta esté activa y aprobada.",stage:"6 · Relaciones",permission:"students.manage",required:["guardian_external_id","student_external_id"],unique:"guardian_external_id+student_external_id"},
{key:"asignaciones_personal_propuesta",file:"asignaciones_personal_propuesta.csv",label:"Asignaciones de personal",detail:"Propuestas que requieren membresías activas.",stage:"6 · Relaciones",permission:"institution.manage",required:["staff_external_id","assignment_type","course_code"],unique:"staff_external_id+assignment_type+course_code+division_code+subject_code"},
{key:"personas_resumen",file:"personas_resumen.csv",label:"Padrón consolidado",detail:"Solo referencia; no duplica entidades.",stage:"Referencia",permission:"none",required:["external_id","tipo","first_name","last_name"],unique:"external_id"}
];
function parseCsv(s:string):Row[]{
 const firstRecord=(input:string)=>{
  let quoted=false,commas=0,semicolons=0;
  for(let i=0;i<input.length;i++){
   const char=input[i];
   if(char==='"'){if(quoted&&input[i+1]==='"'){i++;}else quoted=!quoted;}
   else if(!quoted&&(char==="\n"||char==="\r"))break;
   else if(!quoted&&char===",")commas++;
   else if(!quoted&&char===";")semicolons++;
  }
  return semicolons>commas?";":",";
 };
 const delimiter=firstRecord(s),matrix:string[][]=[];
 let row:string[]=[],cell="",quoted=false,fieldStart=true;
 for(let i=0;i<s.length;i++){
  const char=s[i];
  if(char==='"'){
   if(quoted&&s[i+1]==='"'){cell+='"';i++;}
   else if(quoted){quoted=false;}
   else if(fieldStart){quoted=true;fieldStart=false;}
   else throw new Error("CSV inválido: comillas fuera de lugar en el carácter "+(i+1)+".");
  }else if(char===delimiter&&!quoted){
   row.push(cell);cell="";fieldStart=true;
  }else if((char==="\n"||char==="\r")&&!quoted){
   if(char==="\r"&&s[i+1]==="\n")i++;
   row.push(cell);
   if(row.some(value=>value.trim()))matrix.push(row);
   row=[];cell="";fieldStart=true;
  }else{
   cell+=char;
   if(!/\s/.test(char))fieldStart=false;
  }
 }
 if(quoted)throw new Error("CSV inválido: hay un campo entre comillas que no se cerró.");
 row.push(cell);
 if(row.some(value=>value.trim()))matrix.push(row);
 if(!matrix.length)return[];
 const headers=matrix[0].map(value=>value.replace(/^\uFEFF/,"").trim().toLowerCase().replace(/\s+/g,"_"));
 if(headers.some(header=>!header))throw new Error("CSV inválido: hay una columna sin nombre en el encabezado.");
 const duplicates=headers.filter((header,index)=>headers.indexOf(header)!==index);
 if(duplicates.length)throw new Error("CSV inválido: encabezado duplicado ("+[...new Set(duplicates)].join(", ")+").");
 return matrix.slice(1).map((values,index)=>{
  if(values.length>headers.length&&values.slice(headers.length).some(value=>value.trim()))throw new Error("CSV inválido: la fila "+(index+2)+" contiene más columnas que el encabezado.");
  return Object.fromEntries(headers.map((header,column)=>[header,(values[column]??"").trim()]));
 });
}
const uniqueKey=(r:Row,key:string)=>key.split("+").map(k=>r[k]??"").join("|").toLowerCase();
const recoveryKey=(d:Def,r:Row)=>((d.key==="personal_institucional"||d.key==="tutores")?(r.external_id||r.email||""):uniqueKey(r,d.unique)).toLowerCase();
function validSyntheticStaffRoles(rows:Row[]){
 const expected:Record<string,number>={teacher:20,prefect:5,administrative:4,institution_admin:3,director:6};
 const counts=new Map<string,number>();
 for(const row of rows){const key=(row.role_key??"").trim().toLowerCase();counts.set(key,(counts.get(key)??0)+1);}
 return rows.length===38&&Object.keys(expected).every(key=>(counts.get(key)??0)===expected[key])&&[...counts.keys()].every(key=>key in expected);
}
export default function InstitutionalImporter({slug,permissions,academicYears,readOnly=false,syntheticOnly=false,platformSuperadmin=false}:{slug:string;permissions:string[];academicYears:{id:string;name:string;status:string;starts_on:string}[];readOnly?:boolean;syntheticOnly?:boolean;platformSuperadmin?:boolean}){
 const router=useRouter();const [files,setFiles]=useState<Record<string,{rows:Row[];name:string;fingerprint:string;rowKeys:string[]}>>({});const [outcomes,setOutcomes]=useState<Record<string,Awaited<ReturnType<typeof importInstitutionalRows>>>>({});const [busy,setBusy]=useState("");const [error,setError]=useState("");const [progress,setProgress]=useState<{dataset:string;completed:number;total:number;imported:number;skipped:number;deferred:number;errors:number;label:string}|null>(null);const [fictionalAcknowledged,setFictionalAcknowledged]=useState(false);const [selectedInvites,setSelectedInvites]=useState<Record<string,number[]>>({});const [inviteBusy,setInviteBusy]=useState("");const [selectedSynthetic,setSelectedSynthetic]=useState<Record<string,number[]>>({});const [selectedStaffProfiles,setSelectedStaffProfiles]=useState<string[]>([]);const [syntheticReason,setSyntheticReason]=useState("");const [syntheticBusy,setSyntheticBusy]=useState("");const [preflightBusy,setPreflightBusy]=useState(false);const [preflightReport,setPreflightReport]=useState<Awaited<ReturnType<typeof previewInstitutionalImport>>|null>(null);
 type Recovery={fileName:string;rowCount:number;fingerprint:string;rowKeys:string[];completed:number;imported:number;skipped:number;deferred:number;errors:{row:number;message:string}[];failedIndexes:number[];uncertainIndexes:number[];reconciledIndexes:number[];finished:boolean;updatedAt:string};
 const [recoveries,setRecoveries]=useState<Record<string,Recovery>>(()=>{if(typeof window==="undefined")return{};try{return JSON.parse(window.localStorage.getItem("edunexa-import-recovery:"+slug)||"{}") as Record<string,Recovery>;}catch{return{};}});
 useEffect(()=>{try{window.localStorage.setItem("edunexa-import-recovery:"+slug,JSON.stringify(recoveries));}catch{}},[recoveries,slug]);
 const permitted=useMemo(()=>new Set(permissions),[permissions]);const [selectedUserTypes,setSelectedUserTypes]=useState<string[]>(["alumnos","personal_institucional","tutores"]);const [selectedAcademicYear,setSelectedAcademicYear]=useState("");const academicYearLabel=(name:string)=>name.match(/\b(?:19|20)\d{2}\b/)?.[0]??name;const availableStudentYears=useMemo(()=>academicYears.slice().sort((a,b)=>Number(academicYearLabel(b.name))-Number(academicYearLabel(a.name))||b.starts_on.localeCompare(a.starts_on)),[academicYears]);const targetAcademicYear=availableStudentYears.length===1?availableStudentYears[0].name:(availableStudentYears.find(year=>year.name===selectedAcademicYear)?.name??availableStudentYears[0]?.name??"");const userKeys=["alumnos","personal_institucional","tutores"];const visible=defs.filter(d=>(platformSuperadmin||userKeys.includes(d.key))&&(d.permission==="none"||permitted.has(d.permission))&&(platformSuperadmin||selectedUserTypes.includes(d.key)));const isFictionalPackage=useMemo(()=>Object.values(files).some(({rows})=>rows.some(r=>(r.email??"").toLowerCase().endsWith(".test")||(r.dni??"").startsWith("NO-VALIDO")||r.password==="NO_GENERAR"||r.clave==="NO_GENERAR"||/^(ALU|TUT|PER)-/.test(r.external_id??"")||(r.name??"").toLowerCase().includes("ficticia")||/^(CUR|NIV|DIV|SEDE)-/.test(r.course_code??r.level_code??r.division_code??r.campus_code??""))),[files]);
 const normalizeSheet=(value:string)=>value.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
 const sheetAliases:Record<string,string>={personalinstitucional:"personalinstitucional",vinculostutoralumno:"vinculostutoralumno",asignacionesdepersonal:"asignacionesdepersonal",periodosdecalificacion:"periodoscalificacionpropuesta",trimestres:"periodoscalificacionpropuesta",padron:"personasresumen",padronconsolidado:"padronconsolidado"};
 function excelCellText(value:unknown):string{
  if(value===null||value===undefined)return "";
  if(value instanceof Date)return value.toISOString().slice(0,10);
  if(typeof value==="object"){
   const cell=value as {text?:unknown;richText?:{text?:string}[];result?:unknown};
   if(Array.isArray(cell.richText))return cell.richText.map(part=>part.text??"").join("").trim();
   if(typeof cell.text==="string")return cell.text.trim();
   if("result" in cell)return excelCellText(cell.result);
   return "";
  }
  return String(value).trim();
 }
 async function storeRows(next:typeof files,d:Def,name:string,rows:Row[]){
  if(!rows.length)throw new Error(name+" no contiene registros.");
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(rows)));
  const fingerprint=Array.from(new Uint8Array(digest)).map(v=>v.toString(16).padStart(2,"0")).join("");
  const rowKeys=await Promise.all(rows.map(async row=>{const key=recoveryKey(d,row);const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key));return Array.from(new Uint8Array(hash)).map(v=>v.toString(16).padStart(2,"0")).join("");}));
  next[d.key]={rows,name,fingerprint,rowKeys};
 }
 async function readZipCsvFiles(file:File):Promise<{name:string;text:string}[]>{
  const bytes=await file.arrayBuffer();const view=new DataView(bytes);const decoder=new TextDecoder("utf-8",{fatal:true});
  const u16=(offset:number)=>view.getUint16(offset,true);const u32=(offset:number)=>view.getUint32(offset,true);
  let eocd=-1;for(let offset=bytes.byteLength-22;offset>=Math.max(0,bytes.byteLength-65557);offset--){if(u32(offset)===0x06054b50){eocd=offset;break;}}
  if(eocd<0)throw new Error("El ZIP está dañado o no contiene su directorio central.");
  if(u16(eocd+4)!==0||u16(eocd+6)!==0)throw new Error("No se admiten ZIP divididos en varios volúmenes.");
  const entries=u16(eocd+10),centralSize=u32(eocd+12),centralOffset=u32(eocd+16);
  if(entries>100||centralOffset+centralSize>bytes.byteLength)throw new Error("El directorio del ZIP excede los límites permitidos.");
  const expected=new Set(defs.map(d=>d.file.toLowerCase()));const found=new Map<string,string>();let offset=centralOffset,total=0,rootDirectory:string|null=null;
  for(let index=0;index<entries;index++){
   if(u32(offset)!==0x02014b50)throw new Error("El directorio central del ZIP está incompleto.");
   const flags=u16(offset+8),method=u16(offset+10),compressed=u32(offset+20),uncompressed=u32(offset+24),nameLength=u16(offset+28),extraLength=u16(offset+30),commentLength=u16(offset+32),localOffset=u32(offset+42);
   const name=decoder.decode(new Uint8Array(bytes,offset+46,nameLength));offset+=46+nameLength+extraLength+commentLength;
   if(name.endsWith("/"))continue;
   const normalized=name.replace(/\\/g,"/");
   const parts=normalized.split("/");
   if(parts.some(part=>!part||part==="."||part==="..")||parts.length>2)throw new Error("El ZIP contiene rutas o nombres no permitidos: "+name);
   if(parts.length===2){if(rootDirectory&&rootDirectory!==parts[0])throw new Error("El ZIP contiene más de una carpeta raíz.");rootDirectory=parts[0];}
   else if(rootDirectory)throw new Error("El ZIP mezcla archivos dentro y fuera de su carpeta raíz.");
   const baseName=parts[parts.length-1];
   if(/^(manifest\.json|leeme\.txt)$/i.test(baseName))continue;
   if(!/\.csv$/i.test(baseName))throw new Error("El ZIP contiene un archivo no reconocido: "+name);
   const key=baseName.toLowerCase();if(!expected.has(key))throw new Error("CSV no reconocido dentro del ZIP: "+name);
   if(found.has(key))throw new Error("El ZIP contiene un CSV duplicado: "+baseName);
   if(flags&1)throw new Error("El ZIP está cifrado; se requiere un archivo ZIP sin contraseña.");
   if(method!==0&&method!==8)throw new Error("Método de compresión no admitido en "+baseName+". Usá ZIP estándar.");
   if(uncompressed>2*1024*1024)throw new Error(baseName+" supera 2 MB descomprimido.");
   total+=uncompressed;if(total>10*1024*1024)throw new Error("El contenido descomprimido supera 10 MB.");
   if(u32(localOffset)!==0x04034b50)throw new Error("No se pudo localizar el contenido de "+baseName+".");
   const localName=u16(localOffset+26),localExtra=u16(localOffset+28),dataStart=localOffset+30+localName+localExtra;
   if(dataStart+compressed>bytes.byteLength)throw new Error("El contenido de "+baseName+" está truncado.");
   const packed=bytes.slice(dataStart,dataStart+compressed);let raw:ArrayBuffer;
   if(method===0)raw=packed;
   else{if(typeof DecompressionStream==="undefined")throw new Error("Este navegador no admite la descompresión segura del ZIP. Actualizá el navegador o seleccioná los CSV extraídos.");const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));raw=await new Response(stream).arrayBuffer();}
   if(raw.byteLength!==uncompressed)throw new Error("El tamaño descomprimido de "+baseName+" no coincide con el directorio ZIP.");
   found.set(key,decoder.decode(raw));
  }
  const userFiles=defs.filter(d=>(platformSuperadmin||["alumnos","personal_institucional","tutores"].includes(d.key))&&found.has(d.file.toLowerCase()));
  if(!userFiles.length)throw new Error(platformSuperadmin?"El ZIP no contiene ninguno de los 14 CSV oficiales de EDUNEXA.":"El ZIP no contiene archivos de usuarios. Debe incluir alumnos.csv, personal_institucional.csv o tutores.csv.");
  return userFiles.map(d=>({name:d.file,text:found.get(d.file.toLowerCase())!}));
 }
 async function selectFiles(list:FileList|null){
  if(!list)return;
  const next={...files};setError("");
  for(const f of Array.from(list)){
   if(f.size>2*1024*1024){setError(f.name+" supera 2 MB.");continue;}
   try{
    if(/\.zip$/i.test(f.name)){
     const entries=await readZipCsvFiles(f);
     for(const entry of entries){const d=defs.find(item=>item.file.toLowerCase()===entry.name.toLowerCase());if(!d)throw new Error("CSV no reconocido: "+entry.name);if(next[d.key])throw new Error("La etapa "+d.label+" ya estaba seleccionada.");await storeRows(next,d,f.name+" · "+entry.name,parseCsv(entry.text));}
    }else if(/\.xlsx$/i.test(f.name)){
     const workbook=new ExcelJS.Workbook();
     await workbook.xlsx.load(await f.arrayBuffer());
     let loaded=0;const unknown:string[]=[];
     for(const sheet of workbook.worksheets){
      const matrix:string[][]=[];
      sheet.eachRow({includeEmpty:false},row=>{const values=row.values as unknown[];matrix.push(values.slice(1).map(excelCellText));});
      if(matrix.length<2)continue;
      const sheetName=normalizeSheet(sheet.name);
      const mappedKey=sheetAliases[sheetName]??sheetName;
      const d=defs.find(item=>[item.key,item.file.replace(/\.csv$/i,""),item.label].some(name=>normalizeSheet(name)===mappedKey));
      if(!d||(!platformSuperadmin&&!["alumnos","personal_institucional","tutores"].includes(d.key))){unknown.push(sheet.name);continue;}
      if(next[d.key])throw new Error("La etapa "+d.label+" aparece más de una vez entre los archivos seleccionados.");
      const headers=matrix[0].map(value=>value.replace(/^\uFEFF/,"").trim().toLowerCase().replace(/\s+/g,"_"));
      const rows=matrix.slice(1).filter(values=>values.some(value=>value.trim())).map(values=>Object.fromEntries(headers.flatMap((header,index)=>header?[[header,values[index]??""] as [string,string]]:[])));
      if(!rows.length)continue;
      await storeRows(next,d,f.name+" · "+sheet.name,rows);loaded++;
     }
     if(!loaded)throw new Error(platformSuperadmin?"El libro no contiene hojas reconocidas de los 14 conjuntos EDUNEXA.":"El libro no contiene hojas de usuarios reconocidas. Usá alumnos, personal_institucional o tutores.");
     if(unknown.length)setError("Se omitieron hojas no reconocidas: "+unknown.join(", ")+". Renombrá esas hojas con el nombre del conjunto correspondiente.");
    }else{
     const d=defs.find(item=>item.file.toLowerCase()===f.name.toLowerCase());
     if(!d||(!platformSuperadmin&&!["alumnos","personal_institucional","tutores"].includes(d.key))){setError(platformSuperadmin?"CSV no reconocido. Usá uno de los 14 nombres oficiales del paquete EDUNEXA.":"Para esta operación seleccioná alumnos.csv, personal_institucional.csv o tutores.csv.");continue;}
     await storeRows(next,d,f.name,parseCsv(await f.text()));
    }
   }catch(error){setError(error instanceof Error?error.message:"No se pudo leer "+f.name);}
  }
  setFiles(next);setOutcomes({});setProgress(null);setFictionalAcknowledged(false);setPreflightReport(null);
 }
 function validate(d:Def,rows:Row[]){const issues:string[]=[];const seen=new Set<string>();rows.forEach((r,i)=>{for(const k of d.required)if(!String(r[k]??"").trim())issues.push(`Fila ${i+2}: falta ${k}.`);const key=uniqueKey(r,d.unique);if(key.replaceAll("|","")){if(seen.has(key))issues.push(`Fila ${i+2}: clave duplicada (${d.unique}).`);seen.add(key);}});return issues;}
 function duplicateRowIssues(d:Def,rows:Row[]){
  const issues=validate(d,rows).filter(issue=>issue.includes("clave duplicada"));
  const seenExternalIds=new Set<string>(),seenEmails=new Set<string>();
  if(["alumnos","personal_institucional","tutores"].includes(d.key)){
   rows.forEach((row,index)=>{
    const externalId=(row.external_id??"").trim().toLowerCase();
    if(externalId){if(seenExternalIds.has(externalId))issues.push(`Fila ${index+2}: identificador externo duplicado (external_id).`);seenExternalIds.add(externalId);}
    if(["personal_institucional","tutores"].includes(d.key)){
     const email=(row.email??"").trim().toLowerCase();
     if(email){if(seenEmails.has(email))issues.push(`Fila ${index+2}: correo duplicado (email).`);seenEmails.add(email);}
    }
   });
  }
  return [...new Set(issues)];
 }
 function dependencies(d:Def){const has=(k:string)=>Boolean(files[k]);const e:string[]=[];if(d.key==="cursos"&&!has("niveles"))e.push("Primero cargá niveles.csv.");if(d.key==="divisiones"&&(!has("cursos")||!has("ciclos_lectivos")))e.push("Primero cargá cursos.csv y ciclos_lectivos.csv.");if(d.key==="materias_por_curso"&&(!has("cursos")||!has("materias")))e.push("Primero cargá cursos.csv y materias.csv.");if(d.key==="periodos_calificacion_propuesta"&&!has("ciclos_lectivos"))e.push("Primero cargá ciclos_lectivos.csv.");if(d.key==="vinculos_tutor_alumno"&&(!has("tutores")||!has("alumnos")))e.push("Cargá tutores.csv y alumnos.csv.");if(d.key==="vinculos_tutor_alumno"&&has("tutores")&&has("alumnos")){const tutorIds=new Set(files.tutores.rows.map(r=>r.external_id));const studentIds=new Set(files.alumnos.rows.map(r=>r.external_id));files.vinculos_tutor_alumno?.rows.forEach((r,i)=>{if(!tutorIds.has(r.guardian_external_id)||!studentIds.has(r.student_external_id))e.push("Fila "+(i+2)+": referencia externa de tutor o alumno no encontrada.");});}if(d.key==="asignaciones_personal_propuesta"&&(!has("personal_institucional")||!has("materias_por_curso")||!has("divisiones")))e.push("Cargá personal_institucional.csv, materias_por_curso.csv y divisiones.csv.");if(d.key==="asignaciones_personal_propuesta"&&has("personal_institucional")){const staffIds=new Set(files.personal_institucional.rows.map(r=>r.external_id));files.asignaciones_personal_propuesta?.rows.forEach((r,i)=>{if(!staffIds.has(r.staff_external_id))e.push("Fila "+(i+2)+": integrante externo no encontrado.");});}if(d.key==="alumnos"&&files.divisiones){const codes=new Set(files.divisiones.rows.map(r=>r.division_code));files.alumnos?.rows.forEach((r,i)=>{if(!codes.has(r.division_code))e.push(`Fila ${i+2}: división ${r.division_code} no encontrada.`);});}return e;}
 async function runPreflight(){
  if(!visible.some(d=>Boolean(files[d.key]))){setError("Seleccioná el archivo del tipo de usuario que querés importar.");return;}
  setPreflightBusy(true);setError("");setPreflightReport(null);
  try{
   const payload:Record<string,Row[]>={};
   for(const d of visible){const entry=files[d.key];if(!entry)continue;const rows=d.key==="personal_institucional"&&!platformSuperadmin?entry.rows.filter(row=>selectedStaffProfiles.includes(staffProfileKey(row))):entry.rows;if(rows.length)payload[d.key]=rows;}
   const report=await previewInstitutionalImport(slug,payload,targetAcademicYear);
   setPreflightReport(report);
   if(!report.ok)setError(report.message??"No se pudo generar el informe.");
  }catch(e){setError(e instanceof Error?e.message:"No se pudo generar el informe de preimportación.");}
  finally{setPreflightBusy(false);}
 }

 async function prepareSelectedSynthetic(d:Def){
  if(platformSuperadmin||readOnly||!syntheticOnly||slug!=="01"){setError("La creación sintética solo está habilitada para Superadministrador en la institución de prueba 01.");return;}
  if(isFictionalPackage&&!fictionalAcknowledged){setError("Confirmá que la institución 01 es un entorno de pruebas aislado antes de crear cuentas ficticias.");return;}
  if(!["alumnos","personal_institucional","tutores"].includes(d.key)){setError("La creación sintética solo admite alumnos, personal y tutores.");return;}
  const entry=files[d.key];if(!entry)return;
  const duplicates=duplicateRowIssues(d,entry.rows);if(duplicates.length){setError("El archivo contiene "+duplicates.length+" filas con claves duplicadas. No se crearon cuentas; corregí el CSV y volvé a cargarlo.");return;}
  if(!preflightReport?.ok){setError("Primero generá el informe previo del padrón.");return;}
  const summary=preflightReport.datasets.find(item=>item.key===d.key);
  const reportRows=d.key==="personal_institucional"?entry.rows.map((row,index)=>({row,index})).filter(item=>selectedStaffProfiles.includes(staffProfileKey(item.row))):entry.rows.map((row,index)=>({row,index}));
  if(!summary||summary.total!==reportRows.length){setError("El informe previo no corresponde a los perfiles y archivo actuales. Generá un informe nuevo.");return;}
  const blocked=new Set(summary.issues.filter(issue=>issue.status==="blocked").map(issue=>reportRows[issue.row-2]?.index).filter((index):index is number=>index!==undefined));
  const indexes=selectedSynthetic[d.key]??[];
  const candidates=indexes.length?indexes:entry.rows.map((_,index)=>index).filter(index=>(entry.rows[index]?.email??"").toLowerCase().endsWith(".test"));
  const chosen=candidates.filter(index=>(entry.rows[index]?.email??"").toLowerCase().endsWith(".test")&&!blocked.has(index)&&(d.key!=="personal_institucional"||selectedStaffProfiles.includes(staffProfileKey(entry.rows[index]))));
  if(!chosen.length){setError("No hay cuentas .test habilitadas por el informe previo.");return;}
  if(chosen.length!==candidates.length){setError("La selección contiene filas bloqueadas o cuentas que no son .test. Corregí el padrón y generá un informe previo nuevo.");return;}
  setSyntheticBusy(d.key);setError("");
  try{
   let imported=0,skipped=0,deferred=0;const errors:{row:number;message:string}[]=[];
   const credentials:{external_id:string;email:string;password:string;role_key:string}[]=[];
   const mappings:{source_external_id:string;target_type:string;target_id:string;target_roles?:string[]}[]=[];
   for(let offset=0;offset<chosen.length;offset+=20){
    const batchIndexes=chosen.slice(offset,offset+20);
    const result=await importInstitutionalRows(slug,d.key,batchIndexes.map(index=>entry.rows[index]));
    imported+=result.imported;skipped+=result.skipped;deferred+=result.deferred;credentials.push(...(result.credentials??[]));mappings.push(...(result.mappings??[]));
    errors.push(...result.errors.map(issue=>({...issue,row:batchIndexes[issue.row-1]!==undefined?batchIndexes[issue.row-1]+2:issue.row+offset})));
    setProgress({dataset:d.key,completed:Math.min(chosen.length,offset+batchIndexes.length),total:chosen.length,imported,skipped,deferred,errors:errors.length,label:"Creación de cuentas ficticias .test sin correos ni invitaciones"});
   }
   setOutcomes(old=>({...old,[d.key]:{ok:errors.length===0,dataset:d.key,imported,skipped,deferred,errors,message:errors.length?"Importación finalizada con errores por fila.":"Cuentas ficticias creadas y activadas.",credentials,mappings}}));
   setSelectedSynthetic(old=>({...old,[d.key]:[]}));
  }catch(e){setError(e instanceof Error?e.message:"No se pudieron crear las cuentas ficticias.");}
  finally{setSyntheticBusy("");}
 }
 async function sendSelectedInvitations(d:Def){
  if(platformSuperadmin||readOnly||syntheticOnly){setError("Las invitaciones están deshabilitadas en el modo de prueba Superadministrador.");return;}
  const entry=files[d.key];if(!entry)return;
  const duplicates=duplicateRowIssues(d,entry.rows);if(duplicates.length){setError("El archivo contiene "+duplicates.length+" filas con correos duplicados. No se enviaron invitaciones; corregí el CSV y generá un informe previo nuevo.");return;}
  const indexes=selectedInvites[d.key]??[];
  if(!indexes.length){setError("Seleccioná al menos una persona para invitar.");return;}
  if(!preflightReport?.ok){setError("Primero generá el informe previo del padrón.");return;}
  const summary=preflightReport.datasets.find(item=>item.key===d.key);
  const reportRows=d.key==="personal_institucional"?entry.rows.map((row,index)=>({row,index})).filter(item=>selectedStaffProfiles.includes(staffProfileKey(item.row))):entry.rows.map((row,index)=>({row,index}));
  if(!summary||summary.total!==reportRows.length){setError("El informe previo no corresponde a los perfiles y archivo actuales. Generá un informe nuevo.");return;}
  const blocked=new Set(summary.issues.filter(issue=>issue.status==="blocked").map(issue=>reportRows[issue.row-2]?.index).filter((index):index is number=>index!==undefined));
  const chosen=indexes.filter(index=>!blocked.has(index)&&!(entry.rows[index]?.email??"").toLowerCase().endsWith(".test")&&(d.key!=="personal_institucional"||selectedStaffProfiles.includes(staffProfileKey(entry.rows[index]))));
  if(chosen.length!==indexes.length){setError("La selección contiene personas bloqueadas o correos .test. Corregí el padrón y generá un informe nuevo.");return;}
  if(!preflightReport.permissions.memberships_manage){setError("No está confirmado el permiso para gestionar membresías.");return;}
  if(isFictionalPackage&&!fictionalAcknowledged){setError("Confirmá que la institución seleccionada es un entorno de pruebas aislado.");return;}
  setInviteBusy(d.key);setError("");
  try{
   let imported=0,skipped=0,deferred=0;const errors:{row:number;message:string}[]=[];let ok=true;
   for(let offset=0;offset<chosen.length;offset+=20){
    const batchIndexes=chosen.slice(offset,offset+20);
    const result=await importInstitutionalRows(slug,d.key,batchIndexes.map(index=>entry.rows[index]));
    imported+=result.imported;skipped+=result.skipped;deferred+=result.deferred;ok=ok&&result.ok;
    errors.push(...result.errors.map(issue=>({...issue,row:batchIndexes[issue.row-1]!==undefined?batchIndexes[issue.row-1]+2:issue.row+offset})));
    setProgress({dataset:d.key,completed:Math.min(chosen.length,offset+batchIndexes.length),total:chosen.length,imported,skipped,deferred,errors:errors.length,label:"Envío manual por lotes de hasta 20 invitaciones"});
   }
   const aggregate={ok,dataset:d.key,imported,skipped,deferred,errors,message:errors.length?"Envío finalizado con observaciones.":"Invitaciones seleccionadas procesadas."};
   setOutcomes(old=>({...old,[d.key]:aggregate}));
   setSelectedInvites(old=>({...old,[d.key]:[]}));
  }catch(e){setError(e instanceof Error?e.message:"No se pudieron enviar las invitaciones seleccionadas.");}
  finally{setInviteBusy("");}
 }
 async function run(d:Def){
  if(platformSuperadmin||readOnly||syntheticOnly){setError("En el modo de prueba Superadministrador solo se pueden crear cuentas sintéticas .test.");return;}
  const entry=files[d.key];if(!entry)return;
  const duplicates=duplicateRowIssues(d,entry.rows);if(duplicates.length){setError("El archivo contiene "+duplicates.length+" filas con identificadores externos duplicados. No se importó ningún legajo; corregí el CSV y volvé a cargarlo.");return;}
  if(["personal_institucional","tutores"].includes(d.key)){setError("Para el personal y tutores usá el botón de creación de cuentas ficticias o invitaciones.");return;}
  const prior=recoveries[d.key];
  const sameFile=Boolean(prior&&prior.fileName===entry.name&&prior.rowCount===entry.rows.length&&prior.fingerprint===entry.fingerprint);
  let failedIndexes=sameFile?prior!.failedIndexes:[];
  let uncertainIndexes=sameFile?prior!.uncertainIndexes:[];
  let workIndexes=sameFile?failedIndexes:entry.rows.map((_,i)=>i);
  let carriedErrors=sameFile?prior!.errors:[];
  let carriedCounts=sameFile?prior:null;
  if(prior&&!sameFile){
   if(!Array.isArray(prior.rowKeys)||prior.rowKeys.length!==prior.rowCount){setError("Existe una importación anterior de este conjunto, pero su versión no guardó claves de conciliación. No se permite importar el archivo corregido automáticamente. Revisá los resultados anteriores antes de iniciar una carga nueva.");return;}
   const failedKeys=new Set(prior.failedIndexes.map(i=>prior.rowKeys[i]).filter(Boolean));
   const uncertainKeys=new Set(prior.uncertainIndexes.map(i=>prior.rowKeys[i]).filter(Boolean));
   const knownKeys=new Set(prior.rowKeys);
   const unknown=entry.rowKeys.filter(k=>!knownKeys.has(k));
   if(unknown.length){setError("El archivo corregido contiene "+unknown.length+" registros nuevos o con clave única modificada. Para evitar duplicados, primero conciliá esos registros con el padrón institucional; no se importó ninguna fila.");return;}
   failedIndexes=[];uncertainIndexes=[];workIndexes=[];
   entry.rowKeys.forEach((key,index)=>{if(failedKeys.has(key))failedIndexes.push(index);if(uncertainKeys.has(key))uncertainIndexes.push(index);});
   workIndexes=failedIndexes;
   const priorMessagesByKey=new Map(prior.errors.filter(e=>e.row>0).map(e=>[prior.rowKeys[e.row-2],e.message]));
   carriedErrors=prior.errors.filter(e=>e.row===0);
   entry.rowKeys.forEach((key,index)=>{const message=priorMessagesByKey.get(key);if(message)carriedErrors.push({row:index+2,message});});
   carriedCounts=prior;
  }
  if(!workIndexes.length){
   if(prior&&!sameFile){
    const record:Recovery={...prior,fileName:entry.name,rowCount:entry.rows.length,fingerprint:entry.fingerprint,rowKeys:entry.rowKeys,failedIndexes,uncertainIndexes,completed:entry.rows.length-failedIndexes.length-uncertainIndexes.length,finished:failedIndexes.length===0&&uncertainIndexes.length===0,updatedAt:new Date().toISOString()};
    setRecoveries(old=>({...old,[d.key]:record}));
    setError(uncertainIndexes.length?"Archivo corregido conciliado por clave única. Las filas inciertas siguen bloqueadas para revisión manual.":"El archivo corregido no contiene filas fallidas reintentables; los registros resueltos no se volvieron a importar.");
   }else setError(uncertainIndexes.length?"Hay filas con resultado incierto. No se reenvían automáticamente; verificá si existen en la institución antes de cerrar esos casos.":"No quedan filas fallidas reintentables. Los registros ya resueltos se conservaron sin volver a importarlos.");
   return;
  }
  const isInvite=["personal_institucional","tutores"].includes(d.key);
  const batchSize=isInvite?20:25,total=entry.rows.length;
  const base:Recovery=carriedCounts?{...carriedCounts,fileName:entry.name,rowCount:total,fingerprint:entry.fingerprint,rowKeys:entry.rowKeys,failedIndexes,uncertainIndexes,errors:carriedErrors}:{fileName:entry.name,rowCount:total,fingerprint:entry.fingerprint,rowKeys:entry.rowKeys,completed:0,imported:0,skipped:0,deferred:0,errors:[],failedIndexes:[],uncertainIndexes:[],reconciledIndexes:[],finished:false,updatedAt:new Date().toISOString()};
  const nextFailed=new Set(failedIndexes),nextUncertain=new Set(uncertainIndexes),nextReconciled=new Set(base.reconciledIndexes??[]);
  let imported=base.imported,skipped=base.skipped,deferred=base.deferred,errors=[...base.errors],processed=0;const credentials:{external_id:string;email:string;password:string;role_key:string}[]=[];
  setBusy(d.key);setError("");
  setProgress({dataset:d.key,completed:base.completed,total,imported,skipped,deferred,errors:errors.length,label:sameFile?"Reanudando solo filas con error…":"Preparando importación…"});
  const persist=(finished:boolean)=>{const failed=[...nextFailed].sort((a,b)=>a-b),uncertain=[...nextUncertain].sort((a,b)=>a-b);const completedCount=Math.max(0,total-failed.length-uncertain.length);const record:Recovery={fileName:entry.name,rowCount:total,fingerprint:entry.fingerprint,rowKeys:entry.rowKeys,completed:completedCount,imported,skipped,deferred,errors,failedIndexes:failed,uncertainIndexes:uncertain,reconciledIndexes:[...nextReconciled].sort((a,b)=>a-b),finished,updatedAt:new Date().toISOString()};setRecoveries(old=>({...old,[d.key]:record}));setProgress({dataset:d.key,completed:completedCount,total,imported,skipped,deferred,errors:errors.length,label:finished?(failed.length||uncertain.length?"Importación parcial; hay filas para revisar":"Importación completada"):"Avance guardado después de "+processed+" filas procesadas"});return record;};
  try{
   for(let offset=0;offset<workIndexes.length;offset+=batchSize){
    const indexes=workIndexes.slice(offset,offset+batchSize),batch=indexes.map(i=>entry.rows[i]);
    for(const index of indexes){const previous=errors.find(e=>e.row===index+2);if(previous&&(previous.message.startsWith("Vínculo pendiente:")||previous.message.startsWith("Asignación pendiente:")))deferred=Math.max(0,deferred-1);}
    let payload=batch.map(({password,clave,...safeRow})=>safeRow);
    if(["divisiones","materias_por_curso","alumnos","asignaciones_personal_propuesta"].includes(d.key)){
     const courseMeta=new Map((files.cursos?.rows??[]).map(r=>[r.course_code,{level:r.level_code,grade:r.grade_number}]));
     payload=payload.map(r=>({...r,course_level_code:courseMeta.get(r.course_code)?.level??r.course_level_code??"",course_grade_number:courseMeta.get(r.course_code)?.grade??r.course_grade_number??"",...(d.key==="alumnos"&&targetAcademicYear?{academic_year:targetAcademicYear}:{})}));
    }
    if(d.key==="vinculos_tutor_alumno"){
     const tutors=files.tutores?.rows??[],students=files.alumnos?.rows??[];
     const tutorEmail=new Map(tutors.map(r=>[r.external_id,r.email])),studentNumber=new Map(students.map(r=>[r.external_id,r.student_number]));
     payload=batch.map(r=>({...r,tutor_email:tutorEmail.get(r.guardian_external_id)??"",student_number:studentNumber.get(r.student_external_id)??""}));
    }
    if(d.key==="asignaciones_personal_propuesta"){
     const staff=files.personal_institucional?.rows??[],staffEmail=new Map(staff.map(r=>[r.external_id,r.email]));
     payload=batch.map(r=>({...r,staff_email:staffEmail.get(r.external_id)??""}));
    }
    setProgress({dataset:d.key,completed:Math.max(0,total-nextFailed.size-nextUncertain.size),total,imported,skipped,deferred,errors:errors.length,label:"Procesando "+d.label+" · lote "+(Math.floor(offset/batchSize)+1)});
    let result:Awaited<ReturnType<typeof importInstitutionalRows>>;
    try{result=await importInstitutionalRows(slug,d.key,payload);}
    catch(e){indexes.forEach(i=>nextUncertain.add(i));errors.push({row:0,message:"No se pudo confirmar la respuesta del lote. Se marcó como incierto y no se reintentará automáticamente."});persist(false);throw e;}
    imported+=result.imported;skipped+=result.skipped;deferred+=result.deferred;
    const rowErrors=result.errors.filter(e=>e.row>0);
    const rowErrorIndexes=new Set(rowErrors.map(e=>indexes[e.row-2]).filter((v):v is number=>typeof v==="number"));
    for(const index of indexes){
     errors=errors.filter(e=>e.row!==index+2);
     if(rowErrorIndexes.has(index)){
      const sourceError=rowErrors.find(e=>e.row===indexes.indexOf(index)+2),message=sourceError?.message??"Registro rechazado.";
      errors.push({row:index+2,message});
      const retryIsSafe=
       (d.key==="personal_institucional"||d.key==="tutores")?/(rate|l[ií]mite|429|too many|dominio \.test)/i.test(message):
       d.key==="vinculos_tutor_alumno"?message.includes("Vínculo pendiente"):
       d.key==="asignaciones_personal_propuesta"?message.startsWith("Asignación pendiente:"):
       d.key==="alumnos"?!message.includes("Legajo creado; matrícula pendiente"):true;
      if(retryIsSafe)nextFailed.add(index);else{nextFailed.delete(index);nextUncertain.add(index);}
     }else{nextFailed.delete(index);nextUncertain.delete(index);}
    }
    const batchLevelError=result.errors.find(e=>e.row===0);
    if(batchLevelError){indexes.forEach(i=>{if(!rowErrorIndexes.has(i))nextUncertain.add(i);});errors.push({row:0,message:batchLevelError.message});persist(false);break;}
    if(!result.ok&&result.errors.length===0){indexes.forEach(i=>nextUncertain.add(i));errors.push({row:0,message:result.message});persist(false);break;}
    processed+=batch.length;persist(false);
   }
   const record=persist(true);
   const summary={ok:record.failedIndexes.length===0&&record.uncertainIndexes.length===0,dataset:d.key,imported:record.imported,skipped:record.skipped,deferred:record.deferred,errors:record.errors,message:record.failedIndexes.length||record.uncertainIndexes.length?"Importación parcial: quedan filas para revisar o reintentar.":"Importación completada correctamente.",credentials};
   setOutcomes(o=>({...o,[d.key]:summary}));
   setPreflightReport(null);
   if(record.imported)router.refresh();
  }catch(e){setError(e instanceof Error?e.message:"No se pudo completar la importación.");setProgress(p=>p?{...p,label:"Proceso interrumpido. El avance quedó guardado; las filas inciertas no se reintentarán automáticamente."}:p);}
  finally{setBusy("");}
 }
 const stages=[...new Set(visible.map(d=>d.stage))];
  const staffProfileOptions=[{key:"teacher",roleKey:"teacher",label:"Docentes"},{key:"prefect",roleKey:"prefect",label:"Preceptores"},{key:"administrative",roleKey:"administrative",label:"Administrativos"},{key:"institution_admin",roleKey:"institution_admin",label:"Administradores institucionales"},{key:"director:rector",roleKey:"director",subprofile:"Rector",label:"Directivos · Rector"},{key:"director:vicerrector",roleKey:"director",subprofile:"Vicerrector",label:"Directivos · Vicerrector"},{key:"director:director_deportes",roleKey:"director",subprofile:"Director de Deportes",label:"Directivos · Director de Deportes"},{key:"director:director_proyectos",roleKey:"director",subprofile:"Director de Proyectos",label:"Directivos · Director de Proyectos"},{key:"director:representante_legal",roleKey:"director",subprofile:"Representante Legal",label:"Directivos · Representante Legal"},{key:"director:pedagoga",roleKey:"director",subprofile:"Pedagoga",label:"Directivos · Pedagoga"}];
 const staffProfileKey=(row:Row)=>{const role=(row.role_key??"").trim().toLowerCase();if(role!=="director")return role;const subprofile=(row.subprofile??"").trim();return staffProfileOptions.find(profile=>profile.roleKey==="director"&&profile.subprofile===subprofile)?.key??"director:unrecognized";};
 return <div className="space-y-6">
  <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-950"><div className="flex items-center gap-2 font-semibold"><ShieldCheck size={18}/> Alcance institucional</div><p className="mt-1 leading-6">{platformSuperadmin?"Superadministrador · paquete institucional de 14 CSV. Carga, dependencias y preinforme de solo lectura; no se escriben registros ni se crean identidades.":readOnly?"Modo Superadministrador · revisión previa de solo lectura. No se importan registros ni se envían invitaciones.":"La importación se ejecuta directamente en esta institución. Las cuentas .test se crean sin correo y sus credenciales se exportan al finalizar."}</p></div>
  {isFictionalPackage&&<div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><strong>Paquete ficticio detectado · solo para pruebas</strong><p className="mt-1">Este conjunto contiene datos marcadores, DNI NO-VALIDO-PRUEBA y correos @edunexa.test que no reciben mensajes. No debe cargarse en una institución con datos reales. Las invitaciones con ese dominio se bloquearán; los permisos de autorización de tutores se mantienen desactivados por seguridad.</p><label className="mt-3 flex items-start gap-2 font-medium"><input type="checkbox" checked={fictionalAcknowledged} onChange={e=>setFictionalAcknowledged(e.target.checked)} className="mt-1"/>Confirmo que la institución seleccionada es un entorno de pruebas aislado, sin datos reales, y acepto que las invitaciones .test no se enviarán.</label></div>}
  {!platformSuperadmin&&<>
  <section className="rounded-xl border border-slate-200 bg-white p-4"><h2 className="mb-2 text-sm font-semibold text-slate-800">Usuarios y perfiles a incluir</h2><p className="mb-3 text-xs text-slate-500">Elegí uno o varios grupos. Sólo se mostrarán y procesarán los archivos seleccionados.</p><div className="grid gap-2 sm:grid-cols-3">{[{key:"alumnos",label:"Alumnos"},{key:"personal_institucional",label:"Personal institucional"},{key:"tutores",label:"Tutores"}].map(item=><label key={item.key} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm"><input type="checkbox" checked={selectedUserTypes.includes(item.key)} onChange={event=>{setSelectedUserTypes(current=>event.target.checked?[...current,item.key]:current.filter(key=>key!==item.key));setPreflightReport(null);setOutcomes({});}}/>{item.label}</label>)}</div><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={()=>setSelectedUserTypes(userKeys)} className="rounded-lg border border-violet-300 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-950">Todos los perfiles</button><button type="button" onClick={()=>{setSelectedUserTypes([]);setPreflightReport(null);setOutcomes({});}} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Limpiar selección</button></div>{selectedUserTypes.includes("alumnos")&&<div className="mt-3"><label htmlFor="edunexa-target-year" className="mb-1 block text-sm font-semibold text-slate-800">Ciclo lectivo de destino para alumnos</label><select id="edunexa-target-year" value={targetAcademicYear} onChange={e=>setSelectedAcademicYear(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" disabled={availableStudentYears.length===0}>{availableStudentYears.map(year=><option key={year.id} value={year.name}>{academicYearLabel(year.name)}</option>)}</select><p className="mt-1 text-xs text-slate-500">Se utiliza exclusivamente un ciclo lectivo registrado en esta institución. Si el ciclo elegido no tiene una división compatible, la matrícula queda pendiente.</p></div>}<p className="mt-2 text-xs text-slate-500">La selección limita qué archivos se procesan. Los demás datos de la institución no se modifican.</p></section>
  {selectedUserTypes.includes("personal_institucional")&&<section className="rounded-2xl border border-violet-200 bg-white p-4 shadow-sm"><div><h2 className="font-semibold text-slate-900">Perfiles de personal para incluir</h2><p className="mt-1 text-sm text-slate-600">Podés elegir uno, varios o todos. La selección filtra el informe previo y las acciones posteriores; no asigna ni modifica roles.</p></div><div className="mt-3 grid gap-2 sm:grid-cols-2">{staffProfileOptions.map(profile=>{const loaded=files.personal_institucional?.rows;const count=loaded?loaded.filter(row=>staffProfileKey(row)===profile.key).length:null;return <label key={profile.key} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm"><span className="flex items-center gap-2"><input type="checkbox" checked={selectedStaffProfiles.includes(profile.key)} onChange={event=>{setSelectedStaffProfiles(current=>event.target.checked?[...current,profile.key]:current.filter(key=>key!==profile.key));setSelectedInvites(old=>({...old,personal_institucional:[]}));setSelectedSynthetic(old=>({...old,personal_institucional:[]}));setPreflightReport(null);setOutcomes({});}}/>{profile.label}</span><strong className="text-xs text-slate-500">{count===null?"Esperando archivo":count+" detectados"}</strong></label>;})}</div><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={()=>{setSelectedStaffProfiles(staffProfileOptions.map(profile=>profile.key));setSelectedInvites(old=>({...old,personal_institucional:[]}));setPreflightReport(null);setOutcomes({});const entry=files.personal_institucional;if(entry)setSelectedSynthetic(old=>({...old,personal_institucional:entry.rows.map((row,index)=>({row,index})).filter(item=>(item.row.email??"").toLowerCase().endsWith(".test")&&staffProfileOptions.some(profile=>profile.key===staffProfileKey(item.row))).map(item=>item.index)}));}} className="rounded-lg border border-violet-300 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-950">Todos los perfiles</button><button type="button" disabled={!files.personal_institucional||!selectedStaffProfiles.length} onClick={()=>{const entry=files.personal_institucional;if(!entry)return;setSelectedSynthetic(old=>({...old,personal_institucional:entry.rows.map((row,index)=>({row,index})).filter(item=>(item.row.email??"").toLowerCase().endsWith(".test")&&selectedStaffProfiles.includes(staffProfileKey(item.row))).map(item=>item.index)}));}} className="rounded-lg bg-violet-800 px-3 py-2 text-xs font-semibold text-white disabled:bg-slate-300">Aplicar perfiles seleccionados</button><button type="button" onClick={()=>{setSelectedStaffProfiles([]);setSelectedInvites(old=>({...old,personal_institucional:[]}));setSelectedSynthetic(old=>({...old,personal_institucional:[]}));setPreflightReport(null);setOutcomes({});}} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Limpiar selección</button></div></section>}
  </>}
  <label className="flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-white px-5 py-8 text-center hover:border-violet-400"><FileUp size={30} className="text-violet-700"/><span className="font-semibold">{platformSuperadmin?"Seleccionar paquete institucional de 14 CSV desde ZIP, CSV o Excel (.xlsx)":"Seleccionar usuarios desde ZIP, CSV o Excel (.xlsx)"}</span><span className="text-sm text-slate-500">{platformSuperadmin?"Podés cargar los 14 CSV, archivos individuales o un ZIP con los nombres oficiales. Cada CSV hasta 2 MB; paquete descomprimido máximo 10 MB.":"Podés cargar solo alumnos.csv, personal_institucional.csv, tutores.csv, varios de ellos o un ZIP que los contenga. No necesitás los 14 archivos. ZIP máximo 2 MB; cada CSV hasta 2 MB descomprimido."}</span><input type="file" accept=".zip,application/zip,.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple className="sr-only" onChange={e=>{void selectFiles(e.target.files);e.currentTarget.value="";}}/></label>
  <section className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
   <div className="flex flex-wrap items-start justify-between gap-3">
    <div><h2 className="font-semibold text-slate-900">Informe previo de preimportación</h2><p className="mt-1 max-w-3xl text-sm text-slate-600">Consulta permisos efectivos y compara referencias y duplicados con los datos existentes de esta institución. No importa, invita, modifica ni resetea usuarios.</p></div>
    <button type="button" onClick={()=>void runPreflight()} disabled={preflightBusy||!Object.keys(files).length} className="inline-flex items-center gap-2 rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{preflightBusy?<Loader2 size={16} className="animate-spin"/>:<ShieldCheck size={16}/>} {preflightBusy?"Generando informe…":"Generar informe de solo lectura"}</button>
   </div>
   {preflightReport?.ok&&<div className="mt-4 space-y-3">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
     <div className="rounded-lg bg-slate-50 p-3"><strong className="block text-xl text-slate-900">{preflightReport.totals.files}/{platformSuperadmin?14:3}</strong><span className="text-xs text-slate-600">Archivos analizados</span></div>
     <div className="rounded-lg bg-emerald-50 p-3"><strong className="block text-xl text-emerald-800">{preflightReport.totals.importable}</strong><span className="text-xs text-emerald-800">Importables</span></div>
     <div className="rounded-lg bg-slate-100 p-3"><strong className="block text-xl text-slate-800">{preflightReport.totals.skipped}</strong><span className="text-xs text-slate-600">Omitidos</span></div>
     <div className="rounded-lg bg-amber-50 p-3"><strong className="block text-xl text-amber-800">{preflightReport.totals.deferred}</strong><span className="text-xs text-amber-800">Diferidos</span></div>
     <div className="rounded-lg bg-rose-50 p-3"><strong className="block text-xl text-rose-800">{preflightReport.totals.blocked}</strong><span className="text-xs text-rose-800">Bloqueados</span></div>
    </div>
    <p className="text-xs text-slate-600">Institución: <strong>{preflightReport.institution}</strong> · Filas analizadas: {preflightReport.totals.rows} · Archivos faltantes: {preflightReport.missing_files.length}</p>
    <p className="text-xs text-slate-600">Permisos efectivos: institution.manage {preflightReport.permissions.institution_manage?"✓":"FALTA"} · students.manage {preflightReport.permissions.students_manage?"✓":"FALTA"} · memberships.manage {preflightReport.permissions.memberships_manage?"✓":"FALTA"}</p>
    {preflightReport.missing_files.length>0&&<p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">{platformSuperadmin?"Conjuntos no incluidos en el paquete: ":"Faltan archivos de usuario: "}{preflightReport.missing_files.join(", ")}.</p>}
    <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="min-w-full text-left text-xs"><thead className="bg-slate-50 text-slate-600"><tr><th className="p-2">Archivo / etapa</th><th className="p-2">Filas</th><th className="p-2">Importables</th><th className="p-2">Omitidos</th><th className="p-2">Diferidos</th><th className="p-2">Bloqueados</th></tr></thead><tbody>{preflightReport.datasets.map(item=><tr key={item.key} className="border-t border-slate-100"><td className="p-2 font-medium text-slate-800">{item.label}</td><td className="p-2 tabular-nums">{item.total}</td><td className="p-2 text-emerald-700">{item.importable}</td><td className="p-2">{item.skipped}</td><td className="p-2 text-amber-700">{item.deferred}</td><td className="p-2 text-rose-700">{item.blocked}</td></tr>)}</tbody></table></div>
    <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-xs font-semibold text-slate-700">Ver observaciones por fila</summary><div className="mt-2 space-y-2">{preflightReport.datasets.filter(item=>item.issues.length).map(item=><div key={item.key}><strong className="text-xs text-slate-800">{item.label}</strong>{item.issues.map((issue,index)=><p key={index} className="mt-1 text-xs text-slate-600">Fila {issue.row} · {issue.status}: {issue.message}</p>)}</div>)}</div></details>
    <div className="rounded-lg border border-indigo-100 bg-indigo-50 p-3 text-xs text-indigo-950"><strong>Coordinación con el reseteo institucional:</strong> {preflightReport.user_reset_context.available?<>alcance estimado del reseteo general (sin tu cuenta): activas {preflightReport.user_reset_context.active}, invitadas {preflightReport.user_reset_context.invited}, suspendidas {preflightReport.user_reset_context.suspended}; cuentas globales Superadministrador protegidas: {preflightReport.user_reset_context.protected_global_accounts}.</>:<>{preflightReport.permissions.memberships_manage?"El alcance del reseteo no se consulta en esta revisión; esto no indica falta de permisos para importar.":"No tenés permiso memberships.manage para consultar el alcance de reseteo."}</>} El reseteo finaliza únicamente membresías de esta institución; no borra cuentas Auth, legajos, ciclos, cursos, divisiones ni historiales. Las otras instituciones y cuentas globales quedan protegidas; los duplicados académicos seguirán apareciendo hasta que se depuren por separado.</div>
    {preflightReport.limitations.map((item,index)=><p key={index} className="text-xs text-slate-500">• {item}</p>)}
   </div>}
   {preflightReport&&!preflightReport.ok&&<p className="mt-3 text-sm text-rose-700">{preflightReport.message}</p>}
  </section>
  {Object.keys(recoveries).length>0&&<div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><strong>Hay avances de importación guardados en este navegador.</strong><p className="mt-1 text-xs">Para recuperar filas pendientes después de recargar la página, seleccioná nuevamente el mismo archivo CSV. Se compara su huella digital; no se guardan los datos personales del archivo en el navegador.</p></div>}
  {error&&<p role="alert" className="flex gap-2 text-sm text-rose-700"><AlertCircle size={17}/>{error}</p>}
  {progress&&<section aria-live="polite" className="rounded-2xl border border-violet-200 bg-white p-4 shadow-sm">
   <div className="flex items-center justify-between gap-3"><div className="font-semibold text-slate-900">{busy?"Importación en curso":"Estado de la importación"}</div><span className="text-sm font-bold tabular-nums text-violet-800">{Math.round(progress.completed/progress.total*100)}%</span></div>
   <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Avance de importación" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.completed/progress.total*100)}><div className="h-full rounded-full bg-violet-600 transition-all duration-300" style={{width:Math.round(progress.completed/progress.total*100)+"%"}}/></div>
   <p className="mt-2 text-sm text-slate-600">{progress.label}</p>
   <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.imported}</strong>Importados</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.skipped}</strong>Omitidos</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.deferred}</strong>Pendientes</div><div className="rounded-lg bg-slate-50 p-2"><strong className="block text-base text-slate-900">{progress.errors}</strong>Errores</div></div>
   {!busy&&<p className={`mt-3 rounded-lg px-3 py-2 text-sm font-medium ${progress.errors?"bg-amber-50 text-amber-900":"bg-emerald-50 text-emerald-800"}`}>{progress.errors?"La etapa terminó con observaciones. Consultá el detalle de errores en el resultado de abajo.":"La etapa terminó correctamente. Se procesaron todos los registros seleccionados."}</p>}
  </section>}
  {stages.map(stage=><section key={stage} className="space-y-3"><h2 className="text-xs font-bold uppercase tracking-widest text-slate-500">{(readOnly||syntheticOnly)&&stage==="5 · Invitaciones"?"5 · Padrón de personal y tutores":stage}</h2><div className="grid gap-3 lg:grid-cols-2">{visible.filter(d=>d.stage===stage).map(d=>{const entry=files[d.key],issues=entry?validate(d,entry.rows):[],deps=entry?dependencies(d):[],out=outcomes[d.key];return <article key={d.key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-slate-900">{d.label}</h3><p className="mt-1 text-sm text-slate-500">{syntheticOnly?"Cuentas ficticias .test; alta directa y membresía activa sin correos ni invitaciones.":readOnly&&["personal_institucional","tutores"].includes(d.key)?"Datos del padrón para cotejo; no se envían invitaciones.":d.detail}</p></div><FileSpreadsheet size={20} className="text-slate-400"/></div><p className="mt-3 text-xs text-slate-500">{d.file}</p>{entry?<div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm"><strong>{entry.rows.length}</strong> filas disponibles · {issues.length+deps.length===0?<span className="text-emerald-700">Validación local sin errores</span>:<span className="text-rose-700">{issues.length+deps.length} observaciones</span>}{[...issues,...deps].slice(0,4).map((v,i)=><p key={i} className="mt-1 text-xs text-rose-700">{v}</p>)}</div>:<p className="mt-3 text-xs text-slate-400">Archivo no seleccionado</p>}{entry&&entry.rows.length>0&&<details className="mt-2 rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-xs font-semibold text-slate-700">Previsualizar primeras 3 filas</summary><div className="mt-2 overflow-x-auto"><table className="min-w-full text-left text-xs"><thead><tr>{Object.keys(entry.rows[0]).slice(0,5).map(k=><th key={k} className="border-b px-2 py-1 font-semibold text-slate-500">{k}</th>)}</tr></thead><tbody>{entry.rows.slice(0,3).map((row,i)=><tr key={i}>{Object.keys(entry.rows[0]).slice(0,5).map(k=><td key={k} className="max-w-32 truncate border-b px-2 py-1 text-slate-700">{row[k]}</td>)}</tr>)}</tbody></table></div></details>}{recoveries[d.key]&&entry&&recoveries[d.key].fingerprint!==entry.fingerprint&&<div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"><strong>Archivo corregido detectado</strong><p className="mt-1">Se compararán las claves únicas guardadas. Solo podrán reintentarse filas que habían fallado; las ya resueltas se conservarán y las inciertas seguirán bloqueadas. Si cambiaste una clave o agregaste registros, se detendrá la importación para revisión manual.</p></div>}{recoveries[d.key]&&entry&&recoveries[d.key].fingerprint===entry.fingerprint&&<div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"><strong>Recuperación guardada</strong><p className="mt-1">{recoveries[d.key].completed} de {recoveries[d.key].rowCount} filas resueltas · {recoveries[d.key].failedIndexes.length} para reintentar · {recoveries[d.key].uncertainIndexes.length} con resultado incierto.</p>{recoveries[d.key].uncertainIndexes.length>0&&<p className="mt-1">Las filas inciertas no se reenvían automáticamente para evitar duplicados. Requieren revisión manual.</p>}<p className="mt-1">Conciliadas manualmente: {recoveries[d.key].reconciledIndexes?.length??0}.</p></div>}{recoveries[d.key]&&entry&&recoveries[d.key].fingerprint===entry.fingerprint&&recoveries[d.key].uncertainIndexes.length>0&&<div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-950"><strong>Conciliación manual requerida</strong><p className="mt-1">Cada fila incierta debe verificarse en el padrón institucional antes de decidir. No se modifica ningún dato desde esta confirmación.</p>{recoveries[d.key].uncertainIndexes.map(index=><div key={index} className="mt-2 rounded-lg border border-rose-200 bg-white p-2"><p className="font-semibold">Fila {index+2}: {entry.rows[index]?.[d.unique]??"clave no disponible"}</p><p className="mt-1 text-slate-600">{recoveries[d.key].errors.find(e=>e.row===index+2)?.message??"Resultado sin confirmar."}</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={()=>setRecoveries(old=>{const current=old[d.key];if(!current)return old;const uncertain=current.uncertainIndexes.filter(i=>i!==index);return {...old,[d.key]:{...current,uncertainIndexes:uncertain,reconciledIndexes:[...(current.reconciledIndexes??[]),index],completed:current.rowCount-current.failedIndexes.length-uncertain.length,errors:current.errors.filter(e=>e.row!==index+2),finished:uncertain.length===0&&current.failedIndexes.length===0,updatedAt:new Date().toISOString()}};})} className="rounded-md border border-emerald-300 px-2 py-1 font-semibold text-emerald-800">Verifiqué que ya existe / no se reimporta</button>{!(d.key==="alumnos"&&recoveries[d.key].errors.some(e=>e.row===index+2&&e.message.includes("Legajo creado; matrícula pendiente")))&&<button type="button" onClick={()=>setRecoveries(old=>{const current=old[d.key];if(!current)return old;const uncertain=current.uncertainIndexes.filter(i=>i!==index);return {...old,[d.key]:{...current,uncertainIndexes:uncertain,failedIndexes:[...current.failedIndexes,index],completed:current.rowCount-current.failedIndexes.length-1-uncertain.length,finished:false,updatedAt:new Date().toISOString()}};})} className="rounded-md border border-violet-300 px-2 py-1 font-semibold text-violet-800">Verifiqué que no existe; permitir reintento</button>}{d.key==="alumnos"&&recoveries[d.key].errors.some(e=>e.row===index+2&&e.message.includes("Legajo creado; matrícula pendiente"))&&<p className="mt-2 text-xs font-medium text-rose-800">El legajo ya existe. No se habilita reintento automático porque no resolvería la matrícula y podría confundir el estado. La matrícula debe regularizarse por separado.</p>}</div></div>)}</div>}
 {syntheticOnly&&entry&&["alumnos","personal_institucional","tutores"].includes(d.key)&&<div className="mt-3 space-y-3 rounded-xl border border-violet-200 bg-violet-50 p-3">
  <div><p className="text-sm font-semibold text-violet-950">Preparación de membresías sintéticas (sin invitación)</p><p className="mt-1 text-xs text-violet-900">Crea directamente las cuentas Auth ficticias .test, activa su membresía y asigna el perfil. No envía invitaciones ni correos. Las contraseñas se entregan una sola vez para exportarlas.</p></div>
<div className="flex flex-wrap gap-2"><button type="button" onClick={()=>setSelectedSynthetic(old=>({...old,[d.key]:entry.rows.map((row,index)=>({row,index})).filter(item=>(item.row.email??"").toLowerCase().endsWith(".test")).map(item=>item.index)}))} className="rounded-lg border border-violet-300 bg-white px-3 py-2 text-xs font-semibold text-violet-950">Seleccionar todas las cuentas .test</button><button type="button" onClick={()=>setSelectedSynthetic(old=>({...old,[d.key]:[]}))} className="rounded-lg border border-violet-300 bg-white px-3 py-2 text-xs font-semibold text-violet-950">Quitar selección</button></div>
  <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg bg-white p-2">{entry.rows.map((row,index)=>(row.email??"").toLowerCase().endsWith(".test")?<label key={index} className="flex items-start gap-2 border-b border-slate-100 px-2 py-2 text-xs last:border-0"><input type="checkbox" checked={(selectedSynthetic[d.key]??[]).includes(index)} onChange={event=>setSelectedSynthetic(old=>({...old,[d.key]:event.target.checked?[...(old[d.key]??[]),index]:(old[d.key]??[]).filter(i=>i!==index)}))}/><span><strong>{row.first_name} {row.last_name}</strong><span className="block text-slate-500">{row.email} · Fila {index+2}</span></span></label>:null)}</div>
  <input value={syntheticReason} onChange={event=>setSyntheticReason(event.target.value)} maxLength={1000} placeholder="Referencia del lote (opcional)" className="w-full rounded-lg border border-violet-200 bg-white px-3 py-2 text-xs"/>
  <button type="button" disabled={Boolean(syntheticBusy)||Boolean(busy)} onClick={()=>void prepareSelectedSynthetic(d)} className="w-full rounded-lg bg-violet-800 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{syntheticBusy===d.key?"Creando cuentas…":(selectedSynthetic[d.key]?.length?("Crear "+selectedSynthetic[d.key].length+" cuentas ficticias"):"Crear todas las cuentas .test habilitadas por el informe previo")}</button>
 </div>}
{!platformSuperadmin&&!readOnly&&!syntheticOnly&&entry&&["personal_institucional","tutores"].includes(d.key)&&<div className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
 <div><p className="text-sm font-semibold text-amber-950">Invitaciones bajo decisión del administrador</p><p className="mt-1 text-xs text-amber-900">Importar el padrón no envía correos. Elegí individualmente a quién invitar o seleccioná todas las filas habilitadas. El envío ocurre solo al presionar el botón.</p></div>
 <div className="flex flex-wrap gap-2"><button type="button" onClick={()=>setSelectedInvites(old=>({...old,[d.key]:entry.rows.map((_,i)=>i).filter(i=>!(entry.rows[i]?.email??"").toLowerCase().endsWith(".test")&&(d.key!=="personal_institucional"||selectedStaffProfiles.includes((entry.rows[i]?.role_key??"").trim().toLowerCase())))}))} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-950">Seleccionar todas</button><button type="button" onClick={()=>setSelectedInvites(old=>({...old,[d.key]:[]}))} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-950">Quitar selección</button></div>
 <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg bg-white p-2">{entry.rows.map((row,index)=>(d.key!=="personal_institucional"||selectedStaffProfiles.includes(staffProfileKey(row)))?<label key={index} className="flex items-start gap-2 rounded-md border-b border-slate-100 px-2 py-2 text-xs text-slate-700 last:border-0"><input type="checkbox" checked={(selectedInvites[d.key]??[]).includes(index)} onChange={event=>setSelectedInvites(old=>({...old,[d.key]:event.target.checked?[...(old[d.key]??[]),index]:(old[d.key]??[]).filter(i=>i!==index)}))} className="mt-0.5"/><span><strong>{row.first_name} {row.last_name}</strong><span className="block text-slate-500">{row.email} · Fila {index+2}</span></span></label>:null)}</div>
 <button type="button" disabled={Boolean(inviteBusy)||Boolean(busy)||!(selectedInvites[d.key]?.length)} onClick={()=>void sendSelectedInvitations(d)} className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-700 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{inviteBusy===d.key?<Loader2 size={16} className="animate-spin"/>:null}Enviar {selectedInvites[d.key]?.length??0} invitaciones seleccionadas</button>
 </div>}{out&&<div className={`mt-3 rounded-lg p-3 text-sm ${out.ok?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-900"}`}><div className="flex items-center gap-2 font-semibold">{out.ok?<CheckCircle2 size={16}/>:<AlertCircle size={16}/>} {out.message}</div><p className="mt-1">Importados {out.imported} · Omitidos {out.skipped} · Pendientes {out.deferred} · Errores {out.errors.length}</p>{out.errors.slice(0,4).map((x,i)=><p key={i} className="mt-1 text-xs">Fila {x.row}: {x.message}</p>)}{(out.credentials?.length??0)>0&&<button type="button" onClick={()=>{const rows=[["external_id","email","password","role_key"],...(out.credentials??[]).map(c=>[c.external_id,c.email,c.password,c.role_key])];const csv=rows.map(row=>row.map(value=>"\""+String(value).replaceAll("\"","\"\"")+"\"").join(",")).join("\r\n");const url=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));const link=document.createElement("a");link.href=url;link.download="EDUNEXA_credenciales_"+d.key+".csv";link.click();URL.revokeObjectURL(url);}} className="mt-3 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white">Descargar credenciales ({out.credentials?.length??0})</button>}</div>}{!platformSuperadmin&&!readOnly&&!syntheticOnly&&!["personal_institucional","tutores"].includes(d.key)&&<button type="button" disabled={!entry||entry.rows.length===0||Boolean(busy)||Boolean(recoveries[d.key]&&recoveries[d.key].fingerprint===entry?.fingerprint&&recoveries[d.key].failedIndexes.length===0)} onClick={()=>void run(d)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300">{busy===d.key?<Loader2 size={16} className="animate-spin"/>:null}{recoveries[d.key]&&recoveries[d.key].fingerprint!==entry?.fingerprint?"Conciliar archivo corregido":(recoveries[d.key]?.fingerprint===entry?.fingerprint&&recoveries[d.key].failedIndexes.length>0?"Reintentar solo filas con error":"Importar esta etapa")}</button>}</article>;})}</div></section>)}
  {syntheticOnly&&files.personal_institucional&&<section className="rounded-xl border border-violet-200 bg-white p-4 shadow-sm"><div><h2 className="font-semibold text-slate-900">Distribución de perfiles detectados</h2><p className="mt-1 text-sm text-slate-600">Conteo calculado directamente desde role_key de las 38 filas; no asigna ni modifica perfiles.</p></div>{(()=>{const rows=files.personal_institucional.rows;const expected=[{key:"teacher",label:"Docentes",count:20},{key:"prefect",label:"Preceptores",count:5},{key:"administrative",label:"Administrativos",count:4},{key:"institution_admin",label:"Administradores institucionales",count:3},{key:"director",label:"Directivos",count:6}];const counts=new Map<string,number>();for(const row of rows){const key=(row.role_key??"").trim().toLowerCase();counts.set(key,(counts.get(key)??0)+1);}const known=new Set(expected.map(item=>item.key));const unknown=[...counts.entries()].filter(([key])=>!known.has(key));const total=expected.reduce((sum,item)=>sum+(counts.get(item.key)??0),0);const valid=rows.length===38&&total===38&&unknown.length===0&&expected.every(item=>(counts.get(item.key)??0)===item.count);return <><div className="mt-3 grid gap-2 sm:grid-cols-2">{expected.map(item=>{const actual=counts.get(item.key)??0;const ok=actual===item.count;return <div key={item.key} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm"><span className="text-slate-700">{item.label}</span><strong className={ok?"text-emerald-700":"text-rose-700"}>{actual} / {item.count}</strong></div>;})}</div>{unknown.length>0&&<div className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><strong>Perfiles no reconocidos</strong>{unknown.map(([key,count])=><p key={key}>{key||"(vacío)"}: {count}</p>)}</div>}<div className={`mt-3 rounded-lg p-3 text-sm ${valid?"bg-emerald-50 text-emerald-800":"bg-rose-50 text-rose-800"}`}><strong>{valid?"Distribución coincidente: 38 de 38 registros.":"Distribución pendiente de corrección: no avanzar con la carga."}</strong><p className="mt-1">Total de filas: {rows.length} · Perfiles reconocidos: {total}.</p></div></>;})()}</section>}
  <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600"><summary className="cursor-pointer font-semibold text-slate-800">Reglas, orden y límites de importación</summary><ul className="mt-3 list-disc space-y-1 pl-5"><li>Seleccioná Alumnos, Personal institucional, Tutores o «Todos los perfiles». Los legajos y cuentas se importan aunque todavía no exista una división; la matrícula queda pendiente hasta asociarla al ciclo, curso y división correctos.</li><li>Los duplicados se omiten o informan; no se sobrescriben automáticamente.</li><li>Las invitaciones crean cuentas pendientes mediante el flujo existente. Se procesan hasta 20 por lote y además rige el límite horario del servicio.</li><li>Los vínculos tutor-alumno quedan pendientes hasta que la cuenta esté confirmada y aprobada.</li><li>Las asignaciones de personal son propuestas; requieren asociación con membresías activas.</li><li>El proceso no es una transacción global. Revisá los resultados antes de reintentar.</li><li>Los DNI ficticios marcados NO-VALIDO-PRUEBA no se importan.</li></ul></details>
 </div>;
}

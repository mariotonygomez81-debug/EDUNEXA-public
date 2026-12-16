"use server";

import { revalidatePath } from "next/cache";
import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

type Row=Record<string,string>;
type Outcome={ok:boolean;dataset:string;imported:number;skipped:number;deferred:number;errors:{row:number;message:string}[];message:string;mappings?:{source_external_id:string;target_type:string;target_id:string;target_roles?:string[]}[];credentials?:{external_id:string;email:string;password:string;role_key:string}[]};
const clean=(v:unknown)=>typeof v==="string"?v.trim():"";
const IMPORT_TRACE_VERSION = "1.0.0";
type ImportIdentityMapping = { source_external_id:string; target_type:string; target_id:string; [key:string]:unknown };
async function readInstitutionImportMappings(supabase:Awaited<ReturnType<typeof createClient>>,institutionId:string,datasets:string[]){
 const rpcClient=supabase as unknown as {rpc:(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:{message:string}|null}>};
 const {data,error}=await rpcClient.rpc("resolve_institution_import_mappings",{p_institution_id:institutionId,p_datasets:datasets});
 if(error||!Array.isArray(data))throw new Error("No se pudieron recuperar las correspondencias externas de las etapas anteriores.");
 const result=new Map<string,Map<string,ImportIdentityMapping>>();
 for(const entry of data){
  if(!entry||typeof entry!=="object")continue;
  const item=entry as {trace?:{dataset?:string;external_to_internal?:ImportIdentityMapping[]}};
  const dataset=item.trace?.dataset;
  if(!dataset||!Array.isArray(item.trace?.external_to_internal))continue;
  const map=result.get(dataset)??new Map<string,ImportIdentityMapping>();
  for(const mapping of item.trace.external_to_internal)if(mapping&&typeof mapping.source_external_id==="string"&&typeof mapping.target_id==="string"&&mapping.target_id)map.set(mapping.source_external_id,mapping);
  result.set(dataset,map);
 }
 return result;
}
async function persistImportTrace(
 supabase: Awaited<ReturnType<typeof createClient>>,
 institutionId: string,
 slug: string,
 dataset: string,
 rows: Row[],
 outcome: Outcome,
) {
 const mappings: { source_external_id: string; target_type: string; target_id: string; target_status?: string; target_roles?: string[]; [key: string]: unknown }[] = [...(outcome.mappings??[])];
 const addMapping=(source:string,targetType:string,targetId:string)=>{
  if(source && !source.includes("@") && source.length<=128 && targetId) mappings.push({source_external_id:source,target_type:targetType,target_id:targetId});
 };
 if (dataset === "ciclos_lectivos") {
  const {data}=await supabase.from("academic_years").select("id,name").eq("institution_id",institutionId);
  const byName=new Map((data??[]).map(item=>[item.name,item.id]));
  for(const row of rows) addMapping(clean(row.academic_year),"academic_year",byName.get(clean(row.academic_year))??"");
 } else if (dataset === "sedes") {
  const {data}=await supabase.from("campuses").select("id,code").eq("institution_id",institutionId);
  const byCode=new Map((data??[]).map(item=>[item.code,item.id]));
  for(const row of rows) addMapping(clean(row.campus_code),"campus",byCode.get(clean(row.campus_code))??"");
 } else if (dataset === "niveles") {
  const {data}=await supabase.from("education_levels").select("id,code").eq("institution_id",institutionId);
  const byCode=new Map((data??[]).map(item=>[item.code,item.id]));
  for(const row of rows) addMapping(clean(row.level_code),"education_level",byCode.get(clean(row.level_code))??"");
 } else if (dataset === "materias") {
  const {data}=await supabase.from("subjects").select("id,code").eq("institution_id",institutionId);
  const byCode=new Map((data??[]).map(item=>[item.code,item.id]));
  for(const row of rows) addMapping(clean(row.subject_code).toUpperCase(),"subject",byCode.get(clean(row.subject_code).toUpperCase())??"");
 } else if (dataset === "cursos") {
  const [{data:courses},{data:levels}]=await Promise.all([
   supabase.from("courses").select("id,name,grade_number,level_id").eq("institution_id",institutionId),
   supabase.from("education_levels").select("id,code").eq("institution_id",institutionId),
  ]);
  const levelIds=new Map((levels??[]).map(item=>[item.code,item.id]));
  for(const row of rows){
   const levelId=levelIds.get(clean(row.level_code));
   const found=(courses??[]).filter(item=>item.level_id===levelId&&item.name===clean(row.name)&&item.grade_number===Number(row.grade_number));
   if(found.length===1)addMapping(clean(row.course_code),"course",found[0].id);
  }
 } else if (dataset === "divisiones") {
  const [{data:divisions},{data:courses},{data:years},{data:levels}]=await Promise.all([
   supabase.from("divisions").select("id,name,course_id,academic_year_id").eq("institution_id",institutionId),
   supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",institutionId),
   supabase.from("academic_years").select("id,name").eq("institution_id",institutionId),
   supabase.from("education_levels").select("id,code").eq("institution_id",institutionId),
  ]);
  const levelIds=new Map((levels??[]).map(item=>[item.code,item.id]));
  for(const row of rows){
   const levelId=levelIds.get(clean(row.course_level_code));
   const courseMatches=(courses??[]).filter(item=>item.level_id===levelId&&item.grade_number===Number(row.course_grade_number));
   const yearId=(years??[]).find(item=>item.name===clean(row.academic_year))?.id;
   const matches=courseMatches.length===1?(divisions??[]).filter(item=>item.course_id===courseMatches[0].id&&item.academic_year_id===yearId&&item.name===clean(row.name)):[];
   if(matches.length===1)addMapping(clean(row.division_code),"division",matches[0].id);
  }
 } else if (dataset === "materias_por_curso") {
  const [{data:assignments},{data:courses},{data:subjects},{data:levels}]=await Promise.all([
   supabase.from("course_subjects").select("id,course_id,subject_id").eq("institution_id",institutionId),
   supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",institutionId),
   supabase.from("subjects").select("id,code").eq("institution_id",institutionId),
   supabase.from("education_levels").select("id,code").eq("institution_id",institutionId),
  ]);
  const levelIds=new Map((levels??[]).map(item=>[item.code,item.id]));
  for(const row of rows){
   const levelId=levelIds.get(clean(row.course_level_code));
   const courseMatches=(courses??[]).filter(item=>item.level_id===levelId&&item.grade_number===Number(row.course_grade_number));
   const course=courseMatches.length===1?courseMatches[0]:null;
   const subjectId=(subjects??[]).find(item=>item.code===clean(row.subject_code))?.id;
   const assignment=course&&subjectId?(assignments??[]).find(item=>item.course_id===course.id&&item.subject_id===subjectId):null;
   if(assignment)addMapping(clean(row.course_code)+":"+clean(row.subject_code),"course_subject",assignment.id);
  }
 } else if (dataset === "periodos_calificacion_propuesta") {
  const [{data:periods},{data:years}]=await Promise.all([
   supabase.from("grading_periods").select("id,name,academic_year_id").eq("institution_id",institutionId),
   supabase.from("academic_years").select("id,name").eq("institution_id",institutionId),
  ]);
  for(const row of rows){
   const yearId=(years??[]).find(item=>item.name===clean(row.academic_year))?.id;
   const period=(periods??[]).find(item=>item.academic_year_id===yearId&&item.name===clean(row.name));
   if(period)addMapping(clean(row.academic_year)+":"+clean(row.name),"grading_period",period.id);
  }
 } else if (dataset === "alumnos") {
  const externalIds=[...new Set(rows.map(row=>clean(row.external_id)).filter(Boolean))];
  if(externalIds.length){
   const {data,error}=await supabase.from("students").select("id,external_id,status").eq("institution_id",institutionId).in("external_id",externalIds);
   if(error)throw new Error("No se pudieron recuperar los legajos por identificador externo.");
   const byExternalId=new Map((data??[]).map(item=>[item.external_id?.toLowerCase()??"",item]));
   for(const row of rows){
    const source=clean(row.external_id),target=byExternalId.get(source.toLowerCase());
    if(source&&!source.includes("@")&&source.length<=128&&target)mappings.push({source_external_id:source,target_type:"student",target_id:target.id,target_status:target.status});
   }
  }
 } else if (dataset === "vinculos_tutor_alumno") {
  const prior=await readInstitutionImportMappings(supabase,institutionId,["tutores","alumnos"]);
  const tutorMap=prior.get("tutores")??new Map<string,ImportIdentityMapping>();
  const studentMap=prior.get("alumnos")??new Map<string,ImportIdentityMapping>();
  const {data:guardianRows,error:guardianError}=await supabase.from("guardians").select("id,membership_id").eq("institution_id",institutionId);
  if(guardianError)throw new Error("No se pudieron resolver los tutores de la institución.");
  const guardianByMembership=new Map((guardianRows??[]).map(item=>[item.membership_id,item.id]));
  const {data:links,error:linksError}=await supabase.from("student_guardians").select("student_id,guardian_id,is_primary,can_view_grades,can_view_attendance,can_view_report_cards,created_at").eq("institution_id",institutionId);
  if(linksError)throw new Error("No se pudieron consultar las relaciones tutor-alumno.");
  const linkByPair=new Map((links??[]).map(item=>[item.student_id+"|"+item.guardian_id,item]));
  for(const row of rows){
   const guardianExternal=clean(row.guardian_external_id),studentExternal=clean(row.student_external_id);
   const tutor=tutorMap.get(guardianExternal),student=studentMap.get(studentExternal);
   const membershipId=tutor?.target_id??"",guardianId=guardianByMembership.get(membershipId),studentId=student?.target_id??"";
   if(!guardianExternal||!studentExternal||guardianExternal.includes("@")||studentExternal.includes("@")||guardianExternal.length>128||studentExternal.length>128||!membershipId||!guardianId||!studentId)continue;
   const link=linkByPair.get(studentId+"|"+guardianId);
   if(!link)continue;
   mappings.push({source_external_id:guardianExternal+":"+studentExternal,source_guardian_external_id:guardianExternal,source_student_external_id:studentExternal,target_type:"student_guardian",target_id:studentId+":"+guardianId,target_membership_id:membershipId,target_guardian_id:guardianId,target_student_id:studentId,target_status:"linked",target_membership_status:"active",is_primary:link.is_primary,can_view_grades:link.can_view_grades,can_view_attendance:link.can_view_attendance,can_view_report_cards:link.can_view_report_cards,relationship_created_at:link.created_at});
  }
 } else if (dataset === "asignaciones_personal_propuesta") {
  const prior=await readInstitutionImportMappings(supabase,institutionId,["personal_institucional","divisiones","materias_por_curso"]);
  const staffMap=prior.get("personal_institucional")??new Map<string,ImportIdentityMapping>();
  const divisionMap=prior.get("divisiones")??new Map<string,ImportIdentityMapping>();
  const subjectMap=prior.get("materias_por_curso")??new Map<string,ImportIdentityMapping>();
  const {data:assignments,error:assignmentError}=await supabase.from("staff_assignments").select("id,membership_id,assignment_type,division_id,course_subject_id,starts_on,ends_on").eq("institution_id",institutionId);
  if(assignmentError)throw new Error("No se pudieron consultar las asignaciones de personal.");
  for(const row of rows){
   const staffExternal=clean(row.staff_external_id),divisionExternal=clean(row.division_code),courseExternal=clean(row.course_code),subjectExternal=clean(row.subject_code),type=clean(row.assignment_type);
   const staff=staffMap.get(staffExternal),division=divisionExternal?divisionMap.get(divisionExternal):undefined;
   const courseSubject=courseExternal&&subjectExternal?subjectMap.get(courseExternal+":"+subjectExternal):undefined;
   const membershipId=staff?.target_id??"",divisionId=division?.target_id??null,courseSubjectId=courseSubject?.target_id??null;
   if(!staffExternal||staffExternal.includes("@")||staffExternal.length>128||divisionExternal.includes("@")||divisionExternal.length>128||courseExternal.includes("@")||courseExternal.length>128||subjectExternal.includes("@")||subjectExternal.length>128||!membershipId||!["teacher","prefect"].includes(type)||(type==="prefect"&&!divisionId)||(type==="teacher"&&!courseSubjectId))continue;
   const assignmentMatches=(assignments??[]).filter(item=>item.membership_id===membershipId&&item.assignment_type===type&&(type==="prefect"?item.division_id===divisionId:item.course_subject_id===courseSubjectId));
   if(assignmentMatches.length!==1)continue;
   const assignment=assignmentMatches[0];
   const today=new Date().toISOString().slice(0,10);
   const status=assignment.starts_on&&assignment.starts_on>today?"scheduled":assignment.ends_on&&assignment.ends_on<today?"ended":"active";
   mappings.push({source_external_id:[staffExternal,type,divisionExternal,courseExternal,subjectExternal].join(":"),source_staff_external_id:staffExternal,source_division_external_id:divisionExternal||null,source_course_external_id:courseExternal||null,source_subject_external_id:subjectExternal||null,target_type:"staff_assignment",target_id:assignment.id,assignment_type:type,target_membership_id:membershipId,target_membership_status:"active",target_division_id:divisionId,target_course_subject_id:courseSubjectId,target_status:status,starts_on:assignment.starts_on,ends_on:assignment.ends_on});
  }
 } else if (dataset === "personal_institucional" || dataset === "tutores") {
  if(!outcome.mappings?.length){
  const {data}=await supabase.functions.invoke("manage-institution-users",{body:{action:"list",slug}});
  if(Array.isArray(data?.users)){
   const byEmail=new Map((data.users as {membership_id:string;email:string;status:string;role_keys?:string[]}[]).map(item=>[item.email.toLowerCase(),item]));
   for(const row of rows){
    const target=byEmail.get(clean(row.email).toLowerCase());
    const source=clean(row.external_id);
    if(source&&target&&!source.includes("@")&&source.length<=128)mappings.push({source_external_id:source,target_type:dataset==="tutores"?"guardian_membership":"staff_membership",target_id:target.membership_id,target_status:target.status,target_roles:target.role_keys??[]});
   }
  }
  }
 }
 const trace = {
  process_version: IMPORT_TRACE_VERSION,
  dataset,
  occurred_at: new Date().toISOString(),
  source_rows: rows.length,
  imported: outcome.imported,
  skipped: outcome.skipped,
  pending: outcome.deferred,
  errors: outcome.errors.map(item => ({ row: item.row, message: item.message.replace(/[^\s@]+@[^\s@]+/g, "[correo omitido]").slice(0, 240) })),
  external_to_internal: mappings,
  mapping_coverage: mappings.length,
 };
 const rpcClient = supabase as unknown as { rpc: (name:string,args:Record<string,unknown>) => Promise<{data:unknown;error:{message:string}|null}> };
 const identity = createHash("sha256").update(JSON.stringify({ institutionId, dataset, rows, outcome, mappings })).digest("hex").slice(0,32);
 const batchId = identity.slice(0,8)+"-"+identity.slice(8,12)+"-"+identity.slice(12,16)+"-"+identity.slice(16,20)+"-"+identity.slice(20);
 const {data:{user}} = await supabase.auth.getUser();
 if(user && isPlatformSuperAdmin(user)){
  const {data,error}=await supabase.functions.invoke("manage-institution-users",{body:{
   action:"record_synthetic_import_trace",slug,batch_id:batchId,trace,
  }});
  if(error||data?.ok!==true)throw new Error(typeof data?.error==="string"?data.error:"No se pudo guardar la trazabilidad sintética de la importación.");
  return;
 }
 const { error } = await rpcClient.rpc("record_institution_import_trace", {
  p_institution_id: institutionId, p_batch_id: batchId, p_trace: trace,
 });
 if (error) throw new Error("No se pudo guardar la trazabilidad de la importación: " + error.message);
}

const dateOK=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(new Date(v+"T12:00:00Z").getTime())&&new Date(v+"T12:00:00Z").toISOString().slice(0,10)===v;
const subprofiles:Record<string,string>={Rector:"rector",Vicerrector:"vicerrector","Director de Deportes":"director_deportes","Director de Proyectos":"director_proyectos","Representante Legal":"representante_legal",Pedagoga:"pedagoga"};

export async function importInstitutionalRows(slug:string,dataset:string,rows:Row[]):Promise<Outcome>{
 const result=(message:string):Outcome=>({ok:false,dataset,imported:0,skipped:0,deferred:0,errors:[],message});
 if(!/^[a-z0-9-]{2,80}$/i.test(slug)||!Array.isArray(rows)||rows.length<1||rows.length>500)return result("Archivo inválido o supera 500 filas por etapa.");
 const supabase=await createClient();const {data:{user}}=await supabase.auth.getUser();
 if(!user||user.is_anonymous)return result("Iniciá sesión para importar.");
 const superadmin=isPlatformSuperAdmin(user);
 let inst:{id:string};
 let perms:Set<string>;
 if(superadmin){
  if(slug!=="01"||!["alumnos","personal_institucional","tutores"].includes(dataset))return result("El Superadministrador solo puede importar Alumnos, Personal y Tutores sintéticos en la institución de prueba 01.");
  if(rows.some(row=>!clean(row.email).toLowerCase().endsWith(".test")))return result("El modo de prueba admite exclusivamente correos ficticios con dominio .test; no se enviaron invitaciones.");
  const {data:context,error:contextError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"resolve_import_context",slug}});
  const state=context as {ok?:boolean;institution?:{id:string};permissions?:string[]}|null;
  if(contextError||state?.ok!==true||state.institution?.id!=="49a2c80a-6d53-40d9-b93e-4307fa82462b"||!Array.isArray(state.permissions)||!state.permissions.includes("memberships.manage"))return result("No se pudo verificar el contexto Superadministrador activo y autorizado para la institución de prueba 01.");
  inst={id:state.institution.id};
  perms=new Set(["institution.manage","students.manage","memberships.manage"].filter(permission=>state.permissions!.includes(permission)));
 }else{
  if(rows.some(row=>clean(row.email).toLowerCase().endsWith(".test")))return result("Las identidades .test solo pueden crearse desde Superadministrador en la institución de prueba 01.");
  const {data:ordinaryInstitution}=await supabase.from("institutions").select("id").eq("slug",slug).eq("status","active").maybeSingle();
  if(!ordinaryInstitution)return result("Institución inexistente o inactiva.");
  inst=ordinaryInstitution;
  const {data:membership}=await supabase.from("memberships").select("id").eq("institution_id",inst.id).eq("user_id",user.id).eq("status","active").maybeSingle();
  if(!membership)return result("No tenés acceso activo a esta institución.");
  perms=await getMembershipPermissions(supabase,membership.id);
 }
 const academic=["ciclos_lectivos","sedes","niveles","cursos","divisiones","materias","materias_por_curso","periodos_calificacion_propuesta"];
 if(academic.includes(dataset)&&!perms.has("institution.manage"))return result("Falta el permiso institution.manage.");
 if(dataset==="alumnos"&&!perms.has("students.manage"))return result("Falta el permiso students.manage.");
 if(["personal_institucional","tutores"].includes(dataset)&&!perms.has("memberships.manage"))return result("Falta el permiso memberships.manage.");
 if(dataset==="vinculos_tutor_alumno"&&!perms.has("students.manage"))return result("Falta el permiso students.manage.");
 if(dataset==="asignaciones_personal_propuesta"&&(!perms.has("institution.manage")||!perms.has("memberships.manage")))return result("Para asignar personal necesitás institution.manage y memberships.manage.");
 if(dataset==="personas_resumen"){
  const referenceOutcome: Outcome={ok:true,dataset,imported:0,skipped:rows.length,deferred:0,errors:[],message:"Archivo consolidado de referencia: no se importa para evitar duplicar entidades."};
  try { await persistImportTrace(supabase,inst.id,slug,dataset,rows,referenceOutcome); }
  catch (traceError) { return {...referenceOutcome,ok:false,message:traceError instanceof Error?traceError.message:"No se pudo guardar la trazabilidad del archivo de referencia."}; }
  return referenceOutcome;
 }

 let imported=0,skipped=0,deferred=0;const errors:Outcome["errors"]=[];const identityMappings:NonNullable<Outcome["mappings"]>=[];const credentials:NonNullable<Outcome["credentials"]>=[];
 const fail=(i:number,msg:string)=>errors.push({row:i+2,message:msg});
 try{
  if(dataset==="ciclos_lectivos"){
   for(let i=0;i<rows.length;i++){const r=rows[i],name=clean(r.academic_year),a=clean(r.starts_on),b=clean(r.ends_on);
    if(!name||!dateOK(a)||!dateOK(b)||b<=a){fail(i,"Ciclo o fechas inválidas.");continue;}
    const {data:old}=await supabase.from("academic_years").select("id").eq("institution_id",inst.id).eq("name",name).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.from("academic_years").insert({institution_id:inst.id,name,starts_on:a,ends_on:b,status:r.status==="closed"?"closed":r.status==="planned"?"planned":"active"});
    if(error)fail(i,"No se pudo crear el ciclo (posible ciclo activo o duplicado).");else imported++;
   }
  }else if(dataset==="sedes"){
   for(let i=0;i<rows.length;i++){const r=rows[i],code=clean(r.campus_code),name=clean(r.name);if(!code||name.length<2){fail(i,"Código o nombre de sede inválido.");continue;}
    const {data:old}=await supabase.from("campuses").select("id").eq("institution_id",inst.id).eq("code",code).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.rpc("create_campus",{p_institution_id:inst.id,p_name:name,p_code:code,p_address:clean(r.address)||undefined,p_phone:clean(r.phone)||undefined,p_is_main:r.is_main==="true"});
    if(error)fail(i,"No se pudo crear la sede.");else imported++;
   }
  }else if(dataset==="niveles"){
   for(let i=0;i<rows.length;i++){const r=rows[i],code=clean(r.level_code),name=clean(r.name),order=Number(r.sort_order);if(!code||name.length<2||!Number.isInteger(order)||order<1){fail(i,"Código, nombre u orden de nivel inválido.");continue;}
    const {data:old}=await supabase.from("education_levels").select("id").eq("institution_id",inst.id).eq("code",code).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.rpc("create_education_level",{p_institution_id:inst.id,p_name:name,p_code:code,p_sort_order:order});if(error)fail(i,"No se pudo crear el nivel.");else imported++;
   }
  }else if(dataset==="cursos"){
   const {data:levels}=await supabase.from("education_levels").select("id,code").eq("institution_id",inst.id);const map=new Map((levels??[]).map(x=>[x.code,x.id]));
   for(let i=0;i<rows.length;i++){const r=rows[i],level=map.get(clean(r.level_code)),name=clean(r.name),grade=Number(r.grade_number);if(!level||name.length<2||!Number.isInteger(grade)){fail(i,"Nivel no encontrado o curso inválido.");continue;}
    const {data:old}=await supabase.from("courses").select("id").eq("institution_id",inst.id).eq("level_id",level).eq("name",name).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.rpc("create_course",{p_institution_id:inst.id,p_level_id:level,p_name:name,p_grade_number:grade,p_shift:clean(r.shift)||undefined});if(error)fail(i,"No se pudo crear el curso.");else imported++;
   }
  }else if(dataset==="materias"){
   for(let i=0;i<rows.length;i++){const r=rows[i],code=clean(r.subject_code).toUpperCase(),name=clean(r.name);if(!/^[A-Z0-9_-]{2,20}$/.test(code)||name.length<2){fail(i,"Código o nombre de materia inválido.");continue;}
    const {data:old}=await supabase.from("subjects").select("id").eq("institution_id",inst.id).eq("code",code).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.rpc("create_subject",{p_institution_id:inst.id,p_name:name,p_code:code});if(error)fail(i,"No se pudo crear la materia.");else imported++;
   }
  }else if(dataset==="divisiones"){
   const [{data:courses},{data:years},{data:campuses},{data:levels}]=await Promise.all([
    supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",inst.id),
    supabase.from("academic_years").select("id,name,status").eq("institution_id",inst.id),
    supabase.from("campuses").select("id,code").eq("institution_id",inst.id),
    supabase.from("education_levels").select("id,code").eq("institution_id",inst.id)]);
   const levelIds=new Map((levels??[]).map(x=>[x.code,x.id]));
   for(let i=0;i<rows.length;i++){const r=rows[i],grade=Number(clean(r.course_grade_number)),levelId=levelIds.get(clean(r.course_level_code)),matches=(courses??[]).filter(x=>x.grade_number===grade&&x.level_id===levelId),course=matches.length===1?matches[0]:null,year=(years??[]).find(x=>x.name===clean(r.academic_year)),campus=(campuses??[]).find(x=>x.code===clean(r.campus_code));
    if(!course||!year||year.status==="closed"||!clean(r.name)){fail(i,"Curso/nivel/ciclo inexistente o ambiguo; revisá el código del curso y su nivel.");continue;}
    const {data:old}=await supabase.from("divisions").select("id").eq("institution_id",inst.id).eq("course_id",course.id).eq("academic_year_id",year.id).eq("name",clean(r.name)).maybeSingle();if(old){skipped++;continue;}
    if(clean(r.campus_code)&&!campus){fail(i,"Sede no encontrada para el código indicado.");continue;}
    const {error}=await supabase.rpc("create_division",{p_institution_id:inst.id,p_course_id:course.id,p_academic_year_id:year.id,p_campus_id:campus?.id??null,p_name:clean(r.name),p_capacity:Number(r.capacity)||null});if(error)fail(i,"No se pudo crear la división.");else imported++;
   }
  }else if(dataset==="materias_por_curso"){
   const [{data:courses},{data:subjects},{data:levels}]=await Promise.all([supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",inst.id),supabase.from("subjects").select("id,code").eq("institution_id",inst.id),supabase.from("education_levels").select("id,code").eq("institution_id",inst.id)]);
   const levelIds=new Map((levels??[]).map(x=>[x.code,x.id]));
   for(let i=0;i<rows.length;i++){const r=rows[i],levelId=levelIds.get(clean(r.course_level_code)),matches=(courses??[]).filter(x=>x.grade_number===Number(clean(r.course_grade_number))&&x.level_id===levelId),course=matches.length===1?matches[0]:null,subject=(subjects??[]).find(x=>x.code===clean(r.subject_code)),hours=Number(r.weekly_hours);
    if(!course||!subject||!Number.isFinite(hours)||hours<=0||hours>60){fail(i,"Curso/nivel, materia u horas semanales inválidos o ambiguos.");continue;}
    const {data:existingAssignment,error:existingAssignmentError}=await supabase.from("course_subjects").select("id").eq("institution_id",inst.id).eq("course_id",course.id).eq("subject_id",subject.id).maybeSingle();
    if(existingAssignmentError){fail(i,"No se pudo verificar si la materia ya estaba asignada.");continue;}
    if(existingAssignment){skipped++;continue;}
    const {error}=await supabase.rpc("assign_subject_to_course",{p_institution_id:inst.id,p_course_id:course.id,p_subject_id:subject.id,p_weekly_hours:hours});if(error)fail(i,"No se pudo asignar la materia.");else imported++;
   }
  }else if(dataset==="periodos_calificacion_propuesta"){
   const {data:years}=await supabase.from("academic_years").select("id,name").eq("institution_id",inst.id);
   for(let i=0;i<rows.length;i++){const r=rows[i],year=(years??[]).find(x=>x.name===clean(r.academic_year)),name=clean(r.name),a=clean(r.starts_on),b=clean(r.ends_on);
    if(!year||!name||!dateOK(a)||!dateOK(b)||b<a){fail(i,"Ciclo o fechas del período inválidos.");continue;}
    const {data:old}=await supabase.from("grading_periods").select("id").eq("institution_id",inst.id).eq("academic_year_id",year.id).eq("name",name).maybeSingle();if(old){skipped++;continue;}
    const {error}=await supabase.from("grading_periods").insert({institution_id:inst.id,academic_year_id:year.id,name,starts_on:a,ends_on:b,sort_order:Number(r.sort_order)||1});if(error)fail(i,"No se pudo crear el período.");else imported++;
   }
  }else if(dataset==="alumnos"){
   const [{data:divisions,error:divisionError},{data:courses,error:courseError},{data:years,error:yearError},{data:existing,error:studentError},{data:levels,error:levelError}]=await Promise.all([
    supabase.from("divisions").select("id,name,course_id,academic_year_id").eq("institution_id",inst.id),
    supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",inst.id),
    supabase.from("academic_years").select("id,name,starts_on").eq("institution_id",inst.id),
    supabase.from("students").select("id,student_number,external_id,status").eq("institution_id",inst.id),
    supabase.from("education_levels").select("id,code").eq("institution_id",inst.id)]);
   if(divisionError||courseError||yearError||studentError||levelError)throw new Error("No se pudo consultar la estructura o los legajos de la institución.");
   const levelIds=new Map((levels??[]).map(x=>[x.code,x.id]));
   const byExternalId=new Map((existing??[]).filter(x=>x.external_id).map(x=>[x.external_id!.toLowerCase(),x]));
   const byNumber=new Map((existing??[]).filter(x=>x.student_number).map(x=>[x.student_number!.toLowerCase(),x]));
   for(let i=0;i<rows.length;i++){
    const r=rows[i],externalId=clean(r.external_id),number=clean(r.student_number),first=clean(r.first_name),last=clean(r.last_name),birth=clean(r.birth_date),grade=Number(clean(r.course_grade_number)),levelId=levelIds.get(clean(r.course_level_code)),divName=clean(r.division_code).slice(-1),yearName=clean(r.academic_year);
    if(!externalId||externalId.includes("@")||externalId.length>128||!number||first.length<2||last.length<2||(birth&&!dateOK(birth))){fail(i,"Identificador externo, legajo, nombre, apellido o fecha inválidos.");continue;}
    const courseMatches=(courses??[]).filter(c=>c.grade_number===grade&&c.level_id===levelId),course=courseMatches.length===1?courseMatches[0]:null;
    const divisionMatches=course?(divisions??[]).filter(d=>d.name===divName&&d.course_id===course.id&&(!yearName||(years??[]).some(y=>y.id===d.academic_year_id&&y.name===yearName))):[];
    const division=divisionMatches.length===1?divisionMatches[0]:null;
    const byExternal=byExternalId.get(externalId.toLowerCase());
    const byCurrentNumber=byNumber.get(number.toLowerCase());
    if(byExternal&&byCurrentNumber&&byExternal.id!==byCurrentNumber.id){fail(i,"El identificador externo y el número de legajo apuntan a dos personas distintas; requiere conciliación.");continue;}
    if(byCurrentNumber&&byCurrentNumber.external_id&&byCurrentNumber.external_id.toLowerCase()!==externalId.toLowerCase()&&byCurrentNumber.external_id.toLowerCase()!==String(byCurrentNumber.student_number??"").toLowerCase()){
     fail(i,"El número de legajo ya pertenece a otra identidad externa.");continue;
    }
    const existingStudent=byExternal??byCurrentNumber;
    let studentId=existingStudent?.id;
    if(!studentId){
      const {data:student,error}=await supabase.from("students").insert({institution_id:inst.id,external_id:externalId,student_number:number,first_name:first,last_name:last,birth_date:birth||null,email:clean(r.email)||null,status:"active"}).select("id").single();
      if(error||!student){fail(i,"No se pudo crear el legajo; verificá si el identificador externo o el número ya existen.");continue;}
      studentId=student.id;imported++;
    }else{
      const {error:updateError}=await supabase.from("students").update({external_id:externalId,student_number:number,first_name:first,last_name:last,birth_date:birth||null,email:clean(r.email)||null}).eq("institution_id",inst.id).eq("id",studentId);
      if(updateError){fail(i,"No se pudo actualizar el legajo o el nuevo número ya está asignado a otra persona.");continue;}
      imported++;
      if(existingStudent?.student_number)byNumber.delete(existingStudent.student_number.toLowerCase());
    }
    const resolvedStudent={id:studentId,student_number:number,external_id:externalId,status:existingStudent?.status??"active"};
    byExternalId.set(externalId.toLowerCase(),resolvedStudent);byNumber.set(number.toLowerCase(),resolvedStudent);
    const studentEmail=clean(r.email).toLowerCase();
    if(studentEmail.endsWith(".test")){
     if(!perms.has("memberships.manage")){fail(i,"Falta memberships.manage para crear la cuenta de acceso del alumno.");continue;}
     const {data:account,error:accountError}=await supabase.functions.invoke("manage-institution-users",{body:{
      action:"create_synthetic_user",slug,email:studentEmail,first_name:first,last_name:last,
      external_id:externalId,role_key:"student",student_id:studentId,
      reason:"Alta de cuenta ficticia de alumno vinculada a su legajo institucional.",
     }});
     if(accountError||!account?.ok){fail(i,typeof account?.error==="string"?account.error:"No se pudo crear la cuenta ficticia del alumno.");continue;}
     if(typeof account.password==="string")credentials.push({external_id:externalId,email:studentEmail,password:account.password,role_key:"student"});
    }
    if(!division){deferred++;continue;}
    const start=(years??[]).find(y=>y.id===division.academic_year_id)?.starts_on;
    if(!start){deferred++;continue;}
    const {data:enrollments,error:enrollmentLookupError}=await supabase.from("enrollments").select("id,division_id,status,enrolled_on")
      .eq("institution_id",inst.id).eq("student_id",studentId).order("enrolled_on",{ascending:false});
    if(enrollmentLookupError){fail(i,"No se pudo comprobar el historial de matrículas.");continue;}
    const activeEnrollment=(enrollments??[]).find(item=>item.status==="active");
    if(activeEnrollment?.division_id===division.id){skipped++;continue;}
    if(activeEnrollment){
     const minimumTransferDate=new Date(activeEnrollment.enrolled_on+"T12:00:00Z");
     minimumTransferDate.setUTCDate(minimumTransferDate.getUTCDate()+1);
     const earliestTransferDate=minimumTransferDate.toISOString().slice(0,10);
     const transferDate=start>earliestTransferDate?start:earliestTransferDate;
     const {error:transferError}=await supabase.rpc("transfer_student_enrollment",{p_institution_id:inst.id,p_student_id:studentId,p_new_division_id:division.id,p_effective_on:transferDate,p_reason:"Reimportación institucional; actualización de ciclo lectivo."});
     if(transferError)fail(i,"Legajo actualizado; matrícula pendiente de transferencia: "+transferError.message.slice(0,120));
    }else{
     const {error:enrollmentError}=await supabase.rpc("create_student_enrollment",{p_institution_id:inst.id,p_student_id:studentId,p_division_id:division.id,p_enrolled_on:start,p_reason:"Importación masiva de alumnos."});
     if(enrollmentError)fail(i,"Legajo actualizado; matrícula pendiente: "+enrollmentError.message.slice(0,120));
    }
   }
  }else if(dataset==="vinculos_tutor_alumno"){
   const prior=await readInstitutionImportMappings(supabase,inst.id,["tutores","alumnos"]);
   const tutorMap=prior.get("tutores")??new Map<string,ImportIdentityMapping>();
   const studentMap=prior.get("alumnos")??new Map<string,ImportIdentityMapping>();
   const {data:guardianData,error:guardianListError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"list_guardians",slug}});
   if(guardianListError||!Array.isArray(guardianData?.guardians))throw new Error("No se pudieron consultar los tutores activos de esta institución.");
   const guardianByMembership=new Map((guardianData.guardians as {id:string;membership_id:string}[]).map(g=>[g.membership_id,g.id]));
   const {data:existingLinks,error:linksError}=await supabase.from("student_guardians").select("student_id,guardian_id").eq("institution_id",inst.id);
   if(linksError)throw new Error("No se pudieron consultar los vínculos existentes.");
   const existingPairs=new Set((existingLinks??[]).map(link=>link.student_id+"|"+link.guardian_id));
   for(let i=0;i<rows.length;i++){
    const r=rows[i],guardianExternal=clean(r.guardian_external_id),studentExternal=clean(r.student_external_id);
    const tutor=tutorMap.get(guardianExternal),student=studentMap.get(studentExternal),membershipId=tutor?.target_id??"";
    const guardianId=guardianByMembership.get(membershipId),studentId=student?.target_id??"";
    if(!guardianId||!studentId){deferred++;fail(i,"Vínculo pendiente: no se encontró la correspondencia externa del tutor o alumno, o el tutor aún no está activo.");continue;}
    const pair=studentId+"|"+guardianId;
    if(existingPairs.has(pair)){skipped++;continue;}
    const {error}=await supabase.functions.invoke("manage-institution-users",{body:{action:"link_guardian",slug,student_id:studentId,guardian_id:guardianId,can_view_grades:r.can_view_grades!=="false",can_view_attendance:r.can_view_attendance!=="false",can_view_report_cards:r.can_view_report_cards==="true",is_primary:r.is_primary==="true"}});
    if(error)fail(i,"No se pudo vincular; verificá que la cuenta Tutor esté activa.");else{imported++;existingPairs.add(pair);}
   }
  }else if(dataset==="asignaciones_personal_propuesta"){
   const prior=await readInstitutionImportMappings(supabase,inst.id,["personal_institucional","divisiones","materias_por_curso"]);
   const staffMap=prior.get("personal_institucional")??new Map<string,ImportIdentityMapping>();
   const divisionMap=prior.get("divisiones")??new Map<string,ImportIdentityMapping>();
   const subjectMap=prior.get("materias_por_curso")??new Map<string,ImportIdentityMapping>();
   const staffIds=[...new Set(rows.map(r=>staffMap.get(clean(r.staff_external_id))?.target_id).filter((id):id is string=>Boolean(id)))];
   const [{data:memberships,error:membershipError},{data:existingAssignments,error:assignmentError}]=await Promise.all([
    staffIds.length?supabase.from("memberships").select("id,status").eq("institution_id",inst.id).in("id",staffIds):Promise.resolve({data:[],error:null}),
    supabase.from("staff_assignments").select("id,membership_id,assignment_type,division_id,course_subject_id,starts_on,ends_on").eq("institution_id",inst.id),
   ]);
   if(membershipError||assignmentError)throw new Error("No se pudieron consultar membresías y asignaciones existentes.");
   const activeMemberships=new Set((memberships??[]).filter(m=>m.status==="active").map(m=>m.id));
   const seen=new Set((existingAssignments??[]).map(a=>[a.membership_id,a.assignment_type,a.division_id??"",a.course_subject_id??""].join("|")));
   for(let i=0;i<rows.length;i++){
    const r=rows[i],staffExternal=clean(r.staff_external_id),type=clean(r.assignment_type),member=staffMap.get(staffExternal);
    const membershipId=member?.target_id??"",divisionExternal=clean(r.division_code),courseExternal=clean(r.course_code),subjectExternal=clean(r.subject_code);
    if(!staffExternal||!type||!courseExternal){fail(i,"Faltan campos obligatorios de asignación: staff_external_id, assignment_type y course_code.");continue;}
    if(!membershipId||!activeMemberships.has(membershipId)){deferred++;fail(i,"Asignación pendiente: el personal no tiene una membresía institucional activa.");continue;}
    if(!Array.isArray(member?.target_roles)||!member.target_roles.includes(type)){deferred++;fail(i,"Asignación pendiente: el perfil institucional no coincide con el tipo de asignación.");continue;}
    const divisionId=divisionMap.get(divisionExternal)?.target_id??null;
    const courseSubjectId=subjectMap.get(courseExternal+":"+subjectExternal)?.target_id??null;
    if(type==="prefect"&&!divisionId){fail(i,"No se encontró el ID interno de la división.");continue;}
    if(type==="teacher"&&!courseSubjectId){fail(i,"No se encontró el ID interno de la materia asignada al curso.");continue;}
    if(!["teacher","prefect"].includes(type)){fail(i,"Tipo de asignación no permitido.");continue;}
    const identity=[membershipId,type,divisionId??"",courseSubjectId??""].join("|");
    if(seen.has(identity)){skipped++;continue;}
    const {error}=await supabase.rpc("assign_staff_to_structure",{p_institution_id:inst.id,p_membership_id:membershipId,p_assignment_type:type,p_division_id:divisionId??undefined,p_course_subject_id:courseSubjectId??undefined});
    if(error)fail(i,"No se pudo guardar la asignación.");else{imported++;seen.add(identity);}
   }
  }else if(dataset==="personal_institucional"||dataset==="tutores"){
   const batch=rows;
   for(let i=0;i<batch.length;i++){const r=batch[i],role=dataset==="tutores"?"guardian":clean(r.role_key),email=clean(r.email).toLowerCase(),first=clean(r.first_name),last=clean(r.last_name),externalId=clean(r.external_id);
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||first.length<2||last.length<2||!externalId){fail(i,"Correo, nombre, apellido o identificador externo inválido.");continue;}
    const subprofile=role==="director"?(subprofiles[clean(r.subprofile)]??""):"";
    if(role==="director"&&!subprofile){fail(i,"Subperfil de Directivos no reconocido.");continue;}
    if(email.endsWith(".test")){
     const {data,error}=await supabase.functions.invoke("manage-institution-users",{body:{action:"create_synthetic_user",slug,email,first_name:first,last_name:last,external_id:externalId,role_key:role,director_subprofile:subprofile,relationship_label:dataset==="tutores"?clean(r.relationship_label):undefined,reason:"Importación ficticia solicitada por el Superadministrador; sin envío de correo."}});
     if(error||!data?.ok){fail(i,typeof data?.error==="string"?data.error:"No se pudo crear la cuenta ficticia.");continue;}
     if(typeof data.membership_id==="string")identityMappings.push({source_external_id:externalId,target_type:dataset==="tutores"?"guardian_membership":"staff_membership",target_id:data.membership_id,target_roles:[role]});
     if(typeof data.password==="string")credentials.push({external_id:externalId,email,password:data.password,role_key:role});
     imported++;continue;
    }
    const requestId=crypto.randomUUID();
    const idempotencyKey=createHash("sha256").update([inst.id,dataset,email,role].join("|")).digest("hex");
    const {data,error}=await supabase.functions.invoke("manage-institution-users",{body:{action:"invite",slug,email,first_name:first,last_name:last,role_key:role,director_subprofile:subprofile,relationship_label:dataset==="tutores"?clean(r.relationship_label):undefined,...(superadmin?{request_id:requestId,idempotency_key:idempotencyKey,reason:"Importación masiva de padrón institucional desde Superadministrador"}:{})}});
    if(error||!data?.ok){fail(i,typeof data?.error==="string"?data.error:"No se pudo enviar la invitación.");continue;}
    if(typeof data.membership_id==="string")identityMappings.push({source_external_id:externalId,target_type:dataset==="tutores"?"guardian_membership":"staff_membership",target_id:data.membership_id,target_roles:[role]});
    imported++;
   }
  }else return result("Archivo no reconocido.");
 }catch(e){
  const interrupted: Outcome={ok:false,dataset,imported,skipped,deferred,errors:[...errors,{row:0,message:e instanceof Error?e.message:"Error inesperado."}],message:"Etapa interrumpida; revisá lo ya procesado antes de reintentar.",mappings:identityMappings,credentials};
  try { await persistImportTrace(supabase,inst.id,slug,dataset,rows,interrupted); } catch { /* Preserve the original processing error. */ }
  return interrupted;
 }
 revalidatePath(`/dashboard/${slug}`);revalidatePath(`/dashboard/${slug}/students`);revalidatePath(`/dashboard/${slug}/settings/academic-structure`);
 const outcome: Outcome = {ok:errors.length===0,dataset,imported,skipped,deferred,errors,message:errors.length?"Importación parcial: revisá los errores.":"Etapa procesada.",mappings:identityMappings,credentials};
 try { await persistImportTrace(supabase, inst.id, slug, dataset, rows, outcome); }
 catch (traceError) { return {...outcome,ok:false,message:traceError instanceof Error?traceError.message:"No se pudo conservar la trazabilidad del proceso."}; }
 return outcome;
}


type PreflightRow = Record<string, string>;
type PreflightInput = Record<string, PreflightRow[]>;
type PreflightBucket = "importable" | "skipped" | "deferred" | "blocked";
type PreflightReport = { ok:false; message:string; datasets:PreflightDataset[] } | { ok:true; institution:string; generated_at:string; expected_files:number; loaded_files:number; missing_files:string[]; permissions:{institution_manage:boolean;students_manage:boolean;memberships_manage:boolean}; totals:{files:number;rows:number;importable:number;skipped:number;deferred:number;blocked:number}; datasets:PreflightDataset[]; user_reset_context:{available:boolean;active:number;invited:number;suspended:number;ended:number;protected_global_accounts:number;note:string}; limitations:string[] };
type PreflightDataset = {
  key: string; label: string; total: number;
  importable: number; skipped: number; deferred: number; blocked: number;
  issues: { row: number; status: PreflightBucket; message: string }[];
};
const preflightDefs = [
  { key:"ciclos_lectivos", label:"Ciclos lectivos", permission:"institution.manage", required:["academic_year","starts_on","ends_on"], unique:"academic_year" },
  { key:"sedes", label:"Sedes", permission:"institution.manage", required:["campus_code","name"], unique:"campus_code" },
  { key:"niveles", label:"Niveles", permission:"institution.manage", required:["level_code","name","sort_order"], unique:"level_code" },
  { key:"cursos", label:"Cursos", permission:"institution.manage", required:["course_code","level_code","name","grade_number"], unique:"course_code" },
  { key:"materias", label:"Materias", permission:"institution.manage", required:["subject_code","name"], unique:"subject_code" },
  { key:"divisiones", label:"Divisiones", permission:"institution.manage", required:["division_code","course_code","course_level_code","course_grade_number","academic_year","name"], unique:"division_code" },
  { key:"materias_por_curso", label:"Materias por curso", permission:"institution.manage", required:["course_code","course_level_code","course_grade_number","subject_code","weekly_hours"], unique:"course_code+subject_code" },
  { key:"periodos_calificacion_propuesta", label:"Trimestres", permission:"institution.manage", required:["academic_year","name","starts_on","ends_on"], unique:"academic_year+name" },
  { key:"alumnos", label:"Alumnos", permission:"students.manage", required:["external_id","student_number","first_name","last_name"], unique:"external_id" },
  { key:"personal_institucional", label:"Personal", permission:"memberships.manage", required:["external_id","first_name","last_name","email","role_key"], unique:"email" },
  { key:"tutores", label:"Tutores", permission:"memberships.manage", required:["external_id","first_name","last_name","email"], unique:"email" },
  { key:"vinculos_tutor_alumno", label:"Vínculos tutor-alumno", permission:"students.manage", required:["guardian_external_id","student_external_id"], unique:"guardian_external_id+student_external_id" },
  { key:"asignaciones_personal_propuesta", label:"Asignaciones de personal", permission:"institution.manage", required:["staff_external_id","assignment_type","course_code"], unique:"staff_external_id+assignment_type+course_code+division_code+subject_code" },
  { key:"personas_resumen", label:"Padrón consolidado", permission:"none", required:["external_id","tipo","first_name","last_name"], unique:"external_id" },
] as const;

export async function previewInstitutionalImport(slug: string, datasets: PreflightInput, targetAcademicYear = ""): Promise<PreflightReport> {
  const fail = (message: string): PreflightReport => ({ ok:false as const, message, datasets:[] });
  if (!/^[a-z0-9-]{2,80}$/i.test(slug) || !datasets || typeof datasets !== "object") return fail("Solicitud de preimportación inválida.");
  const entries = Object.entries(datasets);
  if (entries.length > 14 || entries.some(([, rows]) => !Array.isArray(rows) || rows.length > 500)) return fail("El informe admite hasta 14 archivos y 500 filas por archivo.");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.is_anonymous) return fail("Iniciá sesión para consultar la preimportación.");
  const superadmin = isPlatformSuperAdmin(user);
  let institution: { id:string; display_name:string } | null = null;
  let perms:Set<string>;
  if(superadmin){
    const {data:context,error:contextError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"resolve_import_context",slug}});
    const state=context as {ok?:boolean;institution?:{id:string;display_name?:string};permissions?:string[]}|null;
    if(contextError||state?.ok!==true||!state.institution?.id||!Array.isArray(state.permissions)) return fail("Se requiere un contexto institucional Superadministrador activo y auditado para generar el preinforme.");
    institution={id:state.institution.id,display_name:state.institution.display_name??slug};
    const keys=["institution.manage","students.manage","memberships.manage"];
    perms=new Set(keys.filter(key=>state.permissions!.includes(key)));
  }else{
    const { data:ordinaryInstitution, error:institutionError } = await supabase.from("institutions")
      .select("id,display_name").eq("slug",slug).eq("status","active").maybeSingle();
    if (institutionError || !ordinaryInstitution) return fail("Institución inexistente o inactiva.");
    institution=ordinaryInstitution;
    const { data: membership, error: membershipError } = await supabase.from("memberships")
      .select("id").eq("institution_id",institution.id).eq("user_id",user.id).eq("status","active").maybeSingle();
    if (membershipError || !membership) return fail("No tenés una membresía activa en esta institución.");
    perms=await getMembershipPermissions(supabase,membership.id);
  }
  const selected = new Set(entries.map(([key])=>key));
  if (entries.some(([key])=>!preflightDefs.some(def=>def.key===key))) return fail("El paquete contiene un archivo no reconocido.");
  const input = Object.fromEntries(entries) as PreflightInput;
  const permissionByKey = new Map<string,string>(preflightDefs.map(def=>[def.key,def.permission]));
  const can = (key:string) => {
    const required = permissionByKey.get(key);
    if (required === "none") return true;
    if (key === "asignaciones_personal_propuesta") return perms.has("institution.manage") && perms.has("memberships.manage");
    return Boolean(required && perms.has(required));
  };

  // Every database read is scoped to the selected institution. No insert, update, delete or mutating RPC is called.
  const queries = await Promise.all([
    supabase.from("academic_years").select("id,name,status").eq("institution_id",institution.id),
    supabase.from("campuses").select("id,code").eq("institution_id",institution.id),
    supabase.from("education_levels").select("id,code").eq("institution_id",institution.id),
    supabase.from("courses").select("id,name,grade_number,level_id").eq("institution_id",institution.id),
    supabase.from("subjects").select("id,code").eq("institution_id",institution.id),
    supabase.from("divisions").select("id,name,course_id,academic_year_id").eq("institution_id",institution.id),
    supabase.from("course_subjects").select("id,course_id,subject_id").eq("institution_id",institution.id),
    supabase.from("grading_periods").select("id,academic_year_id,name").eq("institution_id",institution.id),
  ]);
  const queryError = queries.find(q=>q.error)?.error;
  if (queryError) return fail("No se pudo consultar la estructura académica de la institución. No se generó un informe parcial.");
  const [yearsQ,campusesQ,levelsQ,coursesQ,subjectsQ,divisionsQ,courseSubjectsQ,periodsQ] = queries;
  const years=yearsQ.data??[], campuses=campusesQ.data??[], levels=levelsQ.data??[], courses=coursesQ.data??[], subjects=subjectsQ.data??[], divisions=divisionsQ.data??[], courseSubjects=courseSubjectsQ.data??[], periods=periodsQ.data??[];
  const studentsQ = perms.has("students.manage")
    ? await supabase.from("students").select("id,student_number,external_id").eq("institution_id",institution.id)
    : { data: [], error: null };
  if (studentsQ.error) return fail("No se pudieron consultar los legajos existentes.");
  const students=studentsQ.data??[];
  let resetPreview: {active:number;invited:number;suspended:number;protected_global_accounts:number}|null = null;
  if (perms.has("memberships.manage") && !superadmin) {
    const { data, error } = await supabase.functions.invoke("manage-institution-users",{
      body:{action:"reset_preview",slug,reset_scope:"all"},
    });
    if (error || !data?.preview) return fail("No se pudo consultar el alcance exacto del reseteo institucional. El informe no mostrará cifras aproximadas.");
    resetPreview = {
      active:Number(data.preview.active??0),
      invited:Number(data.preview.invited??0),
      suspended:Number(data.preview.suspended??0),
      protected_global_accounts:Number(data.protected_global_accounts??0),
    };
  }

  let institutionalUsers: {email:string;status:string;role_keys:string[];is_synthetic:boolean}[] = [];
  let userLookupAvailable = false;
  if (perms.has("memberships.manage")) {
    const { data, error } = await supabase.functions.invoke("manage-institution-users",{body:{action:"list",slug}});
    if (!error && Array.isArray(data?.users)) {
      institutionalUsers = data.users.map((item:{email?:string;status?:string;role_keys?:string[];is_synthetic?:boolean})=>({email:(item.email??"").toLowerCase(),status:item.status??"",role_keys:item.role_keys??[],is_synthetic:item.is_synthetic===true}));
      userLookupAvailable = true;
    }
  }
  const activeGuardians = new Set<string>();
  const guardianIdsByEmail = new Map<string,string>();
  if (perms.has("students.manage")) {
    const { data, error } = await supabase.functions.invoke("manage-institution-users",{body:{action:"list_guardians",slug}});
    if (!error && Array.isArray(data?.guardians)) for (const guardian of data.guardians as {id?:string;email?:string}[]) { const email=(guardian.email??"").toLowerCase(); if(email){activeGuardians.add(email);if(guardian.id)guardianIdsByEmail.set(email,guardian.id);} }
  }
  const existingEmails = new Set(institutionalUsers.map(u=>u.email).filter(Boolean));
  const memberByEmail = new Map(institutionalUsers.map(u=>[u.email,u]));
  const roleKeys = new Set(["teacher","prefect","student","guardian","director","administrative","institution_admin"]);
  const summaries: PreflightDataset[] = [];
  const planned = (key:string) => input[key] ?? [];
  const inviteEmailOwner = new Map<string,string>();
  const dependencyStatus = new Map<string,PreflightBucket>();
  const dependencyReady = (dataset:string, key:string) => {
    const status=dependencyStatus.get(dataset+"|"+key.toLowerCase());
    return status==="importable"||status==="skipped";
  };
  const plannedCourse = new Map(planned("cursos").map(r=>[r.course_code,r]));
  const plannedYear = new Set(planned("ciclos_lectivos").map(r=>r.academic_year));
  const plannedLevel = new Set(planned("niveles").map(r=>r.level_code));
  const plannedSubject = new Set(planned("materias").map(r=>r.subject_code));
  const plannedCampus = new Set(planned("sedes").map(r=>r.campus_code));
    const plannedStaff = new Map(planned("personal_institucional").map(r=>[r.external_id,r]));
  const plannedTutors = new Map(planned("tutores").map(r=>[r.external_id,r]));
  const plannedStudents = new Map(planned("alumnos").map(r=>[r.external_id,r]));
  const yearByName = new Map(years.map(y=>[y.name,y]));
  const levelByCode = new Map(levels.map(l=>[l.code,l]));
  const subjectByCode = new Map(subjects.map(s=>[s.code,s]));
  const campusByCode = new Map(campuses.map(c=>[c.code,c]));
  const studentByExternalId = new Map(students.filter(s=>s.external_id).map(s=>[s.external_id!.toLowerCase(),s]));
  const studentByNumber = new Map(students.filter(s=>s.student_number).map(s=>[s.student_number!.toLowerCase(),s]));
  const studentIdsByExternalId = new Map(students.filter(s=>s.external_id).map(s=>[s.external_id!.toLowerCase(),s.id]));
  const guardianLinksQuery = perms.has("students.manage")
    ? await supabase.from("student_guardians").select("student_id,guardian_id").eq("institution_id",institution.id)
    : { data: [], error: null };
  if (guardianLinksQuery.error) return fail("No se pudieron consultar los vínculos tutor-alumno existentes.");
  const existingGuardianLinks = new Set((guardianLinksQuery.data??[]).map(link=>link.student_id+"|"+link.guardian_id));
  const courseForRow = (r:PreflightRow) => {
    const levelCode = r.course_level_code || plannedCourse.get(r.course_code)?.level_code || "";
    const grade = Number(r.course_grade_number || plannedCourse.get(r.course_code)?.grade_number || 0);
    const levelId = levelByCode.get(levelCode)?.id;
    const found = courses.filter(c=>c.grade_number===grade && c.level_id===levelId);
    return found.length===1?found[0]:null;
  };
  const addSummary = (key:string, rows:PreflightRow[]) => {
    const def=preflightDefs.find(d=>d.key===key)!;
    const summary:PreflightDataset={key,label:def.label,total:rows.length,importable:0,skipped:0,deferred:0,blocked:0,issues:[]};
    const seen=new Set<string>();
    const seenExternalIds=new Set<string>();
    const put=(status:PreflightBucket,index:number,message:string)=>{
      summary[status]++;
      dependencyStatus.set(key+"|"+(def.unique.split("+").map(k=>clean(rows[index]?.[k]).toLowerCase()).join("|")),status);
      summary.issues.push({row:index+2,status,message});
    };
    rows.forEach((r,index)=>{
      const requiredMissing=def.required.filter(k=>!clean(r[k]));
      const unique=def.unique.split("+").map(k=>clean(r[k]).toLowerCase()).join("|");
      if(requiredMissing.length){put("blocked",index,"Faltan campos: "+requiredMissing.join(", "));return;}
      if(seen.has(unique)){put("blocked",index,"Clave duplicada dentro del CSV: "+def.unique);return;}
      seen.add(unique);
      if(["alumnos","personal_institucional","tutores"].includes(key)){const externalId=clean(r.external_id).toLowerCase();if(seenExternalIds.has(externalId)){put("blocked",index,"Identificador externo duplicado dentro del CSV.");return;}seenExternalIds.add(externalId);}
      if(!can(key)){put("blocked",index,"Falta permiso efectivo para "+(def.permission==="none"?"consultar este archivo":"ejecutar esta etapa ("+def.permission+")")+".");return;}
      if(key==="personas_resumen"){put("skipped",index,"Archivo consolidado de referencia; no se importa para evitar duplicar entidades.");return;}
      if(key==="ciclos_lectivos"){
        if(!dateOK(r.starts_on)||!dateOK(r.ends_on)||r.ends_on<=r.starts_on)put("blocked",index,"Fechas del ciclo inválidas.");
        else if(yearByName.has(r.academic_year))put("skipped",index,"El ciclo lectivo ya existe en la institución.");
        else put("importable",index,"Ciclo nuevo; requiere creación previa a las etapas dependientes.");
      } else if(key==="sedes"){
        if(campusByCode.has(r.campus_code))put("skipped",index,"El código de sede ya existe.");
        else put("importable",index,"Sede nueva.");
      } else if(key==="niveles"){
        if(levelByCode.has(r.level_code))put("skipped",index,"El código de nivel ya existe.");
        else put("importable",index,"Nivel nuevo.");
      } else if(key==="cursos"){
        const levelExists=levelByCode.has(r.level_code)||(plannedLevel.has(r.level_code)&&dependencyReady("niveles",r.level_code));
        const duplicate= courses.some(c=>c.name===r.name && c.grade_number===Number(r.grade_number) && c.level_id===levelByCode.get(r.level_code)?.id);
        if(!levelExists)put("blocked",index,"Nivel no encontrado en la institución ni en niveles.csv.");
        else if(duplicate)put("skipped",index,"Ya existe un curso con el mismo nivel, nombre y año.");
        else put("importable",index,"Curso nuevo; su nivel está disponible en el paquete o en la institución.");
      } else if(key==="materias"){
        if(subjectByCode.has(r.subject_code.toUpperCase()))put("skipped",index,"El código de materia ya existe.");
        else put("importable",index,"Materia nueva.");
      } else if(key==="divisiones"){
        const courseRow=plannedCourse.get(r.course_code);
        const yearExists=yearByName.has(r.academic_year)||(plannedYear.has(r.academic_year)&&dependencyReady("ciclos_lectivos",r.academic_year));
        const levelExists=Boolean(courseRow && (levelByCode.has(courseRow.level_code)||(plannedLevel.has(courseRow.level_code)&&dependencyReady("niveles",courseRow.level_code))));
        const courseExists=Boolean(courseRow && dependencyReady("cursos",r.course_code));
        if(!courseRow||!levelExists||!courseExists||!yearExists)put("blocked",index,"Falta curso/nivel o ciclo lectivo válido; revisá también los resultados de sus CSV de origen.");
        else if(r.campus_code && !campusByCode.has(r.campus_code) && !(plannedCampus.has(r.campus_code)&&dependencyReady("sedes",r.campus_code)))put("blocked",index,"La sede indicada no existe o su fila en sedes.csv está bloqueada.");
        else if(divisions.some(d=>d.name===r.name && d.course_id===courseForRow({course_code:r.course_code,course_level_code:courseRow.level_code,course_grade_number:courseRow.grade_number})?.id && d.academic_year_id===yearByName.get(r.academic_year)?.id))put("skipped",index,"La división ya existe para ese curso y ciclo.");
        else put("importable",index,"División nueva; depende de curso y ciclo.");
      } else if(key==="materias_por_curso"){
        const courseRow=plannedCourse.get(r.course_code),courseExists=Boolean(courseRow && dependencyReady("cursos",r.course_code));
        const subjectExists=subjectByCode.has(r.subject_code)||(plannedSubject.has(r.subject_code)&&dependencyReady("materias",r.subject_code));
        const hours=Number(r.weekly_hours);
        if(!courseExists||!subjectExists||!Number.isFinite(hours)||hours<=0||hours>60)put("blocked",index,"Curso, materia u horas semanales inválidos/no disponibles.");
        else { const course=courseForRow({course_code:r.course_code,course_level_code:courseRow?.level_code??"",course_grade_number:courseRow?.grade_number??""}); const subjectId=subjectByCode.get(r.subject_code)?.id; const existingPair=course&&subjectId?courseSubjects.some(cs=>cs.course_id===course.id&&cs.subject_id===subjectId):false; if(existingPair)put("skipped",index,"La materia ya está asignada al curso."); else put("importable",index,"Asignación académica preparada; depende del curso y la materia."); }
      } else if(key==="periodos_calificacion_propuesta"){
        if(!yearByName.has(r.academic_year)&&!(plannedYear.has(r.academic_year)&&dependencyReady("ciclos_lectivos",r.academic_year)))put("blocked",index,"Ciclo lectivo no encontrado o bloqueado en su propio CSV.");
        else if(!dateOK(r.starts_on)||!dateOK(r.ends_on)||r.ends_on<r.starts_on)put("blocked",index,"Fechas del trimestre inválidas.");
        else if(periods.some(p=>p.name===r.name&&p.academic_year_id===yearByName.get(r.academic_year)?.id))put("skipped",index,"El período ya existe.");
        else put("importable",index,"Período nuevo; depende del ciclo lectivo.");
      } else if(key==="alumnos"){
        const externalId=clean(r.external_id).toLowerCase(),number=clean(r.student_number).toLowerCase();
        const byExternal=studentByExternalId.get(externalId),byNumber=studentByNumber.get(number);
        const conflictingNumber=Boolean(byNumber&&byNumber.external_id&&byNumber.external_id.toLowerCase()!==externalId&&byNumber.external_id.toLowerCase()!==String(byNumber.student_number??"").toLowerCase());
        const conflictingIdentity=Boolean(byExternal&&byNumber&&byExternal.id!==byNumber.id);
        const duplicateNumberInFile=rows.slice(0,index).some(previous=>clean(previous.student_number).toLowerCase()===number);
        const selectedYear=clean(targetAcademicYear)||clean(r.academic_year);
        if(!externalId||externalId.includes("@")||externalId.length>128)put("blocked",index,"Identificador externo institucional inválido.");
        else if(duplicateNumberInFile)put("blocked",index,"Número de legajo duplicado dentro del CSV.");
        else if(conflictingIdentity||conflictingNumber)put("blocked",index,"El identificador externo y/o el legajo corresponden a identidades distintas; requiere conciliación.");
        else if(r.birth_date && !dateOK(r.birth_date))put("blocked",index,"Fecha de nacimiento inválida.");
        else if(!clean(r.course_code)||!clean(r.division_code))put("importable",index,byExternal||byNumber?"Identidad existente; se actualizará el legajo sin duplicar a la persona. No se intentará matricular hasta asociar curso y división.":"Identidad nueva; se creará el legajo sin matrícula y podrá asociarse al ciclo más adelante.");
        else if(!selectedYear)put("deferred",index,"Legajo importable; elegí un ciclo lectivo para intentar la matrícula.");
        else if(!yearByName.has(selectedYear))put("blocked",index,"El ciclo lectivo elegido no existe en esta institución.");
        else if(yearByName.get(selectedYear)?.status==="closed")put("deferred",index,"El legajo se puede importar, pero el ciclo elegido está cerrado; la matrícula queda pendiente.");
        else {
          const courseRow=plannedCourse.get(r.course_code);
          const existingCourse=courseForRow({course_code:r.course_code,course_level_code:r.course_level_code||courseRow?.level_code||"",course_grade_number:r.course_grade_number||courseRow?.grade_number||""});
          const divisionName=clean(r.division_code).slice(-1);
          const existingDivision=Boolean(existingCourse&&divisions.some(d=>d.course_id===existingCourse.id&&d.name===divisionName&&d.academic_year_id===yearByName.get(selectedYear)?.id));
          const plannedDivision=Boolean(courseRow&&dependencyReady("cursos",r.course_code)&&planned("divisiones").some(d=>d.division_code===r.division_code&&d.course_code===r.course_code&&clean(d.academic_year)===selectedYear&&dependencyReady("divisiones",d.division_code)));
          if(existingDivision||plannedDivision)put("importable",index,byExternal||byNumber?"Identidad existente; se actualizará el legajo y se conciliará la matrícula en "+selectedYear+".":"Identidad nueva; se creará el legajo y se asociará a la división de "+selectedYear+".");
          else put("deferred",index,"Legajo importable; no se encontró una división compatible para "+selectedYear+". La matrícula queda pendiente y el historial se conserva.");
        }
      } else if(key==="personal_institucional"||key==="tutores"){
        const email=clean(r.email).toLowerCase(),role=key==="tutores"?"guardian":clean(r.role_key);
        if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))put("blocked",index,"Correo inválido.");
        else if(email.endsWith(".test") && superadmin && slug==="01" && existingEmails.has(email) && memberByEmail.get(email)?.is_synthetic!==true)put("blocked",index,"El correo .test ya pertenece a una membresía no sintética; no se modificará.");
        else if(email.endsWith(".test") && !(superadmin && slug==="01") && !(memberByEmail.get(email)?.status==="active" && memberByEmail.get(email)?.is_synthetic===true))put("blocked",index,"Dominio .test ficticio: solo se admite una identidad sintética preexistente, marcada para esta institución y con membresía activa; nunca se invita.");
        else if(inviteEmailOwner.has(email))put("blocked",index,"El correo está repetido entre personal y tutores.");
        else {
          inviteEmailOwner.set(email,key);
          if(key==="personal_institucional"&&!roleKeys.has(role))put("blocked",index,"Perfil institucional no reconocido.");
          else if(key==="personal_institucional"&&role==="director"&&!subprofiles[clean(r.subprofile)])put("blocked",index,"Subperfil de Directivos no reconocido.");
          else if(existingEmails.has(email) && memberByEmail.get(email)?.status==="ended")put("deferred",index,"La membresía anterior está finalizada; requiere revisar/reactivar la cuenta existente en vez de crear otra invitación.");
          else if(existingEmails.has(email))put("skipped",index,"La cuenta ya tiene una membresía en esta institución.");
          else if(!userLookupAvailable)put("deferred",index,"No se pudo consultar el padrón de cuentas institucionales; verificar duplicados antes de invitar.");
          else put("importable",index,"Invitación posible; la cuenta deberá confirmar correo y aprobación.");
        }
      } else if(key==="vinculos_tutor_alumno"){
        const tutor=plannedTutors.get(r.guardian_external_id),student=plannedStudents.get(r.student_external_id);
        if(!tutor||!student)put("blocked",index,"Referencia externa de tutor o alumno inexistente en los CSV seleccionados.");
        else if(!activeGuardians.has(clean(tutor.email).toLowerCase())||!studentByExternalId.has(clean(student.external_id).toLowerCase()))put("deferred",index,"Pendiente: requiere Tutor con membresía activa/aprobada y legajo existente.");
        else { const guardianId=guardianIdsByEmail.get(clean(tutor.email).toLowerCase()),studentId=studentIdsByExternalId.get(clean(student.external_id).toLowerCase()); if(guardianId&&studentId&&existingGuardianLinks.has(studentId+"|"+guardianId))put("skipped",index,"El vínculo tutor-alumno ya existe."); else if(!guardianId||!studentId)put("deferred",index,"No se pudo resolver el identificador institucional del tutor o alumno."); else put("importable",index,"Tutor activo y alumno existente; vínculo nuevo."); }
      } else if(key==="asignaciones_personal_propuesta"){
        const staff=plannedStaff.get(r.staff_external_id);
        if(!staff)put("blocked",index,"Personal externo no encontrado en personal_institucional.csv.");
        else if(!["teacher","prefect"].includes(r.assignment_type))put("blocked",index,"Tipo de asignación no admitido por el flujo actual.");
        else if(!plannedCourse.has(r.course_code))put("blocked",index,"Curso externo no encontrado en cursos.csv.");
        else if(r.assignment_type==="teacher"&&!plannedSubject.has(r.subject_code))put("blocked",index,"Materia externa no encontrada en materias.csv.");
        else if(r.assignment_type==="prefect"&&!planned("divisiones").some(d=>d.division_code===r.division_code&&d.course_code===r.course_code))put("blocked",index,"División externa no encontrada o no corresponde al curso.");
        else { const member=memberByEmail.get(clean(staff.email).toLowerCase()); if(!member||member.status!=="active"||!member.role_keys.includes(r.assignment_type))put("deferred",index,"Pendiente: el personal debe tener membresía activa y el perfil requerido."); else { const course=courseForRow({course_code:r.course_code,course_level_code:plannedCourse.get(r.course_code)?.level_code??"",course_grade_number:plannedCourse.get(r.course_code)?.grade_number??""}); const plannedDivision=planned("divisiones").find(d=>d.division_code===r.division_code&&d.course_code===r.course_code); const divisionName=clean(plannedDivision?.name); const division=course&&divisionName?divisions.find(d=>d.course_id===course.id&&d.name===divisionName):undefined; const subjectId=subjectByCode.get(r.subject_code)?.id; const courseSubject=course&&subjectId?courseSubjects.find(cs=>cs.course_id===course.id&&cs.subject_id===subjectId):undefined; if(r.assignment_type==="prefect"&&!division)put("deferred",index,"La división debe existir antes de asignar al preceptor."); else if(r.assignment_type==="teacher"&&!courseSubject)put("deferred",index,"La materia del curso debe existir antes de asignar al docente."); else put("importable",index,"Membresía activa y estructura requerida disponible."); } }
      } else put("blocked",index,"Etapa no reconocida por el preinforme.");
    });
    summaries.push(summary);
  };
  for (const def of preflightDefs) if(selected.has(def.key)) addSummary(def.key,input[def.key]??[]);


  const totals=summaries.reduce((acc,item)=>({
    files:acc.files+1,rows:acc.rows+item.total,importable:acc.importable+item.importable,
    skipped:acc.skipped+item.skipped,deferred:acc.deferred+item.deferred,blocked:acc.blocked+item.blocked,
  }),{files:0,rows:0,importable:0,skipped:0,deferred:0,blocked:0});
  return {
    ok:true, institution:institution.display_name, generated_at:new Date().toISOString(),
    expected_files:superadmin?14:3, loaded_files:selected.size, missing_files:preflightDefs.filter(d=>(superadmin||["alumnos","personal_institucional","tutores"].includes(d.key))&&!selected.has(d.key)).map(d=>d.key+".csv"),
    permissions:{institution_manage:perms.has("institution.manage"),students_manage:perms.has("students.manage"),memberships_manage:perms.has("memberships.manage")},
    totals, datasets:summaries,
    user_reset_context:{available:Boolean(resetPreview),active:resetPreview?.active??0,invited:resetPreview?.invited??0,suspended:resetPreview?.suspended??0,ended:0,protected_global_accounts:resetPreview?.protected_global_accounts??0,note:"El alcance coincide con el previsualizador del reseteo: excluye tu cuenta y las cuentas globales Superadministrador. Solo finaliza membresías de esta institución; no elimina cuentas Auth, alumnos, estructura académica ni historiales."},
    limitations:[...(!userLookupAvailable?["No se pudo consultar el padrón de usuarios de la institución; las invitaciones quedan diferidas para evitar duplicados."]:[]),
      "Las cuentas Auth globales que no tienen membresía en esta institución no se pueden descartar desde este informe.",
      "El preinforme es una fotografía de solo lectura; el estado puede cambiar antes de una importación posterior.",
      "Los permisos can_authorize del CSV no se habilitan; se mantiene el bloqueo de seguridad existente."],
  };
}

export async function prepareSyntheticMembership(
  slug:string,
  input:{external_id:string;email:string;first_name:string;last_name:string;role_key:string;director_subprofile?:string;relationship_label?:string;approval_reason:string;approved:boolean},
):Promise<{ok:boolean;message:string;membership_id?:string;membership_status?:string}>{
  if(!/^[a-z0-9-]{2,80}$/i.test(slug)||slug!=="colegio-demo"||!input||input.approved!==true||!input.approval_reason?.trim()||input.approval_reason.trim().length<12){
    return {ok:false,message:"La preparación sintética requiere colegio-demo y aprobación explícita con motivo."};
  }
  const supabase=await createClient();
  const {data:{user}}=await supabase.auth.getUser();
  if(!user||user.is_anonymous||isPlatformSuperAdmin(user))return {ok:false,message:"Solo un administrador institucional autenticado puede aprobar membresías sintéticas."};
  const {data,error}=await supabase.functions.invoke("manage-institution-users",{body:{
    action:"prepare_synthetic_membership",slug,approved:true,approval_reason:input.approval_reason,
    external_id:input.external_id,email:input.email,first_name:input.first_name,last_name:input.last_name,
    role_key:input.role_key,director_subprofile:input.director_subprofile,relationship_label:input.relationship_label,
  }});
  if(error)return {ok:false,message:error.message||"No se pudo preparar la membresía sintética."};
  return {ok:data?.ok===true,message:data?.message??data?.error??"No se pudo preparar la membresía sintética.",membership_id:data?.membership_id,membership_status:data?.membership_status};
}

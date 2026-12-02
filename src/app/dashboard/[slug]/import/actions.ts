"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";

type Row=Record<string,string>;
type Outcome={ok:boolean;dataset:string;imported:number;skipped:number;deferred:number;errors:{row:number;message:string}[];message:string};
const clean=(v:unknown)=>typeof v==="string"?v.trim():"";
const dateOK=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(new Date(v+"T12:00:00Z").getTime())&&new Date(v+"T12:00:00Z").toISOString().slice(0,10)===v;
const subprofiles:Record<string,string>={Rector:"rector",Vicerrector:"vicerrector","Secretaría":"secretaria","Director de Deportes":"director_deportes","Director de Proyectos":"director_proyectos","Representante Legal":"representante_legal",Pedagoga:"pedagoga"};

export async function importInstitutionalRows(slug:string,dataset:string,rows:Row[]):Promise<Outcome>{
 const result=(message:string):Outcome=>({ok:false,dataset,imported:0,skipped:0,deferred:0,errors:[],message});
 if(!/^[a-z0-9-]{2,80}$/i.test(slug)||!Array.isArray(rows)||rows.length<1||rows.length>500)return result("Archivo inválido o supera 500 filas por etapa.");
 const supabase=await createClient();const {data:{user}}=await supabase.auth.getUser();
 if(!user||user.is_anonymous)return result("Iniciá sesión para importar.");
 const {data:inst}=await supabase.from("institutions").select("id").eq("slug",slug).eq("status","active").maybeSingle();
 if(!inst)return result("Institución inexistente o inactiva.");
 const {data:membership}=await supabase.from("memberships").select("id").eq("institution_id",inst.id).eq("user_id",user.id).eq("status","active").maybeSingle();
 if(!membership)return result("No tenés acceso activo a esta institución.");
 const perms=await getMembershipPermissions(supabase,membership.id);
 const academic=["ciclos_lectivos","sedes","niveles","cursos","divisiones","materias","materias_por_curso","periodos_calificacion_propuesta"];
 if(academic.includes(dataset)&&!perms.has("institution.manage"))return result("Falta el permiso institution.manage.");
 if(dataset==="alumnos"&&!perms.has("students.manage"))return result("Falta el permiso students.manage.");
 if(["personal_institucional","tutores"].includes(dataset)&&!perms.has("memberships.manage"))return result("Falta el permiso memberships.manage.");
 if(dataset==="vinculos_tutor_alumno"&&!perms.has("students.manage"))return result("Falta el permiso students.manage.");
 if(dataset==="asignaciones_personal_propuesta"&&(!perms.has("institution.manage")||!perms.has("memberships.manage")))return result("Para asignar personal necesitás institution.manage y memberships.manage.");
 if(dataset==="personas_resumen")return {ok:true,dataset,imported:0,skipped:0,deferred:rows.length,errors:[],message:"Archivo consolidado de referencia: no se importa para evitar duplicar entidades."};

 let imported=0,skipped=0,deferred=0;const errors:Outcome["errors"]=[];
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
    const {error}=await supabase.rpc("create_campus",{p_institution_id:inst.id,p_name:name,p_code:code,p_address:clean(r.address)||null,p_phone:clean(r.phone)||null,p_is_main:r.is_main==="true"});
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
    const {error}=await supabase.rpc("create_course",{p_institution_id:inst.id,p_level_id:level,p_name:name,p_grade_number:grade,p_shift:clean(r.shift)||null});if(error)fail(i,"No se pudo crear el curso.");else imported++;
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
   const [{data:divisions},{data:courses},{data:years},{data:existing},{data:levels}]=await Promise.all([
    supabase.from("divisions").select("id,name,course_id,academic_year_id").eq("institution_id",inst.id),
    supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",inst.id),
    supabase.from("academic_years").select("id,starts_on").eq("institution_id",inst.id),
    supabase.from("students").select("student_number").eq("institution_id",inst.id),
    supabase.from("education_levels").select("id,code").eq("institution_id",inst.id)]);
   const levelIds=new Map((levels??[]).map(x=>[x.code,x.id]));const known=new Set((existing??[]).map(x=>x.student_number).filter(Boolean));
   for(let i=0;i<rows.length;i++){const r=rows[i],number=clean(r.student_number),first=clean(r.first_name),last=clean(r.last_name),birth=clean(r.birth_date),grade=Number(clean(r.course_grade_number)),levelId=levelIds.get(clean(r.course_level_code)),divName=clean(r.division_code).slice(-1);
    if(!number||first.length<2||last.length<2||(birth&&!dateOK(birth))){fail(i,"Legajo, nombre, apellido o fecha inválidos.");continue;}
    if(known.has(number)){skipped++;continue;}
    const courseMatches=(courses??[]).filter(c=>c.grade_number===grade&&c.level_id===levelId),course=courseMatches.length===1?courseMatches[0]:null,division=course?(divisions??[]).find(d=>d.name===divName&&d.course_id===course.id):null;if(!division){fail(i,"División no encontrada o curso/nivel ambiguo. Importá primero cursos y divisiones y verificá el nivel.");continue;}
    const {data:student,error}=await supabase.from("students").insert({institution_id:inst.id,student_number:number,first_name:first,last_name:last,birth_date:birth||null,email:clean(r.email)||null,status:"active"}).select("id").single();
    if(error||!student){fail(i,"No se pudo crear el legajo.");continue;}
    known.add(number); imported++;
    const start=(years??[]).find(y=>y.id===division.academic_year_id)?.starts_on??"2026-03-02";
    const {error:enrollmentError}=await supabase.rpc("create_student_enrollment",{p_institution_id:inst.id,p_student_id:student.id,p_division_id:division.id,p_enrolled_on:start});
    if(enrollmentError)fail(i,"Legajo creado; matrícula pendiente: "+enrollmentError.message.slice(0,120));
   }
  }else if(dataset==="vinculos_tutor_alumno"){
   const {data:guardianData,error:guardianListError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"list_guardians",slug}});
   if(guardianListError||!Array.isArray(guardianData?.guardians))throw new Error("No se pudieron consultar los tutores activos de esta institución.");
   const guardianByEmail=new Map<string,string>((guardianData.guardians as {id:string;email:string}[]).map(g=>[g.email.toLowerCase(),g.id]));
   const {data:students}=await supabase.from("students").select("id,student_number").eq("institution_id",inst.id);
   const studentByNumber=new Map((students??[]).map(s=>[s.student_number,s.id]));
   for(let i=0;i<rows.length;i++){const r=rows[i],guardianId=guardianByEmail.get(clean(r.tutor_email).toLowerCase()),studentId=studentByNumber.get(clean(r.student_number));
    if(!guardianId||!studentId){deferred++;fail(i,"Vínculo pendiente: tutor no activo/aprobado o alumno no importado.");continue;}
    const {error}=await supabase.functions.invoke("manage-institution-users",{body:{action:"link_guardian",slug,student_id:studentId,guardian_id:guardianId,can_view_grades:r.can_view_grades!=="false",can_view_attendance:r.can_view_attendance!=="false",is_primary:r.is_primary==="true"}});
    if(error)fail(i,"No se pudo vincular; verificá que la cuenta Tutor esté activa.");else imported++;
   }
  }else if(dataset==="asignaciones_personal_propuesta"){
   const {data:userData,error:userListError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"list",slug}});
   if(userListError||!Array.isArray(userData?.users))throw new Error("No se pudo consultar el personal institucional.");
   const members=(userData.users as {membership_id:string;email:string;status:string;role_keys:string[]}[]).filter(m=>m.status==="active");
   const memberByEmail=new Map(members.map(m=>[m.email.toLowerCase(),m]));
   const [{data:courseSubjects},{data:courses},{data:subjects},{data:divisions},{data:levels}]=await Promise.all([
    supabase.from("course_subjects").select("id,course_id,subject_id").eq("institution_id",inst.id),
    supabase.from("courses").select("id,grade_number,level_id").eq("institution_id",inst.id),
    supabase.from("subjects").select("id,code").eq("institution_id",inst.id),
    supabase.from("divisions").select("id,name,course_id").eq("institution_id",inst.id),
    supabase.from("education_levels").select("id,code").eq("institution_id",inst.id)]);
   const levelIds=new Map((levels??[]).map(x=>[x.code,x.id]));
   const subjectIdByCode=new Map((subjects??[]).map(s=>[s.code,s.id]));
   for(let i=0;i<rows.length;i++){const r=rows[i],member=memberByEmail.get(clean(r.staff_email).toLowerCase()),type=clean(r.assignment_type),grade=Number(clean(r.course_grade_number)),levelId=levelIds.get(clean(r.course_level_code));
    if(!member||!member.role_keys.includes(type)){deferred++;fail(i,"Asignación pendiente: el integrante debe tener membresía activa y perfil correspondiente.");continue;}
    const courseMatches=(courses??[]).filter(c=>c.grade_number===grade&&c.level_id===levelId),course=courseMatches.length===1?courseMatches[0]:null;
    const division=course?(divisions??[]).find(d=>d.name===clean(r.division_code).slice(-1)&&d.course_id===course.id):undefined;
    const subjectId=subjectIdByCode.get(clean(r.subject_code));
    const courseSubject=course?(courseSubjects??[]).find(cs=>cs.course_id===course.id&&cs.subject_id===subjectId):undefined;
    if(type==="prefect"&&!division){fail(i,"No se encontró la división indicada para el preceptor.");continue;}
    if(type==="teacher"&&!courseSubject){fail(i,"No se encontró la materia del curso para el docente.");continue;}
    const {error}=await supabase.rpc("assign_staff_to_structure",{p_institution_id:inst.id,p_membership_id:member.membership_id,p_assignment_type:type,p_division_id:division?.id??null,p_course_subject_id:courseSubject?.id??null});
    if(error)fail(i,"No se pudo guardar la asignación.");else imported++;
   }
  }else if(dataset==="personal_institucional"||dataset==="tutores"){
   const batch=rows.slice(0,20);
   for(let i=0;i<batch.length;i++){const r=batch[i],role=dataset==="tutores"?"guardian":clean(r.role_key),email=clean(r.email).toLowerCase(),first=clean(r.first_name),last=clean(r.last_name);
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||first.length<2||last.length<2){fail(i,"Correo, nombre o apellido inválido.");continue;}
    if(email.endsWith(".test")){fail(i,"Dominio .test reservado para datos ficticios; no se envían invitaciones.");continue;}
    const subprofile=role==="director"?(subprofiles[clean(r.subprofile)]??""):"";
    if(role==="director"&&!subprofile){fail(i,"Subperfil de Directivos no reconocido.");continue;}
    const {data,error}=await supabase.functions.invoke("manage-institution-users",{body:{action:"invite",slug,email,first_name:first,last_name:last,role_key:role,director_subprofile:subprofile,relationship_label:dataset==="tutores"?clean(r.relationship_label):undefined}});
    if(error||!data?.ok){fail(i,typeof data?.error==="string"?data.error:"No se pudo enviar la invitación.");continue;}imported++;
   }
   deferred=Math.max(0,rows.length-batch.length);
  }else return result("Archivo no reconocido.");
 }catch(e){return {ok:false,dataset,imported,skipped,deferred,errors:[...errors,{row:0,message:e instanceof Error?e.message:"Error inesperado."}],message:"Etapa interrumpida; revisá lo ya procesado antes de reintentar."};}
 revalidatePath(`/dashboard/${slug}`);revalidatePath(`/dashboard/${slug}/students`);revalidatePath(`/dashboard/${slug}/settings/academic-structure`);
 return {ok:errors.length===0,dataset,imported,skipped,deferred,errors,message:errors.length?"Importación parcial: revisá los errores.":"Etapa procesada."};
}

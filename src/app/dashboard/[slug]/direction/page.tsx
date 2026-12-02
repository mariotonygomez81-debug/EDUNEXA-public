import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, BookOpen, CalendarCheck, ClipboardList, FileText, GraduationCap, Users, Megaphone, MessageSquareText, FolderOpen, CalendarDays, Eye } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

type Session = {id:string;division_id:string;held_on:string;period_label:string|null;status:string;division_name?:string|null;course_name?:string|null};
type PrefectSession = {id:string;division_id:string;held_on:string;period_label:string|null;status:string;division_name?:string|null;course_name?:string|null};

function Metric({label,value,detail,icon:Icon}:{label:string;value:number|string;detail:string;icon:typeof Users}) {
  return <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="flex items-center justify-between gap-3"><p className="text-sm font-medium text-slate-500">{label}</p><span className="rounded-xl bg-violet-50 p-2 text-violet-700"><Icon size={19}/></span></div>
    <p className="mt-3 text-3xl font-bold tracking-tight text-slate-950">{value}</p>
    <p className="mt-1 text-xs text-slate-500">{detail}</p>
  </div>;
}

export default async function DirectorDashboard({params}:{params:Promise<{slug:string}>}) {
  const {slug}=await params;
  const supabase=await createClient();
  const {data:{user}}=await supabase.auth.getUser();
  if(!user) redirect("/login");
  const platformRpc=supabase as unknown as {rpc:(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:{message:string}|null}>};
  let institution:{id:string;display_name:string}|null=null;
  let isSuperadminWorkspace=false;
  if(isPlatformSuperAdmin(user)){
    const resolved=await platformRpc.rpc("platform_resolve_institution_workspace_by_slug",{p_slug:slug});
    const context=resolved.data&&typeof resolved.data==="object"?resolved.data as {status?:string;identity_mode?:string;institution?:{id?:string;display_name?:string}}:null;
    if(resolved.error||context?.status!=="active"||context.identity_mode!=="global_superadmin"||!context.institution?.id||!context.institution.display_name) redirect("/dashboard/platform");
    institution={id:context.institution.id,display_name:context.institution.display_name};isSuperadminWorkspace=true;
  }else{
    const {data}=await supabase.from("institutions").select("id,display_name").eq("slug",slug).eq("status","active").maybeSingle();institution=data;
  }
  if(!institution) redirect("/dashboard");
  const {data:membership}=isSuperadminWorkspace?{data:null}:await supabase.from("memberships")
    .select("id,director_subprofile").eq("institution_id",institution.id).eq("user_id",user.id).eq("status","active").maybeSingle();
  if(!membership&&!isSuperadminWorkspace) redirect("/dashboard");
  const {data:roleRows,error:roleError}=isSuperadminWorkspace?{data:[] as {roles:{key:string}|null}[],error:null}:await supabase.from("membership_roles")
    .select("roles(key)").eq("membership_id",membership!.id).eq("institution_id",institution.id);
  if(roleError) redirect(`/dashboard/${slug}`);
  const roleKeys=isSuperadminWorkspace?[]:(roleRows ?? []).map(row=>row.roles?.key);
  if(!isSuperadminWorkspace&&!roleKeys.some(role=>role==="director" || role==="institution_admin")) redirect(`/dashboard/${slug}`);
  const subprofileLabels:Record<string,string>={
    rector:"Rector",vicerrector:"Vicerrector",secretaria:"Secretaría",
    director_proyectos:"Director de Proyectos",director_deportes:"Director de Deportes",
    representante_legal:"Representante Legal",pedagoga:"Pedagoga",
  };
  const directorTitle=isSuperadminWorkspace?"Superadministrador global":membership?.director_subprofile
    ? subprofileLabels[membership.director_subprofile] ?? "Directivo"
    : "Equipo Directivo";
  let permissions: Set<string>;
  if(isSuperadminWorkspace){
    const {data:effectivePermissions,error:permissionsError}=await supabase.rpc(
      "platform_list_workspace_permissions",{p_institution_id:institution.id},
    );
    if(permissionsError||!Array.isArray(effectivePermissions)||!effectivePermissions.every(item=>typeof item==="string")) {
      redirect("/dashboard/platform");
    }
    permissions=new Set(effectivePermissions);
  }else{
    permissions=await getMembershipPermissions(supabase,membership!.id);
  }
  if(!permissions.has("reports.read") || !permissions.has("students.read") ||
     !permissions.has("attendance.read") || !permissions.has("grades.read")) {
    redirect(isSuperadminWorkspace?"/dashboard/platform":`/dashboard/${slug}`);
  }

  const metrics={students:0,enrollments:0,courses:0,divisions:0,sessions:0,absences:0,assessments:0,gradeRecords:0};
  let recentRows:Session[]=[];
  let prefectRows:PrefectSession[]=[];
  const divisionNames=new Map<string,string>();
  const courseNames=new Map<string,string>();

  if(isSuperadminWorkspace){
    const {data,error}=await supabase.rpc("platform_get_workspace_director_dashboard",{
      p_institution_id:institution.id,
    });
    if(error||!data||typeof data!=="object"||Array.isArray(data)){
      throw new Error("No se pudieron cargar los indicadores directivos auditados del espacio Superadministrador.");
    }
    const dashboard=data as {
      students_count?:number; enrollments_count?:number; courses_count?:number; divisions_count?:number;
      attendance_sessions_count?:number; absences_count?:number; assessments_count?:number; grade_records_count?:number;
      recent_sessions?:Session[]; recent_prefect_sessions?:PrefectSession[];
    };
    Object.assign(metrics,{
      students:Number(dashboard.students_count??0),
      enrollments:Number(dashboard.enrollments_count??0),
      courses:Number(dashboard.courses_count??0),
      divisions:Number(dashboard.divisions_count??0),
      sessions:Number(dashboard.attendance_sessions_count??0),
      absences:Number(dashboard.absences_count??0),
      assessments:Number(dashboard.assessments_count??0),
      gradeRecords:Number(dashboard.grade_records_count??0),
    });
    recentRows=Array.isArray(dashboard.recent_sessions)?dashboard.recent_sessions:[];
    prefectRows=Array.isArray(dashboard.recent_prefect_sessions)?dashboard.recent_prefect_sessions:[];
    for(const row of [...recentRows,...prefectRows]){
      if(row.division_name) divisionNames.set(row.division_id,row.division_name);
      if(row.course_name) courseNames.set(row.division_id,row.course_name);
    }
  }else{
    const since=new Date();
    since.setDate(since.getDate()-30);
    const sinceDate=since.toISOString().slice(0,10);
    const [
      students,enrollments,courses,divisions,sessions,absences,assessments,gradeRecords,recentSessions,prefectSessions,
    ]=await Promise.all([
      supabase.from("students").select("id",{count:"exact",head:true}).eq("institution_id",institution.id).eq("status","active"),
      supabase.from("enrollments").select("id",{count:"exact",head:true}).eq("institution_id",institution.id).eq("status","active"),
      supabase.from("courses").select("id",{count:"exact",head:true}).eq("institution_id",institution.id),
      supabase.from("divisions").select("id",{count:"exact",head:true}).eq("institution_id",institution.id),
      supabase.from("attendance_sessions").select("id",{count:"exact",head:true}).eq("institution_id",institution.id).gte("held_on",sinceDate),
      supabase.from("attendance_records").select("id",{count:"exact",head:true}).eq("institution_id",institution.id).eq("status","absent"),
      supabase.from("assessments").select("id",{count:"exact",head:true}).eq("institution_id",institution.id),
      supabase.from("grade_records").select("id",{count:"exact",head:true}).eq("institution_id",institution.id),
      supabase.from("attendance_sessions").select("id,division_id,held_on,period_label,status")
        .eq("institution_id",institution.id).order("held_on",{ascending:false}).limit(8),
      supabase.from("prefect_attendance_sessions").select("id,division_id,held_on,period_label,status")
        .eq("institution_id",institution.id).order("held_on",{ascending:false}).limit(8),
    ]);
    const indicatorResults=[
      ["students",students],["enrollments",enrollments],["courses",courses],["divisions",divisions],
      ["attendance_sessions",sessions],["attendance_records",absences],["assessments",assessments],
      ["grade_records",gradeRecords],["recent_attendance_sessions",recentSessions],
      ["recent_prefect_attendance_sessions",prefectSessions],
    ] as const;
    const failures=indicatorResults.flatMap(([name,result])=>result.error?[{name,code:result.error.code,message:result.error.message}]:[]);
    if(failures.length){
      console.error("[director-dashboard] indicator queries failed", {institutionId:institution.id,failures});
      throw new Error("No se pudieron cargar los indicadores institucionales: "+failures.map(item=>`${item.name} (${item.code ?? "unknown"})`).join(", "));
    }
    metrics.students=students.count??0;
    metrics.enrollments=enrollments.count??0;
    metrics.courses=courses.count??0;
    metrics.divisions=divisions.count??0;
    metrics.sessions=sessions.count??0;
    metrics.absences=absences.count??0;
    metrics.assessments=assessments.count??0;
    metrics.gradeRecords=gradeRecords.count??0;
    recentRows=(recentSessions.data??[]) as Session[];
    prefectRows=(prefectSessions.data??[]) as PrefectSession[];
    const divisionIds=[...new Set([...recentRows,...prefectRows].map(row=>row.division_id))];
    const {data:divisionRows}=divisionIds.length
      ? await supabase.from("divisions").select("id,name,course_id").eq("institution_id",institution.id).in("id",divisionIds)
      : {data:[]};
    const courseIds=[...new Set((divisionRows??[]).map(row=>row.course_id))];
    const {data:courseRows}=courseIds.length
      ? await supabase.from("courses").select("id,name").eq("institution_id",institution.id).in("id",courseIds)
      : {data:[]};
    const courseNamesById=new Map((courseRows??[]).map(row=>[row.id,row.name]));
    for(const row of divisionRows??[]){
      divisionNames.set(row.id,row.name);
      courseNames.set(row.id,courseNamesById.get(row.course_id)??"Curso");
    }
  }
  const sessionStatus:Record<string,string>={open:"Abierta",submitted:"Presentada",locked:"Cerrada"};
  const subprofileTools: {title:string;detail:string;href:string;permission:string;icon:typeof BookOpen}[] = (() => {
    const common = [
      {title:"Seguimiento de alumnos",detail:"Consultar legajos y trayectorias escolares.",href:"students",permission:"students.read",icon:GraduationCap},
      {title:"Aulas virtuales",detail:"Supervisar espacios, materiales y actividades.",href:"classroom",permission:"classroom.read",icon:BookOpen},
      {title:"Gestión administrativa",detail:"Consultar y dar seguimiento a trámites y registros institucionales.",href:"administrative",permission:"administrative_records.read",icon:ClipboardList},
    ];
    switch (membership?.director_subprofile) {
      case "secretaria":
        return [
          {title:"Legajos de alumnos",detail:"Consultar información académica habilitada.",href:"students",permission:"students.read",icon:GraduationCap},
          {title:"Boletines",detail:"Consultar el estado de publicación de boletines.",href:"report-cards",permission:"reports.read",icon:FileText},
          {title:"Repositorio documental",detail:"Consultar documentación y archivos institucionales.",href:"admin-documents",permission:"admin_documents.read",icon:FolderOpen},
          {title:"Personal institucional",detail:"Consultar perfiles y accesos autorizados.",href:"users",permission:"memberships.manage",icon:Users},
        ];
      case "director_proyectos":
        return [
          {title:"Calendario institucional",detail:"Coordinar jornadas, proyectos y fechas escolares.",href:"calendar",permission:"academic_calendar.manage",icon:CalendarDays},
          ...common,
          {title:"Comunicados",detail:"Difundir novedades de proyectos y actividades.",href:"announcements",permission:"announcements.manage",icon:Megaphone},
        ];
      case "director_deportes":
        return [
          {title:"Calendario institucional",detail:"Organizar encuentros, jornadas y actividades deportivas.",href:"calendar",permission:"academic_calendar.manage",icon:CalendarDays},
          ...common,
          {title:"Asistencia",detail:"Consultar registros institucionales de asistencia.",href:"attendance",permission:"attendance.read",icon:CalendarCheck},
        ];
      case "representante_legal":
        return [
          {title:"Repositorio documental",detail:"Consultar documentación institucional autorizada.",href:"admin-documents",permission:"admin_documents.read",icon:FolderOpen},
          {title:"Personal institucional",detail:"Consultar perfiles y accesos autorizados.",href:"users",permission:"memberships.manage",icon:Users},
          {title:"Comunicados",detail:"Consultar y gestionar comunicaciones institucionales.",href:"announcements",permission:"announcements.manage",icon:Megaphone},
        ];
      case "pedagoga":
        return [
          ...common,
          {title:"Calificaciones",detail:"Consultar evaluaciones y registros de aprendizaje.",href:"grades",permission:"grades.read",icon:ClipboardList},
          {title:"Boletines",detail:"Acompañar el seguimiento de informes académicos.",href:"report-cards",permission:"reports.read",icon:FileText},
        ];
      case "vicerrector":
        return [
          ...common,
          {title:"Asistencia",detail:"Supervisar la asistencia institucional.",href:"attendance",permission:"attendance.read",icon:CalendarCheck},
          {title:"Calificaciones",detail:"Consultar evaluaciones y resultados académicos.",href:"grades",permission:"grades.read",icon:ClipboardList},
          {title:"Calendario institucional",detail:"Consultar y organizar el calendario escolar.",href:"calendar",permission:"academic_calendar.manage",icon:CalendarDays},
        ];
      case "rector":
      default:
        return [
          ...common,
          {title:"Asistencia",detail:"Supervisar registros de asistencia.",href:"attendance",permission:"attendance.read",icon:CalendarCheck},
          {title:"Calificaciones",detail:"Consultar evaluaciones y resultados académicos.",href:"grades",permission:"grades.read",icon:ClipboardList},
          {title:"Boletines",detail:"Supervisar informes académicos publicados.",href:"report-cards",permission:"reports.read",icon:FileText},
          {title:"Calendario institucional",detail:"Organizar fechas y actividades escolares.",href:"calendar",permission:"academic_calendar.manage",icon:CalendarDays},
        ];
    }
  })().filter((tool,index,all) => permissions.has(tool.permission) && all.findIndex(item=>item.href===tool.href)===index);

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-8">
    <div className="mx-auto max-w-7xl space-y-6">
      <Link href={isSuperadminWorkspace?"/dashboard/platform":`/dashboard/${slug}`} className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-violet-700"><ArrowLeft size={16}/> {isSuperadminWorkspace?"Volver al control global":"Volver al espacio institucional"}</Link>
      <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-violet-900 p-7 text-white shadow-sm">
        <span className="text-xs font-semibold tracking-widest text-indigo-100">SEGUIMIENTO Y SUPERVISIÓN</span>
        <h1 className="mt-3 text-3xl font-bold">Panel directivo</h1>
        <p className="mt-2 text-sm text-indigo-100">{institution.display_name} · {directorTitle} · Indicadores generales de actividad académica e institucional.</p>
      </header>

      {subprofileTools.length > 0 && <section className="rounded-2xl border border-violet-100 bg-white p-5 shadow-sm">
        <div className="mb-4">
          <p className="text-xs font-bold tracking-widest text-violet-700">HERRAMIENTAS SEGÚN TU FUNCIÓN</p>
          <h2 className="mt-1 text-lg font-bold text-slate-950">Accesos prioritarios · {directorTitle}</h2>
          <p className="mt-1 text-sm text-slate-500">Se muestran únicamente las herramientas habilitadas por los permisos efectivos de tu cuenta.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {subprofileTools.map(({title,detail,href,icon:Icon}) => <Link key={href} href={`/dashboard/${slug}/${href}`} className="group flex items-start gap-3 rounded-xl border border-slate-200 p-4 transition hover:border-violet-300 hover:bg-violet-50/40">
            <span className="rounded-lg bg-violet-50 p-2.5 text-violet-700"><Icon size={19}/></span>
            <span><strong className="text-sm text-slate-900">{title}</strong><span className="mt-1 block text-xs leading-5 text-slate-500">{detail}</span></span>
          </Link>)}
        </div>
      </section>}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Alumnos activos" value={metrics.students} detail="Legajos activos en la institución" icon={GraduationCap}/>
        <Metric label="Matrículas activas" value={metrics.enrollments} detail="Inscripciones vigentes" icon={Users}/>
        <Metric label="Cursos y divisiones" value={`${metrics.courses} / ${metrics.divisions}`}  detail="Estructura académica" icon={BookOpen}/>
        <Metric label="Sesiones de asistencia" value={metrics.sessions} detail="Últimos 30 días" icon={CalendarCheck}/>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-slate-500">Ausencias registradas</p>
          <p className="mt-2 text-3xl font-bold">{metrics.absences}</p>
          <p className="mt-1 text-xs text-slate-500">Total histórico de registros de inasistencia disponibles para supervisión.</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-slate-500">Actividad de evaluación</p>
          <p className="mt-2 text-3xl font-bold">{metrics.assessments}</p>
          <p className="mt-1 text-xs text-slate-500">{metrics.gradeRecords} calificaciones registradas en evaluaciones.</p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-semibold">Últimas sesiones de asistencia</h2><p className="mt-1 text-xs text-slate-500">Actividad reciente registrada por curso y división.</p></div>
        {recentRows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3">Fecha</th><th className="px-5 py-3">Curso / división</th><th className="px-5 py-3">Turno</th><th className="px-5 py-3">Estado</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{recentRows.map(row=><tr key={row.id}>
            <td className="px-5 py-3">{new Date(`${row.held_on}T12:00:00`).toLocaleDateString("es-AR")}</td>
            <td className="px-5 py-3 font-medium">{courseNames.get(row.division_id) ?? "Curso"} · {divisionNames.get(row.division_id) ?? "División"}</td>
            <td className="px-5 py-3 text-slate-600">{row.period_label || "—"}</td>
            <td className="px-5 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold">{sessionStatus[row.status] ?? row.status}</span></td>
          </tr>)}</tbody>
        </table></div> : <p className="p-8 text-center text-sm text-slate-500">Todavía no hay sesiones de asistencia registradas.</p>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4"><div><h2 className="font-semibold">Últimas planillas de Preceptoría</h2><p className="mt-1 text-xs text-slate-500">Consulta institucional de solo lectura; cada preceptor conserva la autoría de sus registros.</p></div><Link href={`/dashboard/${slug}/direction/prefect-attendance`} className="rounded-lg border border-violet-200 px-3 py-2 text-sm font-semibold text-violet-700 hover:bg-violet-50">Ver historial completo</Link></div>
        {prefectRows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3">Fecha</th><th className="px-5 py-3">Curso / división</th><th className="px-5 py-3">Turno</th><th className="px-5 py-3">Estado</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{prefectRows.map(row=><tr key={row.id}>
            <td className="px-5 py-3"><Link href={`/dashboard/${slug}/direction/prefect-attendance/${row.id}`} className="font-semibold text-violet-700 underline-offset-4 hover:underline">{new Date(`${row.held_on}T12:00:00`).toLocaleDateString("es-AR")} · Ver detalle</Link></td>
            <td className="px-5 py-3 font-medium">{courseNames.get(row.division_id) ?? "Curso"} · {divisionNames.get(row.division_id) ?? "División"}</td>
            <td className="px-5 py-3 text-slate-600">{row.period_label || "—"}</td>
            <td className="px-5 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold">{row.status==="open"?"Abierta":row.status==="closed"?"Cerrada":row.status}</span></td>
          </tr>)}</tbody>
        </table></div> : <p className="p-8 text-center text-sm text-slate-500">Todavía no hay planillas de Preceptoría registradas.</p>}
      </section>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {permissions.has("students.read")&&<Link href={`/dashboard/${slug}/students`} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-700 hover:border-violet-300"><GraduationCap className="text-violet-700"/> Alumnos</Link>}
        {permissions.has("attendance.read")&&<Link href={`/dashboard/${slug}/attendance`} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-700 hover:border-violet-300"><CalendarCheck className="text-violet-700"/> Asistencia</Link>}
        {permissions.has("grades.read")&&<Link href={`/dashboard/${slug}/grades`} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-700 hover:border-violet-300"><ClipboardList className="text-violet-700"/> Calificaciones</Link>}
        {permissions.has("reports.read")&&<Link href={`/dashboard/${slug}/report-cards`} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 font-semibold text-slate-700 hover:border-violet-300"><FileText className="text-violet-700"/> Boletines</Link>}
      </section>
      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Gestión institucional</h2>
          <p className="mt-1 text-sm text-slate-500">Accesos directos a las herramientas de supervisión, comunicación y organización del colegio.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {permissions.has("classroom.read")&&<Link href={`/dashboard/${slug}/classroom`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-violet-50 p-3 text-violet-700"><Eye size={20}/></span><span><strong className="text-sm text-slate-900">Supervisar aulas virtuales</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Consultar aulas, materiales y actividades en modo de solo lectura.</span></span>
          </Link>}
          {permissions.has("memberships.manage")&&<Link href={`/dashboard/${slug}/users`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-sky-50 p-3 text-sky-700"><Users size={20}/></span><span><strong className="text-sm text-slate-900">Planilla del personal</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Consultar y gestionar los perfiles institucionales autorizados.</span></span>
          </Link>}
          {permissions.has("announcements.manage")&&<Link href={`/dashboard/${slug}/announcements`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-amber-50 p-3 text-amber-700"><Megaphone size={20}/></span><span><strong className="text-sm text-slate-900">Comunicados</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Publicar avisos para personal, estudiantes y familias.</span></span>
          </Link>}
          {permissions.has("messages.read")&&<Link href={`/dashboard/${slug}/messages`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-cyan-50 p-3 text-cyan-700"><MessageSquareText size={20}/></span><span><strong className="text-sm text-slate-900">Mensajes internos</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Comunicación privada con integrantes de la institución.</span></span>
          </Link>}
          {permissions.has("admin_documents.read")&&<Link href={`/dashboard/${slug}/admin-documents`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-emerald-50 p-3 text-emerald-700"><FolderOpen size={20}/></span><span><strong className="text-sm text-slate-900">Repositorio documental</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Consultar documentación institucional habilitada.</span></span>
          </Link>}
          {permissions.has("academic_calendar.manage")&&<Link href={`/dashboard/${slug}/calendar`} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-violet-300 hover:shadow-md">
            <span className="rounded-xl bg-orange-50 p-3 text-orange-700"><CalendarDays size={20}/></span><span><strong className="text-sm text-slate-900">Calendario académico</strong><span className="mt-1 block text-xs leading-5 text-slate-500">Organizar y consultar fechas y actividades institucionales.</span></span>
          </Link>}
        </div>
      </section>
      <p className="text-xs leading-relaxed text-slate-500">Los indicadores se calculan con los registros disponibles y los permisos efectivos de tu perfil. Este panel es de consulta: no modifica asistencia ni calificaciones.</p>
    </div>
  </main>;
}

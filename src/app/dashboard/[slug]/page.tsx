import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { signOut } from "../actions";
import { WorkspaceExperience } from "./workspace-experience";
import DelegatedSupportWorkspace from "@/components/admin/delegated-support-workspace";

const modules: { name: string; detail: string; icon: string; href: string; permissions: string[]; role: string; category: "Académico" | "Gestión" | "Comunidad" }[] = [
  { name: "Docentes", detail: "Enseñanza, aulas, actividades y evaluaciones", icon: "classroom", href: "teaching", permissions: ["classroom.read"], role: "teacher", category: "Académico" },
  { name: "Preceptor", detail: "Divisiones, seguimiento y asistencia", icon: "prefect", href: "prefect", permissions: ["students.read", "attendance.read"], role: "prefect", category: "Académico" },
  { name: "Alumnos", detail: "Trayectoria, aulas y actividades personales", icon: "students", href: "student", permissions: ["institution.read"], role: "student", category: "Académico" },
  { name: "Tutor", detail: "Seguimiento académico y comunicación familiar", icon: "portal", href: "portal", permissions: ["institution.read"], role: "guardian", category: "Comunidad" },
  { name: "Directivos", detail: "Indicadores y supervisión institucional", icon: "direction", href: "direction", permissions: ["reports.read", "students.read", "attendance.read", "grades.read"], role: "director", category: "Gestión" },
  { name: "Administrativos", detail: "Documentación, trámites y registros", icon: "administrative", href: "administrative", permissions: ["administrative_records.read"], role: "administrative", category: "Gestión" },
  { name: "Administrador", detail: "Usuarios, permisos y configuración del colegio", icon: "users", href: "admin-center", permissions: ["institution.manage"], role: "institution_admin", category: "Gestión" },
];

export default async function InstitutionWorkspace({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const platformRpc = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{
      data: unknown; error: { message: string } | null;
    }>;
  };
  let institution = null as { id: string; display_name: string; slug: string } | null;
  let isSuperadminWorkspace = false;
  if (isPlatformSuperAdmin(user)) {
    const resolved = await platformRpc.rpc("platform_resolve_institution_workspace_by_slug", { p_slug: slug });
    const context = resolved.data && typeof resolved.data === "object"
      ? resolved.data as { status?: string; identity_mode?: string; institution_id?: string; institution?: { id?: string; display_name?: string; slug?: string } }
      : null;
    if (!resolved.error && context?.status === "active" && context.identity_mode === "global_superadmin"
      && context.institution?.id && context.institution.display_name && context.institution.slug) {
      institution = { id: context.institution.id, display_name: context.institution.display_name, slug: context.institution.slug };
      isSuperadminWorkspace = true;
    } else {
      redirect("/dashboard/platform");
    }
  } else {
    const { data } = await supabase.from("institutions")
      .select("id,display_name,slug").eq("slug", slug).eq("status", "active").maybeSingle();
    institution = data;
  }
  if (!institution) {
    const delegated = await platformRpc.rpc("platform_resolve_delegated_context_by_slug", {
      p_slug: slug,
    });
    const context = delegated.data && typeof delegated.data === "object"
      ? delegated.data as {
        delegation_id?: string; expires_at?: string; mode?: string; module_scope?: string[];
        institution?: { display_name?: string; slug?: string };
      }
      : null;
    if (!delegated.error && context?.mode === "delegated_support_read_only"
      && context.delegation_id && context.expires_at
      && context.institution?.display_name && context.institution.slug) {
      return <DelegatedSupportWorkspace
        institutionName={context.institution.display_name}
        institutionSlug={context.institution.slug}
        delegationId={context.delegation_id}
        expiresAt={context.expires_at}
        moduleScopes={context.module_scope ?? []}
      />;
    }
    redirect("/dashboard");
  }

  const { data: membership } = isSuperadminWorkspace
    ? { data: null }
    : await supabase.from("memberships").select("id,status,director_subprofile")
      .eq("institution_id", institution.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership && !isSuperadminWorkspace) {
    const delegated = await platformRpc.rpc("platform_resolve_delegated_context", {
      p_institution_id: institution.id,
    });
    const delegatedContext = delegated.data && typeof delegated.data === "object"
      ? delegated.data as { delegation_id?: string; expires_at?: string; mode?: string; module_scope?: string[] }
      : null;
    if (!delegated.error && delegatedContext?.mode === "delegated_support_read_only"
      && delegatedContext.delegation_id && delegatedContext.expires_at) {
      return <DelegatedSupportWorkspace
        institutionName={institution.display_name}
        institutionSlug={slug}
        delegationId={delegatedContext.delegation_id}
        expiresAt={delegatedContext.expires_at}
        moduleScopes={delegatedContext.module_scope ?? []}
      />;
    }
    redirect("/dashboard");
  }

  const { data: roleRows } = isSuperadminWorkspace
    ? { data: [] as { roles: { key: string; name: string } | null }[] }
    : await supabase.from("membership_roles").select("roles(key,name)").eq("membership_id", membership!.id);
  const roleNames = isSuperadminWorkspace ? ["Superadministrador global"]
    : (roleRows ?? []).map((row) => row.roles?.name).filter(Boolean) as string[];
  // Superadmin is a global identity, not a synthetic institutional membership.
  // Module visibility is handled by an explicit workspace allowlist below.
  const roleKeys = isSuperadminWorkspace
    ? []
    : (roleRows ?? []).map((row) => row.roles?.key).filter(Boolean) as string[];
  const workspacePermissions = isSuperadminWorkspace
    ? await platformRpc.rpc("platform_list_workspace_permissions", { p_institution_id: institution.id })
    : null;
  if (workspacePermissions?.error) redirect("/dashboard/platform");
  const permissions = isSuperadminWorkspace
    ? new Set(Array.isArray(workspacePermissions?.data)
      ? workspacePermissions.data.filter((value): value is string => typeof value === "string")
      : [])
    : await getMembershipPermissions(supabase, membership!.id);
  const superadminModuleHrefs = new Set(["teaching", "prefect", "student", "portal", "direction", "administrative", "admin-center"]);
  const visibleModules = modules.filter((module) =>
    module.permissions.every((permission) => permissions.has(permission)) &&
    (isSuperadminWorkspace ? superadminModuleHrefs.has(module.href) : roleKeys.includes(module.role))
  ).map((module) => ({
    name: module.name, detail: module.detail, icon: module.icon,
    href: `/dashboard/${slug}/${isSuperadminWorkspace && module.href === "student" ? "students" : module.href}`, category: module.category,
    unread: undefined,
  }));

  const { count: unreadNotificationCount } = !isSuperadminWorkspace && membership && permissions.has("institution.read")
    ? await supabase.from("notifications").select("id", { count: "exact", head: true })
      .eq("institution_id", institution.id).eq("recipient_membership_id", membership.id).is("read_at", null)
    : { count: 0 };
  const modulesWithUnread = visibleModules.map((module) => ({ ...module, unread: module.href.endsWith("/notifications") ? unreadNotificationCount ?? 0 : undefined }));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
  const assignmentQuery = supabase.from("staff_assignments").select("starts_on,ends_on")
    .eq("institution_id", institution.id);
  const { data: assignmentRows } = isSuperadminWorkspace
    ? { data: [] as { starts_on: string | null; ends_on: string | null }[] }
    : await assignmentQuery.eq("membership_id", membership!.id);
  const currentAssignmentCount = (assignmentRows ?? []).filter((assignment) =>
    (!assignment.starts_on || assignment.starts_on <= today) && (!assignment.ends_on || assignment.ends_on >= today)
  ).length;

  const profileCard = await (async () => {
    if (isSuperadminWorkspace) return null;
    const eligibleRoles = ["teacher", "institution_admin", "administrative", "director", "prefect", "student", "guardian"];
    if (!roleKeys.some((role) => eligibleRoles.includes(role))) return null;
    const { data: personalProfile } = await supabase.from("profiles")
      .select("first_name,last_name,display_name,avatar_path,avatar_style")
      .eq("id", user.id).maybeSingle();
    let avatarUrl: string | null = null;
    if (personalProfile?.avatar_path) {
      const { data } = await supabase.storage.from("teacher-profile-photos").createSignedUrl(personalProfile.avatar_path, 600);
      avatarUrl = data?.signedUrl ?? null;
    }
    const name = [personalProfile?.first_name, personalProfile?.last_name].filter(Boolean).join(" ").trim()
      || personalProfile?.display_name || "Usuario";
    const directorSubprofileLabels: Record<string, string> = { rector: "Rector", vicerrector: "Vicerrector", secretaria: "Secretaría", director_proyectos: "Director de Proyectos", director_deportes: "Director de Deportes", representante_legal: "Representante Legal", pedagoga: "Pedagoga" };
    const roleLabel = roleKeys.includes("teacher") ? "Docente"
      : roleKeys.includes("prefect") ? "Preceptor"
      : roleKeys.includes("director") ? directorSubprofileLabels[membership!.director_subprofile ?? ""] ?? "Directivo"
      : roleKeys.includes("administrative") ? "Administrativo"
      : roleKeys.includes("institution_admin") ? "Administrador" : roleKeys.includes("guardian") ? "Tutor" : "Alumno";
    const profileHref = roleKeys.includes("teacher") ? "teaching/profile"
      : roleKeys.includes("student") ? "student/profile" : "profile";
    let subjects: string[] = [];
    if (roleKeys.includes("teacher")) {
      const { data: assignments } = await supabase.from("staff_assignments").select("course_subject_id")
        .eq("institution_id", institution.id).eq("membership_id", membership!.id).eq("assignment_type", "teacher")
        .or(`starts_on.is.null,starts_on.lte.${today}`).or(`ends_on.is.null,ends_on.gte.${today}`);
      const subjectIds = [...new Set((assignments ?? []).map((item) => item.course_subject_id).filter((id): id is string => Boolean(id)))];
      if (subjectIds.length) {
        const { data: subjectRows } = await supabase.from("course_subjects").select("subject_id")
          .eq("institution_id", institution.id).in("id", subjectIds);
        const ids = [...new Set((subjectRows ?? []).map((item) => item.subject_id))];
        if (ids.length) {
          const { data: names } = await supabase.from("subjects").select("name").eq("institution_id", institution.id).in("id", ids).order("name");
          subjects = [...new Set((names ?? []).map((item) => item.name))];
        }
      }
    }
    return { name, avatarUrl, avatarStyle: personalProfile?.avatar_style ?? "neutral", subjects, roleLabel, profileHref };
  })();

  const quickLinks: { title: string; detail: string; href: string; icon: string; tone: string }[] = [];
  const addQuick = (title: string, detail: string, href: string, icon: string, tone: string) =>
    quickLinks.push({ title, detail, href: `/dashboard/${slug}/${href}`, icon, tone });
  if (roleKeys.some((role) => ["institution_admin","administrative","director","prefect","guardian"].includes(role))) {
    addQuick(roleKeys.includes("guardian") ? "Mi perfil de tutor" : "Mi perfil", "Foto, nombre visible y datos de contacto", "profile", "profile", "quick-mint");
  }
  if (roleKeys.includes("guardian")) {
    addQuick("Mis citaciones", "Consultar entrevistas y responder solicitudes", "appointments", "appointments", "quick-orange");
    addQuick("Mensajes", "Conversaciones con docentes y equipo institucional", "messages", "messages", "quick-cyan");
    addQuick("Comunicados", "Leer novedades y avisos del colegio", "announcements", "announcements", "quick-violet");
  }
  if (roleKeys.includes("student")) {
    addQuick("Mi perfil de alumno", "Fotografía, avatar y datos personales", "student/profile", "profile", "quick-mint");
    addQuick("Sumarme a un aula", "Ingresar con el código o QR compartido por tu docente", `/join/classroom?school=${encodeURIComponent(slug)}`, "classroom", "quick-green");
  }
  if (permissions.has("institution.read")) {
    addQuick("Mis notificaciones", "Avisos y preferencias personales", "notifications", "notifications", "quick-orange");
  }
  if (roleKeys.includes("teacher")) {
    if (permissions.has("classroom.read")) addQuick("Aula virtual", "Clases, tareas y materiales", "classroom", "classroom", "quick-violet");
    addQuick("Mi perfil docente", "Foto, títulos y contacto", "teaching/profile", "profile", "quick-mint");
    addQuick("Mensajes a tutores", "Contactar a las familias", "messages", "messages", "quick-cyan");
    addQuick("Citaciones", "Solicitar y hacer seguimiento", "appointments", "appointments", "quick-orange");
    addQuick("Informes de asistencia", "Reportes por división", "attendance/reports", "reports", "quick-green");
    addQuick("Calificaciones", "Evaluaciones y notas finales", "grades", "grades", "quick-indigo");
  }
  if (roleKeys.some((role) => role === "director" || role === "institution_admin") &&
      permissions.has("reports.read") && permissions.has("students.read") &&
      permissions.has("attendance.read") && permissions.has("grades.read")) {
    addQuick("Panel de Dirección", "Indicadores y seguimiento institucional", "direction", "direction", "quick-violet");
  }
  if (roleKeys.includes("prefect")) {
    addQuick("Espacio de preceptoría", "Divisiones, nóminas y seguimiento", "prefect", "prefect", "quick-blue");
    addQuick("Tomar asistencia", "Abrir el calendario y registrar asistencia por división", "prefect/attendance", "attendance", "quick-green");
    addQuick("Citaciones a tutores", "Convocar familias y seguir entrevistas", "appointments", "appointments", "quick-orange");
  }
  if (permissions.has("academic_calendar.manage")) addQuick("Programar eventos", "Crear jornadas, ferias, exámenes y reuniones", "calendar", "calendar", "quick-orange");
  if (roleKeys.includes("institution_admin")) addQuick("Centro de control", "Administración general y permisos", "admin-center", "users", "quick-indigo");
  if (roleKeys.some((role) => role === "administrative" || role === "director")) addQuick("Panel administrativo", "Comunicados, boletines y gestión institucional", "administrative-office", "administrative", "quick-cyan");
  if (currentAssignmentCount > 0) addQuick("Mis asignaciones", "Funciones, divisiones y materias", "teaching", "classroom", "quick-green");
  if (permissions.has("admin_documents.read")) addQuick("Documentación", "Archivos institucionales autorizados", "admin-documents", "administrative", "quick-cyan");
  if (permissions.has("memberships.manage")) addQuick("Usuarios y accesos", "Perfiles y permisos institucionales", "users", "users", "quick-indigo");
  if (permissions.has("institution.manage")) {
    addQuick("Calendario académico", "Ciclos y períodos lectivos", "settings/academic-calendar", "calendar", "quick-orange");
    addQuick("Estructura académica", "Niveles, cursos y asignaciones", "settings/academic-structure", "structure", "quick-violet");
    addQuick("Escalas de calificación", "Criterios numéricos y conceptuales", "settings/grading-scales", "scales", "quick-blue");
  }
  if (permissions.has("support.create")) addQuick("Ayuda y soporte", "Consultas y seguimiento de solicitudes", "support", "support", "quick-green");
  if (isSuperadminWorkspace) {
    quickLinks.length = 0;
    addQuick("Centro de control", "Administración integral de la institución", "admin-center", "users", "quick-indigo");
    addQuick("Aulas virtuales", "Supervisión y gestión de todas las aulas", "classroom", "classroom", "quick-violet");
    addQuick("Alumnos", "Legajos y trayectorias institucionales", "students", "students", "quick-mint");
    addQuick("Portal Tutor", "Vinculaciones familiares de la institución", "portal", "portal", "quick-cyan");
    addQuick("Dirección", "Indicadores y supervisión institucional", "direction", "direction", "quick-violet");
    addQuick("Preceptoría", "Divisiones y seguimiento institucional", "prefect", "prefect", "quick-blue");
    addQuick("Citaciones", "Supervisión y seguimiento de entrevistas", "appointments", "appointments", "quick-orange");
    addQuick("Mensajería", "Consulta auditada de conversaciones", "messages", "messages", "quick-cyan");
    addQuick("Administrativos", "Documentación y registros internos", "administrative", "administrative", "quick-blue");
  }

  return <WorkspaceExperience
    institutionName={institution.display_name}
    institutionSlug={slug}
    roleNames={roleNames}
    profileCard={profileCard}
    modules={modulesWithUnread}
    quickLinks={quickLinks}
    unreadCount={unreadNotificationCount ?? 0}
    assignmentCount={currentAssignmentCount}
    signOutAction={signOut}
  />;
}

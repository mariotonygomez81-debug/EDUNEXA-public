"use server";

import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

type JsonRow = Record<string, unknown>;
const VERSION = "1.0.0";
const MAX_ARCHIVE_BYTES = 12 * 1024 * 1024;
const TABLES = [
  "campuses",
  "grading_scales",
  "grading_scale_levels",
  "academic_years",
  "education_levels",
  "courses",
  "subjects",
  "divisions",
  "course_subjects",
  "students",
  "student_memberships",
  "guardians",
  "enrollments",
  "enrollment_events",
  "student_guardians",
  "staff_assignments",
  "administrative_records",
  "admin_documents",
  "prefect_novelties",
  "teacher_guardian_appointments",
  "prefect_attendance_sessions",
  "prefect_attendance_records",
  "notifications",
  "notification_preferences",
  "grading_periods",
  "report_card_workflows",
  "report_card_workflow_events",
  "report_card_snapshots",
  "academic_calendar_events",
  "attendance_sessions",
  "attendance_records",
  "assessments",
  "grade_records",
  "grade_record_events",
  "virtual_classrooms",
  "classroom_members",
  "classroom_materials",
  "classroom_term_feedback",
  "classroom_term_feedback_events",
  "assignments",
  "submissions",
  "classroom_assignment_assessments",
  "classroom_assignment_assessment_events",
  "announcements",
  "conversations",
  "conversation_members",
  "messages",
  "public_site_pages",
] as const;
type TableName = typeof TABLES[number];
const OPTIONAL_LEGACY_TABLES: readonly TableName[] = [
  "grade_record_events",
  "classroom_term_feedback",
  "classroom_term_feedback_events",
  "classroom_assignment_assessments",
  "classroom_assignment_assessment_events",
];

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}
function fail(message: string) {
  return { ok: false as const, message };
}
function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
async function context(slug: string) {
  if (!/^[a-z0-9-]{2,80}$/i.test(slug)) return null;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.is_anonymous || isPlatformSuperAdmin(user)) return null;
  const { data: institution } = await supabase.from("institutions")
    .select("id,slug,display_name").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) return null;
  const { data: membership } = await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id)
    .eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) return null;
  const permissions = await getMembershipPermissions(supabase, membership.id);
  const { data: roleRows } = await supabase.from("membership_roles")
    .select("roles(key)").eq("membership_id", membership.id).eq("institution_id", institution.id);
  const isInstitutionAdmin = (roleRows ?? []).some((row) => {
    const role = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    return role?.key === "institution_admin";
  });
  if (!isInstitutionAdmin || !permissions.has("institution.manage") || !permissions.has("memberships.manage") || !permissions.has("students.read")) return null;
  return { supabase, institution, actorId: user.id };
}
type ImportSummary = {
  process_version: "1.0.0";
  batches: number;
  first_recorded_at: string | null;
  last_recorded_at: string | null;
  source_rows: number;
  imported: number;
  skipped: number;
  pending: number;
  errors: number;
  mapping_count: number;
  by_dataset: Record<string, { source_rows: number; imported: number; skipped: number; pending: number; errors: number }>;
};
type Archive = {
  format: "EDUNEXA_INSTITUTION_BACKUP";
  schema_version: string;
  institution: { id: string; slug: string; display_name: string };
  created_at: string;
  created_by: string;
  data: Record<TableName, JsonRow[]>;
  memberships: JsonRow[];
  membership_roles: JsonRow[];
  profile_snapshots: JsonRow[];
  import_trace?: JsonRow[];
  import_summary?: ImportSummary;
  manifest: { checksum_sha256: string; counts: Record<string, number>; import_summary?: ImportSummary; excluded: string[] };
};

function archivePayload(archive: Archive) {
  return {
    format: archive.format,
    schema_version: archive.schema_version,
    institution: archive.institution,
    created_at: archive.created_at,
    created_by: archive.created_by,
    data: archive.data,
    memberships: archive.memberships,
    membership_roles: archive.membership_roles,
    profile_snapshots: archive.profile_snapshots,
    ...(Array.isArray(archive.import_trace) ? { import_trace: archive.import_trace } : {}),
    ...(archive.import_summary ? { import_summary: archive.import_summary } : {}),
  };
}
function validateArchive(value: unknown, institutionId: string) {
  if (!isObject(value)) return { ok: false as const, message: "El archivo de backup no tiene un formato válido." };
  const manifest = isObject(value.manifest) ? value.manifest : null;
  const institution = isObject(value.institution) ? value.institution : null;
  const data = isObject(value.data) ? value.data : null;
  if (value.format !== "EDUNEXA_INSTITUTION_BACKUP" || value.schema_version !== VERSION ||
      !institution || institution.id !== institutionId || !data || !manifest ||
      typeof manifest.checksum_sha256 !== "string" ||
      !Array.isArray(value.memberships) || !Array.isArray(value.membership_roles) ||
      !Array.isArray(value.profile_snapshots)) return { ok: false as const, message: "El archivo no corresponde a esta institución o a esta versión de EDUNEXA." };
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) {
      if (OPTIONAL_LEGACY_TABLES.includes(table) && data[table] === undefined) continue;
      return { ok: false as const, message: "El backup está incompleto: falta " + table + "." };
    }
    if ((data[table] as unknown[]).some((row) => !isObject(row) || row.institution_id !== institutionId)) {
      return { ok: false as const, message: "El backup contiene filas fuera de la institución de destino." };
    }
  }
  const membershipIds = new Set<string>();
  const membershipUsers = new Set<string>();
  for (const row of value.memberships) {
    if (!isObject(row) || row.institution_id !== institutionId ||
        typeof row.id !== "string" || typeof row.user_id !== "string") {
      return { ok: false as const, message: "El backup contiene una membresía fuera de alcance o incompleta." };
    }
    membershipIds.add(row.id);
    membershipUsers.add(row.user_id);
  }
  const importSummaryValue = isObject(value.import_summary) ? value.import_summary : null;
  if (value.import_summary !== undefined && (!importSummaryValue ||
    importSummaryValue.process_version !== "1.0.0" || !isObject(importSummaryValue.by_dataset) ||
    !["batches","source_rows","imported","skipped","pending","errors","mapping_count"].every((key) => Number.isInteger(importSummaryValue[key]) && Number(importSummaryValue[key]) >= 0))) {
    return { ok: false as const, message: "El resumen de importación del backup no es válido." };
  }
  if (value.import_summary !== undefined && (!manifest ||
    JSON.stringify(manifest.import_summary) !== JSON.stringify(value.import_summary))) {
    return { ok: false as const, message: "El resumen del manifiesto no coincide con la trazabilidad del archivo." };
  }
  if (value.import_trace !== undefined && (!Array.isArray(value.import_trace) || value.import_trace.some((entry) => {
    if (!isObject(entry) || typeof entry.batch_id !== "string" || !isObject(entry.trace)) return true;
    const trace = entry.trace;
    if (trace.process_version !== "1.0.0" || !Array.isArray(trace.errors) || !Array.isArray(trace.external_to_internal)) return true;
    if (JSON.stringify(trace).match(/"(password|access_token|refresh_token|token|secret|authorization|email|auth_user_id)"\s*:/i)) return true;
    return trace.external_to_internal.some((mapping) => !isObject(mapping) ||
      typeof mapping.source_external_id !== "string" || typeof mapping.target_type !== "string" ||
      typeof mapping.target_id !== "string");
  }))) return { ok: false as const, message: "La trazabilidad de importación contiene datos inválidos o sensibles." };
  if (value.membership_roles.some((row) => !isObject(row) ||
      typeof row.membership_id !== "string" || !membershipIds.has(row.membership_id) ||
      typeof row.role_id !== "string")) {
    return { ok: false as const, message: "El backup contiene perfiles sin una membresía institucional correspondiente." };
  }
  if (value.profile_snapshots.some((row) => !isObject(row) ||
      typeof row.id !== "string" || !membershipUsers.has(row.id))) {
    return { ok: false as const, message: "El backup contiene perfiles personales no vinculados a esta institución." };
  }
  const payload = archivePayload(value as unknown as Archive);
  const checksum = digest(payload);
  if (checksum !== manifest.checksum_sha256) return { ok: false as const, message: "El checksum SHA-256 no coincide. El archivo pudo modificarse o dañarse." };
  if (!isObject(manifest.counts) || !Array.isArray(manifest.excluded)) {
    return { ok: false as const, message: "El manifiesto del backup está incompleto." };
  }
  const manifestCounts = manifest.counts as Record<string, unknown>;
  for (const table of TABLES) {
    if (!Array.isArray(data[table]) && OPTIONAL_LEGACY_TABLES.includes(table) &&
        data[table] === undefined && manifestCounts[table] === undefined) continue;
    if (!Array.isArray(data[table]) || manifestCounts[table] !== (data[table] as unknown[]).length) {
      return { ok: false as const, message: "El manifiesto no coincide con el contenido de " + table + "." };
    }
  }
  if (manifestCounts.memberships !== value.memberships.length ||
      manifestCounts.membership_roles !== value.membership_roles.length ||
      manifestCounts.profile_snapshots !== value.profile_snapshots.length) {
    return { ok: false as const, message: "Los conteos de perfiles y membresías no coinciden con el manifiesto." };
  }
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes > MAX_ARCHIVE_BYTES) return { ok: false as const, message: "El archivo supera el límite de 12 MB." };
  const normalizedData = { ...data } as Record<TableName, JsonRow[]>;
  const normalizedCounts = { ...manifestCounts } as unknown as Record<string, number>;
  for (const table of OPTIONAL_LEGACY_TABLES) {
    if (normalizedData[table] === undefined) {
      normalizedData[table] = [];
      normalizedCounts[table] = 0;
    }
  }
  const normalizedPayload = { ...(value as Record<string, unknown>), data: normalizedData };
  const normalizedChecksum = digest(archivePayload(normalizedPayload as unknown as Archive));
  const normalizedArchive = {
    ...normalizedPayload,
    manifest: { ...(manifest as Record<string, unknown>), checksum_sha256: normalizedChecksum, counts: normalizedCounts },
  } as unknown as Archive;
  const normalizedBytes = Buffer.byteLength(JSON.stringify(normalizedArchive), "utf8");
  const total = TABLES.reduce((sum, table) => sum + normalizedData[table].length, 0) +
    value.memberships.length + value.membership_roles.length + value.profile_snapshots.length;
  if (total > 50000) return { ok: false as const, message: "El backup supera el límite de 50.000 registros." };
  if (normalizedBytes > MAX_ARCHIVE_BYTES) return { ok: false as const, message: "El archivo supera el límite de 12 MB." };
  return { ok: true as const, archive: normalizedArchive, checksum: normalizedChecksum, bytes: normalizedBytes, total };
}

export async function exportInstitutionBackup(slug: string) {
  const ctx = await context(slug);
  if (!ctx) return fail("Solo un Administrador institucional activo puede generar el backup.");
  try {
    const { supabase, institution } = ctx;
    const rpcClient = supabase as unknown as {
      rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const { data, error } = await rpcClient.rpc("export_institution_backup", { p_institution_id: institution.id });
    if (error || !isObject(data) || !isObject(data.data) ||
        !Array.isArray(data.memberships) || !Array.isArray(data.membership_roles) ||
        !Array.isArray(data.profile_snapshots)) {
      throw new Error("No se pudo generar el archivo mediante el exportador institucional seguro.");
    }
    const { data: importTrace, error: importTraceError } = await rpcClient.rpc("export_institution_import_trace", { p_institution_id: institution.id });
    if (importTraceError || !Array.isArray(importTrace)) throw new Error("No se pudo incorporar la trazabilidad de las cargas CSV al backup.");
    const byDataset: ImportSummary["by_dataset"] = {};
    let sourceRows=0, importedRows=0, skippedRows=0, pendingRows=0, errorRows=0;
    const timestamps = importTrace.map((entry) => isObject(entry) ? String(entry.created_at ?? "") : "").filter(Boolean).sort();
    for (const entry of importTrace) {
      if (!isObject(entry) || !isObject(entry.trace)) continue;
      const trace=entry.trace, key=String(trace.dataset ?? "unknown");
      const bucket=byDataset[key] ?? (byDataset[key]={source_rows:0,imported:0,skipped:0,pending:0,errors:0});
      const n=(value:unknown)=>Number.isFinite(Number(value))?Number(value):0;
      const errors=Array.isArray(trace.errors)?trace.errors.length:0;
      bucket.source_rows+=n(trace.source_rows);bucket.imported+=n(trace.imported);bucket.skipped+=n(trace.skipped);bucket.pending+=n(trace.pending);bucket.errors+=errors;
      sourceRows+=n(trace.source_rows);importedRows+=n(trace.imported);skippedRows+=n(trace.skipped);pendingRows+=n(trace.pending);errorRows+=errors;
    }
    const mappingCount = importTrace.reduce((sum, entry) => sum + (isObject(entry) && isObject(entry.trace) && Array.isArray(entry.trace.external_to_internal) ? entry.trace.external_to_internal.length : 0), 0);
    const importSummary: ImportSummary = {
      process_version:"1.0.0", batches:importTrace.length,
      first_recorded_at:timestamps[0]??null,last_recorded_at:timestamps[timestamps.length-1]??null,
      source_rows:sourceRows,imported:importedRows,skipped:skippedRows,pending:pendingRows,errors:errorRows,mapping_count:mappingCount,by_dataset:byDataset,
    };
    const payload = {
      format: data.format as "EDUNEXA_INSTITUTION_BACKUP",
      schema_version: String(data.schema_version),
      institution: data.institution as Archive["institution"],
      created_at: String(data.created_at),
      created_by: String(data.created_by),
      data: data.data as Record<TableName, JsonRow[]>,
      memberships: data.memberships as JsonRow[],
      membership_roles: data.membership_roles as JsonRow[],
      profile_snapshots: data.profile_snapshots as JsonRow[],
      import_trace: importTrace as JsonRow[],
      import_summary: importSummary,
    };
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      if (!Array.isArray(payload.data[table])) throw new Error("El exportador no devolvió la tabla " + table + ".");
      counts[table] = payload.data[table].length;
    }
    counts.memberships = payload.memberships.length;
    counts.membership_roles = payload.membership_roles.length;
    counts.profile_snapshots = payload.profile_snapshots.length;
    counts.import_trace_batches = payload.import_trace?.length ?? 0;
    counts.imported_rows = importSummary.imported;
    counts.skipped_rows = importSummary.skipped;
    counts.pending_rows = importSummary.pending;
    counts.import_errors = importSummary.errors;
    counts.import_trace_mappings = importSummary.mapping_count;

    const checksum = digest(payload);
    const archive: Archive = {
      ...payload,
      manifest: {
        checksum_sha256: checksum,
        counts,
        import_summary: importSummary,
        excluded: ["contraseñas", "tokens", "sesiones", "secretos", "credenciales Auth", "archivos privados binarios y sus rutas de almacenamiento", "perfiles globales no vinculados a esta institución", "identificadores externos de facturación", "historial general de auditoría (se incluye únicamente la trazabilidad CSV de importación)"],
      },
    };
    const bytes = Buffer.byteLength(JSON.stringify(archive), "utf8");
    if (bytes > MAX_ARCHIVE_BYTES) throw new Error("El backup supera el límite de 12 MB. Dividí la exportación antes de continuar.");
    const { error: auditError } = await rpcClient.rpc("audit_institution_backup_export", {
      p_institution_id: institution.id, p_checksum: checksum, p_counts: counts,
    });
    if (auditError) throw new Error("No se pudo registrar el checksum del backup en la auditoría.");
    return { ok: true as const, archive };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "No se pudo generar el backup institucional.");
  }
}


type CorrespondenceItem = {
  source_external_id: string;
  source_guardian_external_id?: string | null;
  source_student_external_id?: string | null;
  source_staff_external_id?: string | null;
  source_division_external_id?: string | null;
  source_course_external_id?: string | null;
  source_subject_external_id?: string | null;
  source_related_external_ids?: { tutor?: string; alumno?: string; personal?: string; division?: string; curso?: string; materia?: string };
  target_type: string;
  target_id: string;
  target_membership_id?: string | null;
  target_student_id?: string | null;
  target_guardian_id?: string | null;
  target_status?: string | null;
  target_membership_status?: string | null;
  target_roles?: string[];
  assignment_type?: string | null;
  target_division_id?: string | null;
  target_course_subject_id?: string | null;
  starts_on?: string | null;
  ends_on?: string | null;
  is_primary?: boolean;
  can_view_grades?: boolean;
  can_view_attendance?: boolean;
  can_view_report_cards?: boolean;
  relationship_created_at?: string | null;
};
type CorrespondenceReport = {
  groups: Record<string, Array<Record<string, unknown>>>;
  totals: { total: number; current: number; missing: number; conflicts: number };
};
async function buildCorrespondenceReport(supabase: Awaited<ReturnType<typeof createClient>>, institutionId: string, trace: JsonRow[]): Promise<CorrespondenceReport> {
  const [membershipsResult, studentsResult, guardiansResult, linksResult, assignmentsResult, rolesResult] = await Promise.all([
    supabase.from("memberships").select("id,status").eq("institution_id", institutionId),
    supabase.from("students").select("id,status").eq("institution_id", institutionId),
    supabase.from("guardians").select("id,membership_id").eq("institution_id", institutionId),
    supabase.from("student_guardians").select("student_id,guardian_id,is_primary,can_view_grades,can_view_attendance,can_view_report_cards,created_at").eq("institution_id", institutionId),
    supabase.from("staff_assignments").select("id,membership_id,assignment_type,division_id,course_subject_id,starts_on,ends_on").eq("institution_id", institutionId),
    supabase.from("membership_roles").select("membership_id,roles(key)").eq("institution_id", institutionId),
  ]);
  if (membershipsResult.error || studentsResult.error || guardiansResult.error || linksResult.error || assignmentsResult.error || rolesResult.error) {
    throw new Error("No se pudieron contrastar todas las correspondencias con los registros actuales de la institución.");
  }
  const memberships = new Map((membershipsResult.data ?? []).map(row => [row.id, row]));
  const students = new Map((studentsResult.data ?? []).map(row => [row.id, row]));
  const guardians = new Map((guardiansResult.data ?? []).map(row => [row.id, row]));
  const links = new Map((linksResult.data ?? []).map(row => [row.student_id + ":" + row.guardian_id, row]));
  const assignments = new Map((assignmentsResult.data ?? []).map(row => [row.id, row]));
  const rolesByMembership = new Map<string, string[]>();
  for (const row of rolesResult.data ?? []) {
    const role = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    if (role?.key) rolesByMembership.set(row.membership_id, [...(rolesByMembership.get(row.membership_id) ?? []), role.key]);
  }
  const groups: CorrespondenceReport["groups"] = {
    alumnos: [], tutores: [], vinculos_tutor_alumno: [], asignaciones_personal: [],
  };
  const totals = { total: 0, current: 0, missing: 0, conflicts: 0 };
  const safeId = (value: unknown) => typeof value === "string" && value.length <= 128 && !value.includes("@") ? value : "";
  const add = (group: keyof typeof groups, mapping: CorrespondenceItem, batchId: string) => {
    const external = safeId(mapping.source_external_id);
    if (!external) return;
    let status: "vigente" | "referencia_faltante" | "conflicto" = "vigente";
    let detail = "Correspondencia encontrada en la institución.";
    const membershipId = safeId(mapping.target_membership_id);
    const studentId = safeId(mapping.target_student_id);
    const guardianId = safeId(mapping.target_guardian_id);
    const targetId = safeId(mapping.target_id);
    let profile: string[] = [];
    let membershipStatus: string | null = null;
    const differences: string[] = [];
    let studentStatus: string | null = null;
    if (group === "alumnos") {
      const target = students.get(targetId);
      if (!target) { status = "referencia_faltante"; detail = "No existe el alumno interno indicado."; }
      else {
        studentStatus = target.status ?? null;
        if (mapping.target_status && mapping.target_status !== studentStatus) differences.push("Cambió el estado del alumno.");
      }
    } else if (group === "tutores" || group === "asignaciones_personal") {
      const isStaffMembership = group === "asignaciones_personal" && mapping.target_type === "staff_membership";
      const membership = memberships.get(group === "tutores" || isStaffMembership ? targetId : membershipId);
      if (!membership) { status = "referencia_faltante"; detail = "No existe la membresía institucional indicada."; }
      else {
        membershipStatus = membership.status ?? null;
        profile = rolesByMembership.get(membership.id) ?? [];
        if (mapping.target_membership_status && mapping.target_membership_status !== membershipStatus) differences.push("Cambió el estado de la membresía.");
        if (Array.isArray(mapping.target_roles) && JSON.stringify([...mapping.target_roles].sort()) !== JSON.stringify([...profile].sort())) differences.push("Cambió el perfil o los roles de la membresía.");
        if (group === "asignaciones_personal" && !isStaffMembership) {
          const assignment = assignments.get(targetId);
          if (!assignment) { status = "referencia_faltante"; detail = "No existe la asignación interna indicada."; }
          else if (assignment.membership_id !== membershipId || assignment.assignment_type !== mapping.assignment_type ||
            (assignment.division_id ?? null) !== (mapping.target_division_id ?? null) ||
            (assignment.course_subject_id ?? null) !== (mapping.target_course_subject_id ?? null) ||
            (assignment.starts_on ?? null) !== (mapping.starts_on ?? null) ||
            (assignment.ends_on ?? null) !== (mapping.ends_on ?? null)) {
            status = "conflicto"; detail = "La asignación existe, pero sus referencias o perfil no coinciden con el manifiesto.";
          }
        }
      }
    } else {
      const membership = memberships.get(membershipId);
      const student = students.get(studentId);
      const guardian = guardians.get(guardianId);
      const link = links.get(studentId + ":" + guardianId);
      if (!membership || !student || !guardian || !link) {
        status = "referencia_faltante";
        detail = "Falta la membresía del tutor, el alumno, el tutor institucional o la relación.";
      } else if (guardian.membership_id !== membershipId) {
        status = "conflicto"; detail = "El tutor interno pertenece a otra membresía.";
      } else {
        membershipStatus = membership.status ?? null;
        studentStatus = student.status ?? null;
        profile = rolesByMembership.get(membershipId) ?? [];
        if (mapping.target_membership_status && mapping.target_membership_status !== membershipStatus) differences.push("Cambió el estado de la membresía del tutor.");
        if (mapping.target_status && mapping.target_status !== "linked") differences.push("El estado archivado de la relación no es linked.");
        if (link.is_primary !== mapping.is_primary || link.can_view_grades !== mapping.can_view_grades ||
            link.can_view_attendance !== mapping.can_view_attendance || link.can_view_report_cards !== mapping.can_view_report_cards) {
          differences.push("Cambió la configuración de permisos o relación tutor-alumno.");
        }
      }
    }
    if (status === "vigente" && differences.length) {
      status = "conflicto";
      detail = differences.join(" ");
    }
    totals.total++;
    if (status === "vigente") totals.current++;
    else if (status === "referencia_faltante") totals.missing++;
    else totals.conflicts++;
    groups[group].push({
      lote: batchId,
      identificador_externo: external,
      ...(mapping.source_related_external_ids ? { referencias_externas: mapping.source_related_external_ids } : {}),
      tipo_destino: mapping.target_type,
      id_destino: targetId,
      id_membresia: membershipId || (mapping.target_type === "staff_membership" || mapping.target_type === "guardian_membership" ? targetId : null),
      id_alumno: studentId || (group === "alumnos" ? targetId : null),
      id_tutor_relacion: guardianId || null,
      id_asignacion: group === "asignaciones_personal" && mapping.target_type === "staff_assignment" ? targetId : null,
      perfil: profile,
      estado_membresia: membershipStatus ?? mapping.target_membership_status ?? null,
      estado_alumno: studentStatus ?? mapping.target_status ?? null,
      estado_relacion: group === "vinculos_tutor_alumno" ? (status === "vigente" ? "linked" : status) : null,
      estado_asignacion: group === "asignaciones_personal" ? (mapping.target_status ?? null) : null,
      tipo_asignacion: mapping.assignment_type ?? null,
      division_id: mapping.target_division_id ?? null,
      materia_curso_id: mapping.target_course_subject_id ?? null,
      inicio: mapping.starts_on ?? null,
      fin: mapping.ends_on ?? null,
      permisos_relacion: group === "vinculos_tutor_alumno" ? {
        principal: mapping.is_primary ?? false,
        ver_calificaciones: mapping.can_view_grades ?? false,
        ver_asistencia: mapping.can_view_attendance ?? false,
        ver_boletines: mapping.can_view_report_cards ?? false,
      } : null,
      estado_revision: status,
      diferencias: differences,
      detalle_revision: detail,
    });
  };
  for (const entry of trace) {
    if (!isObject(entry) || !isObject(entry.trace) || !Array.isArray(entry.trace.external_to_internal)) continue;
    const dataset = String(entry.trace.dataset ?? "");
    const batchId = String(entry.batch_id ?? "");
    for (const raw of entry.trace.external_to_internal) {
      if (!isObject(raw)) continue;
      const mapping = raw as CorrespondenceItem;
      if (dataset === "alumnos" && mapping.target_type === "student") add("alumnos", mapping, batchId);
      else if (dataset === "tutores" && mapping.target_type === "guardian_membership") add("tutores", mapping, batchId);
      else if (dataset === "personal_institucional" && mapping.target_type === "staff_membership") {
        add("asignaciones_personal", mapping, batchId);
      } else if (dataset === "vinculos_tutor_alumno" && mapping.target_type === "student_guardian") {
        add("vinculos_tutor_alumno", { ...mapping, source_related_external_ids: {
          tutor: safeId(mapping.source_guardian_external_id), alumno: safeId(mapping.source_student_external_id),
        } }, batchId);
      } else if (dataset === "asignaciones_personal_propuesta" && mapping.target_type === "staff_assignment") {
        add("asignaciones_personal", { ...mapping, source_related_external_ids: {
          personal: safeId(mapping.source_staff_external_id), division: safeId(mapping.source_division_external_id),
          curso: safeId(mapping.source_course_external_id), materia: safeId(mapping.source_subject_external_id),
        } }, batchId);
      }
    }
  }
  return { groups, totals };
}

export async function previewInstitutionRestore(slug: string, value: unknown) {
  const ctx = await context(slug);
  if (!ctx) return fail("Solo un Administrador institucional activo puede revisar una restauración.");
  const checked = validateArchive(value, ctx.institution.id);
  if (!checked.ok) return fail(checked.message);
  const { supabase, institution } = ctx;
  const archive = checked.archive;
  const archivedMemberships = archive.memberships;
  const { data: existingMemberships, error } = await supabase.from("memberships")
    .select("id,user_id,status").eq("institution_id", institution.id);
  if (error) return fail("No se pudieron comparar las membresías existentes.");
  const currentById = new Map((existingMemberships ?? []).map((row) => [row.id, row]));
  const missingMemberships = archivedMemberships.filter((row) => {
    const current = currentById.get(String(row.id));
    return !current || current.user_id !== row.user_id;
  }).length;
  const identityConflicts = archivedMemberships.filter((row) => {
    const current = currentById.get(String(row.id));
    return Boolean(current && current.user_id !== row.user_id);
  }).length;
  const counts = Object.fromEntries(TABLES.map((table) => [table, archive.data[table].length]));
  const { count: existingStudentCount, error: existingStudentCountError } = await supabase.from("students").select("id", { count: "exact", head: true })
    .eq("institution_id", institution.id);
  if (existingStudentCountError) return fail("No se pudo contar los alumnos existentes.");
  const correspondenceReport = await buildCorrespondenceReport(supabase, institution.id, archive.import_trace ?? []);
  return {
    ok: true as const,
    checksum: checked.checksum,
    bytes: checked.bytes,
    total: checked.total,
    counts,
    memberships: archivedMemberships.length,
    missing_memberships: missingMemberships,
    existing_membership_count: existingMemberships?.length ?? 0,
    existing_student_count: existingStudentCount ?? 0,
    profile_snapshots: archive.profile_snapshots.length,
    import_trace_batches: archive.import_trace?.length ?? 0,
    import_summary: archive.import_summary ?? null,
    correspondence_report: correspondenceReport,
    can_restore: identityConflicts === 0 && correspondenceReport.totals.conflicts === 0 && correspondenceReport.totals.missing === 0,
    policy: "Recupera membresías faltantes solo para identidades Auth existentes; las recuperadas quedan finalizadas y requieren habilitación manual. Recupera perfiles ausentes sin sobrescribir existentes. No crea cuentas Auth ni modifica otras instituciones.",
  };
}

export async function restoreInstitutionBackup(slug: string, value: unknown, confirmation: string) {
  const ctx = await context(slug);
  if (!ctx) return fail("Solo un Administrador institucional activo puede restaurar un backup.");
  if (confirmation !== "RESTAURAR " + ctx.institution.slug) return fail("La confirmación escrita no coincide.");
  const checked = validateArchive(value, ctx.institution.id);
  if (!checked.ok) return fail(checked.message);
  const { supabase, institution } = ctx;
  const archive = checked.archive;
  // La RPC comprueba que las identidades Auth existan y recrea membresías ausentes
  // como ended; nunca crea usuarios Auth ni reactiva accesos.
  const rpcClient = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const { data, error } = await rpcClient.rpc("restore_institution_backup", {
    p_institution_id: institution.id,
    p_archive: archive,
    p_checksum: checked.checksum,
  });
  if (error || !isObject(data) || data.ok !== true) {
    return fail("La restauración fue bloqueada o revertida transaccionalmente. " + (error?.message ?? "Respuesta no válida."));
  }
  let traceMessage = "";
  if (Array.isArray(archive.import_trace) && archive.import_trace.length) {
    const { data: traceResult, error: traceError } = await rpcClient.rpc("restore_institution_import_trace", {
      p_institution_id: institution.id, p_trace: archive.import_trace, p_source_checksum: checked.checksum,
    });
    if (traceError || !isObject(traceResult) || traceResult.ok !== true) {
      traceMessage = " La información académica se restauró, pero la trazabilidad CSV no pudo reponerse; conservá el archivo original.";
    }
  }
  return {
    ok: true as const,
    restored: data.restored as Record<string, number>,
    message: (typeof data.message === "string" ? data.message : "Restauración transaccional completada.") + traceMessage,
  };
}

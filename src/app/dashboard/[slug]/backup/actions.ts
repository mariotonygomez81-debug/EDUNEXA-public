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
  "virtual_classrooms",
  "classroom_members",
  "classroom_materials",
  "assignments",
  "submissions",
  "announcements",
  "conversations",
  "conversation_members",
  "messages",
  "public_site_pages",
] as const;
type TableName = typeof TABLES[number];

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
  manifest: { checksum_sha256: string; counts: Record<string, number>; excluded: string[] };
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
    if (!Array.isArray(data[table])) return { ok: false as const, message: "El backup está incompleto: falta " + table + "." };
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
    if (manifestCounts[table] !== (data[table] as unknown[]).length) {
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
  const total = TABLES.reduce((sum, table) => sum + (data[table] as unknown[]).length, 0) +
    value.memberships.length + value.membership_roles.length + value.profile_snapshots.length;
  if (total > 50000) return { ok: false as const, message: "El backup supera el límite de 50.000 registros." };
  return { ok: true as const, archive: value as unknown as Archive, checksum, bytes, total };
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
    };
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      if (!Array.isArray(payload.data[table])) throw new Error("El exportador no devolvió la tabla " + table + ".");
      counts[table] = payload.data[table].length;
    }
    counts.memberships = payload.memberships.length;
    counts.membership_roles = payload.membership_roles.length;
    counts.profile_snapshots = payload.profile_snapshots.length;
    const checksum = digest(payload);
    const archive: Archive = {
      ...payload,
      manifest: {
        checksum_sha256: checksum,
        counts,
        excluded: ["contraseñas", "tokens", "sesiones", "secretos", "credenciales Auth", "archivos privados binarios y sus rutas de almacenamiento", "perfiles globales no vinculados a esta institución", "identificadores externos de facturación", "historial de auditoría preexistente"],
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
  const counts = Object.fromEntries(TABLES.map((table) => [table, archive.data[table].length]));
  const { data: existingCounts } = await supabase.from("students").select("id", { count: "exact", head: true })
    .eq("institution_id", institution.id);
  return {
    ok: true as const,
    checksum: checked.checksum,
    bytes: checked.bytes,
    total: checked.total,
    counts,
    memberships: archivedMemberships.length,
    missing_memberships: missingMemberships,
    existing_membership_count: existingMemberships?.length ?? 0,
    existing_student_count: existingCounts.count ?? 0,
    profile_snapshots: archive.profile_snapshots.length,
    can_restore: missingMemberships === 0,
    policy: "Solo agrega registros faltantes en esta misma institución. No elimina ni sobrescribe datos existentes, no crea cuentas Auth y no modifica estados de membresías ni perfiles globales.",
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
  const { data: currentMemberships, error: membershipsError } = await supabase.from("memberships")
    .select("id,user_id").eq("institution_id", institution.id);
  if (membershipsError) return fail("No se pudieron verificar las identidades institucionales.");
  const currentById = new Map((currentMemberships ?? []).map((row) => [row.id, row.user_id]));
  for (const membership of archive.memberships) {
    if (currentById.get(String(membership.id)) !== membership.user_id) {
      return fail("Restauración bloqueada: falta una membresía original o no coincide su identidad Auth. No se crearán ni reasignarán cuentas.");
    }
  }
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
  return {
    ok: true as const,
    restored: data.restored as Record<string, number>,
    message: typeof data.message === "string" ? data.message : "Restauración transaccional completada.",
  };
}

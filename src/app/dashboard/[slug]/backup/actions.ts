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
  "academic_years",
  "education_levels",
  "courses",
  "subjects",
  "divisions",
  "course_subjects",
  "students",
  "guardians",
  "enrollments",
  "student_guardians",
  "staff_assignments",
] as const;
type TableName = typeof TABLES[number];
const ORDER: TableName[] = [...TABLES];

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
async function audit(db: Awaited<ReturnType<typeof createClient>>, institutionId: string, actorId: string, action: string, checksum: string, metadata: Record<string, unknown>) {
  const { error } = await db.from("audit_logs").insert({
    institution_id: institutionId,
    actor_user_id: actorId,
    action,
    entity_type: "institution_backup",
    entity_id: checksum,
    metadata,
  });
  if (error) throw new Error("No se pudo registrar la operación en la auditoría institucional.");
}
async function readAll(db: Awaited<ReturnType<typeof createClient>>, table: string, institutionId: string) {
  const client = db as unknown as { from: (name: string) => any };
  const result: JsonRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.from(table).select("*")
      .eq("institution_id", institutionId).range(offset, offset + 999);
    if (error) throw new Error("No se pudo exportar la tabla institucional: " + table);
    result.push(...(data ?? []));
    if (!data || data.length < 1000) break;
    if (result.length > 50000) throw new Error("El backup supera el límite de 50.000 registros por tabla.");
  }
  return result;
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
  if (!isObject(value) || value.format !== "EDUNEXA_INSTITUTION_BACKUP" || value.schema_version !== VERSION ||
      !isObject(value.institution) || value.institution.id !== institutionId || !isObject(value.data) ||
      !isObject(value.manifest) || typeof value.manifest.checksum_sha256 !== "string" ||
      !Array.isArray(value.memberships) || !Array.isArray(value.membership_roles) ||
      !Array.isArray(value.profile_snapshots)) return { ok: false as const, message: "El archivo no corresponde a esta institución o a esta versión de EDUNEXA." };
  const data = value.data as Record<string, unknown>;
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) return { ok: false as const, message: "El backup está incompleto: falta " + table + "." };
    if ((data[table] as unknown[]).some((row) => !isObject(row) || row.institution_id !== institutionId)) {
      return { ok: false as const, message: "El backup contiene filas fuera de la institución de destino." };
    }
  }
  const payload = archivePayload(value as unknown as Archive);
  const checksum = digest(payload);
  if (checksum !== value.manifest.checksum_sha256) return { ok: false as const, message: "El checksum SHA-256 no coincide. El archivo pudo modificarse o dañarse." };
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
    const { supabase, institution, actorId } = ctx;
    const data = {} as Record<TableName, JsonRow[]>;
    for (const table of ORDER) data[table] = await readAll(supabase, table, institution.id);

    const { data: membershipRows, error: membershipError } = await supabase.from("memberships")
      .select("id,institution_id,user_id,status").eq("institution_id", institution.id);
    if (membershipError) throw new Error("No se pudieron exportar las membresías institucionales.");
    const memberships = membershipRows ?? [];
    const membershipIds = memberships.map((row) => row.id);
    const userIds = [...new Set(memberships.map((row) => row.user_id).filter(Boolean))];
    const [roleResult, profileResult] = await Promise.all([
      membershipIds.length ? supabase.from("membership_roles").select("membership_id,role_id").in("membership_id", membershipIds)
        : Promise.resolve({ data: [], error: null }),
      userIds.length ? supabase.from("profiles").select("id,first_name,last_name,display_name").in("id", userIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (roleResult.error || profileResult.error) throw new Error("No se pudieron exportar los perfiles y vínculos de usuarios.");
    const payload = {
      format: "EDUNEXA_INSTITUTION_BACKUP" as const,
      schema_version: VERSION,
      institution: { id: institution.id, slug: institution.slug, display_name: institution.display_name },
      created_at: new Date().toISOString(),
      created_by: actorId,
      data,
      memberships: memberships as JsonRow[],
      membership_roles: (roleResult.data ?? []) as JsonRow[],
      profile_snapshots: (profileResult.data ?? []) as JsonRow[],
    };
    const checksum = digest(payload);
    const counts: Record<string, number> = {};
    for (const table of TABLES) counts[table] = data[table].length;
    counts.memberships = memberships.length;
    counts.membership_roles = roleResult.data?.length ?? 0;
    counts.profile_snapshots = profileResult.data?.length ?? 0;
    const archive: Archive = {
      ...payload,
      manifest: {
        checksum_sha256: checksum,
        counts,
        excluded: ["contraseñas", "tokens", "sesiones", "secretos", "credenciales Auth", "archivos privados binarios", "perfiles globales no vinculados a esta institución"],
      },
    };
    await audit(supabase, institution.id, actorId, "institution.backup.exported", checksum, { counts, schema_version: VERSION });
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
  const { supabase, institution, actorId } = ctx;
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
  const checksum = checked.checksum;
  try {
    await audit(supabase, institution.id, actorId, "institution.backup.restore_started", checksum, {
      schema_version: VERSION, rows: checked.total, source_created_at: archive.created_at,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "No se pudo iniciar la restauración en auditoría.");
  }
  const db = supabase as unknown as { from: (name: string) => any };
  const restored: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  try {
    for (const table of ORDER) {
      const rows = archive.data[table];
      if (!rows.length) { restored[table] = 0; skipped[table] = 0; continue; }
      const conflict = table === "student_guardians" ? "student_id,guardian_id" : "id";
      const { data, error } = await db.from(table).upsert(rows, { onConflict: conflict, ignoreDuplicates: true }).select("id");
      if (error) throw new Error("Falló la restauración de " + table + ". " + error.message);
      restored[table] = data?.length ?? 0;
      skipped[table] = rows.length - restored[table];
    }
    const membershipIds = archive.memberships.map((row) => String(row.id));
    const roleRows = archive.membership_roles.filter((row) => membershipIds.includes(String(row.membership_id)));
    if (roleRows.length) {
      const { data, error } = await db.from("membership_roles")
        .upsert(roleRows, { onConflict: "membership_id,role_id", ignoreDuplicates: true })
        .select("membership_id");
      if (error) throw new Error("Falló la restauración de perfiles institucionales. " + error.message);
      restored.membership_roles = data?.length ?? 0;
      skipped.membership_roles = roleRows.length - restored.membership_roles;
    }
    restored.memberships = 0;
    skipped.memberships = archive.memberships.length;
    restored.profile_snapshots = 0;
    skipped.profile_snapshots = archive.profile_snapshots.length;
    await audit(supabase, institution.id, actorId, "institution.backup.restored", checksum, {
      schema_version: VERSION, restored, skipped, source_created_at: archive.created_at,
      memberships_and_profiles: "snapshot_only; existing Auth identities and global profiles unchanged",
    });
    return { ok: true as const, restored, skipped, message: "Restauración incremental finalizada. Los registros existentes se conservaron; revisá las cantidades omitidas." };
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : "La restauración quedó parcial. Consultá la auditoría antes de reintentar.", restored, skipped };
  }
}

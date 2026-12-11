import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import {
  csvForRows,
  INSTITUTION_EXPORT_MODULES,
  INSTITUTION_EXPORT_UNAVAILABLE,
} from "@/lib/backup/institution-export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const PAGE_SIZE = 500;
const MAX_MODULE_ROWS = 1_000_000;
const MAX_TOTAL_ROWS = 250_000;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const REQUIRED_PERMISSIONS = ["institution.manage", "memberships.manage", "students.read"] as const;

function jsonError(message: string, status: number) {
  return Response.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

type ExportContext = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  institution: { id: string; slug: string; display_name: string };
  generatedBy: "institution_admin" | "platform_superadmin_workspace";
};

async function resolveExportContext(slug: string): Promise<ExportContext | null> {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user || user.is_anonymous) return null;

  const rpc = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  };

  if (isPlatformSuperAdmin(user)) {
    const { data, error } = await rpc.rpc("platform_resolve_institution_workspace_by_slug", { p_slug: slug });
    if (error || !isObject(data)) return null;
    const workspace = data as {
      status?: string;
      identity_mode?: string;
      institution_id?: string;
      institution?: { id?: string; slug?: string; display_name?: string };
    };
    const institutionId = workspace.institution?.id ?? workspace.institution_id;
    const institutionSlug = workspace.institution?.slug ?? slug;
    const displayName = workspace.institution?.display_name;
    if (workspace.status !== "active" || workspace.identity_mode !== "global_superadmin" ||
        !institutionId || !displayName) return null;

    const { data: permissionData, error: permissionError } = await rpc.rpc(
      "platform_list_workspace_permissions",
      { p_institution_id: institutionId },
    );
    const granted = new Set(Array.isArray(permissionData)
      ? permissionData.filter((value): value is string => typeof value === "string")
      : []);
    if (permissionError || !REQUIRED_PERMISSIONS.every((key) => granted.has(key))) return null;

    return {
      supabase,
      institution: { id: institutionId, slug: institutionSlug, display_name: displayName },
      generatedBy: "platform_superadmin_workspace",
    };
  }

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
  if (!isInstitutionAdmin || !REQUIRED_PERMISSIONS.every((key) => permissions.has(key))) return null;

  return { supabase, institution, generatedBy: "institution_admin" };
}

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  if (!/^[a-z0-9-]{2,80}$/i.test(slug)) return jsonError("Institución inválida.", 400);

  const ctx = await resolveExportContext(slug);
  if (!ctx) return jsonError("Se requiere Administrador institucional o Superadministrador con espacio remoto activo y permisos de exportación.", 403);

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "json";
  const selected = url.searchParams.get("module");
  const modules = selected
    ? INSTITUTION_EXPORT_MODULES.filter((item) => item.key === selected)
    : [...INSTITUTION_EXPORT_MODULES];
  if ((format !== "json" && format !== "csv") || modules.length === 0 ||
      (format === "csv" && !selected)) return jsonError("Formato o módulo de exportación inválido.", 400);

  const rpc = ctx.supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const exported: Record<string, Array<Record<string, unknown>>> = {};
  const counts: Record<string, number> = {};
  const moduleStatus: Record<string, { status: "complete" | "unavailable"; reason?: string }> = {};
  let totalRecords = 0;

  for (const exportModule of modules) {
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    let expectedTotal = 0;
    let hasMore = true;
    while (hasMore) {
      const { data, error } = await rpc.rpc("export_institutional_analysis_page_v2", {
        p_institution_id: ctx.institution.id,
        p_module: exportModule.key,
        p_after_id: cursor,
        p_limit: PAGE_SIZE,
      });
      if (error || !isObject(data)) {
        return jsonError("Falló la lectura segura del módulo " + exportModule.key + ". Verificá que la migración v2.2 esté aplicada y que el contexto tenga permisos vigentes.", 503);
      }
      if (data.available === false) {
        exported[exportModule.key] = [];
        counts[exportModule.key] = 0;
        moduleStatus[exportModule.key] = { status: "unavailable", reason: String(data.reason ?? "Esquema no certificado.") };
        break;
      }
      if (!Array.isArray(data.rows) || !Number.isInteger(data.total_count) ||
          typeof data.has_more !== "boolean" ||
          (data.next_cursor !== null && typeof data.next_cursor !== "string")) {
        return jsonError("Respuesta de cursor inválida para " + exportModule.key + ".", 502);
      }
      expectedTotal = Number(data.total_count);
      const pageRows = data.rows.filter((row): row is Record<string, unknown> => isObject(row));
      if (pageRows.length === 0 && data.has_more) {
        return jsonError("El cursor no avanzó para " + exportModule.key + ".", 502);
      }
      rows.push(...pageRows);
      if (rows.length > MAX_MODULE_ROWS || totalRecords + rows.length > MAX_TOTAL_ROWS) {
        return jsonError("La exportación supera el límite de seguridad de registros. Exportá módulos CSV por separado.", 413);
      }
      hasMore = data.has_more;
      if (hasMore) {
        if (!data.next_cursor || data.next_cursor === cursor) {
          return jsonError("Cursor repetido o ausente para " + exportModule.key + ".", 502);
        }
        cursor = data.next_cursor;
      }
    }
    exported[exportModule.key] = rows;
    counts[exportModule.key] = expectedTotal;
    moduleStatus[exportModule.key] ??= { status: "complete" };
    totalRecords += rows.length;
  }

  const notExported = INSTITUTION_EXPORT_UNAVAILABLE.map((item) => ({ ...item }));
  const manifestBase = {
    counts,
    module_status: moduleStatus,
    total_records: totalRecords,
    modules: INSTITUTION_EXPORT_MODULES.map(({ key, title }) => ({ key, title })),
    not_exported: notExported,
    completeness: "partial_by_design",
    pagination: "keyset_by_primary_key_id",
    consistency: "best_effort; concurrent writes may affect totals across pages",
    privacy_policy: "explicit_per_table_allowlist; free-text notes and storage locators excluded",
    excluded: [
      "contraseñas, tokens, sesiones y secretos",
      "correos, teléfonos y documentos de identidad",
      "IDs de usuarios de Supabase Auth y datos de autenticación",
      "rutas, claves, nombres originales y objetos binarios de almacenamiento privado",
      "notas de texto libre de asistencia",
    ],
  };

  if (format === "csv") {
    const key = modules[0].key;
    if (moduleStatus[key]?.status === "unavailable") {
      return jsonError("El módulo solicitado no está disponible en el esquema actual.", 409);
    }
    const csv = "\uFEFF" + csvForRows(exported[key]);
    const bytes = Buffer.byteLength(csv, "utf8");
    if (bytes > MAX_ARCHIVE_BYTES) return jsonError("El CSV supera el límite de 50 MB.", 413);
    const checksum = createHash("sha256").update(csv, "utf8").digest("hex");
    const { error } = await rpc.rpc("audit_institutional_analysis_export", {
      p_institution_id: ctx.institution.id,
      p_manifest: {
        format: "EDUNEXA_INSTITUTIONAL_ANALYSIS_EXPORT",
        schema_version: "2.2.0",
        generated_by: ctx.generatedBy,
        checksum_sha256: checksum,
        checksum_scope: "exact_csv_response_bytes",
        counts,
        module_status: moduleStatus,
        total_records: exported[key].length,
        not_exported: notExported,
      },
    });
    if (error) return jsonError("No se pudo registrar la exportación en auditoría.", 503);
    return new Response(csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="EDUNEXA-${slug}-${key}-v2.2.csv"`,
      "Cache-Control": "no-store",
      "X-EDUNEXA-SHA256": checksum,
    }});
  }

  const payload = {
    format: "EDUNEXA_INSTITUTIONAL_ANALYSIS_EXPORT",
    schema_version: "2.2.0",
    institution: { id: ctx.institution.id, slug: ctx.institution.slug, display_name: ctx.institution.display_name },
    generated_at: new Date().toISOString(),
    generated_by: ctx.generatedBy,
    modules: exported,
    manifest: manifestBase,
  };
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_ARCHIVE_BYTES) return jsonError("La exportación JSON supera el límite de 50 MB. Exportá módulos CSV por separado.", 413);
  const checksum = createHash("sha256").update(serialized, "utf8").digest("hex");
  const archive = { ...payload, manifest: { ...payload.manifest, checksum_sha256: checksum, checksum_scope: "json_payload_without_checksum_field" } };
  const { error } = await rpc.rpc("audit_institutional_analysis_export", {
    p_institution_id: ctx.institution.id,
    p_manifest: {
      format: archive.format,
      schema_version: archive.schema_version,
      generated_by: ctx.generatedBy,
      checksum_sha256: checksum,
      checksum_scope: "json_payload_without_checksum_field",
      counts,
      module_status: moduleStatus,
      total_records: totalRecords,
      not_exported: notExported,
      completeness: "partial_by_design",
    },
  });
  if (error) return jsonError("No se pudo registrar la exportación en auditoría.", 503);
  return Response.json(archive, {
    headers: {
      "Content-Disposition": `attachment; filename="EDUNEXA-${slug}-analisis-integral-v2.2.json"`,
      "Cache-Control": "no-store",
      "X-EDUNEXA-SHA256": checksum,
    },
  });
}

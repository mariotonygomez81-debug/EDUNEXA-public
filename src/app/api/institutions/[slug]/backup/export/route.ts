import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { csvForRows, INSTITUTION_EXPORT_MODULES } from "@/lib/backup/institution-export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const PAGE_SIZE = 500;
const MAX_ROWS = 1_000_000;

function jsonError(message: string, status: number) {
  return Response.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  if (!/^[a-z0-9-]{2,80}$/i.test(slug)) return jsonError("Institución inválida.", 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.is_anonymous || isPlatformSuperAdmin(user)) return jsonError("Sesión institucional no autorizada.", 403);

  const { data: institution } = await supabase.from("institutions")
    .select("id,slug,display_name").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) return jsonError("Institución no disponible.", 404);
  const { data: membership } = await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) return jsonError("No existe una membresía institucional activa.", 403);

  const permissions = await getMembershipPermissions(supabase, membership.id);
  const { data: roleRows } = await supabase.from("membership_roles")
    .select("roles(key)").eq("membership_id", membership.id).eq("institution_id", institution.id);
  const isInstitutionAdmin = (roleRows ?? []).some((row) => {
    const role = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    return role?.key === "institution_admin";
  });
  if (!isInstitutionAdmin || !permissions.has("institution.manage") ||
      !permissions.has("memberships.manage") || !permissions.has("students.read")) {
    return jsonError("Se requieren permisos de Administrador institucional.", 403);
  }

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "json";
  const selected = url.searchParams.get("module");
  const modules = selected
    ? INSTITUTION_EXPORT_MODULES.filter((item) => item.key === selected)
    : [...INSTITUTION_EXPORT_MODULES];
  if ((format !== "json" && format !== "csv") || modules.length === 0 ||
      (format === "csv" && !selected)) return jsonError("Formato o módulo de exportación inválido.", 400);

  const rpc = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const exported: Record<string, Array<Record<string, unknown>>> = {};
  const counts: Record<string, number> = {};
  for (const module of modules) {
    const rows: Array<Record<string, unknown>> = [];
    let offset = 0;
    let total = 0;
    while (true) {
      const { data, error } = await rpc.rpc("export_institutional_analysis_page", {
        p_institution_id: institution.id,
        p_module: module.key,
        p_offset: offset,
        p_limit: PAGE_SIZE,
      });
      if (error || !data || typeof data !== "object") {
        return jsonError("No se pudo exportar el módulo " + module.key + ". La migración v2 debe estar aplicada y sus permisos vigentes.", 503);
      }
      const result = data as { rows?: unknown; total_count?: unknown };
      if (!Array.isArray(result.rows) || !Number.isInteger(result.total_count)) return jsonError("Respuesta de exportación inválida.", 502);
      total = Number(result.total_count);
      rows.push(...result.rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row)));
      if (rows.length >= total) break;
      offset += PAGE_SIZE;
      if (offset >= MAX_ROWS || rows.length >= MAX_ROWS) return jsonError("El módulo supera el límite operativo de un millón de registros.", 413);
    }
    exported[module.key] = rows;
    counts[module.key] = total;
  }

  if (format === "csv") {
    const csv = csvForRows(exported[modules[0].key]);
    const filename = `EDUNEXA-${slug}-${modules[0].key}.csv`;
    const { error } = await rpc.rpc("audit_institutional_analysis_export", {
      p_institution_id: institution.id,
      p_manifest: { format: "EDUNEXA_INSTITUTIONAL_ANALYSIS_V2", counts, format: "csv", module: modules[0].key },
    });
    if (error) return jsonError("No se pudo registrar la exportación en auditoría.", 503);
    return new Response("\uFEFF" + csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    }});
  }

  const payload = {
    format: "EDUNEXA_INSTITUTIONAL_ANALYSIS_EXPORT",
    schema_version: "2.0.0",
    institution: { id: institution.id, slug: institution.slug, display_name: institution.display_name },
    generated_at: new Date().toISOString(),
    generated_by: "institution_admin",
    modules: exported,
    manifest: { counts, total_records: Object.values(counts).reduce((sum, count) => sum + count, 0),
      modules: INSTITUTION_EXPORT_MODULES.map(({ key, title }) => ({ key, title })),
      excluded: ["contraseñas", "tokens", "sesiones", "credenciales", "correos", "teléfonos", "IDs de Auth", "rutas y objetos de almacenamiento privado"] },
  };
  const checksum = createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
  const archive = { ...payload, manifest: { ...payload.manifest, checksum_sha256: checksum } };
  const { error } = await rpc.rpc("audit_institutional_analysis_export", {
    p_institution_id: institution.id,
    p_manifest: { format: archive.format, schema_version: archive.schema_version,
      checksum_sha256: checksum, counts, total_records: archive.manifest.total_records },
  });
  if (error) return jsonError("No se pudo registrar la exportación en auditoría.", 503);
  return Response.json(archive, { headers: {
    "Content-Disposition": `attachment; filename="EDUNEXA-${slug}-analisis-integral-v2.json"`,
    "Cache-Control": "no-store",
  }});
}

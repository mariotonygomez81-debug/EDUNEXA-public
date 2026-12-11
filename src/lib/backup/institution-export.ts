export const INSTITUTION_EXPORT_MODULES = [
  { key: "classroom_attendance_sessions", title: "Sesiones de asistencia de aulas virtuales" },
  { key: "classroom_attendance_records", title: "Registros de asistencia de aulas virtuales" },
  { key: "admin_document_files", title: "Metadatos de archivos administrativos" },
] as const;

export const INSTITUTION_EXPORT_UNAVAILABLE = [
  { key: "institutions", reason: "DDL fundacional no recuperado." },
  { key: "campuses", reason: "DDL fundacional incompleto; PK y restricciones no certificadas." },
  { key: "memberships", reason: "DDL fundacional no recuperado." },
  { key: "profiles", reason: "DDL fundacional no recuperado." },
  { key: "roles", reason: "DDL fundacional no recuperado." },
  { key: "permissions", reason: "DDL fundacional no recuperado." },
  { key: "membership_roles", reason: "DDL fundacional no recuperado." },
  { key: "role_permissions", reason: "DDL fundacional no recuperado." },
  { key: "student_memberships", reason: "DDL fundacional no recuperado." },
] as const;

export type InstitutionExportModule = typeof INSTITUTION_EXPORT_MODULES[number]["key"];

export function csvForRows(rows: Array<Record<string, unknown>>) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
  const quote = (value: unknown) => {
    const raw = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return '"' + raw.replace(/"/g, '""') + '"';
  };
  return [columns.map(quote).join(","), ...rows.map((row) => columns.map((key) => quote(row[key])).join(","))].join("\r\n");
}

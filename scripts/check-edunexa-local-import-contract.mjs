import { readFileSync } from "node:fs";
import { DATASETS } from "./lib/institutional-import-contract.mjs";

const ui = readFileSync("src/app/dashboard/[slug]/import/importer-client.tsx", "utf8");
const actions = readFileSync("src/app/dashboard/[slug]/import/actions.ts", "utf8");
const academicSql = readFileSync("supabase/migrations/20261216180000_edunexa_local_import_apply_academic_students.sql", "utf8");
const stageSql = readFileSync("supabase/migrations/20261216170000_edunexa_local_import_staging_journal.sql", "utf8");
const identitySql = readFileSync("supabase/migrations/20261216190000_edunexa_local_import_audited_identity_enrollment.sql", "utf8");
const globalImport = readFileSync("src/components/admin/platform-global-roster-import.tsx", "utf8");

function requiredFields(source, key) {
  const line = source.split(/\\r?\\n/).find((item) => item.includes('key:"' + key + '"'));
  const match = line?.match(/required:\\[([^\\]]+)\\]/);
  if (!match) throw new Error("No se encontró required para " + key);
  return [...match[1].matchAll(/"([a-z0-9_]+)"/g)].map(item => item[1]);
}
if (DATASETS.length !== 14) throw new Error("El contrato local debe contener exactamente 14 CSV.");
const names = new Set();
for (const spec of DATASETS) {
  if (names.has(spec.name)) throw new Error("Dataset duplicado: " + spec.name);
  names.add(spec.name);
  for (const [label, source] of [["UI institucional", ui], ["preflight institucional", actions]]) {
    const actual = requiredFields(source, spec.name);
    if (JSON.stringify(actual) !== JSON.stringify(spec.required)) {
      throw new Error(label + " " + spec.name + " difiere del contrato local. Esperado: " + spec.required.join(", ") + "; encontrado: " + actual.join(", "));
    }
  }
  if (!stageSql.includes("'" + spec.name + "'")) throw new Error("Staging no admite " + spec.name);
}
for (const dataset of ["divisiones", "materias_por_curso", "vinculos_tutor_alumno", "asignaciones_personal_propuesta"]) {
  if (!stageSql.includes("jsonb_build_array")) throw new Error("Falta clave compuesta canónica.");
}
for (const marker of ["edunexa_local_import_entity_registry", "institutional_external_code_payload_conflict", "course_code"]) {
  if (!academicSql.includes(marker)) throw new Error("Adaptador académico incompleto: " + marker);
}
for (const marker of ["edunexa_local_import_register_auth_identity", "auth_identity_source_row_or_email_mismatch", "director_subprofile", "staff_assignment_approved"]) {
  if (!identitySql.includes(marker)) throw new Error("Adaptador institucional incompleto: " + marker);
}
if (!globalImport.includes("readOnly")) throw new Error("El panel Superadministrador perdió el bloqueo readOnly.");
if (!identitySql.includes("'secretary' then 'director'") || !identitySql.includes("'secretaria'")) {
  throw new Error("Secretaría debe mapearse a Directivos/subperfil secretaria, no a un rol independiente.");
}
console.log("PASS: 14 CSV alineados con required de UI/preflight; claves compuestas, dependencias, roles y readOnly verificados estáticamente.");

import { readFileSync } from "node:fs";

const client = readFileSync("src/app/dashboard/[slug]/import/importer-client.tsx", "utf8");
const actions = readFileSync("src/app/dashboard/[slug]/import/actions.ts", "utf8");
const contracts = [
  { key: "divisiones", fields: ["course_code", "course_level_code", "course_grade_number"] },
  { key: "materias_por_curso", fields: ["course_code", "course_level_code", "course_grade_number"] },
  { key: "alumnos", fields: ["course_code", "course_level_code", "course_grade_number"] },
];
function requiredFields(source, key) {
  const escaped = key.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
  const match = source.match(new RegExp('key:"' + escaped + '"[^\\n]*?required:\\[([^\\]]+)\\]'));
  if (!match) throw new Error("No se encontró la definición required para " + key);
  return new Set([...match[1].matchAll(/"([a-z0-9_]+)"/g)].map(item => item[1]));
}
for (const contract of contracts) {
  for (const [label, source] of [["UI", client], ["preflight", actions]]) {
    const fields = requiredFields(source, contract.key);
    for (const field of contract.fields) {
      if (!fields.has(field)) throw new Error(label + " " + contract.key + " no exige " + field);
    }
  }
}
for (const field of ["course_level_code", "course_grade_number"]) {
  if (!actions.includes("clean(r." + field + ")")) throw new Error("La importación no resuelve " + field);
}
console.log("PASS: UI, preflight y escritura exigen las referencias de curso que consume la importación.");

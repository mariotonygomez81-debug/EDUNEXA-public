import { readFileSync } from "node:fs";

const client = readFileSync("src/app/dashboard/[slug]/import/importer-client.tsx", "utf8");
const actions = readFileSync("src/app/dashboard/[slug]/import/actions.ts", "utf8");

const academicContracts = [
  { key: "divisiones", fields: ["course_code", "course_level_code", "course_grade_number"] },
  { key: "materias_por_curso", fields: ["course_code", "course_level_code", "course_grade_number"] },
];

function requiredFields(source, key) {
  const match = source.match(new RegExp('key:"' + key + '"[^\\n]*?required:\\[([^\\]]+)\\]'));
  if (!match) throw new Error("No se encontró la definición required para " + key);
  return new Set([...match[1].matchAll(/"([a-z0-9_]+)"/g)].map(item => item[1]));
}

for (const contract of academicContracts) {
  for (const [label, source] of [["UI", client], ["preflight", actions]]) {
    const fields = requiredFields(source, contract.key);
    for (const field of contract.fields) {
      if (!fields.has(field)) throw new Error(label + " " + contract.key + " no exige " + field);
    }
  }
}

const studentIdentityFields = ["student_number", "first_name", "last_name"];
for (const [label, source] of [["UI", client], ["preflight", actions]]) {
  const fields = requiredFields(source, "alumnos");
  for (const field of studentIdentityFields) {
    if (!fields.has(field)) throw new Error(label + " alumnos no exige " + field);
  }
  for (const field of ["course_code", "course_level_code", "course_grade_number", "division_code", "academic_year"]) {
    if (fields.has(field)) throw new Error(label + " alumnos exige indebidamente " + field + "; la matrícula es opcional.");
  }
}

if (!actions.includes('if(!division){deferred++;continue;}')) {
  throw new Error("La importación de alumnos debe diferir la matrícula cuando no hay división compatible.");
}
if (!actions.includes('if(!start){deferred++;continue;}')) {
  throw new Error("La importación de alumnos no debe inventar una fecha de inicio de ciclo.");
}
console.log("PASS: divisiones y materias mantienen referencias académicas obligatorias; alumnos pueden crear legajos sin curso/división y diferir su matrícula.");

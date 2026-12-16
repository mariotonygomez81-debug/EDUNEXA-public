/**
 * Preflight relacional global del paquete EDUNEXA v1.1.
 * Recibe datasets ya validados; no realiza IO ni efectos secundarios.
 */
const norm = (value) => String(value ?? "").normalize("NFKC").trim().toLocaleUpperCase("en");
const refKey = (...values) => JSON.stringify(values.map(norm));
const fail = (dataset, row, message) => {
  throw new Error(dataset + ": fila " + row + ": " + message + ".");
};
const index = (rows, field) => new Map(rows.map((row) => [norm(row[field]), row]));
const has = (map, value) => map.has(norm(value));

export function validateInstitutionalPackage(datasets) {
  const required = [
    "ciclos_lectivos","sedes","niveles","cursos","materias","divisiones",
    "materias_por_curso","periodos_calificacion_propuesta","alumnos",
    "personal_institucional","tutores","vinculos_tutor_alumno",
    "asignaciones_personal_propuesta","personas_resumen",
  ];
  for (const name of required) {
    if (!Array.isArray(datasets[name])) throw new Error("Falta dataset validado: " + name + ".");
  }
  const cycles=index(datasets.ciclos_lectivos,"academic_year");
  const campuses=index(datasets.sedes,"campus_code");
  const levels=index(datasets.niveles,"level_code");
  const courses=index(datasets.cursos,"course_code");
  const subjects=index(datasets.materias,"subject_code");
  const students=index(datasets.alumnos,"external_id");
  const staff=index(datasets.personal_institucional,"external_id");
  const guardians=index(datasets.tutores,"external_id");
  const divisions=new Map(datasets.divisiones.map(r=>[
    refKey(r.course_code,r.academic_year,r.division_code),r
  ]));
  const courseSubjects=new Set(datasets.materias_por_curso.map(r=>refKey(r.course_code,r.subject_code)));
  const rowNo=(i)=>i+2;

  for(let i=0;i<datasets.cursos.length;i++){
    const r=datasets.cursos[i];
    if(!has(levels,r.level_code))fail("cursos.csv",rowNo(i),"level_code inexistente en niveles.csv: "+r.level_code);
  }
  for(let i=0;i<datasets.divisiones.length;i++){
    const r=datasets.divisiones[i], course=courses.get(norm(r.course_code));
    if(!course)fail("divisiones.csv",rowNo(i),"course_code inexistente: "+r.course_code);
    if(norm(r.course_level_code)!==norm(course.level_code))fail("divisiones.csv",rowNo(i),"course_level_code no coincide con el nivel del curso");
    if(norm(r.course_grade_number)!==norm(course.grade_number))fail("divisiones.csv",rowNo(i),"course_grade_number no coincide con el grado del curso");
    if(!has(cycles,r.academic_year))fail("divisiones.csv",rowNo(i),"academic_year inexistente en ciclos_lectivos.csv");
    if(r.campus_code&&!has(campuses,r.campus_code))fail("divisiones.csv",rowNo(i),"campus_code inexistente en sedes.csv");
  }
  for(let i=0;i<datasets.materias_por_curso.length;i++){
    const r=datasets.materias_por_curso[i], course=courses.get(norm(r.course_code));
    if(!course)fail("materias_por_curso.csv",rowNo(i),"course_code inexistente");
    if(!has(subjects,r.subject_code))fail("materias_por_curso.csv",rowNo(i),"subject_code inexistente");
    if(norm(r.course_level_code)!==norm(course.level_code)||norm(r.course_grade_number)!==norm(course.grade_number))
      fail("materias_por_curso.csv",rowNo(i),"nivel/grado no coincide con el curso");
  }
  for(let i=0;i<datasets.periodos_calificacion_propuesta.length;i++){
    if(!has(cycles,datasets.periodos_calificacion_propuesta[i].academic_year))
      fail("periodos_calificacion_propuesta.csv",rowNo(i),"academic_year inexistente en ciclos_lectivos.csv");
  }
  for(let i=0;i<datasets.alumnos.length;i++){
    const r=datasets.alumnos[i];
    const enrollmentFields=["course_level_code","course_grade_number","division_code","academic_year"];
    const supplied=enrollmentFields.filter(f=>Boolean(norm(r[f])));
    if(supplied.length===4){
      if(!has(cycles,r.academic_year))fail("alumnos.csv",rowNo(i),"academic_year inexistente");
      const matches=[...courses.values()].filter(course=>norm(course.level_code)===norm(r.course_level_code)&&norm(course.grade_number)===norm(r.course_grade_number));
      if(!matches.length)fail("alumnos.csv",rowNo(i),"no existe curso para el nivel y grado informados");
      if(r.course_code&&!matches.some(course=>norm(course.course_code)===norm(r.course_code)))
        fail("alumnos.csv",rowNo(i),"course_code no coincide con nivel y grado");
      const candidates=matches.filter(course=>divisions.has(refKey(course.course_code,r.academic_year,r.division_code)));
      if(!candidates.length)fail("alumnos.csv",rowNo(i),"división no encontrada para curso, ciclo y código");
      if(candidates.length>1&&!r.course_code)fail("alumnos.csv",rowNo(i),"division_code ambiguo; informar course_code");
    }
  }
  for(let i=0;i<datasets.vinculos_tutor_alumno.length;i++){
    const r=datasets.vinculos_tutor_alumno[i];
    if(!has(guardians,r.guardian_external_id))fail("vinculos_tutor_alumno.csv",rowNo(i),"guardian_external_id inexistente en tutores.csv");
    if(!has(students,r.student_external_id))fail("vinculos_tutor_alumno.csv",rowNo(i),"student_external_id inexistente en alumnos.csv");
    if(norm(r.guardian_external_id)===norm(r.student_external_id))fail("vinculos_tutor_alumno.csv",rowNo(i),"un tutor no puede vincularse consigo mismo como alumno");
  }
  for(let i=0;i<datasets.asignaciones_personal_propuesta.length;i++){
    const r=datasets.asignaciones_personal_propuesta[i];
    if(!has(staff,r.staff_external_id))fail("asignaciones_personal_propuesta.csv",rowNo(i),"staff_external_id inexistente en personal_institucional.csv");
    const course=courses.get(norm(r.course_code));
    if(!course)fail("asignaciones_personal_propuesta.csv",rowNo(i),"course_code inexistente en cursos.csv");
    const staffRow=staff.get(norm(r.staff_external_id));
    const roleAliases={
      teacher:new Set(["TEACHER","DOCENTE"]),
      prefect:new Set(["PREFECT","PRECEPTOR"]),
      director:new Set(["DIRECTOR","DIRECTIVO","RECTOR","VICERRECTOR","SECRETARIA","SECRETARY","DIRECTOR_PROYECTOS","DIRECTOR_DEPORTES","REPRESENTANTE_LEGAL","PEDAGOGA","DIRECTOR DE PROYECTOS","DIRECTOR DE DEPORTES","REPRESENTANTE LEGAL"]),
      administrative:new Set(["ADMINISTRATIVE","ADMINISTRATIVO"]),
    };
    const compatibleRole=roleAliases[r.assignment_type];
    if(!compatibleRole||!compatibleRole.has(norm(staffRow.role_key)))
      fail("asignaciones_personal_propuesta.csv",rowNo(i),"assignment_type no es compatible con role_key del personal");
    if(r.academic_year&&!has(cycles,r.academic_year))
      fail("asignaciones_personal_propuesta.csv",rowNo(i),"academic_year inexistente en ciclos_lectivos.csv");
    if(r.course_level_code&&norm(r.course_level_code)!==norm(course.level_code))fail("asignaciones_personal_propuesta.csv",rowNo(i),"course_level_code no coincide con el curso");
    if(r.course_grade_number&&norm(r.course_grade_number)!==norm(course.grade_number))fail("asignaciones_personal_propuesta.csv",rowNo(i),"course_grade_number no coincide con el curso");
    if(r.division_code){
      if(!r.academic_year)fail("asignaciones_personal_propuesta.csv",rowNo(i),"division_code requiere academic_year");
      if(!divisions.has(refKey(r.course_code,r.academic_year,r.division_code)))
        fail("asignaciones_personal_propuesta.csv",rowNo(i),"división no existe para curso y ciclo");
    }
    if(r.subject_code){
      if(!has(subjects,r.subject_code))fail("asignaciones_personal_propuesta.csv",rowNo(i),"subject_code inexistente en materias.csv");
      if(!courseSubjects.has(refKey(r.course_code,r.subject_code)))
        fail("asignaciones_personal_propuesta.csv",rowNo(i),"la materia no está asociada al curso");
    }
  }

  const expectedPeople=new Map();
  for(const [type,rows] of [
    ["alumno",datasets.alumnos],["personal",datasets.personal_institucional],["tutor",datasets.tutores],
  ]) for(const row of rows) {
    const id=norm(row.external_id);
    if(expectedPeople.has(id)) throw new Error("external_id duplicado entre datasets de personas: "+id+".");
    expectedPeople.set(id,{type,row});
  }
  const summary=new Map(datasets.personas_resumen.map(row=>[norm(row.external_id),row]));
  for(let i=0;i<datasets.personas_resumen.length;i++){
    const r=datasets.personas_resumen[i], expected=expectedPeople.get(norm(r.external_id));
    if(!expected)fail("personas_resumen.csv",rowNo(i),"external_id no pertenece a alumnos, personal ni tutores");
    const typeAliases={alumno:new Set(["ALUMNO","ALUMNOS","STUDENT"]),personal:new Set(["PERSONAL","STAFF","EMPLEADO","EMPLEADOS"]),tutor:new Set(["TUTOR","TUTORES","GUARDIAN"])};
    if(!typeAliases[expected.type].has(norm(r.tipo)))fail("personas_resumen.csv",rowNo(i),"tipo no coincide; esperado "+expected.type);
    if(norm(r.first_name)!==norm(expected.row.first_name)||norm(r.last_name)!==norm(expected.row.last_name))
      fail("personas_resumen.csv",rowNo(i),"nombre no coincide con el dataset de origen");
  }
  for(const [externalId,person] of expectedPeople){
    if(!summary.has(externalId))throw new Error("personas_resumen.csv: falta external_id "+externalId+" ("+person.type+").");
  }
  if(summary.size!==expectedPeople.size)throw new Error("personas_resumen.csv: el total no coincide con alumnos + personal + tutores.");
  return {
    ok:true,
    datasets:required.length,
    rows:required.reduce((total,name)=>total+datasets[name].length,0),
    counts:Object.fromEntries(required.map(name=>[name,datasets[name].length])),
  };
}

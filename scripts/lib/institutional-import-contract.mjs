/**
 * Contrato versionado del paquete institucional EDUNEXA v1.1.
 * Alineado con los required/unique del importador institucional existente.
 * No modifica ni habilita ese panel; el ejecutor local lo usa como validación previa.
 */
export const DATASETS = [
  {file:"ciclos_lectivos.csv",name:"ciclos_lectivos",required:["academic_year","starts_on","ends_on"],optional:["status"],key:["academic_year"],unique:[["academic_year"]]},
  {file:"sedes.csv",name:"sedes",required:["campus_code","name"],optional:["address","phone","is_main"],key:["campus_code"],unique:[["campus_code"]]},
  {file:"niveles.csv",name:"niveles",required:["level_code","name","sort_order"],optional:[],key:["level_code"],unique:[["level_code"]]},
  {file:"cursos.csv",name:"cursos",required:["course_code","level_code","name","grade_number"],optional:["shift"],key:["course_code"],unique:[["course_code"]]},
  {file:"materias.csv",name:"materias",required:["subject_code","name"],optional:[],key:["subject_code"],unique:[["subject_code"]]},
  {file:"divisiones.csv",name:"divisiones",required:["division_code","course_code","course_level_code","course_grade_number","academic_year","name"],optional:["campus_code","capacity"],key:["course_code","academic_year","division_code"],unique:[["course_code","academic_year","division_code"]]},
  {file:"materias_por_curso.csv",name:"materias_por_curso",required:["course_code","course_level_code","course_grade_number","subject_code","weekly_hours"],optional:[],key:["course_code","subject_code"],unique:[["course_code","subject_code"]]},
  {file:"periodos_calificacion_propuesta.csv",name:"periodos_calificacion_propuesta",required:["academic_year","name","starts_on","ends_on"],optional:["sort_order"],key:["academic_year","name"],unique:[["academic_year","name"]]},
  {file:"alumnos.csv",name:"alumnos",required:["external_id","student_number","first_name","last_name"],optional:["birth_date","email","course_code","course_level_code","course_grade_number","division_code","academic_year","enrolled_on"],key:["external_id"],unique:[["external_id"],["student_number"]]},
  {file:"personal_institucional.csv",name:"personal_institucional",required:["external_id","first_name","last_name","email","role_key"],optional:["director_subprofile"],key:["external_id"],unique:[["external_id"],["email"]]},
  {file:"tutores.csv",name:"tutores",required:["external_id","first_name","last_name","email"],optional:["relationship_label"],key:["external_id"],unique:[["external_id"],["email"]]},
  {file:"vinculos_tutor_alumno.csv",name:"vinculos_tutor_alumno",required:["guardian_external_id","student_external_id"],optional:["is_primary","can_view_grades","can_view_attendance","can_authorize"],key:["guardian_external_id","student_external_id"],unique:[["guardian_external_id","student_external_id"]]},
  {file:"asignaciones_personal_propuesta.csv",name:"asignaciones_personal_propuesta",required:["staff_external_id","assignment_type","course_code"],optional:["division_code","subject_code","course_level_code","course_grade_number","academic_year","starts_on","ends_on"],key:["staff_external_id","assignment_type","course_code","division_code","subject_code"],unique:[["staff_external_id","assignment_type","course_code","division_code","subject_code"]]},
  {file:"personas_resumen.csv",name:"personas_resumen",required:["external_id","tipo","first_name","last_name"],optional:[],key:["external_id"],unique:[["external_id"]],referenceOnly:true},
];

export function parseCsv(source, filename="CSV") {
  const first=source.split(/\r?\n/,1)[0]??"";
  let quoted=false,commas=0,semicolons=0;
  for(let i=0;i<first.length;i++){
    if(first[i]==='"'){if(quoted&&first[i+1]==='"')i++;else quoted=!quoted;}
    else if(!quoted&&first[i]===",")commas++;
    else if(!quoted&&first[i]===";")semicolons++;
  }
  const delimiter=semicolons>commas?";":",";
  const rows=[];let row=[],field="",quotedField=false;
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quotedField){
      if(ch==='"'&&source[i+1]==='"'){field+='"';i++;}
      else if(ch==='"')quotedField=false;
      else field+=ch;
    }else if(ch==='"'&&field.length===0)quotedField=true;
    else if(ch===delimiter){row.push(field);field="";}
    else if(ch==="\n"){row.push(field.replace(/\r$/,""));rows.push(row);row=[];field="";}
    else field+=ch;
  }
  if(quotedField)throw new Error(filename+": CSV inválido: comillas sin cerrar.");
  if(field||row.length){row.push(field.replace(/\r$/,""));rows.push(row);}
  const nonEmpty=rows.filter(r=>r.some(v=>v.trim()));
  if(!nonEmpty.length)throw new Error(filename+" está vacío.");
  const headers=nonEmpty[0].map((v,i)=>(i===0?v.replace(/^\uFEFF/,""):v).trim().toLowerCase());
  if(headers.some(h=>!h))throw new Error(filename+": hay encabezados vacíos.");
  if(new Set(headers).size!==headers.length)throw new Error(filename+": encabezados duplicados.");
  return {headers,records:nonEmpty.slice(1).map((values,index)=>{
    if(values.length>headers.length)throw new Error(filename+": columnas excedentes en fila "+(index+2)+".");
    return Object.fromEntries(headers.map((h,i)=>[h,(values[i]??"").trim()]));
  })};
}

export function validateDatasetCsv(source, spec) {
  const {headers,records}=parseCsv(source,spec.file);
  const allowed=new Set([...spec.required,...spec.optional]);
  const unknown=headers.filter(h=>!allowed.has(h));
  if(unknown.length)throw new Error(spec.file+": encabezados no reconocidos: "+unknown.join(", ")+".");
  const missing=spec.required.filter(h=>!headers.includes(h));
  if(missing.length)throw new Error(spec.file+": faltan encabezados obligatorios: "+missing.join(", ")+".");
  const canonicalKeyFields={
    ciclos_lectivos:["academic_year"],
    sedes:["campus_code"],
    niveles:["level_code"],
    cursos:["course_code","level_code"],
    materias:["subject_code"],
    divisiones:["division_code","course_code","course_level_code","academic_year","campus_code"],
    materias_por_curso:["course_code","course_level_code","subject_code"],
    periodos_calificacion_propuesta:["academic_year"],
    alumnos:["external_id","student_number","course_code","course_level_code","division_code","academic_year"],
    personal_institucional:["external_id"],
    tutores:["external_id"],
    vinculos_tutor_alumno:["guardian_external_id","student_external_id"],
    asignaciones_personal_propuesta:["staff_external_id","course_code","division_code","subject_code","course_level_code","academic_year"],
    personas_resumen:["external_id"],
  };
  for(const record of records){
    for(const field of canonicalKeyFields[spec.name]??[]){
      if(record[field])record[field]=record[field].normalize("NFKC").trim().toLocaleUpperCase("en");
    }
  }
  if(spec.name==="asignaciones_personal_propuesta"){
    const aliases={docente:"teacher",preceptor:"prefect",directivo:"director",administrativo:"administrative"};
    for(const record of records){
      const raw=record.assignment_type.toLocaleLowerCase("es");
      record.assignment_type=aliases[raw]??raw;
    }
  }
  const seen=new Map(spec.unique.map((fields)=>[fields.join("+"),new Set()]));
  const rows=records.map((record,index)=>{
    const rowNumber=index+2;
    for(const field of spec.required)if(!record[field])throw new Error(spec.file+": fila "+rowNumber+" sin valor obligatorio en "+field+".");
    for(const fields of spec.unique){
      const values=fields.map(field=>record[field]??"");
      // El conjunto compuesto de asignaciones admite destinos opcionales, pero no una clave ambigua.
      if(values.some(value=>!value)&&spec.name!=="asignaciones_personal_propuesta")continue;
      const key=JSON.stringify(values.map(value=>value ? value.normalize("NFKC").trim().toLocaleUpperCase("en") : null));
      const bucket=seen.get(fields.join("+"));
      if(bucket.has(key))throw new Error(spec.file+": clave duplicada ("+fields.join(", ")+") en fila "+rowNumber+".");
      bucket.add(key);
    }
    return record;
  });
  if(spec.name==="alumnos"){
    const enrollmentFields=["course_level_code","course_grade_number","division_code","academic_year"];
    for(let i=0;i<records.length;i++){
      const row=records[i], supplied=enrollmentFields.filter(field=>Boolean(row[field]));
      if(supplied.length!==0&&supplied.length!==enrollmentFields.length)
        throw new Error(spec.file+": matrícula incompleta en fila "+(i+2)+"; informar todos los campos "+enrollmentFields.join(", ")+" o ninguno.");
      if(row.course_code&&supplied.length!==enrollmentFields.length)
        throw new Error(spec.file+": course_code requiere matrícula completa en fila "+(i+2)+".");
    }
  }
  const validDate=(value)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;
  const validBoolean=(value)=>new Set(["true","false","1","0","si","sí","no","yes",""]).has(value.toLocaleLowerCase("es"));
  const dateRange=(row,file,index)=>{if(!validDate(row.starts_on)||!validDate(row.ends_on)||row.ends_on<=row.starts_on)throw new Error(file+": rango de fechas inválido en fila "+(index+2)+".");};
  if(spec.name==="ciclos_lectivos"){
    for(let i=0;i<rows.length;i++){
      dateRange(rows[i],spec.file,i);
      if(rows[i].status&&!new Set(["planned","active","closed"]).has(rows[i].status.toLowerCase()))throw new Error(spec.file+": status no admitido en fila "+(i+2)+".");
    }
  }
  if(spec.name==="periodos_calificacion_propuesta")for(let i=0;i<rows.length;i++)dateRange(rows[i],spec.file,i);
  if(spec.name==="niveles")for(let i=0;i<rows.length;i++)if(!/^\d+$/.test(rows[i].sort_order))throw new Error(spec.file+": sort_order debe ser entero no negativo en fila "+(i+2)+".");
  if(spec.name==="cursos")for(let i=0;i<rows.length;i++)if(!/^\d+$/.test(rows[i].grade_number))throw new Error(spec.file+": grade_number debe ser entero no negativo en fila "+(i+2)+".");
  if(spec.name==="sedes")for(let i=0;i<rows.length;i++)if(rows[i].is_main&&!validBoolean(rows[i].is_main))throw new Error(spec.file+": is_main no es booleano válido en fila "+(i+2)+".");
  if(spec.name==="vinculos_tutor_alumno")for(let i=0;i<rows.length;i++)for(const field of ["is_primary","can_view_grades","can_view_attendance","can_authorize"])if(rows[i][field]&&!validBoolean(rows[i][field]))throw new Error(spec.file+": "+field+" no es booleano válido en fila "+(i+2)+".");
  if(spec.name==="alumnos")for(let i=0;i<rows.length;i++){
    if(rows[i].birth_date&&!validDate(rows[i].birth_date))throw new Error(spec.file+": birth_date inválida en fila "+(i+2)+".");
    if(rows[i].enrolled_on&&!validDate(rows[i].enrolled_on))throw new Error(spec.file+": enrolled_on inválida en fila "+(i+2)+".");
  }
  if(spec.name==="cursos"){
    const shifts=new Set(["morning","afternoon","evening","full_day","other","mañana","manana","tarde","noche","jornada completa","completa","otro"]);
    for(let i=0;i<rows.length;i++)if(rows[i].shift&&!shifts.has(rows[i].shift.toLocaleLowerCase("es")))throw new Error(spec.file+": shift no admitido en fila "+(i+2)+".");
  }
  if(spec.name==="divisiones"){
    for(let i=0;i<rows.length;i++)if(rows[i].capacity&&(!/^\d+$/.test(rows[i].capacity)||Number(rows[i].capacity)<1))throw new Error(spec.file+": capacity debe ser entero positivo en fila "+(i+2)+".");
  }
  if(spec.name==="materias_por_curso"){
    for(let i=0;i<rows.length;i++)if(!/^(?:[0-9]+)(?:[.,][0-9]+)?$/.test(rows[i].weekly_hours)||Number(rows[i].weekly_hours.replace(",","."))<=0||Number(rows[i].weekly_hours.replace(",","."))>60)throw new Error(spec.file+": weekly_hours debe estar entre 0 y 60 en fila "+(i+2)+".");
  }
  if(spec.name==="personal_institucional"||spec.name==="tutores"){
    for(let i=0;i<rows.length;i++)if(!/^[^\s@]+@[^\s@]+\.test$/i.test(rows[i].email))throw new Error(spec.file+": email debe pertenecer al dominio sintético .test en fila "+(i+2)+".");
  }
  if(spec.name==="personal_institucional"){
    const roleAliases=new Set(["teacher","prefect","director","administrative","institution_admin","docente","preceptor","directivo","administrativo","administrador","administrador_institucional","administrador institucional","rector","vicerrector","secretaria","secretary","director_proyectos","director_deportes","representante_legal","pedagoga","director de proyectos","director de deportes","representante legal"]);
    for(let i=0;i<rows.length;i++)if(!roleAliases.has(rows[i].role_key.toLocaleLowerCase("es")))throw new Error(spec.file+": role_key no admitido en fila "+(i+2)+".");
    const subprofiles=new Set(["rector","vicerrector","secretaria","director_proyectos","director_deportes","representante_legal","pedagoga","director de proyectos","director de deportes","representante legal"]);
    for(let i=0;i<rows.length;i++)if(rows[i].director_subprofile&&!subprofiles.has(rows[i].director_subprofile.toLocaleLowerCase("es")))throw new Error(spec.file+": director_subprofile no admitido en fila "+(i+2)+".");
  }
  if(spec.name==="asignaciones_personal_propuesta"){
    const aliases={docente:"teacher",preceptor:"prefect",directivo:"director",administrativo:"administrative"};
    const allowedTypes=new Set(["teacher","prefect","director","administrative"]);
    for(let i=0;i<rows.length;i++){
      const row=rows[i],type=aliases[row.assignment_type.toLocaleLowerCase("es")]??row.assignment_type.toLocaleLowerCase("en");
      if(!allowedTypes.has(type))throw new Error(spec.file+": assignment_type no admitido en fila "+(i+2)+".");
      row.assignment_type=type;
      if(row.division_code&&!row.academic_year)throw new Error(spec.file+": division_code requiere academic_year en fila "+(i+2)+".");
      if(Boolean(row.course_level_code)!==Boolean(row.course_grade_number))throw new Error(spec.file+": course_level_code y course_grade_number deben informarse juntos en fila "+(i+2)+".");
      if(row.starts_on&&!validDate(row.starts_on)||row.ends_on&&!validDate(row.ends_on))throw new Error(spec.file+": fecha de asignación inválida en fila "+(i+2)+".");
      if(row.starts_on&&row.ends_on&&row.ends_on<row.starts_on)throw new Error(spec.file+": ends_on no puede preceder starts_on en fila "+(i+2)+".");
      if(type==="teacher"&&!row.division_code&&!row.subject_code)throw new Error(spec.file+": una asignación docente requiere división o materia en fila "+(i+2)+".");
      if(type==="prefect"&&(!row.division_code||row.subject_code))throw new Error(spec.file+": una asignación de preceptor requiere solo división en fila "+(i+2)+".");
      if(["director","administrative"].includes(type)&&row.subject_code)throw new Error(spec.file+": la asignación de Directivos/Administrativos no admite materia en fila "+(i+2)+".");
    }
  }
  return rows;
}

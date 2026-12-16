# EDUNEXA — Contrato del paquete institucional de 14 CSV v1.1

Estado: contrato estático alineado con los campos `required` de `importer-client.tsx` y `actions.ts`. El ZIP corregido v1.1 figura en la Biblioteca del proyecto, pero en esta sesión el proveedor de archivos no autorizó leer ni materializar sus bytes; por eso los encabezados obligatorios sí están cotejados con la UI, mientras que las columnas opcionales y los valores reales de filas aún requieren cotejo directo del ZIP. No se ejecutó ninguna importación.

El ejecutor local comparte este contrato desde `scripts/lib/institutional-import-contract.mjs`. Antes de contactar al journal valida los 14 archivos, todos los encabezados y todas las filas. No modifica el importador institucional existente.

## Archivos, encabezados y claves

| Archivo | Encabezados obligatorios | Opcionales reconocidos | Clave estable |
|---|---|---|---|
| `ciclos_lectivos.csv` | `academic_year, starts_on, ends_on` | `status` | `academic_year` |
| `sedes.csv` | `campus_code, name` | `address, phone, is_main` | `campus_code` |
| `niveles.csv` | `level_code, name, sort_order` | — | `level_code` |
| `cursos.csv` | `course_code, level_code, name, grade_number` | `shift` | `course_code` |
| `materias.csv` | `subject_code, name` | — | `subject_code` |
| `divisiones.csv` | `division_code, course_code, course_level_code, course_grade_number, academic_year, name` | `campus_code, capacity` | `course_code + academic_year + division_code` |
| `materias_por_curso.csv` | `course_code, course_level_code, course_grade_number, subject_code, weekly_hours` | — | `course_code + subject_code` |
| `periodos_calificacion_propuesta.csv` | `academic_year, name, starts_on, ends_on` | `sort_order` | `academic_year + name` |
| `alumnos.csv` | `external_id, student_number, first_name, last_name` | `birth_date, email, course_code, course_level_code, course_grade_number, division_code, academic_year, enrolled_on` | `external_id` |
| `personal_institucional.csv` | `external_id, first_name, last_name, email, role_key` | `director_subprofile` | `external_id`; email también debe ser único |
| `tutores.csv` | `external_id, first_name, last_name, email` | `relationship_label` | `external_id`; email también debe ser único |
| `vinculos_tutor_alumno.csv` | `guardian_external_id, student_external_id` | `is_primary, can_view_grades, can_view_attendance, can_authorize` | `guardian_external_id + student_external_id` |
| `asignaciones_personal_propuesta.csv` | `staff_external_id, assignment_type, course_code` | `division_code, subject_code, course_level_code, course_grade_number, academic_year, starts_on, ends_on` | `staff_external_id + assignment_type + course_code + division_code + subject_code` |
| `personas_resumen.csv` | `external_id, tipo, first_name, last_name` | — | `external_id`; solo referencia |

Los nombres de encabezado se normalizan a minúsculas y se elimina BOM inicial. Se admite coma o punto y coma como delimitador. No se aceptan encabezados desconocidos, duplicados o vacíos, columnas excedentes ni archivos adicionales dentro del ZIP. El paquete debe contener exactamente una copia de cada uno de los 14 archivos en la raíz.

## Reglas de dependencias

1. Ciclos lectivos, sedes, niveles y materias.
2. Cursos, resueltos por `course_code` y validados contra `level_code`.
3. Divisiones, resueltas por `course_code + academic_year + division_code`; el nombre visible de la división se conserva en `divisions.name`.
4. Materias por curso, resueltas por `course_code + subject_code`.
5. Períodos, resueltos por `academic_year + name`.
6. Legajos de alumnos. Una fila puede crear solo el legajo; si informa datos de matrícula, debe proporcionar juntos `course_level_code, course_grade_number, division_code, academic_year`. `course_code` es opcional como referencia más precisa. La matrícula nunca se crea en la fase de legajo.
7. Auth local solo consume personal y tutores. El correo debe terminar exactamente en `.test`; el provisionador compara el hash del ZIP contra el lote staged y registra el UUID Auth contra el `external_id` y correo exactos.
8. Membresías, perfiles Guardian, vínculos y asignaciones se ejecutan después, con actor institucional real y permisos efectivos.
9. `personas_resumen.csv` se conserva como fuente de cotejo; no crea ni actualiza entidades.

## Roles

- Personal: `teacher`, `prefect`, `director`, `administrative`, `institution_admin`.
- Alias admitidos: `docente`, `preceptor`, `directivo`, `administrativo`, `administrador`, `administrador_institucional`, `rector`, `vicerrector`, `secretaria`, `secretary`, `director_proyectos`, `director_deportes`, `representante_legal`, `pedagoga` y sus etiquetas legibles previstas por el validador.
- Secretaría se normaliza a rol `director` y subperfil `secretaria`; nunca se crea el rol retirado `secretary`.
- Subperfiles de Directivos permitidos: `rector`, `vicerrector`, `secretaria`, `director_proyectos`, `director_deportes`, `representante_legal`, `pedagoga`.
- Tutores se procesan desde `tutores.csv` como rol `guardian`; ese rol no se acepta como `role_key` de personal.
- Asignaciones admiten `teacher`, `prefect`, `director`, `administrative`; las combinaciones de división/materia se validan contra las restricciones de `staff_assignments`.

## Identidad, idempotencia y seguridad

- Las claves simples de códigos e IDs externos se normalizan en mayúsculas. Los códigos compuestos se hashean desde arrays JSON, no concatenando con separadores ambiguos.
- El staging valida el paquete completo antes de realizar la primera llamada RPC.
- El registro de códigos académicos persiste por institución entre lotes y rechaza reutilizar un mismo código externo con un payload divergente; los legajos conservan su `external_id` institucional y su política de actualización específica.
- Las referencias se resuelven por mapeos del lote y se vuelven a comprobar dentro de la institución. No se infieren relaciones ni se transfieren matrículas.
- La etapa Auth y todas las RPC permanecen protegidas por loopback `127.0.0.1:54321`, `service_role` y `edunexa.local_import_guard=enabled`.
- El panel Superadministrador continúa `readOnly`; el panel Administrador no se modifica.

## Verificación

Ejecutar manualmente en un checkout local para validar estáticamente el contrato:

```sh
node scripts/check-edunexa-local-import-contract.mjs
```

La verificación no abre conexiones, no escribe en Supabase y no despliega. En esta etapa no se ejecutó este script ni se aplicó ninguna migración.


## Controles P0 de integridad global

### Correcciones de integración en código (2026-12-16)

- La validación de matrícula ahora se aplica fila por fila: cada alumno informa los cuatro campos de matrícula juntos o ninguno; `course_code` requiere matrícula completa.
- `assignment_type` se canoniza a `teacher`, `prefect`, `director` o `administrative` antes de detectar claves duplicadas, de modo que los alias no creen identidades compuestas distintas.
- El preflight verifica que el rol de `personal_institucional.role_key` sea compatible con el tipo de asignación y que todo `academic_year` informado exista en `ciclos_lectivos.csv`, incluso cuando la asignación no especifica división.
- El ejecutor normaliza `academic_year` a NFKC + trim + mayúsculas antes de staging para alinear las claves de división/ciclo entre JavaScript y SQL. El SHA-256 por CSV se calcula sobre los bytes extraídos originales, antes de esa normalización.
- La migración versionada `20261216210000_edunexa_local_import_p0_integration_fixes.sql` exige el mapeo exacto dataset↔filename y limita `stage_batch` a lotes `staging`. Esta migración no está aplicada.



El ejecutor construye índices cruzados y valida referencias entre los 14 CSV antes de registrar el manifiesto o iniciar staging. Las claves de división son `course_code + academic_year + division_code`; las asignaciones usan `staff_external_id + assignment_type + course_code + division_code + subject_code`, conservando explícitamente los componentes opcionales vacíos en la identidad compuesta. El resumen de personas debe coincidir exactamente con alumnos + personal + tutores, incluidos tipo y nombres.

El manifiesto del lote contiene `contract_version`, `executor_version`, SHA-256 del ZIP, SHA-256 de cada CSV, conteos por dataset y total general. `finalize_staging` coteja la presencia de los 14 datasets y los conteos con el manifiesto. Tras el cierre, las filas y el manifiesto no pueden modificarse; el reprocesamiento requiere un lote nuevo.


### Canonización uniforme de claves (2026-12-16)

Antes de las comprobaciones de duplicados y de formar el payload de staging, el contrato normaliza con NFKC + trim + mayúsculas todos los identificadores y códigos de referencia de los 14 datasets (IDs externos, ciclos, sedes, niveles, cursos, materias, divisiones, vínculos y asignaciones). Los nombres y datos descriptivos no se alteran. Esto alinea las claves que usa JavaScript con las búsquedas SQL basadas en mayúsculas y trim. Los alias de `assignment_type` se convierten después a los cuatro valores canónicos antes de calcular duplicados.

# EDUNEXA — Historial de trabajo y contexto del proyecto

> **Propósito:** conservar en el repositorio el contexto operativo, las decisiones del usuario, los cambios realizados, los hallazgos pendientes y el próximo paso concreto. Este documento debe actualizarse al terminar cada sesión de trabajo para evitar repetir diagnósticos o perder decisiones.
>
> **Regla de mantenimiento:** no borrar decisiones anteriores. Agregar entradas cronológicas en “Registro de sesiones y cambios”; si una decisión cambia, dejar constancia de la decisión anterior, la nueva decisión, la fecha y el motivo. Diferenciar siempre entre implementado en código, revisado estáticamente, probado, aplicado a base de datos y desplegado.

- Última actualización: 2026-12-16
- Repositorio: `mariotonygomez81-debug/EDUNEXA-public`
- Rama de trabajo: `feature/EDUNEXA-MODELES`
- HEAD verificado al crear este documento: `d841fd7c2629b528a93d00d7e559112f6c2882f6`
- Estado de despliegue conocido: Render AutoDeploy desactivado. Los cambios P0 descritos aquí no están desplegados.
- Este documento no sustituye el código, las migraciones, los contratos ni los registros reales. Es el índice de contexto y continuidad.

---

## 1. Objetivo del producto

EDUNEXA / Plataforma Integral Educativa debe convertirse en una plataforma escolar integral, funcional y comercializable. La prioridad es completar flujos reales de punta a punta, respaldados por backend, base de datos y permisos efectivos. No considerar terminado un módulo por tener solamente pantallas, botones, informes o simulaciones.

Escala de referencia usada para dimensionar: una institución como Rivadavia, con más de 100 trabajadores, más de 1.500 alumnos y una cantidad de tutores/familiares algo superior a la de alumnos.

Se busca una experiencia coherente de acceso y escritorio según el perfil, sin agregar módulos inconexos ni duplicar funciones.

## 2. Roles y alcance funcional acordado

Perfiles principales:
- Docentes.
- Preceptor.
- Alumnos.
- Tutor.
- Directivos.
- Administrativos.
- Administrador.
- Superadministrador.

**Directivos:** no crear un rol Secretaría dentro de Directivos. Los subperfiles directivos contemplados son Rector, Vicerrector, Director de Proyectos, Director de Deportes, Representante Legal y Pedagoga.

Funciones y límites relevantes:
- **Preceptoría:** la asistencia es una función operativa central.
- **Directivos y Superadministrador:** acceso de consulta a asistencia, con filtros y trazabilidad; no deben convertirse en operadores de carga de asistencia.
- **Directivos:** Legajo Académico Integral e informes de conducta a escala institucional, con filtro opcional por división y consulta de la situación vigente por alumno/aula/trimestre.
- **Tutor:** boletines de los tres trimestres, asistencia, citaciones y comunicaciones.
- **Alumno:** experiencia móvil y acceso a tareas.
- **Aulas Virtuales:** experiencia equivalente en propósito a Classroom.
- Los permisos deben estar aplicados realmente en backend y datos; no aceptar membresías, roles, permisos o auditorías ficticias.

## 3. Separación de responsabilidades y seguridad

### Administrador institucional
- Administra únicamente su propia institución.
- No debe recibir capacidades globales del Superadministrador.
- **Restricción permanente:** no modificar, reemplazar, alterar ni retirar funciones del panel **Importaciones Masivas del módulo Administrador**. Toda implementación de importación masiva solicitada para Superadministrador debe mantenerse separada.

### Superadministrador
- Debe poder administrar y consultar todas las instituciones y todos los módulos mediante un contexto institucional explícito, similar a un “Escritorio Institucional Remoto”.
- El acceso remoto debe ser auditado y acotado: institución seleccionada, banner de contexto activo, motivo, vencimiento, revocación y eventos auditables.
- No simular suplantación, impersonación ni membresías institucionales falsas.
- Debe poder realizar las operaciones globales permitidas por su perfil, con controles y trazabilidad reales.
- La interfaz debe mantener indicadores institucionales compactos arriba del escritorio remoto; el Centro de herramientas y paneles como Auditoría Global, Seguridad y accesos, Versiones y cambios, e Infraestructura y despliegues deben estar separados, sin saturar la página inicial.
- Se solicitó un botón CONTINUAR/Siguiente al finalizar etapas de flujos guiados cuando corresponda.
- Se solicitó cierre de sesión por cinco minutos de inactividad.
- Copiloto EDUNEXA: ciclo explícito solicitud → aprobación → ejecución → vencimiento → revocación, cronológico, con IDs reales de eventos y separación entre ámbito global e institucional. Las aprobaciones deben ser explícitas.

## 4. Importación masiva — decisiones funcionales

La importación masiva del Superadministrador es un flujo independiente y exclusivo de ese panel. No reutilizar ni modificar el panel del Administrador.

Aclaración funcional del usuario:
- La importación masiva se realiza para **una institución y un ciclo lectivo por operación**, no para varias instituciones simultáneamente.
- Se usa especialmente al inicio de cada ciclo lectivo y para restablecer desde una copia de seguridad local un ciclo lectivo previamente guardado en la PC de una institución.
- El usuario debe poder seleccionar qué tipo de datos/usuarios importar.
- La importación no debe exigir abrir primero un Escritorio Remoto como requisito arbitrario para una exportación masiva. La exportación/importación debe respetar el alcance institucional y el ciclo lectivo, con autorización y auditoría adecuadas.
- Se debe poder previsualizar el paquete antes de escribir datos.
- El flujo debe manejar dependencias, validaciones cruzadas, duplicados, progreso, resultado final y recuperación/reintento parcial.
- Los paquetes contemplados incluyen 14 CSV con encabezados y referencias contractuales.
- El panel de importación masiva del Superadministrador permanece en modo `readOnly` mientras el backend y la seguridad no estén validados. No quitar ese bloqueo solo para hacer que la interfaz parezca funcional.
- No enviar invitaciones automáticamente ni crear usuarios reales de forma implícita.
- Para datos sintéticos, usar dominio `.test`; no enviar correos ni invitar personas reales.

### Paquete de prueba sintético
Nombre de referencia solicitado: `EDUNEXA_paquete_prueba_14_CSV_v1_1.zip` (también se trabajó con una versión corregida).

Conjunto de datos de prueba originalmente solicitado:
- 100 alumnos.
- 20 profesores.
- 5 preceptores.
- 2 secretarias.
- 1 rector y 1 vicerrector.
- 1 director de Deportes y 1 director de Proyectos.
- 2 pedagogas.
- 80 tutores.
- 3 administradores y 2 administrativos.
- 6 niveles, con cursos/divisiones y materias.

Los datos son sintéticos. El aprovisionamiento de Auth para estas pruebas debe ser exclusivamente local, conforme a la documentación de seguridad del repositorio; nunca contra Supabase remoto.

## 5. Exportación, backup y restauración

- El alcance de cada exportación masiva es una sola institución y un ciclo lectivo determinado, nunca múltiples instituciones en una misma operación.
- La copia debe poder guardarse localmente en la PC de la institución.
- Formato acordado como referencia: JSON descargable más manifiesto SHA-256.
- Incluir estructura institucional/académica y datos/relaciones del ciclo lectivo, con trazabilidad de exportación e importación.
- La restauración solo puede vincular identidades Auth existentes; nunca restaurar contraseñas, tokens, secretos ni credenciales.
- Proteger siempre al Superadministrador global y los datos de otras instituciones.
- La operación debe contar con previsualización, validaciones, dependencias, progreso, resultado y recuperación segura.

## 6. Restricciones operativas permanentes

Salvo autorización explícita y específica del usuario para una acción concreta:

1. Trabajar únicamente en `feature/EDUNEXA-MODELES`; no tocar `main`, no crear ramas nuevas ni PR.
2. Render AutoDeploy permanece OFF. No desplegar Render.
3. No ejecutar scripts, pruebas, builds, importaciones ni provisionamiento Auth.
4. No aplicar migraciones.
5. No escribir en Supabase local ni remoto.
6. No hacer restores, resets, borrados, invitaciones ni operaciones destructivas.
7. No usar credenciales de producción ni crear un staging pago.
8. No modificar el panel del Administrador, en particular su panel de Importaciones Masivas.
9. Mantener `readOnly` en Importaciones Masivas del Superadministrador hasta que la seguridad real esté demostrada.
10. No afirmar que algo funciona, está probado, aplicado o desplegado si solo se modificó el código o se hizo una lectura estática.

Antes de cualquier operación de escritura, comprobar rama y HEAD. Si la rama avanzó desde el último estado conocido, revisar la diferencia antes de actualizarla. Nunca forzar el movimiento de la rama para resolver un conflicto sin autorización.

## 7. Estado técnico de la implementación P0 de importación (2026-12-16)

### Punto de partida y commits

HEAD previo al conjunto P0: `f29ffa67ee0153e0d3bf8c0825e54a60985937c2`.

Se registraron estos tres commits en `feature/EDUNEXA-MODELES`:
1. `858c4a7f3fff6c9fb7057df210b74301b3e92438` — `Implement EDUNEXA P0 import preflight and staging integrity`.
2. `2328c6ba775ee810f0c237bd464926b69e76ff50` — `Harden EDUNEXA P0 manifest initialization and staging immutability`.
3. `d841fd7c2629b528a93d00d7e559112f6c2882f6` — `Protect sealed EDUNEXA staging manifest from mutation`.

HEAD verificado: `d841fd7c2629b528a93d00d7e559112f6c2882f6`.

### Archivos incluidos en los tres commits

- `docs/security/EDUNEXA-LOCAL-IMPORT-CSV-CONTRACT-v1.1.md` (modificado).
- `docs/security/EDUNEXA-LOCAL-IMPORT-EXECUTOR.md` (modificado).
- `scripts/lib/institutional-import-contract.mjs` (modificado).
- `scripts/lib/institutional-import-preflight.mjs` (nuevo).
- `scripts/stage-institutional-package-local.mjs` (modificado).
- `supabase/migrations/20261216195500_edunexa_local_import_manifest_integrity.sql` (nuevo).

No se modificaron archivos de interfaz ni archivos del panel del Administrador en esos tres commits.

### Intención de los cambios

- Contrato de claves compuestas para divisiones y asignaciones.
- Preflight transversal de los 14 CSV antes de iniciar escrituras RPC.
- Manifiesto de paquete con versión de contrato/ejecutor, hash SHA-256 del ZIP, hash por CSV, cantidad de filas por dataset y total.
- Inicialización del manifiesto en el journal antes de la carga por lotes.
- Protección de la inmutabilidad del lote y de sus filas después del sellado.
- Finalización del staging condicionada a la integridad del manifiesto y al conteo de datasets/filas.

### Revisión estática posterior: hallazgos pendientes

Se hizo una revisión estática exhaustiva solicitada por el usuario. No se ejecutaron scripts, tests, builds, importaciones ni Auth; no se aplicaron migraciones; no se escribió en Supabase local/remoto; no se desplegó Render. La revisión no modificó código.

**Bloqueantes P0 detectados:**

1. **Ejecutor de staging posiblemente malformado:** se observaron secuencias literales `\\n` insertadas en el fuente; referencias a `datasetRows` y `manifestEntries` sin declaración/población; los datos validados no parecen transformarse correctamente en los datasets que necesita el preflight; no se observa cálculo/registro real de hashes por CSV. Verificar y corregir leyendo el archivo completo.
2. **Estados inconsistentes:** la función anterior `edunexa_local_import_stage_batch` todavía admite estados `staging` y `staged`, pero los triggers nuevos impiden agregar filas a un lote ya sellado. La repetición sobre un lote `staged` puede terminar en error de trigger. Definir semántica clara: solo insertar mientras está `staging`; un lote sellado debe responder de forma explícita como inmutable/idempotente, no intentar agregar filas.
3. **Manifiesto incompleto:** la función `edunexa_local_import_set_manifest` valida 14 datasets distintos y un formato genérico de nombre CSV, pero no garantiza el mapeo exacto dataset↔filename. El finalizador debe detectar datasets/filas extra y faltantes. El journal valida el formato de los hashes declarados, pero no demuestra por sí solo que esos hashes correspondan a los bytes originales del CSV.
4. **Matrícula incompleta por fila:** la validación contractual parece comprobar presencia de campos a nivel del conjunto, no fila por fila. El preflight podría permitir una fila con matrícula parcialmente informada. Validar cada fila y diferenciar referencias inválidas de aplazamientos legítimos por falta de actor/autorización.
5. **Normalización de claves divergente:** en JavaScript se normalizan claves a mayúsculas/NFKC/trim; SQL usa reglas distintas en algunas búsquedas. En asignaciones, JavaScript puede tratar `Docente` y `teacher` como distintos aunque el aplicador SQL los considere el mismo rol tras resolver alias. Unificar normalización y alias antes de formar claves, tanto en JS como SQL.
6. **Validación transversal incompleta:** verificar compatibilidad entre `role_key` y `assignment_type`; existencia del ciclo lectivo cuando una asignación no especifica división; aliases admitidos en `personas_resumen.tipo`; duplicados de IDs externos dentro de cada dataset y entre datasets.

**Otros puntos para revisar:**
- El trigger de filas contiene lógica aparentemente redundante que puede simplificarse sin cambiar las garantías.
- Revisar recuperación de lotes `deferred` y `failed`, cursores/paginación y procesamiento de bloques de 100 filas para evitar saltos, duplicaciones o reintentos no idempotentes.
- Comparar el preflight con ambos aplicadores SQL, académico e identidad, no solo con el contrato JavaScript.
- Distinguir explícitamente validación estática, validación ejecutada localmente y validación contra servicios reales.

### Próxima tarea acordada, aún no ejecutada

Corregir los hallazgos P0 de integración detectados en HEAD `d841fd7c2629b528a93d00d7e559112f6c2882f6`:
- reparar sintaxis y variables del ejecutor;
- construir correctamente los 14 datasets y calcular hashes de los CSV reales;
- unificar normalización de claves y alias entre JavaScript y SQL para divisiones y asignaciones;
- validar matrícula fila por fila y compatibilidad rol/asignación;
- verificar correspondencia exacta dataset↔filename;
- restringir staging a estado `staging` y endurecer finalización, idempotencia y recuperación.

**Límites de esa tarea:** solo cambios versionados en `feature/EDUNEXA-MODELES`. No ejecutar scripts, pruebas, builds, importaciones ni Auth; no aplicar migraciones; no escribir en Supabase local/remoto; no desplegar Render; no modificar el panel del Administrador ni quitar `readOnly`.

---

## 8. Registro cronológico de sesiones y decisiones

### 2026-12-16 — P0 de importación masiva y revisión de integración
- Se completaron los tres commits P0 enumerados en la sección 7.
- Se verificó que los tres commits cambiaron seis archivos, sin archivos de interfaz ni del panel Administrador.
- Se realizó revisión estática posterior y se detectaron los bloqueantes P0 enumerados arriba.
- Estado: los cambios están en la rama de trabajo; la migración está versionada pero **no aplicada**; no se ejecutaron pruebas ni scripts; no se desplegó Render.
- Próximo paso: corregir los bloqueantes P0 antes de considerar seguro el flujo de staging.

### Decisiones funcionales reafirmadas durante diciembre de 2026
- Importación y exportación masiva: una institución + un ciclo lectivo por operación.
- El backup se guarda en la PC de la institución y sirve para restablecer un ciclo lectivo.
- El Superadministrador tiene un panel exclusivo de importación; el Administrador conserva intacto su propio panel.
- La importación debe ser real, segura, previsualizable y recuperable; no una simulación de interfaz.
- No desplegar ni tocar Supabase sin autorización específica.

---



### 2026-12-16 — Corrección de bloqueantes P0 de staging
- HEAD inicial de esta etapa: `e34a2f40b2c07750950fed29c075d4437b76f6b1` (incluía el historial recién creado).
- HEAD al cerrar los cambios y antes de actualizar este registro: `a771d13b3c337d4fedf5910891ed055334b70d3b`.
- Se reparó `scripts/stage-institutional-package-local.mjs`: se construyen los 14 datasets, se valida todo antes de cualquier RPC de escritura, se calcula SHA-256 del ZIP y de los bytes originales de cada CSV, se registra el manifiesto completo y se evita reinsertar sobre lotes ya sellados.
- Se corrigió `scripts/lib/institutional-import-contract.mjs`: matrícula validada por fila y alias de `assignment_type` canonizados antes de detectar claves duplicadas.
- Se corrigió `scripts/lib/institutional-import-preflight.mjs`: compatibilidad entre `role_key` y `assignment_type`, y existencia del ciclo lectivo informado aun cuando no haya división.
- Se agregó `supabase/migrations/20261216210000_edunexa_local_import_p0_integration_fixes.sql`: mapeo exacto dataset↔filename, validación del manifiesto y staging permitido solo mientras el lote está en `staging`; también alinea las claves SQL de ciclos/divisiones y los alias de asignaciones.
- Se actualizaron `docs/security/EDUNEXA-LOCAL-IMPORT-CSV-CONTRACT-v1.1.md` y `docs/security/EDUNEXA-LOCAL-IMPORT-EXECUTOR.md`.
- Commits de esta etapa:
  - `30e5e402ad580df7ad9bfb588d058c0029391b7c` — reparación del ejecutor y manifiesto.
  - `819365871286e61139298f132186fd8a0a08395a` — matrícula por fila y alias.
  - `1c0940e44e4c14fd857d3b62806f9c5aa24dddb2` — alias canonizados antes de detectar duplicados.
  - `701558599e0679a40827d1882db5680105b7a999` — compatibilidad rol/asignación y ciclo lectivo.
  - `8bdebd969708614d8e97c547a87ac026176431a4` — normalización de ciclo lectivo antes del preflight/staging.
  - `ebcb5f49c05a921cf2c4d7cc6a9fbd0d182f4754` — nueva migración P0 de integración.
  - `cd8f4c0fee76e9d42c23c78531766abfa1e82cf5` — corrección del algoritmo SHA-256 en la clave SQL de asignaciones.
  - `3323deb02e6995d02f825e9702b9b7e88a1c5e70` — documentación del contrato.
  - `a771d13b3c337d4fedf5910891ed055334b70d3b` — documentación del ejecutor.
  - `b0c7e224df8a27f6ac30176e1389ce08cd9d7dbf` — rechazo explícito de dataset/filename nulos en el manifiesto.
- Verificación: lectura estática de los archivos actualizados y comparación de commits en GitHub. **No** se ejecutaron scripts, tests, builds ni validadores; no se aplicó ninguna migración; no hubo escrituras en Supabase; no se ejecutó Auth; no se desplegó Render.
- Límites respetados: no se tocaron archivos UI ni el panel Importaciones Masivas del Administrador; el panel Superadministrador sigue `readOnly`.
- Pendiente: cotejo estático final de los aplicadores SQL académico/identidad contra las claves canónicas; revisar exhaustivamente cursor y recuperación `deferred/failed`; validar la sintaxis de la migración por revisión de fuente. Nada de esto debe confundirse con pruebas ejecutadas.
- Próxima acción concreta: completar ese cotejo estático final y corregir cualquier desajuste restante sin ejecutar scripts/pruebas ni aplicar migraciones.



### 2026-12-16 — Aplicadores SQL, claves canónicas y cierre del lote
- HEAD inicial: `2578047099a190d27c1415a8803b481b44d01863`.
- Se revisaron estáticamente los aplicadores SQL académico, matrícula, identidad, vínculos y asignaciones; se cotejaron sus claves compuestas con el staging y el contrato CSV.
- Se corrigió `scripts/lib/institutional-import-contract.mjs`: los identificadores externos y códigos de referencia de los 14 datasets se normalizan NFKC + trim + mayúsculas antes de validar duplicados y antes de generar los payloads. Los campos descriptivos se conservan. Commit `eb186dd384fec05a477757aaeeffe120d91228c9`.
- Se corrigió `supabase/migrations/20261216190000_edunexa_local_import_audited_identity_enrollment.sql`: el cotejo idempotente de `is_primary` en vínculos tutor-alumno ahora acepta `yes` de la misma manera que la inserción inicial, evitando falso conflicto al reintentar. Commit `0f651bb87c995cbf4c7b97a17b77c84e4337e4e2`.
- Se agregó `supabase/migrations/20261216220000_edunexa_local_import_apply_finalization.sql`: RPC `edunexa_local_import_finalize_apply`, que solo marca el lote `completed` si los 13 datasets operativos están totalmente aplicados, los conteos coinciden con el manifiesto y `personas_resumen` permanece como referencia-only. La finalización es idempotente. Commit `e35b0a5afc5bb608923c12d90cb38b02c12c559b`.
- Se actualizó `scripts/apply-staged-identity-local.mjs` para consultar el progreso, identificar filas operativas no resueltas y llamar al finalizador únicamente cuando no quedan filas pendientes, diferidas o fallidas. Commit `80f334a188b55a3c42875ab0de69b0fbf8c488fe`.
- Documentación actualizada: `docs/security/EDUNEXA-LOCAL-IMPORT-CSV-CONTRACT-v1.1.md` (commit `7e3210efc1b30182cf1aa5cff5019ea460d91662`) y `docs/security/EDUNEXA-LOCAL-IMPORT-EXECUTOR.md` (commit `800c861aac3ab10a2c670fb5bf0032b63ad72799`).
- Estado de verificación: lectura estática de código y comparación de archivos en GitHub. No se ejecutaron scripts, tests, builds ni validadores. Las dos migraciones nuevas/corregidas siguen sin aplicar. No se escribió en Supabase local/remoto, no se ejecutó Auth ni se desplegó Render.
- Límites respetados: no se modificó UI ni el panel Importaciones Masivas del Administrador; Superadministrador sigue `readOnly`; rama única `feature/EDUNEXA-MODELES`.
- Pendiente: revisión final de las transiciones de estado y paginación de los scripts completos contra todas las RPC; validar estáticamente el paquete ZIP corregido cuando sus bytes estén disponibles; después, y solo con autorización específica, planificar pruebas locales.
- Próxima acción concreta: cotejar los scripts de aplicación y provisionamiento con el nuevo finalizador, y cerrar el contrato de ejecución/reanudación de los 14 datasets.

## 9. Protocolo obligatorio para continuar en futuras sesiones

Al comenzar una nueva sesión de EDUNEXA:

1. Leer este archivo completo antes de proponer trabajo.
2. Verificar el HEAD actual de `feature/EDUNEXA-MODELES` y compararlo con el HEAD registrado aquí.
3. Consultar el estado real de los archivos y commits relevantes; este historial orienta, pero no reemplaza la inspección del repositorio.
4. Retomar primero el “Próxima tarea acordada” de la sección 7, salvo que el usuario indique expresamente otra prioridad.
5. No volver a repetir auditorías ya cerradas. Si una revisión anterior dejó hallazgos pendientes, corregirlos y verificar cada uno contra el código.
6. Mantener una lista breve de pendientes con estado: pendiente, en curso, corregido en código, revisado estáticamente, probado, aplicado o desplegado.
7. Al terminar cada sesión, actualizar este archivo con fecha, objetivo, archivos, commits, decisiones, verificaciones realizadas, límites respetados y siguiente acción exacta.
8. Si no se pudo comprobar un dato, registrarlo como “no verificado”; no completarlo por suposición.

### Plantilla para agregar una nueva sesión

```markdown
### AAAA-MM-DD — Título breve
- Objetivo solicitado:
- HEAD inicial:
- Cambios realizados (archivos):
- Commit(s):
- Decisiones nuevas o modificadas:
- Hallazgos corregidos:
- Pendientes:
- Verificación: estática / pruebas / base de datos / despliegue (indicar exactamente qué se hizo y qué no).
- Restricciones respetadas:
- Próxima acción concreta:
```

## 10. Tabla rápida de estado actual

| Área | Estado conocido | Próximo paso |
|---|---|---|
| Importación Superadministrador | `readOnly`; staging P0 y finalizador versionados, no probados ni aplicados | Cotejar scripts de aplicación/provisionamiento y recuperación |
| Panel Importaciones Administrador | Debe permanecer intacto | No modificar |
| Contrato 14 CSV | Contrato v1.1, claves canónicas y preflight en código; ZIP aún no cotejado físicamente en esta etapa | Revisar paquete corregido cuando estén disponibles sus bytes |
| Journal/manifiesto | Migraciones de staging, integridad y finalización versionadas; ninguna aplicada | Revisión estática final y pruebas locales solo con autorización |
| Provisionamiento Auth sintético | Solo local; no ejecutado | No ejecutar sin autorización específica |
| Backup/restauración | Requisitos funcionales definidos | Implementar después de asegurar importación y exportación |
| Render | AutoDeploy OFF; P0 no desplegado | No desplegar sin autorización |
| Supabase | Sin escrituras ni migraciones en esta etapa | Mantener sin cambios |

---

**Principio rector:** avanzar sobre el último estado real del repositorio, corregir pendientes concretos y dejar un registro verificable. No reiniciar el análisis desde cero ni confundir código escrito con funcionalidad validada o desplegada.

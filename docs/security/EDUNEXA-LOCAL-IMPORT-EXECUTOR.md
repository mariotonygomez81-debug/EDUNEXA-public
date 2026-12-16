# Ejecutor local de importación EDUNEXA

## Estado y límites de seguridad

Este flujo es exclusivamente local. El proceso valida el destino antes de crear el cliente Supabase y solo admite `http://127.0.0.1:54321/`, fuera de producción. No utiliza `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` ni ningún fallback. La clave de servicio se lee únicamente de `EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY`.

El script `scripts/stage-institutional-package-local.mjs` valida el ZIP de 14 CSV, calcula SHA-256 del paquete, deriva un ID de lote reproducible por institución/paquete y guarda filas en lotes de hasta 100 mediante RPCs de staging. Rechaza archivos adicionales, entradas ZIP inseguras, encabezados duplicados, claves ausentes y duplicados dentro del archivo. Soporta CSV separado por coma o punto y coma.

## Barrera de base local obligatoria

Además de validar la URL, las RPCs exigen que PostgreSQL informe el parámetro local `edunexa.local_import_guard=enabled`. Después de aplicar las migraciones **solo en la base local**, configurar manualmente esa base local (nunca en Supabase alojado):

```sql
ALTER DATABASE postgres SET edunexa.local_import_guard = 'enabled';
```

La configuración toma efecto en conexiones nuevas. Si se reinicia el stack local, verificar que el ajuste siga presente. Sin esa configuración, staging, progreso y aplicación responden con `local_import_guard_required`.

## Journal local

La migración `20261216170000_edunexa_local_import_staging_journal.sql` crea tablas RLS privadas para lotes y filas, con claves idempotentes, hash del contenido, estado por fila y resumen de progreso. Las RPCs exigen claim `service_role` y solo conceden EXECUTE a ese rol. Cada RPC de staging guarda su chunk en una transacción PostgreSQL; los chunks previos se conservan si una etapa posterior falla, y el mismo paquete puede reanudarse sin duplicar filas. Un cambio de contenido bajo la misma clave idempotente se rechaza.

## Separación deliberada

- **Staging**: implementado; guarda las 14 fuentes localmente y permite consultar progreso/reanudar.
- **Aplicación académica y legajos de alumnos**: se agregó una RPC transaccional por lote y dataset, con mapeos persistentes, validación de dependencias y recuperación de filas diferidas/fallidas. Procesa ciclos, sedes, niveles, cursos, materias, divisiones, materias por curso, períodos y alumnos. La identidad del alumno se crea/actualiza por identificador externo y número de legajo. No crea matrículas en esta fase: el historial de matrículas exige un `actor_membership_id` real y las membresías están separadas. Los registros sin división resuelta, con matrícula activa diferente o que requieren una nueva matrícula quedan diferidos para la fase institucional auditada.
- **Auth, membresías, roles, tutores, vínculos y asignaciones**: fuera de este ejecutor de staging; deben permanecer en etapas separadas y con aprobaciones explícitas.
- **UI**: el importador Superadministrador debe continuar en `readOnly` hasta que existan y se verifiquen las RPCs de aplicación, autorización local, progreso y recuperación de las etapas finales.

No reutilizar las acciones institucionales actuales como backend Superadministrador: usan la sesión de usuario y funciones con `auth.uid()`/permisos institucionales, y el camino existente de personal/tutores puede invocar Edge Functions de invitación/Auth. Tampoco debe llamarse `import_students_with_enrollments` desde un cliente service-role: su función exige usuario autenticado con `students.manage` y no ofrece clave idempotente por fila.

## Activación manual solo local

Después de revisar la migración y aplicarla exclusivamente al Supabase local, configurar:

- `EDUNEXA_LOCAL_IMPORT_ENABLED=true`
- `EDUNEXA_LOCAL_SUPABASE_URL=http://127.0.0.1:54321`
- `EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY` (clave local)
- `EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID` (UUID de una institución local)

Ejecutar desde el repositorio local:

```sh
node scripts/stage-institutional-package-local.mjs EDUNEXA_paquete_prueba_14_CSV_v1_1.zip
```

Este comando solo prepara staging. Para aplicar los conjuntos académicos y las identidades de alumnos (sin crear matrículas ni cuentas Auth), usar el UUID `batch_id` devuelto por el comando anterior:

```sh
node scripts/apply-staged-academic-local.mjs <batch-uuid>
```

Después de corregir una causa de error, las filas fallidas requieren una orden explícita:

```sh
node scripts/apply-staged-academic-local.mjs <batch-uuid> --retry-failed
```

Los lotes usan un cursor por ID para reanudar sin repetir filas ya aplicadas. Los códigos académicos externos se registran también en `edunexa_local_import_entity_registry` por institución para impedir que un lote posterior reasigne el mismo código a otra entidad o cambie su payload sin revisión. Las filas diferidas se reintentan una vez al final del proceso. No ejecutar con credenciales o URL de Supabase alojado.


## Etapa institucional auditada: matrículas, identidades y relaciones

Se agregó la migración local \`20261216190000_edunexa_local_import_audited_identity_enrollment.sql\`. No está aplicada.

### Actor institucional legítimo

Las etapas que producen historial o habilitan acceso no aceptan un UUID arbitrario como actor. El ejecutor exige \`EDUNEXA_LOCAL_IMPORT_ACTOR_MEMBERSHIP_ID\` y PostgreSQL vuelve a comprobar, dentro de la misma institución y en cada RPC:

- membresía existente y \`status='active'\`;
- rol asignado a esa membresía;
- permiso efectivo correspondiente en \`role_permissions\` / \`permissions\`;
- alcance de una sola institución, el \`institution_id\` del lote.

Permisos exigidos:
- Matrículas: \`students.manage\`.
- Personal y tutores: \`memberships.manage\`.
- Vínculos tutor-alumno: \`students.manage\`.
- Asignaciones: \`institution.manage\` y \`memberships.manage\`.

No se fabrica \`auth.uid()\`, no se suplanta una sesión y no se crea un actor sintético. La membresía de operador debe existir previamente y ser legítima en la base local.

### Orden de ejecución

1. Staging completo de los 14 CSV.
2. Aplicación académica y legajos: \`apply-staged-academic-local.mjs\`.
3. Provisionamiento Auth local aislado. Al ejecutar \`--execute\`, ahora requiere lote e institución local y registra cada UUID Auth en \`edunexa_local_import_auth_mappings\`, comprobando que el usuario tenga \`app_metadata.edunexa_synthetic=true\`, correo \`.test\`, slug institucional coincidente y ninguna membresía en otra institución. Si falla el registro de mapeos, se ejecuta el rollback de identidades creadas en esa ejecución.
4. Matrículas auditadas y conjuntos dependientes: \`apply-staged-identity-local.mjs <batch-uuid>\`.

El provisionador Auth sigue separado: no crea membresías, roles ni relaciones. La aprobación institucional ocurre en el ejecutor siguiente y requiere un actor real con \`memberships.manage\`.

### Matrículas

La RPC \`edunexa_local_import_apply_enrollments\`:
- resuelve alumno y división en la institución del lote;
- verifica permiso \`students.manage\` del actor activo;
- respeta ciclo lectivo, fecha de alta, capacidad y las reglas de matrícula ya existentes;
- crea \`enrollments\` y \`enrollment_events\` en la misma transacción;
- no reemplaza ni transfiere una matrícula activa;
- considera idempotente la matrícula que ya existe en la división correcta;
- deja diferidos los ciclos cerrados, fechas futuras, divisiones ambiguas y matrículas activas en otra división.

Una fecha futura (por ejemplo, comienzo de un ciclo lectivo todavía no iniciado) no se fuerza: queda diferida hasta que la regla de dominio permita matricular.

### Membresías, tutores, vínculos y asignaciones

La RPC \`edunexa_local_import_apply_identity_dataset\` procesa cada conjunto de manera separada:
- \`personal_institucional\`: resuelve el UUID Auth previamente registrado, crea/recupera la membresía activa y asigna únicamente roles permitidos (\`teacher\`, \`prefect\`, \`director\`, \`administrative\`).
- \`tutores\`: resuelve Auth, crea/recupera membresía \`guardian\` y el registro \`guardians\` con notificaciones desactivadas.
- \`vinculos_tutor_alumno\`: exige mappings previos de alumno y tutor; crea \`student_guardians\` y no altera un vínculo existente con permisos distintos.
- \`asignaciones_personal_propuesta\`: exige membership activo, rol coincidente y destinos académicos resueltos; no asigna a una persona a una estructura de otra institución.

Las filas sin Auth, actor, rol, alumno, tutor, división o materia resueltos quedan diferidas o fallidas con códigos de error. Las asignaciones resuelven `course_code`, división por su clave externa compuesta y materia-curso por `course_code + subject_code`; no buscan destinos por sufijos ambiguos del nombre. No se crean invitaciones ni se envían correos.

### Variables y comandos

Variables comunes:
- \`EDUNEXA_LOCAL_IMPORT_ENABLED=true\`
- \`EDUNEXA_LOCAL_SUPABASE_URL=http://127.0.0.1:54321\`
- \`EDUNEXA_LOCAL_SUPABASE_SERVICE_ROLE_KEY=<clave local>\`
- \`EDUNEXA_LOCAL_IMPORT_INSTITUTION_ID=<UUID local>\`
- \`EDUNEXA_LOCAL_IMPORT_BATCH_ID=<UUID del lote>\`
- \`EDUNEXA_LOCAL_IMPORT_ACTOR_MEMBERSHIP_ID=<UUID de membresía real y activa>\`

Provisionamiento Auth (requiere aprobación separada para ejecutar \`--execute\`):
\`node scripts/provision-synthetic-auth-local.mjs paquete.zip --execute\`

Aplicación de matrículas, membresías y relaciones:
\`node scripts/apply-staged-identity-local.mjs <batch-uuid>\`

Este comando no crea identidades Auth. El actor debe tener los permisos enumerados arriba y el operador debe proporcionar un motivo explícito de aprobación (12-500 caracteres), que queda registrado en auditoría e historial de matrículas. El proceso reintenta una vez las filas diferidas después de procesar todos los conjuntos. No reintenta automáticamente filas fallidas. El flag `--retry-failed` habilita un pase separado y auditable por el actor institucional ya validado.

### Límites de seguridad

- Las RPC exigen \`service_role\` y \`edunexa.local_import_guard=enabled\`.
- El script exige URL loopback exacta antes de construir el cliente.
- Auth, membresías, matrículas y relaciones permanecen en fases separadas y recuperables.
- Ningún componente del panel Superadministrador cambia su estado \`readOnly\`.
- No se habilita el importador del Administrador ni se cambia su panel.
- Las migraciones permanecen sin aplicar y no se ejecutó ninguna escritura local o remota.


## Contrato CSV v1.1

El contrato completo de encabezados obligatorios/opcionales, claves y dependencias está en `docs/security/EDUNEXA-LOCAL-IMPORT-CSV-CONTRACT-v1.1.md`. El ejecutor local y el provisionador Auth consumen `scripts/lib/institutional-import-contract.mjs`, que refleja los `required` de la UI y preflight existentes. Se valida el ZIP completo antes del primer RPC; Auth vuelve a comprobar que el hash del archivo coincida con el lote staged. `personas_resumen.csv` es solo referencia y no crea entidades.


## Integridad P0 del staging

### Corrección del ejecutor y recuperación (2026-12-16)

El ejecutor ahora construye explícitamente los 14 arrays de filas validadas, ejecuta el preflight antes de cualquier RPC de escritura y calcula SHA-256 del ZIP y de cada CSV a partir de sus bytes originales. El manifiesto incluye dataset, filename exacto, hash y conteo por CSV. Si el lote determinista ya está `staged`, el ejecutor solo consulta progreso/confirma el cierre idempotente y no intenta insertar filas; si el lote está en otro estado no reabre ni altera el lote. Los lotes `staging` pueden reanudarse por las claves idempotentes.

La migración `20261216210000_edunexa_local_import_p0_integration_fixes.sql` refuerza la correspondencia exacta de nombres y restringe inserciones a estado `staging`. Sigue siendo una migración versionada, **no aplicada**. No se ejecutó el ejecutor ni se hicieron pruebas.



Antes de la primera RPC de escritura, el ejecutor valida referencias entre los 14 datasets y calcula el manifiesto completo. El manifiesto distingue `contract_version=1.1` de `executor_version=1.0.0` e incluye SHA-256 del ZIP y de cada CSV, conteos por archivo y total. La RPC de registro del manifiesto es idempotente y solo admite lotes en estado `staging`; el cierre coteja los 14 conteos con las filas recibidas. Una vez `staged`, el contenido fuente queda inmutable. Los ejecutores posteriores pueden actualizar el estado de procesamiento de filas, pero no el payload ni su clave de origen.


## Cierre de aplicación del lote

La migración versionada `20261216220000_edunexa_local_import_apply_finalization.sql` agrega `edunexa_local_import_finalize_apply(batch_id)`. El lote solo puede pasar a `completed` cuando todas las filas aplicables de los 13 datasets operativos están en estado `applied`, no quedan filas `pending`, `deferred` o `failed`, y los conteos siguen coincidiendo con el manifiesto. `personas_resumen` es referencia-only: debe permanecer `pending` y se informa aparte, sin contarse como aplicada. La finalización es idempotente. La migración está versionada, no aplicada; no se ejecutaron scripts ni pruebas.

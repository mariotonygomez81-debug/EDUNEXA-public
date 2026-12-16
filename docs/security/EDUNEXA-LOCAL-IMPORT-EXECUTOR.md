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

Los lotes usan un cursor por ID para reanudar sin repetir filas ya aplicadas. Las filas diferidas se reintentan una vez al final del proceso. No ejecutar con credenciales o URL de Supabase alojado.

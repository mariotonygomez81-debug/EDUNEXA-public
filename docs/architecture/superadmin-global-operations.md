# Operaciones globales del Superadministrador EDUNEXA

## Estado de implementación

Se incorporó en `feature/EDUNEXA-MODELES` un primer backend de control global con contratos SQL, rutas de servidor, aprobación de dos personas para cambios de privilegio, bitácora append-only y generación de planes mediante Groq.

**El SQL es una migración versionada en el repositorio y no fue aplicado al proyecto Supabase alojado.** No se modificaron el proyecto Supabase ni los servicios o secretos de Render. La ejecución del flujo Auth de Superadministradores requiere `SUPABASE_SECRET_KEY` (o `SUPABASE_SERVICE_ROLE_KEY`) configurada exclusivamente en el servidor. No se habilita desde el navegador.

## Límites de autoridad

- Superadministrador: autorización global independiente de membresías institucionales. El backend valida la señal confiable actual `auth.users.raw_app_meta_data.platform_role = "superadmin"`; nunca usa `user_metadata`.
- Administrador institucional: autoridad limitada a una membresía activa de un colegio y a los permisos de esa membresía. No puede listar ni modificar otras instituciones ni elevarse a Superadministrador.
- Las rutas de plataforma autentican con `auth.getUser()`, verifican el claim de aplicación y exigen origen same-origin en operaciones de escritura.
- Las funciones privilegiadas se ejecutan en PostgreSQL con `SECURITY DEFINER`, `search_path = ''` y validación independiente del actor. Los clientes autenticados no tienen acceso directo a las tablas privadas.

## Operaciones incorporadas en el contrato del backend

1. **Instituciones:** inventario global paginado, creación en estado `pending`, activación/suspensión con transición permitida y control optimista por `updated_at`.
2. **Administradores institucionales:** asignación de un usuario Auth existente y envío de invitaciones por correo para cuentas nuevas. La invitación crea una membresía `invited` con rol `institution_admin`; el acceso no se activa hasta que un administrador institucional la aprueba. La operación es idempotente y auditada; si falla la asignación tras crear la identidad Auth, el servidor intenta compensar eliminando la cuenta recién creada. También se admite revocación con motivo, bloqueo de autorrevocación y protección del último administrador.
3. **Superadministradores:** solicitud de alta/revocación del claim `app_metadata.platform_role`, aprobación por una segunda persona y ejecución servidor-servidor mediante Supabase Auth Admin. Se registra intención, inicio y resultado; se intenta reversión si falla la finalización de auditoría.
4. **Acceso delegado:** solicitud limitada a una institución, motivo obligatorio, expiración máxima de 30 minutos y aprobación de otro Superadministrador. Es un permiso temporal de soporte, no una suplantación de identidad ni una sesión de administrador institucional; todavía no se conecta a las acciones de los módulos.
5. **Clonación:** crea una institución destino en estado `pending` y un trabajo en cola con modo `configuration_only`. No copia alumnos, tutores, legajos, calificaciones, asistencia, mensajes ni otros datos personales. El trabajador que copie la configuración aún no está desplegado; la operación permanece en cola.
6. **Auditoría:** eventos append-only, sin UPDATE/DELETE para roles de aplicación, con actor, acción, objetivo, institución, motivo, request ID, resultado y metadatos reducidos. Lecturas de inventario y auditoría también generan trazabilidad.
7. **Copiloto EDUNEXA:** genera planes estructurados exclusivamente con Groq. Se filtran instrucciones y resultados con patrones de secretos o datos personales y se requiere aprobación independiente. El ejecutor vigente se limita a inspección del repositorio EDUNEXA y despacho de CI en `feature/EDUNEXA-MODELES`. No crea ramas ni PR y no consulta ni modifica Supabase alojado o Render.

## Consola de gobierno y límites de ejecución

- La consola incluye paneles operativos para el registro de Superadministradores, solicitudes de privilegios, cola de clonaciones, delegaciones, planes Groq y bitácora global.
- `GET /superadmins/requests` utiliza `platform_list_superadmin_change_requests`, una RPC `SECURITY DEFINER` que vuelve a validar `app_metadata.platform_role` y audita cada lectura. Solo devuelve metadatos mínimos de las cuentas involucradas.
- El panel de privilegios permite solicitar alta/revocación, aprobación por un segundo actor y ejecución servidor-servidor. El backend sigue bloqueando autoaprobación y revocación del último Superadministrador.
- Las tarjetas sin una ruta o panel operativo se identifican como **No habilitado**; no se presentan como capacidades disponibles.
- La ejecución del Copiloto valida el plan completo antes de cualquier llamada externa. Solo admite `github.review_repository` y `github.run_ci`; rechaza planes que incluyan PR, Supabase o Render antes de iniciar acciones.

## Rutas de servidor

Base: `/api/platform`.

- `GET /institutions`, `POST /institutions`
- `PATCH /institutions/:id`, `PATCH /institutions/:id/status`
- `POST /institutions/:id/administrators`, `POST /institutions/:id/administrators/invite`, `DELETE /institutions/:id/administrators/:membershipId`
- `POST /institutions/:id/administrators/invite` utiliza `platform_invite_institution_admin` para crear una membresía pendiente con rol global de administrador institucional, idempotencia y auditoría; el correo se envía desde el servidor mediante Supabase Auth Admin.
- `POST /delegations`, `POST /delegations/:id/approve`, `POST /delegations/:id/revoke`
- `POST /clones`
- `GET /superadmins`, `GET /superadmins/requests`, `GET /institutions/:id/administrators`\n- `POST /superadmins/requests`, `POST /superadmins/requests/:id/approve`, `POST /superadmins/requests/:id/execute`
- `GET /audit`
- `POST /copilot/plans`, `POST /copilot/plans/:id/approve`

Las escrituras requieren `Origin` same-origin. Las operaciones idempotentes de instituciones y membresías requieren `Idempotency-Key`. Los motivos administrativos deben tener al menos 12 caracteres.

## Controles de auditoría y transacciones

- El cambio de institución, estado y membresías, así como su evento de auditoría, ocurre dentro de la misma transacción SQL.
- El registro de auditoría es append-only mediante trigger y permisos; el esquema privado no se expone al cliente.
- Los cambios de Superadministrador usan un flujo tipo saga porque Supabase Auth Admin es una API externa: se registra la solicitud, se aprueba por un segundo actor, se registra el inicio, se modifica Auth y se registra el resultado. Si falla el cierre de auditoría se intenta restaurar el `app_metadata` anterior.
- La revocación del último administrador institucional y del último Superadministrador se bloquea. Los cambios globales se serializan con advisory lock.
- Las consultas no devuelven secretos ni información académica de alumnos.

## Pruebas añadidas

- Verificación estática de autorización, allowlist Groq, rutas y controles de auditoría.
- Suite PostgreSQL aislada en CI que crea identidades e instituciones sintéticas y prueba: denegación sin claim, rechazo de `user_metadata`, idempotencia, transiciones, último administrador, aprobación independiente, expiración de delegación, clonación sin datos personales, flujo de privilegio y append-only.
- La suite se ejecuta contra un PostgreSQL efímero de GitHub Actions; no se conecta a Supabase ni a Render.

## Funciones deliberadamente no habilitadas

- La delegación aún no modifica el contexto operativo de las rutas de los siete módulos institucionales. No es impersonación.
- La clonación solo crea el trabajo aislado en cola; falta el worker que replique una lista blanca de configuración.
- La invitación por correo requiere `EDUNEXA_APP_URL` y una clave Auth Admin configuradas exclusivamente en el servidor. La cuenta y membresía se crean pendientes; no se activa el acceso por confirmar el correo.
- El Copiloto no crea ramas ni PR, no aplica migraciones, no consulta ni modifica Supabase alojado, no consulta ni modifica Render y no despliega servicios. Su ejecución se limita a inspección de repositorio y CI en la rama autorizada, después de aprobación independiente.
- La migración no fue aplicada y no se ha probado todavía contra el esquema real alojado. No afirmar disponibilidad productiva hasta completar CI, revisión SQL y despliegue autorizado.

## Criterio para habilitación productiva

Cada función se habilitará por separado después de que la migración supere CI y revisión, se valide contra una copia aislada del esquema real, se pruebe rollback, se complete la integración del trabajador de clonación y del acceso delegado, y se configure el secreto de Auth Admin de forma segura. Las operaciones de GitHub, Supabase y Render requerirán conectores con acciones allowlisted y aprobación explícita antes de cada ejecución.


## Segunda etapa: trabajador, contexto delegado y ejecución de planes aprobados

La migración adicional `20261125193000_superadmin_execution_layer.sql` agrega la segunda etapa. Está versionada en GitHub y **no fue aplicada** a Supabase alojado.

### Trabajador de clonación configuration-only

- Endpoint interno: `POST /api/platform/worker/clones`.
- Requiere `Authorization: Bearer <EDUNEXA_PLATFORM_WORKER_SECRET>` y una clave administrativa de Supabase configurada únicamente en el servidor (`SUPABASE_SECRET_KEY` o `SUPABASE_SERVICE_ROLE_KEY`).
- La reclamación usa `FOR UPDATE SKIP LOCKED`, lease de 30–600 segundos, contador de intentos y máximo de tres intentos. Un lease agotado se marca fallido y queda auditado.
- Las solicitudes de clonación y de acceso delegado requieren `Idempotency-Key`; los reintentos con la misma clave y el mismo payload devuelven el resultado original, y una clave reutilizada con otro payload se rechaza.
- Cada clonación queda en `pending_approval`; el solicitante no puede aprobarla. Un segundo Superadministrador debe aprobarla antes de que el trabajador pueda reclamar el trabajo.
- La copia está limitada a `private.platform_institution_clone_config` y a las categorías `branding`, `academic_calendar`, `grading_scales`, `timetable_templates`, `notification_templates` y `module_settings`.
- Un validador recursivo rechaza claves o valores que parezcan datos de alumnos, tutores, personas, contactos, credenciales o datos académicos personales. La copia de configuración y el cierre del trabajo ocurren en una transacción SQL.
- **Límite pendiente:** los ajustes institucionales existentes todavía no están sincronizados automáticamente con el registro privado de configuración clonable. El trabajador ya procesa ese registro seguro; falta conectar cada pantalla/API de configuración institucional a su escritura validada. Si no hay categorías registradas, el trabajo termina sin copiar configuración y no copia datos personales.
- El endpoint está implementado, pero no se configuró un cron ni un servicio trabajador en Render. Su ejecución requiere invocación autenticada desde un programador autorizado.

### Contexto de acceso delegado

- El espacio institucional resuelve una delegación vigente tanto por ID como por slug, consultando el claim confiable de `app_metadata` en PostgreSQL.
- Solo el Superadministrador solicitante puede abrir el contexto aprobado por un segundo Superadministrador; se comprueba vencimiento, institución activa y revocación.
- La interfaz presenta un espacio de soporte de solo lectura, sin crear membresías, suplantar usuarios ni exponer datos de alumnos, tutores o expedientes.
- **Límite de seguridad deliberado:** esta etapa integra el contexto en la entrada del espacio institucional, pero no concede acceso delegado a los datos ni a las operaciones de los siete módulos. Los endpoints y políticas RLS de cada módulo siguen aplicando sus permisos normales. No se usa una clave de servicio para eludir esas políticas.

### Adaptadores de planes Groq

- Endpoint: `POST /api/platform/copilot/plans/:id/execute`.
- La base de datos reclama el plan una sola vez y exige que ejecute el Superadministrador que lo aprobó, distinto del solicitante. La aprobación independiente funciona como segunda autorización para todas las acciones.
- GitHub queda fijado al repositorio EDUNEXA. Permite inspección, dispatch del workflow CI en `feature/EDUNEXA-MODELES` y creación de PR en borrador únicamente desde ramas `feature/EDUNEXA-*` hacia `feature/EDUNEXA-MODELES`; no puede apuntar a `main`. Si falla la finalización de auditoría, intenta cerrar los PR en borrador creados.
- Supabase utiliza exclusivamente el endpoint Management API `database/query/read-only` con consultas SQL fijas de catálogo para inspeccionar esquema/RLS. No aplica migraciones ni ejecuta SQL arbitrario.
- Render inspecciona servicios permitidos por `EDUNEXA_RENDER_SERVICE_IDS`, consulta logs y genera un plan de despliegue; no inicia ni modifica despliegues.
- Variables opcionales/de servidor: `GITHUB_TOKEN`, `EDUNEXA_CI_WORKFLOW_ID`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `RENDER_API_KEY`, `RENDER_OWNER_ID`, `EDUNEXA_RENDER_SERVICE_IDS`. Ninguna se configura ni se modifica desde este cambio.
- Las acciones externas se ejecutan en una saga: claim y auditoría inicial en PostgreSQL, operación externa, cierre auditado y compensación de PR cuando corresponde. Un plan que incluya una operación no habilitada se rechaza completo.

### Validación y límites operativos

- La suite sintética ahora aplica ambas migraciones a PostgreSQL efímero y prueba idempotencia de clonación, reclamación de trabajo, copia de configuración permitida, no copia de membresías, contexto delegado, ejecución por el segundo aprobador y bloqueo de reejecución.
- Los adaptadores de Supabase y Render son de solo lectura. No se aplicaron migraciones alojadas, no se cambió ningún servicio de Render, no se añadieron secretos y no se desplegó el worker.
- El runtime de esta sesión no tiene Supabase CLI instalado; por eso la nueva migración se añadió directamente al repositorio siguiendo el formato de migraciones y queda pendiente de validación con CLI/local Supabase antes de cualquier aplicación.
- El acceso delegado a los módulos y la sincronización de configuración real para clonación continúan siendo tareas separadas antes de considerar esta función productiva.


## Alcance delegado por módulo y sincronización de configuración

- Cada delegación nueva requiere una lista explícita de módulos (docentes, preceptor, alumnos, tutor, directivos, administrativos, administrador), motivo y vencimiento máximo de 30 minutos. Las delegaciones antiguas sin alcance explícito se revocan durante la migración.
- El RPC platform_read_delegated_module valida en cada consulta la identidad global confiable, la solicitud del actor, la segunda aprobación, el vencimiento, el estado activo de la institución y el módulo permitido. Devuelve únicamente instantáneas de configuración no personal; no otorga SELECT sobre tablas de alumnos, tutores, notas, asistencia, mensajes ni membresías. Cada lectura genera auditoría.
- Los cambios en ciclos lectivos, períodos, escalas y estructura académica sincronizan instantáneas no personales en private.platform_institution_clone_config. La clonación configuration-only copia las categorías permitidas y materializa en la institución destino escalas, niveles, cursos, materias, relaciones curso-materia, ciclos, períodos y divisiones, remapeando sus identificadores. No copia sedes/direcciones, membresías, personal, matrículas, alumnos, tutores, notas, asistencias, mensajes ni expedientes. La materialización ocurre en la misma transacción que marca el trabajo completado; ante error se revierte y el trabajo se reencola para recuperación.
- La consola Superadministrador incorpora formularios de solicitud, aprobaciones independientes, ejecución de un trabajo de clonación ya aprobado y cola de planes Groq con aprobación/ejecución. Los secretos administrativos se leen únicamente en rutas del servidor.
- Supabase alojado y Render siguen en lectura/planificación: esta migración no se aplica a servicios alojados ni autoriza despliegues o cambios de esquema remotos.


## Registro privado de configuración y límites de clonación

La migración sincroniza al registro privado los valores que existen actualmente en el modelo institucional:

- `institution_profile`: `institutions.locale` y `institutions.timezone`.
- `academic_calendar`: ciclos lectivos y períodos.
- `grading_scales`: escalas y niveles.
- `academic_structure`: niveles educativos, cursos, sedes (nombre/código/sede principal), divisiones, materias y relaciones curso-materia.

Las sedes contienen también domicilio y teléfono, pero esos campos se excluyen deliberadamente del snapshot y de la materialización. Las divisiones conservan su relación con una sede mediante un mapa de IDs nuevos dentro del tenant destino.

La revisión de las migraciones existentes no encontró una tabla general `institution_settings` ni tablas de plantillas institucionales compartidas que puedan copiarse con seguridad. Las claves `branding`, `timetable_templates`, `notification_templates` y `module_settings` siguen siendo categorías reservadas del registro, no se declaran como sincronizadas desde una tabla de origen inexistente. Las preferencias docentes de aula y las preferencias de notificaciones están vinculadas a membresías/personas y quedan fuera de la clonación.

La política de lectura delegada de Administrador incluye `institution_profile`; los demás módulos conservan sus categorías explícitas. La guía de pruebas manuales está en `docs/testing/superadmin-integral-validation.md`.


## Conciliación de operaciones privilegiadas

La consola incorpora una vista transversal en `PlatformOperationsPanel` que trabaja únicamente con los registros que ya devuelven los contratos existentes:

- `GET /api/platform/clones` → `platform_list_clone_jobs`.
- `GET /api/platform/delegations` → `platform_list_delegations`.
- `GET /api/platform/copilot/plans` → listado existente de planes.

Permite combinar búsqueda textual, institución (cuando el registro tiene alcance institucional) y estado exacto registrado. Los resultados filtran también las listas de detalle ya existentes; no hacen consultas adicionales ni simulan un total histórico.

La conciliación destaca tres situaciones derivadas de campos reales:
- clonaciones `running` cuyo `lease_expires_at` ya venció y cuyo `attempt_count` es menor que tres;
- clonaciones con estado persistido `failed`, incluyendo el código de error cuando existe;
- planes del Copiloto con estado persistido `failed`.

La recuperación de un lease elegible reutiliza exclusivamente `POST /api/platform/clones/execute-next`, que llama al RPC de trabajador `platform_claim_clone_job` y `platform_finish_clone_job`. La operación reclama el siguiente trabajo elegible de la cola, no un ID elegido desde la interfaz. No se permite reiniciar clonaciones agotadas ni reejecutar planes fallidos porque no existe un contrato de reinicio/reejecución disponible para esos casos.

La pantalla declara que su cobertura corresponde a los registros cargados por las consultas actuales. Un resultado vacío no demuestra que no existan operaciones fuera de la ventana del backend. No se agregan estados, eventos, endpoints, RPCs, mecanismos de compensación ni acciones de recuperación ficticias.


## Importador masivo de usuarios

El panel de Superadministrador consume el contrato existente de la Edge Function `manage-institution-users` mediante rutas autenticadas de la API:

- `GET /api/platform/user-import/roles?institution=<slug>`: devuelve los perfiles configurados para la institución seleccionada.
- `POST /api/platform/user-import/validate`: valida entre 1 y 20 filas, perfil, subperfil de Directivos cuando corresponde, correos repetidos en el archivo, cuentas Auth ya existentes y cupo horario. La validación registra cada fila con `platform_user_import_validation_audit`; las direcciones se guardan como hash en los metadatos de auditoría.
- `POST /api/platform/user-import/invite`: procesa una invitación individual con `Idempotency-Key`, crea la identidad Auth y la membresía `invited`, asigna el perfil y registra solicitud/resultado con `platform_user_import_claim` y `platform_user_import_complete`. La aprobación institucional sigue siendo necesaria para activar el acceso.
- El historial consulta los eventos append-only de validación, solicitud y resultado mediante las rutas de auditoría existentes.

**Corrección de enrutamiento:** las operaciones de validación e invitación se encuentran en el handler HTTP `POST`; la consulta de perfiles permanece en `GET`. Las mutaciones requieren autenticación Superadministrador y protección same-origin de la ruta.

El CSV admite `email,first_name,last_name` o `email,nombre,apellido`, con campos entrecomillados. La vista previa rechaza encabezados duplicados, filas con cantidad de columnas distinta al encabezado y lotes mayores de 20 filas antes de llamar al servidor. La validación servidor sigue siendo la autoridad: el cliente no decide si una cuenta existe, si el perfil está configurado o si queda cupo horario.

El envío procesa únicamente filas devueltas como `ready`, secuencialmente, con una clave idempotente por fila. Los resultados `sent` y `error` se muestran por fila; el estado `sent` representa invitación enviada y membresía pendiente, no usuario habilitado. Las fallas y resultados confirmados se registran por el contrato de auditoría; si una llamada no devuelve confirmación, el operador debe consultar el historial antes de repetirla.

La pantalla no promete atomicidad para el archivo completo: cada invitación es una operación individual. Los fallos de una fila no revierten invitaciones anteriores. No se agregan roles, estados, tablas ni endpoints de importación nuevos.


## Centro de Gestión de Identidades Globales: alcance contractual

El panel de responsables institucionales consume `GET /api/platform/institutions/:institutionId/administrators` y las operaciones versionadas de asignación, invitación, edición de nombre institucional, suspensión/reactivación y revocación. El listado procede de `platform_list_institution_admins`; sus escrituras delegan en RPC con autorización Superadmin, motivo, control optimista de versión, idempotencia y auditoría append-only. Las invitaciones crean una cuenta Auth y una membresía institucional pendiente; la aprobación de esa membresía sigue correspondiendo a un administrador activo de la misma institución.

La consulta de identidades administradoras ahora incorpora búsqueda local por nombre, correo, UUID de usuario e ID de membresía, filtro por los estados devueltos por el contrato y exportación CSV de los registros visibles/cargados. El CSV no representa identidades fuera de la institución seleccionada ni páginas que el backend no haya devuelto.

El importador masivo utiliza el flujo existente `manage-institution-users` para invitaciones por perfil y registra validación, solicitud y resultado. El Centro de Seguridad consulta por separado `platform_list_superadmins` y `platform_list_superadmin_change_requests` para las identidades con privilegio global y su flujo de solicitudes de alta/revocación.

**Límite funcional comprobado en el código fuente:** no existe actualmente un RPC/API global que liste todas las membresías y perfiles ordinarios de todas las instituciones para su administración centralizada, ni una operación global de edición de perfil Auth/perfil público. El Edge Function `manage-institution-users` lista y modifica membresías dentro de una institución y exige los permisos institucionales correspondientes; no se debe reutilizarlo como bypass global. Por eso, el panel global no presenta ni simula una lista universal de docentes, preceptores, alumnos, tutores, directivos y administrativos. Para completar ese alcance se necesita un contrato backend versionado con paginación, filtros, aislamiento por institución y auditoría transaccional; no se agregó un endpoint o estado improvisado en esta etapa.

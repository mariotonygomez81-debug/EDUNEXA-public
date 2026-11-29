# EDUNEXA — Diseño técnico de backups, recuperación y configuración global

**Estado:** primera etapa de contratos de backend y panel versionada en el repositorio; proveedor/worker aún no habilitados  
**Ámbito:** Centro de Superadministración  
**Rama de referencia:** `feature/EDUNEXA-MODELES`  
**Restricción de esta etapa:** documentación únicamente. No ejecutar migraciones, no cambiar Supabase ni Render, no desplegar servicios.

## 1. Objetivo y límites

Definir una solución implementable y auditable para:

1. Copias de seguridad recuperables de la plataforma y de cada institución.
2. Restauración controlada, con aprobación independiente y destino aislado.
3. Configuración global persistente, separada de la configuración institucional.
4. Registro de todas las operaciones privilegiadas en la auditoría append-only existente.

Este documento no declara que esas capacidades estén disponibles hoy. Los nombres de tablas, funciones y rutas descritos como **propuestos** son contratos futuros, no objetos existentes.

## 2. Contratos existentes verificados en el repositorio

### 2.1 Control global y seguridad

La migración `20261125190000_superadmin_global_control_plane.sql` establece:

- `private.platform_audit_events`: bitácora global append-only, con protección contra UPDATE/DELETE.
- `private.platform_delegations`: delegaciones acotadas por institución.
- `private.platform_clone_jobs`: trabajos de clonación limitados a `configuration_only`.
- `private.platform_superadmin_change_requests`: solicitudes de cambios privilegiados.
- `private.platform_idempotency`: protección frente a reintentos duplicados.
- `private.require_platform_superadmin()`: validación de `auth.users.raw_app_meta_data.platform_role = 'superadmin'`.
- `private.platform_audit_append(...)`: escritura auditada.
- `private.platform_idempotency_claim(...)` y `private.platform_idempotency_complete(...)`.

Las tablas privadas revocan acceso directo a `public`, `anon` y `authenticated`; las operaciones deben exponerse mediante funciones servidor autorizadas, no mediante acceso directo desde el navegador.

### 2.2 Aprobación y ejecución

La migración `20261125193000_superadmin_execution_layer.sql` aporta:

- Estados de trabajos de clonación: `pending_approval`, `queued`, `running`, `completed`, `failed`, `cancelled`.
- Aprobación independiente antes de encolar una clonación.
- Verificación de que quien aprueba no sea quien solicitó.
- Trabajador autenticado mediante `private.platform_require_worker()`.
- Registro de inicio, resultado y fallos en la auditoría.

Este flujo sirve como patrón de diseño, pero **no es un sistema de backups** ni permite restaurar la base de datos.

### 2.3 Configuración existente

La migración `20261125200000_superadmin_module_scoped_support_and_config_sync.sql` y la capa de ejecución contienen:

- `private.platform_institution_clone_config`: configuración asociada a una institución, destinada a clonación.
- `private.platform_refresh_institution_clone_config(...)`: sincronización de perfil institucional, calendario académico, escalas y estructura académica.
- Validación de JSON seguro antes de materializar la configuración.
- Categorías de configuración institucional y políticas de acceso delegado por módulo.

Esta tabla **no es** un almacén global de parámetros de EDUNEXA. No debe reutilizarse mezclando configuración global con datos de una institución.

### 2.4 Auditoría

La migración `20261126200000_superadmin_audit_and_admin_lifecycle.sql` expone:

- `public.platform_list_audit_events(...)`: listado paginado y filtrable, exige Superadministrador y registra la consulta.
- `public.platform_get_audit_event(p_event_id uuid)`: detalle de evento, también auditado.
- El modelo conserva actor, institución, acción, resultado, motivo, solicitud y metadatos.

Los nuevos procesos deben emitir eventos a través de la función privada de auditoría existente. No crear una segunda bitácora paralela.

## 3. Backups: diseño requerido

### 3.1 Alcance de las copias

Se requieren dos clases claramente separadas:

- **Backup completo de plataforma:** base de datos completa, esquema, datos, roles/privilegios necesarios para recuperación y manifiesto de versión. Nunca incluir secretos de despliegue, claves privadas ni tokens de proveedores.
- **Backup por institución:** solo cuando se pueda demostrar que las relaciones, referencias y dependencias están completamente delimitadas por `institution_id`. Si una tabla global o compartida no admite aislamiento fiable, el sistema debe rechazar la copia parcial y exigir backup completo.

Los snapshots académicos de boletines no sustituyen ninguna de estas copias.

### 3.2 Requisitos del almacenamiento

El proveedor de almacenamiento todavía no está elegido ni configurado. Antes de activar el servicio deben aprobarse:

- Destino privado, independiente del almacenamiento primario.
- Cifrado en tránsito y cifrado en reposo; claves fuera de la base de datos respaldada.
- Versionado o inmutabilidad contra borrado/modificación no autorizados.
- Retención configurable y política de expiración.
- Separación de credenciales de escritura, lectura y restauración.
- Verificación de integridad mediante checksum criptográfico.
- Límite de tamaño, cuota y alerta de capacidad.
- Política de residencia y eliminación de datos.
- Costos compatibles con la decisión institucional de no contratar planes pagos sin autorización.

No se deben subir dumps a Git, al repositorio de código, a artefactos públicos de CI ni a buckets públicos.

### 3.3 Modelo de datos propuesto (NO EXISTE)

Crear en una futura migración, después de elegir proveedor y política:

**`private.platform_backup_jobs`** — cola y ciclo de vida de trabajos:
- `id` UUID.
- `scope` con valores cerrados `platform` o `institution`.
- `institution_id` nullable; obligatorio para scope institucional y nulo para scope plataforma.
- `requested_by`, `approved_by`, `approved_at`.
- `status` con estados explícitos: `pending_approval`, `queued`, `running`, `completed`, `failed`, `cancelled`.
- `reason`, `request_id`, `idempotency_key`.
- `created_at`, `started_at`, `finished_at`.
- `failure_code` y mensaje saneado; nunca secretos.
- `retention_until`.

**`private.platform_backup_artifacts`** — manifiesto de copias terminadas:
- `id`, `job_id`, `scope`, `institution_id`.
- Identificador opaco del objeto remoto; nunca URL pública.
- `storage_provider`, `storage_namespace` y versión del objeto.
- `checksum_sha256`, tamaño, formato y versión de esquema.
- `created_at`, `verified_at`, `retention_until`.
- `encryption_key_reference` (referencia a gestor de claves, no la clave).

**`private.platform_restore_jobs`** — restauraciones:
- `id`, `backup_artifact_id`, `target_kind` y destino aislado.
- `requested_by`, `approved_by`, `approved_at`.
- `status`: `pending_approval`, `preflight`, `queued`, `running`, `completed`, `failed`, `cancelled`.
- `preflight_report` saneado, motivo, request ID e idempotencia.
- Tiempos de ejecución y resultado.

Los nombres y columnas anteriores son una propuesta de diseño; no se deben consultar ni usar desde la aplicación hasta que exista una migración aplicada y un contrato servidor desplegado.

### 3.4 Flujo de backup

1. Superadministrador selecciona alcance, institución si corresponde, tipo y motivo.
2. El servidor valida rol global desde metadata confiable, existencia y estado de institución, alcance permitido y motivo.
3. Se crea solicitud idempotente en estado `pending_approval`; se escribe evento de auditoría.
4. Un segundo Superadministrador revisa alcance, destino, política de retención y volumen estimado. No puede aprobar su propia solicitud.
5. Tras aprobación, el trabajo pasa a `queued`.
6. Un worker con identidad propia reclama el trabajo con lease y registra inicio.
7. El worker produce el dump, cifra, calcula checksum y carga al almacenamiento privado.
8. Verifica que el objeto se puede leer y que el checksum coincide.
9. Solo entonces registra artefacto y marca el trabajo `completed`.
10. Un fallo deja código saneado, estado `failed` y evento de auditoría. Nunca se muestra éxito antes de confirmar la verificación.

### 3.5 Flujo de restauración

1. Seleccionar un artefacto verificado; mostrar fecha, alcance, institución, versión de esquema, tamaño y checksum.
2. Ejecutar preflight sin modificar el destino: comprobar integridad, compatibilidad, disponibilidad, alcance y dependencias.
3. Requerir motivo y aprobación de un segundo Superadministrador.
4. Restaurar únicamente en un entorno aislado o destino nuevo. La restauración destructiva sobre producción queda fuera del primer alcance.
5. Verificar integridad y consistencia en el destino aislado.
6. Generar informe de recuperación y dejarlo disponible para revisión.
7. La promoción o sustitución de producción requiere una solicitud separada, ventana de mantenimiento y nueva aprobación independiente.
8. Registrar todos los pasos en `private.platform_audit_events`.

**Regla de seguridad:** no ofrecer un botón “Restaurar producción” hasta implementar bloqueo de escrituras, rollback, comprobación de versión, ventana de mantenimiento, aprobación separada y procedimiento de recuperación ante fallo.

### 3.6 Operación, retención y recuperación

- La política debe definir RPO y RTO aprobados antes de programar frecuencia.
- Ejecutar verificación de integridad después de cada backup.
- Programar simulacros de restauración en destino aislado.
- La retención no debe eliminar el último backup verificado de cada alcance.
- La expiración debe ser un trabajo separado, idempotente y auditado.
- El panel debe distinguir “sin copias”, “en proceso”, “requiere aprobación”, “verificado”, “fallido” y “expirado” solo cuando esos estados existan en el backend.
- No inferir backups externos a partir de disponibilidad de Supabase o Render; el panel solo mostrará datos que entregue el servicio conectado.

## 4. Configuración global persistente

### 4.1 Separación de ámbitos

Mantener tres ámbitos distintos:

1. **Global EDUNEXA:** políticas y valores por defecto de la plataforma.
2. **Institución:** configuración propia del colegio en `public.institutions` y módulos existentes.
3. **Configuración para clonación:** `private.platform_institution_clone_config`, aislada y limitada a categorías aprobadas.

La configuración global nunca debe sobrescribir silenciosamente una configuración institucional explícita. Resolver valores con precedencia: institución → valor global → default de aplicación.

### 4.2 Modelo propuesto (NO EXISTE)

**`private.platform_global_settings`**:
- `setting_key` como clave única estable.
- `setting_value` JSONB validado por esquema por clave.
- `value_version` para control optimista de concurrencia.
- `updated_by`, `updated_at`.
- `reason`, `request_id`.
- Restricción de que secretos, tokens y claves no se almacenen aquí.

Catálogo de claves iniciales candidatas:
- `defaults.locale`, `defaults.timezone` (valores por defecto, no forzar cambios a instituciones existentes).
- `platform.maintenance_notice` (contenido visible, sin activar modo mantenimiento automáticamente).
- `platform.support_contact`.
- `platform.feature_defaults` (solo flags globales no sensibles; cada flag con esquema y fallback).
- `platform.upload_limits` (límites de aplicación, no cuotas comerciales ni facturación).
- `platform.notification_defaults` (plantillas base, sin reemplazar plantillas institucionales).

No incluir precios, planes comerciales, dominios, secretos o configuración de infraestructura hasta contar con decisiones de producto, contratos y controles específicos.

### 4.3 Contratos servidor propuestos (NO EXISTEN)

- Lectura: función RPC servidor `platform_get_global_settings()`, solo Superadministrador, devuelve claves permitidas y versión; lectura auditada.
- Escritura: función RPC servidor `platform_update_global_setting(...)`, con clave, valor, versión esperada, motivo, request ID e idempotency key.
- Solicitud/aprobación: cambios sensibles crean solicitud pendiente en el mecanismo existente `private.platform_superadmin_change_requests`; aprobación por otro Superadministrador.
- Escritura transaccional: validar esquema y límites, verificar versión esperada, aplicar cambio, incrementar versión y registrar auditoría en una misma transacción.
- Conflicto de versión devuelve conflicto explícito; nunca aplicar “last write wins” silencioso.
- La UI debe consumir únicamente estos contratos una vez implementados; no persistir global settings en localStorage ni en estado de cliente.

### 4.4 Clasificación de cambios

**Cambios ordinarios (pueden actualizarse con motivo y auditoría):**
- Contacto de soporte global.
- Texto de aviso informativo.
- Valores por defecto que no sobrescriben configuraciones institucionales.

**Cambios sensibles (requieren segunda aprobación):**
- Flags que deshabiliten módulos o afecten el acceso.
- Límites globales que puedan bloquear cargas o procesos.
- Parámetros que afecten a todas las instituciones.
- Activación de mantenimiento o cambios de disponibilidad.

**Fuera del alcance inicial:**
- Secretos, credenciales, claves de cifrado y tokens.
- Planes, facturación y cuotas comerciales.
- Dominios y DNS.
- Cambios de infraestructura o despliegues automáticos.

## 5. Contrato de auditoría

Reutilizar `private.platform_audit_append(...)` y `private.platform_audit_events`.

Acciones sugeridas, sujetas a implementación:
- `platform.backup.request`, `platform.backup.approve`, `platform.backup.start`, `platform.backup.verify`, `platform.backup.complete`, `platform.backup.fail`, `platform.backup.expire`.
- `platform.restore.request`, `platform.restore.approve`, `platform.restore.preflight`, `platform.restore.start`, `platform.restore.complete`, `platform.restore.fail`.
- `platform.settings.read`, `platform.settings.update.request`, `platform.settings.update.approve`, `platform.settings.update.apply`, `platform.settings.update.conflict`.

Cada evento debe incluir actor, acción, entidad, alcance, institución cuando corresponda, motivo, request ID, resultado y metadatos saneados. No incluir dumps, valores secretos, tokens, contenido personal masivo ni URLs firmadas.

## 6. Autorización, aislamiento y controles obligatorios

- Validar Superadministrador en cada RPC/endpoint servidor usando `private.require_platform_superadmin()`; ocultar el botón en UI no es autorización.
- No aceptar `platform_role`, actor ID ni institución autorizada desde el cliente como prueba de privilegio.
- Las operaciones institucionales deben validar la relación entre artefacto, job y `institution_id` dentro del servidor.
- Las delegaciones existentes son de lectura y alcance modular; no deben otorgar backup, restauración, configuración global ni aprobación.
- Separar identidad de worker de identidad humana. El worker no debe poder solicitar ni aprobar.
- Usar idempotencia en cada mutación y bloqueo transaccional al reclamar trabajos.
- Rechazar aprobación por el solicitante y preservar protección del último Superadministrador.
- Aplicar límites de frecuencia, tamaño, tiempo de ejecución y número de trabajos concurrentes.
- No permitir que el cliente proporcione paths arbitrarios, SQL, nombres de buckets ni comandos de restauración.
- Los errores visibles deben ser saneados; los detalles técnicos quedan en logs privados.

## 7. Integración con el Centro de Superadministración

### Backups y recuperación
El panel actual `src/components/admin/platform-backups-panel.tsx` es informativo. Debe pasar a mostrar:
- Resumen de último backup verificado por alcance.
- Trabajos pendientes de aprobación y en ejecución.
- Historial paginado de artefactos y trabajos.
- Detalle de integridad, versión, retención y alcance.
- Solicitud de backup y aprobación separadas.
- Preflight y solicitud de restauración aislada.
- Estado de simulacros.

No debe habilitar controles de escritura hasta que existan los contratos servidor y el worker.

### Configuración global
El panel actual `src/components/admin/platform-global-settings-panel.tsx` es informativo. Debe pasar a mostrar:
- Valores globales persistidos y su versión.
- Valor efectivo por clave (global/default), sin exponer secretos.
- Edición con validación por clave y motivo.
- Diferencia entre valor anterior y nuevo.
- Estado de aprobación cuando aplique.
- Historial de cambios y actor.

La UI no debe presentar una clave como editable si no está incluida en el catálogo servidor.

## 8. Secuencia de implementación

1. **Decisiones operativas:** aprobar proveedor/destino de backup, cifrado, retención, RPO/RTO y presupuesto. No desplegar nada antes de esta decisión.
2. **Contratos SQL y RPC:** migración nueva y revisable para jobs, artefactos, restauraciones y settings globales; permisos mínimos, funciones seguras y auditoría.
3. **Worker de backup:** identidad propia, leases, cifrado, verificación, reintentos e idempotencia.
4. **Panel de backup:** lectura real, solicitudes, aprobaciones, preflight y seguimiento.
5. **Panel de configuración:** catálogo validado, lectura/escritura transaccional, versionado y aprobación.
6. **Recuperación aislada:** restauración de prueba y reporte, sin promoción a producción.
7. **Habilitación controlada:** pruebas de autorización, aislamiento institucional, integridad, doble aprobación y recuperación antes de activar en producción.

## 9. Criterios de aceptación

- Ningún usuario que no sea Superadministrador puede consultar o mutar configuración global o backups globales.
- Un Superadministrador no puede aprobar su propia solicitud sensible.
- Una copia solo aparece como verificada cuando el objeto existe, se puede leer y su checksum coincide.
- El panel nunca presenta snapshots de boletines como backups.
- Un backup institucional no contiene filas de otra institución; si no se puede demostrar aislamiento, la operación se rechaza.
- Una restauración de prueba no modifica producción.
- Toda operación tiene idempotencia y auditoría append-only.
- Un conflicto de versión de configuración no sobrescribe cambios concurrentes.
- La configuración institucional explícita prevalece sobre defaults globales.
- La UI no muestra acciones operativas que el backend aún no soporta.

## 10. Decisiones pendientes antes de implementar backend

- Proveedor y ubicación de almacenamiento privado.
- Política de retención y cifrado/gestión de claves.
- Frecuencia, RPO y RTO.
- Si se habilitarán backups institucionales parciales o solo backups completos.
- Política de restauración y responsable de autorizar promoción a producción.
- Catálogo inicial y responsables de cada parámetro global.
- Límites de tamaño y frecuencia compatibles con el presupuesto sin servicios pagos.

**Resultado de esta etapa:** diseño trazable contra los contratos versionados existentes. No se agregaron tablas, RPC, endpoints ni estados a la base; no se cambió Supabase ni Render y no se habilitó ninguna operación destructiva.


## 11. Estado de implementación — primera etapa de Backups y Recuperación

La rama `feature/EDUNEXA-MODELES` contiene ahora una primera capa de contratos, todavía pendiente de aplicar mediante una migración autorizada:

- Migración `20261128223000_superadmin_backups_recovery.sql`: modelos privados para trabajos, artefactos y restauraciones; RLS y revocación de acceso directo; funciones RPC para inventario, solicitud y aprobación de backups, preflight, solicitud y aprobación de restauración.
- Todas las entradas RPC validan `private.require_platform_superadmin()`; las mutaciones usan `private.platform_idempotency_claim/complete` y `private.platform_audit_append`.
- La aprobación de backup exige un segundo Superadministrador. Sin proveedor, almacenamiento ni worker, la aprobación deja el trabajo en `blocked_configuration`, no lo declara ejecutado ni crea artefactos.
- La solicitud de backup parcial por institución se rechaza hasta demostrar el aislamiento de todas las relaciones y dependencias.
- El adaptador `src/lib/platform/backup-storage.ts` define la frontera para almacenamiento privado, verificación y restauración aislada, pero devuelve explícitamente que no existe proveedor configurado.
- El panel `src/components/admin/platform-backups-panel.tsx` consume el inventario persistido, muestra trabajos y artefactos reales, checksum, tamaño, versión y retención; no inventa copias ni política de retención.
- Las rutas servidor están conectadas bajo `/api/platform/backups` y `/api/platform/restores`. El preflight es auditado e idempotente, queda persistido y se vincula en el servidor al Superadministrador y al artefacto; la solicitud de restauración no confía en un informe enviado por el navegador. La aprobación vuelve a comprobar que el artefacto siga verificado y dentro de retención. La restauración admite únicamente `isolated_new_environment`; no existe destino ni acción de restauración de producción.

**Bloqueos deliberados:** no se seleccionó proveedor, bucket, namespace, gestor de claves, cifrado, retención, worker, política RPO/RTO ni presupuesto. Por eso la función `private.platform_backup_storage_ready()` permanece cerrada (`false`), el preflight informa que no está listo y no pueden encolarse restauraciones. No se registraron artefactos ficticios. La tabla de artefactos solo podrá recibir registros desde un worker confiable después de integrar y revisar el adaptador.

**Importante:** el código y la migración están versionados; la migración no fue aplicada. No se consultaron ni modificaron proyectos Supabase o servicios Render, no se desplegó ningún worker y no se ejecutaron builds ni pruebas avanzadas.


## 12. Importación CSV de usuarios por perfil — primera etapa

El panel de Superadministración reutiliza los contratos institucionales existentes y no introduce perfiles ni estados nuevos:

- La institución debe existir y estar activa; se resuelve por su slug desde el selector global.
- Los perfiles se consultan en tiempo real desde `roles`, restringidos al conjunto que ya admite `manage-institution-users`: `institution_admin`, `director`, `administrative`, `teacher`, `prefect`, `student` y `guardian`.
- Para `director`, se conserva el catálogo de subperfiles que ya utiliza el servicio institucional.
- El CSV requiere `email,first_name,last_name`; también admite `nombre,apellido`. El lote está limitado a 20 filas.
- La validación servidor comprueba formato y longitudes, duplicados dentro del archivo, cuentas Auth existentes, perfil configurado y límite horario. La validación no crea usuarios ni membresías.
- La acción de importar reutiliza `manage-institution-users`: crea la invitación Auth y la membresía con el estado existente `invited`, asigna el perfil real y crea el registro `guardians` cuando corresponde. La aprobación institucional existente sigue siendo necesaria para activar el acceso.
- Cada fila tiene su propia clave de idempotencia. La migración `20261128230000_superadmin_user_import_audit.sql` añade RPC internos de auditoría de validación, claim y finalización, restringidos a `service_role` y que verifican la identidad global del actor. Cada fila validada registra `platform.user_import.row.validation`; cada invitación registra solicitud y resultado mediante `private.platform_audit_append`. Se conserva el espejo legado en `audit_logs` para el límite horario del flujo existente.
- El panel consume exclusivamente las rutas servidor `/api/platform/user-import/*`; ya no invoca la función Edge directamente desde el navegador.

**Límites:** no se admiten cuentas Auth existentes, reasignaciones de perfiles ni activaciones automáticas. Si la invitación falla al crear membresía, roles o el registro de tutor, el servicio intenta compensar eliminando los recursos recién creados y registra el resultado fallido. La migración y los cambios de Edge Function están versionados, pero no fueron aplicados ni desplegados en Supabase.


## 13. Historial consultable de importaciones CSV

La trazabilidad consume directamente `public.platform_list_audit_events` y `public.platform_get_audit_event`, definidos en `20261126200000_superadmin_audit_and_admin_lifecycle.sql`. No agrega una tabla, RPC ni endpoint de auditoría paralelo.

- Consulta por separado las acciones existentes `platform.user_import.row.validation`, `platform.user_import.row.request` y `platform.user_import.row.result`.
- Cada acción conserva su propio cursor compuesto `occurred_at + id`; la paginación solo consulta los feeds que todavía tienen más resultados.
- La institución se envía como filtro del RPC. El perfil se envía como `p_search`, que ya busca dentro de `metadata_redacted` y encuentra el `role_key` registrado. Las fechas se aplican sobre los eventos cargados; el límite superior también se traduce al cursor temporal inicial. Si el intervalo requiere más páginas, el usuario las carga de forma explícita.
- El listado del RPC ya devuelve `request_id`, `reason` y `metadata_redacted`; por eso el panel agrupa y muestra resultados sin solicitar detalles redundantes. La agrupación usa únicamente el `request_id` realmente almacenado.
- El CSV exporta exclusivamente los eventos cargados y visibles bajo los filtros actuales. La interfaz informa si quedan páginas disponibles y no presenta ese subconjunto como el total histórico.
- Las lecturas siguen generando la auditoría de consulta que el RPC existente ya registra.

No se aplicó ninguna migración ni se modificó Supabase o Render para esta etapa.


### Resumen por solicitud y navegación de eventos

El historial presenta un resumen por cada `request_id` no vacío que aparece en los eventos ya cargados. Cada resumen calcula por separado las cantidades de eventos `platform.user_import.row.validation`, `platform.user_import.row.request` y `platform.user_import.row.result`, además del total de eventos relacionados cargados. Son conteos de la página acumulada y filtrada en el cliente, no una afirmación de que la solicitud tenga todas sus etapas registradas. Los eventos sin `request_id` se mantienen aislados por ID de evento y nunca se agrupan entre sí.

Al abrir una solicitud se muestra la secuencia cronológica de sus eventos relacionados, según el `request_id` real. Cada evento permite abrir su detalle mediante el endpoint existente `GET /api/platform/audit/:id` (RPC `platform_get_audit_event`). El panel conserva en memoria el detalle ya consultado y comparte promesas de consultas en curso por ID de evento, evitando peticiones duplicadas. Desde el detalle se puede avanzar al evento anterior o siguiente de esa solicitud dentro del conjunto cargado.

Los datos del detalle proceden de `id`, `occurred_at`, `actor_user_id`, `action`, `target_type`, `target_id`, `institution_id`, `reason`, `request_id`, `outcome` y `metadata_redacted`, que son los campos devueltos por el RPC existente. No se infieren filas, estados ni vínculos por hashes, destino o proximidad temporal.


En el contrato actual, el endpoint de validación genera un `request_id` para la vista previa de la lista y el endpoint de invitación genera otro `request_id` por fila invitada. Por eso esos grupos aparecen separados en el historial. No se intenta relacionarlos mediante `email_hash`, número de fila, `target_id` ni proximidad temporal: los hashes no son una clave de relación y el RPC no expone un identificador común de lote para esos eventos.


### Exportación CSV de resúmenes por solicitud

El historial permite exportar los resúmenes visibles en la vista agrupada, sin ejecutar consultas adicionales ni modificar los cursores de los tres feeds. El archivo contiene:

- `request_id` exacto; los eventos sin identificador permanecen como filas individuales y se identifican mediante `evento_individual_sin_request_id`, sin agruparse entre sí.
- Cantidades cargadas de validaciones, solicitudes, resultados y eventos, calculadas sobre el conjunto de eventos visibles y filtrados.
- Primera y última fecha disponible dentro de los eventos cargados de cada grupo.
- Indicador `conteo_parcial_por_paginas_pendientes`, marcado como `si` cuando cualquiera de los feeds todavía informa páginas pendientes.

La exportación incluye exclusivamente los grupos derivados de eventos ya cargados y visibles. No consulta detalles adicionales, no completa páginas automáticamente, no infiere estados ni correlaciona `request_id` distintos. Cuando no quedan páginas pendientes, los conteos siguen describiéndose como limitados a los eventos cargados, no como un total histórico garantizado.

La exportación de resúmenes incorpora además, en cada fila, el contexto de la institución seleccionada usando los campos reales del modelo `PlatformInstitution` (`id`, `display_name`, `legal_name` y `slug`), junto con los filtros vigentes: clave y nombre del perfil, fecha desde y fecha hasta. Para “Todos los perfiles” se registra esa selección explícita; las fechas vacías se representan como “sin límite”. Este contexto es descriptivo: no modifica la selección de eventos, la agrupación ni los contadores. El archivo sigue limitado a los grupos visibles y eventos efectivamente cargados.

La misma exportación CSV incorpora una sección inicial `RESUMEN_GENERAL` antes del detalle por solicitud. Resume los grupos visibles, cuántos corresponden a un `request_id` no vacío, cuántos son eventos individuales sin identificador, el total de eventos visibles cargados y el desglose exacto por las tres acciones de auditoría del contrato. Incluye la identificación institucional y los filtros activos. La advertencia indica si alguno de los feeds mantiene páginas pendientes; todos los totales se calculan únicamente sobre `visibleEvents` y los grupos ya construidos en memoria. La sección `DETALLE_POR_SOLICITUD` conserva una fila por grupo y no duplica los eventos individuales de la exportación de eventos.

La exportación también agrega la sección `COBERTURA_DE_EVENTOS` entre el resumen general y el detalle. Para cada acción real del contrato (`platform.user_import.row.validation`, `platform.user_import.row.request` y `platform.user_import.row.result`) muestra su cantidad exacta en `visibleEvents` y marca su presencia como presente o ausente dentro de esa muestra. La sección aclara que la ausencia no es un error ni permite inferir etapas o estados, e informa si hay páginas pendientes. No consulta datos adicionales ni modifica las filas de detalle.


### Metodología y alcance de la exportación CSV

La exportación de resúmenes incluye la sección `METODOLOGIA_EXPORTACION`, que describe el alcance y los límites de interpretación del archivo:

- **Alcance:** se consideran únicamente los eventos ya cargados y visibles con los filtros actuales; exportar no carga páginas ni solicita detalles adicionales.
- **Agrupación:** los eventos cuyo `request_id` no es vacío se agrupan solo por igualdad exacta de ese identificador. No se correlacionan identificadores distintos.
- **Eventos sin identificador:** cada evento sin `request_id` conserva su propio grupo, identificado por el ID real del evento; nunca se agrupan entre sí.
- **Límite de la relación:** compartir un `request_id` es el criterio técnico de agrupación disponible, pero no demuestra causalidad, completitud ni que exista una secuencia de etapas.
- **Filtros:** la institución y el perfil reflejan la selección aplicada a la consulta. El rango de fechas se aplica sobre los eventos cargados antes de construir los resúmenes.
- **Paginación:** validaciones, solicitudes y resultados se consultan mediante feeds con cursores independientes. Si cualquiera conserva páginas pendientes, los conteos y la cobertura deben interpretarse como parciales.
- **Ausencias:** que una acción no aparezca en la muestra solo significa que no está presente entre los eventos visibles cargados; no indica error ni permite inferir estados o etapas faltantes.
- **Exportación de eventos:** el CSV de eventos individuales sigue siendo independiente; la sección metodológica no agrega filas de eventos ni altera los resúmenes.

Esta sección es explicativa y no modifica la selección, la agrupación, los conteos ni el detalle exportado.


### Versión del formato y glosario CSV

La exportación de resúmenes identifica su estructura con la fila `VERSION_FORMATO_CSV,1.0.0`, antes de `RESUMEN_GENERAL`. Esta versión identifica el esquema de secciones y columnas del CSV de resúmenes; no representa una versión de los datos, de la auditoría ni de los contratos servidor.

La sección `GLOSARIO_COLUMNAS` usa tres columnas (`seccion`, `columna`, `descripcion`) y documenta los campos exportados de:

- `RESUMEN_GENERAL`: institución, filtros, grupos, eventos, desglose por acciones y advertencias de paginación.
- `COBERTURA_DE_EVENTOS`: tipo, acción auditada, cantidad, presencia en la muestra y advertencias.
- `METODOLOGIA_EXPORTACION`: alcance, agrupación, eventos sin identificador, filtros, paginación e interpretación de ausencias.
- `DETALLE_POR_SOLICITUD`: contexto institucional y de filtros, identificadores, cantidades por acción, total de eventos, fechas e indicador de paginación.

Las descripciones corresponden a los nombres y cálculos efectivamente usados por el exportador. El glosario no introduce campos de auditoría ni modifica valores. La versión y el glosario se agregan solo al CSV de resúmenes; el CSV de eventos individuales conserva su encabezado y sus filas sin cambios. La exportación sigue utilizando exclusivamente los eventos cargados y visibles, sin consultas adicionales ni cambios en caché, navegación o cursores.


### Manifiesto de exportación CSV de resúmenes

El CSV de resúmenes incorpora la sección inicial `MANIFIESTO_EXPORTACION`, generada en el navegador al momento de descargar el archivo. Registra:

- Fecha y hora de generación en formato ISO 8601 UTC (`fecha_hora_generacion_utc`).
- Versión del formato de resúmenes (`version_formato_csv`, actualmente `1.0.0`).
- Identificación institucional disponible en el modelo seleccionado: ID, nombre visible, razón social y slug.
- Filtros efectivos del panel: clave y nombre del perfil, fecha desde y fecha hasta.
- Cantidad de eventos cargados y visibles incluidos en el archivo.
- Alcance explícito: solo eventos ya cargados y visibles en el cliente al momento de exportar, sin completar páginas ni consultar detalles adicionales.
- Indicador de páginas pendientes en cualquiera de los feeds independientes y una advertencia acorde.

Cuando hay páginas pendientes, el manifiesto identifica la exportación como parcial. Cuando no las hay, aclara que el archivo sigue limitado a la muestra cargada y no garantiza representar el historial completo. La sección no modifica los conteos ni las filas de `DETALLE_POR_SOLICITUD`.

El glosario `GLOSARIO_COLUMNAS` documenta las columnas del manifiesto. La sección se agrega únicamente al CSV de resúmenes: permanecen sin cambios `RESUMEN_GENERAL`, `COBERTURA_DE_EVENTOS`, `METODOLOGIA_EXPORTACION`, `GLOSARIO_COLUMNAS` y `DETALLE_POR_SOLICITUD` en su contenido previo, así como la exportación de eventos individuales. No se realizan consultas adicionales ni se alteran filtros, caché, navegación o cursores.


### Configuración global — consola de cambios y aprobaciones

El panel de configuración global presenta el valor persistido de cada clave del catálogo cuando existe. Si una clave todavía no tiene fila persistida, la interfaz lo indica explícitamente y no precarga `false` ni un objeto vacío como si fueran valores efectivos. Los valores predeterminados de la aplicación no se infieren desde el cliente.

La sección de solicitudes muestra todos los estados devueltos por `platform_list_global_setting_requests` (hasta el límite de 100 que establece el contrato), no únicamente los pendientes. Cada solicitud expone los datos disponibles en ese RPC: clave, valor solicitado, versión esperada, solicitante, aprobador, estado, motivo, request ID y fechas de creación/aprobación. La acción de aprobar solo aparece para solicitudes con estado `pending`.

La vista distingue solicitudes pendientes, aplicadas, en conflicto y otros estados efectivamente devueltos. No reconstruye valores anteriores ni atribuye aprobaciones cuando el contrato no los informa. Los cambios sensibles siguen requiriendo una segunda identidad Superadministradora y el servidor vuelve a comprobar la versión esperada antes de aplicar.

La lectura y escritura siguen usando las rutas servidor existentes y los RPC versionados en `20261128210000_superadmin_global_settings.sql`. La migración permanece sin aplicar y esta etapa no modifica Supabase ni Render.

### Gestión de administradores institucionales y Superadministradores

La gestión de administradores institucionales utiliza los contratos existentes de listado, asignación de usuario Auth existente, invitación por correo, edición del nombre institucional, suspensión/reactivación y revocación. El alcance de estas operaciones es una membresía concreta dentro de una institución concreta; no modifica el rol global de la cuenta. La invitación por correo deja la membresía pendiente de aprobación institucional. Las mutaciones existentes exigen motivo, versión cuando corresponde, clave de idempotencia y registro append-only. Los RPC de estado y revocación serializan las transiciones por institución y rechazan la suspensión o revocación del último administrador activo.

El gobierno de Superadministradores conserva una separación independiente: las solicitudes grant/revoke solo apuntan a usuarios que ya existen en Auth, no crean cuentas ni envían invitaciones. La aprobación requiere un segundo Superadministrador distinto del solicitante y del usuario objetivo. La ejecución se reclama mediante una transición bloqueada de `approved` a `executing`; el backend comprueba nuevamente que no se revoque el último Superadministrador. La ejecución externa de Auth registra su resultado final en la solicitud y en auditoría. No se ofrece un flujo de invitación por correo para Superadministradores porque no existe un contrato versionado para esa operación.

La migración `20261129120000_superadmin_change_request_idempotency.sql` agrega idempotencia persistente a la creación de solicitudes grant/revoke y a su aprobación mediante el helper privado existente `platform_idempotency_claim/complete`. La repetición de la misma clave y el mismo payload devuelve el resultado original; reutilizar la clave con otro payload se rechaza. La ejecución mantiene su protección de transición única bajo bloqueo transaccional y no debe repetirse después de que la solicitud pase a `executing`.

La pantalla de gobierno expone solicitante, aprobador, ejecutor, fechas de aprobación y finalización, estado y código de fallo cuando el contrato los devuelve. La auditoría global sigue consultando los eventos y detalles redactados a través de los RPC existentes.

Esta migración y los cambios de rutas/componentes son código versionado en `feature/EDUNEXA-MODELES`; no se aplicaron migraciones ni se modificaron proyectos alojados de Supabase o Render.

### Accesos delegados — ciclo y límites efectivos

El contrato vigente de delegación está definido por `platform_delegations` y los RPC de `20261125190000_superadmin_global_control_plane.sql` y `20261125200000_superadmin_module_scoped_support_and_config_sync.sql`. La solicitud requiere institución activa, motivo, vencimiento máximo de 30 minutos y uno o más módulos de la lista permitida. La aprobación exige un Superadministrador distinto del solicitante; el backend rechaza solicitudes vencidas y el acceso se resuelve ligado al Superadministrador solicitante, a la institución y a una aprobación independiente.

El permiso es exclusivamente de lectura de configuración no personal. `platform_read_delegated_module` valida en cada consulta que el registro esté activo, aprobado por otra identidad, no vencido, que la institución siga activa y que el módulo esté dentro de `module_scope`. Luego limita las categorías de configuración permitidas para cada módulo y registra cada lectura en auditoría. No se crea membresía institucional, no se suplanta a otro usuario y no se concede acceso a expedientes académicos/personales ni permisos de escritura.

La lista global conserva los estados almacenados `pending`, `active` y `revoked`; presenta `expired` cuando una autorización todavía almacenada como activa ya superó `expires_at`. Esa etiqueta es derivada en la consulta y no implica una actualización automática de la fila. La proyección de historial muestra solicitante, aprobador, motivo, alcance, institución, creación, aprobación, vencimiento y revocación, según los campos ya persistidos.

La migración `20261129130000_superadmin_delegation_lifecycle_idempotency.sql` incorpora wrappers idempotentes para aprobar y revocar delegaciones, y amplía la proyección de listado con fechas de aprobación y revocación. Las rutas exigen `Idempotency-Key` para ambas acciones. El panel conserva la misma clave ante reintentos con idénticos datos y la elimina solo después de una respuesta exitosa.

El espacio de soporte delegado limpia los datos consultados y bloquea nuevas consultas al alcanzar el vencimiento. Además, comprueba el vencimiento al recibir una respuesta para evitar mostrar datos de una consulta que haya finalizado después de expirar el acceso. La autorización definitiva sigue siendo la validación del servidor en cada lectura.

Los cambios quedan versionados en `feature/EDUNEXA-MODELES`. La nueva migración no fue aplicada a Supabase y no se realizaron cambios en Render.

### Copiloto EDUNEXA — planes Groq, aprobación y ejecución acotada

El Copiloto utiliza exclusivamente el endpoint Groq configurado en servidor (GROQ_API_KEY y el modelo configurado para plataforma/informes). La instrucción se trata como contenido no confiable y se rechazan patrones de credenciales y datos personales antes de enviarla. La respuesta debe ser JSON válido y se valida contra la allowlist de ejecución antes de persistirla.

El alcance ejecutable vigente está deliberadamente limitado a dos acciones de GitHub en el repositorio mariotonygomez81-debug/EDUNEXA-public y la rama fija feature/EDUNEXA-MODELES:

- review_repository: lectura de metadatos del repositorio.
- run_ci: despacho de un workflow GitHub sobre la rama autorizada.

El adaptador valida el plan completo antes de realizar llamadas externas. Rechaza cualquier sistema o acción fuera de esa allowlist. No crea ramas, PR, commits, ni modifica archivos. No consulta ni modifica Supabase alojado, no aplica migraciones, no llama a Render y no despliega. El despacho CI no es reversible; la interfaz pide confirmación explícita antes de ejecutarlo y el resultado se conserva como evidencia.

El ciclo persistido utiliza la tabla existente private.platform_ai_change_plans y los estados ya definidos: pending, approved, executing, executed, failed y rejected. La aprobación exige una identidad Superadministradora distinta del solicitante. La reclamación de ejecución vuelve a comprobar que quien ejecuta sea el aprobador independiente y cambia el estado bajo bloqueo transaccional; una segunda ejecución no puede reclamar el mismo plan aprobado.

La migración 20261129150000_superadmin_copilot_plan_lifecycle.sql completa el RPC de listado que ya consume la ruta GET, devolviendo plan completo, solicitante, aprobador, fechas y resumen de ejecución, con lectura auditada. Incorpora wrappers idempotentes para creación y aprobación. Los reintentos de creación se identifican por actor, clave y la instrucción original; una nueva respuesta de Groq no sustituye el plan ya persistido para esa clave. La aprobación conserva su resultado ante reintentos. La ejecución externa no usa una clave de idempotencia que pudiera reproducir un efecto externo: se protege mediante la transición única de approved a executing.

La interfaz muestra el plan íntegro antes de aprobar: resumen, riesgo, recursos declarados, cada paso y sus parámetros, requisito de segunda aprobación, reversión declarada, solicitante, aprobador y fechas. Después de la ejecución muestra las acciones y referencias que devolvió el adaptador. Los recursos afectados y el procedimiento de reversión son declaraciones del plan generado, no garantías del sistema; la única evidencia de ejecución es el resultado registrado por el adaptador y la auditoría.

La migración y los cambios de API/interfaz están versionados en feature/EDUNEXA-MODELES. La migración no fue aplicada a Supabase. No se ejecutaron builds, pruebas, workflows ni despliegues; no hubo cambios en Supabase ni Render.

La consulta del Copiloto conserva el límite contractual previo de 30 planes más recientes; el reemplazo versionado agrega el resumen de ejecución sin ampliar el volumen ni cambiar el orden del historial. La clave idempotente de creación se vincula a la instrucción original, de modo que una nueva respuesta no determinista de Groq durante un reintento devuelve el plan ya persistido.

### Clonación aislada de instituciones — vista previa, aprobación y recuperación

El flujo usa los contratos existentes `platform_clone_jobs`, `platform_institution_clone_config`, `platform_request_clone_idempotent`, `platform_approve_clone_job`, `platform_claim_clone_job` y `platform_finish_clone_job`. La solicitud crea una institución destino en estado `pending` y un trabajo `pending_approval`; una identidad Superadministradora diferente debe aprobarlo antes de pasar a `queued`. La creación y la nueva aprobación usan claves idempotentes vinculadas al actor y a los datos de la operación.

La nueva consulta `platform_preview_clone_configuration` valida que el origen esté activo y que existan los snapshots institucionales seguros. Devuelve solo disponibilidad de categorías y cantidades de ciclos lectivos, períodos, escalas y niveles, niveles educativos, cursos, sedes, divisiones, materias y relaciones curso-materia. No devuelve valores personales ni crea una institución destino. La vista previa es de solo lectura y queda auditada.

El worker reclama trabajos `queued` o `running` cuyo lease venció, con `FOR UPDATE SKIP LOCKED`, lease configurable entre 30 y 600 segundos y máximo de tres intentos. Al vencer el lease, otro worker puede recuperar el trabajo. Si se agotan los intentos, queda `failed` con código de error; no se inventa un mecanismo de reinicio manual que el contrato no ofrece. La finalización exitosa materializa la configuración en la misma transacción mediante el trigger existente. La UI expone intentos, lease, aprobador, fechas, error y resumen persistido; permite disparar el worker cuando hay trabajos en cola o en ejecución para recuperar leases vencidos.

La copia queda limitada a snapshots/categorías allowlisted y estructura institucional: escalas y niveles, ciclos lectivos y períodos, niveles educativos, cursos, sedes, divisiones, materias y relaciones curso-materia. No se copian membresías ni usuarios Auth, alumnos, tutores, matrículas, asistencias, calificaciones, boletines, mensajes, tickets ni archivos personales. El destino permanece pendiente y sin miembros; su activación y asignación de responsables siguen siendo operaciones administrativas separadas.

La migración `20261129170000_superadmin_clone_preview_recovery.sql` agrega vista previa, aprobación idempotente y proyección de historial con intentos, lease, error, aprobación, finalización y estado de origen/destino. La API expone la vista previa sobre el registro de clonación existente y exige `Idempotency-Key` para aprobar. No se agregó un mecanismo de reintento que exceda el máximo de tres intentos ni se cambió la política de estados.

La migración está versionada en `feature/EDUNEXA-MODELES`, no aplicada a Supabase. No se ejecutaron builds, pruebas, workers ni despliegues; no hubo cambios en Supabase ni Render.

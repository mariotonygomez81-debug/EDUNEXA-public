# Centro de Auditoría Global del Superadministrador

## Contratos existentes utilizados

El Centro usa las RPC ya versionadas:

- `public.platform_list_audit_events(p_limit, p_before, p_institution_id, p_before_id, p_action, p_actor_user_id, p_outcome, p_search)`: exige Superadministrador, valida filtros y tamaño de página, registra `platform.audit.read` y devuelve eventos en orden descendente por `occurred_at, id`.
- `public.platform_get_audit_event(p_event_id)`: exige Superadministrador, busca un evento existente, registra `platform.audit.detail.read` y devuelve su metadata redactada.
- `public.platform_list_audit_events_by_membership_v1(p_membership_id, p_limit, p_before, p_before_id, p_request_id)`: exige Superadministrador, valida que la membresía exista y devuelve únicamente eventos con `target_type = 'membership'` y `target_id = p_membership_id::text` (coincidencia exacta). Registra cada consulta como `platform.audit.membership.read`; pagina por `occurred_at, id` y nunca busca coincidencias dentro de metadata.
- API de identidad: `GET /api/platform/identities/memberships/:membershipId/audit`. La interfaz consulta la actividad bajo demanda para cada membresía vinculada a la cuenta Auth y conserva paginación independiente por membresía.
- La cobertura por membresía incluye solo eventos cuyo objetivo estructurado sea exactamente esa membresía. Eventos que mencionen el UUID únicamente dentro de `metadata_redacted`, o que usen otro `target_type`, no se atribuyen. La vista de actividad por actor (`actor_user_id`) permanece separada.
- La fuente es `private.platform_audit_events`; la bitácora permanece append-only. La consulta de un evento no expone metadata sin redactar.

La API existente conserva `GET /api/platform/audit` y `GET /api/platform/audit/:id`. Los filtros combinables soportados son texto libre, institución, acción exacta, actor y resultado (`success`, `rejected`, `started`, `failed`). La paginación usa cursor compuesto con fecha e ID; no se agregaron filtros de fecha ni otros parámetros que la RPC no reconoce.

## Mejoras de interfaz

- La búsqueda aplica una breve espera antes de consultar para evitar una petición por cada tecla.
- La primera página y las siguientes solicitan 31 filas, muestran hasta 30 y utilizan la fila adicional únicamente como indicador de que existe otra página. Esto evita inferir disponibilidad de más resultados cuando la página contiene exactamente 30 y no hay una fila posterior.
- La página siguiente usa el último evento visible como cursor y repite todos los filtros activos. Las filas se agregan sin duplicar IDs.
- El detalle presenta fecha, resultado, acción, actor, objetivo, institución, motivo, ID del evento, correlación y metadata redactada. Abrirlo continúa usando la RPC auditada existente.
- El CSV se genera exclusivamente a partir de los eventos ya cargados en la interfaz. Incluye los campos devueltos por la RPC, incluida `metadata_redacted`; no realiza una consulta adicional ni pretende representar el historial completo.
- Si existen más páginas, la interfaz lo advierte y aclara que el CSV contiene solo los eventos cargados. Para exportar más, el operador debe cargar páginas adicionales antes de exportar.

## Límites y garantías

- No se agrega un total histórico, porque no existe un contrato de conteo en la RPC actual.
- No se presenta la exportación como descarga completa de toda la bitácora.
- Las consultas de lista y detalle siguen generando sus eventos de auditoría mediante las funciones existentes.
- No se modifica ni elimina ningún evento de auditoría.
- No se exponen columnas ni metadata sin redactar.
- No se crean nuevos estados de resultado ni filtros no soportados.

## Alcance de esta entrega

Se modificó la interfaz del Centro en `src/components/admin/platform-governance-panel.tsx`. Las rutas, RPC, tablas y políticas permanecen sin cambios. No se creó ni aplicó una migración. No se ejecutaron builds, pruebas, CI ni verificaciones avanzadas. No hubo cambios en Supabase ni Render.

## Exportación de actividad auditada por identidad

El detalle de identidad incorpora una exportación CSV separada por relación verificable:

- `DETALLE_EVENTOS_ACTOR`: contiene únicamente los eventos efectivamente cargados en la consulta cuyo filtro es `actor_user_id` igual al UUID exacto de la cuenta Auth seleccionada.
- `DETALLE_EVENTOS_POR_MEMBRESIA`: contiene únicamente eventos cargados por las consultas individuales de membresía, con `target_type = 'membership'` y `target_id` igual al `membership_id` exacto correspondiente.
- `COBERTURA_POR_MEMBRESIA`: informa para cada membresía cargada si se consultó su historial, cuántos eventos se cargaron, si quedan páginas y si hubo error de consulta.
- `RESUMEN_GENERAL`: identifica la cuenta, fecha de exportación, cantidades cargadas y advertencias de cobertura parcial.

La exportación no dispara consultas adicionales ni intenta completar páginas automáticamente. Solo serializa los eventos que ya están presentes en el estado de la interfaz. Las membresías relacionadas que aún no se consultaron se informan como no consultadas; las páginas pendientes de membresías o eventos se marcan como cobertura parcial. Los errores de consulta quedan identificados y no se interpretan como ausencia de eventos.

Cada fila conserva la clasificación de origen y los campos de evento devueltos por las consultas, incluida únicamente la metadata redactada. No se agregan eventos por coincidencias en correo, nombres o metadata, ni se mezclan los eventos de actor con los eventos dirigidos a membresías. La exportación no modifica la bitácora ni sustituye las consultas auditadas de lectura.

## Línea de tiempo consolidada del Centro Global de Identidades

El detalle de una identidad presenta una línea de tiempo derivada exclusivamente de los resultados que ya están cargados en sus consultas independientes:

- Origen de actor: eventos cuyo `actor_user_id` coincide exactamente con el `user_id` de la cuenta Auth seleccionada.
- Origen de membresía: para cada membresía cargada, eventos cuyo `target_type` es exactamente `membership` y cuyo `target_id` coincide con el `membership_id` de esa membresía.
- Orden: descendente por `occurred_at`; cuando dos eventos comparten fecha, se utiliza el ID como desempate determinista.
- Duplicados: un mismo `event_id` se presenta una sola vez. Si el evento aparece en más de una consulta autorizada, la fila conserva todas las clasificaciones exactas observadas (actor y/o membresía), sin duplicar el registro.
- Detalle: la acción de apertura reutiliza la consulta de detalle auditada existente y presenta solo metadata redactada.

La línea de tiempo no ejecuta consultas propias, no modifica los cursores y no combina las páginas de los orígenes. Los controles de carga de más eventos siguen siendo independientes para actor y para cada membresía. Cada nueva página cargada actualiza la vista consolidada a partir de los eventos recibidos.

La cobertura se marca como parcial mientras la consulta de actor no esté cargada, tenga error o páginas pendientes; mientras existan membresías relacionadas sin consultar; mientras la lista de membresías tenga páginas pendientes; o cuando alguna consulta de membresía tenga error o páginas pendientes. La advertencia aclara que solo se muestran eventos efectivamente cargados. No se infieren relaciones por correo, nombres, institución ni metadata.

### Filtros locales de la línea de tiempo

La línea de tiempo consolidada permite filtrar en el cliente por:

- Origen: todos, actor Auth o membresía exacta.
- Acción: valores distintos presentes en los eventos actualmente cargados.
- Resultado: valores distintos presentes en los eventos actualmente cargados.

Los selectores se alimentan exclusivamente de la línea de tiempo ya consolidada y deduplicada. Aplicar o limpiar filtros no genera llamadas a la API, no modifica cursores y no altera las consultas auditadas de actor o membresía. La cantidad de coincidencias se calcula sobre los eventos cargados y la advertencia de cobertura parcial permanece visible independientemente de los filtros. Si no hay coincidencias, se informa sin interpretar el resultado como ausencia histórica.

### Exportación CSV de la línea de tiempo consolidada

La línea de tiempo dispone de una exportación CSV local que serializa exactamente la colección visible después de aplicar los filtros activos:

- `filtro_origen`: `all`, `actor` o `membership`, según el selector.
- `filtro_accion` y `filtro_resultado`: valores exactos seleccionados; cuando no hay selección se informa “Sin filtro”.
- `eventos_unicos_cargados` y `eventos_exportados_filtrados`: cantidades distintas para el universo consolidado cargado y el subconjunto exportado.
- Cada evento aparece una sola vez por `event_id`, en el orden cronológico descendente ya establecido por la línea de tiempo.
- Las columnas de clasificación conservan por separado la relación de actor exacta y las relaciones de membresía exactas observadas para ese mismo evento. Los identificadores de membresía se exportan únicamente desde las relaciones ya verificadas por la interfaz.
- `COBERTURA_POR_MEMBRESIA` detalla por membresía si la consulta fue realizada, la cantidad cargada, páginas pendientes y errores.
- `RESUMEN_EXPORTACION` informa la cobertura parcial de actor y membresías, el estado de paginación de la lista de membresías y la advertencia general.

La exportación no realiza consultas, no solicita páginas automáticamente y no interpreta errores o consultas pendientes como ausencia de eventos. Los filtros afectan solo el detalle exportado; los metadatos de cobertura describen las consultas y páginas realmente cargadas, independientemente del filtro. Si no hay coincidencias, el botón queda deshabilitado y no se genera un archivo vacío.

### Vista de cobertura de actividad por identidad

El detalle de identidad muestra el estado de la consulta de actor y de cada consulta de auditoría de membresía, identificada por su `membership_id` exacto. Los estados visibles se derivan de los indicadores ya mantenidos por las consultas de interfaz:

- `No consultada`: no hay un resultado de consulta cargado para ese origen.
- `Consulta en curso`: la petición de ese origen está activa.
- `Error`: la última consulta registró un error, que se muestra sin interpretarlo como ausencia de eventos.
- `Páginas pendientes`: hay una página adicional indicada por el cursor/indicador existente.
- `Cargada`: la consulta terminó y no informa páginas adicionales.

Para actor se muestra el `user_id` exacto, la cantidad de eventos presentes y el indicador de páginas pendientes. Para cada membresía se muestra su `membership_id`, institución asociada en el registro de membresía, cantidad exacta de eventos almacenados en su snapshot y error/paginación si corresponde.

La vista agrega por separado el estado de la lista de membresías relacionadas (carga, error y `has_more`), porque una lista paginada puede no contener todavía todas las membresías. La advertencia de cobertura parcial permanece activa ante consultas no realizadas, en curso, fallidas, con páginas pendientes o ante una lista de membresías incompleta. Los conteos reflejan eventos efectivamente cargados por origen; no se deduce que no existan eventos a partir de una consulta pendiente, fallida o vacía.

No se dispara ninguna consulta desde la vista de cobertura. La señal de carga de membresía se publica desde la petición ya existente; no introduce endpoints, RPC, tablas ni estados de backend.

### Resumen cuantitativo de cobertura por identidad

La vista de cobertura incluye un resumen de cantidades calculadas en memoria a partir de los estados y snapshots ya recibidos:

- **Actor Auth:** cantidad de eventos en el estado de actor y conteo de su única consulta visible por estado (cargada, en curso, no consultada o error), más el indicador independiente de páginas pendientes.
- **Membresías exactas:** suma de filas de eventos presentes en los snapshots de las membresías actualmente listadas y cantidades de consultas por estado. El conteo de páginas pendientes se deriva directamente de `snapshot.hasMore`, independientemente de que la consulta también tenga un error.
- **Lista de membresías relacionadas:** cantidad de membresías efectivamente cargadas, petición en curso, error y `has_more`. La vista no estima cuántas membresías faltan ni presenta la cantidad cargada como total global.
- **Línea de tiempo consolidada:** cantidad de eventos únicos después de deduplicar por `event_id`, como indicador separado.

Los conteos de eventos de actor y de membresías son conteos por origen/consulta. Un mismo evento puede aparecer en más de uno y, por ello, esos valores no se suman ni se presentan como cantidad de eventos únicos. Solo el contador de la línea de tiempo consolidada representa registros deduplicados entre los orígenes efectivamente cargados.

El resumen no realiza llamadas de red, no completa páginas ni deduce eventos o relaciones. Todos los valores se limitan al estado disponible en el cliente y la advertencia de cobertura parcial sigue aplicándose ante consultas no realizadas, en curso, fallidas o paginadas, y ante una lista de membresías incompleta.

### Exportación CSV del resumen cuantitativo de cobertura por identidad

El resumen cuantitativo dispone de una exportación CSV local, generada exclusivamente con el estado que ya mantiene la interfaz. El archivo contiene:

- Estado de la consulta de actor Auth, cantidad de consultas, eventos cargados en ese origen, páginas pendientes y error/detalle de error.
- Cantidad de consultas de membresía por estado, suma de eventos cargados por consulta de membresía, número de consultas con páginas pendientes y errores.
- Cobertura de la lista de membresías: registros cargados, estado observable de consulta/paginación, páginas pendientes y error.
- Cantidad de eventos únicos deduplicados por `event_id` en la línea de tiempo consolidada.
- Una sección de detalle con el `membership_id` exacto, institución, estado, cantidad de eventos cargados en ese origen, indicador de páginas pendientes y error de cada membresía actualmente listada.

Los conteos de actor y membresías son independientes y pueden superponerse si el mismo evento aparece en más de una consulta. El CSV los etiqueta como cantidades por origen y advierte expresamente que no deben sumarse para obtener eventos únicos. El único total único exportado es el de la línea de tiempo consolidada, ya deduplicada por `event_id`.

La exportación no realiza consultas adicionales, no carga páginas, no modifica los filtros ni los estados y no estima registros ausentes. Si el estado de paginación de la lista de membresías todavía no está disponible, el CSV lo identifica como no determinado en lugar de asumir que la lista está completa.

### Historial de exportaciones de cobertura por identidad

La migración `20261129220000_superadmin_identity_coverage_export_audit.sql` incorpora contratos versionados sobre el modelo de auditoría global ya existente, sin crear tablas paralelas ni modificar el mecanismo append-only:

- `public.platform_register_identity_coverage_export_v1(p_identity_user_id, p_scope, p_counts, p_request_id, p_idempotency_key)`: exige Superadministrador mediante `private.require_platform_superadmin()`, limita el alcance a `coverage_summary`, valida un objeto de conteos con claves permitidas y valores enteros no negativos, reclama idempotencia con `private.platform_idempotency_claim`, y registra un evento mediante `private.platform_audit_append`. La identidad se vincula con `target_type = 'auth_user'` y el UUID exacto en `target_id`; el actor se obtiene de la sesión y el evento usa `outcome = 'success'` únicamente para confirmar que el registro fue aceptado. La finalización guarda el resultado idempotente con `private.platform_idempotency_complete`.
- `public.platform_list_identity_coverage_exports_v1(p_identity_user_id, p_limit, p_before, p_before_id, p_request_id)`: exige Superadministrador, consulta únicamente eventos de acción `platform.identity.coverage.export.registered` cuyo `target_type` sea `auth_user` y cuyo `target_id` coincida exactamente con el UUID solicitado. Ordena y pagina por `occurred_at, id`, y registra cada lectura del historial con la misma bitácora append-only.
- API: `POST /api/platform/identities/:userId/coverage-exports` registra el manifiesto y `GET /api/platform/identities/:userId/coverage-exports` consulta el historial paginado. Ambas rutas pasan por la protección global de Superadministrador; la escritura aplica además la validación de origen y la cabecera `Idempotency-Key` existente en la API.
- La metadata redactada conserva el alcance y los conteos cuantitativos exportados. El actor, la identidad objetivo, el resultado y el `request_id` permanecen en columnas estructuradas del evento. No se guardan correo, nombres, filas de eventos, contenido del CSV ni datos personales de membresías dentro del manifiesto.

El manifiesto admite únicamente estos conteos: eventos de actor cargados, consultas de actor, páginas pendientes y errores; consultas de membresía por estado, páginas pendientes, eventos cargados por origen y errores; membresías cargadas, estado de paginación/consulta de la lista; y eventos únicos deduplicados de la línea de tiempo. Los conteos describen el estado ya cargado en el cliente; no se ejecutan consultas adicionales para construirlos.

La interfaz solicita primero el registro al servidor. Solo si recibe una respuesta que coincide con la identidad exacta, acción, alcance, actor, ID del evento y resultado esperado genera la descarga CSV local. Si falla el registro o no se puede validar su confirmación, no inicia la descarga. La respuesta `success` acredita el registro append-only, no que el navegador haya guardado efectivamente el archivo; esta limitación se muestra en el historial. La consulta del historial se realiza por identidad exacta y permite cargar páginas adicionales sin inferir registros.

La interfaz conserva la misma clave de idempotencia cuando reintenta exactamente el mismo manifiesto; si cambian identidad o conteos, genera una clave nueva. El backend evita duplicar eventos ante reintentos del mismo manifiesto y rechaza la reutilización de una clave con contenido distinto, conforme al helper global existente. No se modifican ni eliminan eventos. La migración queda versionada en el repositorio y no se aplica a Supabase automáticamente.

### Detalle individual de exportaciones de cobertura

El detalle individual reutiliza el contrato global existente `public.platform_get_audit_event(p_event_id)` y la ruta `GET /api/platform/audit/:eventId`; no introduce una RPC, tabla ni migración adicional. La RPC exige `private.require_platform_superadmin()`, obtiene el evento por su ID exacto y registra la lectura como `platform.audit.detail.read` mediante `private.platform_audit_append`. Devuelve las columnas estructuradas del evento y `metadata_redacted`.

Cada registro del historial de exportaciones ofrece la acción **Ver detalle completo**. La interfaz consulta el evento por su ID y, antes de mostrarlo como detalle de exportación, exige simultáneamente que el ID devuelto coincida con el solicitado, que la acción sea `platform.identity.coverage.export.registered`, que `target_type = 'auth_user'` y que `target_id` coincida exactamente con el `user_id` de la identidad actualmente seleccionada. No se utiliza correo, nombre ni metadata para establecer esa relación.

El detalle presenta la identidad Auth objetivo exacta, actor, fecha, alcance, formato, conteos registrados, resultado, `request_id`, motivo, institución y metadata redactada. Los conteos se muestran desde la metadata persistida del evento; no se recalculan ni se completan con el estado actual de la interfaz.

La consulta del detalle genera su propio evento de lectura auditada según el contrato existente. El resultado `success` del evento de exportación sigue significando exclusivamente que el manifiesto fue registrado en la bitácora. Ni el historial ni el detalle afirman que el navegador haya guardado el archivo o que la descarga haya finalizado.

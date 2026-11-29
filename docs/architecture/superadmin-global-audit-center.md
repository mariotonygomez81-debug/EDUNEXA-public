# Centro de Auditoría Global del Superadministrador

## Contratos existentes utilizados

El Centro usa las RPC ya versionadas:

- `public.platform_list_audit_events(p_limit, p_before, p_institution_id, p_before_id, p_action, p_actor_user_id, p_outcome, p_search)`: exige Superadministrador, valida filtros y tamaño de página, registra `platform.audit.read` y devuelve eventos en orden descendente por `occurred_at, id`.
- `public.platform_get_audit_event(p_event_id)`: exige Superadministrador, busca un evento existente, registra `platform.audit.detail.read` y devuelve su metadata redactada.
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

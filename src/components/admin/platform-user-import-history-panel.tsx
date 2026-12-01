"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type ImportRole = { key: string; name: string };
type ImportAction = "platform.user_import.row.validation" | "platform.user_import.row.request" | "platform.user_import.row.result";
type FeedKey = "validation" | "request" | "result";
type AuditRow = {
  id: string;
  occurred_at: string;
  actor_user_id: string | null;
  action: ImportAction;
  target_type: string | null;
  target_id: string | null;
  institution_id: string | null;
  reason: string | null;
  request_id: string | null;
  outcome: string;
  metadata_redacted: Record<string, unknown> | unknown[] | null;
};
type AuditDetail = AuditRow;
type Cursor = { occurred_at: string; id: string } | null;
type FeedState = { events: AuditRow[]; cursor: Cursor; hasMore: boolean };
type Feeds = Record<FeedKey, FeedState>;
const actions: Record<FeedKey, ImportAction> = {
  validation: "platform.user_import.row.validation",
  request: "platform.user_import.row.request",
  result: "platform.user_import.row.result",
};
const emptyFeeds = (): Feeds => ({
  validation: { events: [], cursor: null, hasMore: false },
  request: { events: [], cursor: null, hasMore: false },
  result: { events: [], cursor: null, hasMore: false },
});
const csvCell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
const dateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(date);
};
const metadataObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export default function PlatformUserImportHistoryPanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const activeInstitutions = useMemo(() => institutions.filter(item => item.status === "active"), [institutions]);
  const [institutionId, setInstitutionId] = useState(activeInstitutions[0]?.id ?? "");
  const selectedInstitution = activeInstitutions.find(item => item.id === institutionId) ?? null;
  const [roles, setRoles] = useState<ImportRole[]>([]);
  const [roleKey, setRoleKey] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [feeds, setFeeds] = useState<Feeds>(emptyFeeds);
  const [details, setDetails] = useState<Record<string, AuditDetail>>({});
  const detailRequests = useRef<Record<string, Promise<AuditDetail | null>>>({});
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [groupByRequest, setGroupByRequest] = useState(false);
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Reset institution-scoped role filters before loading the next institution.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoles([]);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoleKey("all");
    if (!selectedInstitution) return;
    fetch(`/api/platform/user-import/roles?institution=${encodeURIComponent(selectedInstitution.slug)}`, { cache: "no-store" })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudieron consultar los perfiles.");
        return data;
      })
      .then(data => { if (!cancelled) setRoles(Array.isArray(data.roles) ? data.roles : []); })
      .catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : "No se pudieron consultar los perfiles."); });
    return () => { cancelled = true; };
  }, [institutionId, selectedInstitution?.slug]);

  async function loadHistory(reset: boolean) {
    if (!institutionId || loading || loadingMore) return;
    if (reset) setLoading(true); else setLoadingMore(true);
    setError("");
    setNotice("");
    try {
      const keys: FeedKey[] = ["validation", "request", "result"];
      const activeFeeds = keys.filter(key => reset || feeds[key].hasMore);
      const results = await Promise.all(activeFeeds.map(async key => {
        const cursor = reset ? null : feeds[key].cursor;
        const params = new URLSearchParams({ limit: "50", institutionId, action: actions[key] });
        if (roleKey !== "all") params.set("search", roleKey);
        if (reset && toDate) {
          const upperBound = new Date(new Date(`${toDate}T00:00:00`).getTime() + 86400000);
          params.set("before", upperBound.toISOString());
        }
        if (cursor) {
          params.set("before", cursor.occurred_at);
          params.set("beforeId", cursor.id);
        }
        const response = await fetch(`/api/platform/audit?${params.toString()}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el historial de importaciones.");
        const events = Array.isArray(data.events) ? data.events as AuditRow[] : [];
        return { key, events };
      }));
      setFeeds(current => {
        const next = reset ? emptyFeeds() : { ...current };
        for (const result of results) {
          const previous = next[result.key];
          const merged = new Map(previous.events.map(event => [event.id, event]));
          for (const event of result.events) merged.set(event.id, event);
          const events = Array.from(merged.values()).sort((a,b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
          const lastEvent = result.events[result.events.length - 1];
          next[result.key] = {
            events,
            cursor: lastEvent ? { occurred_at: lastEvent.occurred_at, id: lastEvent.id } : previous.cursor,
            hasMore: result.events.length === 50,
          };
        }
        return next;
      });
      if (reset) {
        setDetails({});
        detailRequests.current = {};
        setExpandedRequestId(null);
        setSelectedEventId(null);
      }
      if (!results.some(result => result.events.length)) setNotice("No se encontraron eventos en esta página para los filtros seleccionados.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Error al consultar el historial.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  async function ensureDetail(eventId: string): Promise<AuditDetail | null> {
    if (details[eventId]) return details[eventId];
    const existingRequest = detailRequests.current[eventId];
    if (existingRequest) return existingRequest;
    const request = (async () => {
      try {
        const response = await fetch(`/api/platform/audit/${encodeURIComponent(eventId)}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.event || typeof data.event !== "object") {
          throw new Error(typeof data.error === "string" ? data.error : "No se pudo recuperar el detalle del evento.");
        }
        const detail = data.event as AuditDetail;
        setDetails(current => ({ ...current, [eventId]: detail }));
        return detail;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "No se pudo recuperar el detalle del evento.");
        return null;
      } finally {
        delete detailRequests.current[eventId];
      }
    })();
    detailRequests.current[eventId] = request;
    return request;
  }

  async function openEventDetail(eventId: string) {
    setSelectedEventId(eventId);
    await ensureDetail(eventId);
  }

  const allEvents = useMemo(() => {
    const merged = new Map<string, AuditRow>();
    for (const key of ["validation", "request", "result"] as const) {
      for (const event of feeds[key].events) merged.set(event.id, event);
    }
    return Array.from(merged.values()).sort((a,b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
  }, [feeds]);
  const visibleEvents = useMemo(() => allEvents.filter(event => {
    const timestamp = new Date(event.occurred_at).getTime();
    if (fromDate && timestamp < new Date(`${fromDate}T00:00:00`).getTime()) return false;
    if (toDate && timestamp > new Date(`${toDate}T23:59:59.999`).getTime()) return false;
    return true;
  }), [allEvents, fromDate, toDate]);
  const hasMore = feeds.validation.hasMore || feeds.request.hasMore || feeds.result.hasMore;
  const grouped = useMemo(() => {
    const groups = new Map<string, AuditRow[]>();
    for (const event of visibleEvents) {
      const key = event.request_id ? `request:${event.request_id}` : `event:${event.id}`;
      groups.set(key, [...(groups.get(key) ?? []), event]);
    }
    return Array.from(groups.entries()).map(([key, events]) => {
      const requestId = events[0]?.request_id ?? null;
      return {
        key,
        requestId,
        events,
        validationCount: events.filter(event => event.action === actions.validation).length,
        requestCount: events.filter(event => event.action === actions.request).length,
        resultCount: events.filter(event => event.action === actions.result).length,
      };
    });
  }, [visibleEvents]);

  function resetForFilterChange() {
    setFeeds(emptyFeeds());
    setDetails({});
    detailRequests.current = {};
    setExpandedRequestId(null);
    setSelectedEventId(null);
    setGroupByRequest(false);
  }

  function exportRequestSummaries() {
    if (!grouped.length) return;
    const selectedRole = roles.find(role => role.key === roleKey) ?? null;
    const institutionContext = selectedInstitution ? [
      selectedInstitution.id,
      selectedInstitution.display_name,
      selectedInstitution.legal_name,
      selectedInstitution.slug,
    ] : ["", "", "", ""];
    const filterContext = [
      roleKey,
      roleKey === "all" ? "Todos los perfiles" : (selectedRole?.name ?? roleKey),
      fromDate || "sin límite",
      toDate || "sin límite",
    ];
    const generatedAtUtc = new Date().toISOString();
    const manifestRows = [
      ["MANIFIESTO_EXPORTACION"],
      ["fecha_hora_generacion_utc", generatedAtUtc],
      ["version_formato_csv", "1.0.0"],
      ["institucion_id", institutionContext[0]],
      ["institucion_nombre", institutionContext[1]],
      ["institucion_razon_social", institutionContext[2]],
      ["institucion_slug", institutionContext[3]],
      ["filtro_perfil_clave", filterContext[0]],
      ["filtro_perfil_nombre", filterContext[1]],
      ["filtro_desde", filterContext[2]],
      ["filtro_hasta", filterContext[3]],
      ["eventos_incluidos_cargados_y_visibles", visibleEvents.length],
      ["alcance_eventos", "Solo eventos ya cargados y visibles en el cliente al momento de generar el archivo; no se solicitan páginas ni detalles adicionales."],
      ["paginas_pendientes_en_algun_feed", hasMore ? "si" : "no"],
      ["advertencia_paginacion_parcial", hasMore
        ? "Exportacion parcial: al menos uno de los feeds conserva paginas pendientes; se incluyen unicamente eventos cargados y visibles."
        : "No se detectan paginas pendientes en los feeds cargados; el archivo sigue limitado a los eventos cargados y visibles y no garantiza el total historico."],
      [],
    ];
    const summaryRows = [
      ...manifestRows,
      ["VERSION_FORMATO_CSV", "1.0.0"],
      ["RESUMEN_GENERAL"],
      ["institucion_id", institutionContext[0]],
      ["institucion_nombre", institutionContext[1]],
      ["institucion_razon_social", institutionContext[2]],
      ["institucion_slug", institutionContext[3]],
      ["filtro_perfil_clave", filterContext[0]],
      ["filtro_perfil_nombre", filterContext[1]],
      ["filtro_desde", filterContext[2]],
      ["filtro_hasta", filterContext[3]],
      ["grupos_visibles_total", grouped.length],
      ["solicitudes_con_request_id_visibles", grouped.filter(group => Boolean(group.requestId)).length],
      ["eventos_individuales_sin_request_id", grouped.filter(group => !group.requestId).length],
      ["eventos_visibles_cargados_total", visibleEvents.length],
      ["validaciones_cargadas", visibleEvents.filter(event => event.action === actions.validation).length],
      ["solicitudes_cargadas", visibleEvents.filter(event => event.action === actions.request).length],
      ["resultados_cargados", visibleEvents.filter(event => event.action === actions.result).length],
      ["paginas_pendientes_en_algun_feed", hasMore ? "si" : "no"],
      ["advertencia_paginacion", hasMore
        ? "Conteos parciales: existen mas paginas pendientes; el archivo incluye solo eventos cargados y visibles."
        : "Conteos limitados a eventos cargados y visibles; no representan necesariamente el total historico."],
      [],
      ["COBERTURA_DE_EVENTOS"],
      ["tipo_evento","accion_auditada","cantidad_en_eventos_visibles_cargados","presencia_en_muestra_cargada","paginas_pendientes_en_algun_feed"],
      ["validaciones", actions.validation, visibleEvents.filter(event => event.action === actions.validation).length,
        visibleEvents.some(event => event.action === actions.validation) ? "presente" : "ausente", hasMore ? "si" : "no"],
      ["solicitudes", actions.request, visibleEvents.filter(event => event.action === actions.request).length,
        visibleEvents.some(event => event.action === actions.request) ? "presente" : "ausente", hasMore ? "si" : "no"],
      ["resultados", actions.result, visibleEvents.filter(event => event.action === actions.result).length,
        visibleEvents.some(event => event.action === actions.result) ? "presente" : "ausente", hasMore ? "si" : "no"],
      ["nota_cobertura", "La presencia o ausencia describe unicamente los eventos cargados y visibles; no indica errores ni permite inferir etapas o estados."],
      ["advertencia_cobertura", hasMore
        ? "Cobertura parcial: existen mas paginas pendientes en al menos un feed."
        : "Cobertura calculada sobre los eventos cargados y visibles; no representa necesariamente el historial completo."],
      [],
      ["METODOLOGIA_EXPORTACION"],
      ["alcance", "El archivo resume unicamente los eventos que ya fueron cargados y que permanecen visibles con los filtros actuales."],
      ["agrupacion_con_request_id", "Los eventos con request_id no vacio se agrupan solo cuando el valor request_id es exactamente igual."],
      ["eventos_sin_request_id", "Cada evento sin request_id se mantiene como grupo individual identificado por su propio ID de evento; no se agrupan entre si."],
      ["limite_de_relacion", "La coincidencia de request_id es el unico criterio de agrupacion; no demuestra causalidad, completitud ni etapas de un proceso."],
      ["filtros_y_fechas", "La institucion y el perfil corresponden a los filtros de consulta; el rango de fechas se aplica a los eventos cargados antes de resumirlos."],
      ["paginacion", "Validaciones, solicitudes y resultados se consultan en feeds con cursores independientes; si algun feed tiene mas paginas, los conteos y la cobertura son parciales."],
      ["interpretacion_de_ausencias", "Una accion ausente solo indica que no aparece en la muestra visible cargada; no representa un error ni permite inferir estados o etapas faltantes."],
      ["exportacion_de_eventos", "La exportacion de eventos individuales es independiente y conserva los eventos visibles sin convertirlos en filas adicionales de este resumen."],
      [],
      ["GLOSARIO_COLUMNAS"],
      ["seccion", "columna", "descripcion"],
      ["MANIFIESTO_EXPORTACION", "fecha_hora_generacion_utc", "Fecha y hora UTC en que se genera el archivo en el navegador."],
      ["MANIFIESTO_EXPORTACION", "version_formato_csv", "Versión del esquema del CSV de resúmenes; no versiona los datos ni los contratos servidor."],
      ["MANIFIESTO_EXPORTACION", "institucion_id", "Identificador de la institución seleccionada, tomado del modelo disponible en el cliente."],
      ["MANIFIESTO_EXPORTACION", "institucion_nombre", "Nombre visible de la institución seleccionada."],
      ["MANIFIESTO_EXPORTACION", "institucion_razon_social", "Razón social disponible para la institución seleccionada."],
      ["MANIFIESTO_EXPORTACION", "institucion_slug", "Slug institucional disponible en el modelo seleccionado."],
      ["MANIFIESTO_EXPORTACION", "filtro_perfil_clave", "Clave del perfil actualmente seleccionado; all representa todos los perfiles."],
      ["MANIFIESTO_EXPORTACION", "filtro_perfil_nombre", "Nombre visible del perfil seleccionado o Todos los perfiles."],
      ["MANIFIESTO_EXPORTACION", "filtro_desde", "Fecha inicial efectiva o sin límite."],
      ["MANIFIESTO_EXPORTACION", "filtro_hasta", "Fecha final efectiva o sin límite."],
      ["MANIFIESTO_EXPORTACION", "eventos_incluidos_cargados_y_visibles", "Cantidad de eventos visibles que se incluyen en el momento de exportar."],
      ["MANIFIESTO_EXPORTACION", "alcance_eventos", "Aclara que solo se incluyen eventos ya cargados y visibles, sin consultas adicionales."],
      ["MANIFIESTO_EXPORTACION", "paginas_pendientes_en_algun_feed", "Indica si alguno de los feeds independientes conserva páginas pendientes."],
      ["MANIFIESTO_EXPORTACION", "advertencia_paginacion_parcial", "Advierte sobre páginas pendientes o sobre el límite de la muestra cargada cuando no quedan páginas."],
      ["RESUMEN_GENERAL", "institucion_id", "Identificador real de la institucion seleccionada."],
      ["RESUMEN_GENERAL", "institucion_nombre", "Nombre visible de la institucion seleccionada."],
      ["RESUMEN_GENERAL", "institucion_razon_social", "Razon social registrada para la institucion."],
      ["RESUMEN_GENERAL", "institucion_slug", "Slug institucional usado por el panel."],
      ["RESUMEN_GENERAL", "filtro_perfil_clave", "Clave del perfil seleccionado; all representa todos los perfiles."],
      ["RESUMEN_GENERAL", "filtro_perfil_nombre", "Nombre visible del perfil o Todos los perfiles."],
      ["RESUMEN_GENERAL", "filtro_desde", "Fecha inicial aplicada; sin limite si no se establecio."],
      ["RESUMEN_GENERAL", "filtro_hasta", "Fecha final aplicada; sin limite si no se establecio."],
      ["RESUMEN_GENERAL", "grupos_visibles_total", "Cantidad de grupos construidos desde los eventos visibles."],
      ["RESUMEN_GENERAL", "solicitudes_con_request_id_visibles", "Grupos cuyo request_id no es vacio."],
      ["RESUMEN_GENERAL", "eventos_individuales_sin_request_id", "Grupos individuales sin request_id, uno por ID de evento."],
      ["RESUMEN_GENERAL", "eventos_visibles_cargados_total", "Cantidad de eventos incluidos en visibleEvents."],
      ["RESUMEN_GENERAL", "validaciones_cargadas", "Eventos visibles cuya accion es platform.user_import.row.validation."],
      ["RESUMEN_GENERAL", "solicitudes_cargadas", "Eventos visibles cuya accion es platform.user_import.row.request."],
      ["RESUMEN_GENERAL", "resultados_cargados", "Eventos visibles cuya accion es platform.user_import.row.result."],
      ["RESUMEN_GENERAL", "paginas_pendientes_en_algun_feed", "Si cuando al menos uno de los tres feeds indica hasMore."],
      ["RESUMEN_GENERAL", "advertencia_paginacion", "Advertencia sobre el alcance limitado o parcial de los conteos."],
      ["COBERTURA_DE_EVENTOS", "tipo_evento", "Etiqueta descriptiva del tipo de accion auditada."],
      ["COBERTURA_DE_EVENTOS", "accion_auditada", "Valor exacto de action en el contrato de auditoria."],
      ["COBERTURA_DE_EVENTOS", "cantidad_en_eventos_visibles_cargados", "Cantidad exacta de esa accion en los eventos visibles cargados."],
      ["COBERTURA_DE_EVENTOS", "presencia_en_muestra_cargada", "Presente o ausente dentro de la muestra; ausente no significa error."],
      ["COBERTURA_DE_EVENTOS", "paginas_pendientes_en_algun_feed", "Si al menos uno de los feeds conserva paginas pendientes."],
      ["COBERTURA_DE_EVENTOS", "nota_cobertura", "Aclara que presencia o ausencia no determina estados ni etapas."],
      ["COBERTURA_DE_EVENTOS", "advertencia_cobertura", "Indica si la cobertura puede ser parcial o solo representa la muestra cargada."],
      ["METODOLOGIA_EXPORTACION", "alcance", "Define que el resumen usa solo eventos cargados y visibles."],
      ["METODOLOGIA_EXPORTACION", "agrupacion_con_request_id", "Explica la agrupacion por igualdad exacta de request_id no vacio."],
      ["METODOLOGIA_EXPORTACION", "eventos_sin_request_id", "Explica la conservacion individual por ID de evento."],
      ["METODOLOGIA_EXPORTACION", "limite_de_relacion", "Aclara que agrupar no prueba causalidad ni completitud."],
      ["METODOLOGIA_EXPORTACION", "filtros_y_fechas", "Describe los filtros institucionales, de perfil y fechas."],
      ["METODOLOGIA_EXPORTACION", "paginacion", "Describe feeds independientes y alcance parcial."],
      ["METODOLOGIA_EXPORTACION", "interpretacion_de_ausencias", "Aclara que una ausencia no es error ni etapa faltante."],
      ["METODOLOGIA_EXPORTACION", "exportacion_de_eventos", "Aclara que el CSV de eventos individuales es independiente."],
      ["DETALLE_POR_SOLICITUD", "institucion_id", "Identificador real de la institucion seleccionada."],
      ["DETALLE_POR_SOLICITUD", "institucion_nombre", "Nombre visible de la institucion."],
      ["DETALLE_POR_SOLICITUD", "institucion_razon_social", "Razon social registrada."],
      ["DETALLE_POR_SOLICITUD", "institucion_slug", "Slug institucional."],
      ["DETALLE_POR_SOLICITUD", "filtro_perfil_clave", "Clave del perfil aplicado."],
      ["DETALLE_POR_SOLICITUD", "filtro_perfil_nombre", "Nombre visible del perfil aplicado."],
      ["DETALLE_POR_SOLICITUD", "filtro_desde", "Fecha inicial del filtro o sin limite."],
      ["DETALLE_POR_SOLICITUD", "filtro_hasta", "Fecha final del filtro o sin limite."],
      ["DETALLE_POR_SOLICITUD", "request_id", "Identificador exacto compartido por los eventos del grupo; vacio para grupos individuales."],
      ["DETALLE_POR_SOLICITUD", "evento_individual_sin_request_id", "ID del evento cuando no existe request_id."],
      ["DETALLE_POR_SOLICITUD", "validaciones_cargadas", "Cantidad de eventos validation del grupo."],
      ["DETALLE_POR_SOLICITUD", "solicitudes_cargadas", "Cantidad de eventos request del grupo."],
      ["DETALLE_POR_SOLICITUD", "resultados_cargados", "Cantidad de eventos result del grupo."],
      ["DETALLE_POR_SOLICITUD", "eventos_cargados", "Cantidad total de eventos visibles incluidos en el grupo."],
      ["DETALLE_POR_SOLICITUD", "primera_fecha_disponible", "Fecha mas antigua disponible dentro del grupo cargado."],
      ["DETALLE_POR_SOLICITUD", "ultima_fecha_disponible", "Fecha mas reciente disponible dentro del grupo cargado."],
      ["DETALLE_POR_SOLICITUD", "conteo_parcial_por_paginas_pendientes", "Si cuando algun feed conserva paginas pendientes; no indica completitud historica."],
      [],
      ["DETALLE_POR_SOLICITUD"],
      ["institucion_id","institucion_nombre","institucion_razon_social","institucion_slug","filtro_perfil_clave","filtro_perfil_nombre","filtro_desde","filtro_hasta","request_id","evento_individual_sin_request_id","validaciones_cargadas","solicitudes_cargadas","resultados_cargados","eventos_cargados","primera_fecha_disponible","ultima_fecha_disponible","conteo_parcial_por_paginas_pendientes"],
    ];
    const rows = [
      ...summaryRows,
      ...grouped.map(group => {
        const chronological = [...group.events].sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime());
        return [
          ...institutionContext,
          ...filterContext,
          group.requestId ?? "",
          group.requestId ? "" : (group.events[0]?.id ?? ""),
          group.validationCount,
          group.requestCount,
          group.resultCount,
          group.events.length,
          chronological[0]?.occurred_at ?? "",
          chronological[chronological.length - 1]?.occurred_at ?? "",
          hasMore ? "si" : "no",
        ];
      }),
    ];
    const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "edunexa-resumen-general-y-solicitudes-importaciones-cargadas.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setNotice(`Exportado resumen general de ${grouped.length} grupos y ${visibleEvents.length} eventos visibles cargados. ${hasMore ? "Los conteos son parciales porque existen más páginas disponibles." : "Los conteos se limitan a los eventos cargados y visibles."}`);
  }

  function exportLoadedEvents() {
    if (!visibleEvents.length) return;
    const rows = [
      ["evento_id","fecha_hora","accion","resultado","institucion_id","solicitud_id","actor_id","destino_id","motivo","metadata"],
      ...visibleEvents.map(event => [
        event.id,event.occurred_at,event.action,event.outcome,event.institution_id,
        event.request_id ?? "",event.actor_user_id,event.target_id,
        event.reason ?? "",JSON.stringify(event.metadata_redacted ?? {}),
      ]),
    ];
    const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "edunexa-historial-importaciones-eventos-cargados.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setNotice(`Exportados ${visibleEvents.length} eventos cargados. ${hasMore ? "Hay más páginas disponibles." : "La exportación no representa un total histórico fuera de lo consultado."}`);
  }

  const selectedGroup = grouped.find(group => group.key === expandedRequestId) ?? null;
  const selectedGroupEventIndex = selectedGroup && selectedEventId
    ? selectedGroup.events.findIndex(event => event.id === selectedEventId)
    : -1;
  const selectedGroupEvent = selectedGroup && selectedGroupEventIndex >= 0
    ? selectedGroup.events[selectedGroupEventIndex]
    : null;

  async function navigateRequestEvent(direction: -1 | 1) {
    if (!selectedGroup || selectedGroupEventIndex < 0) return;
    const nextEvent = selectedGroup.events[selectedGroupEventIndex + direction];
    if (nextEvent) await openEventDetail(nextEvent.id);
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-slate-950/70 p-5">
      <div>
        <p className="text-[11px] font-bold tracking-[0.18em] text-cyan-200">TRAZABILIDAD DE IMPORTACIONES</p>
        <h2 className="mt-1 text-xl font-bold text-white">Historial CSV por institución</h2>
        <p className="mt-1 text-sm text-slate-400">Consulta validaciones, solicitudes y resultados efectivamente registrados en la auditoría append-only.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs text-slate-300">Institución
          <select value={institutionId} onChange={event => { setInstitutionId(event.target.value); resetForFilterChange(); }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white">
            {activeInstitutions.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-300">Perfil
          <select value={roleKey} onChange={event => { setRoleKey(event.target.value); resetForFilterChange(); }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white">
            <option value="all">Todos los perfiles</option>
            {roles.map(role => <option key={role.key} value={role.key}>{role.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-300">Desde
          <input type="date" value={fromDate} max={toDate || undefined} onChange={event => { setFromDate(event.target.value); resetForFilterChange(); }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white"/>
        </label>
        <label className="text-xs text-slate-300">Hasta
          <input type="date" value={toDate} min={fromDate || undefined} onChange={event => { setToDate(event.target.value); resetForFilterChange(); }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white"/>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void loadHistory(true)} disabled={!institutionId || loading || loadingMore} className="rounded-lg border border-cyan-200/20 px-4 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">{loading ? "Consultando…" : "Consultar historial"}</button>
        <button type="button" onClick={() => { setGroupByRequest(true); setExpandedRequestId(null); setSelectedEventId(null); }} disabled={!visibleEvents.length || loading || loadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">Ver resumen por solicitud</button>
        <button type="button" onClick={exportLoadedEvents} disabled={!visibleEvents.length || loading || loadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">Exportar eventos cargados CSV</button>
        {groupByRequest && <button type="button" onClick={exportRequestSummaries} disabled={!grouped.length || loading || loadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">Exportar resúmenes por solicitud CSV</button>}
        {hasMore && <span className="self-center text-xs text-amber-200">Hay más páginas disponibles</span>}
      </div>
      <p className="text-[11px] text-slate-500">Eventos visibles cargados: {visibleEvents.length}. Los cursores de validación, solicitud y resultado son independientes. Los contadores se calculan solo con eventos cargados y filtrados. La validación de una lista y cada invitación generan request_id independientes en el contrato actual; se muestran separados y no se vinculan por hashes ni número de fila.</p>
      {error && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="text-xs text-slate-300">{notice}</p>}

      {groupByRequest ? (
        <div className="space-y-3">
          {grouped.map(group => (
            <article key={group.key} className="rounded-xl border border-white/10 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">{group.requestId ? "Solicitud de importación" : "Evento sin identificador de solicitud"}</p>
                  <code className="mt-1 block break-all text-xs text-cyan-100">{group.requestId ?? "request_id no informado"}</code>
                  <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-300">
                    <span className="rounded-md bg-white/[0.06] px-2 py-1">Validaciones cargadas: {group.validationCount}</span>
                    <span className="rounded-md bg-white/[0.06] px-2 py-1">Solicitudes cargadas: {group.requestCount}</span>
                    <span className="rounded-md bg-white/[0.06] px-2 py-1">Resultados cargados: {group.resultCount}</span>
                    <span className="rounded-md bg-white/[0.06] px-2 py-1">Eventos cargados: {group.events.length}</span>
                  </div>
                </div>
                <button type="button" onClick={() => { setExpandedRequestId(expandedRequestId === group.key ? null : group.key); setSelectedEventId(null); }} className="rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100">
                  {expandedRequestId === group.key ? "Cerrar solicitud" : "Abrir solicitud"}
                </button>
              </div>
              {expandedRequestId === group.key && (
                <div className="mt-4 space-y-3 border-t border-white/10 pt-3">
                  <p className="text-xs text-slate-400">Eventos relacionados encontrados en las páginas cargadas, ordenados por fecha. La relación usa exclusivamente el request_id almacenado.</p>
                  <EventRows events={group.events} details={details} selectedEventId={selectedEventId} onOpenDetail={openEventDetail}/>
                  {selectedGroupEvent && (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-white/10 p-3">
                      <button type="button" onClick={() => void navigateRequestEvent(-1)} disabled={selectedGroupEventIndex <= 0} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white disabled:opacity-40">Evento anterior</button>
                      <span className="text-center text-[11px] text-slate-400">Evento {selectedGroupEventIndex + 1} de {selectedGroup!.events.length} de esta solicitud</span>
                      <button type="button" onClick={() => void navigateRequestEvent(1)} disabled={selectedGroupEventIndex >= selectedGroup!.events.length - 1} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white disabled:opacity-40">Evento siguiente</button>
                    </div>
                  )}
                </div>
              )}
            </article>
          ))}
          {!grouped.length && !loading && <p className="rounded-lg border border-white/10 p-4 text-sm text-slate-400">No hay solicitudes o eventos cargados para estos filtros.</p>}
        </div>
      ) : (
        <div className="space-y-2">
          <EventRows events={visibleEvents} details={details} selectedEventId={selectedEventId} onOpenDetail={openEventDetail}/>
          {!visibleEvents.length && !loading && <p className="rounded-lg border border-white/10 p-4 text-sm text-slate-400">No hay eventos cargados que coincidan con los filtros.</p>}
        </div>
      )}
      {hasMore && <div className="text-center"><button type="button" onClick={() => void loadHistory(false)} disabled={loadingMore || loading} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{loadingMore ? "Cargando…" : "Cargar más eventos por tipo"}</button></div>}
      <p className="text-[11px] text-slate-500">Se muestran y exportan únicamente eventos devueltos por la auditoría. No se generan filas sintéticas ni se infiere un estado cuando falta un evento.</p>
    </section>
  );
}

function EventRows({ events, details, selectedEventId, onOpenDetail }: {
  events: AuditRow[];
  details: Record<string, AuditDetail>;
  selectedEventId: string | null;
  onOpenDetail: (id: string) => Promise<void>;
}) {
  return <div className="space-y-2">
    {events.map(event => {
      const detail = details[event.id];
      const displayEvent = detail ?? event;
      const metadata = metadataObject(displayEvent.metadata_redacted);
      const roleKey = typeof metadata.role_key === "string" ? metadata.role_key : null;
      const rowNumber = typeof metadata.row_number === "number" ? metadata.row_number : null;
      const rowStatus = typeof metadata.status === "string" ? metadata.status : null;
      const selected = selectedEventId === event.id;
      return <article key={event.id} className="rounded-lg border border-white/[0.08] bg-slate-900/60 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-all text-xs font-semibold text-white">{event.action}</p>
            <p className="mt-1 text-xs text-slate-400">{dateLabel(event.occurred_at)} · {event.outcome}</p>
            <p className="mt-1 text-[11px] text-slate-500">{roleKey ? `Perfil: ${roleKey}` : "Perfil no informado en el evento"}{rowNumber !== null ? ` · Fila CSV: ${rowNumber}` : ""}{rowStatus ? ` · Validación: ${rowStatus}` : ""}</p>
          </div>
          <button type="button" onClick={() => void onOpenDetail(event.id)} className="shrink-0 rounded-lg border border-white/10 px-3 py-2 text-xs text-cyan-100">{detail ? "Detalle abierto" : "Ver detalle"}</button>
        </div>
        {selected && detail && (
          <dl className="mt-3 grid gap-2 border-t border-white/10 pt-3 text-xs sm:grid-cols-2">
            <div><dt className="text-slate-500">ID de solicitud</dt><dd className="break-all text-slate-200">{detail.request_id || "No informado en el evento"}</dd></div>
            <div><dt className="text-slate-500">Destino</dt><dd className="break-all text-slate-200">{detail.target_id || "No informado"}</dd></div>
            <div><dt className="text-slate-500">Actor</dt><dd className="break-all text-slate-200">{detail.actor_user_id || "No informado"}</dd></div>
            <div><dt className="text-slate-500">Institución</dt><dd className="break-all text-slate-200">{detail.institution_id || "No informada"}</dd></div>
            {detail.reason && <div className="sm:col-span-2"><dt className="text-slate-500">Motivo / detalle</dt><dd className="whitespace-pre-wrap text-slate-200">{detail.reason}</dd></div>}
            <div className="sm:col-span-2"><dt className="text-slate-500">Metadatos auditados</dt><dd className="mt-1 overflow-x-auto rounded bg-slate-950 p-2 text-slate-300"><pre className="whitespace-pre-wrap break-all">{JSON.stringify(detail.metadata_redacted ?? {}, null, 2)}</pre></dd></div>
          </dl>
        )}
      </article>;
    })}
  </div>;
}

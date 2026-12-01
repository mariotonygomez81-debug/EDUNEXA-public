"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type MembershipRole = { key: string; name: string };
type GlobalMembership = {
  membership_id: string;
  institution_id: string;
  institution_name: string;
  institution_slug: string;
  user_id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  membership_status: string;
  director_subprofile: string | null;
  roles: MembershipRole[];
  created_at: string;
  updated_at: string;
};
type Cursor = { created_at: string; id: string };
type Page = { limit: number; has_more: boolean; next_cursor: Cursor | null };
type AuditEvent = {
  id: string; occurred_at: string; actor_user_id: string | null; action: string;
  target_type: string | null; target_id: string | null; institution_id: string | null;
  reason: string | null; request_id: string | null; outcome: string; metadata_redacted: Record<string, unknown> | null;
};
type AuditEventDetail = AuditEvent;

const dateTime = (value: string | null | undefined) => {
  if (!value) return "No informado";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Fecha no disponible"
    : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(date);
};

const field = (label: string, value: string | null | undefined) => (
  <div key={label} className="min-w-0 rounded-lg border border-white/10 bg-black/10 p-3">
    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
    <dd className="mt-1 break-all text-sm text-slate-100">{value || "No informado"}</dd>
  </div>
);

const csvCell = (value: unknown) => {
  const raw = String(value ?? "");
    const firstCode = raw.charCodeAt(0);
    const safe = [9, 13, 61, 43, 45, 64].includes(firstCode) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
};

const exportLoadedMembershipsCsv = (
  items: GlobalMembership[],
  filters: { institutionId: string; roleKey: string; membershipStatus: string; search: string },
  institutions: PlatformInstitution[],
  hasMore: boolean,
) => {
  if (!items.length) return;
  const institutionLabel = filters.institutionId
    ? institutions.find(item => item.id === filters.institutionId)?.display_name || filters.institutionId
    : "Todas";
  const metadata: unknown[][] = [
    ["seccion", "METADATOS_EXPORTACION"],
    ["alcance", "Solo membresías efectivamente cargadas en esta sesión"],
    ["registros_exportados", String(items.length)],
    ["institucion_filtro", institutionLabel],
    ["institucion_id_filtro", filters.institutionId || "Sin filtro"],
    ["perfil_clave_filtro", filters.roleKey.trim() || "Sin filtro"],
    ["estado_membresia_filtro", filters.membershipStatus.trim() || "Sin filtro"],
    ["busqueda_filtro", filters.search.trim() || "Sin filtro"],
    ["paginacion_parcial", hasMore ? "SI" : "NO"],
    ["advertencia_cobertura", hasMore
      ? "Exportación parcial: existen páginas pendientes; no representa el conjunto completo de coincidencias."
      : "Incluye únicamente los registros cargados; no constituye un total global independiente."],
    [],
    ["seccion", "DETALLE_MEMBRESIAS_CARGADAS"],
  ];
  const headers = [
    "auth_user_id", "auth_email",
    "perfil_personal_first_name", "perfil_personal_last_name", "perfil_personal_display_name",
    "membresia_id", "institucion_id", "institucion_nombre", "institucion_slug",
    "perfiles_claves", "perfiles_nombres", "subperfil_directivos", "estado_membresia",
    "membresia_created_at", "membresia_updated_at",
  ];
  const rows = items.map(item => [
    item.user_id, item.email,
    item.first_name, item.last_name, item.display_name,
    item.membership_id, item.institution_id, item.institution_name, item.institution_slug,
    (item.roles || []).map(role => role.key).join("|"),
    (item.roles || []).map(role => role.name).join("|"),
    item.director_subprofile, item.membership_status, item.created_at, item.updated_at,
  ]);
  const csv = "\uFEFF" + [
    ...metadata.map(row => row.map(csvCell).join(",")),
    headers.map(csvCell).join(","),
    ...rows.map(row => row.map(csvCell).join(",")),
  ].join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "edunexa-identidades-globales-cargadas-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};


type MembershipAuditSnapshot = { events: AuditEvent[]; hasMore: boolean; loaded: boolean; loading: boolean; error: string };

type ConsolidatedTimelineEntry = {
  event: AuditEvent;
  actorRelation: boolean;
  membershipRelations: { membershipId: string; institutionName: string }[];
};

const exportConsolidatedIdentityTimelineCsv = ({
  identity,
  entries,
  loadedUniqueCount,
  filters,
  actorLoaded,
  actorHasMore,
  actorError,
  memberships,
  membershipSnapshots,
  membershipsHasMore,
  membershipsLoading,
  membershipsError,
}: {
  identity: GlobalMembership;
  entries: ConsolidatedTimelineEntry[];
  loadedUniqueCount: number;
  filters: { origin: "all" | "actor" | "membership"; action: string; outcome: string };
  actorLoaded: boolean;
  actorHasMore: boolean;
  actorError: string;
  memberships: GlobalMembership[];
  membershipSnapshots: Record<string, MembershipAuditSnapshot>;
  membershipsHasMore: boolean;
  membershipsLoading: boolean;
  membershipsError: string;
}) => {
  if (!entries.length) return;
  const exportedAt = new Date().toISOString();
  const actorPartial = !actorLoaded || actorHasMore || Boolean(actorError);
  const membershipPartial = membershipsLoading || Boolean(membershipsError) || membershipsHasMore
    || memberships.some(membership => {
      const snapshot = membershipSnapshots[membership.membership_id];
      return !snapshot?.loaded || snapshot.hasMore || Boolean(snapshot.error);
    });
  const coveragePartial = actorPartial || membershipPartial;
  const metadata: unknown[][] = [
    ["seccion", "RESUMEN_EXPORTACION"],
    ["identidad_auth_user_id", identity.user_id],
    ["exportado_en_utc", exportedAt],
    ["alcance", "Solo eventos únicos efectivamente cargados que coinciden con los filtros locales activos"],
    ["eventos_unicos_cargados", loadedUniqueCount],
    ["eventos_exportados_filtrados", entries.length],
    ["filtro_origen", filters.origin],
    ["filtro_accion", filters.action || "Sin filtro"],
    ["filtro_resultado", filters.outcome || "Sin filtro"],
    ["consulta_actor_cargada", actorLoaded ? "SI" : "NO"],
    ["actor_paginas_pendientes", actorHasMore ? "SI" : "NO"],
    ["actor_error", actorError || ""],
    ["cobertura_actor_parcial", actorPartial ? "SI" : "NO"],
    ["membresias_relacionadas_cargadas", memberships.length],
    ["membresias_con_actividad_cargada", memberships.filter(membership => membershipSnapshots[membership.membership_id]?.loaded).length],
    ["membresias_sin_actividad_cargada", memberships.filter(membership => !membershipSnapshots[membership.membership_id]?.loaded).length],
    ["lista_membresias_paginas_pendientes", membershipsHasMore ? "SI" : "NO"],
    ["lista_membresias_cargando", membershipsLoading ? "SI" : "NO"],
    ["error_lista_membresias", membershipsError || ""],
    ["cobertura_membresias_parcial", membershipPartial ? "SI" : "NO"],
    ["cobertura_total_parcial", coveragePartial ? "SI" : "NO"],
    ["advertencia_cobertura", coveragePartial
      ? "Cobertura parcial: el CSV contiene solo los eventos actualmente cargados que coinciden con los filtros; no representa el historial completo."
      : "No hay páginas pendientes o errores conocidos en las consultas disponibles; el CSV sigue limitado a las membresías y páginas consultadas en esta sesión."],
    [],
    ["seccion", "COBERTURA_POR_MEMBRESIA"],
    ["membership_id", "institucion_id", "institucion_nombre", "consulta_realizada", "eventos_cargados", "mas_paginas", "error_consulta"],
    ...memberships.map(membership => {
      const snapshot = membershipSnapshots[membership.membership_id];
      return [
        membership.membership_id,
        membership.institution_id,
        membership.institution_name,
        snapshot?.loaded ? "SI" : snapshot?.error ? "ERROR" : "NO",
        snapshot?.events.length ?? 0,
        snapshot?.hasMore ? "SI" : "NO",
        snapshot?.error || "",
      ];
    }),
    [],
    ["seccion", "DETALLE_LINEA_TIEMPO_CONSOLIDADA"],
    ["event_id", "occurred_at", "origen_actor_exacto", "actor_user_id_consultado",
      "origen_membresia_exacta", "membership_ids_exactos", "instituciones_de_relacion",
      "action", "outcome", "target_type", "target_id", "institution_id", "reason",
      "request_id", "metadata_redacted"],
    ...entries.map(({ event, actorRelation, membershipRelations }) => [
      event.id,
      event.occurred_at,
      actorRelation ? "SI" : "NO",
      actorRelation ? identity.user_id : "",
      membershipRelations.length ? "SI" : "NO",
      membershipRelations.map(relation => relation.membershipId).join("|"),
      membershipRelations.map(relation => relation.institutionName).join("|"),
      event.action,
      event.outcome,
      event.target_type,
      event.target_id,
      event.institution_id,
      event.reason,
      event.request_id,
      JSON.stringify(event.metadata_redacted ?? {}),
    ]),
  ];
  const csv = "\uFEFF" + metadata.map(row => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "edunexa-linea-tiempo-identidad-" + identity.user_id + "-" + exportedAt.slice(0, 10) + ".csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

const exportIdentityAuditCsv = (
  identity: GlobalMembership,
  actorEvents: AuditEvent[],
  actorHasMore: boolean,
  memberships: GlobalMembership[],
  membershipSnapshots: Record<string, MembershipAuditSnapshot>,
  membershipsHasMore: boolean,
) => {
  const exportedAt = new Date().toISOString();
  const loadedSnapshots = memberships
    .map(membership => ({ membership, snapshot: membershipSnapshots[membership.membership_id] }))
    .filter((entry): entry is { membership: GlobalMembership; snapshot: MembershipAuditSnapshot } => Boolean(entry.snapshot));
  const membershipEvents = loadedSnapshots.flatMap(({ membership, snapshot }) =>
    snapshot.events.map(event => ({ membership, event })),
  );
  const actorPartial = actorHasMore;
  const membershipPartial = membershipsHasMore || loadedSnapshots.some(({ snapshot }) => !snapshot.loaded || snapshot.hasMore);
  const rows: unknown[][] = [
    ["seccion", "RESUMEN_GENERAL"],
    ["identidad_auth_user_id", identity.user_id],
    ["identidad_correo", identity.email || ""],
    ["exportado_en_utc", exportedAt],
    ["eventos_actor_cargados", actorEvents.length],
    ["eventos_membresias_cargados", membershipEvents.length],
    ["membresias_cargadas", memberships.length],
    ["membresias_con_consulta_de_auditoria", loadedSnapshots.filter(({ snapshot }) => snapshot.loaded).length],
    ["membresias_sin_consulta_de_auditoria", memberships.filter(membership => !membershipSnapshots[membership.membership_id]).length],
    ["paginas_actor_pendientes", actorPartial ? "SI" : "NO"],
    ["cobertura_membresias_parcial", membershipPartial ? "SI" : "NO"],
    ["membresias_relacionadas_pendientes", membershipsHasMore ? "SI" : "NO"],
    ["advertencia_cobertura", actorPartial || membershipPartial
      ? "Exportación parcial: incluye únicamente eventos y páginas efectivamente cargados; no representa el historial completo."
      : "Incluye únicamente las páginas efectivamente cargadas en esta sesión; no representa un total histórico independiente."],
    [],
    ["seccion", "COBERTURA_POR_MEMBRESIA"],
    ["membership_id", "institucion_id", "institucion_nombre", "consulta_realizada", "eventos_cargados", "mas_paginas", "error_consulta"],
    ...memberships.map(membership => {
      const snapshot = membershipSnapshots[membership.membership_id];
      return [
        membership.membership_id, membership.institution_id, membership.institution_name,
        snapshot?.loaded ? "SI" : snapshot?.error ? "ERROR" : "NO",
        snapshot?.events.length ?? 0,
        snapshot?.hasMore ? "SI" : "NO",
        snapshot?.error || "",
      ];
    }),
    [],
    ["seccion", "DETALLE_EVENTOS_ACTOR"],
    ["relacion", "actor_user_id exacto", "membership_id", "institucion_id", "institucion_nombre",
      "event_id", "occurred_at", "actor_user_id", "action", "target_type", "target_id",
      "outcome", "reason", "request_id", "metadata_redacted"],
    ...actorEvents.map(event => [
      "ACTOR", identity.user_id, "", "", "", event.id, event.occurred_at, event.actor_user_id,
      event.action, event.target_type, event.target_id, event.outcome, event.reason,
      event.request_id, JSON.stringify(event.metadata_redacted ?? {}),
    ]),
    [],
    ["seccion", "DETALLE_EVENTOS_POR_MEMBRESIA"],
    ["relacion", "membership_id exacto", "membership_id", "institucion_id", "institucion_nombre",
      "event_id", "occurred_at", "actor_user_id", "action", "target_type", "target_id",
      "outcome", "reason", "request_id", "metadata_redacted"],
    ...membershipEvents.map(({ membership, event }) => [
      "MEMBRESIA", membership.membership_id, membership.membership_id, membership.institution_id,
      membership.institution_name, event.id, event.occurred_at, event.actor_user_id,
      event.action, event.target_type, event.target_id, event.outcome, event.reason,
      event.request_id, JSON.stringify(event.metadata_redacted ?? {}),
    ]),
  ];
  const csvCell = (value: unknown) => {
    const raw = String(value ?? "");
    const firstCode = raw.charCodeAt(0);
    const safe = [9, 13, 61, 43, 45, 64].includes(firstCode) ? "'" + raw : raw;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "edunexa-auditoria-identidad-" + identity.user_id + "-" + exportedAt.slice(0, 10) + ".csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};


const exportIdentityCoverageSummaryCsv = ({
  identity,
  actorEvents,
  actorLoaded,
  actorLoading,
  actorHasMore,
  actorError,
  memberships,
  membershipSnapshots,
  membershipsPage,
  membershipsLoading,
  membershipsError,
  uniqueTimelineCount,
}: {
  identity: GlobalMembership;
  actorEvents: AuditEvent[];
  actorLoaded: boolean;
  actorLoading: boolean;
  actorHasMore: boolean;
  actorError: string;
  memberships: GlobalMembership[];
  membershipSnapshots: Record<string, MembershipAuditSnapshot>;
  membershipsPage: Page | null;
  membershipsLoading: boolean;
  membershipsError: string;
  uniqueTimelineCount: number;
}) => {
  const actorStatus = actorError ? "Error" : actorLoading ? "Consulta en curso" : !actorLoaded ? "No consultada" : actorHasMore ? "Páginas pendientes" : "Cargada";
  const membershipRows = memberships.map(membership => {
    const snapshot = membershipSnapshots[membership.membership_id];
    const status = snapshot?.error ? "Error" : snapshot?.loading ? "Consulta en curso" : !snapshot?.loaded ? "No consultada" : snapshot.hasMore ? "Páginas pendientes" : "Cargada";
    return { membership, snapshot, status };
  });
  const countStatus = (status: string) => membershipRows.filter(row => row.status === status).length;
  const membershipSourceEvents = membershipRows.reduce((total, row) => total + (row.snapshot?.events.length ?? 0), 0);
  const listCoverage = membershipsError ? "Error" : membershipsLoading ? "Consulta en curso" : !membershipsPage ? "Sin estado de página disponible" : membershipsPage.has_more ? "Páginas pendientes" : "Sin páginas pendientes";
  const metadata: unknown[][] = [
    ["seccion", "RESUMEN_CUANTITATIVO_COBERTURA_IDENTIDAD"],
    ["identidad_auth_user_id", identity.user_id],
    ["identidad_correo", identity.email || ""],
    ["exportado_en_utc", new Date().toISOString()],
    ["alcance", "Solo estados, eventos y membresías ya cargados en la interfaz; no se realizan consultas adicionales."],
    ["advertencia_superposicion", "Los conteos de eventos por origen son independientes y pueden incluir el mismo event_id. No deben sumarse ni interpretarse como eventos únicos."],
    ["actor_estado_consulta", actorStatus],
    ["actor_consultas_total", 1],
    ["actor_eventos_cargados_por_origen", actorEvents.length],
    ["actor_paginas_pendientes", actorHasMore ? 1 : 0],
    ["actor_errores", actorError ? 1 : 0],
    ["actor_error_detalle", actorError || ""],
    ["membresias_consultas_total", membershipRows.length],
    ["membresias_consultas_cargadas", countStatus("Cargada")],
    ["membresias_consultas_no_consultadas", countStatus("No consultada")],
    ["membresias_consultas_en_curso", countStatus("Consulta en curso")],
    ["membresias_consultas_con_error", countStatus("Error")],
    ["membresias_consultas_con_paginas_pendientes", membershipRows.filter(row => Boolean(row.snapshot?.hasMore)).length],
    ["membresias_eventos_cargados_suma_por_origen", membershipSourceEvents],
    ["membresias_errores_con_detalle", membershipRows.filter(row => Boolean(row.snapshot?.error)).length],
    ["lista_membresias_registros_cargados", memberships.length],
    ["lista_membresias_estado_cobertura", listCoverage],
    ["lista_membresias_paginas_pendientes", membershipsPage?.has_more ? 1 : 0],
    ["lista_membresias_consulta_en_curso", membershipsLoading ? 1 : 0],
    ["lista_membresias_errores", membershipsError ? 1 : 0],
    ["lista_membresias_error_detalle", membershipsError || ""],
    ["linea_tiempo_eventos_unicos_deduplicados", uniqueTimelineCount],
    ["nota_total_unico", "Este total se calcula por event_id en la línea de tiempo consolidada y no se obtiene sumando los conteos por origen."],
    [],
    ["seccion", "DETALLE_COBERTURA_POR_MEMBRESIA"],
    ["membership_id", "institution_id", "institucion", "estado_consulta", "eventos_cargados_en_este_origen", "paginas_pendientes", "error"],
    ...membershipRows.map(({ membership, snapshot, status }) => [
      membership.membership_id,
      membership.institution_id,
      membership.institution_name,
      status,
      snapshot?.events.length ?? 0,
      snapshot?.hasMore ? 1 : 0,
      snapshot?.error || "",
    ]),
  ];
  const csv = "\\uFEFF" + metadata.map(row => row.map(csvCell).join(",")).join("\\r\\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "edunexa-cobertura-identidad-" + identity.user_id + "-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

const identityCoverageExportCounts = ({
  actorEvents, actorHasMore, actorError, memberships, membershipSnapshots,
  membershipsPage, membershipsLoading, membershipsError, uniqueTimelineCount,
}: {
  actorEvents: AuditEvent[];
  actorHasMore: boolean;
  actorError: string;
  memberships: GlobalMembership[];
  membershipSnapshots: Record<string, MembershipAuditSnapshot>;
  membershipsPage: Page | null;
  membershipsLoading: boolean;
  membershipsError: string;
  uniqueTimelineCount: number;
}) => {
  const membershipRows = memberships.map(membership => {
    const snapshot = membershipSnapshots[membership.membership_id];
    const status = snapshot?.error ? "Error" : snapshot?.loading ? "Consulta en curso" : !snapshot?.loaded ? "No consultada" : snapshot.hasMore ? "Páginas pendientes" : "Cargada";
    return { snapshot, status };
  });
  const countStatus = (status: string) => membershipRows.filter(row => row.status === status).length;
  return {
    actor_events_loaded: actorEvents.length,
    actor_queries_total: 1,
    actor_pages_pending: actorHasMore ? 1 : 0,
    actor_errors: actorError ? 1 : 0,
    membership_queries_total: membershipRows.length,
    membership_queries_loaded: countStatus("Cargada"),
    membership_queries_not_queried: countStatus("No consultada"),
    membership_queries_in_progress: countStatus("Consulta en curso"),
    membership_queries_errors: countStatus("Error"),
    membership_queries_pending_pages: membershipRows.filter(row => Boolean(row.snapshot?.hasMore)).length,
    membership_events_loaded_by_source: membershipRows.reduce((total, row) => total + (row.snapshot?.events.length ?? 0), 0),
    membership_errors_with_detail: membershipRows.filter(row => Boolean(row.snapshot?.error)).length,
    memberships_loaded: memberships.length,
    memberships_pages_pending: membershipsPage?.has_more ? 1 : 0,
    memberships_query_loading: membershipsLoading ? 1 : 0,
    memberships_query_errors: membershipsError ? 1 : 0,
    unique_timeline_events: uniqueTimelineCount,
  };
};

function MembershipAuditActivity({
  membership,
  onOpenEvent,
  onSnapshot,
}: {
  membership: GlobalMembership;
  onOpenEvent: (eventId: string) => void;
  onSnapshot: (membershipId: string, snapshot: MembershipAuditSnapshot) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<{ occurred_at: string; id: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function load(cursorValue: { occurred_at: string; id: string } | null = null, append = false) {
    setLoading(true);
    setError("");
    onSnapshot(membership.membership_id, { events, hasMore, loaded, loading: true, error: "" });
    try {
      const params = new URLSearchParams({ limit: "51" });
      if (cursorValue) {
        params.set("before", cursorValue.occurred_at);
        params.set("beforeId", cursorValue.id);
      }
      const response = await fetch(`/api/platform/identities/memberships/${encodeURIComponent(membership.membership_id)}/audit?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar la actividad de esta membresía.");
      const rows = Array.isArray(data.events) ? data.events as AuditEvent[] : [];
      const visible = rows.slice(0, 50);
      const nextEvents = append
        ? [...events, ...visible.filter(event => !events.some(existing => existing.id === event.id))]
        : visible;
      const nextHasMore = rows.length > 50;
      setEvents(nextEvents);
      setHasMore(nextHasMore);
      onSnapshot(membership.membership_id, { events: nextEvents, hasMore: nextHasMore, loaded: true, loading: false, error: "" });
      setCursor(visible.length ? { occurred_at: visible[visible.length - 1].occurred_at, id: visible[visible.length - 1].id } : null);
      setLoaded(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Error al consultar la actividad de la membresía.";
      setError(message);
      onSnapshot(membership.membership_id, { events: append ? events : [], hasMore: append ? hasMore : false, loaded: append, loading: false, error: message });
      if (!append) { setEvents([]); setHasMore(false); setCursor(null); }
    } finally { setLoading(false); }
  }

  function toggle() {
    const next = !expanded;
    setExpanded(next);
    if (next && !loaded && !loading) void load();
  }

  return (
    <section className="rounded-lg border border-white/10 bg-slate-950/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0"><p className="text-xs font-semibold text-slate-200">{membership.institution_name} · {membership.membership_status}</p><p className="break-all font-mono text-[10px] text-slate-500">membership_id exacto: {membership.membership_id}</p></div>
        <button type="button" onClick={toggle} className="rounded-lg border border-cyan-200/25 px-3 py-1.5 text-xs font-semibold text-cyan-100">{expanded ? "Ocultar actividad" : "Ver actividad auditada"}</button>
      </div>
      {expanded && <div className="mt-3 space-y-2">
        <p className="text-xs text-slate-400">Solo eventos registrados con target_type = membership y target_id igual a este UUID exacto. No se buscan coincidencias en metadata.</p>
        {loading && <p className="text-xs text-slate-400">Consultando eventos…</p>}
        {error && <p role="alert" className="text-xs text-rose-200">{error}</p>}
        {loaded && !events.length && !loading && !error && <p className="text-xs text-slate-500">No hay eventos cargados con esta relación exacta.</p>}
        {events.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-xs"><thead className="text-slate-500"><tr><th className="p-2">Fecha</th><th className="p-2">Acción</th><th className="p-2">Actor Auth</th><th className="p-2">Resultado</th><th className="p-2">Detalle</th></tr></thead><tbody>{events.map(event => <tr key={event.id} className="border-t border-white/10"><td className="p-2 whitespace-nowrap text-slate-400">{dateTime(event.occurred_at)}</td><td className="p-2 text-slate-200">{event.action}</td><td className="p-2 break-all font-mono text-slate-400">{event.actor_user_id || "—"}</td><td className="p-2 text-slate-300">{event.outcome}</td><td className="p-2"><button type="button" onClick={() => onOpenEvent(event.id)} className="rounded border border-cyan-200/25 px-2 py-1 text-cyan-100">Ver evento</button></td></tr>)}</tbody></table></div>}
        {hasMore && <p className="text-xs text-amber-200">Hay más páginas de eventos; la cobertura de esta membresía es parcial.</p>}
        {hasMore && cursor && <div className="flex justify-center"><button type="button" disabled={loading} onClick={() => void load(cursor, true)} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-200 disabled:opacity-50">{loading ? "Cargando…" : "Cargar más eventos"}</button></div>}
      </div>}
    </section>
  );
}

export default function PlatformGlobalIdentitiesPanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const [institutionId, setInstitutionId] = useState("");
  const [roleKey, setRoleKey] = useState("");
  const [membershipStatus, setMembershipStatus] = useState("");
  const [search, setSearch] = useState("");
  const [appliedFilters, setAppliedFilters] = useState({ institutionId: "", roleKey: "", membershipStatus: "", search: "" });
  const [items, setItems] = useState<GlobalMembership[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState<GlobalMembership | null>(null);
  const [relatedMemberships, setRelatedMemberships] = useState<GlobalMembership[]>([]);
  const [relatedPage, setRelatedPage] = useState<Page | null>(null);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [relatedError, setRelatedError] = useState("");
  const [activity, setActivity] = useState<AuditEvent[]>([]);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [membershipAuditSnapshots, setMembershipAuditSnapshots] = useState<Record<string, MembershipAuditSnapshot>>({});
  const [coverageExportHistory, setCoverageExportHistory] = useState<AuditEvent[]>([]);
  const [coverageExportHistoryLoaded, setCoverageExportHistoryLoaded] = useState(false);
  const [coverageExportHistoryLoading, setCoverageExportHistoryLoading] = useState(false);
  const [coverageExportHistoryError, setCoverageExportHistoryError] = useState("");
  const [coverageExportHistoryPage, setCoverageExportHistoryPage] = useState<{ has_more: boolean; next_cursor: { occurred_at: string; id: string } | null } | null>(null);
  const [coverageExportRegistering, setCoverageExportRegistering] = useState(false);
  const [coverageExportIdempotency, setCoverageExportIdempotency] = useState<{ fingerprint: string; key: string } | null>(null);
  const [coverageExportRegisterError, setCoverageExportRegisterError] = useState("");
  const [timelineOriginFilter, setTimelineOriginFilter] = useState<"all" | "actor" | "membership">("all");
  const [timelineActionFilter, setTimelineActionFilter] = useState("");
  const [timelineOutcomeFilter, setTimelineOutcomeFilter] = useState("");
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityCursor, setActivityCursor] = useState<{ occurred_at: string; id: string } | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [auditDetail, setAuditDetail] = useState<AuditEventDetail | null>(null);
  const [auditDetailLoading, setAuditDetailLoading] = useState(false);
  const [auditDetailError, setAuditDetailError] = useState("");
  const [auditDetailIdentityUserId, setAuditDetailIdentityUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  async function loadPage(cursor: Cursor | null, append = false, filterOverride?: { institutionId: string; roleKey: string; membershipStatus: string; search: string }) {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      const filters = filterOverride ?? (append ? appliedFilters : { institutionId, roleKey, membershipStatus, search });
      if (filters.institutionId) params.set("institutionId", filters.institutionId);
      if (filters.roleKey.trim()) params.set("roleKey", filters.roleKey.trim());
      if (filters.membershipStatus.trim()) params.set("status", filters.membershipStatus.trim());
      if (filters.search.trim()) params.set("search", filters.search.trim());
      if (cursor) {
        params.set("beforeCreatedAt", cursor.created_at);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/platform/identities?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el registro global de membresías.");
      const nextItems = Array.isArray(data.items) ? data.items as GlobalMembership[] : [];
      const nextPage = data.page && typeof data.page === "object" ? data.page as Page : null;
      setItems(current => append ? [...current, ...nextItems] : nextItems);
      setPage(nextPage);
      if (!append) setAppliedFilters(filters);
      setLoaded(true);
      if (!append) setSelected(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Error al consultar identidades globales.");
      if (!append) { setItems([]); setPage(null); setSelected(null); }
    } finally {
      setLoading(false);
    }
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadPage(null);
  }

  async function loadUserMemberships(userId: string, cursor: Cursor | null = null, append = false) {
    setRelatedLoading(true);
    setRelatedError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (cursor) {
        params.set("beforeCreatedAt", cursor.created_at);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/platform/identities/${encodeURIComponent(userId)}/memberships?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudieron consultar las membresías asociadas a la cuenta Auth.");
      const nextItems = Array.isArray(data.items) ? data.items as GlobalMembership[] : [];
      const nextPage = data.page && typeof data.page === "object" ? data.page as Page : null;
      setRelatedMemberships(current => append ? [...current, ...nextItems] : nextItems);
      setRelatedPage(nextPage);
    } catch (cause) {
      setRelatedError(cause instanceof Error ? cause.message : "Error al consultar las membresías asociadas.");
      if (!append) { setRelatedMemberships([]); setRelatedPage(null); }
    } finally {
      setRelatedLoading(false);
    }
  }

  async function loadIdentityActivity(userId: string, cursor: { occurred_at: string; id: string } | null = null, append = false) {
    setActivityLoading(true);
    setActivityError("");
    try {
      const params = new URLSearchParams({ actorUserId: userId, limit: "51" });
      if (cursor) { params.set("before", cursor.occurred_at); params.set("beforeId", cursor.id); }
      const response = await fetch(`/api/platform/audit?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar la actividad auditada de la identidad.");
      const rows = Array.isArray(data.events) ? data.events as AuditEvent[] : [];
      const visible = rows.slice(0, 50);
      const hasMore = rows.length > 50;
      setActivity(current => append
        ? [...current, ...visible.filter(event => !current.some(existing => existing.id === event.id))]
        : visible);
      setActivityHasMore(hasMore);
      setActivityLoaded(true);
      setActivityCursor(visible.length ? { occurred_at: visible[visible.length - 1].occurred_at, id: visible[visible.length - 1].id } : null);
    } catch (cause) {
      setActivityError(cause instanceof Error ? cause.message : "Error al consultar actividad auditada.");
      if (!append) { setActivity([]); setActivityLoaded(false); setActivityHasMore(false); setActivityCursor(null); }
    } finally { setActivityLoading(false); }
  }

  async function openAuditDetail(eventId: string, expectedIdentityUserId?: string) {
    setAuditDetailIdentityUserId(expectedIdentityUserId ?? null);
    setAuditDetailLoading(true);
    setAuditDetailError("");
    setAuditDetail(null);
    try {
      const response = await fetch(`/api/platform/audit/${encodeURIComponent(eventId)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo abrir el detalle auditado.");
      const event = data.event as AuditEventDetail | null;
      if (!event || event.id !== eventId) throw new Error("El servidor no devolvió el evento solicitado.");
      if (expectedIdentityUserId && (
        event.action !== "platform.identity.coverage.export.registered"
        || event.target_type !== "auth_user"
        || event.target_id !== expectedIdentityUserId
      )) {
        throw new Error("El evento no corresponde a una exportación registrada para esta identidad Auth exacta.");
      }
      setAuditDetail(event);
    } catch (cause) {
      setAuditDetailError(cause instanceof Error ? cause.message : "Error al abrir el evento.");
    } finally { setAuditDetailLoading(false); }
  }

  async function loadIdentityCoverageExports(
    userId: string,
    cursor: { occurred_at: string; id: string } | null = null,
    append = false,
  ) {
    setCoverageExportHistoryLoading(true);
    setCoverageExportHistoryError("");
    try {
      const params = new URLSearchParams({ limit: "20" });
      if (cursor) {
        params.set("before", cursor.occurred_at);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/platform/identities/${encodeURIComponent(userId)}/coverage-exports?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el historial auditado de exportaciones.");
      const events = Array.isArray(data.events) ? data.events as AuditEvent[] : [];
      const nextPage = data.page && typeof data.page === "object"
        ? data.page as { has_more: boolean; next_cursor: { occurred_at: string; id: string } | null }
        : null;
      setCoverageExportHistory(current => append
        ? [...current, ...events.filter(event => !current.some(existing => existing.id === event.id))]
        : events);
      setCoverageExportHistoryPage(nextPage);
      setCoverageExportHistoryLoaded(true);
    } catch (cause) {
      setCoverageExportHistoryError(cause instanceof Error ? cause.message : "Error al consultar el historial de exportaciones.");
      if (!append) {
        setCoverageExportHistory([]);
        setCoverageExportHistoryPage(null);
        setCoverageExportHistoryLoaded(false);
      }
    } finally {
      setCoverageExportHistoryLoading(false);
    }
  }

  async function registerAndExportIdentityCoverageSummaryCsv() {
    if (!selected || coverageExportRegistering) return;
    setCoverageExportRegistering(true);
    setCoverageExportRegisterError("");
    try {
      const counts = identityCoverageExportCounts({
        actorEvents: activity,
        actorHasMore: activityHasMore,
        actorError: activityError,
        memberships: relatedMemberships,
        membershipSnapshots: membershipAuditSnapshots,
        membershipsPage: relatedPage,
        membershipsLoading: relatedLoading,
        membershipsError: relatedError,
        uniqueTimelineCount: consolidatedTimeline.length,
      });
      const payload = { scope: "coverage_summary", counts };
      const fingerprint = JSON.stringify({ identity_user_id: selected.user_id, ...payload });
      const idempotencyKey = coverageExportIdempotency?.fingerprint === fingerprint
        ? coverageExportIdempotency.key
        : crypto.randomUUID();
      setCoverageExportIdempotency({ fingerprint, key: idempotencyKey });
      const response = await fetch(`/api/platform/identities/${encodeURIComponent(selected.user_id)}/coverage-exports`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "El servidor no confirmó el registro; no se descargó el CSV.");
      const event = data.export as AuditEvent | undefined;
      if (!event?.id || !event.actor_user_id || event.target_type !== "auth_user"
        || event.target_id !== selected.user_id
        || event.action !== "platform.identity.coverage.export.registered"
        || event.outcome !== "success"
        || event.metadata_redacted?.scope !== "coverage_summary") {
        throw new Error("La respuesta no contiene una confirmación válida del registro auditado; no se descargó el CSV.");
      }
      setCoverageExportHistory(current => [event, ...current.filter(existing => existing.id !== event.id)]);
      setCoverageExportHistoryLoaded(true);
      setCoverageExportIdempotency(null);
      exportIdentityCoverageSummaryCsv({
        identity: selected,
        actorEvents: activity,
        actorLoaded: activityLoaded,
        actorLoading: activityLoading,
        actorHasMore: activityHasMore,
        actorError: activityError,
        memberships: relatedMemberships,
        membershipSnapshots: membershipAuditSnapshots,
        membershipsPage: relatedPage,
        membershipsLoading: relatedLoading,
        membershipsError: relatedError,
        uniqueTimelineCount: consolidatedTimeline.length,
      });
    } catch (cause) {
      setCoverageExportRegisterError(cause instanceof Error ? cause.message : "No se pudo registrar la exportación.");
    } finally {
      setCoverageExportRegistering(false);
    }
  }

  function openDetails(item: GlobalMembership) {
    setSelected(item);
    setCoverageExportHistory([]);
    setCoverageExportHistoryLoaded(false);
    setCoverageExportHistoryPage(null);
    setCoverageExportHistoryError("");
    setCoverageExportRegisterError("");
    setCoverageExportIdempotency(null);
    void loadIdentityCoverageExports(item.user_id);
    setRelatedMemberships([]);
    setRelatedPage(null);
    setActivity([]);
    setActivityLoaded(false);
    setMembershipAuditSnapshots({});
    setTimelineOriginFilter("all");
    setTimelineActionFilter("");
    setTimelineOutcomeFilter("");
    setActivityCursor(null);
    setActivityHasMore(false);
    setAuditDetail(null);
    void loadUserMemberships(item.user_id);
    void loadIdentityActivity(item.user_id);
  }

  const selectedRoles = selected?.roles?.length
    ? selected.roles.map(role => role.name ? `${role.name} (${role.key})` : role.key).join(", ")
    : "Sin perfiles asociados";
  const consolidatedTimeline = (() => {
    if (!selected) return [];
    const byEventId = new Map<string, {
      event: AuditEvent;
      actorRelation: boolean;
      membershipRelations: { membershipId: string; institutionName: string }[];
    }>();
    const add = (event: AuditEvent, relation: { kind: "actor" } | { kind: "membership"; membershipId: string; institutionName: string }) => {
      const current = byEventId.get(event.id) ?? {
        event,
        actorRelation: false,
        membershipRelations: [],
      };
      if (relation.kind === "actor") current.actorRelation = true;
      else if (!current.membershipRelations.some(item => item.membershipId === relation.membershipId)) {
        current.membershipRelations.push({ membershipId: relation.membershipId, institutionName: relation.institutionName });
      }
      byEventId.set(event.id, current);
    };
    activity.forEach(event => {
      if (event.actor_user_id === selected.user_id) add(event, { kind: "actor" });
    });
    relatedMemberships.forEach(membership => {
      const snapshot = membershipAuditSnapshots[membership.membership_id];
      if (!snapshot?.loaded) return;
      snapshot.events.forEach(event => {
        if (event.target_type === "membership" && event.target_id === membership.membership_id) {
          add(event, { kind: "membership", membershipId: membership.membership_id, institutionName: membership.institution_name });
        }
      });
    });
    return [...byEventId.values()].sort((left, right) => {
      const timeDifference = new Date(right.event.occurred_at).getTime() - new Date(left.event.occurred_at).getTime();
      return timeDifference || right.event.id.localeCompare(left.event.id);
    });
  })();
  const membershipTimelinePartial = relatedLoading || Boolean(relatedError) || Boolean(relatedPage?.has_more)
    || relatedMemberships.some(membership => {
      const snapshot = membershipAuditSnapshots[membership.membership_id];
      return !snapshot?.loaded || snapshot.hasMore || Boolean(snapshot.error);
    });
  const timelinePartial = !activityLoaded || activityHasMore || Boolean(activityError) || membershipTimelinePartial;
  const timelineActions = [...new Set(consolidatedTimeline.map(entry => entry.event.action))].sort((a, b) => a.localeCompare(b));
  const timelineOutcomes = [...new Set(consolidatedTimeline.map(entry => entry.event.outcome))].sort((a, b) => a.localeCompare(b));
  const filteredTimeline = consolidatedTimeline.filter(entry => {
    const matchesOrigin = timelineOriginFilter === "all"
      || (timelineOriginFilter === "actor" && entry.actorRelation)
      || (timelineOriginFilter === "membership" && entry.membershipRelations.length > 0);
    return matchesOrigin
      && (!timelineActionFilter || entry.event.action === timelineActionFilter)
      && (!timelineOutcomeFilter || entry.event.outcome === timelineOutcomeFilter);
  });


  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-slate-950/40 p-4 md:p-5">
      <header className="space-y-1">
        <p className="text-[11px] font-bold tracking-[0.16em] text-cyan-200">COBERTURA GLOBAL DE IDENTIDADES ORDINARIAS</p>
        <h3 className="text-lg font-bold text-white">Membresías de todas las instituciones</h3>
        <p className="max-w-4xl text-sm leading-6 text-slate-400">Consulta global de asignaciones institucionales con paginación por cursor y lectura auditada. La cuenta Auth, el perfil personal y cada membresía se muestran como ámbitos separados. Esta pantalla es de solo lectura.</p>
      </header>

      <form onSubmit={applyFilters} className="grid gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Institución
          <select value={institutionId} onChange={event => setInstitutionId(event.target.value)} className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white">
            <option value="">Todas las instituciones</option>
            {institutions.map(institution => <option key={institution.id} value={institution.id}>{institution.display_name}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Perfil (clave exacta)
          <input value={roleKey} onChange={event => setRoleKey(event.target.value)} maxLength={80} placeholder="Ej.: docente" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Estado de membresía (clave exacta)
          <input value={membershipStatus} onChange={event => setMembershipStatus(event.target.value)} maxLength={40} placeholder="Ingresar estado existente" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Búsqueda
          <input value={search} onChange={event => setSearch(event.target.value)} maxLength={120} placeholder="Correo, nombre o identificador" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <div className="flex flex-wrap items-end gap-2 md:col-span-2 xl:col-span-4">
          <button type="submit" disabled={loading} className="rounded-lg border border-cyan-200/30 bg-cyan-200/10 px-4 py-2.5 text-sm font-semibold text-cyan-100 disabled:opacity-50">{loading ? "Consultando…" : "Aplicar filtros"}</button>
          <button type="button" disabled={loading} onClick={() => { setInstitutionId(""); setRoleKey(""); setMembershipStatus(""); setSearch(""); void loadPage(null, false, { institutionId: "", roleKey: "", membershipStatus: "", search: "" }); }} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-300 disabled:opacity-50">Limpiar filtros</button>
          {loaded && <span className="text-xs text-slate-500">Mostrando {items.length} registros cargados; no representa necesariamente el total global.</span>}
          <button type="button" disabled={!loaded || items.length === 0 || loading} onClick={() => exportLoadedMembershipsCsv(items, appliedFilters, institutions, Boolean(page?.has_more))} className="rounded-lg border border-emerald-200/25 px-4 py-2.5 text-sm font-semibold text-emerald-100 disabled:opacity-40">Exportar CSV ({items.length})</button>
        </div>
      </form>

      {error && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full min-w-[850px] text-left text-sm">
          <thead className="bg-white/[0.04] text-xs uppercase tracking-wide text-slate-400">
            <tr><th className="p-3">Persona / cuenta Auth</th><th className="p-3">Institución</th><th className="p-3">Perfiles</th><th className="p-3">Estado de membresía</th><th className="p-3">Actualización</th><th className="p-3">Detalle</th></tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item.membership_id} className="border-t border-white/[0.07] align-top">
                <td className="p-3"><p className="font-semibold text-white">{item.display_name || [item.first_name, item.last_name].filter(Boolean).join(" ") || "Nombre no informado"}</p><p className="mt-1 text-xs text-slate-400">{item.email || "Correo no informado"}</p><p className="mt-1 break-all font-mono text-[10px] text-slate-500">Auth: {item.user_id}</p></td>
                <td className="p-3"><p className="text-slate-200">{item.institution_name}</p><p className="mt-1 text-xs text-slate-500">{item.institution_slug}</p></td>
                <td className="p-3 text-slate-300">{item.roles?.length ? item.roles.map(role => role.name || role.key).join(", ") : "Sin perfiles"}</td>
                <td className="p-3"><span className="rounded-full border border-white/15 px-2 py-1 text-xs text-slate-200">{item.membership_status}</span></td>
                <td className="p-3 whitespace-nowrap text-xs text-slate-400">{dateTime(item.updated_at)}</td>
                <td className="p-3"><button type="button" onClick={() => openDetails(item)} className="rounded-lg border border-cyan-200/25 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver detalle</button></td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={6} className="p-8 text-center text-sm text-slate-500">{loading ? "Cargando membresías…" : loaded ? "No hay membresías para los filtros aplicados." : "Aplicá los filtros para consultar las identidades globales."}</td></tr>}
          </tbody>
        </table>
      </div>

      {loaded && page?.has_more && <p className="rounded-lg border border-amber-200/20 bg-amber-200/[0.06] p-3 text-xs text-amber-100">La exportación incluirá solamente {items.length} membresías cargadas. Hay más páginas disponibles; el CSV indicará que la cobertura es parcial.</p>}

      {page?.has_more && page.next_cursor && (
        <div className="flex justify-center">
          <button type="button" disabled={loading} onClick={() => void loadPage(page.next_cursor, true)} className="rounded-lg border border-white/15 px-5 py-2.5 text-sm font-semibold text-slate-200 disabled:opacity-50">{loading ? "Cargando…" : "Cargar siguiente página"}</button>
        </div>
      )}

      {selected && (
        <section className="space-y-4 rounded-xl border border-cyan-200/20 bg-cyan-950/10 p-4" aria-label="Detalle de membresía">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-[11px] font-bold tracking-[0.14em] text-cyan-200">DETALLE DE IDENTIDAD</p><h4 className="mt-1 text-lg font-bold text-white">{selected.display_name || [selected.first_name, selected.last_name].filter(Boolean).join(" ") || "Identidad sin nombre"}</h4></div>
            <button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-300">Cerrar detalle</button>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Cuenta Auth</h5><dl className="grid gap-2">{field("ID de usuario", selected.user_id)}{field("Correo de Auth", selected.email)}</dl></section>
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Perfil personal compartido</h5><dl className="grid gap-2">{field("Nombre", selected.first_name)}{field("Apellido", selected.last_name)}{field("Nombre visible", selected.display_name)}</dl></section>
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Membresía seleccionada</h5><dl className="grid gap-2">{field("ID de membresía", selected.membership_id)}{field("Institución", selected.institution_name)}{field("ID de institución", selected.institution_id)}{field("Estado", selected.membership_status)}{field("Perfiles asignados", selectedRoles)}{field("Subperfil Directivos", selected.director_subprofile)}{field("Creada", dateTime(selected.created_at))}{field("Actualizada", dateTime(selected.updated_at))}</dl></section>
          </div>
          <section className="space-y-3 rounded-lg border border-white/10 bg-black/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h5 className="font-semibold text-white">Membresías asociadas a esta cuenta Auth</h5><p className="text-xs text-slate-400">Consulta por coincidencia exacta de user_id; cada institución conserva su propia membresía y perfiles.</p></div>
              <span className="text-xs text-slate-400">{relatedMemberships.length} cargadas</span>
            </div>
            {relatedError && <p role="alert" className="text-sm text-rose-200">{relatedError}</p>}
            {relatedLoading && <p className="text-sm text-slate-400">Consultando membresías asociadas…</p>}
            {!relatedLoading && !relatedMemberships.length && !relatedError && <p className="text-sm text-slate-500">La consulta no devolvió membresías.</p>}
            {relatedMemberships.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-slate-400"><tr><th className="p-2">Institución</th><th className="p-2">ID membresía</th><th className="p-2">Perfiles de esa institución</th><th className="p-2">Subperfil</th><th className="p-2">Estado</th><th className="p-2">Actualizada</th></tr></thead><tbody>{relatedMemberships.map(membership => <tr key={membership.membership_id} className="border-t border-white/10"><td className="p-2 text-slate-200">{membership.institution_name}<span className="block text-slate-500">{membership.institution_slug}</span></td><td className="p-2 break-all font-mono text-slate-400">{membership.membership_id}</td><td className="p-2 text-slate-300">{membership.roles?.length ? membership.roles.map(role => role.name || role.key).join(", ") : "Sin perfiles"}</td><td className="p-2 text-slate-300">{membership.director_subprofile || "—"}</td><td className="p-2 text-slate-300">{membership.membership_status}</td><td className="p-2 whitespace-nowrap text-slate-400">{dateTime(membership.updated_at)}</td></tr>)}</tbody></table></div>}
            {relatedMemberships.map(membership => <MembershipAuditActivity key={membership.membership_id} membership={membership} onOpenEvent={openAuditDetail} onSnapshot={(membershipId, snapshot) => setMembershipAuditSnapshots(current => ({ ...current, [membershipId]: snapshot }))} />)}
            {relatedPage?.has_more && relatedPage.next_cursor && <div className="flex justify-center"><button type="button" disabled={relatedLoading} onClick={() => void loadUserMemberships(selected.user_id, relatedPage.next_cursor, true)} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{relatedLoading ? "Cargando…" : "Cargar más membresías"}</button></div>}
            {relatedPage?.has_more && <p className="text-xs text-amber-200">Hay más páginas pendientes; la lista de membresías asociadas todavía es parcial.</p>}
          </section>
          <section className="space-y-3 rounded-lg border border-amber-200/15 bg-black/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h5 className="font-semibold text-white">Cobertura de actividad de la identidad</h5><p className="text-xs text-slate-400">Estado de cada consulta según sus datos actuales; esta vista no genera consultas.</p></div>
              <span className="text-xs text-slate-400">{activity.length + Object.values(membershipAuditSnapshots).reduce((total, snapshot) => total + snapshot.events.length, 0)} eventos de origen cargados</span>
            </div>
            {(() => {
              const actorStatus = activityError ? "Error" : activityLoading ? "Consulta en curso" : !activityLoaded ? "No consultada" : activityHasMore ? "Páginas pendientes" : "Cargada";
              const membershipStatuses = relatedMemberships.map(membership => {
                const snapshot = membershipAuditSnapshots[membership.membership_id];
                const status = snapshot?.error ? "Error" : snapshot?.loading ? "Consulta en curso" : !snapshot?.loaded ? "No consultada" : snapshot.hasMore ? "Páginas pendientes" : "Cargada";
                return { membership, snapshot, status };
              });
              const statusStyle = (status: string) => status === "Error" ? "border-rose-200/25 bg-rose-950/20 text-rose-200" : status === "Páginas pendientes" ? "border-amber-200/25 bg-amber-950/20 text-amber-200" : status === "Cargada" ? "border-emerald-200/25 bg-emerald-950/20 text-emerald-200" : "border-slate-200/15 bg-slate-900/40 text-slate-300";
              const actorPartial = !activityLoaded || activityHasMore || Boolean(activityError) || activityLoading;
              const membershipPartial = relatedLoading || Boolean(relatedError) || Boolean(relatedPage?.has_more) || membershipStatuses.some(({ status }) => status !== "Cargada");
              const partial = actorPartial || membershipPartial;
              return <div className="space-y-3">
                <div className="rounded-lg border border-white/10 bg-black/15 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-xs font-semibold text-slate-200">Actor Auth · user_id exacto</p><p className="break-all font-mono text-[10px] text-slate-500">{selected.user_id}</p></div><span className={"rounded-full border px-2.5 py-1 text-xs font-semibold " + statusStyle(actorStatus)}>{actorStatus}</span></div>
                  <p className="mt-2 text-xs text-slate-400">{activity.length} eventos cargados{activityHasMore ? " · hay más páginas" : ""}</p>
                  {activityError && <p role="alert" className="mt-1 break-words text-xs text-rose-200">{activityError}</p>}
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-slate-300">Consultas por membership_id exacto</p><p className="text-xs text-slate-500">{membershipStatuses.length} membresías en la lista cargada</p></div>
                  {membershipStatuses.length === 0 && <p className="text-xs text-slate-500">No hay membresías cargadas para detallar consultas de actividad.</p>}
                  {membershipStatuses.map(({ membership, snapshot, status }) => <div key={membership.membership_id} className="rounded-lg border border-white/10 bg-black/15 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><p className="text-xs font-semibold text-slate-200">{membership.institution_name}</p><p className="break-all font-mono text-[10px] text-slate-500">membership_id: {membership.membership_id}</p></div><span className={"rounded-full border px-2.5 py-1 text-xs font-semibold " + statusStyle(status)}>{status}</span></div>
                    <p className="mt-2 text-xs text-slate-400">{snapshot?.events.length ?? 0} eventos cargados{snapshot?.hasMore ? " · hay más páginas" : ""}</p>
                    {snapshot?.error && <p role="alert" className="mt-1 break-words text-xs text-rose-200">{snapshot.error}</p>}
                  </div>)}
                </div>
                {(relatedLoading || relatedError || relatedPage?.has_more) && <div className="rounded-lg border border-amber-200/20 bg-amber-950/15 p-2 text-xs text-amber-100">{relatedLoading && <p>La consulta de la lista de membresías está en curso.</p>}{relatedError && <p role="alert">Error en la consulta de la lista de membresías: {relatedError}</p>}{relatedPage?.has_more && <p>La lista de membresías tiene páginas pendientes; esta vista puede no incluir todas las membresías relacionadas.</p>}</div>}
                <div className="space-y-3 rounded-lg border border-white/10 bg-black/15 p-3">
                  <div>
                    <h6 className="text-xs font-semibold text-slate-200">Resumen cuantitativo por origen</h6>
                    <p className="text-[11px] text-slate-500">Los conteos de actor y membresías son independientes y pueden contener el mismo event_id. No se suman para calcular eventos únicos.</p>
                    <button type="button" onClick={() => void registerAndExportIdentityCoverageSummaryCsv()} disabled={coverageExportRegistering} className="mt-2 rounded-lg border border-emerald-200/25 px-3 py-1.5 text-xs font-semibold text-emerald-100 disabled:opacity-50">{coverageExportRegistering ? "Registrando…" : "Registrar y exportar resumen CSV"}</button>
                    <p className="mt-1 text-[11px] text-amber-200/80">La descarga solo se habilita después de confirmar el registro append-only del servidor.</p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="rounded-lg border border-cyan-200/15 p-3">
                      <p className="text-xs font-semibold text-cyan-100">Actor Auth</p>
                      <p className="mt-1 text-xl font-semibold tabular-nums text-white">{activity.length}</p>
                      <p className="text-[11px] text-slate-400">eventos cargados en origen actor</p>
                      <p className="mt-2 text-[11px] text-slate-300">Consultas: 1 · Cargada: {activityLoaded && !activityLoading && !activityError ? 1 : 0} · En curso: {activityLoading ? 1 : 0} · No consultada: {!activityLoaded && !activityLoading && !activityError ? 1 : 0} · Error: {activityError ? 1 : 0} · Páginas pendientes: {activityHasMore ? 1 : 0}</p>
                    </div>
                    <div className="rounded-lg border border-emerald-200/15 p-3">
                      <p className="text-xs font-semibold text-emerald-100">Membresías exactas</p>
                      <p className="mt-1 text-xl font-semibold tabular-nums text-white">{membershipStatuses.reduce((total, item) => total + (item.snapshot?.events.length ?? 0), 0)}</p>
                      <p className="text-[11px] text-slate-400">eventos cargados sumados por consulta de membresía</p>
                      <p className="mt-2 text-[11px] text-slate-300">Consultas: {membershipStatuses.length} · Cargadas: {membershipStatuses.filter(item => item.status === "Cargada").length} · En curso: {membershipStatuses.filter(item => item.status === "Consulta en curso").length} · No consultadas: {membershipStatuses.filter(item => item.status === "No consultada").length} · Errores: {membershipStatuses.filter(item => item.status === "Error").length} · Con páginas pendientes: {membershipStatuses.filter(item => Boolean(item.snapshot?.hasMore)).length}</p>
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/10 p-3">
                    <p className="text-xs font-semibold text-slate-200">Lista de membresías relacionadas</p>
                    <p className="mt-1 text-sm tabular-nums text-white">{relatedMemberships.length} membresías cargadas en la lista</p>
                    <p className="text-[11px] text-slate-400">Consulta en curso: {relatedLoading ? "Sí" : "No"} · Error: {relatedError ? "Sí" : "No"} · Páginas pendientes: {relatedPage?.has_more ? "Sí" : "No"} · Cobertura de lista completa según paginación disponible: {relatedPage && !relatedPage.has_more && !relatedLoading && !relatedError ? "Sí" : "No / no determinada"}</p>
                    {relatedError && <p className="mt-1 break-words text-[11px] text-rose-200">{relatedError}</p>}
                  </div>
                  <div className="rounded-lg border border-violet-200/15 p-3">
                    <p className="text-xs font-semibold text-violet-100">Línea de tiempo consolidada</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums text-white">{consolidatedTimeline.length}</p>
                    <p className="text-[11px] text-slate-400">eventos únicos deduplicados por event_id en los orígenes efectivamente cargados</p>
                  </div>
                </div>
                {partial ? <p className="rounded-lg border border-amber-200/20 bg-amber-950/15 p-2 text-xs text-amber-100">Cobertura parcial: hay consultas no realizadas, en curso, con error o con páginas pendientes, o la lista de membresías no está completa. Los conteos corresponden únicamente a eventos cargados; una consulta sin resultados no se interpreta como historial inexistente.</p> : <p className="text-xs text-slate-500">Las consultas cargadas no muestran errores ni páginas pendientes. El alcance sigue limitado a las membresías y páginas obtenidas en esta sesión.</p>}
              </div>;
            })()}
          </section>
          <section className="space-y-3 rounded-lg border border-amber-200/20 bg-amber-950/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h5 className="font-semibold text-amber-100">Historial de exportaciones auditadas</h5><p className="text-xs text-slate-400">Registros persistidos para esta cuenta Auth exacta.</p></div>
              <span className="rounded-full border border-amber-200/20 px-2.5 py-1 text-xs text-amber-100">{coverageExportHistory.length} registros cargados</span>
            </div>
            {coverageExportHistoryLoading && <p className="text-xs text-slate-400">Consultando historial auditado…</p>}
            {coverageExportHistoryError && <p role="alert" className="text-xs text-rose-200">{coverageExportHistoryError}</p>}
            {coverageExportHistoryLoaded && coverageExportHistory.length === 0 && !coverageExportHistoryError && <p className="text-xs text-slate-400">La consulta auditada no devolvió registros para esta identidad.</p>}
            <div className="space-y-2">
              {coverageExportHistory.map(event => {
                const metadata = event.metadata_redacted ?? {};
                const counts = metadata.counts && typeof metadata.counts === "object" ? metadata.counts : {};
                return <article key={event.id} className="space-y-2 rounded-lg border border-white/10 bg-black/15 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-100">{dateTime(event.occurred_at)}</p>
                    <span className="rounded-full border border-emerald-200/20 px-2 py-0.5 text-[11px] text-emerald-200">{event.outcome === "success" ? "Registro aceptado" : event.outcome}</span>
                  </div>
                  <dl className="grid gap-2 text-[11px] sm:grid-cols-2">
                    <div><dt className="text-slate-500">Identidad Auth objetivo</dt><dd className="break-all font-mono text-slate-300">{event.target_id || "No informado"}</dd></div>
                    <div><dt className="text-slate-500">Tipo de objetivo</dt><dd className="text-slate-300">{event.target_type || "No informado"}</dd></div>
                    <div><dt className="text-slate-500">Actor Superadministrador</dt><dd className="break-all font-mono text-slate-300">{event.actor_user_id || "No informado"}</dd></div>
                    <div><dt className="text-slate-500">Alcance / formato</dt><dd className="text-slate-300">{String(metadata.scope ?? "No informado")} / {String(metadata.format ?? "No informado")}</dd></div>
                    <div><dt className="text-slate-500">Request ID</dt><dd className="break-all font-mono text-slate-300">{event.request_id || "No informado"}</dd></div>
                    <div><dt className="text-slate-500">Evento auditado</dt><dd className="break-all font-mono text-slate-300">{event.id}</dd></div>
                  </dl>
                  <details className="text-xs"><summary className="cursor-pointer text-slate-300">Conteos registrados</summary><pre className="mt-2 overflow-x-auto rounded bg-black/20 p-2 text-[11px] text-slate-400">{JSON.stringify(counts, null, 2)}</pre></details>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-500">El resultado success confirma el registro del servidor; no demuestra que el navegador haya guardado el archivo.</p>
                    <button type="button" onClick={() => void openAuditDetail(event.id, selected.user_id)} className="rounded-lg border border-cyan-200/25 px-3 py-1.5 text-xs font-semibold text-cyan-100">Ver detalle completo</button>
                  </div>
                </article>;
              })}
            </div>
            {auditDetailIdentityUserId === selected.user_id && (auditDetailLoading || auditDetailError || auditDetail) && <div className="space-y-2 rounded-lg border border-cyan-200/20 bg-cyan-950/20 p-3"><div className="flex items-center justify-between gap-2"><h6 className="text-sm font-semibold text-cyan-100">Detalle individual de exportación (lectura auditada)</h6><button type="button" onClick={() => { setAuditDetail(null); setAuditDetailIdentityUserId(null); setAuditDetailError(""); }} className="text-xs text-slate-400">Cerrar</button></div>{auditDetailLoading && <p className="text-xs text-slate-400">Consultando detalle del evento…</p>}{auditDetailError && <p role="alert" className="text-xs text-rose-200">{auditDetailError}</p>}{auditDetail && auditDetail.action === "platform.identity.coverage.export.registered" && auditDetail.target_type === "auth_user" && auditDetail.target_id === selected.user_id && <dl className="grid gap-2 text-xs sm:grid-cols-2">{field("Identidad Auth objetivo exacta", auditDetail.target_id)}{field("Actor Superadministrador", auditDetail.actor_user_id)}{field("Fecha", dateTime(auditDetail.occurred_at))}{field("Alcance", String(auditDetail.metadata_redacted?.scope ?? "No informado"))}{field("Formato", String(auditDetail.metadata_redacted?.format ?? "No informado"))}{field("Resultado", auditDetail.outcome)}{field("Request ID", auditDetail.request_id)}{field("ID del evento", auditDetail.id)}{field("Motivo", auditDetail.reason)}{field("Institución", auditDetail.institution_id)}<div className="sm:col-span-2"><dt className="font-semibold uppercase tracking-wide text-slate-400">Conteos registrados</dt><dd className="mt-1 overflow-x-auto rounded bg-black/20 p-2 font-mono text-xs text-slate-300"><pre className="whitespace-pre-wrap">{JSON.stringify(auditDetail.metadata_redacted?.counts ?? {}, null, 2)}</pre></dd></div><div className="sm:col-span-2"><dt className="font-semibold uppercase tracking-wide text-slate-400">Metadata redactada</dt><dd className="mt-1 overflow-x-auto rounded bg-black/20 p-2 font-mono text-xs text-slate-300"><pre className="whitespace-pre-wrap">{JSON.stringify(auditDetail.metadata_redacted ?? {}, null, 2)}</pre></dd></div><p className="sm:col-span-2 text-amber-200">El resultado del evento confirma únicamente el registro del manifiesto en el servidor. No acredita que el navegador haya completado ni conservado la descarga CSV.</p></dl>}{auditDetail && (auditDetail.action !== "platform.identity.coverage.export.registered" || auditDetail.target_type !== "auth_user" || auditDetail.target_id !== selected.user_id) && <p role="alert" className="text-xs text-rose-200">El detalle recibido no coincide con la exportación ni con la identidad seleccionada.</p>}</div>}
            {coverageExportHistoryPage?.has_more && coverageExportHistoryPage.next_cursor && <div className="flex justify-center"><button type="button" disabled={coverageExportHistoryLoading} onClick={() => void loadIdentityCoverageExports(selected.user_id, coverageExportHistoryPage.next_cursor, true)} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{coverageExportHistoryLoading ? "Cargando…" : "Cargar más exportaciones"}</button></div>}
            {coverageExportRegisterError && <p role="alert" className="text-xs text-rose-200">{coverageExportRegisterError}</p>}
          </section>
          <section className="space-y-3 rounded-lg border border-emerald-200/20 bg-emerald-950/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h5 className="font-semibold text-emerald-100">Línea de tiempo consolidada</h5>
                <p className="text-xs text-slate-400">Orden cronológico descendente de eventos cargados por actor_user_id exacto y por target_type = membership + target_id exacto de cada membresía.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400">{consolidatedTimeline.length} eventos únicos</span>
                <button type="button" disabled={filteredTimeline.length === 0} onClick={() => exportConsolidatedIdentityTimelineCsv({
                  identity: selected,
                  entries: filteredTimeline,
                  loadedUniqueCount: consolidatedTimeline.length,
                  filters: { origin: timelineOriginFilter, action: timelineActionFilter, outcome: timelineOutcomeFilter },
                  actorLoaded: activityLoaded,
                  actorHasMore: activityHasMore,
                  actorError: activityError,
                  memberships: relatedMemberships,
                  membershipSnapshots: membershipAuditSnapshots,
                  membershipsHasMore: Boolean(relatedPage?.has_more),
                  membershipsLoading: relatedLoading,
                  membershipsError: relatedError,
                })} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 text-xs font-semibold text-emerald-100 disabled:opacity-40">Exportar CSV ({filteredTimeline.length})</button>
              </div>
            </div>
            {timelinePartial && <p className="rounded-lg border border-amber-200/20 bg-amber-200/[0.06] p-2 text-xs text-amber-100">Cobertura parcial: se muestran únicamente los eventos actualmente cargados. Hay consultas sin completar, errores o páginas pendientes en uno o más orígenes. Cada origen conserva su paginación independiente.</p>}
            <div className="grid gap-2 rounded-lg border border-white/10 bg-black/15 p-3 md:grid-cols-4">
              <label className="space-y-1 text-xs font-semibold text-slate-300">
                Origen
                <select value={timelineOriginFilter} onChange={event => setTimelineOriginFilter(event.target.value as "all" | "actor" | "membership")} className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white">
                  <option value="all">Todos los orígenes</option>
                  <option value="actor">Actor Auth</option>
                  <option value="membership">Membresía exacta</option>
                </select>
              </label>
              <label className="space-y-1 text-xs font-semibold text-slate-300">
                Acción
                <select value={timelineActionFilter} onChange={event => setTimelineActionFilter(event.target.value)} className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white">
                  <option value="">Todas las acciones cargadas</option>
                  {timelineActions.map(action => <option key={action} value={action}>{action}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-xs font-semibold text-slate-300">
                Resultado
                <select value={timelineOutcomeFilter} onChange={event => setTimelineOutcomeFilter(event.target.value)} className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white">
                  <option value="">Todos los resultados cargados</option>
                  {timelineOutcomes.map(outcome => <option key={outcome} value={outcome}>{outcome}</option>)}
                </select>
              </label>
              <div className="flex items-end">
                <button type="button" onClick={() => { setTimelineOriginFilter("all"); setTimelineActionFilter(""); setTimelineOutcomeFilter(""); }} className="w-full rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200">Limpiar filtros</button>
              </div>
              <p className="text-xs text-slate-500 md:col-span-4">Filtros locales sobre {consolidatedTimeline.length} eventos únicos ya cargados; no generan consultas ni modifican la paginación. Coincidencias visibles: {filteredTimeline.length}.</p>
            </div>

            {!timelinePartial && <p className="text-xs text-slate-500">No hay páginas pendientes en las consultas cargadas. La línea de tiempo sigue limitada a las membresías y páginas consultadas en esta sesión.</p>}
            {consolidatedTimeline.length === 0 && <p className="text-sm text-slate-500">Todavía no hay eventos cargados para consolidar. Expandí la actividad de las membresías y cargá sus páginas por separado.</p>}
            {consolidatedTimeline.length > 0 && filteredTimeline.length === 0 && <p className="text-sm text-slate-500">Ningún evento cargado coincide con los filtros seleccionados.</p>}
            {filteredTimeline.length > 0 && <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-xs">
                <thead className="text-slate-400"><tr><th className="p-2">Fecha</th><th className="p-2">Origen exacto</th><th className="p-2">Acción</th><th className="p-2">Resultado</th><th className="p-2">Objetivo registrado</th><th className="p-2">Detalle</th></tr></thead>
                <tbody>{filteredTimeline.map(entry => <tr key={entry.event.id} className="border-t border-white/10 align-top">
                  <td className="p-2 whitespace-nowrap text-slate-400">{dateTime(entry.event.occurred_at)}</td>
                  <td className="p-2 text-slate-300">
                    {entry.actorRelation && <span className="mb-1 inline-block rounded border border-cyan-200/20 px-2 py-1 text-cyan-100">Actor Auth · {selected.user_id}</span>}
                    {entry.membershipRelations.map(relation => <span key={relation.membershipId} className="mb-1 block rounded border border-emerald-200/20 px-2 py-1 text-emerald-100">{relation.institutionName} · membership {relation.membershipId}</span>)}
                  </td>
                  <td className="p-2 text-slate-200">{entry.event.action}</td>
                  <td className="p-2 text-slate-300">{entry.event.outcome}</td>
                  <td className="p-2 text-slate-400">{entry.event.target_type || "—"}{entry.event.target_id ? <span className="block break-all font-mono text-[10px]">{entry.event.target_id}</span> : null}</td>
                  <td className="p-2"><button type="button" onClick={() => void openAuditDetail(entry.event.id)} className="rounded-lg border border-cyan-200/25 px-2.5 py-1.5 font-semibold text-cyan-100">Ver evento</button></td>
                </tr>)}</tbody>
              </table>
            </div>}
            <p className="text-xs text-slate-500">Un mismo event_id se muestra una sola vez. Si el mismo registro cumple más de una relación consultada, se conservan todas las clasificaciones exactas verificadas. No se buscan relaciones en correo, nombres ni metadata.</p>
          </section>
          <section className="space-y-3 rounded-lg border border-white/10 bg-black/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h5 className="font-semibold text-white">Actividad auditada de esta identidad</h5><p className="text-xs text-slate-400">Vinculación exacta por actor_user_id = {selected.user_id}. No incluye operaciones donde la identidad solo sea objetivo o destinataria.</p></div>
              <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-slate-400">{activity.length} eventos cargados</span><button type="button" disabled={!activity.length && !Object.values(membershipAuditSnapshots).some(snapshot => snapshot.loaded || snapshot.error)} onClick={() => void exportIdentityAuditCsv(selected, activity, activityHasMore, relatedMemberships, membershipAuditSnapshots, Boolean(relatedPage?.has_more))} className="rounded-lg border border-emerald-200/25 px-3 py-1.5 text-xs font-semibold text-emerald-100 disabled:opacity-40">Exportar actividad CSV</button></div>
            </div>
            {activityError && <p role="alert" className="text-sm text-rose-200">{activityError}</p>}
            {activityLoading && <p className="text-sm text-slate-400">Consultando eventos de auditoría…</p>}
            {!activityLoading && !activity.length && !activityError && <p className="text-sm text-slate-500">No se encontraron eventos donde esta cuenta Auth figure como actor en la consulta disponible.</p>}
            {activity.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-slate-400"><tr><th className="p-2">Fecha</th><th className="p-2">Acción</th><th className="p-2">Resultado</th><th className="p-2">Objetivo registrado</th><th className="p-2">Institución</th><th className="p-2">Detalle</th></tr></thead><tbody>{activity.map(event => <tr key={event.id} className="border-t border-white/10"><td className="p-2 whitespace-nowrap text-slate-400">{dateTime(event.occurred_at)}</td><td className="p-2 text-slate-200">{event.action}</td><td className="p-2 text-slate-300">{event.outcome}</td><td className="p-2 text-slate-400">{event.target_type || "—"}{event.target_id ? <span className="block break-all font-mono text-[10px]">{event.target_id}</span> : null}</td><td className="p-2 break-all text-slate-400">{event.institution_id || "Global / no informado"}</td><td className="p-2"><button type="button" onClick={() => void openAuditDetail(event.id)} className="rounded-lg border border-cyan-200/25 px-2.5 py-1.5 font-semibold text-cyan-100">Ver evento</button></td></tr>)}</tbody></table></div>}
            {activityHasMore && <p className="text-xs text-amber-200">Hay más eventos de actor pendientes. La cobertura mostrada es parcial hasta cargar las páginas siguientes.</p>}
            {activityHasMore && activityCursor && <div className="flex justify-center"><button type="button" disabled={activityLoading} onClick={() => void loadIdentityActivity(selected.user_id, activityCursor, true)} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{activityLoading ? "Cargando…" : "Cargar más actividad"}</button></div>}
            {!auditDetailIdentityUserId && (auditDetailLoading || auditDetailError || auditDetail) && <div className="space-y-2 rounded-lg border border-cyan-200/15 bg-cyan-950/20 p-3"><div className="flex items-center justify-between gap-2"><h6 className="text-sm font-semibold text-cyan-100">Detalle de evento (lectura auditada)</h6><button type="button" onClick={() => { setAuditDetail(null); setAuditDetailIdentityUserId(null); setAuditDetailError(""); }} className="text-xs text-slate-400">Cerrar</button></div>{auditDetailLoading && <p className="text-xs text-slate-400">Consultando detalle…</p>}{auditDetailError && <p role="alert" className="text-xs text-rose-200">{auditDetailError}</p>}{auditDetail && <><dl className="grid gap-2 sm:grid-cols-2">{field("ID", auditDetail.id)}{field("Fecha", dateTime(auditDetail.occurred_at))}{field("Actor Auth", auditDetail.actor_user_id)}{field("Acción", auditDetail.action)}{field("Resultado", auditDetail.outcome)}{field("Objetivo", [auditDetail.target_type, auditDetail.target_id].filter(Boolean).join(" / "))}{field("Institución", auditDetail.institution_id)}{field("Motivo", auditDetail.reason)}{field("Request ID", auditDetail.request_id)}{auditDetail.action === "platform.identity.coverage.export.registered" ? <>{field("Identidad Auth objetivo exacta", auditDetail.target_type === "auth_user" ? auditDetail.target_id : "Tipo de objetivo inesperado")}{field("Alcance", String(auditDetail.metadata_redacted?.scope ?? "No informado"))}{field("Formato", String(auditDetail.metadata_redacted?.format ?? "No informado"))}<div className="sm:col-span-2"><dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Conteos registrados</dt><dd className="mt-1 overflow-x-auto rounded bg-black/20 p-2 font-mono text-xs text-slate-300"><pre className="whitespace-pre-wrap">{JSON.stringify(auditDetail.metadata_redacted?.counts ?? {}, null, 2)}</pre></dd></div><p className="sm:col-span-2 text-xs text-amber-200">Este evento acredita el registro del manifiesto en la bitácora. No acredita ni permite inferir que el navegador haya completado o conservado la descarga CSV.</p></> : null}<div className="sm:col-span-2"><dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Metadata redactada</dt><dd className="mt-1 overflow-x-auto rounded bg-black/20 p-2 font-mono text-xs text-slate-300"><pre className="whitespace-pre-wrap">{JSON.stringify(auditDetail.metadata_redacted ?? {}, null, 2)}</pre></dd></div></dl></>}</div>}
            <p className="text-xs text-amber-200">La actividad se divide en dos relaciones verificables: actor_user_id exacto para acciones realizadas por la cuenta y target_type = membership + target_id exacto para eventos dirigidos a cada membresía. Eventos cuyo vínculo solo aparezca en metadata no se atribuyen. Ambas consultas son paginadas y registran su propia lectura en la bitácora.</p>
          </section>
          <p className="text-xs text-slate-500">La vista no permite modificar la cuenta Auth, el perfil personal ni ninguna membresía. Cada ámbito conserva su aislamiento institucional y requiere un contrato de escritura independiente.</p>
        </section>
      )}
    </section>
  );
}

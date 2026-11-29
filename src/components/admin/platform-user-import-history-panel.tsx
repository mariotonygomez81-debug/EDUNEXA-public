"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type ImportRole = { key: string; label: string };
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
  reason?: string | null;
  request_id?: string | null;
  outcome: string;
};
type AuditDetail = AuditRow & { metadata_redacted: Record<string, unknown> | unknown[] | null };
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

  useEffect(() => {
    let cancelled = false;
    setRoles([]);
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
          next[result.key] = {
            events,
            cursor: result.events.at(-1) ? { occurred_at: result.events.at(-1)!.occurred_at, id: result.events.at(-1)!.id } : previous.cursor,
            hasMore: result.events.length === 50,
          };
        }
        return next;
      });
      if (reset) setDetails({});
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
    if (detailRequests.current[eventId]) return detailRequests.current[eventId];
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

  const allEvents = useMemo(() => {
    const merged = new Map<string, AuditRow>();
    for (const key of ["validation", "request", "result"] as const) for (const event of feeds[key].events) merged.set(event.id, event);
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
      const requestId = details[event.id]?.request_id ?? event.request_id ?? null;
      const key = requestId || `evento:${event.id}`;
      groups.set(key, [...(groups.get(key) ?? []), event]);
    }
    return Array.from(groups.entries()).map(([requestId, events]) => ({ requestId, events }));
  }, [visibleEvents, details]);

  async function prepareGrouping() {
    setGroupByRequest(true);
    await Promise.all(visibleEvents.filter(event => !details[event.id]).map(event => ensureDetail(event.id)));
  }

  async function exportLoadedEvents() {
    if (!visibleEvents.length) return;
    const fetchedDetails = await Promise.all(visibleEvents.map(event => ensureDetail(event.id)));
    const detailById = { ...details };
    visibleEvents.forEach((event, index) => { if (fetchedDetails[index]) detailById[event.id] = fetchedDetails[index]!; });
    const rows = [
      ["evento_id","fecha_hora","accion","resultado","institucion_id","solicitud_id","actor_id","destino_id","motivo","metadata"],
      ...visibleEvents.map(event => {
        const detail = detailById[event.id];
        return [
          event.id,event.occurred_at,event.action,event.outcome,event.institution_id,
          detail?.request_id ?? event.request_id ?? "",event.actor_user_id,event.target_id,
          detail?.reason ?? "",JSON.stringify(detail?.metadata_redacted ?? {}),
        ];
      }),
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

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-slate-950/70 p-5">
      <div>
        <p className="text-[11px] font-bold tracking-[0.18em] text-cyan-200">TRAZABILIDAD DE IMPORTACIONES</p>
        <h2 className="mt-1 text-xl font-bold text-white">Historial CSV por institución</h2>
        <p className="mt-1 text-sm text-slate-400">Consulta los eventos de validación, solicitud y resultado registrados en la auditoría append-only.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs text-slate-300">Institución
          <select value={institutionId} onChange={event => { setInstitutionId(event.target.value); setFeeds(emptyFeeds()); setDetails({}); }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white">
            {activeInstitutions.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-300">Perfil
          <select value={roleKey} onChange={event => setRoleKey(event.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white">
            <option value="all">Todos los perfiles</option>
            {roles.map(role => <option key={role.key} value={role.key}>{role.label}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-300">Desde
          <input type="date" value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white"/>
        </label>
        <label className="text-xs text-slate-300">Hasta
          <input type="date" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 p-2 text-sm text-white"/>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void loadHistory(true)} disabled={!institutionId || loading || loadingMore} className="rounded-lg border border-cyan-200/20 px-4 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">{loading ? "Consultando…" : "Consultar historial"}</button>
        <button type="button" onClick={() => void prepareGrouping()} disabled={!visibleEvents.length || loading || loadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">Agrupar por solicitud</button>
        <button type="button" onClick={() => void exportLoadedEvents()} disabled={!visibleEvents.length || loading || loadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">Exportar eventos cargados CSV</button>
        {hasMore && <span className="self-center text-xs text-amber-200">Hay más páginas disponibles</span>}
      </div>
      <p className="text-[11px] text-slate-500">Los cursores de validación, solicitud y resultado son independientes. El filtro de fechas se aplica a los eventos ya cargados; usa «Cargar más» para ampliar el período consultado. El filtro de perfil se envía al buscador de auditoría.</p>
      {error && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="text-xs text-slate-300">{notice}</p>}
      <div className="space-y-3">
        {groupByRequest ? grouped.map(group => (
          <div key={group.requestId} className="rounded-xl border border-white/10 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><strong className="text-sm text-white">Solicitud</strong><code className="break-all text-xs text-cyan-100">{group.requestId.startsWith("evento:") ? "Sin ID de solicitud disponible" : group.requestId}</code></div>
            <EventRows events={group.events} details={details} onDetail={ensureDetail}/>
          </div>
        )) : <EventRows events={visibleEvents} details={details} onDetail={ensureDetail}/>}
        {!visibleEvents.length && !loading && <p className="rounded-lg border border-white/10 p-4 text-sm text-slate-400">No hay eventos cargados que coincidan con los filtros.</p>}
      </div>
      {hasMore && <div className="text-center"><button type="button" onClick={() => void loadHistory(false)} disabled={loadingMore || loading} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{loadingMore ? "Cargando…" : "Cargar más eventos por tipo"}</button></div>}
      <p className="text-[11px] text-slate-500">Se muestran y exportan únicamente eventos devueltos por la auditoría. No se generan filas sintéticas ni se infiere un estado cuando falta un evento.</p>
    </section>
  );
}

function EventRows({ events, details, onDetail }: {
  events: AuditRow[];
  details: Record<string, AuditDetail>;
  onDetail: (id: string) => Promise<AuditDetail | null>;
}) {
  return <div className="space-y-2">
    {events.map(event => {
      const detail = details[event.id];
      const metadata = metadataObject(detail?.metadata_redacted);
      const roleKey = typeof metadata.role_key === "string" ? metadata.role_key : null;
      const rowNumber = typeof metadata.row_number === "number" ? metadata.row_number : null;
      const rowStatus = typeof metadata.status === "string" ? metadata.status : null;
      return <article key={event.id} className="rounded-lg border border-white/[0.08] bg-slate-900/60 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-all text-xs font-semibold text-white">{event.action}</p>
            <p className="mt-1 text-xs text-slate-400">{dateLabel(event.occurred_at)} · {event.outcome}</p>
            <p className="mt-1 text-[11px] text-slate-500">{roleKey ? `Perfil: ${roleKey}` : "Perfil disponible en detalle"}{rowNumber !== null ? ` · Fila CSV: ${rowNumber}` : ""}{rowStatus ? ` · Validación: ${rowStatus}` : ""}</p>
          </div>
          <button type="button" onClick={() => void onDetail(event.id)} className="shrink-0 rounded-lg border border-white/10 px-3 py-2 text-xs text-cyan-100">{detail ? "Detalle cargado" : "Ver detalle"}</button>
        </div>
        {detail && <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          <div><dt className="text-slate-500">ID de solicitud</dt><dd className="break-all text-slate-200">{detail.request_id || "No informado en el evento"}</dd></div>
          <div><dt className="text-slate-500">Destino</dt><dd className="break-all text-slate-200">{detail.target_id || "No informado"}</dd></div>
          {detail.reason && <div className="sm:col-span-2"><dt className="text-slate-500">Motivo / detalle</dt><dd className="whitespace-pre-wrap text-slate-200">{detail.reason}</dd></div>}
          <div className="sm:col-span-2"><dt className="text-slate-500">Metadatos auditados</dt><dd className="mt-1 overflow-x-auto rounded bg-slate-950 p-2 text-slate-300"><pre className="whitespace-pre-wrap break-all">{JSON.stringify(detail.metadata_redacted ?? {}, null, 2)}</pre></dd></div>
        </dl>}
      </article>;
    })}
  </div>;
}

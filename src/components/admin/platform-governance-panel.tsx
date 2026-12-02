"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Download, KeyRound, Loader2, RefreshCw, ShieldCheck } from "lucide-react";

type Superadmin = { user_id: string; email: string | null; created_at: string; last_sign_in_at: string | null };
type ChangeRequest = {
  request_id: string; target_user_id: string; target_email: string | null;
  requested_action: "grant" | "revoke"; requested_by: string; requested_by_email: string | null;
  approved_by: string | null; approved_by_email: string | null; executed_by: string | null;
  status: string; reason: string; created_at: string; approved_at: string | null;
  completed_at: string | null; failure_code: string | null;
};
type AuditEvent = {
  id: string; occurred_at: string; actor_user_id: string; action: string;
  target_type: string; target_id: string | null; institution_id: string | null;
  reason: string; request_id: string; outcome: string; metadata_redacted: Record<string, unknown>;
};

const statusLabel: Record<string,string> = {
  pending: "Pendiente de aprobación", approved: "Aprobada · lista para ejecutar",
  executing: "En ejecución", completed: "Completada", failed: "Fallida", rejected: "Rechazada",
};
const dateLabel = (value: string | null) => value
  ? new Intl.DateTimeFormat("es-AR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value))
  : "—";

const AUDIT_PAGE_SIZE = 30;
const auditCsvCell = (value: unknown) => {
  const text = value === null || value === undefined
    ? ""
    : typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  return `"${text.replace(/"/g, '""')}"`;
};

export default function PlatformGovernancePanel({ mode = "all", initialAuditSearch = "" }: { mode?: "all" | "audit" | "security"; initialAuditSearch?: string } = {}) {
  const [superadmins,setSuperadmins] = useState<Superadmin[]>([]);
  const [requests,setRequests] = useState<ChangeRequest[]>([]);
  const [events,setEvents] = useState<AuditEvent[]>([]);
  const [targetUserId,setTargetUserId] = useState("");
  const [action,setAction] = useState<"grant"|"revoke">("grant");
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState("");
  const [loading,setLoading] = useState(false);
  const [message,setMessage] = useState("");
  const [loadError,setLoadError] = useState("");
  const [retryKeys,setRetryKeys] = useState<Record<string,string>>({});
  const [auditSearch,setAuditSearch] = useState(initialAuditSearch);
  const [auditInstitution,setAuditInstitution] = useState("");
  const [auditAction,setAuditAction] = useState("");
  const [auditActor,setAuditActor] = useState("");
  const [auditOutcome,setAuditOutcome] = useState("");
  const [auditHasMore,setAuditHasMore] = useState(false);
  const [auditLoadingMore,setAuditLoadingMore] = useState(false);
  const [auditError,setAuditError] = useState("");
  const [selectedAuditEvent,setSelectedAuditEvent] = useState<AuditEvent|null>(null);

  const refresh = useCallback(async () => {
    setLoading(true); setLoadError("");
    try {
      const responses: Response[] = [];
      if (mode !== "audit") {
        responses.push(
          await fetch("/api/platform/superadmins",{cache:"no-store"}),
          await fetch("/api/platform/superadmins/requests?limit=50",{cache:"no-store"}),
        );
      }
      if (mode !== "security") {
        responses.push(await fetch(`/api/platform/audit?${new URLSearchParams({
          limit:String(AUDIT_PAGE_SIZE + 1),
          ...(auditSearch.trim()?{search:auditSearch.trim()}:{}),
          ...(auditInstitution.trim()?{institutionId:auditInstitution.trim()}:{}),
          ...(auditAction.trim()?{action:auditAction.trim()}:{}),
          ...(auditActor.trim()?{actorUserId:auditActor.trim()}:{}),
          ...(auditOutcome?{outcome:auditOutcome}:{}),
        }).toString()}`,{cache:"no-store"}));
      }
      if(responses.some(response=>!response.ok)) throw new Error("No se pudo consultar el registro solicitado. Verificá que las migraciones versionadas estén disponibles en el entorno.");
      let responseIndex = 0;
      if (mode !== "audit") {
        const [adminsData,requestsData] = await Promise.all(responses.slice(0,2).map(response=>response.json()));
        setSuperadmins(Array.isArray(adminsData.superadmins)?adminsData.superadmins:[]);
        setRequests(Array.isArray(requestsData.requests)?requestsData.requests:[]);
        responseIndex = 2;
      }
      if (mode !== "security") {
        const auditData = await responses[responseIndex].json();
        const auditRows=Array.isArray(auditData.events)?auditData.events:[];
        setEvents(auditRows.slice(0,AUDIT_PAGE_SIZE));
        setAuditHasMore(auditRows.length>AUDIT_PAGE_SIZE);
        setAuditError("");
        setSelectedAuditEvent(null);
      }
    } catch(error) {
      setLoadError(error instanceof Error?error.message:"No se pudo actualizar la consola.");
    } finally { setLoading(false); }
  },[mode,auditSearch,auditInstitution,auditAction,auditActor,auditOutcome]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 350);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  async function loadMoreAuditEvents() {
    if (!auditHasMore || auditLoadingMore || events.length === 0) return;
    const last = events[events.length - 1];
    const params = new URLSearchParams({
      limit: String(AUDIT_PAGE_SIZE + 1),
      before: last.occurred_at,
      beforeId: last.id,
      ...(auditSearch.trim() ? { search: auditSearch.trim() } : {}),
      ...(auditInstitution.trim() ? { institutionId: auditInstitution.trim() } : {}),
      ...(auditAction.trim() ? { action: auditAction.trim() } : {}),
      ...(auditActor.trim() ? { actorUserId: auditActor.trim() } : {}),
      ...(auditOutcome ? { outcome: auditOutcome } : {}),
    });
    setAuditLoadingMore(true);
    setAuditError("");
    try {
      const response = await fetch(`/api/platform/audit?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cargar la página siguiente.");
      const rows: AuditEvent[] = Array.isArray(data.events) ? data.events : [];
      const visibleRows = rows.slice(0,AUDIT_PAGE_SIZE);
      setEvents(current => {
        const known = new Set(current.map(item => item.id));
        return [...current,...visibleRows.filter(item => !known.has(item.id))];
      });
      setAuditHasMore(rows.length > AUDIT_PAGE_SIZE);
    } catch (error) {
      setAuditError(error instanceof Error ? error.message : "No se pudo cargar la página siguiente.");
    } finally {
      setAuditLoadingMore(false);
    }
  }

  function exportLoadedAuditEvents() {
    if (events.length === 0) return;
    const columns: (keyof AuditEvent)[] = [
      "id","occurred_at","actor_user_id","action","target_type","target_id",
      "institution_id","reason","request_id","outcome","metadata_redacted",
    ];
    const csv = [
      columns.map(auditCsvCell).join(","),
      ...events.map(event => columns.map(column => auditCsvCell(event[column])).join(",")),
    ].join("\r\n");
    const blob = new Blob(["\uFEFF",csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `edunexa-auditoria-eventos-cargados-${new Date().toISOString().replace(/[:.]/g,"-")}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function send(url:string,body?:Record<string,unknown>) {
    const operationKey=url+":"+JSON.stringify(body??{});
    const idempotencyKey=retryKeys[operationKey]??crypto.randomUUID();
    if(!retryKeys[operationKey]) setRetryKeys(current=>({...current,[operationKey]:idempotencyKey}));
    setBusy(url); setMessage("");
    try {
      const response=await fetch(url,{
        method:"POST",
        headers:{"Content-Type":"application/json","Idempotency-Key":idempotencyKey},
        ...(body?{body:JSON.stringify(body)}:{}),
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(typeof data.error==="string"?data.error:"La operación fue rechazada.");
      setRetryKeys(current=>{const next={...current};delete next[operationKey];return next;});
      setMessage("Operación registrada. Se actualizó el estado del control global.");
      await refresh();
      return true;
    } catch(error) {
      setMessage(error instanceof Error?error.message:"No se pudo completar la operación. Si el resultado es incierto, reintentá sin modificar los datos para reutilizar la misma clave idempotente.");
      return false;
    } finally { setBusy(""); }
  }

  async function requestChange(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId.trim())
      || reason.trim().length<12) return;
    const ok=await send("/api/platform/superadmins/requests",{
      targetUserId:targetUserId.trim(),action,reason:reason.trim(),
    });
    if(ok){setTargetUserId("");setReason("");}
  }

  const selectedAuditTrail = selectedAuditEvent
    ? [...events.filter((event) => (
        (selectedAuditEvent.request_id && event.request_id === selectedAuditEvent.request_id)
        || (selectedAuditEvent.target_id && event.target_id === selectedAuditEvent.target_id && event.target_type === selectedAuditEvent.target_type)
      )).filter((event, index, rows) => rows.findIndex((candidate) => candidate.id === event.id) === index),
      ...(events.some((event) => event.id === selectedAuditEvent.id) ? [] : [selectedAuditEvent])]
      .sort((left, right) => new Date(left.occurred_at).getTime() - new Date(right.occurred_at).getTime())
    : [];
  const inputClass="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-cyan-300/40 focus:outline-none";
  return <div className="space-y-6">
    {mode !== "audit" && (
    <section id="superadmin-governance" className="scroll-mt-6 space-y-4 rounded-2xl border border-amber-200/15 bg-amber-950/15 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-[11px] font-bold tracking-[.16em] text-amber-200">GOBIERNO DE PRIVILEGIOS GLOBALES</p><h2 className="mt-1 text-xl font-bold text-white">Superadministradores</h2><p className="mt-1 text-sm text-slate-400">Las altas y revocaciones se solicitan, aprueban por otra persona y ejecutan en una operación auditada.</p></div>
        <button type="button" onClick={()=>void refresh()} disabled={loading||!!busy} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14} className={loading?"animate-spin":""}/>Actualizar</button>
      </div>
      {loadError&&<p role="alert" className="rounded-lg border border-amber-200/20 bg-amber-200/5 p-3 text-sm text-amber-100">{loadError}</p>}
      {message&&<p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/5 p-3 text-sm text-cyan-100">{message}</p>}
      <form onSubmit={requestChange} className="grid gap-3 rounded-xl border border-white/10 bg-slate-950/50 p-4 md:grid-cols-[1.2fr_.7fr_1.5fr_auto]">
        <label className="space-y-1"><span className="text-xs text-slate-300">UUID de usuario existente</span><input className={inputClass} value={targetUserId} onChange={e=>setTargetUserId(e.target.value)} placeholder="UUID de Supabase Auth" required/></label>
        <label className="space-y-1"><span className="text-xs text-slate-300">Acción solicitada</span><select className={inputClass} value={action} onChange={e=>setAction(e.target.value as "grant"|"revoke")}><option value="grant">Otorgar privilegio</option><option value="revoke">Revocar privilegio</option></select></label>
        <label className="space-y-1"><span className="text-xs text-slate-300">Motivo (mínimo 12 caracteres)</span><input className={inputClass} value={reason} onChange={e=>setReason(e.target.value)} minLength={12} maxLength={1000} placeholder="Justificación administrativa" required/></label>
        <button type="submit" disabled={!!busy||loading} className="self-end rounded-lg bg-amber-300 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50"><KeyRound size={14} className="mr-1 inline"/>{busy==="/api/platform/superadmins/requests"?"Registrando…":"Solicitar"}</button>
      </form>
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-white">Privilegios activos · {superadmins.length}</h3>
          {superadmins.length===0?<p className="rounded-xl border border-white/10 p-4 text-sm text-slate-500">No hay datos disponibles o no se pudo consultar el registro.</p>:superadmins.map(item=><article key={item.user_id} className="rounded-xl border border-white/10 bg-slate-950/40 p-3"><p className="text-sm font-semibold text-white">{item.email||"Usuario sin correo"}</p><p className="mt-1 break-all font-mono text-[10px] text-slate-500">{item.user_id}</p><p className="mt-1 text-xs text-slate-500">Último acceso: {dateLabel(item.last_sign_in_at)}</p></article>)}
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-white">Solicitudes de cambio · {requests.length}</h3>
          {requests.length===0?<p className="rounded-xl border border-white/10 p-4 text-sm text-slate-500">No hay solicitudes registradas.</p>:requests.map(item=><article key={item.request_id} className="rounded-xl border border-white/10 bg-slate-950/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold text-white">{item.requested_action==="grant"?"Alta de Superadministrador":"Revocación de privilegio"}</span><span className="rounded-full border border-white/10 px-2 py-1 text-[10px] text-slate-300">{statusLabel[item.status]||item.status}</span></div>
            <p className="mt-2 text-xs text-slate-300">Destino: {item.target_email||item.target_user_id}</p>
            <p className="mt-1 text-xs text-slate-500">Solicitó: {item.requested_by_email||item.requested_by} · {dateLabel(item.created_at)}</p>
            <p className="mt-2 text-xs leading-5 text-slate-400">{item.reason}</p>
            <div className="mt-2 grid gap-1 text-[10px] text-slate-500 sm:grid-cols-2">
              <p>Aprobó: {item.approved_by_email||item.approved_by||"Sin aprobación registrada"}</p>
              <p>Fecha de aprobación: {dateLabel(item.approved_at)}</p>
              <p>Ejecutó: {item.executed_by||"Sin ejecución registrada"}</p>
              <p>Fecha de finalización: {dateLabel(item.completed_at)}</p>
            </div>
            {item.failure_code&&<p className="mt-2 text-xs text-rose-200">Código de fallo: {item.failure_code}</p>}
            {item.status==="pending"&&<button type="button" disabled={!!busy} onClick={()=>{const accepted=window.confirm(`APROBAR CAMBIO DE PRIVILEGIOS\n\nAcción: ${item.requested_action==="grant"?"otorgar":"revocar"} Superadministrador\nUsuario destino: ${item.target_email||item.target_user_id}\nSolicitante: ${item.requested_by_email||item.requested_by}\nMotivo: ${item.reason}\n\nLa aprobación queda registrada y no ejecuta el cambio. Debe aprobar una persona distinta del solicitante. ¿Confirmás?`);if(accepted)void send(`/api/platform/superadmins/requests/${item.request_id}/approve`);}} className="mt-3 rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50"><ShieldCheck size={13} className="mr-1 inline"/>Revisar y aprobar como segundo responsable</button>}
            {item.status==="approved"&&<button type="button" disabled={!!busy} onClick={()=>{const accepted=window.confirm(`EJECUTAR CAMBIO DE PRIVILEGIOS APROBADO\n\nAcción: ${item.requested_action==="grant"?"otorgar":"revocar"} Superadministrador\nUsuario destino: ${item.target_email||item.target_user_id}\nSolicitó: ${item.requested_by_email||item.requested_by}\nAprobó: ${item.approved_by_email||item.approved_by||"No informado"}\nMotivo: ${item.reason}\n\nEsta operación modifica privilegios globales y quedará auditada. ¿Confirmás la ejecución?`);if(accepted)void send(`/api/platform/superadmins/requests/${item.request_id}/execute`);}} className="mt-3 rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">{busy.endsWith("/execute")?"Ejecutando…":"Revisar y ejecutar cambio"}</button>}
          </article>)}
        </div>
      </div>
    </section>

    )}

    {mode !== "security" && (
    <section id="global-audit" className="scroll-mt-6 space-y-4 rounded-2xl border border-cyan-200/15 bg-cyan-950/15 p-5">
      <div className="flex items-center gap-3"><Activity size={20} className="text-cyan-200"/><div><p className="text-[11px] font-bold tracking-[.16em] text-cyan-200">TRAZABILIDAD INTEGRAL</p><h2 className="text-xl font-bold text-white">Auditoría global</h2><p className="mt-1 text-sm text-slate-400">Registro append-only de operaciones privilegiadas, con actor, motivo, resultado y correlación.</p></div></div>
      <div className="grid gap-2 rounded-xl border border-white/10 bg-slate-950/40 p-3 md:grid-cols-5">
        <input aria-label="Buscar en auditoría" placeholder="Buscar texto…" value={auditSearch} onChange={e=>setAuditSearch(e.target.value)} className={inputClass}/>
        <input aria-label="Filtrar institución" placeholder="UUID institución" value={auditInstitution} onChange={e=>setAuditInstitution(e.target.value)} className={inputClass}/>
        <input aria-label="Filtrar acción" placeholder="Acción exacta" value={auditAction} onChange={e=>setAuditAction(e.target.value)} className={inputClass}/>
        <input aria-label="Filtrar actor" placeholder="UUID actor" value={auditActor} onChange={e=>setAuditActor(e.target.value)} className={inputClass}/>
        <select aria-label="Filtrar resultado" value={auditOutcome} onChange={e=>setAuditOutcome(e.target.value)} className={inputClass}>
          <option value="">Todos los resultados</option><option value="success">Correcto</option><option value="rejected">Rechazado</option><option value="started">Iniciado</option><option value="failed">Fallido</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] text-slate-300">{events.length} eventos cargados en esta consulta</p>
          <p className="text-[10px] text-slate-500">{auditHasMore ? "Hay más resultados disponibles. La exportación incluye únicamente los eventos cargados." : "No hay más páginas según la consulta actual."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={exportLoadedAuditEvents} disabled={events.length===0} className="inline-flex items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-2 text-xs text-cyan-100 disabled:opacity-40"><Download size={13}/>Exportar eventos cargados CSV</button>
          <button type="button" onClick={()=>void refresh()} disabled={loading||!!busy} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">Aplicar filtros</button>
        </div>
      </div>
      {auditError&&<p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-xs text-rose-200">{auditError}</p>}
      {events.length===0?<p className="rounded-xl border border-white/10 p-4 text-sm text-slate-500">No hay eventos para esos filtros.</p>:<div className="space-y-2">{events.map(event=><article key={event.id} className="grid gap-2 rounded-xl border border-white/10 bg-slate-950/40 p-3 md:grid-cols-[170px_1fr_auto]">
        <div><p className="text-xs font-semibold text-white">{dateLabel(event.occurred_at)}</p><p className="mt-1 text-[10px] text-slate-500">{event.outcome}</p></div>
        <div><p className="text-sm font-semibold text-cyan-100">{event.action}</p><p className="mt-1 text-xs text-slate-300">{event.reason}</p><p className="mt-1 break-all font-mono text-[10px] text-slate-600">Actor {event.actor_user_id} · {event.target_type} {event.target_id||""}</p></div>
        <div className="flex flex-wrap items-start gap-2">
          <span className="rounded-full border border-white/10 px-2 py-1 text-[10px] text-slate-400">{event.institution_id?"Institucional":"Global"}</span>
          <button type="button" onClick={async()=>{const response=await fetch(`/api/platform/audit/${event.id}`,{cache:"no-store"});const data=await response.json().catch(()=>({}));if(response.ok)setSelectedAuditEvent(data.event as AuditEvent);else setMessage(typeof data.error==="string"?data.error:"No se pudo abrir el detalle.");}} className="rounded-lg border border-cyan-200/20 px-2 py-1 text-[10px] text-cyan-100">Ver detalle</button>
        </div>
      </article>)}</div>}
      {selectedAuditEvent&&<div className="rounded-xl border border-cyan-200/20 bg-slate-950/70 p-4">
        <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold text-white">Detalle del evento · lectura redactada</h3><button type="button" onClick={()=>setSelectedAuditEvent(null)} className="text-xs text-slate-400">Cerrar</button></div>
        <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
          <div><dt className="text-slate-500">Fecha y hora</dt><dd className="mt-1 text-slate-200">{dateLabel(selectedAuditEvent.occurred_at)}</dd></div>
          <div><dt className="text-slate-500">Resultado</dt><dd className="mt-1 text-slate-200">{selectedAuditEvent.outcome}</dd></div>
          <div><dt className="text-slate-500">Acción</dt><dd className="mt-1 break-all text-slate-200">{selectedAuditEvent.action}</dd></div>
          <div><dt className="text-slate-500">Actor</dt><dd className="mt-1 break-all font-mono text-slate-200">{selectedAuditEvent.actor_user_id}</dd></div>
          <div><dt className="text-slate-500">Objetivo</dt><dd className="mt-1 break-all text-slate-200">{selectedAuditEvent.target_type} · {selectedAuditEvent.target_id||"Sin identificador"}</dd></div>
          <div><dt className="text-slate-500">Institución</dt><dd className="mt-1 break-all font-mono text-slate-200">{selectedAuditEvent.institution_id||"Evento global"}</dd></div>
          <div className="sm:col-span-2"><dt className="text-slate-500">Motivo</dt><dd className="mt-1 whitespace-pre-wrap text-slate-200">{selectedAuditEvent.reason||"No informado en el evento"}</dd></div>
          <div className="sm:col-span-2"><dt className="text-slate-500">ID del evento</dt><dd className="mt-1 break-all font-mono text-slate-300">{selectedAuditEvent.id}</dd></div>
          <div className="sm:col-span-2"><dt className="text-slate-500">ID de correlación / solicitud</dt><dd className="mt-1 break-all font-mono text-slate-300">{selectedAuditEvent.request_id||"No informado"}</dd></div>
        </dl>
        <section className="mt-4 rounded-xl border border-white/10 bg-slate-950/50 p-3">
<div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-semibold text-cyan-100">Cronología de eventos correlacionados</h4><span className="text-[10px] text-slate-500">{selectedAuditTrail.length} eventos encontrados en los registros cargados</span></div>
<p className="mt-1 text-[10px] leading-4 text-slate-500">Se agrupan únicamente eventos que comparten el identificador de solicitud o el mismo objetivo. No se generan etapas si no existe un evento registrado.</p>
<ol className="mt-3 space-y-2">{selectedAuditTrail.map((event) => <li key={event.id} className="grid gap-2 border-l border-cyan-200/20 pl-3 sm:grid-cols-[150px_1fr]">
<div><p className="text-[10px] font-semibold text-slate-300">{dateLabel(event.occurred_at)}</p><p className="mt-1 text-[10px] text-slate-500">{event.outcome}</p></div>
<div><p className="break-all text-xs font-semibold text-cyan-100">{event.action}</p><p className="mt-1 text-[10px] text-slate-400">{event.reason || "Sin motivo registrado"}</p><p className="mt-1 break-all font-mono text-[9px] text-slate-600">Evento {event.id} · Actor {event.actor_user_id}</p>{event.request_id && <p className="mt-1 break-all font-mono text-[9px] text-slate-600">Solicitud {event.request_id}</p>}</div>
</li>)}</ol>
</section>
<div className="mt-3"><p className="text-xs font-semibold text-slate-300">Metadata redactada</p><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/30 p-3 text-[11px] text-slate-400">{JSON.stringify(selectedAuditEvent.metadata_redacted,null,2)}</pre></div>
      </div>}
      {auditHasMore&&events.length>0&&<button type="button" onClick={()=>void loadMoreAuditEvents()} disabled={auditLoadingMore} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">
        {auditLoadingMore?<Loader2 size={13} className="animate-spin"/>:<RefreshCw size={13}/>} Cargar siguiente página
      </button>}
      <p className="text-[11px] text-slate-500">La lectura de la bitácora también queda auditada. El detalle expone únicamente metadata previamente redactada.</p>
    </section>
    )}
  </div>;
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Clock3, KeyRound, RefreshCw, ShieldCheck, Users, FileClock, LockKeyhole } from "lucide-react";

type Superadmin = { user_id?: string; email?: string; created_at?: string; last_sign_in_at?: string | null };
type ChangeRequest = {
  request_id?: string; target_user_id?: string; target_email?: string; requested_action?: string;
  requested_by_email?: string; approved_by_email?: string | null; status?: string;
  reason?: string; created_at?: string; completed_at?: string | null; failure_code?: string | null;
};
type Delegation = {
  id?: string; institution_id?: string; institution_name?: string; status?: string;
  requested_by?: string; approved_by?: string | null; expires_at?: string; created_at?: string;
  reason?: string; module_keys?: string[];
};
type AuditEvent = {
  id?: string; occurred_at?: string; actor_user_id?: string; action?: string;
  target_type?: string; target_id?: string | null; institution_id?: string | null;
  reason?: string; outcome?: string;
};
type SecurityState = { superadmins: Superadmin[]; requests: ChangeRequest[]; delegations: Delegation[]; events: AuditEvent[] };
type LoadState = { superadmins: boolean; requests: boolean; delegations: boolean; events: boolean };

const dateLabel = (value?: string | null) => {
  if (!value) return "Sin registro";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(date);
};
const statusTone = (status?: string) => status === "completed" || status === "active" || status === "success"
  ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-200"
  : status === "failed" || status === "rejected" || status === "suspended"
    ? "border-rose-300/20 bg-rose-300/10 text-rose-200"
    : "border-amber-300/20 bg-amber-300/10 text-amber-200";

export default function PlatformSecurityPanel() {
  const [data, setData] = useState<SecurityState>({ superadmins: [], requests: [], delegations: [], events: [] });
  const [loaded, setLoaded] = useState<LoadState>({ superadmins: false, requests: false, delegations: false, events: false });
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true); setErrors([]);
    const sources = [
      { key: "superadmins" as const, url: "/api/platform/superadmins", field: "superadmins" },
      { key: "requests" as const, url: "/api/platform/superadmins/requests?limit=20", field: "requests" },
      { key: "delegations" as const, url: "/api/platform/delegations", field: "delegations" },
      { key: "events" as const, url: "/api/platform/audit?limit=12", field: "events" },
    ];
    const results = await Promise.all(sources.map(async source => {
      try {
        const response = await fetch(source.url, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "Consulta no disponible.");
        const rows = Array.isArray(payload[source.field]) ? payload[source.field] : [];
        return { key: source.key, rows, error: "" };
      } catch (cause) {
        return { key: source.key, rows: [], error: cause instanceof Error ? cause.message : "Error de consulta." };
      }
    }));
    const next = { ...data };
    const nextLoaded = { ...loaded };
    const nextErrors: string[] = [];
    for (const result of results) {
      next[result.key] = result.rows as never;
      nextLoaded[result.key] = !result.error;
      if (result.error) nextErrors.push(result.key + ": " + result.error);
    }
    setData(next); setLoaded(nextLoaded); setErrors(nextErrors); setUpdatedAt(new Date().toISOString()); setLoading(false);
  }, [data, loaded]);

  // Initial server synchronization; refresh() updates state after its network request.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  const pendingRequests = data.requests.filter(item => item.status === "pending" || item.status === "approved" || item.status === "executing").length;
  const activeDelegations = data.delegations.filter(item => item.status === "active" || item.status === "approved").length;

  return <section id="platform-security" className="scroll-mt-6 space-y-4 rounded-2xl border border-amber-200/15 bg-amber-950/15 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-200/20 bg-amber-200/10 text-amber-200"><ShieldCheck size={20}/></span>
        <div><p className="text-[11px] font-bold tracking-[.16em] text-amber-200">GOBIERNO DE IDENTIDAD Y PRIVILEGIOS</p><h2 className="text-xl font-bold text-white">Seguridad y accesos</h2><p className="mt-1 text-sm text-slate-400">Superadministradores, solicitudes de privilegios, delegaciones y bitácora global.</p></div>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14} className={loading ? "animate-spin" : ""}/>Actualizar</button>
    </header>

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><Users size={17} className="text-cyan-200"/><p className="mt-3 text-2xl font-bold text-white">{loaded.superadmins ? data.superadmins.length : "—"}</p><p className="text-xs text-slate-400">Superadministradores registrados</p></article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><KeyRound size={17} className="text-violet-200"/><p className="mt-3 text-2xl font-bold text-white">{loaded.requests ? pendingRequests : "—"}</p><p className="text-xs text-slate-400">Solicitudes de privilegios pendientes</p></article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><LockKeyhole size={17} className="text-amber-200"/><p className="mt-3 text-2xl font-bold text-white">{loaded.delegations ? activeDelegations : "—"}</p><p className="text-xs text-slate-400">Delegaciones activas o aprobadas</p></article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><Activity size={17} className="text-emerald-200"/><p className="mt-3 text-2xl font-bold text-white">{loaded.events ? data.events.length : "—"}</p><p className="text-xs text-slate-400">Eventos recientes consultados</p></article>
    </div>

    {errors.length > 0 && <div role="alert" className="rounded-xl border border-amber-200/20 bg-amber-200/5 p-3 text-xs leading-5 text-amber-100"><strong>Algunas fuentes no están disponibles.</strong><ul className="mt-1 list-disc pl-5">{errors.map(error => <li key={error}>{error}</li>)}</ul></div>}

    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><Users size={15} className="text-cyan-200"/> Registro de Superadministradores</h3>
        {!loaded.superadmins ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No se pudo cargar el registro.</p> : data.superadmins.length === 0 ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No hay registros disponibles.</p> : data.superadmins.map((item,index) => <article key={item.user_id ?? index} className="rounded-xl border border-white/10 bg-slate-950/45 p-3">
          <p className="break-all text-sm font-semibold text-white">{item.email ?? "Cuenta sin correo visible"}</p>
          <p className="mt-1 text-[11px] text-slate-500">Alta: {dateLabel(item.created_at)} · Último acceso: {dateLabel(item.last_sign_in_at)}</p>
        </article>)}
      </div>
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><KeyRound size={15} className="text-violet-200"/> Solicitudes de privilegios globales</h3>
        {!loaded.requests ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No se pudo cargar el registro.</p> : data.requests.length === 0 ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No hay solicitudes registradas.</p> : data.requests.map((item,index) => <article key={item.request_id ?? index} className="rounded-xl border border-white/10 bg-slate-950/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-white">{item.requested_action === "grant" ? "Alta de privilegio" : item.requested_action === "revoke" ? "Revocación de privilegio" : "Solicitud de acceso"}</p><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(item.status)}`}>{item.status ?? "Estado desconocido"}</span></div>
          <p className="mt-1 break-all text-xs text-slate-300">Cuenta objetivo: {item.target_email ?? item.target_user_id ?? "No informada"}</p>
          <p className="mt-1 text-[11px] text-slate-500">Solicitó: {item.requested_by_email ?? "No informado"} · {dateLabel(item.created_at)}</p>
          {item.reason && <p className="mt-2 text-xs leading-5 text-slate-400">{item.reason}</p>}
          {item.failure_code && <p className="mt-1 text-[11px] text-rose-200">Código: {item.failure_code}</p>}
        </article>)}
      </div>
    </div>

    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><LockKeyhole size={15} className="text-amber-200"/> Accesos delegados</h3>
        {!loaded.delegations ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No se pudo cargar el registro.</p> : data.delegations.length === 0 ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No hay delegaciones registradas.</p> : data.delegations.map((item,index) => <article key={item.id ?? index} className="rounded-xl border border-white/10 bg-slate-950/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-white">{item.institution_name ?? item.institution_id ?? "Institución"}</p><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(item.status)}`}>{item.status ?? "Estado desconocido"}</span></div>
          <p className="mt-1 text-[11px] text-slate-500">Vencimiento: {dateLabel(item.expires_at)}</p>
          {item.reason && <p className="mt-2 text-xs text-slate-400">{item.reason}</p>}
        </article>)}
      </div>
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><FileClock size={15} className="text-emerald-200"/> Bitácora global reciente</h3>
        {!loaded.events ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No se pudo cargar la bitácora.</p> : data.events.length === 0 ? <p className="rounded-xl border border-white/10 p-4 text-xs text-slate-500">No hay eventos disponibles.</p> : data.events.map((item,index) => <article key={item.id ?? index} className="rounded-xl border border-white/10 bg-slate-950/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="break-all text-xs font-semibold text-white">{item.action ?? "Evento"}</p><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(item.outcome)}`}>{item.outcome ?? "Sin resultado"}</span></div>
          <p className="mt-1 text-[11px] text-slate-500">{dateLabel(item.occurred_at)} · Actor: {item.actor_user_id ?? "No informado"}</p>
          {item.reason && <p className="mt-2 text-xs text-slate-400">{item.reason}</p>}
        </article>)}
      </div>
    </div>

    <div className="rounded-xl border border-cyan-200/15 bg-cyan-950/20 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-cyan-100"><ShieldCheck size={16}/> Alcance y protecciones</h3>
      <p className="mt-2 text-xs leading-5 text-slate-400">Este panel utiliza únicamente consultas existentes, protegidas por la autorización global y auditadas por el backend. No modifica roles ni sesiones. La gestión de sesiones activas, factores MFA y detección automática de accesos anómalos todavía no dispone de endpoints confirmados y no se simula.</p>
      <p className="mt-2 inline-flex items-center gap-2 text-[11px] text-slate-500"><Clock3 size={12}/> Última actualización: {dateLabel(updatedAt)}</p>
    </div>
  </section>;
}

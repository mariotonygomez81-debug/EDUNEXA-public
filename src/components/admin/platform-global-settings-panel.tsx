"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Globe2, Languages, LockKeyhole, Network, RefreshCw, Settings2, ShieldCheck } from "lucide-react";

type SettingRow = {
  setting_key: string; setting_value: unknown; value_version: number;
  updated_by: string; updated_at: string; reason: string;
};
type ChangeRequest = {
  id: string; setting_key: string; setting_value: unknown; expected_version: number;
  requested_by: string; approved_by: string | null; status: string; reason: string; created_at: string;
};

const catalogue = [
  { key: "platform.support_contact", label: "Contacto global de soporte", kind: "text", sensitive: false, hint: "Correo o canal de contacto visible." },
  { key: "platform.maintenance_notice", label: "Aviso informativo global", kind: "text", sensitive: false, hint: "Texto informativo; no activa mantenimiento." },
  { key: "defaults.locale", label: "Idioma predeterminado", kind: "text", sensitive: true, hint: "es-AR, es o en. No modifica instituciones existentes." },
  { key: "defaults.timezone", label: "Zona horaria predeterminada", kind: "text", sensitive: true, hint: "Ejemplo: America/Argentina/Buenos_Aires." },
  { key: "platform.feature_defaults", label: "Valores predeterminados de módulos", kind: "json", sensitive: true, hint: "Objeto JSON; solo defaults globales." },
  { key: "platform.upload_limits", label: "Límites de carga", kind: "json", sensitive: true, hint: "Objeto JSON validado por backend." },
  { key: "platform.notification_defaults", label: "Valores predeterminados de notificaciones", kind: "json", sensitive: true, hint: "Objeto JSON; no reemplaza plantillas institucionales." },
  { key: "platform.maintenance_mode", label: "Modo mantenimiento", kind: "boolean", sensitive: true, hint: "Cambio global sensible; requiere segunda aprobación." },
] as const;

const fieldClass = "w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-violet-300/50 focus:outline-none";
const reasonClass = fieldClass + " md:col-span-2";
const formatValue = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value, null, 2);

export default function PlatformGlobalSettingsPanel() {
  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [requests, setRequests] = useState<ChangeRequest[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/platform/settings/global", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cargar la configuración global.");
      const rows = Array.isArray(data.settings) ? data.settings as SettingRow[] : [];
      setSettings(rows);
      setRequests(Array.isArray(data.requests) ? data.requests as ChangeRequest[] : []);
      setDrafts(Object.fromEntries(rows.map(row => [row.setting_key, formatValue(row.setting_value)])));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo cargar la configuración global.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const settingsByKey = useMemo(() => new Map(settings.map(row => [row.setting_key, row])), [settings]);

  async function save(key: typeof catalogue[number]["key"]) {
    const item = catalogue.find(entry => entry.key === key);
    if (!item) return;
    const reason = reasons[key]?.trim() ?? "";
    if (reason.length < 12) { setMessage("Cada cambio requiere un motivo de al menos 12 caracteres."); return; }
    const raw = drafts[key] ?? "";
    let value: unknown = raw;
    if (item.kind === "json") {
      try { value = JSON.parse(raw); } catch { setMessage("El valor debe ser JSON válido."); return; }
      if (!value || typeof value !== "object" || Array.isArray(value)) { setMessage("Este parámetro requiere un objeto JSON."); return; }
    } else if (item.kind === "boolean") {
      if (raw !== "true" && raw !== "false") { setMessage("Seleccioná un valor booleano."); return; }
      value = raw === "true";
    }
    const current = settingsByKey.get(key);
    const expectedVersion = current?.value_version ?? 0;
    setBusy(key); setMessage("");
    try {
      const response = await fetch("/api/platform/settings/global", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ settingKey: key, value, expectedVersion, reason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo guardar el parámetro.");
      setMessage(data.result?.status === "pending"
        ? "Solicitud registrada. Requiere aprobación de otro Superadministrador."
        : "Configuración global guardada y auditada.");
      setReasons(current => ({ ...current, [key]: "" }));
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al guardar.");
      await refresh();
    } finally { setBusy(""); }
  }

  async function approve(id: string) {
    setBusy(id); setMessage("");
    try {
      const response = await fetch(`/api/platform/settings/global/${id}/approve`, {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo aprobar el cambio.");
      setMessage(data.approval?.status === "conflict"
        ? "La solicitud quedó en conflicto porque el parámetro cambió. Revisá el valor actual."
        : "Cambio global aprobado, aplicado y auditado.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Error al aprobar."); }
    finally { setBusy(""); }
  }

  return <section id="platform-global-settings" className="scroll-mt-6 space-y-4 rounded-2xl border border-violet-200/15 bg-violet-950/15 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-200"><Settings2 size={20}/></span>
        <div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">GOBIERNO DE PARÁMETROS</p><h2 className="text-xl font-bold text-white">Configuración global</h2><p className="mt-1 text-sm text-slate-400">Valores persistentes de EDUNEXA, con versionado y auditoría.</p></div>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading || !!busy} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14}/> Actualizar</button>
    </header>

    {message && <p role="status" className="rounded-lg border border-violet-200/20 bg-violet-200/[0.06] px-3 py-2 text-sm text-violet-100">{message}</p>}

    <div className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 p-4">
      <div className="flex items-start gap-3"><ShieldCheck size={18} className="mt-0.5 shrink-0 text-emerald-200"/><div><p className="text-sm font-semibold text-emerald-100">Persistencia protegida por servidor</p><p className="mt-1 text-xs leading-5 text-slate-300">El backend valida el rol global, el catálogo de claves, el tipo de valor, la versión esperada y el motivo. Los cambios sensibles esperan aprobación independiente. Los valores institucionales explícitos no se sobrescriben.</p></div></div>
    </div>

    {loading ? <p className="text-sm text-slate-400">Cargando configuración persistida…</p> : <div className="grid gap-3 md:grid-cols-2">
      {catalogue.map(item => {
        const row = settingsByKey.get(item.key);
        const value = drafts[item.key] ?? (item.kind === "json" ? "{}" : item.kind === "boolean" ? "false" : "");
        return <article key={item.key} className="space-y-3 rounded-xl border border-white/10 bg-slate-950/45 p-4">
          <div className="flex items-start justify-between gap-2"><div><h3 className="text-sm font-semibold text-white">{item.label}</h3><p className="mt-1 text-[11px] leading-4 text-slate-400">{item.hint}</p></div>
            <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] ${item.sensitive ? "border-amber-300/20 text-amber-200" : "border-emerald-300/20 text-emerald-200"}`}>{item.sensitive ? "Doble aprobación" : "Auditoría directa"}</span></div>
          {item.kind === "boolean" ? <select className={fieldClass} value={value} onChange={event => setDrafts(current => ({ ...current, [item.key]: event.target.value }))}><option value="false">Desactivado</option><option value="true">Activado</option></select>
            : item.kind === "json" ? <textarea className={fieldClass + " min-h-28 font-mono text-xs"} value={value} onChange={event => setDrafts(current => ({ ...current, [item.key]: event.target.value }))} spellCheck={false}/>
              : <input className={fieldClass} value={value} maxLength={item.key === "platform.maintenance_notice" ? 1000 : 160} onChange={event => setDrafts(current => ({ ...current, [item.key]: event.target.value }))}/>}
          <input className={fieldClass} value={reasons[item.key] ?? ""} onChange={event => setReasons(current => ({ ...current, [item.key]: event.target.value }))} minLength={12} maxLength={1000} placeholder="Motivo obligatorio (mínimo 12 caracteres)"/>
          <div className="flex items-center justify-between gap-2"><span className="text-[10px] text-slate-500">Versión: {row?.value_version ?? 0} · {row ? new Date(row.updated_at).toLocaleString("es-AR") : "Sin configurar"}</span>
            <button type="button" disabled={!!busy || loading} onClick={() => void save(item.key)} className="rounded-lg bg-violet-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{busy === item.key ? "Guardando…" : item.sensitive ? "Solicitar aprobación" : "Guardar"}</button></div>
          {row && <p className="text-[10px] text-slate-500">Último motivo: {row.reason}</p>}
        </article>;
      })}
    </div>}

    <div className="space-y-3 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4">
      <div className="flex items-center gap-2 text-amber-200"><LockKeyhole size={17}/><h3 className="text-sm font-semibold text-amber-100">Solicitudes que requieren segunda aprobación</h3></div>
      {requests.filter(item => item.status === "pending").length === 0
        ? <p className="text-xs text-slate-400">No hay solicitudes pendientes.</p>
        : requests.filter(item => item.status === "pending").map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-slate-950/50 p-3">
          <div className="min-w-0"><p className="text-xs font-semibold text-white">{catalogue.find(entry => entry.key === item.setting_key)?.label ?? item.setting_key}</p><p className="mt-1 text-[10px] text-slate-400">Solicitó: {item.requested_by} · Versión esperada: {item.expected_version} · {new Date(item.created_at).toLocaleString("es-AR")}</p><p className="mt-1 text-[10px] text-slate-500">Motivo: {item.reason}</p></div>
          <button type="button" disabled={!!busy} onClick={() => void approve(item.id)} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">{busy === item.id ? "Aplicando…" : "Aprobar y aplicar"}</button>
        </div>)}
    </div>

    <div className="grid gap-3 md:grid-cols-2">
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><div className="flex items-center gap-2 text-violet-200"><Globe2 size={17}/><h3 className="text-sm font-semibold text-white">Ámbito global</h3></div><p className="mt-2 text-xs leading-5 text-slate-400">Estos valores son defaults de EDUNEXA. No alteran automáticamente los datos regionales ni las preferencias explícitas de cada institución.</p></article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><div className="flex items-center gap-2 text-violet-200"><Network size={17}/><h3 className="text-sm font-semibold text-white">Configuración institucional y clonación</h3></div><p className="mt-2 text-xs leading-5 text-slate-400">El perfil regional de cada colegio y los parámetros configuration-only mantienen su ámbito independiente.</p><a href="/dashboard/platform/institutions" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-violet-200">Abrir instituciones <ArrowUpRight size={13}/></a></article>
    </div>
    <p className="text-[11px] leading-5 text-slate-500">Solo Superadministradores autenticados pueden acceder a estos contratos. Las operaciones se ejecutan en transacciones de base de datos y se registran en la bitácora append-only. Esta migración todavía debe aplicarse en un entorno autorizado antes de que la pantalla pueda leer o guardar valores.</p>
  </section>;
}

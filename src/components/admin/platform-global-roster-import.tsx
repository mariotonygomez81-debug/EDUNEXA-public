"use client";

import { useState } from "react";
import { Building2, Clock3, FileSpreadsheet, ShieldCheck } from "lucide-react";
import InstitutionalImporter from "@/app/dashboard/[slug]/import/importer-client";

type InstitutionOption = { id: string; display_name: string; slug: string; status: string };

export default function PlatformGlobalRosterImport({ institutions }: { institutions: InstitutionOption[] }) {
  const active = institutions.filter(item => item.status === "active");
  const [institutionId, setInstitutionId] = useState("");
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState("60");
  const [selected, setSelected] = useState<InstitutionOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function prepare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!institutionId || reason.trim().length < 12) {
      setMessage("Seleccioná una institución y explicá el motivo (mínimo 12 caracteres).");
      return;
    }
    const target = active.find(item => item.id === institutionId);
    if (!target) {
      setMessage("La institución seleccionada no está activa.");
      return;
    }
    setBusy(true);
    setMessage("");
    setSelected(null);
    try {
      const response = await fetch("/api/platform/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ action: "start", institutionId, reason: reason.trim(), durationMinutes: Number(duration) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo habilitar el contexto temporal de revisión.");
      setSelected(target);
      setMessage("Contexto temporal habilitado y auditado. El importador permanece en este panel global y solo permite generar el informe previo.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo preparar la revisión.");
    } finally {
      setBusy(false);
    }
  }

  const fieldClass = "mt-2 w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-violet-300";
  return <section id="platform-global-roster-import" className="scroll-mt-6 space-y-5 rounded-2xl border border-violet-200/20 bg-violet-200/[0.045] p-4 sm:p-5">
    <div className="flex items-start gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-100"><FileSpreadsheet size={19}/></span>
      <div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">HERRAMIENTA GLOBAL · PADRÓN INSTITUCIONAL</p>
        <h3 className="mt-1 text-lg font-bold text-white">Importación masiva desde Superadministrador</h3>
        <p className="mt-1 max-w-4xl text-sm leading-6 text-slate-400">Seleccioná el colegio, justificá el acceso temporal y revisá el Excel o los CSV sin abandonar este panel. Esta etapa es exclusivamente de lectura: no importa registros ni envía invitaciones.</p></div>
    </div>
    <form onSubmit={prepare} className="grid gap-3 md:grid-cols-[1.2fr_1fr_.7fr_auto] md:items-end">
      <label className="block text-sm font-semibold text-slate-200"><span className="inline-flex items-center gap-2"><Building2 size={14}/> Institución</span>
        <select value={institutionId} onChange={event => { setInstitutionId(event.target.value); setSelected(null); }} className={fieldClass} required>
          <option value="">Seleccionar institución</option>
          {active.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold text-slate-200">Motivo de revisión
        <input value={reason} onChange={event => setReason(event.target.value)} minLength={12} maxLength={1000} placeholder="Ej. Revisión inicial del padrón" className={fieldClass} required/>
      </label>
      <label className="block text-sm font-semibold text-slate-200"><span className="inline-flex items-center gap-1"><Clock3 size={14}/> Duración</span>
        <select value={duration} onChange={event => setDuration(event.target.value)} className={fieldClass}>
          <option value="15">15 minutos</option><option value="30">30 minutos</option><option value="60">1 hora</option><option value="120">2 horas</option><option value="240">4 horas</option>
        </select>
      </label>
      <button type="submit" disabled={busy || active.length === 0} className="rounded-xl border border-violet-200/30 bg-violet-100 px-4 py-3 text-sm font-bold text-slate-950 disabled:opacity-50">{busy ? "Preparando…" : "Preparar revisión"}</button>
    </form>
    {message && <p role="status" className="rounded-lg border border-violet-200/20 bg-slate-950/40 px-3 py-2 text-sm text-violet-100">{message}</p>}
    {selected && <div className="space-y-4 rounded-xl border border-emerald-200/20 bg-slate-950/40 p-3 sm:p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-emerald-100"><ShieldCheck size={17}/> Contexto temporal activo · {selected.display_name}</p>
      <InstitutionalImporter slug={selected.slug} permissions={["institution.manage", "students.manage", "memberships.manage"]} readOnly/>
      <p className="text-xs text-slate-500">La autorización efectiva se vuelve a comprobar en el servidor al generar el informe. El contexto vence automáticamente según la duración elegida.</p>
    </div>}
  </section>;
}

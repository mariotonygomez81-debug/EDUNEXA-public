"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Clock3, ShieldCheck } from "lucide-react";

type InstitutionOption = { id: string; display_name: string; slug: string; status: string };

export default function SuperadminWorkspaceSelector({ institutions }: { institutions: InstitutionOption[] }) {
  const router = useRouter();
  const active = institutions.filter(item => item.status === "active");
  const [institutionId, setInstitutionId] = useState("");
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState("60");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!institutionId || reason.trim().length < 12) {
      setMessage("Seleccioná una institución y explicá el motivo (mínimo 12 caracteres).");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/platform/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ action: "start", institutionId, reason: reason.trim(), durationMinutes: Number(duration) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo iniciar el contexto institucional.");
      const selected = active.find(item => item.id === institutionId);
      if (!selected) throw new Error("La institución seleccionada ya no está activa.");
      router.push("/dashboard/" + selected.slug);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo iniciar el contexto institucional.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="rounded-3xl border border-cyan-300/20 bg-slate-900/80 p-5 shadow-xl shadow-black/20 sm:p-7" aria-labelledby="superadmin-workspace-title">
    <div className="flex items-start gap-3">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-100"><Building2 size={21}/></span>
      <div><p className="text-xs font-bold tracking-[.18em] text-cyan-200">ESCRITORIO INSTITUCIONAL REMOTO</p><h2 id="superadmin-workspace-title" className="mt-1 text-xl font-bold text-white">Ingresar como Superadministrador global</h2><p className="mt-1 max-w-3xl text-sm leading-6 text-slate-400">Acceso temporal integral al escritorio del colegio. Tu identidad global se conserva: no se crea una membresía ni se suplanta al Administrador.</p></div>
    </div>
    <form onSubmit={start} className="mt-5 grid gap-4 md:grid-cols-[1.3fr_1fr_.7fr_auto] md:items-end">
      <label className="block text-sm font-semibold text-slate-200">Institución
        <select value={institutionId} onChange={event => setInstitutionId(event.target.value)} className="mt-2 w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-cyan-300" required>
          <option value="">Seleccionar institución</option>
          {active.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold text-slate-200">Motivo de acceso
        <input value={reason} onChange={event => setReason(event.target.value)} minLength={12} maxLength={1000} placeholder="Ej. Asistencia técnica solicitada" className="mt-2 w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-cyan-300" required/>
      </label>
      <label className="block text-sm font-semibold text-slate-200"><span className="inline-flex items-center gap-1"><Clock3 size={14}/> Duración</span>
        <select value={duration} onChange={event => setDuration(event.target.value)} className="mt-2 w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-cyan-300">
          <option value="15">15 minutos</option><option value="30">30 minutos</option><option value="60">1 hora</option><option value="120">2 horas</option><option value="240">4 horas</option>
        </select>
      </label>
      <button type="submit" disabled={busy || active.length === 0} className="rounded-xl bg-cyan-100 px-5 py-3 text-sm font-bold text-slate-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Ingresando…" : "Ingresar al colegio"}</button>
    </form>
    {message && <p role="alert" className="mt-3 text-sm text-amber-200">{message}</p>}
    <p className="mt-4 flex items-center gap-2 text-xs text-slate-500"><ShieldCheck size={14}/> Cada acceso queda registrado en la auditoría global y vence automáticamente.</p>
  </section>;
}

"use client";

import { useState } from "react";
import { Building2, FileSpreadsheet, Loader2, ShieldCheck } from "lucide-react";
import InstitutionalImporter from "@/app/dashboard/[slug]/import/importer-client";

type InstitutionOption = { id: string; display_name: string; slug: string; status: string };

export default function PlatformGlobalRosterImport({ institutions }: { institutions: InstitutionOption[] }) {
  const active = institutions.filter(item => item.status === "active");
  const [institutionId, setInstitutionId] = useState("");
  const [selected, setSelected] = useState<InstitutionOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function selectInstitution(id: string) {
    setInstitutionId(id);
    setSelected(null);
    setMessage("");
    if (!id) return;
    const target = active.find(item => item.id === id);
    if (!target) {
      setMessage("La institución seleccionada no está activa.");
      return;
    }
    setBusy(true);
    try {
      // The access reason and bounded lifetime are applied automatically and audited;
      // the Superadmin does not need to complete a second form just to open the importer.
      const response = await fetch("/api/platform/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          action: "start",
          institutionId: target.id,
          reason: "Importación masiva de padrón institucional desde Superadministrador",
          durationMinutes: 120,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo habilitar el contexto institucional auditado.");
      setSelected(target);
      setMessage("Institución seleccionada. El importador está listo en este mismo panel.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo abrir el importador.");
      setInstitutionId("");
    } finally {
      setBusy(false);
    }
  }

  return <section id="platform-global-roster-import" className="scroll-mt-6 space-y-5 rounded-2xl border border-violet-200/20 bg-violet-200/[0.045] p-4 sm:p-5">
    <div className="flex items-start gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-100"><FileSpreadsheet size={19}/></span>
      <div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">HERRAMIENTA GLOBAL · PADRÓN INSTITUCIONAL</p>
        <h3 className="mt-1 text-lg font-bold text-white">Revisión previa del padrón desde Superadministrador</h3>
        <p className="mt-1 max-w-4xl text-sm leading-6 text-slate-400">Elegí el colegio para abrir el cotejo de archivos y permisos en modo de solo lectura. No se importan registros ni se envían invitaciones. El motivo y el vencimiento del acceso temporal se registran en la auditoría global.</p></div>
    </div>
    <label className="block max-w-xl text-sm font-semibold text-slate-200"><span className="inline-flex items-center gap-2"><Building2 size={14}/> Institución</span>
      <select value={institutionId} onChange={event => void selectInstitution(event.target.value)} disabled={busy} className="mt-2 w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-violet-300 disabled:opacity-60" required>
        <option value="">Seleccionar institución</option>
        {active.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
      </select>
    </label>
    {busy && <p role="status" className="flex items-center gap-2 text-sm text-violet-100"><Loader2 size={16} className="animate-spin"/> Preparando el espacio de importación…</p>}
    {message && <p role="status" className="rounded-lg border border-violet-200/20 bg-slate-950/40 px-3 py-2 text-sm text-violet-100">{message}</p>}
    {selected && <div className="space-y-4 rounded-xl border border-emerald-200/20 bg-slate-950/40 p-3 sm:p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-emerald-100"><ShieldCheck size={17}/> Contexto auditado activo · {selected.display_name}</p>
      <InstitutionalImporter slug={selected.slug} permissions={["institution.manage", "students.manage", "memberships.manage"]} academicYears={[]} readOnly continueHref="/dashboard/platform#platform-global-identities"/>
      <p className="text-xs text-slate-500">El servidor comprueba el contexto global auditado y los permisos efectivos para cada consulta. Las acciones de importación e invitación están bloqueadas.</p>
    </div>}
  </section>;
}

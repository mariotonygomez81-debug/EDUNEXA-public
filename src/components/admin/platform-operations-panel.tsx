"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Copy, Loader2, Play, RefreshCw, ShieldCheck } from "lucide-react";

const leaseHasExpired = (value: string) => new Date(value).getTime() <= Date.now();

type Institution = { id: string; display_name: string; legal_name: string; slug: string };
type CloneJob = {
  id: string; source_institution_id: string; target_institution_id: string;
  source_name: string; target_name: string; source_status?: string; target_status?: string;
  requested_by: string; approved_by: string | null; approved_at?: string | null;
  status: string; copy_mode: string; reason: string; created_at: string;
  attempt_count: number; lease_expires_at?: string | null; last_error_code?: string | null;
  completed_at?: string | null; result_summary?: Record<string, unknown>;
};
type ClonePreview = {
  source_institution_id: string; copy_mode: "configuration_only";
  snapshot_updated_at?: string | null; preview_generated_at?: string;
  categories: { key: string; available: boolean; top_level_items: number }[];
  counts: Record<string, number>; excluded_data: string[];
  personal_data_copied: false; preview_only: true;
};
type Delegation = {
  id: string; institution_name: string; institution_slug: string; status: string;
  module_scope: string[]; requested_by: string; approved_by: string | null;
  reason: string; expires_at: string; created_at: string;
  institution_id: string; approved_at: string | null; revoked_at: string | null;
};
type CopilotPlan = {
  id: string; provider: "groq"; instruction: string; status: string; created_at: string;
  requested_by?: string; approved_by?: string | null; approved_at?: string | null;
  executed_at?: string | null; execution_summary?: {
    completed?: number; actions?: { system: string; action: string; status: string; reference?: string }[];
  } | null;
  plan: {
    summary?: string; category?: string; risk?: string; executionMode?: string;
    requiresSecondApproval?: boolean; rollback?: string; affectedResources?: string[];
    steps?: { system: string; action: string; description: string; input?: Record<string, unknown>; requiresApproval?: boolean }[];
  };
};

const moduleOptions = [
  ["docentes", "Docentes"], ["preceptor", "Preceptor"], ["alumnos", "Alumnos"],
  ["tutor", "Tutor"], ["directivos", "Directivos"], ["administrativos", "Administrativos"],
  ["administrador", "Administrador"],
] as const;
const label = (status: string) => ({
  pending_approval: "Pendiente de segunda aprobación", pending_second_approval: "Pendiente de segunda aprobación",
  queued: "Aprobado · en cola", running: "En ejecución", completed: "Completado",
  executed: "Ejecutado", failed: "Fallido", rejected: "Rechazado", approved: "Aprobado · listo para ejecutar",
  active: "Activo", revoked: "Revocado", expired: "Vencido", pending: "Pendiente de aprobación",
}[status] ?? status);

export default function PlatformOperationsPanel({ institutions }: { institutions: Institution[] }) {
  const [clones, setClones] = useState<CloneJob[]>([]);
  const [delegations, setDelegations] = useState<Delegation[]>([]);
  const [plans, setPlans] = useState<CopilotPlan[]>([]);
  const [instruction, setInstruction] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [clockNow, setClockNow] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setClockNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const [retryKeys, setRetryKeys] = useState<Record<string, string>>({});
  const [cloneSource, setCloneSource] = useState(institutions[0]?.id ?? "");
  const [clonePreview, setClonePreview] = useState<ClonePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [cloneName, setCloneName] = useState("");
  const [cloneLegal, setCloneLegal] = useState("");
  const [cloneSlug, setCloneSlug] = useState("");
  const [cloneReason, setCloneReason] = useState("");
  const [delegationInstitution, setDelegationInstitution] = useState(institutions[0]?.id ?? "");
  const [delegationReason, setDelegationReason] = useState("");
  const [duration, setDuration] = useState("15");
  const [scope, setScope] = useState<string[]>(["administrador"]);
  const [reconciliationSearch, setReconciliationSearch] = useState("");
  const [reconciliationInstitution, setReconciliationInstitution] = useState("all");
  const [reconciliationStatus, setReconciliationStatus] = useState("all");

  const normalizedSearch = reconciliationSearch.trim().toLocaleLowerCase("es");
  const matchesReconciliation = useCallback((values: unknown[]) => {
    const haystack = values.filter((value) => value !== null && value !== undefined)
      .map((value) => typeof value === "string" ? value : JSON.stringify(value))
      .join(" ").toLocaleLowerCase("es");
    return (!normalizedSearch || haystack.includes(normalizedSearch));
  }, [normalizedSearch]);

  const reconciledClones = useMemo(() => clones.filter((job) =>
    (reconciliationInstitution === "all" || job.source_institution_id === reconciliationInstitution || job.target_institution_id === reconciliationInstitution)
    && (reconciliationStatus === "all" || job.status === reconciliationStatus)
    && matchesReconciliation([job.id, job.source_name, job.target_name, job.source_institution_id, job.target_institution_id, job.requested_by, job.approved_by, job.reason, job.last_error_code, job.result_summary])
  ), [clones, reconciliationInstitution, reconciliationStatus, matchesReconciliation]);
  const reconciledPlans = useMemo(() => plans.filter((item) =>
    (reconciliationStatus === "all" || item.status === reconciliationStatus)
    && matchesReconciliation([item.id, item.instruction, item.plan, item.requested_by, item.approved_by, item.execution_summary])
  ), [plans, reconciliationStatus, matchesReconciliation]);
  const reconciledDelegations = useMemo(() => delegations.filter((item) =>
    (reconciliationInstitution === "all" || item.institution_id === reconciliationInstitution)
    && (reconciliationStatus === "all" || item.status === reconciliationStatus)
    && matchesReconciliation([item.id, item.institution_name, item.institution_slug, item.institution_id, item.reason, item.requested_by, item.approved_by, item.module_scope])
  ), [delegations, reconciliationInstitution, reconciliationStatus, matchesReconciliation]);

  const expiredCloneLeases = reconciledClones.filter((job) =>
    job.status === "running" && !!job.lease_expires_at && leaseHasExpired(job.lease_expires_at) && job.attempt_count < 3
  );
  const exhaustedCloneJobs = reconciledClones.filter((job) => job.status === "failed");
  const failedCopilotPlans = reconciledPlans.filter((item) => item.status === "failed");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [cloneResponse, delegationResponse, planResponse] = await Promise.all([
        fetch("/api/platform/clones", { cache: "no-store" }),
        fetch("/api/platform/delegations", { cache: "no-store" }),
        fetch("/api/platform/copilot/plans", { cache: "no-store" }),
      ]);
      if (!cloneResponse.ok || !delegationResponse.ok || !planResponse.ok) throw new Error("No se pudo actualizar el registro de operaciones.");
      const [cloneData, delegationData, planData] = await Promise.all([cloneResponse.json(), delegationResponse.json(), planResponse.json()]);
      setClones(Array.isArray(cloneData.clones) ? cloneData.clones : []);
      setDelegations(Array.isArray(delegationData.delegations) ? delegationData.delegations : []);
      setPlans(Array.isArray(planData.plans) ? planData.plans : []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error de consulta.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { const timer = window.setTimeout(() => { void refresh(); }, 0); return () => window.clearTimeout(timer); }, [refresh]);

  async function send(path: string, body: Record<string, unknown> = {}, idempotent = false) {
    const operationKey = path + ":" + JSON.stringify(body);
    const idempotencyKey = idempotent ? (retryKeys[operationKey] ?? crypto.randomUUID()) : "";
    if (idempotent && !retryKeys[operationKey]) {
      setRetryKeys(current => ({ ...current, [operationKey]: idempotencyKey }));
    }
    setBusy(path); setMessage("");
    try {
      const response = await fetch(path, {
        method: "POST", headers: {
          "Content-Type": "application/json",
          ...(idempotent ? { "Idempotency-Key": idempotencyKey } : {}),
        }, body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "La operación fue rechazada.");
      if (idempotent) setRetryKeys(current => {
        const next = { ...current }; delete next[operationKey]; return next;
      });
      setMessage("Operación registrada. Se actualizó el estado del control.");
      await refresh();
      return true;
    } catch (error) {
      setMessage(error instanceof Error
        ? error.message + (idempotent ? " Si el resultado es incierto, reintentá sin cambiar los datos para reutilizar la misma clave idempotente." : "")
        : "No se pudo completar la operación.");
      return false;
    } finally { setBusy(""); }
  }

  async function loadClonePreview() {
    if (!cloneSource) return;
    setPreviewLoading(true);
    setPreviewError("");
    setClonePreview(null);
    try {
      const response = await fetch(`/api/platform/clones/preview?sourceInstitutionId=${encodeURIComponent(cloneSource)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.preview) throw new Error(typeof data.error === "string" ? data.error : "No se pudo preparar la vista previa.");
      setClonePreview(data.preview as ClonePreview);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "No se pudo preparar la vista previa.");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function requestClone(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cloneSource || clonePreview?.source_institution_id !== cloneSource || !clonePreview.preview_only
      || cloneName.trim().length < 2 || cloneLegal.trim().length < 2 || cloneSlug.trim().length < 2 || cloneReason.trim().length < 12) return;
    const ok = await send("/api/platform/clones", {
      sourceInstitutionId: cloneSource, displayName: cloneName, legalName: cloneLegal,
      slug: cloneSlug.toLowerCase().replace(/[^a-z0-9-]/g, "-"), reason: cloneReason,
    }, true);
    if (ok) { setCloneName(""); setCloneLegal(""); setCloneSlug(""); setCloneReason(""); }
  }

  async function requestDelegation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!delegationInstitution || !scope.length || delegationReason.trim().length < 12) return;
    const expiresAt = new Date(Date.now() + Number(duration) * 60_000).toISOString();
    const ok = await send("/api/platform/delegations", {
      institutionId: delegationInstitution, reason: delegationReason, expiresAt, moduleScopes: scope,
    }, true);
    if (ok) setDelegationReason("");
  }

  async function createCopilotPlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (instruction.trim().length < 12) return;
    const ok = await send("/api/platform/copilot/plans", { instruction }, true);
    if (ok) setInstruction("");
  }

  function toggleScope(key: string) {
    setScope((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }

  function revokeDelegation(id: string) {
    const reason = window.prompt("Motivo de revocación del acceso delegado (mínimo 12 caracteres):");
    if (!reason || reason.trim().length < 12) {
      setMessage("La revocación requiere un motivo de al menos 12 caracteres.");
      return;
    }
    void send(`/api/platform/delegations/${id}/revoke`, { reason: reason.trim() }, true);
  }

  return (
    <section id="operations-panel" className="space-y-5 scroll-mt-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-[11px] font-bold tracking-[0.18em] text-cyan-200">OPERACIONES CON CONTROL</p>
          <h2 className="mt-1 text-xl font-bold text-white">Clonación y acceso delegado</h2>
          <p className="mt-1 text-sm text-slate-400">Toda solicitud queda auditada y requiere aprobación de otro Superadministrador.</p></div>
        <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-50">
          {loading ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>} Actualizar
        </button>
      </header>
      {message && <p role="status" className="rounded-xl border border-cyan-200/20 bg-cyan-200/[0.06] px-4 py-3 text-sm text-cyan-100">{message}</p>}
      <article className="space-y-4 rounded-2xl border border-amber-200/20 bg-amber-950/15 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="text-[11px] font-bold tracking-[0.16em] text-amber-200">CONTROL TRANSVERSAL</p>
            <h3 className="mt-1 text-lg font-bold text-white">Conciliación de operaciones privilegiadas</h3>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">Consulta conjunta de clonaciones, planes del Copiloto y accesos delegados cargados por sus contratos actuales. Los filtros no amplían la consulta ni generan estados nuevos.</p></div>
          <span className="rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-400">Cobertura: registros cargados en esta sesión</span>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          <input value={reconciliationSearch} onChange={(event) => setReconciliationSearch(event.target.value)} placeholder="Buscar ID, institución, motivo, actor o error" aria-label="Buscar operaciones privilegiadas" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white md:col-span-1"/>
          <select value={reconciliationInstitution} onChange={(event) => setReconciliationInstitution(event.target.value)} aria-label="Filtrar por institución" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
            <option value="all">Todas las instituciones</option>
            {institutions.map((institution) => <option key={institution.id} value={institution.id}>{institution.display_name}</option>)}
          </select>
          <select value={reconciliationStatus} onChange={(event) => setReconciliationStatus(event.target.value)} aria-label="Filtrar por estado registrado" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
            <option value="all">Todos los estados registrados</option>
            {[...new Set([...clones.map((item) => item.status), ...plans.map((item) => item.status), ...delegations.map((item) => item.status)])].sort().map((status) => <option key={status} value={status}>{label(status)}</option>)}
          </select>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-white/10 bg-slate-950/50 p-3"><p className="text-[10px] text-slate-500">Clonaciones coincidentes</p><p className="mt-1 text-2xl font-bold text-white">{reconciledClones.length}</p></div>
          <div className="rounded-xl border border-white/10 bg-slate-950/50 p-3"><p className="text-[10px] text-slate-500">Leases vencidos · intentos disponibles</p><p className="mt-1 text-2xl font-bold text-amber-200">{expiredCloneLeases.length}</p></div>
          <div className="rounded-xl border border-white/10 bg-slate-950/50 p-3"><p className="text-[10px] text-slate-500">Clonaciones registradas como fallidas</p><p className="mt-1 text-2xl font-bold text-rose-200">{exhaustedCloneJobs.length}</p></div>
          <div className="rounded-xl border border-white/10 bg-slate-950/50 p-3"><p className="text-[10px] text-slate-500">Planes del Copiloto fallidos</p><p className="mt-1 text-2xl font-bold text-rose-200">{failedCopilotPlans.length}</p></div>
        </div>
        <div className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">Elementos que requieren revisión</h4>
          {expiredCloneLeases.map((job) => <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/20 bg-amber-200/[0.04] p-3">
            <div><p className="text-xs font-semibold text-amber-100">Lease vencido · clonación {job.id.slice(0, 8)}</p><p className="mt-1 text-[10px] text-slate-400">{job.source_name} → {job.target_name} · intento {job.attempt_count}/3 · venció {new Date(job.lease_expires_at!).toLocaleString("es-AR")}</p></div>
            <span className="text-[10px] text-amber-100">Recuperación disponible mediante la cola existente</span>
          </div>)}
          {exhaustedCloneJobs.map((job) => <div key={job.id} className="rounded-lg border border-rose-200/15 p-3">
            <p className="text-xs font-semibold text-rose-100">Clonación fallida · {job.id.slice(0, 8)}</p><p className="mt-1 text-[10px] text-slate-400">{job.last_error_code ?? "El registro no informa código de error"} · intentos {job.attempt_count}/3. No se ofrece reintento porque el contrato actual no expone una operación de reinicio para este estado.</p>
          </div>)}
          {failedCopilotPlans.map((item) => <div key={item.id} className="rounded-lg border border-rose-200/15 p-3">
            <p className="text-xs font-semibold text-rose-100">Plan del Copiloto fallido · {item.id.slice(0, 8)}</p><p className="mt-1 text-[10px] text-slate-400">{item.instruction} · El contrato actual no expone reejecución ni compensación desde el panel.</p>
          </div>)}
          {!expiredCloneLeases.length && !exhaustedCloneJobs.length && !failedCopilotPlans.length && <p className="rounded-lg border border-white/10 p-3 text-xs text-slate-500">No hay incidencias de estos tipos entre los registros cargados que coinciden con los filtros. Esto no certifica ausencia fuera de la ventana devuelta por el backend.</p>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
          <p className="text-[10px] leading-4 text-slate-500">Las clonaciones con lease vencido se recuperan solo a través del trabajador autorizado, que vuelve a validar el trabajo y respeta el límite de tres intentos. Los fallos del Copiloto y los trabajos agotados quedan visibles, sin acciones ficticias.</p>
          {expiredCloneLeases.length > 0 && <button type="button" disabled={!!busy} onClick={() => {
            const accepted = window.confirm("La cola existente reclamará un trabajo elegible y volverá a validar sus condiciones. No se reiniciarán trabajos agotados ni planes del Copiloto. ¿Continuar?");
            if (accepted) void send("/api/platform/clones/execute-next");
          }} className="rounded-lg border border-amber-200/30 px-3 py-2 text-xs font-semibold text-amber-100 disabled:opacity-50">Recuperar mediante trabajador autorizado</button>}
        </div>
      </article>

      <div className="grid gap-4 xl:grid-cols-[0.9fr_1.1fr]">
        <form onSubmit={createCopilotPlan} className="space-y-3 rounded-2xl border border-cyan-200/15 bg-cyan-950/30 p-5">
          <div className="flex items-center gap-2 text-white"><ShieldCheck size={18} className="text-cyan-200"/><h3 className="font-semibold">Copiloto EDUNEXA · Groq</h3></div>
          <p className="text-xs leading-5 text-slate-400">Genera planes revisables. Solo puede inspeccionar el repositorio y despachar CI en feature/EDUNEXA-MODELES. No crea PR ni ramas y no accede a Supabase alojado o Render.</p>
          <textarea value={instruction} onChange={(event) => setInstruction(event.target.value)} minLength={12} maxLength={4000} rows={3} required placeholder="Describí qué cambio querés planificar…" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
          <button disabled={!!busy || instruction.trim().length < 12} className="rounded-xl bg-cyan-500 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">
            {busy === "/api/platform/copilot/plans" ? "Generando con Groq…" : "Generar plan revisable"}
          </button>
        </form>
        <article className="rounded-2xl border border-white/10 bg-white/[0.035] p-5">
          <h3 className="font-semibold text-white">Planes y aprobaciones del Copiloto</h3>
          <div className="mt-3 max-h-[360px] space-y-2 overflow-auto">
            {reconciledPlans.length ? reconciledPlans.map((item) => <div key={item.id} className="rounded-xl border border-white/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-cyan-200">{item.plan.category ?? "Plan"} · {label(item.status)}</p>
                <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[10px] text-slate-500">{item.id}</span><Link href={`/dashboard/platform/audit?search=${encodeURIComponent(item.id)}`} className="rounded-md border border-cyan-200/20 px-2 py-1 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver trazabilidad</Link></div>
              </div>
              <p className="mt-2 text-sm text-white">{item.plan.summary ?? item.instruction}</p>
              <p className="mt-1 text-xs text-slate-400">Groq · Riesgo: {item.plan.risk ?? "alto"} · Acciones: {item.plan.steps?.length ?? 0} · {item.plan.executionMode ?? "review_only"}</p>
              <details className="mt-3 rounded-lg border border-white/10 bg-slate-950/50 p-3">
                <summary className="cursor-pointer text-xs font-semibold text-cyan-100">Revisar plan completo antes de aprobar</summary>
                <div className="mt-3 space-y-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Instrucción registrada</p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-300">{item.instruction}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Recursos afectados declarados por Groq</p>
                    {item.plan.affectedResources?.length
                      ? <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-300">{item.plan.affectedResources.map((resource, index) => <li key={index}>{resource}</li>)}</ul>
                      : <p className="mt-1 text-xs text-slate-500">No se declararon recursos afectados.</p>}
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Pasos allowlisted</p>
                    <ol className="mt-2 space-y-2">
                      {(item.plan.steps ?? []).map((step, index) => <li key={index} className="rounded-lg border border-white/10 p-3">
                        <p className="text-xs font-semibold text-white">{index + 1}. {step.system} / {step.action}</p>
                        <p className="mt-1 text-xs leading-5 text-slate-300">{step.description || "Sin descripción adicional."}</p>
                        <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-amber-200">Requiere aprobación: {step.requiresApproval === false ? "No declarada" : "Sí"}</p>
                        {step.input && Object.keys(step.input).length > 0 && <pre className="mt-2 overflow-x-auto rounded bg-black/30 p-2 text-[10px] text-slate-400">{JSON.stringify(step.input, null, 2)}</pre>}
                      </li>)}
                    </ol>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Reversión declarada</p>
                    <p className="mt-1 whitespace-pre-wrap text-xs text-slate-300">{item.plan.rollback || "No se declaró un procedimiento de reversión."}</p>
                  </div>
                  <div className="grid gap-1 text-[10px] text-slate-500 sm:grid-cols-2">
                    <p>Solicitante: <span className="break-all text-slate-300">{item.requested_by ?? "No informado"}</span></p>
                    <p>Aprobador: <span className="break-all text-slate-300">{item.approved_by ?? "Pendiente"}</span></p>
                    <p>Creación: {new Date(item.created_at).toLocaleString("es-AR")}</p>
                    <p>Aprobación: {item.approved_at ? new Date(item.approved_at).toLocaleString("es-AR") : "—"}</p>
                    <p>Ejecución: {item.executed_at ? new Date(item.executed_at).toLocaleString("es-AR") : "—"}</p>
                  </div>
                  {item.execution_summary && <div className="rounded-lg border border-emerald-300/15 bg-emerald-300/[0.04] p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-200">Resultado registrado</p>
                    <p className="mt-1 text-xs text-slate-300">Acciones completadas: {item.execution_summary.completed ?? 0}</p>
                    {(item.execution_summary.actions ?? []).map((action, index) => <p key={index} className="mt-1 break-words text-[10px] text-slate-400">{action.system}/{action.action} · {action.status}{action.reference ? ` · ${action.reference}` : ""}</p>)}
                  </div>}
                  <p className="text-[10px] text-amber-100/80">La aprobación debe realizarla un Superadministrador distinto del solicitante. La ejecución disponible solo puede inspeccionar el repositorio o despachar CI en la rama autorizada. No crea ramas ni PR y no opera sobre Supabase o Render.</p>
                </div>
              </details>
              <div className="mt-3 flex flex-wrap gap-2">
                {item.status === "pending" && <button type="button" disabled={!!busy} onClick={() => {
                  const steps = (item.plan.steps ?? []).map((step, index) => `${index + 1}. ${step.system}/${step.action}`).join("\n");
                  const resources = (item.plan.affectedResources ?? []).join(", ") || "No declarados";
                  const accepted = window.confirm(`APROBACIÓN DE PLAN · ${item.id}\n\nResumen: ${item.plan.summary ?? item.instruction}\nRiesgo declarado: ${item.plan.risk ?? "alto"}\nRecursos afectados: ${resources}\nPasos propuestos:\n${steps || "Sin pasos declarados"}\n\nTu aprobación NO ejecuta el plan. Autoriza que otro Superadministrador distinto del solicitante pueda aprobarlo según las reglas del servidor. Revisá el detalle completo antes de continuar. ¿Confirmás tu aprobación?`);
                  if (accepted) void send(`/api/platform/copilot/plans/${item.id}/approve`, {}, true);
                }} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">Revisar y aprobar plan</button>}
                {item.status === "approved" && <button type="button" disabled={!!busy} onClick={() => {
                  const steps = (item.plan.steps ?? []).map((step, index) => `${index + 1}. ${step.system}/${step.action}`).join("\n");
                  const accepted = window.confirm(`EJECUCIÓN DE PLAN APROBADO · ${item.id}\n\nRiesgo declarado: ${item.plan.risk ?? "alto"}\nModo: ${item.plan.executionMode ?? "review_only"}\nAcciones allowlisted:\n${steps || "Sin pasos declarados"}\n\nLa ejecución puede despachar CI y producir cambios en GitHub dentro de la rama autorizada. No opera sobre Supabase ni Render. Esta acción no se revierte automáticamente. ¿Confirmás la ejecución?`);
                  if (accepted) void send(`/api/platform/copilot/plans/${item.id}/execute`);
                }} className="rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">Revisar y ejecutar plan aprobado</button>}
              </div>
            </div>) : <p className="text-sm text-slate-500">Todavía no hay planes de Groq.</p>}
          </div>
        </article>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <form onSubmit={requestClone} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-5">
          <div className="flex items-center gap-2 text-white"><Copy size={18} className="text-violet-200"/><h3 className="font-semibold">Clonar configuración institucional</h3></div>
          <p className="text-xs leading-5 text-slate-400">Copia únicamente calendarios, escalas y estructura académica permitida. No copia matrículas, usuarios, alumnos, tutores ni expedientes.</p>
          <label className="block text-xs font-medium text-slate-300">Institución de origen
            <select value={cloneSource} onChange={(e) => { setCloneSource(e.target.value); setClonePreview(null); setPreviewError(""); }} required className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
              {institutions.filter((item) => item.id !== "").map((item) => <option key={item.id} value={item.id}>{item.display_name}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void loadClonePreview()} disabled={!cloneSource || previewLoading || !!busy} className="inline-flex items-center gap-2 rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">
            {previewLoading ? <Loader2 size={14} className="animate-spin"/> : <RefreshCw size={14}/>} Preparar vista previa de configuración
          </button>
          {previewError && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/[0.05] p-3 text-xs text-rose-200">{previewError}</p>}
          {clonePreview?.source_institution_id === cloneSource && <div className="space-y-3 rounded-xl border border-cyan-200/15 bg-cyan-950/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-cyan-100">Vista previa · configuration-only</p>
              <span className="text-[10px] text-emerald-200">Solo lectura · sin datos personales</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {Object.entries(clonePreview.counts).map(([key, value]) => <div key={key} className="rounded-lg bg-slate-950/60 p-2">
                <p className="text-[10px] text-slate-500">{({
                  academic_years: "Ciclos lectivos", grading_periods: "Períodos", grading_scales: "Escalas",
                  grading_scale_levels: "Niveles de escala", education_levels: "Niveles educativos",
                  courses: "Cursos", campuses: "Sedes", divisions: "Divisiones", subjects: "Materias",
                  course_subjects: "Relaciones curso-materia",
                } as Record<string, string>)[key] ?? key}</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-white">{value}</p>
              </div>)}
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Categorías de configuración disponibles</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {clonePreview.categories.map((category) => <span key={category.key} className="rounded-md border border-white/10 px-2 py-1 text-[10px] text-slate-300">{category.key} · {category.top_level_items}</span>)}
              </div>
            </div>
            <p className="text-[10px] leading-4 text-slate-400">Snapshot actualizado: {clonePreview.snapshot_updated_at ? new Date(clonePreview.snapshot_updated_at).toLocaleString("es-AR") : "fecha no informada"}. La vista previa es informativa: la configuración se vuelve a validar al ejecutar y puede cambiar si el origen se modifica.</p>
            <p className="text-[10px] leading-4 text-slate-400">Se excluyen siempre: usuarios y membresías, alumnos, tutores, matrículas, asistencias, calificaciones, boletines, mensajes, tickets y archivos personales. El destino se crea pendiente y no recibe miembros ni accesos.</p>
          </div>}
          <div className="grid gap-2 sm:grid-cols-2">
            <input aria-label="Nombre de la nueva institución" value={cloneName} onChange={(e) => setCloneName(e.target.value)} required minLength={2} maxLength={160} placeholder="Nombre institucional" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
            <input aria-label="Razón social de la nueva institución" value={cloneLegal} onChange={(e) => setCloneLegal(e.target.value)} required minLength={2} maxLength={200} placeholder="Razón social" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
          </div>
          <input aria-label="Slug de la nueva institución" value={cloneSlug} onChange={(e) => setCloneSlug(e.target.value)} required minLength={2} maxLength={80} placeholder="identificador-nuevo-colegio" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
          <textarea aria-label="Motivo de clonación" value={cloneReason} onChange={(e) => setCloneReason(e.target.value)} required minLength={12} maxLength={1000} rows={2} placeholder="Motivo (mínimo 12 caracteres)" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
          <button disabled={!!busy || !institutions.length || clonePreview?.source_institution_id !== cloneSource} className="inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-400 disabled:opacity-50">
            {busy === "/api/platform/clones" ? <Loader2 size={15} className="animate-spin"/> : <Copy size={15}/>} Solicitar clonación
          </button>
        </form>

        <form onSubmit={requestDelegation} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-5">
          <div className="flex items-center gap-2 text-white"><ShieldCheck size={18} className="text-amber-200"/><h3 className="font-semibold">Solicitar acceso delegado</h3></div>
          <p className="text-xs leading-5 text-slate-400">Acceso temporal de solo lectura. Solo devuelve configuración no personal de los módulos autorizados.</p>
          <label className="block text-xs font-medium text-slate-300">Institución
            <select value={delegationInstitution} onChange={(e) => setDelegationInstitution(e.target.value)} required className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
              {institutions.map((item) => <option key={item.id} value={item.id}>{item.display_name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {moduleOptions.map(([key, name]) => <label key={key} className="flex items-center gap-2 rounded-lg border border-white/10 px-2.5 py-2 text-xs text-slate-200">
              <input type="checkbox" checked={scope.includes(key)} onChange={() => toggleScope(key)} className="accent-cyan-400"/>{name}
            </label>)}
          </div>
          <label className="block text-xs font-medium text-slate-300">Duración
            <select value={duration} onChange={(e) => setDuration(e.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
              <option value="15">15 minutos</option><option value="30">30 minutos</option>
            </select>
          </label>
          <textarea aria-label="Motivo del acceso delegado" value={delegationReason} onChange={(e) => setDelegationReason(e.target.value)} required minLength={12} maxLength={1000} rows={2} placeholder="Motivo (mínimo 12 caracteres)" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
          <button disabled={!!busy || !scope.length || !institutions.length} className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50">
            {busy === "/api/platform/delegations" ? <Loader2 size={15} className="animate-spin"/> : <ShieldCheck size={15}/>} Solicitar acceso
          </button>
        </form>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <article className="rounded-2xl border border-white/10 bg-white/[0.035] p-5">
          <h3 className="font-semibold text-white">Cola de clonación</h3>
          <div className="mt-3 space-y-2">
            {reconciledClones.length ? reconciledClones.map((job) => <div key={job.id} className="rounded-xl border border-white/10 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="text-sm font-semibold text-white">{job.source_name} → {job.target_name}</p><p className="mt-1 text-xs text-slate-400">{label(job.status)} · {job.copy_mode}</p></div>
                <span className="font-mono text-[10px] text-slate-500">{job.id.slice(0, 8)}</span>
              </div>
              <div className="mt-2 grid gap-1 rounded-lg bg-slate-950/50 p-3 text-[10px] text-slate-500 sm:grid-cols-2">
                <p>Solicitó: <span className="break-all text-slate-300">{job.requested_by}</span></p>
                <p>Aprobó: <span className="break-all text-slate-300">{job.approved_by ?? "Pendiente"}</span></p>
                <p>Solicitud: {new Date(job.created_at).toLocaleString("es-AR")}</p>
                <p>Aprobación: {job.approved_at ? new Date(job.approved_at).toLocaleString("es-AR") : "—"}</p>
                <p>Intentos del trabajador: <span className="text-slate-300">{job.attempt_count}/3</span></p>
                <p>Lease: {job.lease_expires_at ? new Date(job.lease_expires_at).toLocaleString("es-AR") : "Sin lease activo"}</p>
                <p>Destino: {job.target_status ?? "—"} · origen: {job.source_status ?? "—"}</p>
                <p>Finalización: {job.completed_at ? new Date(job.completed_at).toLocaleString("es-AR") : "—"}</p>
                <p className="sm:col-span-2">Motivo: <span className="text-slate-300">{job.reason}</span></p>
                {job.last_error_code && <p className="sm:col-span-2 text-rose-200">Último error registrado: {job.last_error_code}</p>}
                <p className="sm:col-span-2 break-all">Origen: {job.source_institution_id} · destino: {job.target_institution_id}</p>
              </div>
              {job.result_summary && <details className="mt-2 rounded-lg border border-white/10 p-2">
                <summary className="cursor-pointer text-[10px] font-semibold text-cyan-100">Resultado persistido</summary>
                <pre className="mt-2 overflow-x-auto text-[10px] text-slate-400">{JSON.stringify(job.result_summary, null, 2)}</pre>
              </details>}
              {job.status === "pending_approval" && <button type="button" disabled={!!busy} onClick={() => void send(`/api/platform/clones/${job.id}/approve`, {}, true)} className="mt-3 rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">Aprobar (segundo Superadministrador)</button>}
            </div>) : <p className="text-sm text-slate-500">No hay trabajos de clonación registrados.</p>}
          </div>
          {clones.some((job) => job.status === "queued" || job.status === "running") && <button type="button" disabled={!!busy} onClick={() => {
            const accepted = window.confirm("Se procesará el siguiente trabajo aprobado o se recuperará uno cuyo lease haya vencido. Solo se copiará configuración permitida, nunca datos personales. ¿Continuar?");
            if (accepted) void send("/api/platform/clones/execute-next");
          }} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">
            {busy === "/api/platform/clones/execute-next" ? <Loader2 size={15} className="animate-spin"/> : <Play size={15}/>} Procesar cola / recuperar lease vencido
          </button>}
        </article>
        <article className="rounded-2xl border border-white/10 bg-white/[0.035] p-5">
          <h3 className="font-semibold text-white">Accesos delegados</h3>
          <div className="mt-3 space-y-2">
            {reconciledDelegations.length ? reconciledDelegations.map((item) => <div key={item.id} className="rounded-xl border border-white/10 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-sm font-semibold text-white">{item.institution_name}</p><p className="mt-1 text-xs text-slate-400">{item.status === "active" && Number.isFinite(new Date(item.expires_at).getTime()) && new Date(item.expires_at).getTime() <= clockNow ? "Vencido · expiración alcanzada" : label(item.status)} · vence {new Date(item.expires_at).toLocaleString("es-AR")}</p>{item.status === "active" && Number.isFinite(new Date(item.expires_at).getTime()) && new Date(item.expires_at).getTime() > clockNow && <p className="mt-1 text-[10px] text-emerald-200">Tiempo restante: {Math.max(1, Math.ceil((new Date(item.expires_at).getTime() - clockNow) / 60000))} min</p>}</div><div className="flex items-center gap-2"><span className="font-mono text-[10px] text-slate-500">{item.id.slice(0, 8)}</span><Link href={`/dashboard/platform/audit?search=${encodeURIComponent(item.id)}`} className="rounded-md border border-cyan-200/20 px-2 py-1 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver trazabilidad</Link></div></div>
              <p className="mt-2 text-xs text-slate-300">{item.reason}</p>
              <p className="mt-2 text-xs text-slate-400">Módulos autorizados: {item.module_scope.map((key) => moduleOptions.find(([k]) => k === key)?.[1] ?? key).join(", ")}</p>
              <div className="mt-3 grid gap-1 rounded-lg bg-slate-950/50 p-3 text-[10px] text-slate-500 sm:grid-cols-2">
                <p>Solicitó: <span className="break-all text-slate-300">{item.requested_by}</span></p>
                <p>Aprobó: <span className="break-all text-slate-300">{item.approved_by ?? "Sin aprobación"}</span></p>
                <p>Fecha de solicitud: {new Date(item.created_at).toLocaleString("es-AR")}</p>
                <p>Fecha de aprobación: {item.approved_at ? new Date(item.approved_at).toLocaleString("es-AR") : "—"}</p>
                <p>Vencimiento: {new Date(item.expires_at).toLocaleString("es-AR")}</p>
                <p>Revocación: {item.revoked_at ? new Date(item.revoked_at).toLocaleString("es-AR") : "—"}</p>
                <p className="sm:col-span-2">Institución: {item.institution_id} · {item.institution_slug}</p>
              </div>
              {item.status === "pending" && <button type="button" disabled={!!busy} onClick={() => { const accepted = window.confirm(`APROBAR ACCESO DELEGADO\n\nInstitución: ${item.institution_name}\nMódulos: ${item.module_scope.join(", ")}\nSolicitante: ${item.requested_by}\nMotivo: ${item.reason}\nVencimiento: ${new Date(item.expires_at).toLocaleString("es-AR")}\n\nLa aprobación debe realizarla otro Superadministrador. El acceso quedará limitado al alcance y vencimiento registrados. ¿Confirmás?`); if (accepted) void send(`/api/platform/delegations/${item.id}/approve`, {}, true); }} className="mt-3 rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">Revisar y aprobar (segundo Superadministrador)</button>}
              {(item.status === "active" || item.status === "expired" || item.status === "pending") && <button type="button" disabled={!!busy} onClick={() => revokeDelegation(item.id)} className="mt-3 ml-2 rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50">Revocar autorización</button>}
            </div>) : <p className="text-sm text-slate-500">No hay accesos delegados registrados.</p>}
          </div>
        </article>
      </div>
    </section>
  );
}

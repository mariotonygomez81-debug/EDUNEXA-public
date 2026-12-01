"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Archive, Database, HardDrive, LockKeyhole, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

type BackupJob = {
  id: string; scope: "platform" | "institution"; institution_id: string | null;
  requested_by: string; approved_by: string | null; approved_at: string | null;
  status: string; reason: string; request_id: string; retention_days: number | null;
  failure_code: string | null; failure_message: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
};
type BackupArtifact = {
  id: string; job_id: string; scope: "platform" | "institution"; institution_id: string | null;
  storage_provider: string; storage_namespace: string; object_version: string | null;
  checksum_sha256: string; size_bytes: number; format: string; schema_version: string;
  status: string; created_at: string; verified_at: string; retention_until: string | null;
  encryption_key_reference: string | null;
};
type RestoreJob = {
  id: string; backup_artifact_id: string; target_kind: string; target_reference: string | null;
  requested_by: string; approved_by: string | null; approved_at: string | null;
  status: string; preflight_report: Record<string, unknown>; reason: string;
  request_id: string; created_at: string; started_at: string | null; finished_at: string | null;
  failure_code: string | null;
};
type Preflight = { preflight_id: string; ready: boolean; artifact_id: string; artifact_status: string; checksum_present: boolean; isolated_target_only: boolean; production_target_allowed: boolean; blockers: string[] };
type BackupCenter = {
  jobs: BackupJob[]; artifacts: BackupArtifact[]; restores: RestoreJob[];
  storage: { configured: boolean; provider: string | null; reason: string };
  worker: { configured: boolean; reason: string };
  retention: { policy_configured: boolean; policy_days: number | null; reason: string };
  storageAdapter: { configured: boolean; provider: string | null; reason: string };
};

const inputClass = "w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-cyan-200/50 focus:outline-none";
const reasonValid = (value: string) => value.trim().length >= 12 && value.trim().length <= 1000;
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString("es-AR") : "No registrado";
const statusLabel: Record<string, string> = {
  pending_approval: "Pendiente de segunda aprobación",
  blocked_configuration: "Aprobado, bloqueado por configuración",
  queued: "En cola",
  running: "En ejecución",
  completed: "Completado",
  failed: "Fallido",
  cancelled: "Cancelado",
  preflight_blocked: "Preflight bloqueado",
  verified: "Verificado",
  integrity_failed: "Integridad fallida",
  expired: "Expirado",
};
const statusTone = (status: string) => status === "completed" || status === "verified"
  ? "border-emerald-300/20 text-emerald-200"
  : status === "failed" || status === "integrity_failed" || status === "blocked_configuration" || status === "preflight_blocked"
    ? "border-amber-300/20 text-amber-200" : "border-white/10 text-slate-300";

export default function PlatformBackupsPanel() {
  const [center, setCenter] = useState<BackupCenter | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [backupReason, setBackupReason] = useState("");
  const [preflightReason, setPreflightReason] = useState("");
  const [preflights, setPreflights] = useState<Record<string, Preflight>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/platform/backups", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el Centro de Backups.");
      setCenter(data as BackupCenter);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo consultar el Centro de Backups.");
    } finally { setLoading(false); }
  }, []);

  // Initial server synchronization; refresh() updates state after its network request.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  async function requestBackup() {
    if (!reasonValid(backupReason)) { setMessage("El motivo debe tener entre 12 y 1000 caracteres."); return; }
    setBusy("backup"); setMessage("");
    try {
      const response = await fetch("/api/platform/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ scope: "platform", reason: backupReason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo solicitar el backup.");
      setBackupReason("");
      setMessage("Solicitud registrada. Debe aprobarla otro Superadministrador; la ejecución seguirá bloqueada mientras no exista almacenamiento y worker.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo solicitar el backup."); }
    finally { setBusy(""); }
  }

  async function approveBackup(id: string) {
    setBusy(id); setMessage("");
    try {
      const response = await fetch(`/api/platform/backups/${id}/approve`, {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo aprobar el backup.");
      setMessage(data.approval?.status === "blocked_configuration"
        ? "Aprobación independiente registrada. El trabajo queda bloqueado: no hay proveedor, almacenamiento ni worker configurado."
        : "Solicitud aprobada.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo aprobar."); }
    finally { setBusy(""); }
  }

  async function runPreflight(artifactId: string) {
    if (!reasonValid(preflightReason)) { setMessage("El motivo del preflight debe tener al menos 12 caracteres."); return; }
    setBusy(`preflight:${artifactId}`); setMessage("");
    try {
      const response = await fetch("/api/platform/restores/preflight", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ artifactId, reason: preflightReason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo ejecutar el preflight.");
      setPreflights(current => ({ ...current, [artifactId]: data.preflight as Preflight }));
      setMessage(data.preflight?.ready ? "Preflight listo para solicitar restauración aislada." : "Preflight ejecutado: la restauración está bloqueada por los requisitos informados.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo ejecutar el preflight."); }
    finally { setBusy(""); }
  }

  async function requestRestore(artifactId: string) {
    const preflight = preflights[artifactId];
    if (!preflight?.ready || !reasonValid(preflightReason)) return;
    setBusy(`restore:${artifactId}`); setMessage("");
    try {
      const response = await fetch("/api/platform/restores", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ artifactId, preflightId: preflight.preflight_id, reason: preflightReason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo solicitar la restauración.");
      setMessage("Solicitud de restauración aislada registrada; requiere aprobación de otro Superadministrador.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo solicitar la restauración."); }
    finally { setBusy(""); }
  }

  async function approveRestore(id: string) {
    setBusy(id); setMessage("");
    try {
      const response = await fetch(`/api/platform/restores/${id}/approve`, {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo aprobar la restauración.");
      setMessage("Restauración aislada aprobada y encolada.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo aprobar."); }
    finally { setBusy(""); }
  }

  return <section id="platform-backups" className="scroll-mt-6 space-y-4 rounded-2xl border border-cyan-200/15 bg-cyan-950/15 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-200"><Database size={20}/></span>
        <div><p className="text-[11px] font-bold tracking-[.16em] text-cyan-200">CONTINUIDAD Y RECUPERACIÓN</p><h2 className="text-xl font-bold text-white">Backups y recuperación</h2><p className="mt-1 text-sm text-slate-400">Solicitudes auditadas, artefactos reales, integridad y retención.</p></div>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading || !!busy} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14}/> Actualizar</button>
    </header>

    {message && <p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] px-3 py-2 text-sm text-cyan-100">{message}</p>}

    <div className="grid gap-3 md:grid-cols-2">
      <article className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-4">
        <div className="flex items-center gap-2 text-amber-200"><ShieldAlert size={18}/><h3 className="text-sm font-semibold text-amber-100">Almacenamiento no configurado</h3></div>
        <p className="mt-2 text-xs leading-5 text-slate-300">{center?.storageAdapter?.reason ?? center?.storage?.reason ?? "La disponibilidad del almacenamiento todavía no está informada por el backend."}</p>
        <p className="mt-2 text-[11px] text-amber-200">Proveedor: {center?.storageAdapter?.provider ?? center?.storage?.provider ?? "Ninguno configurado"}</p>
        <p className="mt-1 text-[11px] text-amber-200">Worker: {center?.worker?.configured ? "Configurado" : "No implementado/configurado"}</p>
        {center?.worker?.reason && <p className="mt-1 text-[11px] text-slate-400">{center.worker.reason}</p>}
      </article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
        <div className="flex items-center gap-2 text-cyan-200"><Archive size={18}/><h3 className="text-sm font-semibold text-white">Política de retención</h3></div>
        <p className="mt-2 text-xs leading-5 text-slate-400">{center?.retention?.reason ?? "La política de retención todavía no está informada."}</p>
        <p className="mt-2 text-[11px] text-slate-300">Política configurada: {center?.retention?.policy_configured ? `${center.retention.policy_days ?? "Sin plazo"} días` : "No"}</p>
      </article>
    </div>

    <div className="rounded-xl border border-white/10 bg-slate-950/45 p-4 space-y-3">
      <div className="flex items-center gap-2 text-cyan-200"><HardDrive size={18}/><h3 className="text-sm font-semibold text-white">Solicitar backup completo de plataforma</h3></div>
      <p className="text-xs leading-5 text-slate-400">La solicitud queda pendiente de aprobación independiente. Tras aprobarla, permanecerá bloqueada hasta que exista proveedor privado, cifrado, política operativa y worker. Los backups parciales por institución están deshabilitados hasta demostrar aislamiento relacional.</p>
      <textarea className={inputClass + " min-h-20"} value={backupReason} onChange={event => setBackupReason(event.target.value)} maxLength={1000} placeholder="Motivo obligatorio (mínimo 12 caracteres)"/>
      <div className="flex justify-end"><button type="button" onClick={() => void requestBackup()} disabled={!!busy || loading || !reasonValid(backupReason)} className="rounded-lg bg-cyan-200 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{busy === "backup" ? "Registrando…" : "Solicitar backup"}</button></div>
    </div>

    {loading ? <p className="text-sm text-slate-400">Consultando trabajos y artefactos persistidos…</p> : <>
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-white">Trabajos de backup ({center?.jobs?.length ?? 0})</h3>
        {!center?.jobs?.length ? <p className="rounded-xl border border-white/10 bg-slate-950/40 p-4 text-xs text-slate-400">No hay trabajos registrados en el backend.</p>
          : center.jobs.map(job => <article key={job.id} className="space-y-2 rounded-xl border border-white/10 bg-slate-950/45 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="text-xs font-semibold text-white">Backup de {job.scope === "platform" ? "plataforma" : "institución"} · {job.id}</div><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(job.status)}`}>{statusLabel[job.status] ?? job.status}</span></div>
            <p className="text-[11px] text-slate-400">Creado: {dateLabel(job.created_at)} · Solicitante: {job.requested_by}</p>
            <p className="text-xs text-slate-300">Motivo: {job.reason}</p>
            {job.approved_by && <p className="text-[11px] text-emerald-200">Aprobó: {job.approved_by} · {dateLabel(job.approved_at)}</p>}
            {job.retention_days == null && <p className="text-[11px] text-slate-500">Retención: no definida para este trabajo.</p>}
            {job.failure_code && <p className="text-[11px] text-amber-200">Código de fallo: {job.failure_code}</p>}
            {job.status === "pending_approval" && <div className="flex justify-end"><button type="button" disabled={!!busy} onClick={() => void approveBackup(job.id)} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">{busy === job.id ? "Aprobando…" : "Aprobar (segundo Superadministrador)"}</button></div>}
          </article>)}
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-white">Artefactos de backup ({center?.artifacts?.length ?? 0})</h3>
        {!center?.artifacts?.length ? <div className="rounded-xl border border-white/10 bg-slate-950/40 p-4"><p className="text-xs text-slate-400">No hay artefactos de backup registrados. No se muestran snapshots académicos ni copias inferidas de servicios externos.</p></div>
          : center.artifacts.map(artifact => <article key={artifact.id} className="space-y-2 rounded-xl border border-white/10 bg-slate-950/45 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="text-xs font-semibold text-white">Artefacto {artifact.id}</div><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(artifact.status)}`}>{statusLabel[artifact.status] ?? artifact.status}</span></div>
            <p className="text-[11px] text-slate-400">Proveedor: {artifact.storage_provider} · Formato: {artifact.format} · Esquema: {artifact.schema_version}</p>
            <p className="text-[11px] text-slate-400">Tamaño: {Number(artifact.size_bytes).toLocaleString("es-AR")} bytes · Creado: {dateLabel(artifact.created_at)} · Verificado: {dateLabel(artifact.verified_at)}</p>
            <p className="break-all text-[10px] text-slate-500">SHA-256: {artifact.checksum_sha256}</p>
            <p className="text-[11px] text-slate-400">Retención hasta: {dateLabel(artifact.retention_until)} · Versión de objeto: {artifact.object_version ?? "No informada"}</p>
            <p className="text-[11px] text-slate-500">Referencia de clave: {artifact.encryption_key_reference ?? "No informada"}</p>
            <div className="flex flex-wrap items-center gap-2"><input className={inputClass + " min-w-0 flex-1"} value={preflightReason} onChange={event => setPreflightReason(event.target.value)} placeholder="Motivo para preflight (mínimo 12 caracteres)"/><button type="button" disabled={!!busy || !reasonValid(preflightReason)} onClick={() => void runPreflight(artifact.id)} className="rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">{busy === `preflight:${artifact.id}` ? "Evaluando…" : "Ejecutar preflight"}</button></div>
            {preflights[artifact.id] && <div className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-3"><p className="flex items-center gap-2 text-xs font-semibold text-amber-100"><AlertTriangle size={14}/> {preflights[artifact.id].ready ? "Preflight habilitado" : "Preflight bloqueado"}</p><p className="mt-1 text-[11px] text-slate-300">Destino aislado únicamente · Producción permitida: no</p>{preflights[artifact.id].blockers?.length > 0 && <ul className="mt-2 list-disc pl-4 text-[11px] text-amber-200">{preflights[artifact.id].blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul>}{preflights[artifact.id].ready && <button type="button" onClick={() => void requestRestore(artifact.id)} disabled={!!busy} className="mt-2 rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200">Solicitar restauración aislada</button>}</div>}
          </article>)}
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-white">Restauraciones aisladas ({center?.restores?.length ?? 0})</h3>
        {!center?.restores?.length ? <p className="rounded-xl border border-white/10 bg-slate-950/40 p-4 text-xs text-slate-400">No hay solicitudes de restauración registradas.</p>
          : center.restores.map(restore => <article key={restore.id} className="rounded-xl border border-white/10 bg-slate-950/45 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-white">Restauración {restore.id}</p><span className={`rounded-full border px-2 py-1 text-[10px] ${statusTone(restore.status)}`}>{statusLabel[restore.status] ?? restore.status}</span></div>
            <p className="text-[11px] text-slate-400">Artefacto: {restore.backup_artifact_id} · Destino: {restore.target_kind} · {dateLabel(restore.created_at)}</p>
            <p className="text-xs text-slate-300">Motivo: {restore.reason}</p>
            {restore.approved_by && <p className="text-[11px] text-emerald-200">Aprobó: {restore.approved_by} · {dateLabel(restore.approved_at)}</p>}
            {restore.status === "pending_approval" && <div className="flex justify-end"><button type="button" disabled={!!busy} onClick={() => void approveRestore(restore.id)} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">{busy === restore.id ? "Aprobando…" : "Aprobar restauración aislada"}</button></div>}
          </article>)}
      </div>
    </>}

    <div className="rounded-xl border border-violet-200/20 bg-violet-200/5 p-4">
      <div className="flex items-center gap-2 text-violet-100"><LockKeyhole size={17}/><h3 className="text-sm font-semibold">Límite de seguridad de recuperación</h3></div>
      <p className="mt-2 text-xs leading-5 text-slate-300">La única clase de destino admitida es un entorno nuevo y aislado. No existe ruta, parámetro ni botón para restaurar sobre producción. La solicitud y la aprobación deben corresponder a Superadministradores distintos; el preflight no modifica datos.</p>
    </div>

    <p className="inline-flex items-center gap-2 text-[11px] text-slate-500"><ShieldCheck size={13}/> Lecturas y mutaciones pasan por contratos Superadministrador y auditoría append-only. Esta migración debe aplicarse en un entorno autorizado antes de que el panel consulte el registro persistente.</p>
  </section>;
}

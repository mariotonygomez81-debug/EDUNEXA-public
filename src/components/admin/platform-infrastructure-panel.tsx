"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, ExternalLink, GitBranch, RefreshCw, Server, Workflow } from "lucide-react";

type WorkflowRun = { id: number; name: string; status: string; conclusion: string | null; branch: string; sha: string; createdAt: string; url: string };
type InfrastructureData = {
  repository: string; branch: string; checkedAt: string;
  application: { url: string; reachable: boolean; status: number | null; latencyMs: number | null; checkedAt: string };
  workflows: WorkflowRun[];
};

const dateLabel = (value: string) => new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const workflowLabel = (run: WorkflowRun) => run.status !== "completed" ? "En curso" : run.conclusion === "success" ? "Correcto" : run.conclusion === "failure" ? "Fallido" : run.conclusion ?? "Finalizado";

export default function PlatformInfrastructurePanel({ mode = "all" }: { mode?: "all" | "infrastructure" | "deployments" } = {}) {
  const [data, setData] = useState<InfrastructureData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/platform/infrastructure", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "No se pudo consultar la infraestructura.");
      setData(payload as InfrastructureData);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo consultar la infraestructura.");
    } finally { setLoading(false); }
  }, []);

  // Initial server synchronization; refresh() updates state after its network request.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  return <section id="platform-infrastructure" className="scroll-mt-6 space-y-4 rounded-2xl border border-cyan-200/15 bg-cyan-950/15 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-200"><Activity size={20}/></span>
        <div><p className="text-[11px] font-bold tracking-[.16em] text-cyan-200">OBSERVABILIDAD OPERATIVA</p><h2 className="text-xl font-bold text-white">{mode === "deployments" ? "Despliegues" : mode === "infrastructure" ? "Infraestructura" : "Infraestructura y despliegues"}</h2><p className="mt-1 text-sm text-slate-400">{mode === "deployments" ? "Historial de ejecuciones de integración continua de la rama autorizada." : mode === "infrastructure" ? "Disponibilidad pública de EDUNEXA y contexto del entorno monitoreado." : "Lectura de la aplicación pública y ejecuciones CI de la rama autorizada."}</p></div>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14} className={loading ? "animate-spin" : ""}/>Actualizar</button>
    </header>
    {error && <p role="alert" className="rounded-lg border border-amber-200/20 bg-amber-200/5 p-3 text-sm text-amber-100">{error}</p>}
    {data && <>
      {mode !== "deployments" && <div className="grid gap-3 md:grid-cols-3">
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Server size={14}/> Aplicación pública</div>
          <p className="mt-3 text-lg font-bold text-white">{data.application.reachable ? "Respuesta recibida" : "Sin respuesta"}</p>
          <p className="mt-1 text-xs text-slate-400">{data.application.status ? `HTTP ${data.application.status}` : "No se obtuvo código HTTP"}{data.application.latencyMs !== null ? ` · ${data.application.latencyMs} ms` : ""}</p>
          <a href={data.application.url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-cyan-200">Abrir aplicación <ExternalLink size={12}/></a>
        </article>
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><GitBranch size={14}/> Rama monitoreada</div>
          <p className="mt-3 break-all text-sm font-bold text-white">{data.branch}</p>
          <p className="mt-1 break-all text-[11px] text-slate-500">{data.repository}</p>
        </article>
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Workflow size={14}/> Ejecuciones CI recientes</div>
          <p className="mt-3 text-2xl font-bold text-white">{data.workflows.length}</p>
          <p className="mt-1 text-xs text-slate-400">Últimas ejecuciones devueltas por GitHub</p>
        </article>
      </div>}
      {mode !== "infrastructure" && <div className="space-y-2">
        <h3 className="text-sm font-semibold text-white">Actividad de integración continua</h3>
        {data.workflows.length ? data.workflows.map(run => <article key={run.id} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-slate-950/45 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0"><p className="text-sm font-semibold text-white">{run.name}</p><p className="mt-1 break-all text-[11px] text-slate-500">{run.branch} · {run.sha.slice(0,10)} · {dateLabel(run.createdAt)}</p></div>
          <div className="flex items-center gap-3"><span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${run.conclusion === "success" ? "border-emerald-300/20 text-emerald-200" : run.conclusion === "failure" ? "border-rose-300/20 text-rose-200" : "border-amber-300/20 text-amber-200"}`}>{workflowLabel(run)}</span><a href={run.url} target="_blank" rel="noreferrer" aria-label="Ver ejecución en GitHub" className="text-cyan-200 hover:text-cyan-100"><ExternalLink size={14}/></a></div>
        </article>) : <p className="rounded-xl border border-white/10 p-4 text-sm text-slate-500">GitHub no devolvió ejecuciones recientes para esta rama.</p>}
      </div>}
      <p className="text-[11px] leading-5 text-slate-500">Consulta de solo lectura. La respuesta HTTP confirma disponibilidad pública, no salud interna de la base de datos. Los detalles privados de Render, consumo y backups requieren una integración autorizada y no se simulan aquí. Última consulta: {dateLabel(data.checkedAt)}.</p>
    </>}
    {!data && loading && <p className="text-sm text-slate-400">Consultando servicios y ejecuciones…</p>}
  </section>;
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { GitBranch, RefreshCw, ExternalLink, GitCommitHorizontal, Clock3 } from "lucide-react";

type ReleaseCommit = {
  sha: string;
  message: string;
  author: string;
  date: string | null;
  url: string;
};
type ReleaseData = {
  repository: string;
  branch: string;
  head: string;
  commits: ReleaseCommit[];
};

const dateLabel = (value: string | null) => value
  ? new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value))
  : "Fecha no informada";

export default function PlatformVersionsPanel() {
  const [data, setData] = useState<ReleaseData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/platform/releases", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "No se pudo consultar el historial.");
      setData(payload as ReleaseData);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo consultar el historial.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial server synchronization; refresh() updates state after its network request.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void refresh(); }, [refresh]);

  return <section id="platform-versions" className="scroll-mt-6 space-y-4 rounded-2xl border border-violet-200/15 bg-violet-950/15 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-200"><GitBranch size={20}/></span>
        <div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">CONTROL DE VERSIONES</p><h2 className="text-xl font-bold text-white">Versiones y cambios</h2><p className="mt-1 text-sm text-slate-400">Historial de commits de la rama autorizada de EDUNEXA.</p></div>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw size={14} className={loading ? "animate-spin" : ""}/>Actualizar</button>
    </div>
    {error && <p role="alert" className="rounded-lg border border-amber-200/20 bg-amber-200/5 p-3 text-sm text-amber-100">{error}</p>}
    {data && <>
      <div className="grid gap-3 sm:grid-cols-3">
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><p className="text-[10px] uppercase tracking-wider text-slate-500">Repositorio</p><p className="mt-2 break-all text-sm font-semibold text-white">{data.repository}</p></article>
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><p className="text-[10px] uppercase tracking-wider text-slate-500">Rama autorizada</p><p className="mt-2 break-all text-sm font-semibold text-violet-100">{data.branch}</p></article>
        <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4"><p className="text-[10px] uppercase tracking-wider text-slate-500">HEAD actual</p><p className="mt-2 font-mono text-sm font-semibold text-cyan-100">{data.head.slice(0, 12)}</p></article>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-white">Cambios recientes</h3>
        {data.commits.length === 0 ? <p className="rounded-xl border border-white/10 p-4 text-sm text-slate-500">No hay commits disponibles.</p> : data.commits.map(commit => <article key={commit.sha} className="flex flex-col gap-3 rounded-xl border border-white/10 bg-slate-950/45 p-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-6 text-white">{commit.message}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500"><span className="inline-flex items-center gap-1"><GitCommitHorizontal size={13}/>{commit.sha.slice(0, 10)}</span><span>{commit.author}</span><span className="inline-flex items-center gap-1"><Clock3 size={12}/>{dateLabel(commit.date)}</span></div>
          </div>
          <a href={commit.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-violet-200 hover:text-violet-100">Ver cambio <ExternalLink size={12}/></a>
        </article>)}
      </div>
      <p className="text-[11px] leading-5 text-slate-500">Vista de solo lectura. Desde este panel no se crean ramas, no se modifica main y no se ejecutan despliegues ni rollback.</p>
    </>}
    {!data && loading && <p className="text-sm text-slate-400">Consultando historial del repositorio…</p>}
  </section>;
}

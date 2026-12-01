"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, Clock3, LogOut } from "lucide-react";

export default function SuperadminWorkspaceBanner({ workspaceId, institutionName, expiresAt }: {
  workspaceId: string; institutionName: string; expiresAt: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const expiry = new Date(expiresAt);
  const expiryLabel = Number.isNaN(expiry.getTime())
    ? "plazo temporal"
    : new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" }).format(expiry);

  async function closeWorkspace() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/platform/workspaces", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          workspaceId,
          reason: "Cierre voluntario del contexto institucional Superadministrador",
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cerrar el contexto.");
      router.replace("/dashboard/platform");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo cerrar el contexto.");
    } finally {
      setBusy(false);
    }
  }

  return <aside className="sticky top-0 z-[80] border-b border-amber-300/30 bg-slate-950 px-4 py-3 text-white shadow-lg" aria-label="Contexto institucional Superadministrador">
    <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-200/30 bg-amber-200/10 text-amber-100"><ShieldCheck size={18}/></span>
        <div className="min-w-0"><p className="text-[10px] font-black tracking-[.17em] text-amber-200">MODO SUPERADMINISTRADOR · IDENTIDAD GLOBAL</p><p className="truncate text-sm font-bold text-white">{institutionName}</p></div>
        <span className="hidden items-center gap-1 rounded-full border border-white/15 px-2 py-1 text-[11px] text-slate-300 sm:inline-flex"><Clock3 size={12}/> Vence {expiryLabel}</span>
      </div>
      <div className="flex items-center gap-3">
        {message && <span role="alert" className="text-xs text-rose-200">{message}</span>}
        <button type="button" onClick={closeWorkspace} disabled={busy} className="inline-flex items-center gap-2 rounded-lg border border-amber-200/30 bg-amber-100 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-white disabled:opacity-50"><LogOut size={14}/>{busy ? "Cerrando…" : "Cerrar contexto y volver"}</button>
      </div>
    </div>
  </aside>;
}

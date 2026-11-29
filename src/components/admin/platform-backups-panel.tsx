"use client";

import { Database, FileSearch, HardDrive, LockKeyhole, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

const findings = [
  { title: "Automatización de respaldos", status: "not_found", detail: "No se encontraron scripts, workflows ni servicios versionados que generen copias de seguridad de la base de datos." },
  { title: "Registro de puntos de restauración", status: "not_found", detail: "No se encontró un catálogo de snapshots o puntos de recuperación administrado por EDUNEXA." },
  { title: "Flujo de restauración", status: "not_found", detail: "No se encontró un procedimiento automatizado ni una API de restauración en el repositorio." },
  { title: "Simulacros de recuperación", status: "not_found", detail: "No se encontraron ejecuciones o registros versionados de pruebas de recuperación." },
  { title: "Snapshots académicos", status: "separate", detail: "Existen migraciones para snapshots inmutables de boletines; son registros académicos y no constituyen copias de seguridad recuperables de la base de datos." },
];

function Finding({ title, status, detail }: (typeof findings)[number]) {
  const label = status === "separate" ? "No equivale a backup" : "No localizado en el repositorio";
  const tone = status === "separate" ? "border-amber-300/20 bg-amber-300/5 text-amber-200" : "border-slate-400/20 bg-slate-400/5 text-slate-300";
  return <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      <span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${tone}`}>{label}</span>
    </div>
    <p className="mt-2 text-xs leading-5 text-slate-400">{detail}</p>
  </article>;
}

export default function PlatformBackupsPanel() {
  return <section id="platform-backups" className="scroll-mt-6 space-y-4 rounded-2xl border border-cyan-200/15 bg-cyan-950/15 p-5">
    <header className="flex items-center gap-3">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-200"><Database size={20}/></span>
      <div>
        <p className="text-[11px] font-bold tracking-[.16em] text-cyan-200">CONTINUIDAD Y RECUPERACIÓN</p>
        <h2 className="text-xl font-bold text-white">Backups y recuperación</h2>
        <p className="mt-1 text-sm text-slate-400">Inventario de capacidades comprobables en el repositorio de EDUNEXA.</p>
      </div>
    </header>

    <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-4">
      <div className="flex items-start gap-3">
        <ShieldAlert size={19} className="mt-0.5 shrink-0 text-amber-200"/>
        <div>
          <p className="text-sm font-semibold text-amber-100">No hay un sistema de backups verificable en el código inspeccionado</p>
          <p className="mt-1 text-xs leading-5 text-slate-300">Este resultado describe únicamente el repositorio de la rama actual. No permite afirmar si Supabase o Render tienen respaldos configurados en sus paneles externos.</p>
        </div>
      </div>
    </div>

    <div className="grid gap-3 md:grid-cols-2">
      {findings.map(item => <Finding key={item.title} {...item}/>)}
    </div>

    <div className="rounded-xl border border-white/10 bg-slate-950/40 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><FileSearch size={16} className="text-cyan-200"/> Evidencia y límites de la inspección</h3>
      <ul className="mt-3 space-y-2 text-xs leading-5 text-slate-400">
        <li>• El árbol de la rama no contiene scripts o workflows identificables de backup, restore o pg_dump.</li>
        <li>• La configuración versionada de Supabase mantiene las migraciones deshabilitadas para el flujo local.</li>
        <li>• Las migraciones encontradas para snapshots corresponden a boletines académicos inmutables, no a restauración integral.</li>
        <li>• No se consultaron ni modificaron servicios externos, credenciales, datos o configuraciones alojadas.</li>
      </ul>
    </div>

    <div className="grid gap-3 sm:grid-cols-2">
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
        <HardDrive size={18} className="text-cyan-200"/>
        <h3 className="mt-2 text-sm font-semibold text-white">Próximo componente necesario</h3>
        <p className="mt-1 text-xs leading-5 text-slate-400">Definir proveedor, frecuencia, retención, cifrado, alcance por institución y ubicación de copias antes de registrar respaldos como disponibles.</p>
      </article>
      <article className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
        <LockKeyhole size={18} className="text-violet-200"/>
        <h3 className="mt-2 text-sm font-semibold text-white">Restauración protegida</h3>
        <p className="mt-1 text-xs leading-5 text-slate-400">Diseñar aprobación de dos responsables, destino aislado, validación previa, ventana de mantenimiento y auditoría inmutable. No hay acciones de restauración habilitadas.</p>
      </article>
    </div>

    <p className="inline-flex items-center gap-2 text-[11px] text-slate-500"><ShieldCheck size={13}/> Panel informativo de solo lectura. No crea, elimina ni restaura copias de seguridad.</p>
  </section>;
}

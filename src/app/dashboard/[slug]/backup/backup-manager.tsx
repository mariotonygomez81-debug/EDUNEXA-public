"use client";

import { useRef, useState } from "react";
import { Download, FileArchive, FileCheck2, LoaderCircle, ShieldCheck, Upload } from "lucide-react";
import { exportInstitutionBackup, previewInstitutionRestore, restoreInstitutionBackup } from "./actions";
import { INSTITUTION_EXPORT_MODULES } from "@/lib/backup/institution-export";

type Preview = {
  checksum: string;
  bytes: number;
  total: number;
  counts: Record<string, number>;
  memberships: number;
  missing_memberships: number;
  existing_membership_count: number;
  existing_student_count: number;
  profile_snapshots: number;
  import_trace_batches: number;
  import_summary: null | { batches:number; first_recorded_at:string|null; last_recorded_at:string|null; source_rows:number; imported:number; skipped:number; pending:number; errors:number; mapping_count:number; by_dataset:Record<string,{source_rows:number;imported:number;skipped:number;pending:number;errors:number}> };
  can_restore: boolean;
  policy: string;
  correspondence_report: {
    groups: Record<string, Array<Record<string, unknown>>>;
    totals: { total: number; current: number; missing: number; conflicts: number };
  };
};

export default function InstitutionBackupManager({ slug, institutionName }: { slug: string; institutionName: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"export" | "preview" | "restore" | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisModule, setAnalysisModule] = useState<string>("students");
  const [archive, setArchive] = useState<unknown>(null);
  const [filename, setFilename] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function exportBackup() {
    setBusy("export"); setError(""); setMessage("");
    try {
      const result = await exportInstitutionBackup(slug);
      if (!result.ok) { setError(result.message); return; }
      const json = JSON.stringify(result.archive, null, 2);
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `EDUNEXA-backup-${slug}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
      setMessage("Backup generado y descargado. Guardá una copia fuera del equipo.");
    } catch {
      setError("No se pudo generar el backup institucional.");
    } finally { setBusy(null); }
  }

  async function downloadAnalysis(format: "json" | "csv") {
    setAnalysisBusy(true); setError(""); setMessage("");
    try {
      const query = format === "csv" ? `?format=csv&module=${encodeURIComponent(analysisModule)}` : "?format=json";
      const response = await fetch(`/api/institutions/${encodeURIComponent(slug)}/backup/export${query}`, { method: "GET", cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.message === "string" ? body.message : "No se pudo generar la exportación integral.");
      }
      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `EDUNEXA-${slug}-analisis.${format}`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = filename;
      document.body.appendChild(link); link.click(); link.remove();
      URL.revokeObjectURL(url);
      setMessage(format === "json" ? "Exportación integral generada y registrada en auditoría." : "CSV del módulo descargado y registrado en auditoría.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar la exportación integral.");
    } finally { setAnalysisBusy(false); }
  }

  async function inspectFile(file?: File) {
    if (!file) return;
    setBusy("preview"); setError(""); setMessage(""); setPreview(null); setArchive(null); setConfirmation("");
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error("El archivo supera el límite de 12 MB.");
      const parsed: unknown = JSON.parse(await file.text());
      const result = await previewInstitutionRestore(slug, parsed);
      if (!result.ok) throw new Error(result.message);
      setArchive(parsed); setFilename(file.name); setPreview(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo leer el archivo seleccionado.");
    } finally { setBusy(null); if (inputRef.current) inputRef.current.value = ""; }
  }

  async function restore() {
    if (!archive || !preview?.can_restore || confirmation !== `RESTAURAR ${slug}`) return;
    setBusy("restore"); setError(""); setMessage("");
    try {
      const result = await restoreInstitutionBackup(slug, archive, confirmation);
      if (!result.ok) { setError(result.message); return; }
      setMessage(result.message + " Registros agregados: " + JSON.stringify(result.restored ?? {}));
      setArchive(null); setPreview(null); setFilename(""); setConfirmation("");
    } catch {
      setError("La restauración no pudo completarse. Consultá la auditoría antes de reintentar.");
    } finally { setBusy(null); }
  }


  function downloadCorrespondence(format: "json" | "csv") {
    if (!preview) return;
    const report = preview.correspondence_report;
    const rows: Array<Record<string, unknown>> = Object.entries(report.groups).flatMap(([group, items]) => items.map(item => ({ categoria: group, ...item } as Record<string, unknown>)));
    let content = "";
    let mime = "";
    const extension = format;
    if (format === "json") {
      content = JSON.stringify({
        format: "EDUNEXA_BACKUP_CORRESPONDENCE_REPORT",
        institution_slug: slug,
        generated_at: new Date().toISOString(),
        totals: report.totals,
        groups: report.groups,
        privacy: "Sin correos electrónicos ni identificadores Auth.",
      }, null, 2);
      mime = "application/json;charset=utf-8";
    } else {
      const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
      const cell = (value: unknown) => {
        const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
        return '"' + text.replace(/"/g, '""') + '"';
      };
      content = [keys.map(cell).join(","), ...rows.map(row => keys.map(key => cell(row[key])).join(","))].join("\r\n");
      mime = "text/csv;charset=utf-8";
    }
    const blob = new Blob(["\uFEFF", content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `EDUNEXA-correspondencias-${slug}-${new Date().toISOString().slice(0,10)}.${extension}`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  }

  const totalRows = preview ? Object.values(preview.counts).reduce((sum, count) => sum + count, 0) : 0;
  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <header className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-slate-100 p-3 text-slate-700"><FileArchive className="h-6 w-6"/></div>
          <div><p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Administración institucional</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Backup y restauración</h1>
            <p className="mt-1 text-sm text-slate-600">{institutionName} · {slug}</p>
          </div>
        </div>
        <p className="mt-4 text-sm leading-6 text-slate-600">Generá una copia descargable de la estructura académica, alumnos, matrículas, tutores, relaciones, asignaciones y vínculos de perfiles institucionales. El archivo incluye manifiesto y checksum SHA-256.</p>
      </header>

      <section className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2"><FileArchive className="h-5 w-5 text-emerald-700"/><h2 className="text-lg font-semibold text-slate-900">Exportación institucional integral de análisis</h2></div>
        <p className="mt-2 text-sm leading-6 text-slate-600">Exporta estructura, personas, asistencia, calificaciones, aulas, tareas, entregas, devoluciones, boletines, historiales y trazabilidad. La exportación se pagina en el servidor y no modifica datos ni reemplaza el backup de recuperación.</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <button type="button" onClick={() => void downloadAnalysis("json")} disabled={analysisBusy} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-800 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">
            {analysisBusy ? <LoaderCircle className="h-4 w-4 animate-spin"/> : <Download className="h-4 w-4"/>} Descargar exportación integral JSON
          </button>
          <div className="flex flex-1 gap-2">
            <select value={analysisModule} onChange={(event) => setAnalysisModule(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm">
              {INSTITUTION_EXPORT_MODULES.map((module) => <option key={module.key} value={module.key}>{module.title}</option>)}
            </select>
            <button type="button" onClick={() => void downloadAnalysis("csv")} disabled={analysisBusy} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50">CSV</button>
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500">Los CSV se descargan por módulo. Cada exportación queda registrada en la auditoría institucional. No incluye credenciales, correos, teléfonos ni archivos binarios privados.</p>
      </section>

      <section className="grid gap-5 md:grid-cols-2">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2"><Download className="h-5 w-5 text-slate-600"/><h2 className="text-lg font-semibold text-slate-900">Crear backup</h2></div>
          <p className="mt-2 text-sm leading-6 text-slate-600">Exporta únicamente datos asociados a esta institución. El archivo se descarga en tu equipo y queda bajo tu custodia.</p>
          <button type="button" onClick={exportBackup} disabled={busy !== null} className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">
            {busy === "export" ? <LoaderCircle className="h-4 w-4 animate-spin"/> : <Download className="h-4 w-4"/>}
            {busy === "export" ? "Generando…" : "Generar y descargar backup"}
          </button>
        </article>

        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2"><Upload className="h-5 w-5 text-slate-600"/><h2 className="text-lg font-semibold text-slate-900">Restaurar backup</h2></div>
          <p className="mt-2 text-sm leading-6 text-slate-600">Seleccioná un backup de esta misma institución. Primero se verifica el manifiesto, el checksum, las identidades y las referencias; después se habilita la confirmación.</p>
          <input ref={inputRef} type="file" accept="application/json,.json" onChange={(event) => void inspectFile(event.target.files?.[0])} className="mt-5 block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:font-semibold file:text-slate-800" disabled={busy !== null}/>
          {filename && <p className="mt-2 truncate text-xs text-slate-500">{filename}</p>}
        </article>
      </section>

      {preview && <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-6">
        <div className="flex items-center gap-2"><FileCheck2 className="h-5 w-5 text-amber-700"/><h2 className="text-lg font-semibold text-slate-900">Informe previo de restauración</h2></div>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-white p-3"><p className="text-xs text-slate-500">Registros académicos</p><p className="text-xl font-bold tabular-nums">{totalRows}</p></div>
          <div className="rounded-xl bg-white p-3"><p className="text-xs text-slate-500">Membresías revisadas</p><p className="text-xl font-bold tabular-nums">{preview.memberships}</p></div>
          <div className="rounded-xl bg-white p-3"><p className="text-xs text-slate-500">Perfiles referenciados</p><p className="text-xl font-bold tabular-nums">{preview.profile_snapshots}</p></div>
          <div className="rounded-xl bg-white p-3"><p className="text-xs text-slate-500">Membresías a recuperar</p><p className="text-xl font-bold tabular-nums">{preview.missing_memberships}</p></div>
        </div>
        <div className="mt-4 rounded-xl bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Detalle de filas del backup</p>
          <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
            {Object.entries(preview.counts).map(([table, count]) => <div key={table} className="flex justify-between gap-2"><span className="text-slate-600">{table.replaceAll("_"," ")}</span><strong className="tabular-nums">{count}</strong></div>)}
          </div>
        </div>
        {preview.import_summary && <div className="mt-4 rounded-xl bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Historial de cargas CSV · proceso 1.0.0</p>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div><p className="text-xs text-slate-500">Filas procesadas</p><p className="text-lg font-bold tabular-nums">{preview.import_summary.source_rows}</p></div>
            <div><p className="text-xs text-slate-500">Incorporadas</p><p className="text-lg font-bold tabular-nums">{preview.import_summary.imported}</p></div>
            <div><p className="text-xs text-slate-500">Omitidas</p><p className="text-lg font-bold tabular-nums">{preview.import_summary.skipped}</p></div>
            <div><p className="text-xs text-slate-500">Pendientes</p><p className="text-lg font-bold tabular-nums">{preview.import_summary.pending}</p></div>
            <div><p className="text-xs text-slate-500">Errores</p><p className="text-lg font-bold tabular-nums">{preview.import_summary.errors}</p></div>
          </div>
          <p className="mt-3 text-xs text-slate-500">{preview.import_trace_batches} etapas registradas · {preview.import_summary.batches} lotes · {preview.import_summary.mapping_count} correspondencias externas/internas conservadas</p>
          <p className="mt-1 text-xs text-slate-500">Período registrado: {preview.import_summary.first_recorded_at ? new Date(preview.import_summary.first_recorded_at).toLocaleString("es-AR") : "sin cargas registradas"}{preview.import_summary.last_recorded_at && preview.import_summary.last_recorded_at !== preview.import_summary.first_recorded_at ? " — " + new Date(preview.import_summary.last_recorded_at).toLocaleString("es-AR") : ""}</p>
          <div className="mt-3 grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
            {Object.entries(preview.import_summary.by_dataset).map(([dataset,counts]) => <div key={dataset} className="flex justify-between gap-3 border-b border-slate-100 py-1"><span className="text-slate-600">{dataset.replaceAll("_"," ")}</span><span className="text-right text-xs tabular-nums">+{counts.imported} · omitidas {counts.skipped} · pendientes {counts.pending} · errores {counts.errors}</span></div>)}
          </div>
        </div>}

        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Correspondencias externas e internas</p>
              <p className="mt-1 text-sm text-slate-600">Comparación de solo lectura con los registros actuales de esta institución. No se modifican datos.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => downloadCorrespondence("json")} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Descargar JSON</button>
              <button type="button" onClick={() => downloadCorrespondence("csv")} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Descargar CSV</button>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Correspondencias</p><p className="text-xl font-bold tabular-nums">{preview.correspondence_report.totals.total}</p></div>
            <div className="rounded-lg bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Vigentes</p><p className="text-xl font-bold tabular-nums text-emerald-800">{preview.correspondence_report.totals.current}</p></div>
            <div className="rounded-lg bg-amber-50 p-3"><p className="text-xs text-amber-700">Referencias faltantes</p><p className="text-xl font-bold tabular-nums text-amber-800">{preview.correspondence_report.totals.missing}</p></div>
            <div className="rounded-lg bg-red-50 p-3"><p className="text-xs text-red-700">Conflictos</p><p className="text-xl font-bold tabular-nums text-red-800">{preview.correspondence_report.totals.conflicts}</p></div>
          </div>
          {([
            ["alumnos", "Alumnos"],
            ["tutores", "Tutores"],
            ["vinculos_tutor_alumno", "Vínculos tutor-alumno"],
            ["asignaciones_personal", "Personal y asignaciones"],
          ] as const).map(([key, title]) => {
            const items = preview.correspondence_report.groups[key] ?? [];
            return <details key={key} className="mt-3 rounded-lg border border-slate-200">
              <summary className="cursor-pointer px-3 py-3 text-sm font-semibold text-slate-800">{title} · {items.length} correspondencias</summary>
              <div className="space-y-3 border-t border-slate-100 p-3">
                {items.length === 0 && <p className="text-sm text-slate-500">No hay correspondencias registradas en esta categoría.</p>}
                {items.map((item, index) => <article key={String(item.lote ?? "") + ":" + String(item.identificador_externo ?? "") + ":" + index} className="rounded-lg bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900">ID externo: <span className="font-mono font-normal">{String(item.identificador_externo ?? "—")}</span></p>
                    <span className={`rounded-full px-2 py-1 text-xs font-semibold ${item.estado_revision === "vigente" ? "bg-emerald-100 text-emerald-800" : item.estado_revision === "conflicto" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>{String(item.estado_revision ?? "sin revisar")}</span>
                  </div>
                  <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                    {([
                      ["ID interno", item.id_destino],
                      ["ID membresía", item.id_membresia],
                      ["ID alumno", item.id_alumno],
                      ["ID relación/tutor", item.id_tutor_relacion],
                      ["ID asignación", item.id_asignacion],
                      ["Perfil", item.perfil],
                      ["Estado membresía", item.estado_membresia],
                      ["Estado alumno", item.estado_alumno],
                      ["Estado relación", item.estado_relacion],
                      ["Estado asignación", item.estado_asignacion],
                      ["Tipo asignación", item.tipo_asignacion],
                      ["División", item.division_id],
                      ["Materia/curso", item.materia_curso_id],
                      ["Inicio / fin", [item.inicio, item.fin].filter(Boolean).join(" — ")],
                      ["Referencias externas", item.referencias_externas],
                      ["Permisos de relación", item.permisos_relacion],
                    ] as const).filter(([, value]) => value !== null && value !== undefined && value !== "").map(([label, value]) =>
                      <div key={label} className="flex min-w-0 gap-2"><dt className="shrink-0 text-slate-500">{label}:</dt><dd className="break-all font-medium text-slate-800">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd></div>
                    )}
                  </dl>
                  <p className="mt-2 text-xs text-slate-600">{String(item.detalle_revision ?? "")}</p>
                </article>)}
              </div>
            </details>;
          })}
          <p className="mt-3 text-xs text-slate-500">El informe no contiene correos electrónicos ni IDs Auth. Los identificadores externos inválidos o que parezcan correos se omiten.</p>
        </div>
        <p className="mt-4 text-sm leading-6 text-slate-700">{preview.policy}</p>
        <p className="mt-2 break-all text-xs text-slate-500">SHA-256: {preview.checksum}</p>
        {preview.can_restore ? <>
          <label className="mt-5 block text-sm font-semibold text-slate-800">Escribí RESTAURAR {slug} para confirmar</label>
          <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm" placeholder={`RESTAURAR ${slug}`} autoComplete="off"/>
          <button type="button" onClick={restore} disabled={busy !== null || confirmation !== `RESTAURAR ${slug}`} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">
            {busy === "restore" && <LoaderCircle className="h-4 w-4 animate-spin"/>} Confirmar restauración incremental
          </button>
        </> : <p className="mt-4 rounded-lg border border-red-200 bg-white p-3 text-sm font-medium text-red-700">Restauración bloqueada: el archivo presenta un conflicto entre el ID de membresía y la identidad. No se reasignarán cuentas.</p>}
      </section>}

      {message && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>}

      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
        <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-slate-700"/><h2 className="font-semibold text-slate-900">Límites de seguridad</h2></div>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700">
          <li>El backup queda vinculado al ID exacto de esta institución; no se puede restaurar en otra institución.</li>
          <li>Las cuentas Auth, contraseñas, tokens y sesiones nunca se exportan ni se crean durante la restauración. Solo se recuperan membresías si su usuario Auth ya existe; las recuperadas quedan en estado finalizado y requieren habilitación manual.</li>
          <li>Los estados de membresías existentes no se modifican. Las membresías faltantes se recrean sin acceso (estado finalizado); la habilitación posterior debe realizarse desde el ABM institucional. Los perfiles personales faltantes se recuperan solo si existe el usuario Auth y nunca se sobrescriben perfiles existentes. Los roles Administrador institucional y Superadministrador nunca se reponen desde un archivo.</li>
          <li>Los registros existentes no se sobrescriben ni se eliminan. Las filas duplicadas se omiten mediante claves únicas.</li>
          <li>La restauración se ejecuta en una transacción de base de datos y queda registrada en la auditoría institucional.</li>
          <li>Los archivos binarios privados, fotos, adjuntos y sus rutas de almacenamiento no forman parte de esta primera versión; el contenido de texto y los registros asociados sí se incluyen cuando pertenecen a las tablas habilitadas.</li>
          <li>El historial de auditoría anterior no se restaura ni se altera; las operaciones de backup y restauración agregan sus propios registros nuevos.</li>
          <li>Esta primera versión admite hasta 12 MB y 50.000 registros por archivo; para instituciones con historiales mayores habrá que incorporar exportación por partes y almacenamiento privado antes de usarla como backup integral de producción.</li>
        </ul>
      </section>
    </main>
  );
}

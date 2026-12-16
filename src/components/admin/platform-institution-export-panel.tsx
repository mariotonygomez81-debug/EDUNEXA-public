"use client";

import { useEffect, useMemo, useState } from "react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type AcademicYear = { id:string; name:string; status:string; starts_on:string; ends_on:string };
type ExportModule = "classroom_attendance_sessions" | "classroom_attendance_records";
type Preview = {
  institution_id:string; academic_year_id:string;
  modules:Record<string,{count:number;available:boolean}>;
  not_exportable:Array<{key:string;reason:string}>;
  total_records?:number; within_limit?:boolean; limit?:number;
};
const MODULES:Array<{key:ExportModule;title:string;description:string}> = [
  {key:"classroom_attendance_sessions",title:"Sesiones de asistencia",description:"Fechas, aulas, divisiones y estado de cada sesión."},
  {key:"classroom_attendance_records",title:"Registros de asistencia",description:"Estado de asistencia por alumno, vinculado a la sesión."},
];

export default function PlatformInstitutionExportPanel({institutions}:{institutions:PlatformInstitution[]}) {
  const [institutionId,setInstitutionId]=useState("");
  const [years,setYears]=useState<AcademicYear[]>([]);
  const [academicYearId,setAcademicYearId]=useState("");
  const [modules,setModules]=useState<ExportModule[]>(MODULES.map(item=>item.key));
  const [preview,setPreview]=useState<Preview|null>(null);
  const [loadingYears,setLoadingYears]=useState(false);
  const [busy,setBusy]=useState<"preview"|"download"|null>(null);
  const [message,setMessage]=useState("");
  const institution=useMemo(()=>institutions.find(item=>item.id===institutionId)??null,[institutions,institutionId]);
  const academicYear=useMemo(()=>years.find(item=>item.id===academicYearId)??null,[years,academicYearId]);

  useEffect(()=>{
    setYears([]);setAcademicYearId("");setPreview(null);setMessage("");
    if(!institutionId)return;
    let active=true;
    setLoadingYears(true);
    fetch(`/api/platform/institution-export?institutionId=${encodeURIComponent(institutionId)}`,{cache:"no-store"})
      .then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(typeof data.error==="string"?data.error:"No se pudieron cargar los ciclos lectivos.");return data;})
      .then(data=>{if(!active)return;const rows=Array.isArray(data.academicYears)?data.academicYears as AcademicYear[]:[];setYears(rows);})
      .catch(error=>{if(active)setMessage(error instanceof Error?error.message:"No se pudieron cargar los ciclos lectivos.");})
      .finally(()=>{if(active)setLoadingYears(false);});
    return()=>{active=false;};
  },[institutionId]);

  function toggleModule(key:ExportModule,checked:boolean) {
    setModules(current=>checked?[...current,key]:current.filter(item=>item!==key));
    setPreview(null);
  }

  async function run(action:"preview"|"download") {
    if(!institutionId||!academicYearId||modules.length===0)return;
    setBusy(action);setMessage("");
    try {
      const response=await fetch("/api/platform/institution-export",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,institutionId,academicYearId,modules}),
      });
      if(!response.ok) {
        const data=await response.json().catch(()=>({}));
        throw new Error(typeof data.error==="string"?data.error:"No se pudo completar la operación.");
      }
      if(action==="preview") {
        const data=await response.json();
        setPreview(data.preview as Preview);
        setMessage(data.preview?.within_limit===false
          ? "El paquete supera el límite total de 250.000 registros y no se puede descargar."
          : "Vista previa calculada desde los registros actuales de la base de datos.");
      } else {
        const blob=await response.blob();
        const url=URL.createObjectURL(blob);
        const anchor=document.createElement("a");
        anchor.href=url;anchor.download=`EDUNEXA-${institution?.slug??"institucion"}-${academicYear?.name??"ciclo"}-export.zip`;
        document.body.appendChild(anchor);anchor.click();anchor.remove();URL.revokeObjectURL(url);
        setMessage("ZIP generado y entregado. La operación quedó registrada en la auditoría global.");
      }
    } catch(error) {setMessage(error instanceof Error?error.message:"No se pudo completar la operación.");}
    finally {setBusy(null);}
  }

  const total=preview?Object.values(preview.modules??{}).reduce((sum,item)=>sum+(Number(item?.count)||0),0):0;
  const field="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-3 text-sm text-white outline-none focus:border-cyan-300/40 disabled:opacity-50";
  return <section id="platform-institution-export" className="scroll-mt-6 space-y-4 rounded-2xl border border-emerald-200/20 bg-emerald-950/10 p-4 sm:p-5">
    <div>
      <p className="text-[11px] font-bold tracking-[0.16em] text-emerald-200">EXPORTACIÓN INSTITUCIONAL · SUPERADMINISTRADOR</p>
      <h3 className="mt-1 text-lg font-bold text-white">Exportación masiva por ciclo lectivo</h3>
      <p className="mt-1 text-sm leading-6 text-slate-400">Seleccioná una sola institución y un solo ciclo lectivo. La exportación no requiere abrir un Escritorio Remoto.</p>
      <p className="mt-2 rounded-lg border border-amber-200/15 bg-amber-200/[0.04] px-3 py-2 text-xs leading-5 text-amber-100/80">Alcance habilitado en esta versión: asistencia de aulas virtuales (sesiones y registros). Los demás módulos no se incluyen hasta certificar su relación con el ciclo lectivo y sus campos exportables.</p>
    </div>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="space-y-1.5 text-xs font-semibold text-slate-300">Institución
        <select className={field} value={institutionId} onChange={event=>setInstitutionId(event.target.value)}>
          <option value="">Seleccionar institución…</option>
          {institutions.map(item=><option key={item.id} value={item.id}>{item.display_name} · {item.slug}</option>)}
        </select>
      </label>
      <label className="space-y-1.5 text-xs font-semibold text-slate-300">Ciclo lectivo
        <select className={field} value={academicYearId} onChange={event=>{setAcademicYearId(event.target.value);setPreview(null);}} disabled={!institutionId||loadingYears}>
          <option value="">{loadingYears?"Cargando ciclos…":"Seleccionar ciclo lectivo…"}</option>
          {years.map(item=><option key={item.id} value={item.id}>{item.name} · {item.status}</option>)}
        </select>
      </label>
    </div>
    {institutionId&&!loadingYears&&years.length===0&&<p className="rounded-lg border border-amber-200/20 bg-amber-200/5 px-3 py-2 text-xs text-amber-100">Esta institución no tiene ciclos lectivos registrados.</p>}
    <div className="space-y-2">
      <p className="text-xs font-bold text-slate-300">Conjuntos de datos incluidos</p>
      {MODULES.map(item=><label key={item.key} className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-slate-950/45 p-3">
        <input type="checkbox" checked={modules.includes(item.key)} onChange={event=>toggleModule(item.key,event.target.checked)} className="mt-1 h-4 w-4 accent-emerald-400"/>
        <span><strong className="block text-sm text-white">{item.title}</strong><span className="mt-0.5 block text-xs text-slate-400">{item.description}</span></span>
      </label>)}
      <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-3">
        <p className="text-sm font-semibold text-slate-300">Metadatos de documentos administrativos</p>
        <p className="mt-0.5 text-xs text-slate-500">No se ofrecen para este paquete porque el esquema actual no permite asociarlos de forma verificable a un ciclo lectivo.</p>
      </div>
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!institutionId||!academicYearId||modules.length===0||!!busy} onClick={()=>void run("preview")} className="rounded-xl border border-emerald-200/25 px-4 py-2.5 text-sm font-bold text-emerald-100 disabled:opacity-40">{busy==="preview"?"Calculando…":"Vista previa"}</button>
      <button type="button" disabled={!institutionId||!academicYearId||modules.length===0||!!busy||!preview||preview.within_limit===false} onClick={()=>void run("download")} className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-40">{busy==="download"?"Generando ZIP…":"Generar ZIP y auditar"}</button>
    </div>
    {preview&&<div className="space-y-2 rounded-xl border border-emerald-200/20 bg-slate-950/50 p-3">
      <div className="flex flex-wrap justify-between gap-2"><p className="text-sm font-bold text-white">Vista previa</p><p className="text-sm font-bold text-emerald-200">{total.toLocaleString("es-AR")} registros</p></div>
      <p className="text-xs text-slate-400">{institution?.display_name} · Ciclo {academicYear?.name}</p>
      {MODULES.filter(item=>modules.includes(item.key)).map(item=><div key={item.key} className="flex justify-between gap-3 border-t border-white/5 pt-2 text-xs"><span className="text-slate-300">{item.title}</span><strong className="text-white">{(preview.modules?.[item.key]?.count??0).toLocaleString("es-AR")}</strong></div>)}
      <p className="text-[11px] leading-5 text-slate-500">El ZIP contendrá un CSV por conjunto seleccionado y un manifest.json con alcance, cantidades, exclusiones y hashes SHA-256.</p>
    </div>}
    {message&&<p role="status" className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-slate-300">{message}</p>}
  </section>;
}

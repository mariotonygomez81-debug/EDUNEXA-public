"use client";

import { useMemo, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import PlatformOperationsPanel from "@/components/admin/platform-operations-panel";
import PlatformGovernancePanel from "@/components/admin/platform-governance-panel";
import SuperadminWorkspaceSelector from "@/components/admin/superadmin-workspace-selector";
import PlatformBackupsPanel from "@/components/admin/platform-backups-panel";
import PlatformGlobalSettingsPanel from "@/components/admin/platform-global-settings-panel";
import PlatformGlobalIdentitiesPanel from "@/components/admin/platform-global-identities-panel";
import PlatformUserImportHistoryPanel from "@/components/admin/platform-user-import-history-panel";
import PlatformInstitutionExportPanel from "@/components/admin/platform-institution-export-panel";
import {
  Activity, AlertTriangle, ArrowUpRight, Bot, Building2, CheckCircle2, CircleHelp,
  ClipboardCheck, Cloud, Copy, Database, FileSpreadsheet, GitBranch, Globe2, KeyRound, Layers3,
  LockKeyhole, Network, Search, Settings2, ShieldAlert, ShieldCheck, UploadCloud, Users, type LucideIcon,
} from "lucide-react";

export type PlatformInstitution = {
  id: string;
  display_name: string;
  legal_name: string;
  slug: string;
  status: string;
  locale: string;
  timezone: string;
  tax_id?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  address_line?: string | null;
  city?: string | null;
  province?: string | null;
  country?: string | null;
  website_url?: string | null;
  logo_path?: string | null;
  created_at: string;
  updated_at: string;
};

type Props = { institutions: PlatformInstitution[]; loadError: string | null };

const statusLabel: Record<string, string> = {
  active: "Activa", suspended: "Suspendida", inactive: "Inactiva", pending: "Pendiente",
};

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium" }).format(date);
};

function Metric({ label, value, detail, icon: Icon }: { label: string; value: string | number; detail: string; icon: LucideIcon }) {
  return <article className="flex min-h-[88px] items-center gap-3 rounded-xl border border-white/10 bg-white/[0.045] px-3 py-2.5 shadow-sm shadow-black/10">
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-200/15 bg-cyan-200/[0.06]"><Icon size={15} className="text-cyan-200"/></span>
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2"><span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</span><strong className="text-2xl font-bold leading-none tracking-tight text-white">{value}</strong></div>
      <p className="mt-1 text-[10px] text-slate-500">{detail}</p>
    </div>
  </article>;
}

function ToolCard({ title, description, icon: Icon, status, tone = "cyan", href }: {
  title: string; description: string; icon: LucideIcon; status?: string; tone?: "cyan" | "violet" | "amber"; href?: string;
}) {
  const tones = {
    cyan: "border-cyan-300/20 bg-cyan-300/10 text-cyan-200",
    violet: "border-violet-300/20 bg-violet-300/10 text-violet-200",
    amber: "border-amber-300/20 bg-amber-300/10 text-amber-200",
  };
  const content = <>
    <div className="flex items-start justify-between gap-3">
      <span className={`flex h-10 w-10 items-center justify-center rounded-xl border ${tones[tone]}`}><Icon size={19}/></span>
      <span className="rounded-full border border-white/10 px-2.5 py-1 text-[10px] font-semibold text-slate-400">{status ?? (href ? "Abrir sección" : "No habilitado")}</span>
    </div>
    <h3 className="mt-4 font-bold text-white">{title}</h3>
    <p className="mt-1 text-sm leading-6 text-slate-400">{description}</p>
    {href && <span className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-cyan-200">Abrir sección <ArrowUpRight size={13}/></span>}
  </>;
  return href
    ? <Link href={href} className="flex min-h-[170px] flex-col rounded-2xl border border-cyan-200/25 bg-white/[0.04] p-5 transition hover:border-cyan-200/50 hover:bg-cyan-200/[0.07] focus:outline-none focus:ring-2 focus:ring-cyan-300">{content}</Link>
    : <article className="flex min-h-[170px] flex-col rounded-2xl border border-white/10 bg-white/[0.04] p-5">{content}</article>;
}


type InstitutionEditForm = {
  displayName: string; legalName: string; locale: string; timezone: string; taxId: string;
  contactEmail: string; contactPhone: string; addressLine: string; city: string;
  province: string; country: string; websiteUrl: string; reason: string;
};
const emptyEdit: InstitutionEditForm = {
  displayName:"",legalName:"",locale:"es-AR",timezone:"America/Argentina/Buenos_Aires",
  taxId:"",contactEmail:"",contactPhone:"",addressLine:"",city:"",province:"",
  country:"Argentina",websiteUrl:"",reason:"",
};

export function InstitutionLifecyclePanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [slug, setSlug] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<PlatformInstitution | null>(null);
  const [editForm, setEditForm] = useState<InstitutionEditForm>(emptyEdit);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [inventory, setInventory] = useState(institutions);
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryStatus, setInventoryStatus] = useState("all");
  const [inventoryLoading, setInventoryLoading] = useState(false);

  // Keep server-refreshed inventory props in sync with the interactive filter state.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setInventory(institutions); }, [institutions]);

  async function searchInventory(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setInventoryLoading(true); setMessage("");
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (inventorySearch.trim()) params.set("search", inventorySearch.trim());
      if (inventoryStatus !== "all") params.set("status", inventoryStatus);
      const response = await fetch(`/api/platform/institutions?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo filtrar el inventario institucional.");
      setInventory(Array.isArray(data.institutions) ? data.institutions as PlatformInstitution[] : []);
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo filtrar el inventario institucional."); }
    finally { setInventoryLoading(false); }
  }

  async function createInstitution(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("create"); setMessage("");
    try {
      const response = await fetch("/api/platform/institutions", {
        method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},
        body:JSON.stringify({displayName,legalName,slug:slug.toLowerCase().replace(/[^a-z0-9-]/g,"-"),reason}),
      });
      const data = await response.json().catch(()=>({}));
      if (!response.ok) throw new Error(typeof data.error==="string"?data.error:"No se pudo crear la institución.");
      setDisplayName("");setLegalName("");setSlug("");setReason("");
      setMessage("Solicitud de alta registrada. La institución queda pendiente según la política del backend.");router.refresh();
    } catch(error) { setMessage(error instanceof Error?error.message:"Error al crear la institución."); }
    finally { setBusy(""); }
  }

  function beginEdit(institution: PlatformInstitution) {
    setEditing(institution); setLogoFile(null); setRemoveLogo(false);
    setEditForm({
      displayName:institution.display_name,legalName:institution.legal_name,locale:institution.locale,
      timezone:institution.timezone,taxId:institution.tax_id??"",contactEmail:institution.contact_email??"",
      contactPhone:institution.contact_phone??"",addressLine:institution.address_line??"",
      city:institution.city??"",province:institution.province??"",country:institution.country??"Argentina",
      websiteUrl:institution.website_url??"",reason:"",
    });
    setMessage("");
  }

  async function saveInstitution(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editing) return;
    if (editForm.reason.trim().length<12) { setMessage("La edición requiere un motivo de al menos 12 caracteres."); return; }
    setBusy(editing.id); setMessage("");
    try {
      const form = new FormData();
      Object.entries(editForm).forEach(([key,value])=>form.set(key,value));
      form.set("expectedUpdatedAt",editing.updated_at);
      form.set("existingLogoPath",editing.logo_path??"");
      form.set("removeLogo",removeLogo?"true":"false");
      if (logoFile) form.set("logo",logoFile);
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 30000);
      let response: Response;
      try {
        response = await fetch(`/api/platform/institutions/${editing.id}`,{
          method:"PATCH",headers:{"Idempotency-Key":crypto.randomUUID()},body:form,
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeout);
      }
      const data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(typeof data.error==="string"?data.error:"No se pudo actualizar la institución.");
      setEditing(null);setLogoFile(null);setRemoveLogo(false);
      setMessage("Ficha institucional actualizada correctamente.");router.refresh();
    } catch(error) {
      const timedOut = error instanceof DOMException && error.name === "AbortError";
      setMessage(timedOut
        ? "El servidor no respondió en 30 segundos. No se recibió confirmación; actualizá la ficha antes de volver a intentar."
        : error instanceof Error ? error.message : "Error al editar la institución.");
    }
    finally { setBusy(""); }
  }

  async function changeStatus(institution: PlatformInstitution, nextStatus: "active" | "suspended") {
    const reasonText=window.prompt(nextStatus==="suspended"?"Motivo de suspensión (mínimo 12 caracteres):":"Motivo de activación (mínimo 12 caracteres):");
    if(!reasonText||reasonText.trim().length<12){setMessage("La operación requiere un motivo de al menos 12 caracteres.");return;}
    setBusy(institution.id);setMessage("");
    try{
      const response=await fetch(`/api/platform/institutions/${institution.id}/status`,{
        method:"PATCH",headers:{"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},
        body:JSON.stringify({status:nextStatus,expectedUpdatedAt:institution.updated_at,reason:reasonText.trim()}),
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(typeof data.error==="string"?data.error:"No se pudo cambiar el estado.");
      setMessage(nextStatus==="active"?"Institución activada.":"Institución suspendida.");router.refresh();
    }catch(error){setMessage(error instanceof Error?error.message:"Error al cambiar el estado.");}
    finally{setBusy("");}
  }

  const fieldClass="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300/50 focus:outline-none";
  const setField=(key:keyof InstitutionEditForm,value:string)=>setEditForm(current=>({...current,[key]:value}));
  const logoUrl=(path:string)=>`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/institution-logos/${path.split("/").map(encodeURIComponent).join("/")}`;

  return (
    <section id="institution-lifecycle" className="scroll-mt-6 space-y-4 rounded-2xl border border-cyan-200/15 bg-cyan-950/20 p-5">
      <div><p className="text-[11px] font-bold tracking-[0.16em] text-cyan-200">ABM DE PLATAFORMAS · FICHA INSTITUCIONAL</p>
        <h3 className="mt-1 text-lg font-bold text-white">Altas, edición integral, activación y suspensión</h3>
        <p className="mt-1 text-xs leading-5 text-slate-400">Gestioná identidad, datos legales, contacto, ubicación, configuración regional y logo. Cada cambio queda auditado.</p></div>
      {message&&<p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] px-3 py-2 text-sm text-cyan-100">{message}</p>}
      <form onSubmit={createInstitution} className="grid gap-2 md:grid-cols-2">
        <input value={displayName} onChange={e=>setDisplayName(e.target.value)} minLength={2} maxLength={160} required placeholder="Nombre institucional" aria-label="Nombre institucional" className={fieldClass}/>
        <input value={legalName} onChange={e=>setLegalName(e.target.value)} minLength={2} maxLength={200} required placeholder="Razón social" aria-label="Razón social" className={fieldClass}/>
        <input value={slug} onChange={e=>setSlug(e.target.value)} minLength={2} maxLength={80} required placeholder="identificador-institucion" aria-label="Identificador" className={fieldClass}/>
        <input value={reason} onChange={e=>setReason(e.target.value)} minLength={12} maxLength={1000} required placeholder="Motivo del alta (mínimo 12 caracteres)" aria-label="Motivo del alta" className={fieldClass}/>
        <div className="md:col-span-2"><button disabled={!!busy} className="rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">{busy==="create"?"Registrando…":"Registrar institución"}</button></div>
      </form>
      <form onSubmit={searchInventory} className="grid gap-2 rounded-xl border border-white/10 bg-slate-950/40 p-3 md:grid-cols-[1fr_220px_auto]">
        <input value={inventorySearch} onChange={event=>setInventorySearch(event.target.value)} maxLength={120} placeholder="Buscar por nombre, razón social o identificador" aria-label="Buscar instituciones" className={fieldClass}/>
        <select value={inventoryStatus} onChange={event=>setInventoryStatus(event.target.value)} aria-label="Filtrar por estado" className={fieldClass}><option value="all">Todos los estados</option><option value="active">Activas</option><option value="suspended">Suspendidas</option><option value="inactive">Inactivas</option><option value="pending">Pendientes</option></select>
        <div className="flex gap-2"><button type="submit" disabled={inventoryLoading} className="rounded-lg border border-cyan-200/25 px-4 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">{inventoryLoading?"Buscando…":"Buscar"}</button><button type="button" disabled={inventoryLoading} onClick={()=>{setInventorySearch("");setInventoryStatus("all");void fetch("/api/platform/institutions?limit=100",{cache:"no-store"}).then(async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(typeof data.error==="string"?data.error:"No se pudo cargar el inventario.");setInventory(Array.isArray(data.institutions)?data.institutions as PlatformInstitution[]:[]);}).catch(error=>setMessage(error instanceof Error?error.message:"No se pudo cargar el inventario."));}} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300">Limpiar</button></div>
      </form>
      <div className="flex items-center justify-between gap-2"><p className="text-xs text-slate-400">{inventory.length} instituciones en el resultado actual</p>{inventoryLoading&&<span className="text-xs text-cyan-200">Actualizando inventario…</span>}</div>
      <div className="space-y-2">
        {inventory.map(institution=><div key={institution.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-950/50 p-3">
          <div className="flex items-center gap-3">
            {institution.logo_path?<div aria-label="Logo institucional" className="h-12 w-12 shrink-0 rounded-lg border border-white/10 bg-contain bg-center bg-no-repeat" style={{backgroundImage:`url("${logoUrl(institution.logo_path)}")`}}/>:<div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-xs font-bold text-cyan-200">{institution.display_name.slice(0,2).toUpperCase()}</div>}
            <div><p className="text-sm font-semibold text-white">{institution.display_name}</p><p className="text-xs text-slate-500">{institution.slug} · {statusLabel[institution.status]??institution.status}</p></div>
          </div>
          <div className="flex gap-2"><button type="button" disabled={!!busy} onClick={()=>beginEdit(institution)} className="rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-semibold text-cyan-200 disabled:opacity-50">Editar ficha</button>
            {institution.status==="active"?<button type="button" disabled={!!busy} onClick={()=>void changeStatus(institution,"suspended")} className="rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50">Suspender</button>:<button type="button" disabled={!!busy} onClick={()=>void changeStatus(institution,"active")} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">Activar</button>}
          </div>
        </div>)}
        {!inventory.length && <p className="rounded-xl border border-white/10 p-5 text-center text-sm text-slate-400">No hay instituciones que coincidan con la búsqueda y el estado seleccionados.</p>}
      </div>
      {editing&&<div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-4 py-8" role="dialog" aria-modal="true" aria-labelledby="institution-edit-title">
        <form onSubmit={saveInstitution} className="w-full max-w-4xl space-y-5 rounded-2xl border border-cyan-200/20 bg-slate-900 p-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3"><div><p className="text-[11px] font-bold tracking-[.16em] text-cyan-200">CONFIGURACIÓN INSTITUCIONAL</p><h3 id="institution-edit-title" className="mt-1 text-xl font-bold text-white">Editar ficha del colegio</h3><p className="mt-1 text-xs text-slate-400">Los campos opcionales pueden quedar vacíos.</p></div>
            <button type="button" onClick={()=>setEditing(null)} className="rounded-lg border border-white/15 px-3 py-2 text-sm">Cerrar</button></div>
          <div className="space-y-2"><h4 className="text-sm font-bold text-cyan-100">Identidad y datos legales</h4><div className="grid gap-3 md:grid-cols-2">
            <input className={fieldClass} aria-label="Nombre institucional" placeholder="Nombre institucional" required maxLength={160} value={editForm.displayName} onChange={e=>setField("displayName",e.target.value)}/>
            <input className={fieldClass} aria-label="Razón social" placeholder="Razón social" required maxLength={200} value={editForm.legalName} onChange={e=>setField("legalName",e.target.value)}/>
            <input className={fieldClass} aria-label="CUIT o identificador fiscal" placeholder="CUIT / identificador fiscal" maxLength={40} value={editForm.taxId} onChange={e=>setField("taxId",e.target.value)}/>
            <input className={fieldClass} aria-label="Sitio web" placeholder="https://www.colegio.edu.ar" type="url" value={editForm.websiteUrl} onChange={e=>setField("websiteUrl",e.target.value)}/>
          </div></div>
          <div className="space-y-2"><h4 className="text-sm font-bold text-cyan-100">Contacto institucional</h4><div className="grid gap-3 md:grid-cols-2">
            <input className={fieldClass} aria-label="Correo institucional" placeholder="Correo institucional" type="email" value={editForm.contactEmail} onChange={e=>setField("contactEmail",e.target.value)}/>
            <input className={fieldClass} aria-label="Teléfono institucional" placeholder="Teléfono institucional" type="tel" value={editForm.contactPhone} onChange={e=>setField("contactPhone",e.target.value)}/>
          </div></div>
          <div className="space-y-2"><h4 className="text-sm font-bold text-cyan-100">Ubicación</h4><div className="grid gap-3 md:grid-cols-2">
            <input className={fieldClass} aria-label="Domicilio" placeholder="Domicilio / calle y número" value={editForm.addressLine} onChange={e=>setField("addressLine",e.target.value)}/>
            <input className={fieldClass} aria-label="Localidad" placeholder="Localidad" value={editForm.city} onChange={e=>setField("city",e.target.value)}/>
            <input className={fieldClass} aria-label="Provincia" placeholder="Provincia" value={editForm.province} onChange={e=>setField("province",e.target.value)}/>
            <input className={fieldClass} aria-label="País" placeholder="País" required value={editForm.country} onChange={e=>setField("country",e.target.value)}/>
          </div></div>
          <div className="space-y-2"><h4 className="text-sm font-bold text-cyan-100">Configuración regional</h4><div className="grid gap-3 md:grid-cols-2">
            <input className={fieldClass} aria-label="Idioma" placeholder="Locale (es-AR)" required value={editForm.locale} onChange={e=>setField("locale",e.target.value)}/>
            <input className={fieldClass} aria-label="Zona horaria" placeholder="Zona horaria (America/Argentina/Buenos_Aires)" required value={editForm.timezone} onChange={e=>setField("timezone",e.target.value)}/>
          </div></div>
          <div className="space-y-3"><h4 className="text-sm font-bold text-cyan-100">Logo representativo</h4><div className="flex flex-wrap items-center gap-4">
            {editing.logo_path&&!removeLogo?<div className="h-20 w-20 rounded-xl border border-white/10 bg-contain bg-center bg-no-repeat" style={{backgroundImage:`url("${logoUrl(editing.logo_path)}")`}}/>:<div className="flex h-20 w-20 items-center justify-center rounded-xl border border-dashed border-white/20 text-xs text-slate-500">Sin logo</div>}
            <div className="min-w-[220px] flex-1"><input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setLogoFile(e.target.files?.[0]??null)} className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-cyan-500 file:px-3 file:py-2 file:font-semibold file:text-slate-950"/>
              <p className="mt-1 text-xs text-slate-500">PNG, JPG o WEBP · máximo 2 MB.</p>{logoFile&&<p className="mt-1 text-xs text-cyan-200">Nuevo archivo: {logoFile.name}</p>}
              {editing.logo_path&&<label className="mt-2 flex items-center gap-2 text-xs text-rose-200"><input type="checkbox" checked={removeLogo} onChange={e=>setRemoveLogo(e.target.checked)}/> Quitar logo actual</label>}</div>
          </div></div>
          {message&&<p role="status" aria-live="polite" className="rounded-lg border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">{message}</p>}
          <div><label className="mb-1 block text-sm font-semibold text-cyan-100">Motivo del cambio (obligatorio)</label><textarea className={fieldClass} rows={2} minLength={12} maxLength={1000} required value={editForm.reason} onChange={e=>setField("reason",e.target.value)} placeholder="Describí por qué se actualiza la ficha institucional."/></div>
          <div className="flex flex-wrap justify-end gap-2"><button type="button" onClick={()=>setEditing(null)} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm">Cancelar</button><button type="submit" disabled={!!busy} className="rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">{busy===editing.id?"Guardando ficha…":"Guardar ficha completa"}</button></div>
        </form>
      </div>}
    </section>
  );
}


type PlatformImportRole = { key: string; name: string };
type PlatformImportRow = {
  rowNumber: number;
  email: string;
  firstName: string;
  lastName: string;
  status: "pending" | "ready" | "sent" | "error";
  detail?: string;
  idempotencyKey: string;
};

function parsePlatformCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"' && quoted && source[index + 1] === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell.trim()); cell = "";
      if (row.some(value => value.length)) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (quoted) throw new Error("El CSV contiene comillas sin cerrar.");
  row.push(cell.trim());
  if (row.some(value => value.length)) rows.push(row);
  return rows;
}

const importDirectorSubprofiles = [
  ["rector","Rector"],["vicerrector","Vicerrector"],["secretaria","Secretaría"],
  ["director_proyectos","Director de Proyectos"],["director_deportes","Director de Deportes"],
  ["representante_legal","Representante Legal"],["pedagoga","Pedagoga"],
] as const;

function PlatformUserImportPanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const activeInstitutions = institutions.filter(item => item.status === "active");
  const [institutionId, setInstitutionId] = useState("");
  const [roles, setRoles] = useState<PlatformImportRole[]>([]);
  const [roleKey, setRoleKey] = useState("");
  const [directorSubprofile, setDirectorSubprofile] = useState("");
  const [rows, setRows] = useState<PlatformImportRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [reason, setReason] = useState("");
  const [loadingRoles, setLoadingRoles] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const selectedInstitution = activeInstitutions.find(item => item.id === institutionId) ?? null;

  useEffect(() => {
    let cancelled = false;
    // Reset dependent import form state when its institution changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoles([]);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoleKey(""); setRows([]); setMessage(""); setFileName("");
    setReason(""); setValidated(false); setDirectorSubprofile("");
    if (!selectedInstitution) return;
    setLoadingRoles(true);
    fetch(`/api/platform/user-import/roles?institution=${encodeURIComponent(selectedInstitution.slug)}`, { cache: "no-store" })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudieron cargar los perfiles disponibles.");
        return data;
      })
      .then(data => {
        if (cancelled) return;
        const available = Array.isArray(data?.roles) ? data.roles as PlatformImportRole[] : [];
        setRoles(available);
        setRoleKey(available[0]?.key ?? "");
        if (!available.length) setMessage("El servicio no devolvió perfiles configurados para importar.");
      })
      .catch(error => {
        if (!cancelled) setMessage(error instanceof Error ? error.message : "No se pudieron cargar los perfiles disponibles.");
      })
      .finally(() => { if (!cancelled) setLoadingRoles(false); });
    return () => { cancelled = true; };
  }, [institutionId, selectedInstitution?.slug]);

  async function readFile(file?: File) {
    setMessage(""); setRows([]); setValidated(false);
    if (!file) return;
    setFileName(file.name);
    try {
      const records = parsePlatformCsv(await file.text());
      if (records.length < 2) throw new Error("El CSV debe incluir encabezados y al menos una fila.");
      const headers = records[0].map(value => value.toLocaleLowerCase("es").replace(/^\uFEFF/, "").trim());
      const emailIndex = headers.indexOf("email");
      const firstIndex = headers.indexOf("first_name") >= 0 ? headers.indexOf("first_name") : headers.indexOf("nombre");
      const lastIndex = headers.indexOf("last_name") >= 0 ? headers.indexOf("last_name") : headers.indexOf("apellido");
      if (new Set(headers).size !== headers.length) throw new Error("El CSV contiene encabezados duplicados.");
      if (emailIndex < 0 || firstIndex < 0 || lastIndex < 0) {
        throw new Error("Se requieren las columnas email, first_name y last_name (o nombre y apellido).");
      }
      const parsed = records.slice(1).map((record, index) => {
        if (record.length !== headers.length) {
          throw new Error(`La fila ${index + 2} tiene ${record.length} columnas y el encabezado tiene ${headers.length}.`);
        }
        return {
          rowNumber: index + 2,
          email: (record[emailIndex] ?? "").toLowerCase().trim(),
          firstName: (record[firstIndex] ?? "").trim(),
          lastName: (record[lastIndex] ?? "").trim(),
          status: "pending" as const,
          idempotencyKey: crypto.randomUUID(),
        };
      });
      if (parsed.length > 20) throw new Error("El lote admite hasta 20 filas. El servidor también aplica un límite de 20 invitaciones por hora y actor e institución.");
      setRows(parsed);
      setMessage("Archivo leído. Validá las filas contra la institución y las cuentas existentes antes de importar.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo leer el CSV.");
    }
  }

  async function validateRows() {
    if (!selectedInstitution || !roleKey || !rows.length || validating || busy) return;
    if (roleKey === "director" && !directorSubprofile) {
      setMessage("Seleccioná el subperfil de Directivos.");
      return;
    }
    setValidating(true); setMessage(""); setValidated(false);
    try {
      const response = await fetch("/api/platform/user-import/validate", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          institution: selectedInstitution.slug, roleKey, directorSubprofile,
          rows: rows.map(row => ({ rowNumber: row.rowNumber, email: row.email, firstName: row.firstName, lastName: row.lastName })),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo validar la lista.");
      const results = new Map<number, { status: "ready" | "error"; detail: string }>(
        (Array.isArray(data.rows) ? data.rows : []).map((row: { row_number: number; status: "ready" | "error"; detail?: string }): [number, { status: "ready" | "error"; detail: string }] =>
          [Number(row.row_number), { status: row.status, detail: row.detail ?? "" }]),
      );
      setRows(current => current.map(row => {
        const result = results.get(row.rowNumber);
        return result ? { ...row, status: result.status, detail: result.detail } : { ...row, status: "error", detail: "El servidor no devolvió resultado para esta fila." };
      }));
      setValidated(true);
      const ready = [...results.values()].filter(row => row.status === "ready").length;
      const invalid = [...results.values()].filter(row => row.status === "error").length;
      setMessage(`Validación del servidor completada: ${ready} filas listas y ${invalid} con observaciones. Todavía no se creó ninguna cuenta.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo validar la lista.");
    } finally {
      setValidating(false);
    }
  }

  async function importRowsNow() {
    if (!selectedInstitution || !validated || !reason.trim() || reason.trim().length < 12
      || !rows.some(row => row.status === "ready") || busy) return;
    if (roleKey === "director" && !directorSubprofile) { setMessage("Seleccioná el subperfil de Directivos."); return; }
    setBusy(true); setMessage("");
    const next = [...rows];
    for (let index = 0; index < next.length; index += 1) {
      if (next[index].status !== "ready") continue;
      const row = next[index];
      try {
        const response = await fetch("/api/platform/user-import/invite", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": row.idempotencyKey },
          body: JSON.stringify({
            institution: selectedInstitution.slug, email: row.email, firstName: row.firstName,
            lastName: row.lastName, roleKey, directorSubprofile, reason: reason.trim(),
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) next[index] = { ...row, status: "error", detail: data.error || "No se pudo enviar la invitación." };
        else next[index] = { ...row, status: "sent", detail: data.invitation?.message || "Invitación registrada; membresía pendiente de aprobación institucional." };
      } catch (error) {
        next[index] = { ...row, status: "error", detail: error instanceof Error ? error.message : "Error de conexión al enviar la invitación." };
      }
      setRows([...next]);
    }
    const sent = next.filter(row => row.status === "sent").length;
    const failed = next.filter(row => row.status === "error").length;
    setMessage(`Proceso finalizado en ${selectedInstitution.display_name}: ${sent} invitaciones enviadas y ${failed} filas para revisar. Cada resultado se registra en la auditoría global append-only.`);
    setBusy(false);
  }

  return <section id="platform-user-import" className="scroll-mt-6 space-y-4 rounded-2xl border border-emerald-200/15 bg-emerald-950/15 p-5">
    <header className="flex items-center gap-3">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-200/20 bg-emerald-200/10 text-emerald-200"><FileSpreadsheet size={20}/></span>
      <div><p className="text-[11px] font-bold tracking-[.16em] text-emerald-200">ALTAS MASIVAS INSTITUCIONALES</p><h2 className="text-xl font-bold text-white">Importar usuarios por perfil</h2><p className="mt-1 text-sm text-slate-400">Elegí una institución activa y un perfil real; validá cada fila antes de enviar invitaciones individuales.</p></div>
    </header>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-xs font-semibold text-slate-300">Institución de destino
        <select value={institutionId} onChange={event => setInstitutionId(event.target.value)} disabled={busy || validating} className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
          <option value="">Seleccionar institución activa</option>
          {activeInstitutions.map(item => <option key={item.id} value={item.id}>{item.display_name} · {item.slug}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-xs font-semibold text-slate-300">Perfil para toda la lista
        <select value={roleKey} onChange={event => { setRoleKey(event.target.value); setValidated(false); }} disabled={!roles.length || loadingRoles || busy || validating} className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
          <option value="">{loadingRoles ? "Cargando perfiles…" : "Seleccionar perfil"}</option>
          {roles.map(role => <option key={role.key} value={role.key}>{role.name}</option>)}
        </select>
      </label>
      {roleKey === "director" && <label className="grid gap-1 text-xs font-semibold text-slate-300">Subperfil de Directivos
        <select value={directorSubprofile} onChange={event => { setDirectorSubprofile(event.target.value); setValidated(false); }} disabled={busy || validating} className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
          <option value="">Seleccionar subperfil</option>
          {importDirectorSubprofiles.map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>}
      <label className="grid gap-1 text-xs font-semibold text-slate-300">Archivo CSV
        <input type="file" accept=".csv,text/csv" disabled={!selectedInstitution || busy || validating} onChange={event => { const file = event.target.files?.[0]; event.currentTarget.value = ""; void readFile(file); }} className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-slate-200"/>
      </label>
    </div>
    <label className="grid gap-1 text-xs font-semibold text-slate-300">Motivo de la importación (mínimo 12 caracteres)
      <textarea value={reason} onChange={event => setReason(event.target.value)} disabled={busy} rows={2} maxLength={1000} placeholder="Indicá el motivo institucional de estas invitaciones." className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/>
    </label>
    <p className="text-xs leading-5 text-slate-500">Columnas: <code>email,first_name,last_name</code>; también se aceptan <code>nombre,apellido</code>. Máximo 20 filas por lote. La validación consulta perfiles configurados, cuentas Auth existentes, duplicados y el límite horario. Las invitaciones crean membresías en estado <code>invited</code>; el administrador institucional conserva la aprobación para activar el acceso.</p>
    {fileName && <p className="text-xs text-emerald-200">Archivo: {fileName}</p>}
    {message && <p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] p-3 text-xs text-cyan-100">{message}</p>}
    {rows.length > 0 && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-white">Vista previa · {rows.length} filas · {rows.filter(row => row.status === "ready").length} listas · {rows.filter(row => row.status === "error").length} con errores · {rows.filter(row => row.status === "sent").length} enviadas</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void validateRows()} disabled={busy || validating || !selectedInstitution || !roleKey} className="inline-flex items-center gap-2 rounded-lg border border-emerald-200/20 px-4 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-50">{validating ? "Validando…" : "Validar filas"}</button>
          <button type="button" onClick={() => void importRowsNow()} disabled={busy || !validated || reason.trim().length < 12 || !rows.some(row => row.status === "ready")} className="inline-flex items-center gap-2 rounded-lg bg-emerald-300 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{busy ? "Enviando…" : <><UploadCloud size={14}/> Importar invitaciones</>}</button>
        </div>
      </div>
      <div className="max-h-80 overflow-auto rounded-xl border border-white/10"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-2">Fila</th><th className="p-2">Correo</th><th className="p-2">Nombre</th><th className="p-2">Resultado por fila</th></tr></thead><tbody>{rows.map(row => <tr key={row.rowNumber} className="border-t border-white/5"><td className="p-2 text-slate-500">{row.rowNumber}</td><td className="p-2 text-slate-200">{row.email || "—"}</td><td className="p-2 text-slate-300">{[row.firstName,row.lastName].filter(Boolean).join(" ") || "—"}</td><td className={`p-2 ${row.status === "sent" ? "text-emerald-200" : row.status === "error" ? "text-rose-200" : row.status === "ready" ? "text-emerald-100" : "text-amber-200"}`}>{row.detail || (row.status === "ready" ? "Lista para importar" : row.status === "pending" ? "Pendiente de validación" : row.status)}</td></tr>)}</tbody></table></div>
    </>}
    <p className="text-[11px] text-slate-500">La autorización global se valida en servidor mediante <code>app_metadata.platform_role</code>. Cada invitación usa una clave idempotente propia y registra solicitud y resultado en la auditoría append-only. No se activa ninguna membresía automáticamente.</p>
  </section>;
}

export default function PlatformSuperadminConsole({ institutions, loadError }: Props) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<PlatformInstitution | null>(null);
  const [copied, setCopied] = useState("");

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("es");
    return institutions.filter((institution) => {
      const matchesQuery = !normalized || [
        institution.display_name, institution.legal_name, institution.slug, institution.id,
      ].some((value) => value?.toLocaleLowerCase("es").includes(normalized));
      return matchesQuery && (status === "all" || institution.status === status);
    });
  }, [institutions, query, status]);

  const active = institutions.filter((item) => item.status === "active").length;
  const suspended = institutions.filter((item) => item.status === "suspended").length;
  const other = institutions.length - active - suspended;

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(id);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopied("");
    }
  }

  return <div className="mx-auto max-w-[1680px] px-3 py-4 sm:px-5 lg:px-7">
    <div className="grid gap-5 xl:grid-cols-[250px_minmax(0,1fr)]">
      <aside className="h-fit rounded-3xl border border-white/10 bg-slate-950/80 p-4 shadow-xl xl:sticky xl:top-5">
        <div className="flex items-center gap-3 border-b border-white/10 px-2 pb-4">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-300/10 text-cyan-200"><ShieldCheck size={21}/></span>
          <div><p className="text-sm font-black tracking-wide text-white">EDUNEXA</p><p className="text-[10px] font-semibold uppercase tracking-[.16em] text-slate-500">Control global</p></div>
        </div>
        <p className="px-2 pb-2 pt-5 text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">Espacios de trabajo</p>
        <nav aria-label="Navegación de Superadministración" className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-1">
          <a href="#platform-overview" className="flex items-center gap-3 rounded-xl bg-cyan-300/10 px-3 py-2.5 text-sm font-semibold text-cyan-100 ring-1 ring-cyan-200/15"><Activity size={16}/> Resumen general</a>
          <Link href="/dashboard/platform/institutions" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Building2 size={16}/> Instituciones</Link>
          <Link href="/dashboard/platform/administrators" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Users size={16}/> Administradores</Link>
          <a href="#platform-global-identities" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Users size={16}/> Identidades globales</a>
          <Link href="/dashboard/platform/security" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><ShieldCheck size={16}/> Seguridad y accesos</Link>
          <Link href="/dashboard/platform/audit" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><ClipboardCheck size={16}/> Auditoría global</Link>
          <a href="#operations-panel" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Network size={16}/> Operaciones</a>
          <Link href="/dashboard/platform/infrastructure" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Cloud size={16}/> Infraestructura</Link>
          <Link href="/dashboard/platform/deployments" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Activity size={16}/> Despliegues</Link>
          <Link href="/dashboard/platform/versions" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><GitBranch size={16}/> Versiones y cambios</Link>
          <a href="#platform-backups" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Database size={16}/> Backups</a>
          <a href="#platform-tools" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300 transition hover:bg-white/[.06] hover:text-white"><Layers3 size={16}/> Herramientas</a>
        </nav>
        <div className="mt-5 rounded-2xl border border-emerald-200/15 bg-emerald-300/[.06] p-3">
          <div className="flex items-center gap-2 text-xs font-bold text-emerald-200"><LockKeyhole size={14}/> Entorno protegido</div>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">Acciones globales con autorización y auditoría.</p>
        </div>
      </aside>
      <main className="min-w-0 space-y-6">
    <section id="platform-overview" className="relative overflow-hidden rounded-[24px] border border-cyan-200/15 bg-gradient-to-br from-indigo-950 via-slate-900 to-cyan-950 p-4 shadow-xl shadow-black/15 sm:p-5 lg:p-6">
      <div className="pointer-events-none absolute -right-24 -top-32 h-80 w-80 rounded-full border border-cyan-100/10 shadow-[0_0_0_30px_rgba(103,232,249,.02),0_0_0_65px_rgba(103,232,249,.015)]"/>
      <div className="relative mb-4 grid gap-2 border-b border-white/10 pb-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Plataformas registradas" value={loadError ? "—" : institutions.length} detail="Instituciones visibles según RLS" icon={Building2}/>
        <Metric label="Plataformas activas" value={loadError ? "—" : active} detail="Estado activo en el registro" icon={CheckCircle2}/>
        <Metric label="Plataformas suspendidas" value={loadError ? "—" : suspended} detail="Requieren seguimiento" icon={ShieldAlert}/>
        <Metric label="Otros estados" value={loadError ? "—" : other} detail="Pendientes o inactivas" icon={Activity}/>
      </div>
      <div className="relative grid gap-4 xl:grid-cols-[1fr_auto] xl:items-center">
        <div className="max-w-3xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-cyan-200/20 bg-cyan-100/10 px-2.5 py-1 text-[10px] font-bold tracking-[0.15em] text-cyan-100"><ShieldCheck size={13}/> IDENTIDAD GLOBAL VERIFICADA</span>
          <h1 className="mt-2.5 text-2xl font-black tracking-tight text-white sm:text-3xl lg:text-4xl">Superadministración</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">Un único centro de gobierno para supervisar las plataformas educativas, administrar responsables, proteger los datos y coordinar la evolución técnica de EDUNEXA.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="inline-flex items-center gap-2 rounded-xl border border-emerald-300/20 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-200"><LockKeyhole size={14}/> Acceso restringido</span>
          <span className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300"><Globe2 size={14}/> Alcance multiplataforma</span>
          <Link href="/dashboard/platform/administrators" className="inline-flex items-center gap-2 rounded-xl border border-cyan-200/30 bg-cyan-200/10 px-3 py-2 text-xs font-bold text-cyan-100 transition hover:bg-cyan-200/15"><Users size={14}/> Administración de colegios <ArrowUpRight size={13}/></Link>
        </div>
      </div>
    </section>

    <section id="platform-tools" className="scroll-mt-6 space-y-5 rounded-3xl border border-white/10 bg-slate-900/35 p-4 sm:p-6">
      <header>
        <p className="text-[11px] font-bold tracking-[0.18em] text-violet-200">CENTRO DE HERRAMIENTAS</p>
        <h2 className="mt-1 text-xl font-bold text-white">Administración avanzada</h2>
        <p className="mt-1 text-sm text-slate-400">Herramientas organizadas por responsabilidad para encontrar cada operación sin mezclar áreas.</p>
      </header>

      <div className="space-y-4">
        <section aria-labelledby="tools-institutions-title" className="rounded-2xl border border-cyan-200/15 bg-cyan-950/10 p-4 md:p-5">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-200"><Building2 size={19}/></span>
            <div><h3 id="tools-institutions-title" className="font-bold text-white">Instituciones e identidades</h3><p className="text-xs text-slate-400">Altas de colegios, responsables y cuentas institucionales.</p></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <ToolCard title="ABM de plataformas" description="Crear, editar, activar y suspender instituciones, con historial de cambios." icon={Building2} tone="cyan" href="/dashboard/platform/institutions"/>
            <ToolCard title="Administradores de colegios" description="Asignar administradores existentes, revocar accesos y revisar responsables por institución." icon={Users} tone="violet" href="/dashboard/platform/administrators"/>
            <ToolCard title="Importación masiva de usuarios" description="Cargar CSV por institución y perfil, validar filas y enviar invitaciones con auditoría." icon={FileSpreadsheet} tone="cyan" href="#platform-user-import"/>
            <ToolCard title="Exportación masiva por ciclo lectivo" description="Generar un ZIP de una institución y un ciclo, con vista previa, CSV y manifiesto auditado." icon={Database} tone="cyan" href="#platform-institution-export"/>
            <ToolCard title="Superadministradores" description="Solicitar y aprobar altas o revocaciones con dos responsables, ejecución controlada y registro de resultado." icon={KeyRound} tone="amber" href="/dashboard/platform/security"/>
          </div>
        </section>

        <section aria-labelledby="tools-governance-title" className="rounded-2xl border border-violet-200/15 bg-violet-950/10 p-4 md:p-5">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-200"><ShieldCheck size={19}/></span>
            <div><h3 id="tools-governance-title" className="font-bold text-white">Gobierno, seguridad y auditoría</h3><p className="text-xs text-slate-400">Privilegios globales, trazabilidad y controles de acceso.</p></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <ToolCard title="Auditoría global" description="Consultar eventos append-only con actor, institución, motivo y resultado." icon={ClipboardCheck} tone="amber" href="#global-audit"/>
            <ToolCard title="Seguridad y accesos" description="Superadministradores, solicitudes de privilegios, accesos delegados y auditoría global." icon={ShieldCheck} tone="amber" href="/dashboard/platform/security"/>
            <ToolCard title="Configuración global" description="Parámetros institucionales existentes, políticas de acceso y capacidades globales pendientes." icon={Settings2} tone="violet" href="#platform-global-settings"/>
          </div>
        </section>

        <section aria-labelledby="tools-operations-title" className="rounded-2xl border border-emerald-200/15 bg-emerald-950/10 p-4 md:p-5">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-200/20 bg-emerald-200/10 text-emerald-200"><Network size={19}/></span>
            <div><h3 id="tools-operations-title" className="font-bold text-white">Operaciones y continuidad</h3><p className="text-xs text-slate-400">Soporte temporal, clonación segura y asistencia operativa.</p></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <ToolCard title="Acceso delegado a colegios" description="Solicitar, aprobar y revocar acceso temporal de solo lectura con alcance por módulo." icon={Network} tone="cyan" href="#operations-panel"/>
            <ToolCard title="Clonación de plataformas" description="Clonar únicamente configuración institucional permitida; nunca copia alumnos ni expedientes." icon={Layers3} tone="violet" href="#operations-panel"/>
            <ToolCard title="Copiloto EDUNEXA" description="Generar, revisar y aprobar planes de operación controlados y permitidos." icon={Bot} tone="violet" href="#operations-panel"/>
          </div>
        </section>

        <section aria-labelledby="tools-infrastructure-title" className="rounded-2xl border border-amber-200/15 bg-amber-950/10 p-4 md:p-5">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200/20 bg-amber-200/10 text-amber-200"><Cloud size={19}/></span>
            <div><h3 id="tools-infrastructure-title" className="font-bold text-white">Infraestructura y evolución</h3><p className="text-xs text-slate-400">Accesos independientes para disponibilidad, despliegues y cambios de versión.</p></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <ToolCard title="Infraestructura" description="Disponibilidad de la aplicación pública y datos de observabilidad." icon={Cloud} tone="cyan" href="/dashboard/platform/infrastructure"/>
            <ToolCard title="Despliegues" description="Historial de ejecuciones CI y estado de los trabajos de la rama autorizada." icon={Activity} tone="amber" href="/dashboard/platform/deployments"/>
            <ToolCard title="Backups y recuperación" description="Inventario de capacidades de respaldo y recuperación comprobables en el repositorio." icon={Database} tone="cyan" href="#platform-backups"/>
            <ToolCard title="Versiones y cambios" description="Historial de commits de la rama autorizada, con consulta de solo lectura." icon={GitBranch} tone="violet" href="/dashboard/platform/versions"/>
          </div>
        </section>
      </div>
    </section>

    <PlatformInstitutionExportPanel institutions={institutions} />

    <div id="platform-workspace" className="scroll-mt-6"><SuperadminWorkspaceSelector institutions={institutions} /></div>

    <PlatformGovernancePanel />



    {loadError && <div role="alert" className="flex gap-3 rounded-2xl border border-amber-300/20 bg-amber-300/10 p-4 text-sm text-amber-100"><AlertTriangle className="mt-0.5 shrink-0" size={18}/><div><strong className="block">Inventario global no disponible</strong><span className="mt-1 block text-amber-100/80">{loadError} Para habilitar la lectura multiplataforma se necesita una política/RPC auditada para el rol global.</span></div></div>}

    <section id="platform-institutions" className="scroll-mt-6 space-y-5 rounded-3xl border border-white/10 bg-slate-900/45 p-4 shadow-lg sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-[11px] font-bold tracking-[0.18em] text-cyan-200">GOBIERNO DE PLATAFORMAS</p><h2 className="mt-1 text-xl font-bold text-white">Instituciones educativas</h2><p className="mt-1 text-sm text-slate-400">Inventario global de colegios y estado de cada entorno.</p></div>
        <span className="rounded-full border border-white/10 px-3 py-1.5 text-xs text-slate-400">{filtered.length} resultado{filtered.length === 1 ? "" : "s"}</span>
      </div>
      <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3 md:flex-row">
        <label className="relative flex-1"><Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar por institución, razón social, slug o ID..." className="w-full rounded-xl border border-white/10 bg-slate-950/70 py-3 pl-10 pr-3 text-sm text-white outline-none placeholder:text-slate-600 focus:border-cyan-300/40"/></label>
        <select aria-label="Filtrar por estado" value={status} onChange={(event) => setStatus(event.target.value)} className="rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm text-slate-200 outline-none focus:border-cyan-300/40"><option value="all">Todos los estados</option><option value="active">Activas</option><option value="suspended">Suspendidas</option><option value="inactive">Inactivas</option><option value="pending">Pendientes</option></select>
      </div>
      <div className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.035]">
        {loadError ? <div className="p-10 text-center"><Database size={26} className="mx-auto text-slate-600"/><p className="mt-3 font-semibold text-slate-300">No se pudo cargar el inventario</p><p className="mt-1 text-sm text-slate-500">No se muestran datos parciales ni se intenta sortear los permisos del backend.</p></div> : filtered.length === 0 ? <div className="p-10 text-center text-sm text-slate-500">No hay instituciones que coincidan con la búsqueda.</div> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-white/[0.04] text-[10px] uppercase tracking-[0.15em] text-slate-500"><tr><th className="px-5 py-4">Institución</th><th className="px-5 py-4">Identificador</th><th className="px-5 py-4">Estado</th><th className="px-5 py-4">Alta</th><th className="px-5 py-4 text-right">Ficha</th></tr></thead><tbody className="divide-y divide-white/[0.07]">{filtered.map((item) => <tr key={item.id} className="transition hover:bg-white/[0.035]"><td className="px-5 py-4"><strong className="block text-white">{item.display_name}</strong><span className="mt-1 block text-xs text-slate-500">{item.legal_name}</span></td><td className="px-5 py-4"><span className="font-mono text-xs text-slate-300">{item.slug}</span></td><td className="px-5 py-4"><span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${item.status === "active" ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-200" : item.status === "suspended" ? "border-rose-300/20 bg-rose-300/10 text-rose-200" : "border-amber-300/20 bg-amber-300/10 text-amber-200"}`}>{statusLabel[item.status] ?? item.status}</span></td><td className="px-5 py-4 text-xs text-slate-400">{formatDate(item.created_at)}</td><td className="px-5 py-4 text-right"><button type="button" onClick={() => setSelected(item)} className="rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-cyan-100 hover:border-cyan-200/30 hover:bg-cyan-200/10">Ver ficha <ArrowUpRight size={13} className="ml-1 inline"/></button></td></tr>)}</tbody></table></div>}
      </div>
    </section>


    <section id="platform-global-identities" className="scroll-mt-6 space-y-6 rounded-3xl border border-white/10 bg-slate-900/55 p-4 shadow-lg sm:p-6">
      <header className="space-y-1">
        <p className="text-[11px] font-bold tracking-[0.16em] text-cyan-200">CENTRO DE GESTIÓN DE IDENTIDADES GLOBALES</p>
        <h2 className="text-xl font-bold text-white">Cuentas, membresías y privilegios</h2>
        <p className="max-w-4xl text-sm leading-6 text-slate-400">Unificá el acceso a los flujos existentes de invitación masiva, seguimiento auditado, administración de responsables institucionales y gobierno de Superadministradores. Cada operación conserva su alcance y autorización de origen.</p>
        <p className="text-[11px] text-slate-500">La consulta global de membresías está habilitada en modo lectura y registra cada consulta en la auditoría append-only.</p>
      </header>
      <div className="rounded-2xl border border-violet-200/20 bg-violet-200/[0.06] p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
        <div><p className="text-sm font-semibold text-white">Importación masiva de padrón institucional</p><p className="mt-1 text-xs leading-5 text-slate-400">Abrí un espacio de trabajo independiente para seleccionar la institución, cargar el padrón y revisar el informe previo sin saturar el centro global.</p></div>
        <Link href="/dashboard/platform/roster-import" className="mt-3 inline-flex shrink-0 items-center gap-2 rounded-lg border border-violet-200/30 px-3 py-2 text-xs font-semibold text-violet-100 hover:bg-violet-200/10 sm:mt-0">Abrir panel de importación <ArrowUpRight size={14}/></Link>
      </div>
      <PlatformGlobalIdentitiesPanel institutions={institutions} />
      <PlatformUserImportPanel institutions={institutions} />
      <PlatformUserImportHistoryPanel institutions={institutions} />
          </section>


    <PlatformOperationsPanel institutions={institutions} />

    <PlatformBackupsPanel />

    <div className="scroll-mt-6"><PlatformGlobalSettingsPanel /></div>

    <section className="grid gap-4 xl:grid-cols-[1.2fr_.8fr]">
      <article className="rounded-2xl border border-cyan-200/15 bg-gradient-to-br from-cyan-950/60 to-slate-900 p-6">
        <div className="flex items-center gap-3"><Bot className="text-cyan-200" size={22}/><div><p className="text-[10px] font-bold tracking-[0.18em] text-cyan-200">ASISTENTE DE OPERACIONES</p><h2 className="mt-1 text-lg font-bold text-white">Copiloto EDUNEXA</h2></div></div>
        <p className="mt-3 text-sm leading-6 text-slate-300">El panel de operaciones permite generar planes con Groq, revisarlos, aprobarlos por un segundo Superadministrador y ejecutar únicamente las acciones allowlisted. Supabase alojado y Render están completamente fuera de alcance; no se crean PR ni ramas.</p>
        <div className="mt-5 flex flex-wrap gap-2 text-xs text-slate-300"><span className="rounded-lg border border-white/10 px-3 py-2">GitHub · CI en rama autorizada</span><span className="rounded-lg border border-white/10 px-3 py-2">Supabase · fuera de alcance</span><span className="rounded-lg border border-white/10 px-3 py-2">Render · fuera de alcance</span></div>
      </article>
      <article className="rounded-2xl border border-amber-200/15 bg-amber-200/[0.045] p-6">
        <div className="flex items-center gap-3"><ShieldAlert className="text-amber-200" size={22}/><h2 className="font-bold text-white">Protecciones obligatorias</h2></div>
        <ul className="mt-4 space-y-2 text-sm leading-6 text-slate-300"><li>• Autorización global solo desde <code className="text-amber-100">app_metadata.platform_role</code>.</li><li>• Motivo obligatorio y doble aprobación para acciones críticas.</li><li>• Auditoría transaccional antes de habilitar mutaciones globales.</li><li>• Sin claves secretas en navegador ni elevación por <code className="text-amber-100">user_metadata</code>.</li><li>• Clonación sin copiar datos personales reales.</li></ul>
      </article>
    </section>

    <div className="flex justify-end border-t border-white/10 pt-5"><Link href="/dashboard/platform/roster-import" className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-5 py-3 text-sm font-bold text-slate-950 transition hover:bg-cyan-200 focus:outline-none focus:ring-2 focus:ring-cyan-100 focus:ring-offset-2 focus:ring-offset-slate-950">Continuar <ArrowUpRight size={16}/></Link></div>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5 text-xs text-slate-500"><span>EDUNEXA GLOBAL · Gobierno central de plataformas</span><span className="inline-flex items-center gap-2"><CircleHelp size={14}/> Las operaciones privilegiadas exigen motivo, doble aprobación, permisos acotados y auditoría.</span></footer>
      </main>
    </div>

    {selected && <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="institution-detail-title" className="w-full max-w-xl rounded-t-3xl border border-white/10 bg-slate-900 p-6 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-4"><div><span className="text-[10px] font-bold tracking-[0.18em] text-cyan-200">FICHA DE INSTITUCIÓN</span><h2 id="institution-detail-title" className="mt-2 text-xl font-bold text-white">{selected.display_name}</h2><p className="mt-1 text-sm text-slate-400">{selected.legal_name}</p></div><button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300">Cerrar</button></div>
        <dl className="mt-6 grid grid-cols-2 gap-3 text-sm"><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Slug</dt><dd className="mt-1 font-mono text-slate-200">{selected.slug}</dd></div><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Estado</dt><dd className="mt-1 text-slate-200">{statusLabel[selected.status] ?? selected.status}</dd></div><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Idioma</dt><dd className="mt-1 text-slate-200">{selected.locale}</dd></div><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Zona horaria</dt><dd className="mt-1 text-slate-200">{selected.timezone}</dd></div><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Creada</dt><dd className="mt-1 text-slate-200">{formatDate(selected.created_at)}</dd></div><div className="rounded-xl bg-white/[0.04] p-3"><dt className="text-xs text-slate-500">Última actualización</dt><dd className="mt-1 text-slate-200">{formatDate(selected.updated_at)}</dd></div></dl>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 p-3"><span className="min-w-0 truncate font-mono text-[11px] text-slate-500">{selected.id}</span><button type="button" onClick={() => void copyId(selected.id)} className="shrink-0 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-white/5"><Copy size={13} className="mr-1 inline"/>{copied === selected.id ? "Copiado" : "Copiar ID"}</button></div>
        <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-amber-100/80"><LockKeyhole size={14} className="mt-0.5 shrink-0"/> La edición, suspensión, acceso delegado y clonación se habilitarán cuando el servicio global valide permisos y registre cada cambio de forma atómica.</p>
      </section>
    </div>}
  </div>;
}

"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import PlatformOperationsPanel from "@/components/admin/platform-operations-panel";
import PlatformOperationsOverview from "@/components/admin/platform-operations-overview";
import PlatformGovernancePanel from "@/components/admin/platform-governance-panel";
import PlatformInstitutionAdminsPanel from "@/components/admin/platform-institution-admins-panel";
import {
  Activity, AlertTriangle, ArrowUpRight, Bot, Building2, CheckCircle2, ChevronDown, CircleHelp,
  ClipboardCheck, Cloud, Copy, Database, GitBranch, Globe2, KeyRound, Layers3,
  LockKeyhole, Network, Search, Settings2, ShieldAlert, ShieldCheck, Users, type LucideIcon,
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
  return <article className="rounded-2xl border border-white/10 bg-white/[0.045] p-5 shadow-lg shadow-black/10">
    <div className="flex items-center justify-between gap-3"><span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</span><Icon size={18} className="text-cyan-200"/></div>
    <p className="mt-4 text-3xl font-bold tracking-tight text-white">{value}</p>
    <p className="mt-1 text-xs text-slate-500">{detail}</p>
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
    ? <a href={href} className="flex min-h-[170px] flex-col rounded-2xl border border-cyan-200/25 bg-white/[0.04] p-5 transition hover:border-cyan-200/50 hover:bg-cyan-200/[0.07] focus:outline-none focus:ring-2 focus:ring-cyan-300">{content}</a>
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

type InstitutionConflict = { latest: PlatformInstitution; original: PlatformInstitution };
type InstitutionStatusConflict = { latest: PlatformInstitution; requestedStatus: "active" | "suspended"; reason: string };

const conflictFields: Array<{ key: keyof PlatformInstitution; label: string }> = [
  { key: "display_name", label: "Nombre institucional" },
  { key: "legal_name", label: "Razón social" },
  { key: "tax_id", label: "Identificador fiscal" },
  { key: "contact_email", label: "Correo" },
  { key: "contact_phone", label: "Teléfono" },
  { key: "address_line", label: "Domicilio" },
  { key: "city", label: "Localidad" },
  { key: "province", label: "Provincia" },
  { key: "country", label: "País" },
  { key: "locale", label: "Idioma" },
  { key: "timezone", label: "Zona horaria" },
  { key: "website_url", label: "Sitio web" },
  { key: "logo_path", label: "Logo" },
];

const displayConflictValue = (value: unknown) => value == null || value === "" ? "—" : String(value);

export function InstitutionLifecyclePanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [slug, setSlug] = useState("");
  const [reason, setReason] = useState("");
  const [createSlugConflict, setCreateSlugConflict] = useState<{displayName:string;status:string}|null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<PlatformInstitution | null>(null);
  const [editForm, setEditForm] = useState<InstitutionEditForm>(emptyEdit);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [institutionConflict, setInstitutionConflict] = useState<InstitutionConflict | null>(null);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [conflictError, setConflictError] = useState("");
  const [statusConflict, setStatusConflict] = useState<InstitutionStatusConflict | null>(null);
  const [statusConflictLoading, setStatusConflictLoading] = useState(false);
  const [statusConflictError, setStatusConflictError] = useState("");
  const [managedInstitutions, setManagedInstitutions] = useState(institutions);
  const [directorySearch, setDirectorySearch] = useState("");
  const [directoryStatus, setDirectoryStatus] = useState("all");
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");

  // The initial server snapshot seeds the editable local directory; subsequent edits stay local until saved.

  async function loadInstitutionDirectory(append = false) {
    setDirectoryLoading(true); setDirectoryError("");
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (directorySearch.trim()) params.set("search", directorySearch.trim());
      if (directoryStatus !== "all") params.set("status", directoryStatus);
      if (append) {
        const last = managedInstitutions[managedInstitutions.length - 1];
        if (!last?.created_at) throw new Error("No se pudo determinar el cursor de la página actual.");
        params.set("before", last.created_at);
      }
      const response = await fetch("/api/platform/institutions?" + params.toString(), { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el inventario institucional.");
      const rows: PlatformInstitution[] = Array.isArray(data.institutions) ? data.institutions as PlatformInstitution[] : [];
      setManagedInstitutions(current => {
        if (!append) return rows;
        const known = new Set(current.map(item => item.id));
        return [...current, ...rows.filter(item => !known.has(item.id))];
      });
    } catch (error) { setDirectoryError(error instanceof Error ? error.message : "No se pudo actualizar el inventario."); }
    finally { setDirectoryLoading(false); }
  }

  async function createInstitution(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedSlug = slug.toLowerCase().trim().replace(/[^a-z0-9-]+/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"");
    if (normalizedSlug.length < 2) {
      setMessage("El identificador debe contener al menos 2 caracteres válidos.");
      return;
    }
    setBusy("create"); setMessage(""); setCreateSlugConflict(null);
    try {
      const lookupParams = new URLSearchParams({ limit: "100", search: normalizedSlug });
      const lookupResponse = await fetch("/api/platform/institutions?" + lookupParams.toString(), { cache: "no-store" });
      const lookupData = await lookupResponse.json().catch(() => ({}));
      if (!lookupResponse.ok) throw new Error(typeof lookupData.error === "string" ? lookupData.error : "No se pudo comprobar la disponibilidad del identificador. El alta no fue enviada.");
      const matches = Array.isArray(lookupData.institutions) ? lookupData.institutions as PlatformInstitution[] : [];
      const duplicate = matches.find(item => item.slug.toLowerCase() === normalizedSlug);
      if (duplicate) {
        setCreateSlugConflict({ displayName: duplicate.display_name, status: statusLabel[duplicate.status] ?? duplicate.status });
        setMessage("Ese identificador ya está asignado a una institución. No se envió el alta; modificá el identificador para continuar.");
        return;
      }
      const response = await fetch("/api/platform/institutions", {
        method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},
        body:JSON.stringify({displayName,legalName,slug:normalizedSlug,reason}),
      });
      const data = await response.json().catch(()=>({}));
      if (!response.ok) throw new Error(typeof data.error==="string"?data.error:"No se pudo crear la institución.");
      setDisplayName("");setLegalName("");setSlug("");setReason("");setCreateSlugConflict(null);
      setMessage("Solicitud de alta registrada. La institución queda pendiente según la política del backend.");router.refresh();
    } catch(error) { setMessage(error instanceof Error?error.message:"Error al crear la institución."); }
    finally { setBusy(""); }
  }

  function beginEdit(institution: PlatformInstitution) {
    setEditing(institution); setLogoFile(null); setRemoveLogo(false);
    setInstitutionConflict(null); setConflictError("");
    setEditForm({
      displayName:institution.display_name,legalName:institution.legal_name,locale:institution.locale,
      timezone:institution.timezone,taxId:institution.tax_id??"",contactEmail:institution.contact_email??"",
      contactPhone:institution.contact_phone??"",addressLine:institution.address_line??"",
      city:institution.city??"",province:institution.province??"",country:institution.country??"Argentina",
      websiteUrl:institution.website_url??"",reason:"",
    });
    setMessage("");
  }

  async function loadLatestInstitutionConflict(institution: PlatformInstitution) {
    setConflictLoading(true);
    setConflictError("");
    try {
      const params = new URLSearchParams({ limit: "100", search: institution.slug });
      const response = await fetch("/api/platform/institutions?" + params.toString(), { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo recuperar la ficha vigente.");
      const rows = Array.isArray(data.institutions) ? data.institutions as PlatformInstitution[] : [];
      const latest = rows.find(item => item.id === institution.id);
      if (!latest) throw new Error("La institución no apareció en la consulta vigente. Conservamos tu edición; no se modificó nada.");
      setInstitutionConflict({ original: institution, latest });
    } catch (error) {
      setConflictError(error instanceof Error ? error.message : "No se pudo recuperar la ficha vigente.");
    } finally {
      setConflictLoading(false);
    }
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
      if (response.status === 409) {
        setMessage(typeof data.error === "string" ? data.error : "La ficha cambió desde que comenzaste a editarla.");
        await loadLatestInstitutionConflict(editing);
        return;
      }
      if(!response.ok) throw new Error(typeof data.error==="string"?data.error:"No se pudo actualizar la institución.");
      setEditing(null);setLogoFile(null);setRemoveLogo(false);setInstitutionConflict(null);
      setMessage("Ficha institucional actualizada correctamente.");router.refresh();
    } catch(error) {
      const timedOut = error instanceof DOMException && error.name === "AbortError";
      setMessage(timedOut
        ? "El servidor no respondió en 30 segundos. No se recibió confirmación; actualizá la ficha antes de volver a intentar."
        : error instanceof Error ? error.message : "Error al editar la institución.");
    }
    finally { setBusy(""); }
  }

  async function loadLatestStatusConflict(institution: PlatformInstitution, requestedStatus: "active" | "suspended", reasonText: string) {
    setStatusConflictLoading(true);
    setStatusConflictError("");
    try {
      const params = new URLSearchParams({ limit: "100", search: institution.slug });
      const response = await fetch("/api/platform/institutions?" + params.toString(), { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo recuperar el estado institucional vigente.");
      const rows = Array.isArray(data.institutions) ? data.institutions as PlatformInstitution[] : [];
      const latest = rows.find(item => item.id === institution.id);
      if (!latest) throw new Error("La institución no apareció en el directorio vigente. No se realizó ningún cambio.");
      setManagedInstitutions(current => current.map(item => item.id === latest.id ? latest : item));
      setStatusConflict({ latest, requestedStatus, reason: reasonText });
    } catch (error) {
      setStatusConflictError(error instanceof Error ? error.message : "No se pudo recuperar el estado vigente.");
    } finally {
      setStatusConflictLoading(false);
    }
  }

  async function executeInstitutionStatusChange(institution: PlatformInstitution, nextStatus: "active" | "suspended", reasonText: string) {
    const actionLabel = nextStatus === "suspended" ? "suspender" : "activar";
    const confirmation = nextStatus === "suspended"
      ? `Vas a suspender "${institution.display_name}" (${institution.slug}). El estado de toda la institución cambiará a suspendido. Motivo: ${reasonText}\n\n¿Confirmás esta operación?`
      : `Vas a activar "${institution.display_name}" (${institution.slug}). El estado de toda la institución cambiará a activo. Motivo: ${reasonText}\n\n¿Confirmás esta operación?`;
    if (!window.confirm(confirmation)) return;
    setBusy(institution.id);
    setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institution.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ status: nextStatus, expectedUpdatedAt: institution.updated_at, reason: reasonText }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 409) {
        setMessage(typeof data.error === "string" ? data.error : "La institución cambió desde la última consulta.");
        await loadLatestStatusConflict(institution, nextStatus, reasonText);
        return;
      }
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cambiar el estado.");
      setStatusConflict(null);
      setMessage(nextStatus === "active" ? "Institución activada y cambio registrado." : "Institución suspendida y cambio registrado.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `Error al ${actionLabel} la institución.`);
    } finally {
      setBusy("");
    }
  }

  async function changeStatus(institution: PlatformInstitution, nextStatus: "active" | "suspended") {
    const reasonText = window.prompt(nextStatus === "suspended" ? "Motivo de suspensión (mínimo 12 caracteres):" : "Motivo de activación (mínimo 12 caracteres):");
    if (!reasonText || reasonText.trim().length < 12) {
      setMessage("La operación requiere un motivo de al menos 12 caracteres.");
      return;
    }
    setStatusConflict(null);
    setStatusConflictError("");
    await executeInstitutionStatusChange(institution, nextStatus, reasonText.trim());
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
      {createSlugConflict && <div role="alert" className="rounded-lg border border-amber-300/30 bg-amber-300/[0.07] px-3 py-2 text-xs text-amber-100">
        <p className="font-semibold">Identificador ocupado</p>
        <p className="mt-1">{createSlugConflict.displayName} · {createSlugConflict.status}</p>
        <p className="mt-1 text-amber-100/80">Elegí otro identificador. Los demás datos del formulario se conservaron.</p>
      </div>}
      <form onSubmit={createInstitution} className="grid gap-2 md:grid-cols-2">
        <input value={displayName} onChange={e=>setDisplayName(e.target.value)} minLength={2} maxLength={160} required placeholder="Nombre institucional" aria-label="Nombre institucional" className={fieldClass}/>
        <input value={legalName} onChange={e=>setLegalName(e.target.value)} minLength={2} maxLength={200} required placeholder="Razón social" aria-label="Razón social" className={fieldClass}/>
        <input value={slug} onChange={e=>setSlug(e.target.value)} minLength={2} maxLength={80} required placeholder="identificador-institucion" aria-label="Identificador" className={fieldClass}/>
        <input value={reason} onChange={e=>setReason(e.target.value)} minLength={12} maxLength={1000} required placeholder="Motivo del alta (mínimo 12 caracteres)" aria-label="Motivo del alta" className={fieldClass}/>
        <div className="md:col-span-2"><button disabled={!!busy} className="rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">{busy==="create"?"Registrando…":"Registrar institución"}</button></div>
      </form>
      <form onSubmit={event => { event.preventDefault(); void loadInstitutionDirectory(false); }} className="grid gap-2 rounded-xl border border-white/10 bg-slate-950/40 p-3 sm:grid-cols-[minmax(0,1fr)_190px_auto]">
        <input value={directorySearch} onChange={event => setDirectorySearch(event.target.value)} placeholder="Buscar por nombre, razón social o slug" aria-label="Buscar instituciones" className={fieldClass}/>
        <select value={directoryStatus} onChange={event => setDirectoryStatus(event.target.value)} aria-label="Filtrar instituciones por estado" className={fieldClass}>
          <option value="all">Todos los estados</option><option value="active">Activas</option><option value="suspended">Suspendidas</option><option value="pending">Pendientes</option><option value="inactive">Inactivas</option>
        </select>
        <button type="submit" disabled={directoryLoading} className="rounded-lg border border-cyan-300/25 px-4 py-2.5 text-sm font-semibold text-cyan-100 disabled:opacity-50">{directoryLoading ? "Buscando…" : "Buscar instituciones"}</button>
      </form>
      {directoryError && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/[0.06] px-3 py-2 text-sm text-rose-100">{directoryError}</p>}
      {statusConflict && <section className="space-y-3 rounded-xl border border-amber-300/30 bg-amber-300/[0.07] p-4" aria-live="polite">
        <div><h4 className="text-sm font-bold text-amber-100">El estado institucional cambió en otra sesión</h4>
          <p className="mt-1 text-xs leading-5 text-slate-300">La operación no se aplicó con la versión anterior. Recuperamos el registro vigente; revisá el estado antes de decidir si querés repetir la acción.</p></div>
        <div className="grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-lg bg-black/20 p-3"><p className="text-slate-500">Institución</p><p className="mt-1 font-semibold text-white">{statusConflict.latest.display_name}</p></div>
          <div className="rounded-lg bg-black/20 p-3"><p className="text-slate-500">Estado vigente</p><p className="mt-1 font-semibold text-white">{statusLabel[statusConflict.latest.status] ?? statusConflict.latest.status}</p></div>
          <div className="rounded-lg bg-black/20 p-3"><p className="text-slate-500">Acción solicitada</p><p className="mt-1 font-semibold text-amber-100">{statusConflict.requestedStatus === "suspended" ? "Suspender" : "Activar"}</p></div>
        </div>
        <p className="text-xs text-slate-300">Motivo conservado: {statusConflict.reason}</p>
        {statusConflictError && <p role="alert" className="text-xs text-rose-200">{statusConflictError}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={statusConflictLoading} onClick={() => void loadLatestStatusConflict(statusConflict.latest, statusConflict.requestedStatus, statusConflict.reason)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">{statusConflictLoading ? "Actualizando…" : "Volver a consultar estado"}</button>
          {statusConflict.latest.status !== statusConflict.requestedStatus && <button type="button" disabled={statusConflictLoading || !!busy} onClick={() => void executeInstitutionStatusChange(statusConflict.latest, statusConflict.requestedStatus, statusConflict.reason)} className="rounded-lg bg-amber-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">Revisé el estado: confirmar nuevamente</button>}
          <button type="button" onClick={() => setStatusConflict(null)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-300">Descartar operación</button>
        </div>
      </section>}

      <div className="space-y-2">
        <p className="text-xs text-slate-500">{managedInstitutions.length} instituciones cargadas para administrar</p>
        {managedInstitutions.map(institution=><div key={institution.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-950/50 p-3">
          <div className="flex items-center gap-3">
            {institution.logo_path?<div aria-label="Logo institucional" className="h-12 w-12 shrink-0 rounded-lg border border-white/10 bg-contain bg-center bg-no-repeat" style={{backgroundImage:`url("${logoUrl(institution.logo_path)}")`}}/>:<div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-xs font-bold text-cyan-200">{institution.display_name.slice(0,2).toUpperCase()}</div>}
            <div><p className="text-sm font-semibold text-white">{institution.display_name}</p><p className="text-xs text-slate-500">{institution.slug} · {statusLabel[institution.status]??institution.status}</p></div>
          </div>
          <div className="flex gap-2"><button type="button" disabled={!!busy} onClick={()=>beginEdit(institution)} className="rounded-lg border border-cyan-300/20 px-3 py-2 text-xs font-semibold text-cyan-200 disabled:opacity-50">Editar ficha</button>
            {institution.status==="active"?<button type="button" disabled={!!busy} onClick={()=>void changeStatus(institution,"suspended")} className="rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50">Suspender</button>:institution.status==="suspended"?<button type="button" disabled={!!busy} onClick={()=>void changeStatus(institution,"active")} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50">Activar</button>:<span className="text-xs text-slate-500">Pendiente de activación</span>}
          </div>
        </div>)}
        {managedInstitutions.length === 0 && <p className="rounded-xl border border-white/10 p-5 text-center text-sm text-slate-500">No hay instituciones que coincidan con los filtros.</p>}
        {managedInstitutions.length >= 100 && <button type="button" onClick={() => void loadInstitutionDirectory(true)} disabled={directoryLoading} className="w-full rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-50">{directoryLoading ? "Cargando…" : "Cargar siguientes 100 instituciones"}</button>}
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
          {institutionConflict && <section className="space-y-3 rounded-xl border border-amber-300/30 bg-amber-300/[0.07] p-4" aria-live="polite">
            <div><h4 className="font-bold text-amber-100">Conflicto de versión: la ficha cambió en otra sesión</h4>
              <p className="mt-1 text-xs leading-5 text-slate-300">Tus campos editados se conservaron. Compará la versión con la que empezaste y la ficha vigente antes de actualizar la versión base.</p></div>
            <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs">
              <thead><tr className="border-b border-white/10 text-slate-400"><th className="py-2 pr-3">Campo</th><th className="py-2 pr-3">Versión inicial</th><th className="py-2">Versión vigente</th></tr></thead>
              <tbody>{conflictFields.filter(field => displayConflictValue(institutionConflict.original[field.key]) !== displayConflictValue(institutionConflict.latest[field.key])).map(field =>
                <tr key={field.key} className="border-b border-white/5 align-top"><th className="py-2 pr-3 font-semibold text-slate-200">{field.label}</th>
                  <td className="max-w-[220px] break-words py-2 pr-3 text-slate-400">{displayConflictValue(institutionConflict.original[field.key])}</td>
                  <td className="max-w-[220px] break-words py-2 text-amber-100">{displayConflictValue(institutionConflict.latest[field.key])}</td></tr>
              )}</tbody>
            </table></div>
            <p className="text-xs text-slate-300">Los valores que estás editando siguen en el formulario. Al aceptar la versión vigente solo se actualizará el control de concurrencia; no se reemplazarán tus campos ni el archivo de logo seleccionado.</p>
            {conflictError && <p role="alert" className="text-xs text-rose-200">{conflictError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={conflictLoading} onClick={() => void loadLatestInstitutionConflict(editing)} className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{conflictLoading ? "Actualizando…" : "Volver a consultar versión vigente"}</button>
              <button type="button" disabled={conflictLoading} onClick={() => { setEditing(institutionConflict.latest); setInstitutionConflict(null); setConflictError(""); setMessage("Versión vigente aceptada como base. Tus cambios siguen intactos; revisá los campos y guardá nuevamente."); }} className="rounded-lg bg-amber-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">Aceptar versión vigente y revisar cambios</button>
            </div>
          </section>}
          {message&&<p role="status" aria-live="polite" className="rounded-lg border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">{message}</p>}
          <div><label className="mb-1 block text-sm font-semibold text-cyan-100">Motivo del cambio (obligatorio)</label><textarea className={fieldClass} rows={2} minLength={12} maxLength={1000} required value={editForm.reason} onChange={e=>setField("reason",e.target.value)} placeholder="Describí por qué se actualiza la ficha institucional."/></div>
          <div className="flex flex-wrap justify-end gap-2"><button type="button" onClick={()=>setEditing(null)} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm">Cancelar</button><button type="submit" disabled={!!busy} className="rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">{busy===editing.id?"Guardando ficha…":"Guardar ficha completa"}</button></div>
        </form>
      </div>}
    </section>
  );
}

export default function PlatformSuperadminConsole({ institutions, loadError }: Props) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<PlatformInstitution | null>(null);
  const [copied, setCopied] = useState("");
  const [activeArea, setActiveArea] = useState<"institutions" | "governance" | "operations" | "advanced" | null>(null);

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

  return <div className="mx-auto max-w-[1500px] space-y-8 px-5 py-8 lg:px-8 lg:py-10">
    <section className="relative overflow-hidden rounded-[28px] border border-cyan-200/15 bg-gradient-to-br from-indigo-950 via-slate-900 to-cyan-950 p-7 shadow-2xl shadow-black/20 lg:p-10">
      <div className="pointer-events-none absolute -right-24 -top-32 h-96 w-96 rounded-full border border-cyan-100/10 shadow-[0_0_0_35px_rgba(103,232,249,.025),0_0_0_80px_rgba(103,232,249,.02)]"/>
      <div className="relative grid gap-8 xl:grid-cols-[1fr_auto] xl:items-end">
        <div className="max-w-3xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-cyan-200/20 bg-cyan-100/10 px-3 py-1.5 text-[11px] font-bold tracking-[0.16em] text-cyan-100"><ShieldCheck size={14}/> IDENTIDAD GLOBAL VERIFICADA</span>
          <h1 className="mt-5 text-3xl font-black tracking-tight text-white sm:text-4xl lg:text-5xl">Superadministración</h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-300 lg:text-base">Un único centro de gobierno para supervisar las plataformas educativas, administrar responsables, proteger los datos y coordinar la evolución técnica de EDUNEXA.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="inline-flex items-center gap-2 rounded-xl border border-emerald-300/20 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-200"><LockKeyhole size={14}/> Acceso restringido</span>
          <span className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300"><Globe2 size={14}/> Alcance multiplataforma</span>
        </div>
      </div>
    </section>

    <section aria-label="Áreas de trabajo de Superadministración" className="grid gap-4 md:grid-cols-2">
      <button type="button" onClick={() => setActiveArea("institutions")} className="group rounded-2xl border border-cyan-200/15 bg-slate-900/70 p-5 text-left transition hover:-translate-y-0.5 hover:border-cyan-200/40 hover:bg-slate-800/80 focus:outline-none focus:ring-2 focus:ring-cyan-300"><span className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-200/10 text-cyan-100"><Building2 size={20}/></span><span className="mt-4 flex items-center justify-between gap-3"><span className="text-base font-bold text-white">Instituciones y estado</span><ArrowUpRight size={17} className="text-cyan-200"/></span><span className="mt-2 block text-sm leading-6 text-slate-400">Inventario institucional, indicadores, búsqueda y fichas de colegios.</span><span className="mt-4 inline-flex rounded-lg border border-cyan-200/15 px-3 py-1.5 text-xs font-semibold text-cyan-100">Abrir área</span></button>
      <button type="button" onClick={() => setActiveArea("governance")} className="group rounded-2xl border border-violet-200/15 bg-slate-900/70 p-5 text-left transition hover:-translate-y-0.5 hover:border-violet-200/40 hover:bg-slate-800/80 focus:outline-none focus:ring-2 focus:ring-violet-300"><span className="flex h-11 w-11 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-100"><Users size={20}/></span><span className="mt-4 flex items-center justify-between gap-3"><span className="text-base font-bold text-white">Administración y gobierno</span><ArrowUpRight size={17} className="text-violet-200"/></span><span className="mt-2 block text-sm leading-6 text-slate-400">Administradores institucionales, superadministradores y accesos delegados.</span><span className="mt-4 inline-flex rounded-lg border border-violet-200/15 px-3 py-1.5 text-xs font-semibold text-violet-100">Abrir área</span></button>
      <button type="button" onClick={() => setActiveArea("operations")} className="group rounded-2xl border border-emerald-200/15 bg-slate-900/70 p-5 text-left transition hover:-translate-y-0.5 hover:border-emerald-200/40 hover:bg-slate-800/80 focus:outline-none focus:ring-2 focus:ring-emerald-300"><span className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-200/20 bg-emerald-200/10 text-emerald-100"><Activity size={20}/></span><span className="mt-4 flex items-center justify-between gap-3"><span className="text-base font-bold text-white">Operaciones y auditoría</span><ArrowUpRight size={17} className="text-emerald-200"/></span><span className="mt-2 block text-sm leading-6 text-slate-400">Supervisión operativa, seguimiento de acciones y trazabilidad.</span><span className="mt-4 inline-flex rounded-lg border border-emerald-200/15 px-3 py-1.5 text-xs font-semibold text-emerald-100">Abrir área</span></button>
      <button type="button" onClick={() => setActiveArea("advanced")} className="group rounded-2xl border border-amber-200/15 bg-slate-900/70 p-5 text-left transition hover:-translate-y-0.5 hover:border-amber-200/40 hover:bg-slate-800/80 focus:outline-none focus:ring-2 focus:ring-amber-300"><span className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-200/20 bg-amber-200/10 text-amber-100"><Settings2 size={20}/></span><span className="mt-4 flex items-center justify-between gap-3"><span className="text-base font-bold text-white">Herramientas avanzadas y seguridad</span><ArrowUpRight size={17} className="text-amber-200"/></span><span className="mt-2 block text-sm leading-6 text-slate-400">Herramientas de plataforma, Copiloto EDUNEXA y controles de seguridad.</span><span className="mt-4 inline-flex rounded-lg border border-amber-200/15 px-3 py-1.5 text-xs font-semibold text-amber-100">Abrir área</span></button>
    </section>
    {activeArea && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-2 backdrop-blur-sm sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setActiveArea(null); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="superadmin-area-title" className="flex max-h-[94vh] w-full max-w-[1450px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-slate-950 shadow-2xl sm:rounded-3xl">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 bg-slate-900/95 px-5 py-4 sm:px-7"><div className="flex min-w-0 items-center gap-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-200/15 bg-cyan-200/[0.07] text-cyan-100">{activeArea === "institutions" ? <Building2 size={19}/> : activeArea === "governance" ? <Users size={19}/> : activeArea === "operations" ? <Activity size={19}/> : <Settings2 size={19}/>}</span><div className="min-w-0"><p className="text-[10px] font-bold tracking-[0.16em] text-cyan-200">CENTRO DE SUPERADMINISTRACIÓN</p><h2 id="superadmin-area-title" className="truncate text-lg font-bold text-white sm:text-xl">{activeArea === "institutions" ? "Instituciones y estado" : activeArea === "governance" ? "Administración y gobierno" : activeArea === "operations" ? "Operaciones y auditoría" : "Herramientas avanzadas y seguridad"}</h2></div></div><button type="button" onClick={() => setActiveArea(null)} className="shrink-0 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:bg-white/10">Cerrar <span aria-hidden="true">×</span></button></header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-7">
          {activeArea === "institutions" && <div className="space-y-6">
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Plataformas registradas" value={loadError ? "—" : institutions.length} detail="Instituciones visibles según RLS" icon={Building2}/>
      <Metric label="Plataformas activas" value={loadError ? "—" : active} detail="Estado activo en el registro" icon={CheckCircle2}/>
      <Metric label="Plataformas suspendidas" value={loadError ? "—" : suspended} detail="Requieren seguimiento" icon={ShieldAlert}/>
      <Metric label="Otros estados" value={loadError ? "—" : other} detail="Pendientes o inactivas" icon={Activity}/>
    </section>

    {loadError && <div role="alert" className="flex gap-3 rounded-2xl border border-amber-300/20 bg-amber-300/10 p-4 text-sm text-amber-100"><AlertTriangle className="mt-0.5 shrink-0" size={18}/><div><strong className="block">Inventario global no disponible</strong><span className="mt-1 block text-amber-100/80">{loadError} Para habilitar la lectura multiplataforma se necesita una política/RPC auditada para el rol global.</span></div></div>}

    <section className="space-y-4">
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
    </section></div>}
          {activeArea === "governance" && <div className="space-y-7">
        <PlatformInstitutionAdminsPanel institutions={institutions} />
        <PlatformGovernancePanel /></div>}
          {activeArea === "operations" && <div className="space-y-7">
        <PlatformOperationsOverview />
        <PlatformOperationsPanel institutions={institutions} /></div>}
          {activeArea === "advanced" && <div className="space-y-7">
    <section className="space-y-4">
      <div><p className="text-[11px] font-bold tracking-[0.18em] text-violet-200">CENTRO DE HERRAMIENTAS</p><h2 className="mt-1 text-xl font-bold text-white">Administración avanzada</h2><p className="mt-1 text-sm text-slate-400">Áreas previstas para el control integral de EDUNEXA.</p></div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <ToolCard title="ABM de plataformas" description="Crear, editar, activar y suspender instituciones, con historial de cambios." icon={Building2} tone="cyan" href="/dashboard/platform/institutions"/>
        <ToolCard title="Administradores de colegios" description="Asignar administradores existentes, revocar accesos y revisar responsables por institución." icon={Users} tone="violet" href="/dashboard/platform/administrators"/>
        <ToolCard title="Superadministradores" description="Solicitar y aprobar altas o revocaciones con dos responsables, ejecución controlada y registro de resultado." icon={KeyRound} tone="amber" href="#superadmin-governance"/>
        <ToolCard title="Acceso delegado a colegios" description="Solicitar, aprobar y revocar acceso temporal de solo lectura con alcance por módulo." icon={Network} tone="cyan" href="#operations-panel"/>
        <ToolCard title="Clonación de plataformas" description="Clonar únicamente configuración institucional permitida; nunca copia alumnos ni expedientes." icon={Layers3} tone="violet" href="#operations-panel"/>
        <ToolCard title="Auditoría global" description="Consultar eventos append-only con actor, institución, motivo y resultado." icon={ClipboardCheck} tone="amber" href="#global-audit"/>
        <ToolCard title="Copiloto EDUNEXA (Groq)" description="Generar, revisar y aprobar planes allowlisted. Las operaciones remotas siguen limitadas por sus permisos." icon={Bot} tone="violet" href="#operations-panel"/>
        <ToolCard title="Infraestructura y despliegues" description="Estado de servicios, bases, builds, despliegues, errores, consumo y alertas operativas." icon={Cloud} tone="cyan"/>
        <ToolCard title="Seguridad y accesos" description="Sesiones, políticas, roles, accesos anómalos, MFA y revisiones periódicas de privilegios." icon={ShieldCheck} tone="amber"/>
        <ToolCard title="Backups y recuperación" description="Estado de respaldos, puntos de restauración y simulacros de recuperación por institución." icon={Database} tone="cyan"/>
        <ToolCard title="Versiones y cambios" description="Historial de releases, ramas, cambios pendientes, validaciones CI y rollback controlado." icon={GitBranch} tone="violet"/>
        <ToolCard title="Configuración global" description="Planes, límites, dominios, parámetros regionales, notificaciones y políticas comunes." icon={Settings2} tone="amber"/>
      </div>
    </section>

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
    </section></div>}
        </div>
      </section>
    </div>}
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5 text-xs text-slate-500"><span>EDUNEXA GLOBAL · Gobierno central de plataformas</span><span className="inline-flex items-center gap-2"><CircleHelp size={14}/> Las operaciones privilegiadas exigen motivo, doble aprobación, permisos acotados y auditoría.</span></footer>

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

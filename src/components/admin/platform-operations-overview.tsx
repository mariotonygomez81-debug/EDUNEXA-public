"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, Clock3, Download, Loader2, RefreshCw, Search, ShieldAlert, X } from "lucide-react";

type Item = {
  id: string; kind: "clone" | "delegation" | "copilot" | "superadmin";
  title: string; detail: string; status: string; createdAt: string; href: string;
  lane: "pending" | "running" | "attention";
};
type AlertItem = {
  key: string; group: "expiry" | "pending" | "failed" | "action";
  title: string; detail: string; timestamp: string; href: string;
  tone: "warning" | "critical" | "neutral";
};
type ApiRow = Record<string, unknown>;
type AuditEvent = {
  id: string; occurred_at: string; actor_user_id: string; action: string;
  target_type: string; target_id: string | null; institution_id: string | null;
  reason: string; request_id: string; outcome: string;
  metadata_redacted: Record<string, unknown>;
};
function currentTimestamp() { return Date.now(); }
const str = (value: unknown) => typeof value === "string" ? value : "";
const csvCell = (value: unknown) => '"' + String(value ?? "").replace(/"/g, '""') + '"';
const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Fecha no disponible" : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
};
const durationLabel = (milliseconds: number | null) => {
  if(milliseconds===null)return "Sin datos suficientes";
  const totalMinutes=Math.round(milliseconds/60_000);
  if(totalMinutes<60)return totalMinutes+" min";
  const hours=Math.floor(totalMinutes/60),minutes=totalMinutes%60;
  if(hours<48)return hours+" h "+minutes+" min";
  const days=Math.floor(hours/24),remainingHours=hours%24;
  return days+" d "+remainingHours+" h";
};
const age = (value: string) => {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "antigüedad no disponible";
  const minutes = Math.max(0, Math.floor((currentTimestamp() - timestamp) / 60_000));
  if (minutes < 60) return "hace " + minutes + " min";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return "hace " + hours + (hours === 1 ? " hora" : " horas");
  const days = Math.floor(hours / 24);
  return "hace " + days + (days === 1 ? " día" : " días");
};
const flattenAuditMetadata = (value: unknown, prefix = "", result: Record<string,string> = {}): Record<string,string> => {
  if(value!==null && typeof value==="object" && !Array.isArray(value)) {
    const entries=Object.entries(value as Record<string,unknown>);
    if(entries.length===0 && prefix)result[prefix]="{}";
    for(const [key,nested] of entries)flattenAuditMetadata(nested,prefix?prefix+"."+key:key,result);
    return result;
  }
  if(Array.isArray(value)) {
    if(value.length===0 && prefix)result[prefix]="[]";
    value.forEach((nested,index)=>flattenAuditMetadata(nested,prefix+"["+index+"]",result));
    return result;
  }
  if(prefix)result[prefix]=value===undefined?"undefined":JSON.stringify(value);
  return result;
};
const classifyAuditRelation = (previous: AuditEvent | null, current: AuditEvent) => {
  if(!previous) return {label:"Evento inicial",detail:"Punto de partida de esta cronología.",kind:"initial" as const};
  const sameRequest=Boolean(previous.request_id)&&previous.request_id===current.request_id;
  const hasPreviousTarget=Boolean(previous.target_type&&previous.target_id);
  const hasCurrentTarget=Boolean(current.target_type&&current.target_id);
  const sameTarget=hasPreviousTarget&&hasCurrentTarget
    &&previous.target_type===current.target_type&&previous.target_id===current.target_id;
  const targetChanged=hasPreviousTarget&&hasCurrentTarget&&!sameTarget;
  const targetIncomplete=!hasPreviousTarget||!hasCurrentTarget;
  const sameAction=Boolean(previous.action)&&previous.action===current.action;
  const beforeMetadata=previous.metadata_redacted&&typeof previous.metadata_redacted==="object"?previous.metadata_redacted:{};
  const currentMetadata=current.metadata_redacted&&typeof current.metadata_redacted==="object"?current.metadata_redacted:{};
  const beforeAttempt=beforeMetadata.attempt;
  const currentAttempt=currentMetadata.attempt;
  if(sameRequest&&sameTarget&&sameAction&&typeof beforeAttempt==="number"&&typeof currentAttempt==="number"&&currentAttempt>beforeAttempt) {
    return {label:"Reintento identificado",detail:"Coinciden request_id, acción y objetivo exacto; la marca explícita de intento aumenta de "+beforeAttempt+" a "+currentAttempt+".",kind:"retry" as const};
  }
  if(sameRequest&&sameTarget&&!sameAction) {
    return {label:"Continuación de la solicitud",detail:"El request_id y el objetivo exacto coinciden, pero cambia la acción registrada; se interpreta como otro paso de la misma solicitud, no como reintento.",kind:"continuation" as const};
  }
  if(sameRequest&&targetChanged) {
    return {label:"Continuación · cambia el objetivo",detail:"El request_id coincide y el objetivo registrado cambia de "+previous.target_type+":"+previous.target_id+" a "+current.target_type+":"+current.target_id+". Se vincula a la misma solicitud, sin asumir que sea un reintento.",kind:"continuation" as const};
  }
  if(sameRequest&&targetIncomplete) {
    return {label:"Misma solicitud · objetivo incompleto",detail:"El request_id coincide, pero al menos uno de los eventos no tiene tipo e ID de objetivo suficientes para confirmar si afecta al mismo recurso.",kind:"same-request-incomplete" as const};
  }
  if(sameRequest&&sameTarget) {
    return {label:"Misma solicitud y mismo paso",detail:"Coinciden request_id, acción y objetivo exacto. Sin una marca explícita de intento creciente no se puede afirmar que sea un reintento.",kind:"same-operation" as const};
  }
  if(sameTarget) {
    return {label:"Operación independiente sobre el mismo objetivo",detail:"El objetivo exacto coincide, pero request_id es distinto o no está disponible; no se atribuye a la misma operación.",kind:"same-target-independent" as const};
  }
  return {label:"Operación independiente",detail:"No coincide request_id y tampoco hay evidencia de un objetivo exacto compartido con el evento inmediatamente anterior.",kind:"independent" as const};
};
const statusText: Record<string,string> = {
  pending_approval: "Pendiente de segunda aprobación", pending: "Pendiente de aprobación",
  approved: "Aprobada · pendiente de ejecución", queued: "Aprobado · en cola de ejecución",
  running: "En ejecución", executing: "En ejecución", failed: "Fallida · requiere intervención",
};

export default function PlatformOperationsOverview() {
  const [items,setItems] = useState<Item[]>([]);
  const [alerts,setAlerts] = useState<AlertItem[]>([]);
  const [auditEvents,setAuditEvents] = useState<AuditEvent[]>([]);
  const [delegations,setDelegations] = useState<ApiRow[]>([]);
  const [cloneJobs,setCloneJobs] = useState<ApiRow[]>([]);
  const [selectedCloneId,setSelectedCloneId] = useState("");
  const [cloneActionBusy,setCloneActionBusy] = useState(false);
  const [cloneActionMessage,setCloneActionMessage] = useState("");
  const [cloneAuditEvents,setCloneAuditEvents] = useState<AuditEvent[]>([]);
  const [cloneAuditLoading,setCloneAuditLoading] = useState(false);
  const [cloneAuditError,setCloneAuditError] = useState("");
  const [privilegeRequests,setPrivilegeRequests] = useState<ApiRow[]>([]);
  const [selectedPrivilegeRequestId,setSelectedPrivilegeRequestId] = useState("");
  const [privilegeRequestFilter,setPrivilegeRequestFilter] = useState("all");
  const [privilegeRequestSearch,setPrivilegeRequestSearch] = useState("");
  const [selectedDelegationId,setSelectedDelegationId] = useState("");
  const [delegationActionBusy,setDelegationActionBusy] = useState(false);
  const [delegationActionMessage,setDelegationActionMessage] = useState("");
  const [delegationStatusFilter,setDelegationStatusFilter] = useState("all");
  const [delegationSearch,setDelegationSearch] = useState("");
  const [selectedIncident,setSelectedIncident] = useState<AuditEvent|null>(null);
  const [incidentTimeline,setIncidentTimeline] = useState<AuditEvent[]>([]);
  const [selectedIncidentRequestId,setSelectedIncidentRequestId] = useState("");
  const [timelineEventDetail,setTimelineEventDetail] = useState<AuditEvent|null>(null);
  const [timelineEventDetailLoadingId,setTimelineEventDetailLoadingId] = useState("");
  const [timelineEventDetailError,setTimelineEventDetailError] = useState("");
  const [selectedTimelineCompareIds,setSelectedTimelineCompareIds] = useState<string[]>([]);
  const [incidentLoading,setIncidentLoading] = useState(false);
  const [incidentError,setIncidentError] = useState("");
  const [auditAction,setAuditAction] = useState("");
  const [auditOutcome,setAuditOutcome] = useState("");
  const [auditActor,setAuditActor] = useState("");
  const [auditInstitution,setAuditInstitution] = useState("");
  const [auditTarget,setAuditTarget] = useState("");
  const [auditFrom,setAuditFrom] = useState("");
  const [auditTo,setAuditTo] = useState("");
  const [appliedAuditFilters,setAppliedAuditFilters] = useState({action:"",outcome:"",actor:"",institution:"",target:""});
  const [auditHasMore,setAuditHasMore] = useState(false);
  const [auditLoadingMore,setAuditLoadingMore] = useState(false);
  const [auditPageError,setAuditPageError] = useState("");
  const [auditExporting,setAuditExporting] = useState(false);
  const [auditExportMessage,setAuditExportMessage] = useState("");
  const [selectedInstitutionId,setSelectedInstitutionId] = useState("");
  const [institutionHistoryEvents,setInstitutionHistoryEvents] = useState<AuditEvent[]>([]);
  const [institutionHistoryId,setInstitutionHistoryId] = useState("");
  const [institutionHistoryLoading,setInstitutionHistoryLoading] = useState(false);
  const [institutionHistoryError,setInstitutionHistoryError] = useState("");

  const [loading,setLoading] = useState(false);
  const [error,setError] = useState("");
  const [filter,setFilter] = useState<"all"|"pending"|"running"|"attention">("all");

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const auditParams=new URLSearchParams({limit:"100",
        ...(appliedAuditFilters.action?{action:appliedAuditFilters.action}:{}),...(appliedAuditFilters.outcome?{outcome:appliedAuditFilters.outcome}:{}),
        ...(appliedAuditFilters.actor?{actorUserId:appliedAuditFilters.actor}:{}),...(appliedAuditFilters.institution?{institutionId:appliedAuditFilters.institution}:{}),
        ...(appliedAuditFilters.target?{search:appliedAuditFilters.target}:{}),
      });
      const paths = ["/api/platform/clones","/api/platform/delegations","/api/platform/copilot/plans","/api/platform/superadmins/requests?limit=100","/api/platform/audit?"+auditParams.toString()];
      const responses = await Promise.all(paths.map(path => fetch(path,{cache:"no-store"})));
      if (responses.some(response => !response.ok)) throw new Error("No se pudo recuperar el estado completo de las operaciones globales. No se muestran resultados parciales.");
      const [cloneData,delegationData,planData,requestData,auditData] = await Promise.all(responses.map(response => response.json()));
      const auditRows = Array.isArray(auditData.events) ? auditData.events as AuditEvent[] : [];
      const delegationRows = Array.isArray(delegationData.delegations) ? delegationData.delegations as ApiRow[] : [];
      const privilegeRows = Array.isArray(requestData.requests) ? requestData.requests as ApiRow[] : [];
      const next: Item[] = [];
      const nextAlerts: AlertItem[] = [];
      const add = (row: ApiRow, kind: Item["kind"], title: string, detail: string, href: string) => {
        const status = str(row.status);
        let lane: Item["lane"] | null = null;
        if (["pending","pending_approval"].includes(status)) lane = "pending";
        else if (["running","executing"].includes(status)) lane = "running";
        else if (["approved","queued","failed"].includes(status)) lane = "attention";
        if (!lane) return;
        next.push({ id: str(row.id ?? row.request_id), kind, title, detail, status, createdAt: str(row.created_at), href, lane });
      };
      const addAlert = (key: string, group: AlertItem["group"], title: string, detail: string, timestamp: string, href: string, tone: AlertItem["tone"]) => {
        nextAlerts.push({key,group,title,detail,timestamp,href,tone});
      };

      for (const row of (Array.isArray(cloneData.clones)?cloneData.clones:[]) as ApiRow[]) {
        const id=str(row.id), created=str(row.created_at), status=str(row.status);
        const target=str(row.target_name)||"Clonación institucional";
        const detail="Origen: "+(str(row.source_name)||"No disponible")+" · Intentos: "+(typeof row.attempt_count==="number"?row.attempt_count:"—");
        add(row,"clone",target,detail,"#operations-panel");
        if(status==="pending_approval") addAlert("clone:"+id,"pending","Clonación pendiente de aprobación",target+" · "+age(created),created,"#operations-panel","warning");
        if(status==="queued") addAlert("clone:"+id,"action","Clonación aprobada en cola",target+" · "+age(created),created,"#operations-panel","warning");
        if(status==="failed") addAlert("clone:"+id,"failed","Clonación fallida",target+" · Código: "+(str(row.last_error_code)||"No informado"),str(row.completed_at)||created,"#operations-panel","critical");
      }

      const now=currentTimestamp(), expiryWindow=24*60*60*1000;
      for (const row of (Array.isArray(delegationData.delegations)?delegationData.delegations:[]) as ApiRow[]) {
        const id=str(row.id), status=str(row.status), expires=str(row.expires_at), expiry=new Date(expires).getTime();
        const institution=str(row.institution_name)||"Acceso delegado";
        const detail="Institución: "+(str(row.institution_slug)||"—")+" · Vence: "+(expires?date(expires):"—");
        add(row,"delegation",institution,detail,"#operations-panel");
        if((status==="active" || status==="pending") && Number.isFinite(expiry) && expiry>now && expiry-now<=expiryWindow) {
          const title=status==="pending"?"Solicitud de acceso delegado próxima a vencer":"Acceso delegado próximo a vencer";
          addAlert("delegation:"+id,"expiry",title,institution+" · "+(status==="pending"?"Pendiente de aprobación · ":"")+"Vence "+date(expires),expires,"#operations-panel","warning");
        } else if(status==="pending" && Number.isFinite(expiry) && expiry<=now) {
          addAlert("delegation:"+id,"expiry","Solicitud de acceso delegado vencida",institution+" · La ventana de aprobación expiró; requiere una nueva solicitud",expires,"#operations-panel","critical");
        }
      }

      for (const row of (Array.isArray(planData.plans)?planData.plans:[]) as ApiRow[]) {
        const id=str(row.id), status=str(row.status), created=str(row.created_at);
        const plan = row.plan && typeof row.plan==="object" ? row.plan as ApiRow : {};
        const title=str(plan.summary)||str(row.instruction)||"Plan del Copiloto";
        const detail="Riesgo: "+(str(plan.risk)||"No especificado")+" · Proveedor: Groq";
        add(row,"copilot",title,detail,"#operations-panel");
        if(status==="pending") addAlert("copilot:"+id,"pending","Plan del Copiloto pendiente de aprobación",title+" · "+age(created),created,"#operations-panel","warning");
        if(status==="approved") addAlert("copilot:"+id,"action","Plan del Copiloto aprobado y sin ejecutar",title+" · "+age(str(row.approved_at)||created),str(row.approved_at)||created,"#operations-panel","warning");
        if(status==="failed") addAlert("copilot:"+id,"failed","Ejecución del Copiloto fallida",title+" · Revisar resultado y código de fallo en el módulo",str(row.executed_at)||created,"#operations-panel","critical");
      }

      for (const row of (Array.isArray(requestData.requests)?requestData.requests:[]) as ApiRow[]) {
        const id=str(row.request_id), status=str(row.status), created=str(row.created_at);
        const action = str(row.requested_action)==="grant"?"Alta de Superadministrador":"Revocación de privilegio";
        const target="Destino: "+(str(row.target_email)||str(row.target_user_id)||"Usuario no disponible");
        const detail=target+(str(row.failure_code)?" · Fallo: "+str(row.failure_code):"");
        add({...row,id:row.request_id},"superadmin",action,detail,"#superadmin-governance");
        if(status==="pending") addAlert("superadmin:"+id,"pending","Cambio de privilegio pendiente de aprobación",action+" · "+target+" · "+age(created),created,"#superadmin-governance","warning");
        if(status==="approved") addAlert("superadmin:"+id,"action","Cambio de privilegio aprobado y pendiente de ejecución",action+" · "+target+" · "+age(str(row.approved_at)||created),str(row.approved_at)||created,"#superadmin-governance","warning");
        if(status==="failed") addAlert("superadmin:"+id,"failed","Cambio de privilegio fallido",action+" · "+target+" · Código: "+(str(row.failure_code)||"No informado"),str(row.completed_at)||created,"#superadmin-governance","critical");
      }

      next.sort((a,b) => new Date(b.createdAt).getTime()-new Date(a.createdAt).getTime());
      nextAlerts.sort((a,b) => {
        if(a.group==="pending" && b.group==="pending") return new Date(a.timestamp).getTime()-new Date(b.timestamp).getTime();
        const rank=(item:AlertItem)=>item.tone==="critical"?0:item.group==="expiry"?1:item.group==="action"?2:3;
        return rank(a)-rank(b) || new Date(a.timestamp).getTime()-new Date(b.timestamp).getTime();
      });
      setItems(next); setAlerts(nextAlerts); setCloneJobs(Array.isArray(cloneData.clones)?cloneData.clones as ApiRow[]:[]); setDelegations(delegationRows); setPrivilegeRequests(privilegeRows); setAuditEvents(auditRows); setAuditHasMore(auditRows.length===100); setAuditPageError(""); setSelectedIncident(null);
    } catch (cause) {
      setError(cause instanceof Error?cause.message:"No se pudo actualizar el seguimiento.");
      setItems([]); setAlerts([]); setAuditEvents([]);
    } finally { setLoading(false); }
  },[appliedAuditFilters]);

  const selectedClone=cloneJobs.find(row=>str(row.id)===selectedCloneId)||cloneJobs[0]||null;
  useEffect(()=>{
    const jobId=str(selectedClone?.id);
    if(!jobId){const timer=window.setTimeout(()=>{setCloneAuditEvents([]);setCloneAuditError("");},0);return ()=>window.clearTimeout(timer);}
    let cancelled=false;
    async function loadCloneAudit(){
      setCloneAuditLoading(true);setCloneAuditError("");setCloneAuditEvents([]);
      try {
        const rows:AuditEvent[]=[];
        let cursor:AuditEvent|null=null;
        while(true){
          const params=new URLSearchParams({limit:"100",search:jobId,
            ...(str(selectedClone?.target_institution_id)?{institutionId:str(selectedClone?.target_institution_id)}:{})});
          if(cursor){params.set("before",cursor.occurred_at);params.set("beforeId",cursor.id);}
          const response=await fetch("/api/platform/audit?"+params.toString(),{cache:"no-store"});
          const payload=await response.json().catch(()=>({}));
          if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"No se pudo recuperar la auditoría de la clonación.");
          const batch=Array.isArray(payload.events)?payload.events as AuditEvent[]:[];
          rows.push(...batch.filter(event=>event.target_type==="clone_job"&&event.target_id===jobId));
          if(batch.length<100)break;
          const next=batch[batch.length-1];
          if(cursor&&next.id===cursor.id&&next.occurred_at===cursor.occurred_at)throw new Error("La paginación de auditoría no avanzó.");
          cursor=next;
        }
        rows.sort((a,b)=>new Date(a.occurred_at).getTime()-new Date(b.occurred_at).getTime()||a.id.localeCompare(b.id));
        if(!cancelled)setCloneAuditEvents(rows);
      }catch(cause){
        if(!cancelled){setCloneAuditEvents([]);setCloneAuditError(cause instanceof Error?cause.message:"No se pudo recuperar la cronología.");}
      }finally{if(!cancelled)setCloneAuditLoading(false);}
    }
    void loadCloneAudit();
    return ()=>{cancelled=true;};
  },[selectedClone?.id,selectedClone?.target_institution_id]);
  function exportCloneAuditCsv() {
    if(!selectedClone||cloneAuditEvents.length===0||cloneAuditLoading)return;
    const header=["Fecha","Acción","Resultado","ID del trabajo","Institución destino","Intento","Intentos registrados","Código de fallo"];
    const rows=cloneAuditEvents.map(event=>{
      const metadata=event.metadata_redacted&&typeof event.metadata_redacted==="object"?event.metadata_redacted:{};
      return [
        event.occurred_at,
        event.action,
        event.outcome,
        event.target_id,
        event.institution_id,
        typeof metadata.attempt==="number"?metadata.attempt:"",
        typeof metadata.attempt_count==="number"?metadata.attempt_count:"",
        typeof metadata.failure_code==="string"?metadata.failure_code:"",
      ];
    });
    const csv="\\uFEFF"+[header,...rows].map(row=>row.map(csvCell).join(",")).join("\\r\\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=url;
    link.download="edunexa-clonacion-"+str(selectedClone.id)+"-auditoria.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function approveCloneJob() {
    if(!selectedClone||cloneActionBusy||str(selectedClone.status)!=="pending_approval")return;
    if(str(selectedClone.copy_mode)!=="configuration_only") {
      setCloneActionMessage("La solicitud no declara el modo configuration-only permitido; no puede aprobarse desde esta vista.");
      return;
    }
    if(!window.confirm("¿Aprobar esta clonación? La aprobación requiere un segundo Superadministrador y autoriza únicamente la copia de configuración permitida. No copia datos personales ni expedientes."))return;
    setCloneActionBusy(true);setCloneActionMessage("");
    try {
      const response=await fetch("/api/platform/clones/"+str(selectedClone.id)+"/approve",{method:"POST",headers:{"Content-Type":"application/json"}});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"La aprobación fue rechazada.");
      setCloneActionMessage("Aprobación registrada. El trabajo queda sujeto al trabajador autorizado; esta pantalla no ejecuta la clonación.");
      await refresh();
    } catch(cause) {
      setCloneActionMessage(cause instanceof Error?cause.message:"No se pudo aprobar la clonación.");
    } finally {setCloneActionBusy(false);}
  }

  const loadMoreAudit = useCallback(async () => {
    const last=auditEvents[auditEvents.length-1]; if(!last||!auditHasMore||auditLoadingMore)return;
    setAuditLoadingMore(true); setAuditPageError("");
    try {
      const params=new URLSearchParams({limit:"100",before:last.occurred_at,beforeId:last.id,
        ...(appliedAuditFilters.action?{action:appliedAuditFilters.action}:{}),...(appliedAuditFilters.outcome?{outcome:appliedAuditFilters.outcome}:{}),
        ...(appliedAuditFilters.actor?{actorUserId:appliedAuditFilters.actor}:{}),...(appliedAuditFilters.institution?{institutionId:appliedAuditFilters.institution}:{}),
        ...(appliedAuditFilters.target?{search:appliedAuditFilters.target}:{}),});
      const response=await fetch("/api/platform/audit?"+params.toString(),{cache:"no-store"});
      if(!response.ok)throw new Error("No se pudo cargar la siguiente página de auditoría.");
      const payload=await response.json(); const rows=Array.isArray(payload.events)?payload.events as AuditEvent[]:[];
      setAuditEvents(current=>{const known=new Set(current.map(event=>event.id));return [...current,...rows.filter(event=>!known.has(event.id))];});
      setAuditHasMore(rows.length===100);
    } catch(cause) {setAuditPageError(cause instanceof Error?cause.message:"No se pudo ampliar el historial.");}
    finally {setAuditLoadingMore(false);}
  },[auditEvents,auditHasMore,auditLoadingMore,appliedAuditFilters]);

  const exportIncidentHistory = useCallback(async () => {
    setAuditExporting(true); setAuditExportMessage("");
    try {
      const filters=new URLSearchParams({limit:"100",
        ...(appliedAuditFilters.action?{action:appliedAuditFilters.action}:{}),
        ...(appliedAuditFilters.outcome?{outcome:appliedAuditFilters.outcome}:{}),
        ...(appliedAuditFilters.actor?{actorUserId:appliedAuditFilters.actor}:{}),
        ...(appliedAuditFilters.institution?{institutionId:appliedAuditFilters.institution}:{}),
        ...(appliedAuditFilters.target?{search:appliedAuditFilters.target}:{}),
      });
      const rows: AuditEvent[]=[];
      let cursor: AuditEvent|null=null;
      while(true) {
        const params=new URLSearchParams(filters);
        if(cursor) { params.set("before",cursor.occurred_at); params.set("beforeId",cursor.id); }
        const response=await fetch("/api/platform/audit?"+params.toString(),{cache:"no-store"});
        const payload=await response.json().catch(()=>({}));
        if(!response.ok) throw new Error(typeof payload.error==="string"?payload.error:"No se pudo recuperar el historial completo.");
        const batch=Array.isArray(payload.events)?payload.events as AuditEvent[]:[];
        if(batch.length===0) break;
        const known=new Set(rows.map(event=>event.id));
        const fresh=batch.filter(event=>!known.has(event.id));
        if(fresh.length===0) throw new Error("La paginación no avanzó; se detuvo la exportación para evitar repetir registros.");
        rows.push(...fresh);
        if(batch.length<100) break;
        const nextCursor=batch[batch.length-1];
        if(cursor && nextCursor.id===cursor.id && nextCursor.occurred_at===cursor.occurred_at) {
          throw new Error("El cursor de auditoría no avanzó; la exportación quedó incompleta.");
        }
        cursor=nextCursor;
      }
      const from=auditFrom?new Date(auditFrom+"T00:00:00").getTime():Number.NEGATIVE_INFINITY;
      const to=auditTo?new Date(auditTo+"T23:59:59.999").getTime():Number.POSITIVE_INFINITY;
      const selected=rows.filter(event=>{
        const timestamp=new Date(event.occurred_at).getTime();
        return timestamp>=from && timestamp<=to;
      }).sort((a,b)=>new Date(a.occurred_at).getTime()-new Date(b.occurred_at).getTime()
        || a.id.localeCompare(b.id));
      if(selected.length===0) {
        setAuditExportMessage("No hay eventos dentro del período y los filtros seleccionados.");
        return;
      }
      const columns=["fecha_hora","evento_id","inicio_incidente_fallido","accion","resultado","actor_user_id","tipo_objetivo","objetivo_id","institucion_id","motivo","request_id","metadata_redactada"];
      const cell=(value:unknown)=>{
        let content=value==null?"":typeof value==="string"?value:JSON.stringify(value);
        if(/^[=+\-@\t\r]/.test(content)) content="'"+content;
        return '"'+content.replace(/"/g,'""')+'"';
      };
      const csv="\\uFEFF"+[columns,...selected.map(event=>[
        event.occurred_at,event.id,event.outcome==="failed"?"Sí":"No",event.action,event.outcome,
        event.actor_user_id,event.target_type,event.target_id,event.institution_id,event.reason,
        event.request_id,event.metadata_redacted??{},
      ])].map(row=>row.map(cell).join(",")).join("\\r\\n");
      const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement("a");
      anchor.href=url;
      anchor.download="edunexa-historial-incidentes-"+new Date().toISOString().slice(0,10)+".csv";
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
      setAuditExportMessage("CSV generado con "+selected.length.toLocaleString("es-AR")+" eventos cronológicos. Se recorrieron "+rows.length.toLocaleString("es-AR")+" registros coincidentes con los filtros; el período se aplicó al archivo.");
    } catch(cause) {
      setAuditExportMessage(cause instanceof Error?cause.message:"No se pudo exportar el historial.");
    } finally { setAuditExporting(false); }
  },[appliedAuditFilters,auditFrom,auditTo]);

  useEffect(() => { const timer=window.setTimeout(()=>{void refresh();},0); return ()=>window.clearTimeout(timer); },[refresh]);
  const counts = useMemo(() => ({
    pending: items.filter(item=>item.lane==="pending").length,
    running: items.filter(item=>item.lane==="running").length,
    attention: items.filter(item=>item.lane==="attention").length,
  }),[items]);
  const alertCounts = useMemo(()=>({
    expiry:alerts.filter(item=>item.group==="expiry").length,
    pending:alerts.filter(item=>item.group==="pending").length,
    failed:alerts.filter(item=>item.group==="failed").length,
    action:alerts.filter(item=>item.group==="action").length,
  }),[alerts]);
  const periodEvents = useMemo(()=>auditEvents.filter(event=>{
    const time=new Date(event.occurred_at).getTime();
    if(auditFrom && time<new Date(auditFrom+"T00:00:00").getTime())return false;
    if(auditTo && time>new Date(auditTo+"T23:59:59.999").getTime())return false;
    return true;
  }),[auditEvents,auditFrom,auditTo]);
  const incidents = useMemo(() => {
    const failed = periodEvents.filter(event => event.outcome === "failed");
    return failed.map(event => {
      const related = auditEvents.filter(candidate => {
        const sameTarget = Boolean(event.target_id)
          && candidate.target_type === event.target_type
          && candidate.target_id === event.target_id;
        const sameRequest = Boolean(event.request_id)
          && candidate.request_id === event.request_id;
        return (sameTarget || sameRequest)
          && new Date(candidate.occurred_at).getTime() >= new Date(event.occurred_at).getTime();
      }).sort((a,b) => new Date(a.occurred_at).getTime()-new Date(b.occurred_at).getTime());
      return { event, related };
    }).sort((a,b) => new Date(b.event.occurred_at).getTime()-new Date(a.event.occurred_at).getTime());
  },[periodEvents,auditEvents]);
  const incidentImpact = useMemo(() => {
    const groups = new Map<string, { institutionId: string | null; action: string; failures: AuditEvent[] }>();
    for (const event of periodEvents) {
      if (event.outcome !== "failed") continue;
      const institutionId = event.institution_id || null;
      const key = (institutionId || "global") + "::" + event.action;
      const current = groups.get(key) ?? { institutionId, action: event.action || "Acción no informada", failures: [] };
      current.failures.push(event);
      groups.set(key, current);
    }
    return [...groups.values()].map(group => {
      const transactions = new Set(group.failures.map(event => event.request_id || event.id));
      const targets = new Set(group.failures.filter(event => event.target_id)
        .map(event => event.target_type + ":" + event.target_id));
      const successfulFollowups = new Set(periodEvents.filter(candidate => candidate.outcome === "success"
        && group.failures.some(failure => {
          const afterFailure = new Date(candidate.occurred_at).getTime() >= new Date(failure.occurred_at).getTime();
          const sameRequest = Boolean(failure.request_id) && candidate.request_id === failure.request_id;
          const sameTarget = Boolean(failure.target_id) && candidate.target_type === failure.target_type
            && candidate.target_id === failure.target_id;
          return afterFailure && (sameRequest || sameTarget);
        })).map(event => event.id));
      const latestFailure = [...group.failures].sort((a,b) =>
        new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime())[0];
      return {
        ...group,
        failureCount: group.failures.length,
        transactionCount: transactions.size,
        targetCount: targets.size,
        successfulFollowupCount: successfulFollowups.size,
        latestFailure,
      };
    }).sort((a,b) => b.failureCount - a.failureCount
      || new Date(b.latestFailure.occurred_at).getTime() - new Date(a.latestFailure.occurred_at).getTime());
  }, [periodEvents]);
  const delegationInbox = useMemo(() => {
    const now=currentTimestamp();
    const normalized=delegations.map(row=>{
      const id=str(row.id), status=str(row.status).toLowerCase(), expiresAt=str(row.expires_at);
      const expires=expiresAt?new Date(expiresAt).getTime():Number.NaN;
      const revokedAt=str(row.revoked_at)||str(row.completed_at);
      const expired=Number.isFinite(expires)&&expires<=now&&status==="active";
      const daysRemaining=Number.isFinite(expires)?Math.ceil((expires-now)/86_400_000):null;
      const lifecycle=revokedAt||["revoked","cancelled","canceled"].includes(status)?"revoked":expired?"expired":status==="active"?"active":status==="pending"?"pending":status;
      return {row,id,status,expiresAt,expires,revokedAt,daysRemaining,lifecycle};
    });
    const query=delegationSearch.trim().toLowerCase();
    return normalized.filter(item=>{
      if(delegationStatusFilter!=="all"&&item.lifecycle!==delegationStatusFilter)return false;
      if(!query)return true;
      return [item.id,str(item.row.institution_name),str(item.row.institution_slug),str(item.row.institution_id),
        str(item.row.target_user_id),str(item.row.target_email),str(item.row.actor_user_id),str(item.row.reason),str(item.row.status)]
        .join(" ").toLowerCase().includes(query);
    }).sort((a,b)=>{
      const rank=(item:typeof normalized[number])=>item.lifecycle==="expired"?0:item.lifecycle==="active"?1:item.lifecycle==="pending"?2:3;
      return rank(a)-rank(b)||(a.expires-b.expires);
    });
  },[delegations,delegationSearch,delegationStatusFilter]);
  const selectedDelegation = delegationInbox.find(item=>item.id===selectedDelegationId)||delegationInbox[0]||null;
  async function actOnDelegation(action:"approve"|"revoke") {
    if(!selectedDelegation||delegationActionBusy)return;
    if(action==="approve") {
      if(selectedDelegation.lifecycle!=="pending")return;
      if(!window.confirm("La aprobación requiere un segundo Superadministrador distinto del solicitante. ¿Confirmás la aprobación de esta delegación?"))return;
    } else {
      if(!["pending","active"].includes(selectedDelegation.status))return;
      const reason=window.prompt("Motivo de la revocación (mínimo 12 caracteres):");
      if(!reason||reason.trim().length<12) {
        setDelegationActionMessage("La revocación requiere un motivo de al menos 12 caracteres.");
        return;
      }
      if(!window.confirm("¿Confirmás la revocación del acceso delegado? La acción quedará registrada en auditoría."))return;
      await submitDelegationAction(action,reason.trim());
      return;
    }
    await submitDelegationAction(action);
  }
  async function submitDelegationAction(action:"approve"|"revoke",reason?:string) {
    if(!selectedDelegation)return;
    setDelegationActionBusy(true);setDelegationActionMessage("");
    try {
      const response=await fetch("/api/platform/delegations/"+selectedDelegation.id+"/"+action,{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        ...(reason?{body:JSON.stringify({reason})}:{})
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"La operación fue rechazada.");
      setDelegationActionMessage(action==="approve"
        ?"Delegación aprobada. El acceso queda activo hasta su vencimiento."
        :"Delegación revocada y registrada en auditoría.");
      await refresh();
    } catch(cause) {
      setDelegationActionMessage(cause instanceof Error?cause.message:"No se pudo completar la operación.");
    } finally {
      setDelegationActionBusy(false);
    }
  }
  const delegationAudit = useMemo(()=>{
    if(!selectedDelegation)return [];
    const requestId=str(selectedDelegation.row.request_id);
    return auditEvents.filter(event=>(Boolean(selectedDelegation.id)&&event.target_id===selectedDelegation.id)
      ||(Boolean(requestId)&&event.request_id===requestId))
      .sort((a,b)=>new Date(b.occurred_at).getTime()-new Date(a.occurred_at).getTime());
  },[auditEvents,selectedDelegation]);
  const privilegeRequestInbox = useMemo(()=>{
    const query=privilegeRequestSearch.trim().toLowerCase();
    return privilegeRequests.filter(row=>{
      const status=str(row.status).toLowerCase();
      const rejected=["rejected","denied"].includes(status);
      const pending=["pending","pending_approval"].includes(status);
      const approved=["approved","queued","running","executing"].includes(status);
      const failed=status==="failed";
      const category=rejected?"rejected":pending?"pending":approved?"approved":failed?"failed":"closed";
      if(privilegeRequestFilter!=="all"&&category!==privilegeRequestFilter)return false;
      if(!query)return true;
      return [str(row.request_id),str(row.target_user_id),str(row.target_email),str(row.requested_by),
        str(row.requested_by_email),str(row.approved_by),str(row.approved_by_email),str(row.requested_action),
        str(row.reason),str(row.status),str(row.failure_code)].join(" ").toLowerCase().includes(query);
    }).sort((a,b)=>new Date(str(b.created_at)).getTime()-new Date(str(a.created_at)).getTime());
  },[privilegeRequests,privilegeRequestFilter,privilegeRequestSearch]);
  const privilegeLifecycleSummary=useMemo(()=>{
    const validTime=(value:unknown)=>{
      if(typeof value!=="string"||!value)return null;
      const parsed=new Date(value).getTime();
      return Number.isFinite(parsed)?parsed:null;
    };
    const durations:{approval:number[];claim:number[];completion:number[];total:number[]}={approval:[],claim:[],completion:[],total:[]};
    const counts={pending:0,completed:0,rejected:0,failed:0,other:0};
    const operations={
      grant:{label:"Alta de Superadministrador",counts:{pending:0,completed:0,rejected:0,failed:0,other:0},durations:{approval:[] as number[],claim:[] as number[],completion:[] as number[],total:[] as number[]}},
      revoke:{label:"Revocación de privilegio",counts:{pending:0,completed:0,rejected:0,failed:0,other:0},durations:{approval:[] as number[],claim:[] as number[],completion:[] as number[],total:[] as number[]}},
    };

    for(const row of privilegeRequests){
      const operation=str(row.requested_action).toLowerCase();
      const operationBucket=operation==="grant"?operations.grant:operation==="revoke"?operations.revoke:null;
      const status=str(row.status).toLowerCase();
      const rejected=["rejected","denied"].includes(status);
      const failed=status==="failed";
      const completed=["completed","succeeded","success"].includes(status)
        ||(Boolean(row.completed_at)&&!rejected&&!failed);
      const pending=["pending","pending_approval","approved","queued","running","executing"].includes(status);
      if(rejected)counts.rejected++;
      else if(failed)counts.failed++;
      else if(completed)counts.completed++;
      else if(pending)counts.pending++;
      else counts.other++;
      if(operationBucket){
        if(rejected)operationBucket.counts.rejected++;
        else if(failed)operationBucket.counts.failed++;
        else if(completed)operationBucket.counts.completed++;
        else if(pending)operationBucket.counts.pending++;
        else operationBucket.counts.other++;
      }

      const created=validTime(row.created_at),approved=validTime(row.approved_at);
      const claimed=validTime(row.claimed_at),finished=validTime(row.completed_at);
      const add=(bucket:number[],from:number|null,to:number|null)=>{
        if(from!==null&&to!==null&&to>=from)bucket.push(to-from);
      };
      add(durations.approval,created,approved);
      add(durations.claim,approved,claimed);
      add(durations.completion,claimed,finished);
      add(durations.total,created,finished);
      if(operationBucket){
        add(operationBucket.durations.approval,created,approved);
        add(operationBucket.durations.claim,approved,claimed);
        add(operationBucket.durations.completion,claimed,finished);
        add(operationBucket.durations.total,created,finished);
      }

    }
    const average=(values:number[])=>values.length?values.reduce((sum,value)=>sum+value,0)/values.length:null;
    return {counts,total:privilegeRequests.length,approval:average(durations.approval),approvalSamples:durations.approval.length,
      claim:average(durations.claim),claimSamples:durations.claim.length,
      completion:average(durations.completion),completionSamples:durations.completion.length,
      totalDuration:average(durations.total),totalSamples:durations.total.length,
      operations:Object.fromEntries(Object.entries(operations).map(([key,operation])=>[key,{
        label:operation.label,counts:operation.counts,total:Object.values(operation.counts).reduce((sum,value)=>sum+value,0),
        metrics:Object.fromEntries(Object.entries(operation.durations).map(([metric,values])=>[metric,{average:average(values),samples:values.length}]))
      }])) as Record<"grant"|"revoke",{label:string;counts:typeof operations.grant.counts;total:number;metrics:Record<"approval"|"claim"|"completion"|"total",{average:number|null;samples:number}>}>};
  },[privilegeRequests]);
  const privilegeCycleStability=useMemo(()=>{
    return (["grant","revoke"] as const).map(operation=>{
      const summary=privilegeLifecycleSummary.operations[operation];
      const denominator=summary.counts.pending+summary.counts.completed+summary.counts.rejected+summary.counts.failed;
      const statuses=[
        {key:"pending",label:"Pendientes",count:summary.counts.pending},
        {key:"completed",label:"Completadas",count:summary.counts.completed},
        {key:"rejected",label:"Rechazadas",count:summary.counts.rejected},
        {key:"failed",label:"Fallidas",count:summary.counts.failed},
      ];
      return {operation,label:summary.label,total:summary.total,denominator,unclassified:summary.counts.other,
        sufficient:denominator>=5,statuses:statuses.map(status=>({...status,share:denominator>=5?status.count/denominator*100:null}))};
    });
  },[privilegeLifecycleSummary]);
  const privilegePendingAge=useMemo(()=>{
    const now=currentTimestamp();
    const ranges=[{key:"lt1d",label:"Menos de 24 horas",min:0,max:24*60*60*1000},{key:"1to3d",label:"De 1 a 3 días",min:24*60*60*1000,max:3*24*60*60*1000},{key:"3to7d",label:"De 3 a 7 días",min:3*24*60*60*1000,max:7*24*60*60*1000},{key:"gte7d",label:"7 días o más",min:7*24*60*60*1000,max:Infinity}];
    return (["grant","revoke"] as const).map(operation=>{
      const pendingRows=privilegeRequests.filter(row=>{
        const action=str(row.requested_action).toLowerCase(),status=str(row.status).toLowerCase();
        return action===operation&&["pending","pending_approval","approved","queued","running","executing"].includes(status);
      });
      const validRows=pendingRows.map(row=>({created:typeof row.created_at==="string"?Date.parse(row.created_at):NaN}))
        .filter(item=>Number.isFinite(item.created)&&item.created<=now);
      const buckets=ranges.map(range=>({key:range.key,label:range.label,count:validRows.filter(item=>{
        const age=now-item.created;
        return age>=range.min&&age<range.max;
      }).length}));
      const denominator=validRows.length;
      return {operation,label:operation==="grant"?"Alta de Superadministrador":"Revocación de privilegio",
        pendingTotal:pendingRows.length,denominator,missingOrInvalid:pendingRows.length-denominator,
        sufficient:denominator>=5,ranges:buckets.map(range=>({...range,share:denominator>=5?range.count/denominator*100:null}))};
    });
  },[privilegeRequests]);
  const privilegePendingStageAge=useMemo(()=>{
    const now=currentTimestamp();
    const ranges=[{key:"lt1d",label:"Menos de 24 horas",min:0,max:24*60*60*1000},{key:"1to3d",label:"De 1 a 3 días",min:24*60*60*1000,max:3*24*60*60*1000},{key:"3to7d",label:"De 3 a 7 días",min:3*24*60*60*1000,max:7*24*60*60*1000},{key:"gte7d",label:"7 días o más",min:7*24*60*60*1000,max:Infinity}];
    const stages=[
      {key:"approval",label:"Pendiente de aprobación",statuses:["pending","pending_approval"],timestamp:"created_at"},
      {key:"claim",label:"Aprobada, pendiente de toma",statuses:["approved","queued"],timestamp:"approved_at"},
      {key:"execution",label:"En ejecución, pendiente de cierre",statuses:["running","executing"],timestamp:"claimed_at"},
    ] as const;
    return (["grant","revoke"] as const).map(operation=>{
      const operationRows=privilegeRequests.filter(row=>str(row.requested_action).toLowerCase()===operation);
      const stageSummaries=stages.map(stage=>{
        const allowedStatuses: readonly string[]=stage.statuses;
        const rows=operationRows.filter(row=>allowedStatuses.includes(str(row.status).toLowerCase()));
        const valid=rows.map(row=>({created:typeof row[stage.timestamp]==="string"?Date.parse(row[stage.timestamp] as string):NaN}))
          .filter(item=>Number.isFinite(item.created)&&item.created<=now);
        const denominator=valid.length;
        return {key:stage.key,label:stage.label,statuses:stage.statuses,count:rows.length,denominator,
          excluded:rows.length-denominator,sufficient:denominator>=5,
          ranges:ranges.map(range=>{
            const count=valid.filter(item=>{const age=now-item.created;return age>=range.min&&age<range.max;}).length;
            return {key:range.key,label:range.label,count,share:denominator>=5?count/denominator*100:null};
          })};
      });
      const recognized=stageSummaries.reduce((sum,stage)=>sum+stage.count,0);
      const pendingTotal=operationRows.filter(row=>["pending","pending_approval","approved","queued","running","executing"].includes(str(row.status).toLowerCase())).length;
      return {operation,label:operation==="grant"?"Alta de Superadministrador":"Revocación de privilegio",
        pendingTotal,recognized,unmapped:pendingTotal-recognized,stages:stageSummaries};
    });
  },[privilegeRequests]);
  const privilegePendingStageComparison=useMemo(()=>privilegePendingStageAge.map(operation=>{
    const stages=operation.stages.map(stage=>{
      const older=stage.ranges.filter(range=>range.key==="3to7d"||range.key==="gte7d")
        .reduce((sum,range)=>sum+range.count,0);
      return {key:stage.key,label:stage.label,count:older,denominator:stage.denominator,
        sufficient:stage.sufficient,share:stage.sufficient?older/stage.denominator*100:null};
    });
    const comparable=stages.length===3&&stages.every(stage=>stage.sufficient&&stage.share!==null);
    const shares=comparable?stages.map(stage=>stage.share as number):[];
    const spread=comparable?Math.max(...shares)-Math.min(...shares):null;
    return {operation:operation.operation,label:operation.label,stages,comparable,spread};
  }),[privilegePendingStageAge]);
  const privilegePerformanceTimeline=useMemo(()=>{
    const periods=new Map<string,{grant:Record<"approval"|"claim"|"completion"|"total",number[]>;revoke:Record<"approval"|"claim"|"completion"|"total",number[]>;requests:{grant:number;revoke:number}}>();
    const validTime=(value:unknown)=>{
      if(typeof value!=="string"||!value)return null;
      const parsed=new Date(value).getTime();
      return Number.isFinite(parsed)?parsed:null;
    };
    const metrics=["approval","claim","completion","total"] as const;
    for(const row of privilegeRequests){
      const operation=str(row.requested_action).toLowerCase();
      if(operation!=="grant"&&operation!=="revoke")continue;
      const created=validTime(row.created_at);
      if(created===null)continue;
      const period=new Date(created).toISOString().slice(0,7);
      let bucket=periods.get(period);
      if(!bucket){
        bucket={grant:{approval:[],claim:[],completion:[],total:[]},revoke:{approval:[],claim:[],completion:[],total:[]},requests:{grant:0,revoke:0}};
        periods.set(period,bucket);
      }
      bucket.requests[operation]++;
      const approved=validTime(row.approved_at),claimed=validTime(row.claimed_at),finished=validTime(row.completed_at);
      const pairs:{approval:[number|null,number|null];claim:[number|null,number|null];completion:[number|null,number|null];total:[number|null,number|null]}={
        approval:[created,approved],claim:[approved,claimed],completion:[claimed,finished],total:[created,finished]
      };
      for(const metric of metrics){
        const [from,to]=pairs[metric];
        if(from!==null&&to!==null&&to>=from)bucket[operation][metric].push(to-from);
      }
    }
    const average=(values:number[])=>values.length?values.reduce((sum,value)=>sum+value,0)/values.length:null;
    return [...periods.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([period,bucket])=>({
      period,label:new Date(period+"-01T00:00:00.000Z").toLocaleDateString("es-AR",{month:"short",year:"numeric",timeZone:"UTC"}),
      requests:bucket.requests,
      metrics:Object.fromEntries(metrics.map(metric=>{
        const grant=bucket.grant[metric],revoke=bucket.revoke[metric];
        const grantAverage=average(grant),revokeAverage=average(revoke);
        const comparable=grant.length>=2&&revoke.length>=2&&grantAverage!==null&&revokeAverage!==null;
        return [metric,{grantAverage,revokeAverage,grantSamples:grant.length,revokeSamples:revoke.length,difference:comparable?revokeAverage!-grantAverage!:null,comparable}];
      })) as Record<typeof metrics[number],{grantAverage:number|null;revokeAverage:number|null;grantSamples:number;revokeSamples:number;difference:number|null;comparable:boolean}>
    }));
  },[privilegeRequests]);
  const privilegeDelayConcentration=useMemo(()=>{
    const stages=["approval","claim","completion"] as const;
    const labels={approval:"Creación → aprobación",claim:"Aprobación → toma",completion:"Toma → finalización"};
    return (["grant","revoke"] as const).map(operation=>{
      const metrics=stages.map(stage=>{
        const metric=privilegeLifecycleSummary.operations[operation].metrics[stage];
        return {key:stage,label:labels[stage],average:metric.average,samples:metric.samples};
      });
      const enough=metrics.every(metric=>metric.samples>=2&&metric.average!==null);
      const highest=enough?Math.max(...metrics.map(metric=>metric.average!)):null;
      const leaders=highest===null?[]:metrics.filter(metric=>metric.average===highest);
      return {operation,label:privilegeLifecycleSummary.operations[operation].label,total:privilegeLifecycleSummary.operations[operation].total,metrics,enough,highest,leaders};
    });
  },[privilegeLifecycleSummary]);
  const selectedPrivilegeRequest=privilegeRequestInbox.find(row=>str(row.request_id)===selectedPrivilegeRequestId)||privilegeRequestInbox[0]||null;
  const privilegeRequestAudit=useMemo(()=>{
    if(!selectedPrivilegeRequest)return [];
    const id=str(selectedPrivilegeRequest.request_id);
    return auditEvents.filter(event=>event.request_id===id||event.target_id===id)
      .sort((a,b)=>new Date(b.occurred_at).getTime()-new Date(a.occurred_at).getTime());
  },[auditEvents,selectedPrivilegeRequest]);
  const institutionOptions = useMemo(() => [...new Set(periodEvents
    .map(event => event.institution_id).filter((value): value is string => Boolean(value)))]
    .sort((a,b) => a.localeCompare(b)), [periodEvents]);
  const activeInstitutionId = institutionOptions.includes(selectedInstitutionId)
    ? selectedInstitutionId : institutionOptions[0] || "";
  const loadCompleteInstitutionHistory = useCallback(async () => {
    if(!activeInstitutionId || institutionHistoryLoading)return;
    setInstitutionHistoryLoading(true);
    setInstitutionHistoryError("");
    setInstitutionHistoryEvents([]);
    setInstitutionHistoryId("");
    try {
      const rows:AuditEvent[]=[];
      const seen=new Set<string>();
      let cursor:AuditEvent|null=null;
      while(true) {
        const params=new URLSearchParams({limit:"100",institutionId:activeInstitutionId});
        if(cursor){params.set("before",cursor.occurred_at);params.set("beforeId",cursor.id);}
        const response=await fetch("/api/platform/audit?"+params.toString(),{cache:"no-store"});
        const payload=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"No se pudo recuperar el historial institucional.");
        const batch=Array.isArray(payload.events)?payload.events as AuditEvent[]:[];
        for(const event of batch) {
          if(event.institution_id===activeInstitutionId&&!seen.has(event.id)){seen.add(event.id);rows.push(event);}
        }
        if(batch.length<100)break;
        const next=batch[batch.length-1];
        if(cursor&&next.id===cursor.id&&next.occurred_at===cursor.occurred_at)throw new Error("La paginación no avanzó; se detuvo la recuperación para evitar un historial incompleto.");
        cursor=next;
      }
      rows.sort((a,b)=>new Date(a.occurred_at).getTime()-new Date(b.occurred_at).getTime()||a.id.localeCompare(b.id));
      setInstitutionHistoryEvents(rows);
      setInstitutionHistoryId(activeInstitutionId);
    } catch(cause) {
      setInstitutionHistoryEvents([]);
      setInstitutionHistoryId("");
      setInstitutionHistoryError(cause instanceof Error?cause.message:"No se pudo recuperar el historial institucional.");
    } finally {setInstitutionHistoryLoading(false);}
  },[activeInstitutionId,institutionHistoryLoading]);
  const institutionProfile = useMemo(() => {
    const sourceEvents=institutionHistoryId===activeInstitutionId
      ? institutionHistoryEvents
      : periodEvents.filter(event=>event.institution_id===activeInstitutionId);
    const events = sourceEvents.filter(event=>{
      const time=new Date(event.occurred_at).getTime();
      if(auditFrom&&time<new Date(auditFrom+"T00:00:00").getTime())return false;
      if(auditTo&&time>new Date(auditTo+"T23:59:59.999").getTime())return false;
      return true;
    }).sort((a,b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime());
    const failures = events.filter(event => event.outcome === "failed");
    const actions = new Map<string, { total: number; failures: number; latest: string }>();
    for (const event of events) {
      const action = event.action || "Acción no informada";
      const current = actions.get(action) || { total: 0, failures: 0, latest: event.occurred_at };
      current.total += 1;
      if (event.outcome === "failed") current.failures += 1;
      if (new Date(event.occurred_at).getTime() > new Date(current.latest).getTime()) current.latest = event.occurred_at;
      actions.set(action, current);
    }
    const days = new Map<string, { total: number; failures: number; successes: number }>();
    for (const event of events) {
      const day = event.occurred_at.slice(0,10);
      const current = days.get(day) || { total: 0, failures: 0, successes: 0 };
      current.total += 1;
      if (event.outcome === "failed") current.failures += 1;
      if (event.outcome === "success") current.successes += 1;
      days.set(day, current);
    }
    return {
      events,
      failureCount: failures.length,
      transactionCount: new Set(failures.map(event => event.request_id || event.id)).size,
      latestEvent: events[events.length - 1] || null,
      actions: [...actions.entries()].map(([action, counts]) => ({ action, ...counts }))
        .sort((a,b) => b.failures - a.failures || b.total - a.total || a.action.localeCompare(b.action)),
      days: [...days.entries()].slice(-14).map(([day, counts]) => ({ day, ...counts })),
    };
  }, [periodEvents, activeInstitutionId, institutionHistoryEvents, institutionHistoryId, auditFrom, auditTo]);
  const institutionComparison = useMemo(() => {
    const groups = new Map<string, AuditEvent[]>();
    for (const event of periodEvents) {
      if (!event.institution_id) continue;
      const current = groups.get(event.institution_id) || [];
      current.push(event);
      groups.set(event.institution_id, current);
    }
    const institutions = [...groups.entries()].map(([id, events]) => {
      const failures = events.filter(event => event.outcome === "failed");
      const actionCounts = new Map<string, number>();
      for (const event of failures) {
        const action = event.action || "Acción no informada";
        actionCounts.set(action, (actionCounts.get(action) || 0) + 1);
      }
      const topAction = [...actionCounts.entries()].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]))[0];
      const latest = [...events].sort((a,b) => new Date(b.occurred_at).getTime()-new Date(a.occurred_at).getTime())[0];
      return { id, events: events.length, failures: failures.length, transactions: new Set(failures.map(event=>event.request_id || event.id)).size,
        topAction: topAction?.[0] || "Sin fallos", topActionCount: topAction?.[1] || 0, latest: latest?.occurred_at || "" };
    }).sort((a,b) => b.failures-a.failures || b.events-a.events || a.id.localeCompare(b.id));
    const actionMap = new Map<string, Map<string, number>>();
    for (const event of periodEvents) {
      if (event.outcome !== "failed" || !event.institution_id) continue;
      const action = event.action || "Acción no informada";
      const byInstitution = actionMap.get(action) || new Map<string,number>();
      byInstitution.set(event.institution_id, (byInstitution.get(event.institution_id) || 0) + 1);
      actionMap.set(action, byInstitution);
    }
    const actions = [...actionMap.entries()].map(([action, counts]) => ({
      action, total: [...counts.values()].reduce((sum,count)=>sum+count,0), institutions: counts.size
    })).sort((a,b)=>b.total-a.total || a.action.localeCompare(b.action)).slice(0,8);
    const days = [...new Set(periodEvents.filter(event=>event.institution_id)
      .map(event=>event.occurred_at.slice(0,10)))].sort().slice(-14);
    const hotspots = [...groups.entries()].flatMap(([institutionId, events]) => {
      const byDay = new Map<string, AuditEvent[]>();
      for (const event of events) {
        const day = event.occurred_at.slice(0,10);
        const current = byDay.get(day) || [];
        current.push(event);
        byDay.set(day, current);
      }
      return [...byDay.entries()].map(([day, dayEvents]) => {
        const failures = dayEvents.filter(event => event.outcome === "failed");
        const actionCounts = new Map<string,number>();
        for (const event of failures) {
          const action = event.action || "Acción no informada";
          actionCounts.set(action, (actionCounts.get(action) || 0) + 1);
        }
        const topAction = [...actionCounts.entries()].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))[0];
        const latestFailure = [...failures].sort((a,b)=>new Date(b.occurred_at).getTime()-new Date(a.occurred_at).getTime())[0];
        return { institutionId, day, failures: failures.length, events: dayEvents.length,
          topAction: topAction?.[0] || "—", actionFailures: topAction?.[1] || 0,
          latestFailureId: latestFailure?.id || "" };
      }).filter(item => item.failures > 0);
    }).sort((a,b)=>b.failures-a.failures || b.events-a.events || b.day.localeCompare(a.day)).slice(0,10);
    const trendInstitutions = institutions.slice(0,6).map(institution => ({
      ...institution,
      days: days.map(day => {
        const events = groups.get(institution.id)!.filter(event=>event.occurred_at.slice(0,10)===day);
        return { day, total: events.length, failures: events.filter(event=>event.outcome==="failed").length };
      })
    }));
    return { institutions, actions, days, trendInstitutions, hotspots };
  }, [periodEvents]);
  const openIncident = useCallback(async (eventId: string) => {
    setSelectedIncidentRequestId("");
    setTimelineEventDetail(null);setTimelineEventDetailError("");setSelectedTimelineCompareIds([]);
    setIncidentLoading(true); setIncidentError(""); setSelectedIncident(null); setIncidentTimeline([]);
    try {
      const detailResponse = await fetch("/api/platform/audit/"+encodeURIComponent(eventId),{cache:"no-store"});
      if (!detailResponse.ok) throw new Error("No se pudo recuperar el detalle de auditoría del incidente.");
      const detailPayload = await detailResponse.json() as { event?: AuditEvent | AuditEvent[] | null };
      const detail = Array.isArray(detailPayload.event) ? detailPayload.event[0] : detailPayload.event;
      if (!detail || detail.id !== eventId) throw new Error("El evento no está disponible en el detalle de auditoría.");
      setSelectedIncident(detail);

      const relatedRows: AuditEvent[]=[];
      let cursor: AuditEvent|null=null;
      const targetId=detail.target_id||"";
      const requestId=detail.request_id||"";
      if(!targetId&&!requestId)throw new Error("El evento no contiene identificador de objetivo ni request_id para reconstruir su secuencia.");
      while(true) {
        const params=new URLSearchParams({limit:"100",search:targetId||requestId,
          ...(detail.institution_id?{institutionId:detail.institution_id}:{})});
        if(cursor) {params.set("before",cursor.occurred_at);params.set("beforeId",cursor.id);}
        const response=await fetch("/api/platform/audit?"+params.toString(),{cache:"no-store"});
        const payload=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"No se pudo recuperar la secuencia del objetivo.");
        const batch=Array.isArray(payload.events)?payload.events as AuditEvent[]:[];
        if(batch.length===0)break;
        const matching=batch.filter(candidate=>{
          const sameTarget=Boolean(targetId)&&candidate.target_type===detail.target_type&&candidate.target_id===targetId;
          const sameRequest=Boolean(requestId)&&candidate.request_id===requestId;
          return sameTarget||sameRequest;
        });
        relatedRows.push(...matching);
        if(batch.length<100)break;
        const oldest=batch[batch.length-1];
        if(cursor&&oldest.id===cursor.id&&oldest.occurred_at===cursor.occurred_at) {
          throw new Error("El cursor de auditoría no avanzó; no se puede garantizar la secuencia completa.");
        }
        cursor=oldest;
      }
      const unique=new Map<string,AuditEvent>();
      for(const row of relatedRows)unique.set(row.id,row);
      unique.set(detail.id,detail);
      const ordered=[...unique.values()].sort((a,b)=>new Date(a.occurred_at).getTime()-new Date(b.occurred_at).getTime()
        || a.id.localeCompare(b.id));
      const detailed=await Promise.all(ordered.map(async row=>{
        if(row.id===detail.id)return detail;
        try {
          const response=await fetch("/api/platform/audit/"+encodeURIComponent(row.id),{cache:"no-store"});
          if(!response.ok)return row;
          const payload=await response.json() as {event?:AuditEvent|AuditEvent[]|null};
          const event=Array.isArray(payload.event)?payload.event[0]:payload.event;
          return event?.id===row.id?event:row;
        } catch {return row;}
      }));
      setIncidentTimeline(detailed);
    } catch (cause) {
      setIncidentTimeline([]);
      setIncidentError(cause instanceof Error?cause.message:"No se pudo construir la comparación del incidente.");
    } finally { setIncidentLoading(false); }
  },[]);
  const selectedRequestEvents=selectedIncidentRequestId
    ?incidentTimeline.filter(event=>event.request_id===selectedIncidentRequestId)
    :incidentTimeline;
  const selectedTimelineCompareEvents=selectedTimelineCompareIds.map(id=>incidentTimeline.find(event=>event.id===id)).filter((event):event is AuditEvent=>Boolean(event));
  const toggleTimelineCompareEvent=(eventId:string)=>setSelectedTimelineCompareIds(current=>current.includes(eventId)?current.filter(id=>id!==eventId):current.length<2?[...current,eventId]:[current[1],eventId]);
  const timelineComparisonRows=(()=>{
    if(selectedTimelineCompareEvents.length!==2)return [];
    const [left,right]=selectedTimelineCompareEvents;
    const base:[string,unknown,unknown][]=[["Fecha",left.occurred_at,right.occurred_at],["Acción",left.action,right.action],["Resultado",left.outcome,right.outcome],["Actor UUID",left.actor_user_id,right.actor_user_id],["Objetivo · tipo",left.target_type,right.target_type],["Objetivo · ID",left.target_id,right.target_id],["Institución UUID",left.institution_id,right.institution_id],["Request ID",left.request_id,right.request_id],["Motivo",left.reason,right.reason]];
    const before=flattenAuditMetadata(left.metadata_redacted??{}),after=flattenAuditMetadata(right.metadata_redacted??{});
    const keys=[...new Set([...Object.keys(before),...Object.keys(after)])].sort();
    return [...base,...keys.map(key=>["Metadata · "+key,before[key]??"(ausente)",after[key]??"(ausente)"] as [string,unknown,unknown])].map(([label,a,b])=>({label,left:a==null?"—":String(a),right:b==null?"—":String(b),changed:JSON.stringify(a??null)!==JSON.stringify(b??null)}));
  })();
  const openTimelineEventDetail=useCallback(async (eventId:string)=>{
    setTimelineEventDetailLoadingId(eventId);
    setTimelineEventDetailError("");
    try {
      const response=await fetch("/api/platform/audit/"+encodeURIComponent(eventId),{cache:"no-store"});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(typeof payload.error==="string"?payload.error:"No se pudo recuperar el detalle del evento.");
      const detail=Array.isArray(payload.event)?payload.event[0]:payload.event;
      if(!detail||detail.id!==eventId)throw new Error("El evento solicitado no está disponible en el detalle de auditoría.");
      setTimelineEventDetail(detail as AuditEvent);
    } catch(cause) {
      setTimelineEventDetail(null);
      setTimelineEventDetailError(cause instanceof Error?cause.message:"No se pudo recuperar el detalle del evento.");
    } finally {setTimelineEventDetailLoadingId("");}
  },[]);
  const exportIncidentComparison = useCallback(() => {
    if(!selectedIncident || selectedRequestEvents.length===0) return;
    const columns=[
      "incidente_evento_inicial_id","secuencia","evento_id","clasificacion_tipo",
      "clasificacion","justificacion_clasificacion","request_id","request_id_anterior",
      "request_compartido_con_anterior","accion","accion_anterior","accion_coincide",
      "objetivo_tipo","objetivo_id","objetivo_anterior_tipo","objetivo_anterior_id",
      "objetivo_exacto_coincide","institucion_id","fecha_anterior","fecha_actual",
      "resultado_anterior","resultado_actual","actor_anterior","actor_actual",
      "motivo_anterior","motivo_actual","metadata_redactada_anterior","metadata_redactada_actual",
    ];
    const cell=(value:unknown)=>{
      let content=value==null?"":typeof value==="string"?value:JSON.stringify(value);
      if(/^[=+\-@\t\r]/.test(content)) content="'"+content;
      return '"'+content.replace(/"/g,'""')+'"';
    };
    const rows=selectedRequestEvents.map(entry=>{
      const index=incidentTimeline.findIndex(candidate=>candidate.id===entry.id);
      const previous=index>0?incidentTimeline[index-1]:null;
      const relation=classifyAuditRelation(previous,entry);
      const sameRequest=Boolean(previous?.request_id)&&previous?.request_id===entry.request_id;
      const sameAction=Boolean(previous?.action)&&previous?.action===entry.action;
      const sameTarget=Boolean(previous?.target_type&&previous?.target_id&&entry.target_type&&entry.target_id)
        &&previous?.target_type===entry.target_type&&previous?.target_id===entry.target_id;
      return [
        selectedIncident.id,index+1,entry.id,relation.kind,relation.label,relation.detail,
        entry.request_id,previous?.request_id??"",previous?sameRequest?"Sí":"No":"—",
        entry.action,previous?.action??"",previous?sameAction?"Sí":"No":"—",
        entry.target_type,entry.target_id,previous?.target_type??"",previous?.target_id??"",
        previous?sameTarget?"Sí":"No":"—",entry.institution_id,
        previous?.occurred_at??"",entry.occurred_at,previous?.outcome??"",entry.outcome,
        previous?.actor_user_id??"",entry.actor_user_id,previous?.reason??"",entry.reason,
        previous?.metadata_redacted??{},entry.metadata_redacted??{},
      ];
    });
    const csv="\\uFEFF"+[columns,...rows].map(row=>row.map(cell).join(",")).join("\\r\\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement("a");
    anchor.href=url;
    anchor.download="edunexa-comparacion-incidente-"+selectedIncident.id+".csv";
    document.body.appendChild(anchor);anchor.click();anchor.remove();URL.revokeObjectURL(url);
  },[selectedIncident,incidentTimeline,selectedRequestEvents]);
  const visible = filter==="all"?items:items.filter(item=>item.lane===filter);
  const laneLabel = (lane: Item["lane"]) => lane==="pending"?"Pendiente":lane==="running"?"En curso":"Requiere acción";
  const kindLabel = (kind: Item["kind"]) => ({clone:"Clonación",delegation:"Acceso delegado",copilot:"Copiloto EDUNEXA",superadmin:"Privilegios globales"}[kind]);
  const laneClass = (lane: Item["lane"]) => lane==="attention"?"border-rose-300/20 bg-rose-300/10 text-rose-200":lane==="pending"?"border-amber-300/20 bg-amber-300/10 text-amber-100":"border-cyan-300/20 bg-cyan-300/10 text-cyan-100";
  const alertClass = (tone: AlertItem["tone"]) => tone==="critical"?"border-rose-300/20 bg-rose-300/10":tone==="warning"?"border-amber-300/20 bg-amber-300/10":"border-white/10 bg-white/[.025]";
  const alertIcon = (tone: AlertItem["tone"]) => tone==="critical"?<ShieldAlert size={17} className="text-rose-200"/>:tone==="warning"?<Clock3 size={17} className="text-amber-100"/>:<AlertTriangle size={17}/>;

  return <section id="global-operations-overview" className="scroll-mt-6 space-y-4 rounded-2xl border border-rose-200/15 bg-slate-950/40 p-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-[11px] font-bold tracking-[.16em] text-rose-200">CENTRO DE CONTROL OPERATIVO</p><h2 className="mt-1 text-xl font-bold text-white">Seguimiento global de operaciones</h2><p className="mt-1 text-sm text-slate-400">Alertas de vencimiento, antigüedad de solicitudes y fallos. Solo lectura; las acciones se realizan en sus módulos de origen.</p></div>
      <button type="button" onClick={()=>void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{loading?<Loader2 size={14} className="animate-spin"/>:<RefreshCw size={14}/>}Actualizar</button>
    </header>
    {error&&<p role="alert" className="rounded-lg border border-rose-200/20 bg-rose-200/5 p-3 text-sm text-rose-100">{error}</p>}

    <section className="space-y-3 rounded-xl border border-cyan-200/15 bg-cyan-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-white">Ciclo de clonación institucional</h3><p className="mt-1 text-xs text-slate-400">Seguimiento y segunda aprobación de trabajos configuration-only. La ejecución corresponde al trabajador protegido, no a una acción manual desde el navegador.</p></div><span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{cloneJobs.length} trabajos</span></div>
      {cloneJobs.length===0?<p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">{error?"Clonaciones no disponibles":"No hay trabajos de clonación registrados."}</p>
      :<div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">{cloneJobs.map(row=>{
          const id=str(row.id),status=str(row.status),label=status==="pending_approval"?"Pendiente de segunda aprobación":status==="queued"?"Aprobada · en cola":status==="running"?"En ejecución":status==="completed"?"Completada":status==="failed"?"Fallida":status||"Estado no informado";
          const tone=status==="failed"?"border-rose-200/20 text-rose-100":status==="pending_approval"?"border-amber-200/20 text-amber-100":status==="completed"?"border-emerald-200/20 text-emerald-100":"border-white/10 text-slate-300";
          return <button type="button" key={id} onClick={()=>setSelectedCloneId(id)} className={"w-full rounded-lg border p-3 text-left "+(selectedClone?.id===id?"border-cyan-200/40 bg-cyan-200/[.06]":"border-white/10 bg-black/20 hover:bg-white/[.04]")}>
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-[10px] text-slate-400">{id||"Sin ID"}</span><span className={"rounded-full border px-2 py-1 text-[10px] "+tone}>{label}</span></div>
            <p className="mt-2 text-xs font-semibold text-white">{str(row.target_name)||"Institución destino no informada"}</p>
            <p className="mt-1 text-[10px] text-slate-400">Origen: {str(row.source_name)||str(row.source_institution_id)||"No informado"} · Intentos: {typeof row.attempt_count==="number"?row.attempt_count:"—"}</p>
          </button>;
        })}</div>
        {selectedClone&&<article className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
          <div><h4 className="text-xs font-bold text-cyan-100">Detalle del trabajo</h4><p className="mt-1 break-all font-mono text-[10px] text-slate-500">{str(selectedClone.id)}</p></div>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="text-slate-500">Institución origen</dt><dd className="mt-0.5 break-words text-slate-200">{str(selectedClone.source_name)||str(selectedClone.source_institution_id)||"No informada"}</dd></div>
            <div><dt className="text-slate-500">Institución destino</dt><dd className="mt-0.5 break-words text-slate-200">{str(selectedClone.target_name)||str(selectedClone.target_institution_id)||"No informada"}</dd></div>
            <div><dt className="text-slate-500">Estado persistido</dt><dd className="mt-0.5 text-slate-200">{str(selectedClone.status)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Modo de copia</dt><dd className="mt-0.5 text-slate-200">{str(selectedClone.copy_mode)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Creación</dt><dd className="mt-0.5 text-slate-200">{str(selectedClone.created_at)?date(str(selectedClone.created_at)):"No informada"}</dd></div>
            <div><dt className="text-slate-500">Intentos</dt><dd className="mt-0.5 text-slate-200">{typeof selectedClone.attempt_count==="number"?selectedClone.attempt_count:"No informado"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-500">Último código de error</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedClone.last_error_code)||"Sin fallo registrado"}</dd></div>
          </dl>
          {str(selectedClone.status)==="pending_approval"&&<button type="button" disabled={cloneActionBusy||str(selectedClone.copy_mode)!=="configuration_only"} onClick={()=>void approveCloneJob()} className="rounded-md border border-emerald-300/30 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-50">{cloneActionBusy?"Procesando…":"Aprobar clonación"}</button>}
          {cloneActionMessage&&<p role="status" className="rounded-md border border-white/10 bg-slate-900/70 p-2 text-xs text-slate-300">{cloneActionMessage}</p>}
          <div className="space-y-2 rounded-lg border border-white/10 bg-slate-950/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-bold text-white">Cronología de auditoría</h5>
              <div className="flex items-center gap-2"><span className="text-[10px] text-slate-500">{cloneAuditEvents.length} eventos vinculados</span><button type="button" onClick={exportCloneAuditCsv} disabled={cloneAuditLoading||cloneAuditEvents.length===0} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-white/[.05] disabled:cursor-not-allowed disabled:opacity-40"><Download size={12}/>Exportar CSV</button></div>
            </div>
            {cloneAuditLoading?<p className="text-xs text-slate-400">Recuperando eventos persistidos…</p>
            :cloneAuditError?<p role="alert" className="text-xs text-rose-200">{cloneAuditError}</p>
            :cloneAuditEvents.length===0?<p className="text-xs text-slate-400">No hay eventos de auditoría vinculados a este ID de trabajo.</p>
            :<ol className="space-y-3">{cloneAuditEvents.map(event=>{
              const metadata=event.metadata_redacted&&typeof event.metadata_redacted==="object"?event.metadata_redacted:{};
              const attempt=typeof metadata.attempt==="number"?metadata.attempt:null;
              const action=event.action;
              const label=action==="platform.clone.approval_required"||action==="platform.clone.approval_required.migration"?"Solicitud registrada · pendiente de aprobación independiente"
                :action==="platform.clone.approve"?"Aprobación independiente registrada"
                :action==="platform.clone.worker.start"?(attempt!==null&&attempt>1?"Reintento automático · intento "+attempt:"Inicio del trabajador")
                :action==="platform.clone.worker.exhausted"?"Intentos agotados tras vencimiento de lease"
                :action==="platform.clone.worker.finish"?(str(metadata.status)==="queued"?"Intento fallido · trabajo reencolado":str(metadata.status)==="failed"?"Resultado final · clonación fallida":event.outcome==="success"?"Resultado final · clonación completada":"Resultado del trabajador")
                :action;
              return <li key={event.id} className="relative border-l border-white/15 pl-3">
                <p className="text-xs font-semibold text-slate-200">{label}</p>
                <p className="mt-0.5 text-[10px] text-slate-500">{date(event.occurred_at)} · {event.outcome||"Resultado no informado"}</p>
                <p className="mt-0.5 break-all text-[10px] text-slate-400">{action}</p>
                {typeof metadata.failure_code==="string"&&<p className="mt-0.5 break-all text-[10px] text-rose-200">Código de fallo: {metadata.failure_code}</p>}
                {typeof metadata.attempt_count==="number"&&<p className="mt-0.5 text-[10px] text-slate-400">Intentos registrados: {metadata.attempt_count}</p>}
              </li>;
            })}</ol>}
            <p className="text-[10px] leading-4 text-slate-500">Se muestran únicamente eventos persistidos cuyo objetivo es este ID de trabajo. Un vencimiento de lease se indica solo cuando existe el evento de agotamiento registrado; los reintentos se identifican por el número de intento del evento de inicio.</p>
          </div>
          <p className="text-[10px] leading-5 text-slate-500">La RPC de aprobación aplica la segunda aprobación independiente. El trabajador procesa exclusivamente el registro de configuración permitido y mantiene fuera claves, datos personales, membresías y expedientes. La interfaz no reclama trabajos ni suplanta el secreto del trabajador.</p>
        </article>}
      </div>}
    </section>

    <section className="space-y-3 rounded-xl border border-amber-200/15 bg-amber-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="text-sm font-bold text-white">Impacto institucional por operación</h3>
          <p className="mt-1 text-xs text-slate-400">Agrupa los fallos por institución y acción registrada para identificar dónde se concentran y cuántas transacciones u objetivos aparecen afectados.</p></div>
        <span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{incidentImpact.length} grupos</span>
      </div>
      {incidentImpact.length===0
        ? <p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">No hay fallos en los eventos y el período actualmente cargados.</p>
        : <div className="space-y-2">{incidentImpact.slice(0,20).map(group=><article key={(group.institutionId||"global")+"::"+group.action} className="grid gap-3 rounded-lg border border-white/10 bg-black/20 p-3 md:grid-cols-[minmax(0,1.2fr)_repeat(4,minmax(90px,.55fr))_auto] md:items-center">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-amber-100">{group.action}</p>
            <p className="mt-1 break-all text-[10px] text-slate-500">{group.institutionId?"Institución · "+group.institutionId:"Operación global · sin institución asociada"}</p>
            <p className="mt-1 text-[10px] text-slate-500">Último fallo: {date(group.latestFailure.occurred_at)}</p>
          </div>
          <div><p className="text-xl font-bold text-rose-100">{group.failureCount}</p><p className="text-[10px] text-slate-500">Fallos</p></div>
          <div><p className="text-xl font-bold text-white">{group.transactionCount}</p><p className="text-[10px] text-slate-500">Transacciones</p></div>
          <div><p className="text-xl font-bold text-white">{group.targetCount}</p><p className="text-[10px] text-slate-500">Objetivos</p></div>
          <div><p className="text-xl font-bold text-emerald-100">{group.successfulFollowupCount}</p><p className="text-[10px] text-slate-500">Éxitos posteriores vinculados</p></div>
          <button type="button" onClick={()=>{
            const institution=group.institutionId||"";
            setAuditInstitution(institution);
            if(institution) setSelectedInstitutionId(institution);
            setAuditAction(group.action);
            setAuditOutcome("failed");
            setAppliedAuditFilters(current=>({...current,institution,action:group.action,outcome:"failed"}));
          }} className="rounded-md border border-cyan-200/20 px-3 py-2 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver fallos</button>
        </article>)}</div>}
      <p className="text-[10px] leading-5 text-slate-500">Los conteos se calculan sobre las páginas de auditoría cargadas y el período seleccionado. Los éxitos posteriores solo indican eventos correctos relacionados por request ID u objetivo; no prueban por sí solos la resolución del incidente. Cargá más eventos para ampliar el análisis.</p>
    </section>

    <section className="space-y-3 rounded-xl border border-violet-200/15 bg-violet-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="text-sm font-bold text-white">Comparación entre instituciones</h3>
          <p className="mt-1 text-xs text-slate-400">Ranking de fallos, acciones más recurrentes y evolución temporal sobre el mismo conjunto de auditoría.</p></div>
        <span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{institutionComparison.institutions.length} instituciones</span>
      </div>
      {institutionComparison.institutions.length===0
        ? <p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">No hay eventos institucionales en las páginas cargadas.</p>
        : <>
          <div className="overflow-x-auto rounded-lg border border-white/10">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="bg-white/5 text-[10px] uppercase text-slate-400"><tr><th className="px-3 py-2">Institución</th><th className="px-3 py-2">Fallos</th><th className="px-3 py-2">Transacciones</th><th className="px-3 py-2">Acción más recurrente</th><th className="px-3 py-2">Último evento</th><th className="px-3 py-2"></th></tr></thead>
              <tbody>{institutionComparison.institutions.slice(0,15).map(item=><tr key={item.id} className="border-t border-white/5">
                <td className="px-3 py-2 font-mono text-[10px] text-slate-300">{item.id}</td>
                <td className="px-3 py-2 font-semibold text-rose-100">{item.failures}</td>
                <td className="px-3 py-2 text-slate-300">{item.transactions}</td>
                <td className="px-3 py-2 text-slate-300">{item.topAction}<span className="ml-1 text-slate-500">({item.topActionCount})</span></td>
                <td className="px-3 py-2 text-slate-400">{item.latest?date(item.latest):"—"}</td>
                <td className="px-3 py-2"><button type="button" onClick={()=>setSelectedInstitutionId(item.id)} className="text-[10px] font-semibold text-cyan-200 hover:underline">Analizar</button></td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h4 className="text-xs font-semibold text-violet-100">Períodos de mayor concentración de fallos</h4>
                <p className="mt-1 text-[10px] text-slate-500">Seleccioná un período para abrir sus eventos fallidos en el historial existente.</p></div>
              <span className="text-[10px] text-slate-500">Hasta 10 períodos</span>
            </div>
            {institutionComparison.hotspots.length===0
              ? <p className="mt-2 text-xs text-slate-500">No se identifican días con fallos institucionales.</p>
              : <div className="mt-2 grid gap-2 md:grid-cols-2">{institutionComparison.hotspots.map(item=><article key={item.institutionId+":"+item.day} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/5 p-2.5">
                <div className="min-w-0"><p className="text-xs font-semibold text-slate-200">{item.day} · {item.failures} fallos</p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-500">{item.institutionId}</p>
                  <p className="mt-1 text-[10px] text-slate-400">Acción principal: {item.topAction} ({item.actionFailures}) · {item.events} eventos</p></div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button type="button" onClick={()=>{
                    setSelectedInstitutionId(item.institutionId);
                    setAuditInstitution(item.institutionId);
                    setAuditAction("");
                    setAuditOutcome("failed");
                    setAuditFrom(item.day);
                    setAuditTo(item.day);
                    setAppliedAuditFilters(current=>({...current,institution:item.institutionId,action:"",outcome:"failed"}));
                  }} className="rounded-md border border-cyan-200/20 px-3 py-2 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver eventos</button>
                  <button type="button" onClick={()=>item.latestFailureId&&void openIncident(item.latestFailureId)} disabled={!item.latestFailureId||incidentLoading} className="rounded-md border border-violet-200/20 px-3 py-2 text-[10px] font-semibold text-violet-100 hover:bg-violet-200/10 disabled:opacity-40">Ver seguimiento</button>
                </div>
              </article>)}</div>}
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <h4 className="text-xs font-semibold text-violet-100">Acciones con más fallos entre instituciones</h4>
              {institutionComparison.actions.length===0?<p className="mt-2 text-xs text-slate-500">No se registran fallos institucionales.</p>:<div className="mt-2 space-y-2">{institutionComparison.actions.map(item=><div key={item.action} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-white/5 pb-2 last:border-0">
                <span className="break-words text-xs text-slate-300">{item.action}</span><span className="text-sm font-semibold text-rose-100">{item.total} fallos</span><span className="text-[10px] text-slate-500">{item.institutions} inst.</span>
              </div>)}</div>}
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <h4 className="text-xs font-semibold text-violet-100">Evolución diaria · hasta 6 instituciones con más fallos</h4>
              {institutionComparison.days.length===0?<p className="mt-2 text-xs text-slate-500">Sin actividad temporal para comparar.</p>:<div className="mt-2 space-y-3">{institutionComparison.trendInstitutions.map(item=>{
                const peak=Math.max(1,...item.days.map(day=>day.total));
                return <div key={item.id}>
                  <p className="mb-1 truncate font-mono text-[10px] text-slate-400">{item.id}</p>
                  <div className="flex h-3 items-end gap-px">{item.days.map(day=><div key={day.day} title={day.day+": "+day.total+" eventos, "+day.failures+" fallos"} className="flex-1 overflow-hidden rounded-t-sm bg-white/10" style={{height:Math.max(2,day.total/peak*100)+"%"}}>
                    <div className="w-full bg-rose-300" style={{height:day.total?day.failures/day.total*100+"%":"0%"}}/>
                  </div>)}</div>
                  <p className="mt-1 text-[9px] text-slate-500">{item.failures} fallos · {item.events} eventos en el período</p>
                </div>;
              })}</div>}
              <p className="mt-2 text-[10px] text-slate-500">Cada barra representa un día con actividad compartido entre instituciones; el segmento rojo indica fallos.</p>
            </div>
          </div>
        </>}
      <p className="text-[10px] leading-5 text-slate-500">Comparación limitada a las páginas de auditoría cargadas y al período seleccionado. Se muestran hasta 15 instituciones y 6 series temporales; las acciones resumen los 8 tipos más recurrentes. Cargá más eventos para ampliar la cobertura.</p>
    </section>

    <section className="space-y-3 rounded-xl border border-cyan-200/15 bg-cyan-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h3 className="text-sm font-bold text-white">Ficha de análisis institucional</h3>
          <p className="mt-1 text-xs text-slate-400">Detalle de recurrencia por acción y evolución diaria de eventos para una institución.</p></div>
        <label className="min-w-0 space-y-1 text-[10px] text-slate-400">Institución
          <select value={activeInstitutionId} onChange={event=>setSelectedInstitutionId(event.target.value)} disabled={institutionOptions.length===0} className="block w-full max-w-full rounded-md border border-white/10 bg-slate-900 px-3 py-2 text-xs text-white">
            {institutionOptions.length===0?<option value="">Sin instituciones en los registros cargados</option>:institutionOptions.map(id=><option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <button type="button" onClick={()=>void loadCompleteInstitutionHistory()} disabled={!activeInstitutionId||institutionHistoryLoading} className="rounded-md border border-cyan-300/25 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-40">
          {institutionHistoryLoading?"Recuperando historial…":"Recuperar historial completo"}
        </button>
      </div>
      {institutionHistoryError&&<p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/[.06] px-3 py-2 text-xs text-rose-100">{institutionHistoryError}</p>}
      {institutionHistoryId===activeInstitutionId&&activeInstitutionId&&<p className="text-[10px] text-emerald-200">Historial institucional completo recuperado: {institutionHistoryEvents.length.toLocaleString("es-AR")} eventos. La ficha respeta el período seleccionado.</p>}
      {!activeInstitutionId
        ? <p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">No hay eventos asociados a una institución en las páginas de auditoría cargadas.</p>
        : <>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">Eventos registrados</p><p className="mt-1 text-2xl font-bold text-white">{institutionProfile.events.length}</p></div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">Fallos</p><p className="mt-1 text-2xl font-bold text-rose-100">{institutionProfile.failureCount}</p></div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">Transacciones con fallos</p><p className="mt-1 text-2xl font-bold text-white">{institutionProfile.transactionCount}</p></div>
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <h4 className="text-xs font-semibold text-cyan-100">Recurrencia por acción</h4>
              {institutionProfile.actions.length===0?<p className="mt-2 text-xs text-slate-500">Sin acciones registradas.</p>:<div className="mt-2 space-y-2">{institutionProfile.actions.slice(0,12).map(item=><div key={item.action} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-white/5 pb-2 last:border-0">
                <div className="min-w-0"><p className="break-words text-xs text-slate-200">{item.action}</p><p className="text-[10px] text-slate-500">Último evento: {date(item.latest)}</p></div>
                <div className="text-right"><p className="text-sm font-semibold text-white">{item.total}</p><p className="text-[10px] text-slate-500">eventos</p></div>
                <div className="text-right"><p className="text-sm font-semibold text-rose-100">{item.failures}</p><p className="text-[10px] text-slate-500">fallos</p></div>
              </div>)}</div>}
            </div>
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <h4 className="text-xs font-semibold text-cyan-100">Evolución diaria · últimos 14 días con actividad</h4>
              {institutionProfile.days.length===0?<p className="mt-2 text-xs text-slate-500">Sin actividad en el período cargado.</p>:<div className="mt-3 space-y-2">{institutionProfile.days.map(day=>{
                const max=Math.max(1,...institutionProfile.days.map(item=>item.total));
                return <div key={day.day} className="grid grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-2">
                  <span className="text-[10px] tabular-nums text-slate-400">{day.day}</span>
                  <div className="h-2 overflow-hidden rounded-full bg-white/10"><div className="flex h-full" style={{width:(day.total/max*100)+"%"}}>
                    <div className="h-full bg-rose-300" style={{width:(day.failures/day.total*100)+"%"}}/>
                    <div className="h-full bg-emerald-300" style={{width:(day.successes/day.total*100)+"%"}}/>
                    <div className="h-full flex-1 bg-slate-400/60"/>
                  </div></div>
                  <span className="text-[10px] tabular-nums text-slate-300">{day.total} · {day.failures} fallos</span>
                </div>;
              })}</div>}
              <p className="mt-2 text-[10px] text-slate-500">Rojo: fallos · Verde: resultados correctos · Gris: otros resultados.</p>
            </div>
          </div>
          {institutionProfile.latestEvent&&<p className="text-[10px] text-slate-500">Último evento de la institución: {date(institutionProfile.latestEvent.occurred_at)} · {institutionProfile.latestEvent.action} · {institutionProfile.latestEvent.outcome}</p>}
        </>}
      <p className="text-[10px] leading-5 text-slate-500">{institutionHistoryId===activeInstitutionId&&activeInstitutionId?"La ficha usa todas las páginas recuperadas de la institución y aplica el período seleccionado.":"La ficha usa los eventos globales actualmente cargados y puede ser parcial. Recuperá el historial completo de la institución para reconstruir su actividad sin depender de las páginas globales."} Las instituciones se identifican mediante su UUID porque la auditoría consultada no proporciona un nombre institucional.</p>
    </section>

    <section className="space-y-3 rounded-xl border border-rose-200/15 bg-rose-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="text-sm font-bold text-white">Historial de resolución de incidentes</h3>
          <p className="mt-1 text-xs text-slate-400">Cada incidente parte de un evento fallido y reúne los eventos posteriores del mismo objetivo en la bitácora global.</p></div>
        <span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{incidents.length} incidente{incidents.length===1?"":"s"}</span>
      </div>
      <div className="grid gap-2 rounded-lg border border-white/10 bg-black/20 p-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-1 text-[11px] text-slate-400">Acción<input value={auditAction} onChange={e=>setAuditAction(e.target.value)} placeholder="Acción registrada" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Resultado<select value={auditOutcome} onChange={e=>setAuditOutcome(e.target.value)} className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"><option value="">Todos</option><option value="failed">Fallido</option><option value="success">Correcto</option><option value="started">Iniciado</option><option value="rejected">Rechazado</option></select></label>
        <label className="space-y-1 text-[11px] text-slate-400">Actor (UUID)<input value={auditActor} onChange={e=>setAuditActor(e.target.value)} placeholder="UUID del actor" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Institución (UUID)<input value={auditInstitution} onChange={e=>setAuditInstitution(e.target.value)} placeholder="UUID de institución" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400 md:col-span-2">Objetivo / identificador<input value={auditTarget} onChange={e=>setAuditTarget(e.target.value)} placeholder="Tipo o ID de objetivo (búsqueda existente)" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Desde<input type="date" value={auditFrom} onChange={e=>setAuditFrom(e.target.value)} className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Hasta<input type="date" value={auditTo} onChange={e=>setAuditTo(e.target.value)} className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <div className="flex flex-wrap items-end gap-2 md:col-span-2 xl:col-span-4">
          <button type="button" onClick={()=>setAppliedAuditFilters({action:auditAction.trim(),outcome:auditOutcome,actor:auditActor.trim(),institution:auditInstitution.trim(),target:auditTarget.trim()})} disabled={loading} className="inline-flex items-center gap-2 rounded-md border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50"><Search size={13}/>Aplicar filtros</button>
          <button type="button" onClick={()=>{setAuditAction("");setAuditOutcome("");setAuditActor("");setAuditInstitution("");setAuditTarget("");setAuditFrom("");setAuditTo("");setAppliedAuditFilters({action:"",outcome:"",actor:"",institution:"",target:""});}} className="inline-flex items-center gap-1 rounded-md border border-white/10 px-3 py-2 text-xs text-slate-300"><X size={13}/>Limpiar</button>
          <button type="button" onClick={()=>void exportIncidentHistory()} disabled={auditExporting||loading} className="inline-flex items-center gap-2 rounded-md border border-emerald-200/20 px-3 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-50">{auditExporting?<Loader2 size={13} className="animate-spin"/>:<Download size={13}/>} {auditExporting?"Preparando CSV…":"Exportar historial CSV"}</button>
          <span className="text-[10px] text-slate-500">Filtros del servidor: acción, resultado, actor, institución y búsqueda de objetivo. El período se aplica sobre las páginas cargadas.</span>
        </div>
      </div>
      {auditPageError&&<p role="alert" className="text-xs text-rose-200">{auditPageError}</p>}
      {auditExportMessage&&<p role="status" className="text-xs text-emerald-100">{auditExportMessage}</p>}
      {incidents.length===0
        ? <p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">No hay eventos fallidos en los últimos 100 registros de auditoría consultados.</p>
        : <div className="space-y-3">{incidents.map(({event,related})=><article key={event.id} className="rounded-xl border border-white/10 bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><p className="text-sm font-semibold text-rose-100">{event.action}</p>
              <p className="mt-1 break-all text-[10px] text-slate-500">{event.target_type} · {event.target_id||"Objetivo no identificado"}</p></div>
            <span className="rounded-full border border-rose-200/20 bg-rose-200/10 px-2 py-1 text-[10px] text-rose-100">Inicio fallido</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">{event.reason||"Sin motivo registrado"} · {date(event.occurred_at)}</p>
          <ol className="mt-3 space-y-2 border-l border-white/10 pl-3">
            {related.map((entry,index)=><li key={entry.id} className="relative">
              <p className={"text-xs font-semibold "+(entry.outcome==="failed"?"text-rose-200":entry.outcome==="success"?"text-emerald-200":"text-slate-200")}>{index===0?"Evento inicial":entry.outcome==="success"?"Resultado correcto":entry.outcome==="failed"?"Nuevo fallo":entry.outcome==="started"?"Operación iniciada":"Evento relacionado"} · {entry.action}</p>
              <p className="mt-0.5 text-[10px] text-slate-500">{date(entry.occurred_at)} · Actor {entry.actor_user_id}</p>
            </li>)}
          </ol>
          {related.length===1&&<p className="mt-2 text-[10px] text-amber-200/80">Sin eventos posteriores asociados en el tramo consultado de auditoría.</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={()=>void openIncident(event.id)} disabled={incidentLoading} className="rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-200/10 disabled:opacity-50">
              {incidentLoading&&selectedIncident?.id===event.id?"Cargando detalle…":"Ver detalle completo"}
            </button>
            {incidentError&&selectedIncident===null&&<p role="alert" className="text-xs text-rose-200">{incidentError}</p>}
          </div>
          {selectedIncident?.id===event.id&&<div className="mt-3 space-y-3 rounded-lg border border-cyan-200/15 bg-cyan-950/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-bold text-cyan-100">Detalle del incidente · evento {selectedIncident.id}</h4><div className="flex flex-wrap items-center gap-2"><button type="button" onClick={exportIncidentComparison} disabled={selectedRequestEvents.length===0} className="inline-flex items-center gap-1 rounded-md border border-emerald-200/20 px-2.5 py-1.5 text-[10px] font-semibold text-emerald-100 disabled:opacity-40"><Download size={12}/>Exportar comparación CSV</button><button type="button" onClick={()=>{setSelectedIncident(null);setIncidentTimeline([]);}} className="text-xs text-slate-400 hover:text-white">Cerrar detalle</button></div></div>
            <dl className="grid gap-2 text-xs sm:grid-cols-2">
              <div><dt className="text-slate-500">Fecha</dt><dd className="mt-0.5 break-words text-slate-200">{date(selectedIncident.occurred_at)}</dd></div>
              <div><dt className="text-slate-500">Acción</dt><dd className="mt-0.5 break-words text-slate-200">{selectedIncident.action}</dd></div>
              <div><dt className="text-slate-500">Actor UUID</dt><dd className="mt-0.5 break-all text-slate-200">{selectedIncident.actor_user_id||"—"}</dd></div>
              <div><dt className="text-slate-500">Objetivo</dt><dd className="mt-0.5 break-all text-slate-200">{selectedIncident.target_type||"—"} · {selectedIncident.target_id||"—"}</dd></div>
              <div><dt className="text-slate-500">Institución UUID</dt><dd className="mt-0.5 break-all text-slate-200">{selectedIncident.institution_id||"—"}</dd></div>
              <div><dt className="text-slate-500">Resultado</dt><dd className="mt-0.5 text-slate-200">{selectedIncident.outcome}</dd></div>
              <div className="sm:col-span-2"><dt className="text-slate-500">Request ID</dt><dd className="mt-0.5 break-all font-mono text-slate-200">{selectedIncident.request_id||"—"}</dd></div>
              <div className="sm:col-span-2"><dt className="text-slate-500">Motivo</dt><dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-200">{selectedIncident.reason||"Sin motivo registrado"}</dd></div>
            </dl>
            <div><h5 className="text-xs font-semibold text-slate-300">Metadata redactada</h5>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-3 text-[10px] leading-5 text-slate-300">{JSON.stringify(selectedIncident.metadata_redacted??{},null,2)}</pre>
            </div>            <div className="space-y-2 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-xs font-bold text-cyan-100">Comparación cronológica del incidente</h5><span className="text-[10px] text-slate-500">{incidentTimeline.length} evento{incidentTimeline.length===1?"":"s"} relacionados</span></div>
              <p className="text-[10px] text-slate-500">Cada evento se clasifica frente al inmediatamente anterior usando request_id, acción y objetivo exacto. Un request_id compartido vincula la solicitud, pero no convierte automáticamente un evento en reintento.</p>
              {incidentTimeline.length>0&&(()=>{
                const requestGroups=new Map<string,{requestId:string;events:AuditEvent[];firstIndex:number}>();
                incidentTimeline.forEach((event,index)=>{
                  if(!event.request_id)return;
                  const existing=requestGroups.get(event.request_id);
                  if(existing)existing.events.push(event);
                  else requestGroups.set(event.request_id,{requestId:event.request_id,events:[event],firstIndex:index});
                });
                const groups=[...requestGroups.values()].filter(group=>group.events.length>1).sort((a,b)=>a.firstIndex-b.firstIndex);
                return <div className="rounded-lg border border-cyan-200/15 bg-cyan-200/[.025] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-cyan-100">Solicitudes agrupadas por request_id</p><span className="text-[10px] text-slate-500">{groups.length} solicitud{groups.length===1?"":"es"} con varios eventos</span></div>
                  <p className="mt-1 text-[10px] leading-4 text-slate-400">Se agrupan únicamente eventos con el mismo request_id no vacío. El grupo representa una solicitud compartida; no implica que sus eventos sean reintentos.</p>
                  {groups.length===0?<p className="mt-2 text-[10px] text-slate-500">No hay request_id repetidos en esta cronología. Los eventos sin request_id se mantienen independientes.</p>
                    :<div className="mt-3 space-y-2">{groups.map(group=>{
                      const actions=[...new Set(group.events.map(event=>event.action).filter(Boolean))];
                      const targets=[...new Map(group.events.filter(event=>event.target_type&&event.target_id).map(event=>[event.target_type+":"+event.target_id,{type:event.target_type,id:event.target_id}])).values()];
                      const successful=group.events.filter(event=>event.outcome==="success").length;
                      const failed=group.events.filter(event=>event.outcome==="failed").length;
                      const other=group.events.length-successful-failed;
                      return <div key={group.requestId} className="rounded-md border border-white/10 bg-slate-950/50 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-[10px] text-cyan-100">{group.requestId}</span><span className="text-[10px] text-slate-400">{group.events.length} eventos · {successful} correctos · {failed} fallidos · {other} otros</span></div>
                        <button type="button" onClick={()=>setSelectedIncidentRequestId(group.requestId)} aria-pressed={selectedIncidentRequestId===group.requestId} className={"mt-2 rounded-md border px-2.5 py-1.5 text-[10px] font-semibold "+(selectedIncidentRequestId===group.requestId?"border-cyan-200/40 bg-cyan-200/10 text-cyan-100":"border-white/10 text-slate-300 hover:bg-white/[.05]")}>{selectedIncidentRequestId===group.requestId?"Solicitud seleccionada":"Ver solo esta solicitud"}</button>
                        <p className="mt-1 text-[10px] text-slate-400">Acciones: {actions.length?actions.join(" · "):"Sin acción registrada"}</p>
                        <p className="mt-1 text-[10px] text-slate-400">Objetivos: {targets.length?targets.map(target=>target.type+":"+target.id).join(" · "):"Sin objetivo completo registrado"}</p>
                        <ol className="mt-2 space-y-1 border-l border-cyan-200/20 pl-3">{group.events.map(event=>{
                          const index=incidentTimeline.findIndex(candidate=>candidate.id===event.id);
                          const previous=index>0?incidentTimeline[index-1]:null;
                          const relation=classifyAuditRelation(previous,event);
                          return <li key={event.id} className="text-[10px] leading-4 text-slate-300">
                            <span className="text-slate-500">#{index+1} · {date(event.occurred_at)}</span> — {event.action||"Acción no registrada"} · {event.target_type||"tipo sin dato"}:{event.target_id||"ID sin dato"} · {event.outcome||"resultado sin dato"}
                            <span className="block text-slate-500">Relación con evento cronológico anterior: {relation.label}</span>
                          </li>;
                        })}</ol>
                      </div>;
                    })}</div>}
                </div>;
              })()}
              {incidentTimeline.length>0&&(()=>{
                const initial=incidentTimeline[0];
                const later=incidentTimeline.slice(1);
                const successful=later.filter(entry=>entry.outcome==="success").length;
                const failed=later.filter(entry=>entry.outcome==="failed").length;
                const other=later.length-successful-failed;
                return <div className="rounded-lg border border-amber-200/15 bg-amber-200/[.04] p-3">
                  <p className="text-xs font-semibold text-amber-100">Seguimiento de la operación</p>
                  <p className="mt-1 text-xs text-slate-300">{later.length===0
                    ?"No se encontraron operaciones posteriores vinculadas por objetivo o request ID."
                    : "Se encontraron "+later.length+" eventos posteriores vinculados: "+successful+" correctos, "+failed+" fallidos y "+other+" con otros resultados."}</p>
                  <p className="mt-1 text-[10px] text-amber-100/70">{successful>0
                    ?"Los resultados correctos acreditan actividad posterior, pero no confirman por sí solos que el incidente haya sido resuelto."
                    :"No hay evidencia de resolución confirmada en esta cronología."} El evento inicial permanece como fallo registrado: {initial.id}.</p>
                </div>;
              })()}
              {incidentTimeline.length===0?<p className="text-xs text-amber-200">No se pudo recuperar una cronología relacionada completa.</p>:<div className="space-y-3">
                {selectedTimelineCompareEvents.length>0&&<section className="mb-3 rounded-lg border border-violet-200/20 bg-violet-950/20 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><h5 className="text-xs font-bold text-violet-100">Comparación directa de eventos</h5><p className="mt-1 text-[10px] text-slate-400">La comparación no altera el orden ni la clasificación cronológica.</p></div><button type="button" onClick={()=>setSelectedTimelineCompareIds([])} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[10px] text-slate-300">Limpiar selección</button></div><div className="mt-2 flex flex-wrap gap-2">{selectedTimelineCompareEvents.map((event,index)=><span key={event.id} className="rounded-md border border-violet-200/20 px-2 py-1 text-[10px] text-violet-100">{index===0?"A":"B"} · {event.action||"Acción no registrada"} · {date(event.occurred_at)}</span>)}</div>{selectedTimelineCompareEvents.length===2?<div className="mt-3 overflow-x-auto"><table className="w-full min-w-[520px] border-collapse text-left text-[10px]"><thead><tr className="border-b border-white/10 text-slate-400"><th className="p-2">Campo</th><th className="p-2">Evento A</th><th className="p-2">Evento B</th><th className="p-2">Cambio</th></tr></thead><tbody>{timelineComparisonRows.map(row=><tr key={row.label} className={"border-b border-white/[.06] align-top "+(row.changed?"bg-amber-200/[.035]":"")}><th className="p-2 font-semibold text-slate-300">{row.label}</th><td className="max-w-[240px] whitespace-pre-wrap break-all p-2 text-slate-300">{row.left}</td><td className="max-w-[240px] whitespace-pre-wrap break-all p-2 text-slate-300">{row.right}</td><td className={"p-2 font-semibold "+(row.changed?"text-amber-200":"text-emerald-200")}>{row.changed?"Diferente":"Igual"}</td></tr>)}</tbody></table></div>:<p className="mt-2 text-[10px] text-violet-100/80">Selecciona un segundo evento para ver las diferencias campo por campo.</p>}</section>}
                {selectedIncidentRequestId&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-200/20 bg-cyan-200/[.04] p-2"><p className="break-all text-[10px] text-cyan-100">Mostrando {selectedRequestEvents.length} de {incidentTimeline.length} eventos · request_id: {selectedIncidentRequestId}</p><button type="button" onClick={()=>setSelectedIncidentRequestId("")} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[10px] font-semibold text-slate-200 hover:bg-white/[.05]">Ver toda la cronología</button></div>}
                {selectedRequestEvents.map((entry)=>{
                const index=incidentTimeline.findIndex(candidate=>candidate.id===entry.id);
                const previous=index>0?incidentTimeline[index-1]:null;
                const fields:[string,string,string][]=[
                  ["Resultado",previous?.outcome??"—",entry.outcome??"—"],
                  ["Actor",previous?.actor_user_id??"—",entry.actor_user_id??"—"],
                  ["Fecha",previous?date(previous.occurred_at):"—",date(entry.occurred_at)],
                  ["Motivo",previous?.reason??"—",entry.reason??"—"],
                ];
                return <article key={entry.id} className="rounded-lg border border-white/10 bg-black/20 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-white">{index===0?"Evento fallido inicial":entry.outcome==="success"?"Evento posterior · correcto":entry.outcome==="failed"?"Evento posterior · fallido":"Evento posterior · "+entry.outcome}</p><span className="text-[10px] text-slate-500">{date(entry.occurred_at)}</span></div>
                  {(()=>{const relation=classifyAuditRelation(previous,entry);const tone=relation.kind==="retry"?"border-amber-200/25 bg-amber-200/10 text-amber-100":relation.kind==="continuation"||relation.kind==="same-operation"?"border-cyan-200/20 bg-cyan-200/[.06] text-cyan-100": "border-white/10 bg-white/[.03] text-slate-300";return <div className="mt-2 rounded-md border border-white/5 bg-slate-950/40 p-2"><span className={"inline-flex rounded-full border px-2 py-1 text-[9px] font-semibold "+tone}>{relation.label}</span><p className="mt-1 text-[10px] leading-4 text-slate-400">{relation.detail}</p></div>;})()}
                  <p className="mt-1 break-all text-[10px] text-slate-400">{entry.action} · {entry.target_type} · {entry.target_id||entry.request_id||"Sin identificador"}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2"><button type="button" onClick={()=>toggleTimelineCompareEvent(entry.id)} aria-pressed={selectedTimelineCompareIds.includes(entry.id)} className={"rounded-md border px-2.5 py-1.5 text-[10px] font-semibold "+(selectedTimelineCompareIds.includes(entry.id)?"border-violet-200/40 bg-violet-200/10 text-violet-100":"border-white/10 text-slate-300 hover:bg-white/[.05]")}>{selectedTimelineCompareIds.includes(entry.id)?"Quitar de comparación":selectedTimelineCompareIds.length===2?"Comparar (reemplaza B)":"Comparar eventos"}</button><button type="button" onClick={()=>void openTimelineEventDetail(entry.id)} disabled={timelineEventDetailLoadingId===entry.id} className="rounded-md border border-cyan-200/20 px-2.5 py-1.5 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/10 disabled:opacity-50">{timelineEventDetailLoadingId===entry.id?"Cargando detalle…":timelineEventDetail?.id===entry.id?"Actualizar detalle":"Ver detalle de este evento"}</button>{timelineEventDetailError&&timelineEventDetailLoadingId===""&&<p role="alert" className="text-[10px] text-rose-200">{timelineEventDetailError}</p>}</div>
                  {timelineEventDetail?.id===entry.id&&<div className="mt-2 space-y-2 rounded-md border border-cyan-200/15 bg-cyan-950/20 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] font-bold text-cyan-100">Detalle del evento · {timelineEventDetail.id}</p><button type="button" onClick={()=>setTimelineEventDetail(null)} className="text-[10px] text-slate-400 hover:text-white">Cerrar</button></div><dl className="grid gap-2 text-[10px] sm:grid-cols-2"><div><dt className="text-slate-500">Fecha</dt><dd className="mt-0.5 break-words text-slate-200">{date(timelineEventDetail.occurred_at)}</dd></div><div><dt className="text-slate-500">Acción</dt><dd className="mt-0.5 break-words text-slate-200">{timelineEventDetail.action||"—"}</dd></div><div><dt className="text-slate-500">Resultado</dt><dd className="mt-0.5 text-slate-200">{timelineEventDetail.outcome||"—"}</dd></div><div><dt className="text-slate-500">Actor UUID</dt><dd className="mt-0.5 break-all text-slate-200">{timelineEventDetail.actor_user_id||"—"}</dd></div><div><dt className="text-slate-500">Objetivo</dt><dd className="mt-0.5 break-all text-slate-200">{timelineEventDetail.target_type||"—"} · {timelineEventDetail.target_id||"—"}</dd></div><div><dt className="text-slate-500">Institución UUID</dt><dd className="mt-0.5 break-all text-slate-200">{timelineEventDetail.institution_id||"—"}</dd></div><div className="sm:col-span-2"><dt className="text-slate-500">Request ID</dt><dd className="mt-0.5 break-all font-mono text-slate-200">{timelineEventDetail.request_id||"—"}</dd></div><div className="sm:col-span-2"><dt className="text-slate-500">Motivo</dt><dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-200">{timelineEventDetail.reason||"Sin motivo registrado"}</dd></div></dl><div><p className="text-[10px] font-semibold text-slate-300">Metadata redactada</p><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 text-[10px] leading-4 text-slate-300">{JSON.stringify(timelineEventDetail.metadata_redacted??{},null,2)}</pre></div></div>}
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">{fields.map(([label,before,after])=><div key={label} className="rounded-md border border-white/5 p-2">
                    <p className="text-[10px] font-semibold text-slate-400">{label} {before!==after&&previous?<span className="text-amber-200">· Cambió</span>:null}</p>
                    <p className="mt-1 break-all whitespace-pre-wrap text-[10px] text-slate-500">Anterior: {before}</p>
                    <p className="mt-1 break-all whitespace-pre-wrap text-[10px] text-slate-200">Actual: {after}</p>
                  </div>)}</div>
                  {(()=>{
                    const beforeMap=previous?flattenAuditMetadata(previous.metadata_redacted??{}):{};
                    const afterMap=flattenAuditMetadata(entry.metadata_redacted??{});
                    const keys=[...new Set([...Object.keys(beforeMap),...Object.keys(afterMap)])].sort();
                    const changes=keys.flatMap(key=>{
                      const had=Object.prototype.hasOwnProperty.call(beforeMap,key);
                      const has=Object.prototype.hasOwnProperty.call(afterMap,key);
                      if(!previous)return [];
                      if(!had&&has)return [{key,status:"Agregado",before:"—",after:afterMap[key]}];
                      if(had&&!has)return [{key,status:"Eliminado",before:beforeMap[key],after:"—"}];
                      if(beforeMap[key]!==afterMap[key])return [{key,status:"Modificado",before:beforeMap[key],after:afterMap[key]}];
                      return [];
                    });
                    return <div className="mt-2 rounded-md border border-white/5 p-2">
                      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] font-semibold text-slate-300">Cambios en metadata redactada</p><span className="text-[10px] text-slate-500">{previous?changes.length+" campo(s) con cambios":"Sin comparación anterior"}</span></div>
                      {!previous?<p className="mt-1 text-[10px] text-slate-500">Este es el primer evento de la secuencia; no existe un estado anterior registrado para comparar.</p>
                        :changes.length===0?<p className="mt-1 text-[10px] text-slate-500">No se detectan diferencias entre la metadata de este evento y la del anterior.</p>
                        :<div className="mt-2 space-y-2">{changes.map(change=><div key={change.key} className="rounded border border-white/5 bg-black/20 p-2">
                          <div className="flex flex-wrap items-center justify-between gap-2"><code className="break-all text-[10px] text-cyan-100">{change.key}</code><span className={"text-[9px] font-semibold "+(change.status==="Agregado"?"text-emerald-200":change.status==="Eliminado"?"text-rose-200":"text-amber-200")}>{change.status}</span></div>
                          <p className="mt-1 break-all whitespace-pre-wrap text-[10px] text-slate-500">Anterior: {change.before}</p>
                          <p className="mt-1 break-all whitespace-pre-wrap text-[10px] text-slate-200">Actual: {change.after}</p>
                        </div>)}</div>}
                    </div>;
                  })()}
                  <p className="mt-2 break-all text-[10px] text-slate-500">Actor: {entry.actor_user_id||"—"} · Request ID: {entry.request_id||"—"} · Institución: {entry.institution_id||"—"}</p>
                </article>;
              })}</div>}
            </div>
          </div>}
        </article>)}</div>}
      {auditHasMore&&<div className="flex justify-center"><button type="button" onClick={()=>void loadMoreAudit()} disabled={auditLoadingMore} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{auditLoadingMore?"Cargando…":"Cargar más eventos"}</button></div>}
      <p className="text-[10px] leading-5 text-slate-600">Se consultan páginas de hasta 100 eventos mediante el cursor compuesto de fecha e ID. El período se aplica a los eventos cargados; cargá páginas adicionales para ampliar el rango consultado.</p>
    </section>

    <section className="space-y-3 rounded-xl border border-amber-200/15 bg-amber-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-white">Bandeja de delegaciones globales</h3><p className="mt-1 text-xs text-slate-400">Consulta operativa de vigencia y antecedentes; no ejecuta altas, revocaciones ni renovaciones.</p></div><span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{delegationInbox.length} registros</span></div>
      <div className="space-y-3 rounded-lg border border-white/10 bg-slate-950/35 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-bold text-slate-200">Resumen de rendimiento del ciclo</h4><span className="text-[10px] text-slate-500">{privilegeLifecycleSummary.total} solicitudes del listado cargado</span></div>
        <div className="grid grid-cols-2 gap-2 xl:grid-cols-5">
          {([{key:"pending",label:"Pendientes",value:privilegeLifecycleSummary.counts.pending,tone:"text-amber-200"},{key:"completed",label:"Completadas",value:privilegeLifecycleSummary.counts.completed,tone:"text-emerald-200"},{key:"rejected",label:"Rechazadas",value:privilegeLifecycleSummary.counts.rejected,tone:"text-slate-300"},{key:"failed",label:"Fallidas",value:privilegeLifecycleSummary.counts.failed,tone:"text-rose-200"},{key:"other",label:"Otros estados",value:privilegeLifecycleSummary.counts.other,tone:"text-slate-400"}] as const).map(item=><div key={item.key} className="rounded-md border border-white/10 bg-black/20 p-2"><p className="text-[10px] text-slate-500">{item.label}</p><p className={"mt-1 text-xl font-semibold tabular-nums "+item.tone}>{item.value}</p></div>)}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {([{key:"approval",label:"Creación → aprobación",value:privilegeLifecycleSummary.approval,samples:privilegeLifecycleSummary.approvalSamples},{key:"claim",label:"Aprobación → toma",value:privilegeLifecycleSummary.claim,samples:privilegeLifecycleSummary.claimSamples},{key:"completion",label:"Toma → finalización",value:privilegeLifecycleSummary.completion,samples:privilegeLifecycleSummary.completionSamples},{key:"total",label:"Ciclo completo",value:privilegeLifecycleSummary.totalDuration,samples:privilegeLifecycleSummary.totalSamples}] as const).map(item=><div key={item.key} className="rounded-md border border-cyan-200/10 bg-cyan-200/[.025] p-2"><p className="text-[10px] text-slate-500">{item.label}</p><p className="mt-1 text-sm font-semibold text-cyan-100">{durationLabel(item.value)}</p><p className="mt-1 text-[9px] text-slate-500">Promedio · {item.samples} pares de fechas válidos</p></div>)}
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Comparación por tipo de operación</h5><p className="mt-1 text-[10px] text-slate-500">Alta frente a revocación · comparación temporal solo con al menos 2 pares válidos por grupo.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">
            {(["grant","revoke"] as const).map(key=>{
              const operation=privilegeLifecycleSummary.operations[key];
              return <div key={key} className="rounded-md border border-white/10 bg-black/20 p-3">
                <div className="flex items-center justify-between gap-2"><h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6><span className="text-[10px] text-slate-500">{operation.total} solicitudes</span></div>
                <div className="mt-2 grid grid-cols-5 gap-1">{([{key:"pending",label:"Pend.",value:operation.counts.pending},{key:"completed",label:"Comp.",value:operation.counts.completed},{key:"rejected",label:"Rech.",value:operation.counts.rejected},{key:"failed",label:"Fall.",value:operation.counts.failed},{key:"other",label:"Otros",value:operation.counts.other}] as const).map(item=><div key={item.key} className="rounded bg-slate-900/80 p-1 text-center"><p className="text-[9px] text-slate-500">{item.label}</p><p className="text-sm font-semibold tabular-nums text-slate-200">{item.value}</p></div>)}</div>
                <div className="mt-3 space-y-1.5">{([{key:"approval",label:"Creación → aprobación"},{key:"claim",label:"Aprobación → toma"},{key:"completion",label:"Toma → finalización"},{key:"total",label:"Ciclo completo"}] as const).map(metric=><div key={metric.key} className="flex items-center justify-between gap-2 text-[10px]"><span className="text-slate-400">{metric.label}</span><span className="text-right text-slate-200">{durationLabel(operation.metrics[metric.key].average)} <span className="text-slate-500">({operation.metrics[metric.key].samples})</span></span></div>)}</div>
              </div>;
            })}
          </div>
          <div className="rounded-md border border-cyan-200/10 bg-cyan-200/[.025] p-3">
            <h6 className="text-[11px] font-semibold text-cyan-100">Diferencias entre operaciones</h6>
            <div className="mt-2 space-y-2">{([{key:"approval",label:"Creación → aprobación"},{key:"claim",label:"Aprobación → toma"},{key:"completion",label:"Toma → finalización"},{key:"total",label:"Ciclo completo"}] as const).map(metric=>{
              const grant=privilegeLifecycleSummary.operations.grant.metrics[metric.key];
              const revoke=privilegeLifecycleSummary.operations.revoke.metrics[metric.key];
              const enough=grant.samples>=2&&revoke.samples>=2&&grant.average!==null&&revoke.average!==null;
              const delta=grant.average!==null&&revoke.average!==null?revoke.average-grant.average:null;
              return <div key={metric.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-1.5 last:border-0"><span className="text-[10px] text-slate-400">{metric.label}</span><span className="text-[10px] text-slate-200">{!enough?"Muestras insuficientes":(delta===0?"Sin diferencia":(delta>0?"Revocación más lenta por ":"Alta más lenta por ")+durationLabel(Math.abs(delta)))+" · Alta "+durationLabel(grant.average)+" / Revocación "+durationLabel(revoke.average)}</span></div>;
            })}</div>
            <p className="mt-2 text-[9px] leading-4 text-slate-500">Una diferencia positiva indica mayor duración promedio en revocaciones; una negativa, mayor duración en altas. Solo se informa cuando ambos grupos aportan al menos dos intervalos válidos. Las solicitudes con acción distinta de grant/revoke quedan fuera de esta comparación.</p>
          </div>
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Estabilidad del ciclo de privilegios</h5><p className="mt-1 text-[10px] text-slate-500">Distribución de estados por tipo de operación, calculada sobre solicitudes clasificadas.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">{privilegeCycleStability.map(operation=><div key={operation.operation} className="rounded-md border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6><span className="text-[10px] text-slate-500">{operation.total} solicitudes cargadas</span></div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-400"><span>Denominador: <strong className="text-slate-200">{operation.denominator}</strong> clasificadas</span><span>Sin clasificar: <strong className="text-slate-200">{operation.unclassified}</strong></span></div>
            <div className="mt-3 grid grid-cols-2 gap-2">{operation.statuses.map(status=><div key={status.key} className="rounded bg-slate-900/80 p-2">
              <p className="text-[9px] text-slate-500">{status.label}</p><p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">{status.count}</p>
              <p className="mt-0.5 text-[10px] text-slate-400">{operation.sufficient&&status.share!==null?status.share.toFixed(1)+"% del denominador":"Porcentaje no disponible"}</p>
            </div>)}</div>
            <p className="mt-2 text-[9px] leading-4 text-slate-500">{operation.sufficient?"Porcentajes sobre "+operation.denominator+" solicitudes clasificadas (pendientes, completadas, rechazadas y fallidas).":"Muestras insuficientes: se requieren al menos 5 solicitudes clasificadas para publicar proporciones."} Las solicitudes sin clasificar se informan aparte y no integran el denominador.</p>
          </div>)}</div>
          <p className="text-[9px] leading-4 text-slate-500">El indicador describe la distribución de estados observada en las solicitudes recientes cargadas (máximo 100); no mide causas, calidad del proceso ni estabilidad histórica.</p>
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Antigüedad de solicitudes pendientes</h5><p className="mt-1 text-[10px] text-slate-500">Rangos calculados desde created_at hasta el momento de consulta, separados por tipo de operación.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">{privilegePendingAge.map(operation=><div key={operation.operation} className="rounded-md border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6><span className="text-[10px] text-slate-500">{operation.pendingTotal} pendientes por estado</span></div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-400"><span>Denominador: <strong className="text-slate-200">{operation.denominator}</strong> con fecha válida</span><span>Sin fecha válida/futura: <strong className="text-slate-200">{operation.missingOrInvalid}</strong></span></div>
            <div className="mt-3 grid grid-cols-2 gap-2">{operation.ranges.map(range=><div key={range.key} className="rounded bg-slate-900/80 p-2">
              <p className="text-[9px] text-slate-500">{range.label}</p><p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">{range.count}</p>
              <p className="mt-0.5 text-[10px] text-slate-400">{operation.sufficient&&range.share!==null?range.share.toFixed(1)+"% del denominador":"Porcentaje no disponible"}</p>
            </div>)}</div>
            <p className="mt-2 text-[9px] leading-4 text-slate-500">{operation.sufficient?"Proporciones sobre "+operation.denominator+" solicitudes pendientes con fecha válida.":"Muestras insuficientes: se requieren al menos 5 pendientes con fecha válida para publicar proporciones."} Los registros sin fecha válida se excluyen del denominador y se informan aparte.</p>
          </div>)}</div>
          <p className="text-[9px] leading-4 text-slate-500">Se consideran pendientes únicamente los estados pending, pending_approval, approved, queued, running y executing. Los rangos describen antigüedad observada; no representan vencimientos, incumplimientos ni causas. Fuente limitada a las solicitudes cargadas (máximo 100) y sus campos created_at/status.</p>
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Antigüedad de pendientes por etapa operativa</h5><p className="mt-1 text-[10px] text-slate-500">Antigüedad dentro de la etapa actual, medida desde la marca temporal propia de esa etapa.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">{privilegePendingStageAge.map(operation=><div key={operation.operation} className="rounded-md border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6><span className="text-[10px] text-slate-500">{operation.pendingTotal} pendientes por estado</span></div>
            <p className="mt-1 text-[10px] text-slate-400">Denominador general: {operation.recognized} solicitudes asignadas a una etapa · Sin etapa reconocida: {operation.unmapped}</p>
            <div className="mt-3 space-y-3">{operation.stages.map(stage=><div key={stage.key} className="border-t border-white/5 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] font-semibold text-slate-300">{stage.label}</span><span className="text-[9px] text-slate-500">Estados: {stage.statuses.join(", ")} · Registros: {stage.count} · Fecha válida: {stage.denominator} · Excluidos: {stage.excluded}</span></div>
              <div className="mt-2 grid grid-cols-2 gap-2">{stage.ranges.map(range=><div key={range.key} className="rounded bg-slate-900/80 p-2">
                <p className="text-[9px] text-slate-500">{range.label}</p><p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">{range.count}</p>
                <p className="mt-0.5 text-[10px] text-slate-400">{stage.sufficient&&range.share!==null?range.share.toFixed(1)+"% de "+stage.denominator:"Porcentaje no disponible"}</p>
              </div>)}</div>
              <p className="mt-1 text-[9px] text-slate-500">{stage.sufficient?"Porcentajes sobre "+stage.denominator+" solicitudes de esta etapa con fecha válida.":"Muestras insuficientes: se requieren al menos 5 solicitudes de esta etapa con fecha válida para publicar proporciones."}</p>
            </div>)}</div>
          </div>)}</div>
          <p className="text-[9px] leading-4 text-slate-500">Etapas determinadas solo por status: pending/pending_approval → created_at; approved/queued → approved_at; running/executing → claimed_at. Fechas ausentes, inválidas o futuras se excluyen del denominador de su etapa. Los rangos son descriptivos; no representan vencimientos ni causas. Corte temporal: momento de consulta. Datos limitados a las solicitudes ya cargadas (máximo 100).</p>
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Comparación de antigüedad entre etapas</h5><p className="mt-1 text-[10px] text-slate-500">Participación de solicitudes con 3 días o más dentro de cada etapa; comparación separada por tipo de operación.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">{privilegePendingStageComparison.map(operation=><div key={operation.operation} className="rounded-md border border-white/10 bg-black/20 p-3">
            <h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6>
            <div className="mt-3 space-y-2">{operation.stages.map(stage=><div key={stage.key} className="flex flex-wrap items-center justify-between gap-2 rounded bg-slate-900/80 p-2">
              <span className="text-[10px] text-slate-300">{stage.label}</span>
              <span className="text-[10px] tabular-nums text-slate-200">{stage.count}/{stage.denominator} · {stage.sufficient&&stage.share!==null?stage.share.toFixed(1)+"%":"Muestra insuficiente"}</span>
            </div>)}</div>
            <p className="mt-2 text-[10px] text-slate-400">{operation.comparable&&operation.spread!==null?"Diferencia entre la mayor y menor proporción: "+operation.spread.toFixed(1)+" puntos porcentuales.":"Comparación no disponible: cada una de las tres etapas necesita al menos 5 registros con fecha válida."}</p>
          </div>)}</div>
          <p className="text-[9px] leading-4 text-slate-500">El indicador agrega los rangos de 3–7 días y 7 días o más. Las diferencias son descriptivas y no atribuyen causas, vencimientos ni incumplimientos. Solo se calcula la amplitud entre etapas cuando las tres cumplen el umbral mínimo.</p>
        </div>
          <div><h5 className="text-xs font-bold text-slate-200">Evolución temporal del rendimiento</h5><p className="mt-1 text-[10px] text-slate-500">Agrupación mensual según la fecha real de creación. Solo aparecen meses presentes en las solicitudes cargadas.</p></div>
          {privilegePerformanceTimeline.length===0?<p className="rounded-md border border-white/10 p-3 text-[10px] text-slate-500">No hay solicitudes grant/revoke con fecha de creación válida para construir la evolución.</p>
          :<div className="space-y-3">{privilegePerformanceTimeline.map(period=><div key={period.period} className="rounded-md border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-semibold capitalize text-slate-200">{period.label}</h6><span className="text-[10px] text-slate-500">Altas {period.requests.grant} · Revocaciones {period.requests.revoke}</span></div>
            <div className="mt-2 space-y-2">{([{key:"approval",label:"Creación → aprobación"},{key:"claim",label:"Aprobación → toma"},{key:"completion",label:"Toma → finalización"},{key:"total",label:"Ciclo completo"}] as const).map(metric=>{
              const values=period.metrics[metric.key];
              return <div key={metric.key} className="grid gap-1 border-t border-white/5 pt-2 text-[10px] sm:grid-cols-[minmax(130px,.8fr)_1fr_1fr_1.2fr] sm:items-center">
                <span className="text-slate-400">{metric.label}</span>
                <span className="text-slate-200">Alta: {values.grantSamples>=2?durationLabel(values.grantAverage):"Muestras insuficientes"} <span className="text-slate-500">({values.grantSamples})</span></span>
                <span className="text-slate-200">Revocación: {values.revokeSamples>=2?durationLabel(values.revokeAverage):"Muestras insuficientes"} <span className="text-slate-500">({values.revokeSamples})</span></span>
                <span className="text-slate-300">{!values.comparable?"Sin diferencia: muestras insuficientes":values.difference===0?"Sin diferencia":(values.difference!>0?"Revocación más lenta por ":"Alta más lenta por ")+durationLabel(Math.abs(values.difference!))}</span>
              </div>;
            })}</div>
          </div>)}</div>}
          <p className="text-[9px] leading-4 text-slate-500">Cada promedio mensual requiere al menos 2 intervalos válidos de ese tipo. La diferencia requiere además 2 intervalos válidos tanto en altas como en revocaciones. No se completan meses sin registros ni se extrapolan períodos fuera del listado actual (máximo 100 solicitudes recientes).</p>
        </div>
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div><h5 className="text-xs font-bold text-slate-200">Concentración de demoras por etapa</h5><p className="mt-1 text-[10px] text-slate-500">Compara las tres etapas del ciclo por separado para altas y revocaciones, usando los intervalos válidos ya resumidos.</p></div>
          <div className="grid gap-2 lg:grid-cols-2">{privilegeDelayConcentration.map(operation=><div key={operation.operation} className="rounded-md border border-white/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-semibold text-slate-200">{operation.label}</h6><span className="text-[10px] text-slate-500">{operation.total} solicitudes cargadas</span></div>
            <div className="mt-2 space-y-2">{operation.metrics.map(metric=><div key={metric.key} className="flex items-center justify-between gap-2 border-t border-white/5 pt-2 text-[10px]">
              <span className="text-slate-400">{metric.label}</span><span className="text-right text-slate-200">{metric.samples>=2?durationLabel(metric.average):"Muestras insuficientes"} <span className="text-slate-500">({metric.samples})</span></span>
            </div>)}</div>
            <div className="mt-3 rounded bg-slate-900/70 p-2 text-[10px] leading-4">
              <span className="font-semibold text-slate-300">Etapa de mayor demora: </span>
              {operation.enough?<span className="text-cyan-100">{operation.leaders.map(item=>item.label).join(" / ")} · {durationLabel(operation.highest)}{operation.leaders.length>1?" (empate)":""}</span>:<span className="text-slate-400">No determinable: cada una de las tres etapas necesita al menos 2 intervalos válidos.</span>}
            </div>
          </div>)}</div>
          <p className="text-[9px] leading-4 text-slate-500">La etapa destacada es únicamente la de mayor promedio observado; no indica causas ni explica por qué se produce la demora. El análisis utiliza las solicitudes recientes cargadas (máximo 100) y no incorpora otros registros ni fechas inferidas.</p>
        </div>
        <p className="text-[10px] leading-5 text-slate-500">Los promedios se calculan solo cuando existen ambas marcas temporales y el orden cronológico es válido. Las aprobadas/en ejecución sin cierre se cuentan como pendientes; estados no reconocidos quedan separados. El endpoint actual entrega hasta 100 solicitudes recientes, por lo que el resumen representa ese conjunto cargado, no el histórico completo.</p>
      </div>
      <div className="grid gap-2 md:grid-cols-[1fr_220px]">
        <label className="space-y-1 text-[11px] text-slate-400">Buscar delegación, institución o destinatario<input value={delegationSearch} onChange={event=>setDelegationSearch(event.target.value)} placeholder="UUID, institución, correo o motivo" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Estado operativo<select value={delegationStatusFilter} onChange={event=>setDelegationStatusFilter(event.target.value)} className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"><option value="all">Todos</option><option value="active">Activas</option><option value="pending">Pendientes</option><option value="expired">Vencidas</option><option value="revoked">Revocadas / cerradas</option></select></label>
      </div>
      {delegationInbox.length===0?<p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">{error?"Delegaciones no disponibles":"No hay delegaciones que coincidan con la búsqueda y el estado seleccionados."}</p>
      :<div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">{delegationInbox.map(item=>{
          const label=item.lifecycle==="active"?"Activa":item.lifecycle==="pending"?"Pendiente":item.lifecycle==="expired"?"Vencida":item.lifecycle==="revoked"?"Revocada / cerrada":item.status||"Estado no informado";
          const tone=item.lifecycle==="expired"?"border-rose-200/25 text-rose-100":item.lifecycle==="active"?"border-emerald-200/20 text-emerald-100":item.lifecycle==="pending"?"border-amber-200/20 text-amber-100":"border-white/10 text-slate-300";
          return <button type="button" key={item.id} onClick={()=>setSelectedDelegationId(item.id)} className={"w-full rounded-lg border p-3 text-left "+(selectedDelegation?.id===item.id?"border-cyan-200/40 bg-cyan-200/[.06]":"border-white/10 bg-black/20 hover:bg-white/[.04]")}>
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-[10px] text-slate-300">{item.id||"Sin ID"}</span><span className={"rounded-full border px-2 py-1 text-[10px] "+tone}>{label}</span></div>
            <p className="mt-2 text-xs font-semibold text-white">{str(item.row.institution_name)||str(item.row.institution_slug)||str(item.row.institution_id)||"Institución no informada"}</p>
            <p className="mt-1 break-all text-[10px] text-slate-400">{str(item.row.target_email)||str(item.row.target_user_id)||"Destinatario no informado"}</p>
            <p className="mt-1 text-[10px] text-slate-500">{item.expiresAt?"Vence: "+date(item.expiresAt):"Sin vencimiento informado"}{item.lifecycle==="active"&&item.daysRemaining!==null?" · "+(item.daysRemaining<0?"vencida":item.daysRemaining===0?"vence hoy":"restan "+item.daysRemaining+" días"):""}</p>
          </button>;
        })}</div>
        {selectedDelegation&&<article className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
          <div><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-bold text-amber-100">Ficha de delegación</h4><span className="font-mono text-[10px] text-slate-500">{selectedDelegation.id}</span></div><p className="mt-1 text-xs text-slate-300">{str(selectedDelegation.row.institution_name)||str(selectedDelegation.row.institution_slug)||str(selectedDelegation.row.institution_id)||"Institución no informada"}</p></div>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="text-slate-500">Estado persistido</dt><dd className="mt-0.5 text-slate-200">{str(selectedDelegation.row.status)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Vencimiento</dt><dd className="mt-0.5 text-slate-200">{selectedDelegation.expiresAt?date(selectedDelegation.expiresAt):"No informado"}</dd></div>
            <div><dt className="text-slate-500">Creación</dt><dd className="mt-0.5 text-slate-200">{str(selectedDelegation.row.created_at)?date(str(selectedDelegation.row.created_at)):"No informada"}</dd></div>
            <div><dt className="text-slate-500">Revocación / cierre</dt><dd className="mt-0.5 text-slate-200">{selectedDelegation.revokedAt?date(selectedDelegation.revokedAt):"Sin dato de cierre"}</dd></div>
            <div><dt className="text-slate-500">Destinatario</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedDelegation.row.target_email)||str(selectedDelegation.row.target_user_id)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Solicitante / actor</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedDelegation.row.actor_user_id)||str(selectedDelegation.row.created_by)||"No informado"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-500">Motivo</dt><dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-200">{str(selectedDelegation.row.reason)||"Sin motivo registrado"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-500">Request ID</dt><dd className="mt-0.5 break-all font-mono text-slate-300">{str(selectedDelegation.row.request_id)||"No informado"}</dd></div>
          </dl>
          {(["pending","active"].includes(selectedDelegation.status))&&<div className="flex flex-wrap gap-2 border-t border-white/10 pt-3">
            {selectedDelegation.lifecycle==="pending"&&<button type="button" disabled={delegationActionBusy} onClick={()=>void actOnDelegation("approve")} className="rounded-md border border-emerald-300/30 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-50">{delegationActionBusy?"Procesando…":"Aprobar delegación"}</button>}
            <button type="button" disabled={delegationActionBusy} onClick={()=>void actOnDelegation("revoke")} className="rounded-md border border-rose-300/30 bg-rose-300/10 px-3 py-2 text-xs font-semibold text-rose-100 disabled:opacity-50">Revocar acceso</button>
          </div>}
          {delegationActionMessage&&<p role="status" className="rounded-md border border-white/10 bg-slate-900/70 p-2 text-xs text-slate-300">{delegationActionMessage}</p>}
          <div className="border-t border-white/10 pt-3"><div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-xs font-semibold text-slate-200">Antecedentes en auditoría</h5><span className="text-[10px] text-slate-500">{delegationAudit.length} eventos coincidentes</span></div>
            {delegationAudit.length===0?<p className="mt-2 text-xs text-slate-500">No se encontraron eventos coincidentes por ID de objetivo o request ID entre las páginas de auditoría cargadas. No se infieren antecedentes ausentes.</p>
            :<ol className="mt-2 max-h-64 space-y-2 overflow-y-auto">{delegationAudit.map(event=><li key={event.id} className="rounded-md border border-white/5 p-2">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-200">{event.action} · {event.outcome}</span><span className="text-[10px] text-slate-500">{date(event.occurred_at)}</span></div>
              <p className="mt-1 break-all text-[10px] text-slate-500">Actor: {event.actor_user_id||"—"} · Evento: {event.id}</p><p className="mt-1 text-[10px] text-slate-400">{event.reason||"Sin motivo registrado"}</p>
              <button type="button" onClick={()=>void openIncident(event.id)} className="mt-2 text-[10px] font-semibold text-cyan-200 hover:underline">Abrir detalle y cronología</button>
            </li>)}</ol>}
          </div>
        </article>}
      </div>}
      <p className="text-[10px] leading-5 text-slate-500">Fuente: listado existente de delegaciones y páginas de auditoría ya cargadas. La aprobación exige un segundo Superadministrador distinto del solicitante; la revocación requiere motivo y queda auditada. El estado «vencida» se deriva solo cuando una delegación activa tiene expires_at anterior al momento actual.</p>
    </section>

    <section className="space-y-3 rounded-xl border border-violet-200/15 bg-violet-950/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-white">Bandeja de solicitudes de privilegios</h3><p className="mt-1 text-xs text-slate-400">Seguimiento de cambios globales de Superadministrador y sus antecedentes.</p></div><span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{privilegeRequestInbox.length} solicitudes</span></div>
      <div className="grid gap-2 md:grid-cols-[1fr_220px]">
        <label className="space-y-1 text-[11px] text-slate-400">Buscar por solicitud, usuario, actor o motivo<input value={privilegeRequestSearch} onChange={event=>setPrivilegeRequestSearch(event.target.value)} placeholder="UUID, correo o motivo" className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/></label>
        <label className="space-y-1 text-[11px] text-slate-400">Estado<select value={privilegeRequestFilter} onChange={event=>setPrivilegeRequestFilter(event.target.value)} className="w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"><option value="all">Todos</option><option value="pending">Pendientes</option><option value="approved">Aprobadas / en ejecución</option><option value="rejected">Rechazadas</option><option value="failed">Fallidas</option><option value="closed">Cerradas / otros</option></select></label>
      </div>
      {privilegeRequestInbox.length===0?<p className="rounded-lg border border-white/10 p-4 text-center text-xs text-slate-400">{error?"Solicitudes no disponibles":"No hay solicitudes que coincidan con los filtros."}</p>
      :<div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">{privilegeRequestInbox.map(row=>{
          const id=str(row.request_id),status=str(row.status).toLowerCase();
          const rejected=["rejected","denied"].includes(status),pending=["pending","pending_approval"].includes(status);
          const failed=status==="failed",approved=["approved","queued","running","executing"].includes(status);
          const label=rejected?"Rechazada":pending?"Pendiente":failed?"Fallida":approved?"Aprobada / en curso":str(row.status)||"Estado no informado";
          const tone=rejected||failed?"border-rose-200/25 text-rose-100":pending?"border-amber-200/20 text-amber-100":approved?"border-emerald-200/20 text-emerald-100":"border-white/10 text-slate-300";
          return <button type="button" key={id} onClick={()=>setSelectedPrivilegeRequestId(id)} className={"w-full rounded-lg border p-3 text-left "+(selectedPrivilegeRequest?.request_id===id?"border-violet-200/40 bg-violet-200/[.06]":"border-white/10 bg-black/20 hover:bg-white/[.04]")}>
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-[10px] text-slate-300">{id}</span><span className={"rounded-full border px-2 py-1 text-[10px] "+tone}>{label}</span></div>
            <p className="mt-2 text-xs font-semibold text-white">{str(row.requested_action)==="grant"?"Alta de Superadministrador":str(row.requested_action)==="revoke"?"Revocación de privilegio":"Cambio de privilegio"}</p>
            <p className="mt-1 break-all text-[10px] text-slate-400">{str(row.target_email)||str(row.target_user_id)||"Usuario no informado"} · {str(row.requested_by_email)||str(row.requested_by)||"Solicitante no informado"}</p>
            <p className="mt-1 text-[10px] text-slate-500">{str(row.created_at)?date(str(row.created_at)):"Fecha no informada"}</p>
          </button>;
        })}</div>
        {selectedPrivilegeRequest&&<article className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
          <div><h4 className="text-xs font-bold text-violet-100">Detalle de solicitud</h4><p className="mt-1 break-all font-mono text-[10px] text-slate-500">{str(selectedPrivilegeRequest.request_id)}</p></div>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="text-slate-500">Acción solicitada</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.requested_action)||"No informada"}</dd></div>
            <div><dt className="text-slate-500">Estado persistido</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.status)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Usuario destino</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedPrivilegeRequest.target_email)||str(selectedPrivilegeRequest.target_user_id)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Solicitante</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedPrivilegeRequest.requested_by_email)||str(selectedPrivilegeRequest.requested_by)||"No informado"}</dd></div>
            <div><dt className="text-slate-500">Aprobador</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedPrivilegeRequest.approved_by_email)||str(selectedPrivilegeRequest.approved_by)||"Sin aprobación registrada"}</dd></div>
            <div><dt className="text-slate-500">Ejecutor</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedPrivilegeRequest.executed_by)||"Sin ejecución registrada"}</dd></div>
            <div><dt className="text-slate-500">Creación</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.created_at)?date(str(selectedPrivilegeRequest.created_at)):"No informada"}</dd></div>
            <div><dt className="text-slate-500">Aprobación</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.approved_at)?date(str(selectedPrivilegeRequest.approved_at)):"Sin aprobación registrada"}</dd></div>
            <div><dt className="text-slate-500">Toma de ejecución</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.claimed_at)?date(str(selectedPrivilegeRequest.claimed_at)):"No registrada"}</dd></div>
            <div><dt className="text-slate-500">Finalización</dt><dd className="mt-0.5 text-slate-200">{str(selectedPrivilegeRequest.completed_at)?date(str(selectedPrivilegeRequest.completed_at)):"No registrada"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-500">Motivo</dt><dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-200">{str(selectedPrivilegeRequest.reason)||"Sin motivo registrado"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-500">Código de fallo</dt><dd className="mt-0.5 break-all text-slate-200">{str(selectedPrivilegeRequest.failure_code)||"Sin fallo registrado"}</dd></div>
          </dl>
          {(()=>{
            const status=str(selectedPrivilegeRequest.status).toLowerCase();
            const rejected=["rejected","denied"].includes(status);
            const failed=status==="failed";
            const approvedAt=str(selectedPrivilegeRequest.approved_at);
            const claimedAt=str(selectedPrivilegeRequest.claimed_at);
            const completedAt=str(selectedPrivilegeRequest.completed_at);
            const createdAt=str(selectedPrivilegeRequest.created_at);
            const stages=[
              {key:"created",label:"Solicitud registrada",at:createdAt,done:Boolean(createdAt),detail:"Registro inicial"},
              {key:"approved",label:"Aprobación",at:approvedAt,done:Boolean(approvedAt)||["approved","queued","running","executing","failed","completed","succeeded"].includes(status),detail:rejected?"No aprobada":approvedAt?"Aprobación registrada":"Sin marca temporal de aprobación"},
              {key:"claimed",label:"Tomada por ejecutor",at:claimedAt,done:Boolean(claimedAt),detail:claimedAt?"Ejecución reclamada":"Aún sin toma registrada"},
              {key:"terminal",label:rejected?"Rechazada":failed?"Fallida":"Completada",at:completedAt,done:Boolean(completedAt)||rejected||failed||["completed","succeeded"].includes(status),detail:rejected?"Estado persistido de rechazo":failed?"Estado persistido de fallo":completedAt?"Finalización registrada":["completed","succeeded"].includes(status)?"Estado final registrado":"Pendiente de resultado"},
            ];
            return <div className="space-y-2 rounded-lg border border-cyan-200/15 bg-cyan-200/[.035] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-xs font-bold text-cyan-100">Ciclo de ejecución</h5><span className="text-[10px] text-slate-400">Trazabilidad por marcas temporales persistidas</span></div>
              <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{stages.map((stage,index)=><li key={stage.key} className="relative rounded-md border border-white/10 bg-slate-950/50 p-2">
                <div className="flex items-center gap-2"><span className={"flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold "+(stage.done?(stage.key==="terminal"&&failed?"bg-rose-400/20 text-rose-200":stage.key==="terminal"&&rejected?"bg-amber-300/20 text-amber-100":"bg-emerald-300/20 text-emerald-100"):"bg-slate-700/60 text-slate-400")}>{stage.done?"✓":index+1}</span><span className="text-[11px] font-semibold text-slate-200">{stage.label}</span></div>
                <p className="mt-2 text-[10px] text-slate-400">{stage.at?date(stage.at):stage.detail}</p>
                {stage.at&&<p className="mt-1 text-[9px] text-slate-500">{stage.detail}</p>}
              </li>)}</ol>
              <p className="text-[10px] leading-5 text-slate-500">La aprobación, la toma y la finalización se muestran solo cuando sus marcas existen. Un estado final sin fecha conserva la evidencia del estado, pero no se le asigna una hora estimada. La auditoría relacionada se consulta más abajo.</p>
            </div>;
          })()}
          <div className="rounded-md border border-amber-200/15 bg-amber-200/[.04] p-2"><p className="text-[10px] text-amber-100">Vencimiento: el contrato de lectura actual no expone una fecha de vencimiento para estas solicitudes. No se calcula ni se inventa un plazo límite.</p></div>
          <div className="border-t border-white/10 pt-3"><div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-xs font-semibold text-slate-200">Antecedentes de auditoría</h5><span className="text-[10px] text-slate-500">{privilegeRequestAudit.length} eventos coincidentes</span></div>
            {privilegeRequestAudit.length===0?<p className="mt-2 text-xs text-slate-500">No se encontraron eventos coincidentes por request ID o ID objetivo entre las páginas cargadas.</p>
            :<ol className="mt-2 max-h-64 space-y-2 overflow-y-auto">{privilegeRequestAudit.map(event=><li key={event.id} className="rounded-md border border-white/5 p-2">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-200">{event.action} · {event.outcome}</span><span className="text-[10px] text-slate-500">{date(event.occurred_at)}</span></div>
              <p className="mt-1 break-all text-[10px] text-slate-500">Actor: {event.actor_user_id||"—"} · Evento: {event.id}</p><p className="mt-1 text-[10px] text-slate-400">{event.reason||"Sin motivo registrado"}</p>
              <button type="button" onClick={()=>void openIncident(event.id)} className="mt-2 text-[10px] font-semibold text-cyan-200 hover:underline">Abrir detalle y cronología</button>
            </li>)}</ol>}
          </div>
        </article>}
      </div>}
      <p className="text-[10px] leading-5 text-slate-500">Fuente: /api/platform/superadmins/requests?limit=100 y auditoría existente. El listado de solicitudes está limitado a 100 registros recientes; los antecedentes dependen de las páginas de auditoría cargadas. Esta bandeja es de consulta y no aprueba, rechaza ni ejecuta cambios de privilegios.</p>
    </section>

    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-white">Alertas que requieren seguimiento</h3><p className="mt-1 text-xs text-slate-500">Las solicitudes pendientes se ordenan de la más antigua a la más reciente.</p></div><span className="rounded-full border border-white/10 px-2.5 py-1 text-xs text-slate-400">{alerts.length} alerta{alerts.length===1?"":"s"}</span></div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] p-3"><p className="text-xs text-amber-100">Accesos próximos a vencer</p><p className="mt-1 text-2xl font-bold text-white">{alertCounts.expiry}</p></div>
        <div className="rounded-xl border border-white/10 bg-white/[.025] p-3"><p className="text-xs text-slate-300">Solicitudes pendientes</p><p className="mt-1 text-2xl font-bold text-white">{alertCounts.pending}</p></div>
        <div className="rounded-xl border border-rose-200/15 bg-rose-200/[.04] p-3"><p className="text-xs text-rose-100">Ejecuciones fallidas</p><p className="mt-1 text-2xl font-bold text-white">{alertCounts.failed}</p></div>
        <div className="rounded-xl border border-amber-200/15 bg-amber-200/[.04] p-3"><p className="text-xs text-amber-100">Aprobadas sin ejecutar</p><p className="mt-1 text-2xl font-bold text-white">{alertCounts.action}</p></div>
      </div>
      {alerts.length===0?<div className="rounded-xl border border-white/10 p-5 text-center"><CheckCircle2 size={23} className="mx-auto text-emerald-300"/><p className="mt-2 text-sm font-semibold text-white">{error?"Alertas no disponibles":"No se identifican alertas con los registros consultados"}</p></div>:<div className="space-y-2">{alerts.map(item=><article key={item.key} className={"grid gap-2 rounded-xl border p-3 md:grid-cols-[1fr_auto] md:items-center "+alertClass(item.tone)}>
        <div className="flex min-w-0 gap-3">{alertIcon(item.tone)}<div className="min-w-0"><h4 className="text-sm font-semibold text-white">{item.title}</h4><p className="mt-1 break-words text-xs text-slate-300">{item.detail}</p><p className="mt-1 text-[10px] text-slate-500">{date(item.timestamp)}</p></div></div>
        <a href={item.href} className="inline-flex items-center justify-center rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-white/5">Revisar</a>
      </article>)}</div>}
      <p className="text-[10px] leading-5 text-slate-600">Criterio de vencimiento: se señalan accesos activos que vencen dentro de las próximas 24 horas; es una ventana informativa de interfaz, no un SLA. Para solicitudes pendientes no se inventa un plazo límite: se muestra su antigüedad y se prioriza la más antigua. Los fallos se detectan por el estado persistido.</p>
    </section>

    <div className="grid gap-3 sm:grid-cols-3">
      <button type="button" onClick={()=>setFilter("pending")} className={"rounded-xl border p-4 text-left "+(filter==="pending"?"border-amber-200/40 bg-amber-200/10":"border-white/10 bg-white/[.03]")}><div className="flex items-center justify-between text-amber-100"><span className="text-xs font-semibold">Pendientes</span><Clock3 size={17}/></div><p className="mt-2 text-3xl font-bold text-white">{counts.pending}</p><p className="mt-1 text-xs text-slate-500">Esperan aprobación</p></button>
      <button type="button" onClick={()=>setFilter("running")} className={"rounded-xl border p-4 text-left "+(filter==="running"?"border-cyan-200/40 bg-cyan-200/10":"border-white/10 bg-white/[.03]")}><div className="flex items-center justify-between text-cyan-100"><span className="text-xs font-semibold">En ejecución</span><Activity size={17}/></div><p className="mt-2 text-3xl font-bold text-white">{counts.running}</p><p className="mt-1 text-xs text-slate-500">Operaciones en curso</p></button>
      <button type="button" onClick={()=>setFilter("attention")} className={"rounded-xl border p-4 text-left "+(filter==="attention"?"border-rose-200/40 bg-rose-200/10":"border-white/10 bg-white/[.03]")}><div className="flex items-center justify-between text-rose-100"><span className="text-xs font-semibold">Requieren acción</span><ShieldAlert size={17}/></div><p className="mt-2 text-3xl font-bold text-white">{counts.attention}</p><p className="mt-1 text-xs text-slate-500">Aprobadas listas o fallidas</p></button>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-white">Operaciones abiertas · {visible.length}</h3><button type="button" onClick={()=>setFilter("all")} className="text-xs font-semibold text-cyan-200 hover:text-cyan-100">Ver todas</button></div>
    {visible.length===0?<div className="rounded-xl border border-white/10 p-7 text-center"><CheckCircle2 size={25} className="mx-auto text-emerald-300"/><p className="mt-2 text-sm font-semibold text-white">{error?"No hay información disponible":"No hay operaciones abiertas en esta categoría"}</p><p className="mt-1 text-xs text-slate-500">Las operaciones completadas, revocadas y rechazadas no se incluyen en esta bandeja.</p></div>:<div className="space-y-2">{visible.map(item=><article key={item.kind+":"+item.id} className="grid gap-3 rounded-xl border border-white/10 bg-white/[.025] p-3 md:grid-cols-[1fr_auto] md:items-center">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{kindLabel(item.kind)}</span><span className={"rounded-full border px-2 py-1 text-[10px] font-semibold "+laneClass(item.lane)}>{laneLabel(item.lane)} · {statusText[item.status]||item.status}</span></div><h4 className="mt-1 text-sm font-semibold text-white">{item.title}</h4><p className="mt-1 text-xs text-slate-400">{item.detail}</p><p className="mt-1 text-[10px] text-slate-600">{date(item.createdAt)}</p></div>
      <a href={item.href} className="inline-flex items-center justify-center rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-200/10">Ir al módulo de gestión</a>
    </article>)}</div>}
    <p className="text-[10px] leading-5 text-slate-600">Fuente: listados globales auditados existentes. Solicitudes de privilegios: hasta 100 recientes; planes del Copiloto: hasta 30 recientes. Las operaciones cerradas permanecen en sus registros y en la auditoría.</p>
  </section>;
}

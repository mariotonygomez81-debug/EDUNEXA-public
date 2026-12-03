"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, RefreshCw, Search, ShieldCheck, UserPlus, UserRoundX, Users } from "lucide-react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type Administrator = {
  membership_id: string;
  user_id: string;
  email: string | null;
  display_name: string | null;
  status: string;
  assigned_at: string;
  updated_at: string;
};

type InvitationAudit = {
  id: string;
  target_id: string | null;
  action: string;
  actor_user_id: string | null;
  occurred_at: string;
  outcome: string;
};
type InvitationTrail = { invited?: InvitationAudit; approved?: InvitationAudit };
type AuditEventDetail = { id: string; occurred_at: string; actor_user_id: string | null; action: string; target_type: string | null; target_id: string | null; institution_id: string | null; reason: string | null; request_id: string | null; outcome: string; metadata_redacted: Record<string, unknown> | unknown[] | null };
type AdminTraceFeed = "membershipInvite" | "membershipApprove" | "actorInvite" | "actorApprove";
type AdminTraceState = {
  events: InvitationAudit[];
  cursors: Record<AdminTraceFeed, InvitationAudit | null>;
  hasMore: Record<AdminTraceFeed, boolean>;
  loading: boolean;
  error: string;
};
type Props = { institutions: PlatformInstitution[] };

const reasonRequired = (value: string) => value.trim().length >= 12;
const csvCell = (value: string | null | undefined) => `"${String(value ?? "").replace(/"/g, '""')}"`;
const traceCsvColumnOptions = [
  { key: "id", label: "ID del evento", header: "id_evento" },
  { key: "occurred_at", label: "Fecha y hora", header: "fecha_hora" },
  { key: "action", label: "Acción", header: "accion" },
  { key: "outcome", label: "Resultado", header: "resultado" },
  { key: "target_id", label: "ID de membresía", header: "membresia_id" },
  { key: "actor_user_id", label: "ID del actor", header: "actor_user_id" },
] as const;
type TraceCsvColumnKey = typeof traceCsvColumnOptions[number]["key"];
const traceCsvColumnsDefault: TraceCsvColumnKey[] = traceCsvColumnOptions.map((column) => column.key);
const exportAdministratorTraceCsv = (
  admin: Administrator,
  events: InvitationAudit[],
  selectedColumns: TraceCsvColumnKey[],
  actionFilter: "all" | "invite" | "approve",
  outcomeFilter: "all" | "success" | "rejected" | "started" | "failed",
  hasMore: boolean,
) => {
  if (events.length === 0 || selectedColumns.length === 0) return;
  const columns = traceCsvColumnOptions.filter((column) => selectedColumns.includes(column.key));
  const partialLabel = hasMore ? "Parcial: existen más páginas disponibles" : "Solo eventos cargados; no equivale a un total histórico global";
  const rows = [
    [...columns.map((column) => column.header), "filtro_accion", "filtro_resultado", "alcance_exportacion"],
    ...events.map((event) => [
      ...columns.map((column) => event[column.key]),
      actionFilter,
      outcomeFilter,
      partialLabel,
    ]),
  ];
  const csv = "\uFEFF" + rows.map((row) => row.map((value) => csvCell(value)).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const safeName = (admin.display_name || admin.email || admin.membership_id).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "administrador";
  anchor.href = url;
  anchor.download = `trazabilidad-${safeName}-eventos-cargados.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

const dateLabel = (value?: string) => {
  if (!value) return "Sin registro";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(date);
};

export default function PlatformInstitutionAdminsPanel({ institutions }: Props) {
  const router = useRouter();
  const activeInstitutions = useMemo(() => institutions.filter((item) => item.status === "active"), [institutions]);
  const [institutionId, setInstitutionId] = useState(activeInstitutions[0]?.id ?? institutions[0]?.id ?? "");
  const [administrators, setAdministrators] = useState<Administrator[]>([]);
  const [invitationTrail, setInvitationTrail] = useState<Record<string, InvitationTrail>>({});
  const [invitationHistory, setInvitationHistory] = useState<InvitationAudit[]>([]);
  const [historyFilter, setHistoryFilter] = useState<"all" | "invite" | "approve">("all");
  const [historyOutcome, setHistoryOutcome] = useState("all");
  const [historySearch, setHistorySearch] = useState("");
  const [historyActorUserId, setHistoryActorUserId] = useState("");
  const [historyCursors, setHistoryCursors] = useState<{ invite: InvitationAudit | null; approve: InvitationAudit | null }>({ invite: null, approve: null });
  const [historyHasMore, setHistoryHasMore] = useState({ invite: false, approve: false });
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historySearching, setHistorySearching] = useState(false);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [auditDetails, setAuditDetails] = useState<Record<string, AuditEventDetail>>({});
  const [auditDetailLoading, setAuditDetailLoading] = useState<Record<string, boolean>>({});
  const auditDetailRequests = useRef<Record<string, Promise<void> | undefined>>({});
  const [expandedTraceAuditId, setExpandedTraceAuditId] = useState<string | null>(null);
  const [auditDetailErrors, setAuditDetailErrors] = useState<Record<string, string>>({});
  const [adminTraceId, setAdminTraceId] = useState<string | null>(null);
  const [csvPreviewAdminId, setCsvPreviewAdminId] = useState<string | null>(null);
  const [traceCsvColumnsByAdmin, setTraceCsvColumnsByAdmin] = useState<Record<string, TraceCsvColumnKey[]>>({});
  const selectedTraceCsvColumns = adminTraceId ? (traceCsvColumnsByAdmin[adminTraceId] ?? traceCsvColumnsDefault) : traceCsvColumnsDefault;
  const setSelectedTraceCsvColumns = (update: TraceCsvColumnKey[] | ((current: TraceCsvColumnKey[]) => TraceCsvColumnKey[])) => {
    if (!adminTraceId) return;
    setTraceCsvColumnsByAdmin((current) => {
      const previous = current[adminTraceId] ?? traceCsvColumnsDefault;
      const selected = typeof update === "function" ? update(previous) : update;
      return { ...current, [adminTraceId]: selected };
    });
  };
  const [traceActionFilter, setTraceActionFilter] = useState<"all" | "invite" | "approve">("all");
  const [traceOutcomeFilter, setTraceOutcomeFilter] = useState<"all" | "success" | "rejected" | "started" | "failed">("all");
  const [traceFiltersDirty, setTraceFiltersDirty] = useState(false);
  const [adminTraces, setAdminTraces] = useState<Record<string, AdminTraceState>>({});
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteReason, setInviteReason] = useState("");
  const [identitySearch, setIdentitySearch] = useState("");
  const [identityStatus, setIdentityStatus] = useState<"all" | "invited" | "active" | "suspended" | "ended">("all");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const selectedInstitution = institutions.find((item) => item.id === institutionId) ?? null;
  const normalizedIdentitySearch = identitySearch.trim().toLocaleLowerCase("es-AR");
  const visibleAdministrators = administrators.filter((admin) => {
    const matchesStatus = identityStatus === "all" || admin.status === identityStatus;
    const searchable = [admin.display_name, admin.email, admin.user_id, admin.membership_id]
      .filter(Boolean).join(" ").toLocaleLowerCase("es-AR");
    return matchesStatus && (!normalizedIdentitySearch || searchable.includes(normalizedIdentitySearch));
  });
  const identityCounts = administrators.reduce((counts, admin) => {
    counts.total += 1;
    if (admin.status === "invited") counts.invited += 1;
    else if (admin.status === "active") counts.active += 1;
    else if (admin.status === "suspended") counts.suspended += 1;
    else counts.other += 1;
    return counts;
  }, { total: 0, invited: 0, active: 0, suspended: 0, other: 0 });

  function exportLoadedAdministrators() {
    if (!visibleAdministrators.length) return;
    const headers = ["membership_id", "user_id", "email", "display_name", "status", "assigned_at", "updated_at"];
    const cell = (value: unknown) => '"' + String(value ?? "").replace(/"/g, '""') + '"';
    const rows = [headers, ...visibleAdministrators.map((admin) => headers.map((key) => admin[key as keyof Administrator] ?? ""))];
    const csv = "\\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\\r\\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "identidades-administradores-institucionales-cargadas.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  async function loadAdministrators() {
    if (!institutionId) {
      setAdministrators([]);
      setInvitationTrail({});
      setInvitationHistory([]);
      setHistoryCursors({ invite: null, approve: null });
      setHistoryHasMore({ invite: false, approve: false });
      return;
    }
    setLoading(true);
    setAdminTraceId(null);
    setExpandedTraceAuditId(null);
    setExpandedAuditId(null);
    setAdminTraces({});
    setMessage("");
    try {
      const [adminsResponse, invitedResponse, approvedResponse] = await Promise.all([
        fetch(`/api/platform/institutions/${institutionId}/administrators`, { cache: "no-store" }),
        fetch(`/api/platform/audit?limit=50&institutionId=${institutionId}&action=platform.institution.admin.invite`, { cache: "no-store" }),
        fetch(`/api/platform/audit?limit=50&institutionId=${institutionId}&action=platform.institution.admin.approve`, { cache: "no-store" }),
      ]);
      const [adminsData, invitedData, approvedData] = await Promise.all([
        adminsResponse.json().catch(() => ({})), invitedResponse.json().catch(() => ({})), approvedResponse.json().catch(() => ({})),
      ]);
      if (!adminsResponse.ok) throw new Error(typeof adminsData.error === "string" ? adminsData.error : "No se pudo cargar el registro de administradores.");
      setAdministrators(Array.isArray(adminsData.administrators) ? adminsData.administrators : []);
      const historyEvents = [
        ...(invitedResponse.ok && Array.isArray(invitedData.events) ? invitedData.events as InvitationAudit[] : []),
        ...(approvedResponse.ok && Array.isArray(approvedData.events) ? approvedData.events as InvitationAudit[] : []),
      ];
      const uniqueHistory = Array.from(new Map(historyEvents.map((event) => [event.id, event])).values())
        .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
      setInvitationHistory(uniqueHistory);
      const inviteEvents = invitedResponse.ok && Array.isArray(invitedData.events) ? invitedData.events as InvitationAudit[] : [];
      const approveEvents = approvedResponse.ok && Array.isArray(approvedData.events) ? approvedData.events as InvitationAudit[] : [];
      setHistoryCursors({ invite: inviteEvents.at(-1) ?? null, approve: approveEvents.at(-1) ?? null });
      setHistoryHasMore({ invite: inviteEvents.length === 50, approve: approveEvents.length === 50 });
      const trail: Record<string, InvitationTrail> = {};
      if (invitedResponse.ok && Array.isArray(invitedData.events)) for (const event of invitedData.events as InvitationAudit[]) {
        if (event.target_id && event.outcome === "success") trail[event.target_id] = { ...trail[event.target_id], invited: event };
      }
      if (approvedResponse.ok && Array.isArray(approvedData.events)) for (const event of approvedData.events as InvitationAudit[]) {
        if (event.target_id && event.outcome === "success") trail[event.target_id] = { ...trail[event.target_id], approved: event };
      }
      setInvitationTrail(trail);
      if (!invitedResponse.ok || !approvedResponse.ok) setMessage("Administradores cargados. La bitácora de invitaciones no está disponible en este momento.");
    } catch (error) {
      setAdministrators([]);
      setInvitationHistory([]);
      setInvitationTrail({});
      setHistoryCursors({ invite: null, approve: null });
      setHistoryHasMore({ invite: false, approve: false });
      setMessage(error instanceof Error ? error.message : "Error al consultar administradores.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!institutionId) { setAdministrators([]); setInvitationTrail({}); setInvitationHistory([]); setHistoryCursors({ invite: null, approve: null }); setHistoryHasMore({ invite: false, approve: false }); return; }
    void loadAdministrators();
  }, [institutionId]);

  async function ensureAuditDetail(eventId: string) {
    if (auditDetails[eventId]) return;
    if (auditDetailRequests.current[eventId]) return auditDetailRequests.current[eventId];
    setAuditDetailLoading((current) => ({ ...current, [eventId]: true }));
    setAuditDetailErrors((current) => { const next = { ...current }; delete next[eventId]; return next; });
    const request = (async () => {
      try {
        const response = await fetch(`/api/platform/audit/${encodeURIComponent(eventId)}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el detalle del evento.");
        if (!data.event || typeof data.event !== "object" || Array.isArray(data.event)) throw new Error("El endpoint no devolvió un detalle de evento con formato reconocible.");
        setAuditDetails((current) => ({ ...current, [eventId]: data.event as AuditEventDetail }));
      } catch (error) {
        setAuditDetailErrors((current) => ({ ...current, [eventId]: error instanceof Error ? error.message : "Error al consultar el detalle." }));
      } finally {
        setAuditDetailLoading((current) => ({ ...current, [eventId]: false }));
        delete auditDetailRequests.current[eventId];
      }
    })();
    auditDetailRequests.current[eventId] = request;
    return request;
  }

  async function toggleAuditDetail(eventId: string) {
    if (expandedAuditId === eventId) { setExpandedAuditId(null); return; }
    setExpandedAuditId(eventId);
    await ensureAuditDetail(eventId);
  }

  async function toggleTraceAuditDetail(eventId: string) {
    if (expandedTraceAuditId === eventId) { setExpandedTraceAuditId(null); return; }
    setExpandedTraceAuditId(eventId);
    await ensureAuditDetail(eventId);
  }

  function renderAuditDetail(eventId: string) {
    const detail = auditDetails[eventId];
    const fields: Array<[string, string | null]> = detail ? [
      ["ID del evento", detail.id], ["Fecha y hora", detail.occurred_at],
      ["Usuario actor", detail.actor_user_id], ["Acción", detail.action],
      ["Tipo de destino", detail.target_type], ["ID de destino", detail.target_id],
      ["Institución", detail.institution_id], ["Motivo", detail.reason],
      ["ID de solicitud", detail.request_id], ["Resultado", detail.outcome],
    ] : [];
    return (
      <div className="mt-3 rounded-lg border border-white/10 bg-slate-950/60 p-3">
        {auditDetailLoading[eventId] ? <p className="text-slate-400">Consultando detalle…</p>
          : auditDetailErrors[eventId] ? <p role="alert" className="text-rose-200">{auditDetailErrors[eventId]}</p>
          : detail ? (
            <dl className="grid gap-2 sm:grid-cols-2">
              {fields.map(([label, value]) => <div key={label} className="min-w-0 rounded-md border border-white/[0.06] p-2"><dt className="font-semibold text-slate-300">{label}</dt><dd className="mt-1 break-all whitespace-pre-wrap text-slate-400">{value ?? "No informado"}</dd></div>)}
              <div className="min-w-0 rounded-md border border-white/[0.06] p-2 sm:col-span-2"><dt className="font-semibold text-slate-300">Metadata redactada</dt><dd className="mt-1 overflow-x-auto whitespace-pre-wrap break-all text-slate-400">{detail.metadata_redacted === null ? "null" : JSON.stringify(detail.metadata_redacted, null, 2)}</dd></div>
            </dl>
          ) : null}
      </div>
    );
  }

  async function searchInvitationHistory() {
    if (!institutionId || historySearching || historyLoadingMore) return;
    const searchValue = historySearch.trim();
    const actorValue = historyActorUserId.trim();
    if (searchValue.length > 120) {
      setMessage("La búsqueda admite hasta 120 caracteres.");
      return;
    }
    if (actorValue && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actorValue)) {
      setMessage("El identificador del actor debe ser un UUID válido.");
      return;
    }
    setHistorySearching(true);
    setMessage("");
    try {
      const auditUrl = (action: string) => {
        const params = new URLSearchParams({ limit: "50", institutionId, action });
        if (searchValue) params.set("search", searchValue);
        if (actorValue) params.set("actorUserId", actorValue);
        return `/api/platform/audit?${params.toString()}`;
      };
      const [inviteResponse, approveResponse] = await Promise.all([
        fetch(auditUrl("platform.institution.admin.invite"), { cache: "no-store" }),
        fetch(auditUrl("platform.institution.admin.approve"), { cache: "no-store" }),
      ]);
      const [inviteData, approveData] = await Promise.all([
        inviteResponse.json().catch(() => ({})), approveResponse.json().catch(() => ({})),
      ]);
      if (!inviteResponse.ok || !approveResponse.ok) {
        const failed = !inviteResponse.ok ? inviteData : approveData;
        throw new Error(typeof failed.error === "string" ? failed.error : "No se pudo buscar en el historial.");
      }
      const inviteEvents = Array.isArray(inviteData.events) ? inviteData.events as InvitationAudit[] : [];
      const approveEvents = Array.isArray(approveData.events) ? approveData.events as InvitationAudit[] : [];
      const merged = new Map([...inviteEvents, ...approveEvents].map((event) => [event.id, event]));
      setInvitationHistory(Array.from(merged.values()).sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime()));
      setHistoryCursors({ invite: inviteEvents.at(-1) ?? null, approve: approveEvents.at(-1) ?? null });
      setHistoryHasMore({ invite: inviteEvents.length === 50, approve: approveEvents.length === 50 });
      setExpandedAuditId(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo buscar en el historial.");
    } finally {
      setHistorySearching(false);
    }
  }

  async function loadMoreInvitationHistory() {
    if (!institutionId || historyLoadingMore || historySearching || (!historyHasMore.invite && !historyHasMore.approve)) return;
    setHistoryLoadingMore(true);
    try {
      const feeds = (["invite", "approve"] as const).filter((kind) => historyHasMore[kind]);
      const responses = await Promise.all(feeds.map(async (kind) => {
        const cursor = historyCursors[kind];
        const params = new URLSearchParams({
          limit: "50",
          institutionId,
          action: kind === "invite" ? "platform.institution.admin.invite" : "platform.institution.admin.approve",
        });
        const searchValue = historySearch.trim();
        const actorValue = historyActorUserId.trim();
        if (searchValue) params.set("search", searchValue);
        if (actorValue) params.set("actorUserId", actorValue);
        if (cursor) {
          params.set("before", cursor.occurred_at);
          params.set("beforeId", cursor.id);
        }
        const response = await fetch(`/api/platform/audit?${params.toString()}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo ampliar el historial.");
        return { kind, events: Array.isArray(data.events) ? data.events as InvitationAudit[] : [] };
      }));
      const nextCursors = { ...historyCursors };
      const nextHasMore = { ...historyHasMore };
      const incoming: InvitationAudit[] = [];
      for (const feed of responses) {
        incoming.push(...feed.events);
        nextCursors[feed.kind] = feed.events.at(-1) ?? nextCursors[feed.kind];
        nextHasMore[feed.kind] = feed.events.length === 50;
      }
      setInvitationHistory((current) => {
        const merged = new Map(current.map((event) => [event.id, event]));
        for (const event of incoming) merged.set(event.id, event);
        return Array.from(merged.values()).sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
      });
      setHistoryCursors(nextCursors);
      setHistoryHasMore(nextHasMore);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo ampliar el historial.");
    } finally {
      setHistoryLoadingMore(false);
    }
  }

  async function loadAdministratorTrace(admin: Administrator, append = false, reset = false) {
    if (!institutionId) return;
    const membershipId = admin.membership_id;
    const existing = reset ? undefined : adminTraces[membershipId];
    if (existing?.loading) return;
    const emptyCursors: AdminTraceState["cursors"] = {
      membershipInvite: null, membershipApprove: null, actorInvite: null, actorApprove: null,
    };
    const emptyMore: AdminTraceState["hasMore"] = {
      membershipInvite: traceActionFilter !== "approve",
      membershipApprove: traceActionFilter !== "invite",
      actorInvite: traceActionFilter !== "approve",
      actorApprove: traceActionFilter !== "invite",
    };
    setAdminTraces((current) => ({
      ...current,
      [membershipId]: {
        events: append ? (existing?.events ?? []) : [],
        cursors: append ? (existing?.cursors ?? emptyCursors) : emptyCursors,
        hasMore: append ? (existing?.hasMore ?? emptyMore) : emptyMore,
        loading: true,
        error: "",
      },
    }));
    try {
      const allowedFeeds: AdminTraceFeed[] = (["membershipInvite", "membershipApprove", "actorInvite", "actorApprove"] as AdminTraceFeed[])
        .filter((feed) => traceActionFilter === "all" || (traceActionFilter === "invite" ? feed.endsWith("Invite") : feed.endsWith("Approve")));
      const feeds: AdminTraceFeed[] = append ? allowedFeeds.filter((feed) => existing?.hasMore[feed]) : allowedFeeds;
      const results = await Promise.all(feeds.map(async (feed) => {
        const isInvite = feed.endsWith("Invite");
        const isMembership = feed.startsWith("membership");
        const params = new URLSearchParams({
          limit: "50",
          institutionId,
          action: isInvite ? "platform.institution.admin.invite" : "platform.institution.admin.approve",
        });
        if (isMembership) params.set("search", membershipId);
        else params.set("actorUserId", admin.user_id);
        if (traceOutcomeFilter !== "all") params.set("outcome", traceOutcomeFilter);
        const cursor = append ? existing?.cursors[feed] : null;
        if (cursor) {
          params.set("before", cursor.occurred_at);
          params.set("beforeId", cursor.id);
        }
        const response = await fetch(`/api/platform/audit?${params.toString()}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cargar la trazabilidad del administrador.");
        const events = Array.isArray(data.events) ? data.events as InvitationAudit[] : [];
        return { feed, events };
      }));
      setAdminTraces((current) => {
        const previous = current[membershipId];
        const nextCursors = { ...(previous?.cursors ?? emptyCursors) };
        const nextHasMore = { ...(previous?.hasMore ?? emptyMore) };
        const combined = new Map((append ? previous?.events ?? [] : []).map((event) => [event.id, event]));
        for (const result of results) {
          const exactEvents = result.events.filter((event) =>
            (event.target_id === membershipId) || (event.actor_user_id === admin.user_id)
          );
          for (const event of exactEvents) combined.set(event.id, event);
          nextCursors[result.feed] = result.events.at(-1) ?? nextCursors[result.feed];
          nextHasMore[result.feed] = result.events.length === 50;
        }
        return {
          ...current,
          [membershipId]: {
            events: Array.from(combined.values()).sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime()),
            cursors: nextCursors,
            hasMore: nextHasMore,
            loading: false,
            error: "",
          },
        };
      });
    } catch (error) {
      setAdminTraces((current) => ({
        ...current,
        [membershipId]: {
          events: append ? (current[membershipId]?.events ?? []) : [],
          cursors: current[membershipId]?.cursors ?? emptyCursors,
          hasMore: current[membershipId]?.hasMore ?? emptyMore,
          loading: false,
          error: error instanceof Error ? error.message : "No se pudo cargar la trazabilidad.",
        },
      }));
    }
  }

  async function toggleAdministratorTrace(admin: Administrator) {
    if (adminTraceId === admin.membership_id) {
      setAdminTraceId(null);
      setExpandedTraceAuditId(null);
      return;
    }
    setAdminTraceId(admin.membership_id);
    setExpandedTraceAuditId(null);
    const refreshForCurrentFilters = traceFiltersDirty;
    setTraceFiltersDirty(false);
    if (!adminTraces[admin.membership_id] || refreshForCurrentFilters) {
      await loadAdministratorTrace(admin, false, refreshForCurrentFilters);
    }
  }

  async function assignAdministrator(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedInstitution || selectedInstitution.status !== "active") {
      setMessage("Solo se pueden asignar administradores a instituciones activas.");
      return;
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId.trim())) {
      setMessage("Ingresá un UUID válido de un usuario que ya exista en Supabase Auth.");
      return;
    }
    if (!reasonRequired(reason)) {
      setMessage("El motivo debe contener al menos 12 caracteres.");
      return;
    }
    setBusy("assign");
    setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ userId: userId.trim(), reason: reason.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo asignar el administrador.");
      setUserId("");
      setReason("");
      setMessage("Administrador institucional asignado y registrado en auditoría.");
      await loadAdministrators();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al asignar administrador.");
    } finally {
      setBusy("");
    }
  }

  async function inviteAdministrator(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedInstitution || selectedInstitution.status !== "active") {
      setMessage("Solo se pueden invitar administradores a instituciones activas.");
      return;
    }
    if (!reasonRequired(inviteReason)) {
      setMessage("El motivo de la invitación debe contener al menos 12 caracteres.");
      return;
    }
    setBusy("invite"); setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          email: inviteEmail.trim().toLowerCase(),
          firstName: inviteFirstName.trim(),
          lastName: inviteLastName.trim(),
          reason: inviteReason.trim(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo enviar la invitación.");
      setInviteEmail(""); setInviteFirstName(""); setInviteLastName(""); setInviteReason("");
      setMessage(typeof data.message === "string" ? data.message : "Invitación enviada y pendiente de aprobación.");
      await loadAdministrators();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al invitar administrador.");
    } finally { setBusy(""); }
  }

  async function editAdministrator(admin: Administrator) {
    const displayName = window.prompt("Nombre visible para esta institución:", admin.display_name || "");
    if (displayName === null) return;
    const reasonText = window.prompt("Motivo de la edición (mínimo 12 caracteres):");
    if (!reasonText || !reasonRequired(reasonText)) {
      setMessage("La edición requiere un motivo de al menos 12 caracteres.");
      return;
    }
    setBusy(admin.membership_id); setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators/${admin.membership_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ displayName: displayName.trim(), expectedUpdatedAt: admin.updated_at, reason: reasonText.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo editar el administrador.");
      setMessage("Nombre institucional actualizado y registrado en auditoría.");
      await loadAdministrators(); router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al editar administrador.");
    } finally { setBusy(""); }
  }

  async function setAdministratorStatus(admin: Administrator, status: "active" | "suspended") {
    const actionLabel = status === "suspended" ? "suspender" : "reactivar";
    if (!window.confirm(`¿Querés ${actionLabel} a ${admin.email || admin.user_id} en esta institución?`)) return;
    const reasonText = window.prompt(`Motivo para ${actionLabel} (mínimo 12 caracteres):`);
    if (!reasonText || !reasonRequired(reasonText)) {
      setMessage("La operación requiere un motivo de al menos 12 caracteres.");
      return;
    }
    setBusy(admin.membership_id); setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators/${admin.membership_id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ status, expectedUpdatedAt: admin.updated_at, reason: reasonText.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cambiar el estado.");
      setMessage(status === "suspended" ? "Administrador suspendido en esta institución." : "Administrador reactivado en esta institución.");
      await loadAdministrators(); router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al cambiar el estado.");
    } finally { setBusy(""); }
  }

  async function revokeAdministrator(admin: Administrator) {
    if (!window.confirm(`¿Revocar el acceso de ${admin.email || admin.user_id} a esta institución? Esta acción queda auditada.`)) return;
    const reasonText = window.prompt("Motivo de la revocación (mínimo 12 caracteres):");
    if (!reasonText || !reasonRequired(reasonText)) {
      setMessage("La revocación requiere un motivo de al menos 12 caracteres.");
      return;
    }
    setBusy(admin.membership_id);
    setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators/${admin.membership_id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ reason: reasonText.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo revocar el administrador.");
      setMessage("Acceso institucional revocado y registrado en auditoría.");
      await loadAdministrators();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al revocar administrador.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section id="platform-institution-admins" className="space-y-4 rounded-2xl border border-violet-200/15 bg-violet-950/15 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold tracking-[0.16em] text-violet-200">GESTIÓN DE RESPONSABLES</p>
          <h3 className="mt-1 text-lg font-bold text-white">Administradores institucionales</h3>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">Asigná o revocá responsables por institución. Cada operación requiere un motivo y queda auditada; también podés invitar por correo; la habilitación requiere aprobación institucional.</p>
        </div>
        <button type="button" onClick={() => void loadAdministrators()} disabled={!institutionId || loading || !!busy} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">
          <RefreshCw size={14} className={loading ? "animate-spin" : ""}/> Actualizar
        </button>
      </div>

      {institutions.length === 0 ? (
        <p className="rounded-xl border border-white/10 bg-slate-950/40 p-4 text-sm text-slate-400">Todavía no hay instituciones registradas.</p>
      ) : (
        <>
          <label className="block max-w-xl space-y-1.5">
            <span className="text-xs font-semibold text-slate-300">Institución</span>
            <select aria-label="Institución" value={institutionId} onChange={(event) => setInstitutionId(event.target.value)} className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white">
              {institutions.map((item) => <option key={item.id} value={item.id}>{item.display_name} · {item.status}</option>)}
            </select>
          </label>

          <form onSubmit={assignAdministrator} className="grid gap-2 rounded-xl border border-white/10 bg-slate-950/40 p-4 md:grid-cols-[1fr_1fr_auto]">
            <input value={userId} onChange={(event) => setUserId(event.target.value)} placeholder="UUID del usuario existente en Supabase Auth" aria-label="UUID del usuario" className="min-w-0 rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600" required/>
            <input value={reason} onChange={(event) => setReason(event.target.value)} minLength={12} maxLength={1000} placeholder="Motivo de asignación (mínimo 12 caracteres)" aria-label="Motivo de asignación" className="min-w-0 rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600" required/>
            <button type="submit" disabled={!!busy || !selectedInstitution || selectedInstitution.status !== "active"} className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-300 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50">
              <UserPlus size={15}/>{busy === "assign" ? "Asignando…" : "Asignar"}
            </button>
            {selectedInstitution?.status !== "active" && <p className="text-xs text-amber-200 md:col-span-3">La institución seleccionada no está activa; la asignación está deshabilitada.</p>}
          </form>

          <form onSubmit={inviteAdministrator} className="grid gap-2 rounded-xl border border-cyan-200/15 bg-cyan-950/15 p-4 md:grid-cols-2">
            <div className="md:col-span-2"><p className="text-xs font-bold text-cyan-100">Invitar nuevo administrador por correo</p><p className="mt-1 text-[11px] text-slate-400">Se crea la cuenta Auth y una membresía pendiente. El administrador del colegio debe aprobar el acceso.</p></div>
            <input type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="Correo electrónico" aria-label="Correo del nuevo administrador" maxLength={254} required className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600"/>
            <input value={inviteFirstName} onChange={(event) => setInviteFirstName(event.target.value)} placeholder="Nombre" aria-label="Nombre del administrador" minLength={2} maxLength={80} required className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600"/>
            <input value={inviteLastName} onChange={(event) => setInviteLastName(event.target.value)} placeholder="Apellido" aria-label="Apellido del administrador" minLength={2} maxLength={80} required className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600"/>
            <input value={inviteReason} onChange={(event) => setInviteReason(event.target.value)} placeholder="Motivo de la invitación (mínimo 12 caracteres)" aria-label="Motivo de la invitación" minLength={12} maxLength={1000} required className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600 md:col-span-2"/>
            <div className="md:col-span-2"><button type="submit" disabled={!!busy || !selectedInstitution || selectedInstitution.status !== "active"} className="inline-flex items-center gap-2 rounded-lg bg-cyan-300 px-4 py-2.5 text-sm font-bold text-slate-950 disabled:opacity-50"><UserPlus size={15}/>{busy === "invite" ? "Enviando invitación…" : "Enviar invitación"}</button></div>
          </form>

          {message && <p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] px-3 py-2 text-sm text-cyan-100">{message}</p>}

          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            {[
              ["Total cargados", identityCounts.total],
              ["Pendientes", identityCounts.invited],
              ["Activos", identityCounts.active],
              ["Suspendidos", identityCounts.suspended],
              ["Otros estados", identityCounts.other],
            ].map(([label, value]) => <article key={label} className="rounded-xl border border-white/10 bg-slate-950/40 p-3"><p className="text-[10px] uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 text-xl font-bold text-white">{value}</p></article>)}
          </div>
          <div className="overflow-hidden rounded-xl border border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white/[0.04] px-4 py-3">
              <div><span className="inline-flex items-center gap-2 text-sm font-semibold text-white"><Users size={16}/> Identidades administradoras de la institución</span><p className="mt-1 text-[11px] text-slate-500">Consulta limitada a las membresías con perfil institution_admin devueltas por el contrato global.</p></div>
              <span className="text-xs text-slate-400">{visibleAdministrators.length} visibles · {administrators.length} cargadas</span>
            </div>
            <div className="flex flex-wrap items-end gap-2 border-b border-white/10 p-3">
              <label className="min-w-[220px] flex-1 space-y-1 text-xs text-slate-300"><span>Buscar identidad</span><div className="flex items-center gap-2 rounded-lg border border-white/10 bg-slate-950 px-3"><Search size={14} className="text-slate-500"/><input value={identitySearch} onChange={(event) => setIdentitySearch(event.target.value)} maxLength={160} placeholder="Nombre, correo, UUID o membresía" className="w-full bg-transparent py-2 text-sm text-white outline-none placeholder:text-slate-600"/></div></label>
              <label className="space-y-1 text-xs text-slate-300"><span>Estado de membresía</span><select value={identityStatus} onChange={(event) => setIdentityStatus(event.target.value as typeof identityStatus)} className="block rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white"><option value="all">Todos</option><option value="invited">Pendiente</option><option value="active">Activo</option><option value="suspended">Suspendido</option><option value="ended">Finalizado</option></select></label>
              <button type="button" onClick={exportLoadedAdministrators} disabled={visibleAdministrators.length === 0} className="inline-flex items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50"><Download size={14}/> Exportar CSV visible</button>
            </div>
            {loading ? <p className="p-5 text-sm text-slate-400">Cargando administradores…</p> : administrators.length === 0 ? <p className="p-5 text-sm text-slate-400">No hay administradores asignados a esta institución.</p> : visibleAdministrators.length === 0 ? <p className="p-5 text-sm text-slate-400">Ninguna identidad cargada coincide con los filtros seleccionados.</p> : (
              <div className="divide-y divide-white/[0.07]">
                {visibleAdministrators.map((admin) => (
                  <div key={admin.membership_id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">{admin.display_name || admin.email || "Usuario sin nombre"}</p>
                      <p className="mt-1 break-all text-xs text-slate-400">{admin.email || "Correo no disponible"} · {admin.status === "active" ? "Activo" : admin.status === "invited" ? "Pendiente de aprobación" : admin.status === "suspended" ? "Suspendido" : "Inactivo"}</p>
                      <p className="mt-1 font-mono text-[10px] text-slate-600">{admin.user_id} · versión {new Date(admin.updated_at).toLocaleString("es-AR")}</p>
                      {admin.status === "invited" && <div className="mt-2 rounded-lg border border-amber-200/10 bg-amber-200/[0.04] px-3 py-2 text-[11px] leading-5 text-slate-300">
                        <p>Registro de invitación: {dateLabel(invitationTrail[admin.membership_id]?.invited?.occurred_at)}</p>
                        <p>Registró: {invitationTrail[admin.membership_id]?.invited?.actor_user_id ?? "No consta en la bitácora consultada"}</p>
                        <p>La aprobación corresponde a un administrador activo de esta misma institución.</p>
                      </div>}
                      {admin.status === "active" && invitationTrail[admin.membership_id]?.approved && <div className="mt-2 rounded-lg border border-emerald-200/10 bg-emerald-200/[0.04] px-3 py-2 text-[11px] leading-5 text-slate-300">
                        <p>Aprobación registrada: {dateLabel(invitationTrail[admin.membership_id]?.approved?.occurred_at)}</p>
                        <p>Aprobó: {invitationTrail[admin.membership_id]?.approved?.actor_user_id ?? "No informado"}</p>
                      </div>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => void toggleAdministratorTrace(admin)} aria-expanded={adminTraceId === admin.membership_id} className="rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100">
                        {adminTraceId === admin.membership_id ? "Cerrar trazabilidad" : "Ver trazabilidad"}
                      </button>
                      {admin.status === "active" ? <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-200"><ShieldCheck size={12}/> Activo</span> : admin.status === "invited" ? <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/20 bg-amber-300/10 px-2.5 py-1 text-[10px] font-semibold text-amber-200">Pendiente de aprobación institucional</span> : <span className="text-xs text-slate-500">{admin.status === "suspended" ? "Suspendido" : "Inactivo"}</span>}
                      {["active","suspended"].includes(admin.status) && <button type="button" onClick={() => void editAdministrator(admin)} disabled={!!busy} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">Editar</button>}
                      {admin.status === "active" && <button type="button" onClick={() => void setAdministratorStatus(admin,"suspended")} disabled={!!busy} className="rounded-lg border border-amber-300/20 px-3 py-2 text-xs text-amber-100 disabled:opacity-50">Suspender</button>}
                      {admin.status === "suspended" && <button type="button" onClick={() => void setAdministratorStatus(admin,"active")} disabled={!!busy} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs text-emerald-100 disabled:opacity-50">Reactivar</button>}
                      {admin.status === "active" && <button type="button" onClick={() => void revokeAdministrator(admin)} disabled={!!busy} className="inline-flex items-center gap-1 rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50"><UserRoundX size={14}/>{busy === admin.membership_id ? "Revocando…" : "Revocar"}</button>}
                    </div>
                    {adminTraceId === admin.membership_id && (
                      <div className="mt-3 w-full rounded-lg border border-cyan-200/15 bg-slate-950/50 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-cyan-100">Trazabilidad de {admin.display_name || admin.email || admin.user_id}</p>
                          <span className="text-[10px] text-slate-500">Membresía y actor · solo eventos de invitación y aprobación</span>
                        </div>
                        <div className="mt-3 flex flex-wrap items-end gap-2">
                          <label className="space-y-1 text-[11px] text-slate-300">
                            <span>Acción</span>
                            <select aria-label="Filtrar acción de trazabilidad" value={traceActionFilter} onChange={(event) => { setTraceActionFilter(event.target.value as "all" | "invite" | "approve"); setTraceFiltersDirty(true); }} className="block rounded-lg border border-white/10 bg-slate-950 px-2 py-1.5 text-white">
                              <option value="all">Todas</option>
                              <option value="invite">Invitaciones</option>
                              <option value="approve">Aprobaciones</option>
                            </select>
                          </label>
                          <label className="space-y-1 text-[11px] text-slate-300">
                            <span>Resultado</span>
                            <select aria-label="Filtrar resultado de trazabilidad" value={traceOutcomeFilter} onChange={(event) => { setTraceOutcomeFilter(event.target.value as "all" | "success" | "rejected" | "started" | "failed"); setTraceFiltersDirty(true); }} className="block rounded-lg border border-white/10 bg-slate-950 px-2 py-1.5 text-white">
                              <option value="all">Todos</option>
                              <option value="success">Correcto</option>
                              <option value="rejected">Rechazado</option>
                              <option value="started">Iniciado</option>
                              <option value="failed">Fallido</option>
                            </select>
                          </label>
                          <button type="button" onClick={() => { setTraceFiltersDirty(false); void loadAdministratorTrace(admin, false, true); }} disabled={!!adminTraces[admin.membership_id]?.loading} className="rounded-lg border border-cyan-200/20 px-3 py-1.5 text-[11px] font-semibold text-cyan-100 disabled:opacity-50">Aplicar filtros</button>
                        </div>
                        {(() => {
                          const trace = adminTraces[admin.membership_id];
                          if (!trace) return null;
                          const hasMorePages = Object.values(trace.hasMore).some(Boolean);
                          if (trace.loading) return (
                            <div role="status" className="mt-3 flex items-center gap-2 rounded-lg border border-cyan-200/20 bg-cyan-200/[0.05] px-3 py-2 text-[11px] text-cyan-100">
                              <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-300" />
                              Cargando trazabilidad{trace.events.length > 0 ? " y actualizando eventos" : "…"}
                            </div>
                          );
                          if (trace.error) return (
                            <div role="alert" className="mt-3 rounded-lg border border-rose-200/20 bg-rose-200/[0.05] px-3 py-2 text-[11px] text-rose-200">
                              No se pudo completar la consulta: {trace.error}
                            </div>
                          );
                          if (traceFiltersDirty) return null;
                          return (
                            <div role="status" className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] ${hasMorePages ? "border-amber-200/20 bg-amber-200/[0.05] text-amber-100" : "border-emerald-200/20 bg-emerald-200/[0.05] text-emerald-100"}`}>
                              <span className={`h-2 w-2 rounded-full ${hasMorePages ? "bg-amber-300" : "bg-emerald-300"}`} />
                              {hasMorePages ? "Hay más páginas disponibles para cargar." : "Consulta completa: no hay más páginas disponibles según la respuesta recibida."}
                            </div>
                          );
                        })()}
                        {(() => {
                          const trace = adminTraces[admin.membership_id];
                          if (!trace || trace.loading || trace.error || traceFiltersDirty) return null;
                          const feedStatuses: { key: AdminTraceFeed; group: string; cursor: string; included: boolean }[] = [
                            { key: "membershipInvite", group: "Invitaciones", cursor: "Membresía", included: traceActionFilter !== "approve" },
                            { key: "actorInvite", group: "Invitaciones", cursor: "Actor", included: traceActionFilter !== "approve" },
                            { key: "membershipApprove", group: "Aprobaciones", cursor: "Membresía", included: traceActionFilter !== "invite" },
                            { key: "actorApprove", group: "Aprobaciones", cursor: "Actor", included: traceActionFilter !== "invite" },
                          ];
                          return (
                            <div className="mt-2 rounded-lg border border-white/10 bg-white/[0.02] p-3">
                              <p className="text-[11px] font-semibold text-slate-300">Paginación por grupo y cursor</p>
                              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                {feedStatuses.map((item) => {
                                  const available = trace.hasMore[item.key];
                                  const isInvite = item.key.endsWith("Invite");
                                  const isMembership = item.key.startsWith("membership");
                                  const action = isInvite ? "platform.institution.admin.invite" : "platform.institution.admin.approve";
                                  const uniqueEventIds = new Set(trace.events
                                    .filter((event) => event.action === action && (isMembership
                                      ? event.target_id === admin.membership_id
                                      : event.actor_user_id === admin.user_id))
                                    .map((event) => event.id));
                                  const label = !item.included ? "No consultado por el filtro" : available ? "Más páginas disponibles" : "Sin páginas pendientes";
                                  return (
                                    <div key={item.key} className="flex items-center justify-between gap-2 rounded-md border border-white/[0.06] px-2.5 py-2">
                                      <div className="min-w-0">
                                        <p className="text-[10px] font-semibold text-slate-200">{item.group} · {item.cursor}</p>
                                        <p className="mt-0.5 text-[10px] text-slate-400">{item.included ? `${uniqueEventIds.size} eventos únicos cargados` : "Conteo no disponible para este filtro"}</p>
                                        <p className={`mt-0.5 text-[10px] ${!item.included ? "text-slate-500" : available ? "text-amber-200" : "text-emerald-200"}`}>{label}</p>
                                      </div>
                                      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${!item.included ? "bg-slate-600" : available ? "bg-amber-300" : "bg-emerald-300"}`} />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}
                        {(() => {
                          const trace = adminTraces[admin.membership_id];
                          const events = trace?.events ?? [];
                          if (traceFiltersDirty || trace?.loading || trace?.error || events.length === 0) return null;
                          const summary = events.reduce((counts, event) => {
                            counts.total += 1;
                            if (event.action === "platform.institution.admin.invite") counts.invitations += 1;
                            if (event.action === "platform.institution.admin.approve") counts.approvals += 1;
                            if (event.outcome === "success") counts.success += 1;
                            if (event.outcome === "rejected") counts.rejected += 1;
                            if (event.outcome === "started") counts.started += 1;
                            if (event.outcome === "failed") counts.failed += 1;
                            return counts;
                          }, { total: 0, invitations: 0, approvals: 0, success: 0, rejected: 0, started: 0, failed: 0 });
                          const hasMore = Object.values(trace?.hasMore ?? {}).some(Boolean);
                          return (
                            <div className="mt-3 rounded-lg border border-white/10 bg-white/[0.03] p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs font-semibold text-slate-200">Resumen de eventos cargados</p>
                                <span className="text-[10px] text-slate-500">{summary.total} eventos · filtros aplicados</span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[10px] text-slate-500">La exportación incluye solo estos eventos cargados y los filtros activos.</span>
                                <button type="button" onClick={() => setCsvPreviewAdminId((current) => current === admin.membership_id ? null : admin.membership_id)} aria-expanded={csvPreviewAdminId === admin.membership_id} className="inline-flex items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-1.5 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-200/5">
                                  {csvPreviewAdminId === admin.membership_id ? "Cerrar vista previa" : "Vista previa CSV"}
                                </button>
                              </div>
                              {csvPreviewAdminId === admin.membership_id && (
                                <div className="mt-3 rounded-lg border border-cyan-200/15 bg-slate-950/60 p-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-xs font-semibold text-slate-200">Vista previa de exportación</p>
                                    <span className="text-[10px] text-slate-400">{events.length} filas de datos · {events.length + 1} filas CSV con encabezado</span>
                                  </div>
                                  <p className="mt-1 text-[10px] text-slate-400">{hasMore ? "Exportación parcial: existen más páginas disponibles; solo se incluirán los eventos cargados." : "Se incluirán únicamente los eventos cargados; no representa un total histórico global."}</p>
                                  <div className="mt-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-[11px] font-semibold text-slate-300">Columnas del CSV</p>
                                      <span aria-live="polite" className="rounded-md border border-cyan-200/15 bg-cyan-200/5 px-2 py-1 text-[10px] font-medium text-cyan-100">{selectedTraceCsvColumns.length} de {traceCsvColumnOptions.length} columnas seleccionadas</span>
                                    </div>
                                    <div className="mt-2 flex flex-wrap items-center gap-2">
                                      <button type="button" onClick={() => setSelectedTraceCsvColumns(traceCsvColumnOptions.map((column) => column.key))} className="rounded-md border border-cyan-200/20 px-2 py-1 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-200/5">Seleccionar todas</button>
                                      <button type="button" onClick={() => setSelectedTraceCsvColumns([...traceCsvColumnsDefault])} className="rounded-md border border-white/10 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:bg-white/5">Restablecer selección predeterminada</button>
                                    </div>
                                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                                      {traceCsvColumnOptions.map((column) => (
                                        <label key={column.key} className="inline-flex items-center gap-1.5 text-[10px] text-slate-300">
                                          <input type="checkbox" checked={selectedTraceCsvColumns.includes(column.key)} onChange={(event) => setSelectedTraceCsvColumns((current) => event.target.checked ? [...current, column.key] : current.filter((key) => key !== column.key))} className="accent-cyan-300"/>
                                          {column.label}
                                        </label>
                                      ))}
                                    </div>
                                    {selectedTraceCsvColumns.length === 0 && <p className="mt-2 text-[10px] text-amber-200">Seleccioná al menos una columna para habilitar la descarga.</p>}
                                  </div>
                                  <div className="mt-2 overflow-x-auto">
                                    <table className="w-full min-w-[520px] border-collapse text-left text-[10px]">
                                      <thead><tr className="border-b border-white/10 text-slate-400">
                                        {selectedTraceCsvColumns.map((key) => <th key={key} className="px-2 py-1.5">{traceCsvColumnOptions.find((column) => column.key === key)?.label}</th>)}
                                      </tr></thead>
                                      <tbody>{events.slice(0, 5).map((event) => (
                                        <tr key={event.id} className="border-b border-white/[0.06] text-slate-300">
                                          {selectedTraceCsvColumns.map((key) => <td key={key} className="px-2 py-1.5 break-all">{event[key] ?? ""}</td>)}
                                        </tr>
                                      ))}</tbody>
                                    </table>
                                  </div>
                                  <div className="mt-3 grid gap-2 rounded-md border border-white/[0.06] bg-white/[0.02] p-2 text-[10px] text-slate-400 sm:grid-cols-2">
                                    <p><span className="font-semibold text-slate-300">Filtro de acción:</span> {traceActionFilter === "all" ? "Todas las acciones" : traceActionFilter === "invite" ? "Invitaciones" : "Aprobaciones"}</p>
                                    <p><span className="font-semibold text-slate-300">Filtro de resultado:</span> {traceOutcomeFilter === "all" ? "Todos los resultados" : traceOutcomeFilter === "success" ? "Correcto" : traceOutcomeFilter === "rejected" ? "Rechazado" : traceOutcomeFilter === "started" ? "Iniciado" : "Fallido"}</p>
                                    <p><span className="font-semibold text-slate-300">Alcance de la exportación:</span> {events.length} eventos actualmente cargados; no incluye páginas aún no cargadas.</p>
                                    <p><span className="font-semibold text-slate-300">Muestra visible:</span> {Math.min(events.length, 5)} de {events.length} eventos cargados.</p>
                                    <p className="sm:col-span-2">{hasMore ? "Paginación parcial: hay más páginas disponibles. El CSV incluirá solo los eventos actualmente cargados." : "Sin páginas adicionales informadas: el CSV incluirá solo los eventos actualmente cargados y no representa un total histórico global."}</p>
                                  </div>
                                  <button type="button" onClick={() => exportAdministratorTraceCsv(admin, events, selectedTraceCsvColumns, traceActionFilter, traceOutcomeFilter, hasMore)} disabled={selectedTraceCsvColumns.length === 0} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-1.5 text-[11px] font-semibold text-cyan-100 hover:bg-cyan-200/5 disabled:opacity-50">Descargar CSV</button>
                                </div>
                              )}
                              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                                <div><p className="text-[10px] text-slate-500">Invitaciones</p><p className="text-sm font-semibold text-slate-200">{summary.invitations}</p></div>
                                <div><p className="text-[10px] text-slate-500">Aprobaciones</p><p className="text-sm font-semibold text-slate-200">{summary.approvals}</p></div>
                                <div><p className="text-[10px] text-slate-500">Correctos</p><p className="text-sm font-semibold text-emerald-200">{summary.success}</p></div>
                                <div><p className="text-[10px] text-slate-500">Rechazados</p><p className="text-sm font-semibold text-rose-200">{summary.rejected}</p></div>
                                <div><p className="text-[10px] text-slate-500">Iniciados</p><p className="text-sm font-semibold text-slate-200">{summary.started}</p></div>
                                <div><p className="text-[10px] text-slate-500">Fallidos</p><p className="text-sm font-semibold text-rose-200">{summary.failed}</p></div>
                              </div>
                              <p className="mt-2 text-[10px] text-slate-500">{hasMore ? "Resumen parcial: hay más páginas de eventos disponibles. Cargá más para ampliar el recuento." : "Recuento de los eventos cargados; no representa un total histórico global."}</p>
                            </div>
                          );
                        })()}
                        {adminTraces[admin.membership_id]?.loading ? <p className="mt-3 text-xs text-slate-400">Consultando bitácora…</p>
                          : adminTraces[admin.membership_id]?.error ? <p role="alert" className="mt-3 text-xs text-rose-200">{adminTraces[admin.membership_id].error}</p>
                          : (adminTraces[admin.membership_id]?.events.length ?? 0) === 0 ? <p className="mt-3 text-xs text-slate-400">No se encontraron eventos vinculados a esta membresía o actor en la bitácora consultada.</p>
                          : (
                            <div className="mt-3 divide-y divide-white/[0.07]">
                              {adminTraces[admin.membership_id].events.map((event) => (
                                <div key={event.id} className="py-2 text-xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="font-semibold text-slate-200">{event.action === "platform.institution.admin.invite" ? "Invitación" : "Aprobación"} · {event.outcome}</p>
                                    <span className="text-slate-400">{dateLabel(event.occurred_at)}</span>
                                  </div>
                                  <p className="mt-1 break-all text-[11px] text-slate-500">Evento {event.id} · Membresía {event.target_id || "No informada"} · Actor {event.actor_user_id || "No informado"}</p>
                                  <button type="button" onClick={() => void toggleTraceAuditDetail(event.id)} aria-expanded={expandedTraceAuditId === event.id} className="mt-2 rounded-md border border-cyan-200/20 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-100">{expandedTraceAuditId === event.id ? "Cerrar detalle" : "Ver detalle completo"}</button>
                                  {expandedTraceAuditId === event.id && renderAuditDetail(event.id)}
                                </div>
                              ))}
                            </div>
                          )}
                        {(() => {
                          const trace = adminTraces[admin.membership_id];
                          const hasMore = trace && Object.values(trace.hasMore).some(Boolean);
                          return hasMore ? (
                            <button type="button" onClick={() => void loadAdministratorTrace(admin, true)} disabled={!!trace?.loading || traceFiltersDirty} className="mt-3 rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-50">
                              {trace?.loading ? "Cargando…" : "Cargar más eventos"}
                            </button>
                          ) : null;
                        })()}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white/[0.04] px-4 py-3">
              <div>
                <p className="text-sm font-semibold text-white">Historial de invitaciones y aprobaciones</p>
                <p className="mt-1 text-[11px] text-slate-400">Eventos de auditoría de esta institución; se muestran únicamente registros existentes.</p>
              </div>
              <span className="text-xs text-slate-400">{invitationHistory.length} registros cargados</span>
            </div>
            <div className="flex flex-wrap gap-2 border-b border-white/10 p-3">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                Tipo
                <select aria-label="Filtrar tipo de evento" value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value as "all" | "invite" | "approve")} className="rounded-lg border border-white/10 bg-slate-950 px-2 py-1.5 text-white">
                  <option value="all">Todos</option>
                  <option value="invite">Invitaciones</option>
                  <option value="approve">Aprobaciones</option>
                </select>
              </label>
              <form onSubmit={(event) => { event.preventDefault(); void searchInvitationHistory(); }} className="flex w-full flex-wrap items-end gap-2">
                <label className="min-w-[220px] flex-1 space-y-1 text-xs text-slate-300">
                  <span>Buscar ID de membresía</span>
                  <input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} maxLength={120} placeholder="Coincidencia parcial del identificador" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-white placeholder:text-slate-600"/>
                </label>
                <label className="min-w-[220px] flex-1 space-y-1 text-xs text-slate-300">
                  <span>ID exacto del actor (UUID)</span>
                  <input value={historyActorUserId} onChange={(event) => setHistoryActorUserId(event.target.value)} maxLength={36} placeholder="UUID del usuario que realizó la acción" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-white placeholder:text-slate-600"/>
                </label>
                <button type="submit" disabled={historySearching || historyLoadingMore || loading} className="rounded-lg border border-violet-200/20 px-4 py-2 text-xs font-semibold text-violet-100 disabled:opacity-50">{historySearching ? "Buscando…" : "Buscar"}</button>
              </form>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                Resultado registrado
                <select aria-label="Filtrar resultado" value={historyOutcome} onChange={(event) => setHistoryOutcome(event.target.value)} className="rounded-lg border border-white/10 bg-slate-950 px-2 py-1.5 text-white">
                  <option value="all">Todos</option>
                  <option value="success">Correcto</option>
                  <option value="rejected">Rechazado</option>
                  <option value="started">Iniciado</option>
                  <option value="failed">Fallido</option>
                </select>
              </label>
            </div>
            {(() => {
              const filtered = invitationHistory.filter((event) => {
                const matchesType = historyFilter === "all"
                  || (historyFilter === "invite" && event.action === "platform.institution.admin.invite")
                  || (historyFilter === "approve" && event.action === "platform.institution.admin.approve");
                return matchesType && (historyOutcome === "all" || event.outcome === historyOutcome);
              });
              return filtered.length ? (
                <div className="divide-y divide-white/[0.07]">
                  {filtered.map((event) => (
                    <div key={event.id} className="p-3 text-xs">
                      <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-200">{event.action === "platform.institution.admin.invite" ? "Invitación registrada" : "Aprobación registrada"}</p>
                          <p className="mt-1 break-all text-slate-400">Membresía: {event.target_id || "No informada"} · Actor: {event.actor_user_id || "No informado"}</p>
                          <p className="mt-1 text-[11px] text-slate-500">Evento: {event.id}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                          <div className="text-left sm:text-right">
                            <p className="text-slate-300">{dateLabel(event.occurred_at)}</p>
                            <p className="mt-1 text-slate-400">Resultado: {event.outcome || "No informado"}</p>
                          </div>
                          <button type="button" onClick={() => void toggleAuditDetail(event.id)} aria-expanded={expandedAuditId === event.id} className="rounded-lg border border-violet-200/20 px-3 py-2 text-xs font-semibold text-violet-100">
                            {expandedAuditId === event.id ? "Cerrar detalle" : "Ver detalle"}
                          </button>
                        </div>
                      </div>
                      {expandedAuditId === event.id && renderAuditDetail(event.id)}
                    </div>
                  ))}
                </div>
              ) : <p className="p-4 text-sm text-slate-400">No hay eventos que coincidan con los filtros seleccionados.</p>;
            })()}
            {(historyHasMore.invite || historyHasMore.approve) && (
              <div className="border-t border-white/10 p-3 text-center">
                <button type="button" onClick={() => void loadMoreInvitationHistory()} disabled={historyLoadingMore || historySearching || loading} className="rounded-lg border border-violet-200/20 px-4 py-2 text-xs font-semibold text-violet-100 disabled:opacity-50">
                  {historyLoadingMore ? "Cargando historial…" : "Cargar 50 registros más por tipo"}
                </button>
              </div>
            )}
            {!historyHasMore.invite && !historyHasMore.approve && invitationHistory.length > 0 && (
              <p className="border-t border-white/10 px-3 py-2 text-center text-[11px] text-slate-500">No hay más registros disponibles para los filtros aplicados.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

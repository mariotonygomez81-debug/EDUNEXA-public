"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, ShieldCheck, UserPlus, UserRoundX, Users } from "lucide-react";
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

type Props = { institutions: PlatformInstitution[] };

type AdministratorEditConflict = { original: Administrator; latest: Administrator };

const reasonRequired = (value: string) => value.trim().length >= 12;

export default function PlatformInstitutionAdminsPanel({ institutions }: Props) {
  const router = useRouter();
  const activeInstitutions = useMemo(() => institutions.filter((item) => item.status === "active"), [institutions]);
  const [institutionId, setInstitutionId] = useState(activeInstitutions[0]?.id ?? institutions[0]?.id ?? "");
  const [administrators, setAdministrators] = useState<Administrator[]>([]);
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteReason, setInviteReason] = useState("");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [adminSearch, setAdminSearch] = useState("");
  const [adminStatusFilter, setAdminStatusFilter] = useState("all");
  const [transferFromId, setTransferFromId] = useState("");
  const [transferToUserId, setTransferToUserId] = useState("");
  const [transferReason, setTransferReason] = useState("");
  const [editingAdmin, setEditingAdmin] = useState<Administrator | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editConflict, setEditConflict] = useState<AdministratorEditConflict | null>(null);
  const [editConflictError, setEditConflictError] = useState("");
  const [editConflictLoading, setEditConflictLoading] = useState(false);

  const selectedInstitution = institutions.find((item) => item.id === institutionId) ?? null;

  const visibleAdministrators = useMemo(() => {
    const query = adminSearch.trim().toLocaleLowerCase("es");
    return administrators.filter((admin) => {
      const matchesQuery = !query || [admin.display_name ?? "", admin.email ?? "", admin.user_id, admin.membership_id].some((value) => value.toLocaleLowerCase("es").includes(query));
      return matchesQuery && (adminStatusFilter === "all" || admin.status === adminStatusFilter);
    });
  }, [administrators, adminSearch, adminStatusFilter]);

  const administratorCounts = useMemo(() => ({
    active: administrators.filter((admin) => admin.status === "active").length,
    invited: administrators.filter((admin) => admin.status === "invited").length,
    suspended: administrators.filter((admin) => admin.status === "suspended").length,
    inactive: administrators.filter((admin) => admin.status === "inactive").length,
  }), [administrators]);

  async function loadAdministrators() {
    if (!institutionId) {
      setAdministrators([]);
      return;
    }
    setLoading(true);
    setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo cargar el registro de administradores.");
      setAdministrators(Array.isArray(data.administrators) ? data.administrators : []);
    } catch (error) {
      setAdministrators([]);
      setMessage(error instanceof Error ? error.message : "Error al consultar administradores.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!institutionId) return;

    let cancelled = false;
    async function fetchAdministrators() {
      try {
        const response = await fetch(`/api/platform/institutions/${institutionId}/administrators`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(typeof data.error === "string" ? data.error : "No se pudo cargar el registro de administradores.");
        }
        if (!cancelled) {
          setAdministrators(Array.isArray(data.administrators) ? data.administrators : []);
          setMessage("");
        }
      } catch (error) {
        if (!cancelled) {
          setAdministrators([]);
          setMessage(error instanceof Error ? error.message : "Error al consultar administradores.");
        }
      }
    }

    void fetchAdministrators();
    return () => {
      cancelled = true;
    };
  }, [institutionId]);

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

  async function transferAdministrator(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = administrators.find((admin) => admin.membership_id === transferFromId && admin.status === "active");
    const targetUserId = transferToUserId.trim();
    if (!selectedInstitution || selectedInstitution.status !== "active" || !current) {
      setMessage("Seleccioná una institución activa y un responsable actual que siga activo."); return;
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      setMessage("Ingresá un UUID válido del nuevo responsable en Supabase Auth."); return;
    }
    if (targetUserId.toLowerCase() === current.user_id.toLowerCase()) {
      setMessage("El nuevo responsable debe ser una persona distinta del responsable actual."); return;
    }
    if (!reasonRequired(transferReason)) { setMessage("El motivo debe contener al menos 12 caracteres."); return; }
    const targetLabel = targetUserId;
    if (!window.confirm(`Se asignará primero el acceso a ${targetLabel}. Solo si la asignación se confirma se revocará a ${current.email || current.user_id}. Si la revocación falla, ambos quedarán activos. ¿Continuar?`)) return;
    setBusy("transfer"); setMessage("");
    let assignedMembershipId = "";
    try {
      const assigned = await fetch(`/api/platform/institutions/${institutionId}/administrators`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ userId: targetUserId, reason: transferReason.trim() }),
      });
      const assignedData = await assigned.json().catch(() => ({}));
      if (!assigned.ok) throw new Error(typeof assignedData.error === "string" ? assignedData.error : "No se pudo confirmar la asignación del reemplazante.");
      assignedMembershipId = assignedData.administrator?.membership_id ?? "";
      if (!assignedMembershipId || assignedData.administrator?.user_id?.toLowerCase() !== targetUserId.toLowerCase()) {
        await loadAdministrators();
        setMessage("La respuesta de asignación no permitió identificar al nuevo responsable. No se revocó al anterior; revisá el listado antes de continuar.");
        setBusy("");
        return;
      }
    } catch (error) {
      await loadAdministrators();
      setMessage(`${error instanceof Error ? error.message : "No se pudo confirmar la asignación."} No se intentó revocar al responsable actual.`);
      setBusy("");
      return;
    }
    try {
      const revoked = await fetch(`/api/platform/institutions/${institutionId}/administrators/${current.membership_id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ reason: transferReason.trim() }),
      });
      const revokedData = await revoked.json().catch(() => ({}));
      if (!revoked.ok) throw new Error(typeof revokedData.error === "string" ? revokedData.error : "No se pudo confirmar la revocación del responsable anterior.");
      setTransferToUserId(""); setTransferReason(""); setTransferFromId("");
      await loadAdministrators(); router.refresh();
      setMessage("Cambio completado: el nuevo responsable quedó asignado y el acceso del anterior fue revocado.");
    } catch (error) {
      await loadAdministrators(); router.refresh();
      setMessage(`El nuevo responsable fue asignado, pero no se confirmó la revocación del anterior (${error instanceof Error ? error.message : "respuesta no confirmada"}). No se revirtió la asignación: revisá el listado; pueden quedar ambos responsables activos.`);
    } finally { setBusy(""); }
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

  function editAdministrator(admin: Administrator) {
    setEditingAdmin(admin);
    setEditDisplayName(admin.display_name || "");
    setEditReason("");
    setEditConflict(null);
    setEditConflictError("");
    setMessage("");
  }

  async function refreshEditConflict(admin: Administrator) {
    setEditConflictLoading(true);
    setEditConflictError("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo recuperar la versión vigente del administrador.");
      const rows = Array.isArray(data.administrators) ? data.administrators as Administrator[] : [];
      const latest = rows.find((item) => item.membership_id === admin.membership_id);
      if (!latest) throw new Error("El vínculo institucional ya no aparece en el registro vigente. Tu edición se conserva; no se modificó nada.");
      setAdministrators(rows);
      setEditConflict({ original: admin, latest });
    } catch (error) {
      setEditConflictError(error instanceof Error ? error.message : "No se pudo recuperar la versión vigente.");
    } finally {
      setEditConflictLoading(false);
    }
  }

  async function saveAdministratorEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAdmin) return;
    if (editDisplayName.trim().length < 2 || editDisplayName.trim().length > 120 || !reasonRequired(editReason)) {
      setMessage("El nombre debe tener entre 2 y 120 caracteres y el motivo al menos 12.");
      return;
    }
    setBusy(editingAdmin.membership_id);
    setMessage("");
    try {
      const response = await fetch(`/api/platform/institutions/${institutionId}/administrators/${editingAdmin.membership_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          displayName: editDisplayName.trim(),
          expectedUpdatedAt: editingAdmin.updated_at,
          reason: editReason.trim(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 409) {
        setMessage(typeof data.error === "string" ? data.error : "El administrador cambió desde que abriste la edición.");
        await refreshEditConflict(editingAdmin);
        return;
      }
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo editar el administrador.");
      setEditingAdmin(null);
      setEditConflict(null);
      setMessage("Nombre institucional actualizado y registrado en auditoría.");
      await loadAdministrators();
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Error al editar administrador.");
    } finally {
      setBusy("");
    }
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
    <section className="space-y-4 rounded-2xl border border-violet-200/15 bg-violet-950/15 p-5">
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

          <form onSubmit={transferAdministrator} className="space-y-3 rounded-xl border border-amber-200/20 bg-amber-950/15 p-4">
            <div><p className="text-xs font-bold text-amber-100">Reemplazar responsable institucional</p><p className="mt-1 text-[11px] leading-5 text-slate-400">Primero se asigna el nuevo administrador. El anterior solo se revoca después de confirmar esa asignación. Si la revocación no se completa, se conservan ambos accesos para evitar dejar al colegio sin responsable.</p></div>
            <div className="grid gap-2 md:grid-cols-2">
              <label className="space-y-1"><span className="text-[11px] font-semibold text-slate-300">Responsable actual</span><select value={transferFromId || administrators.find((admin) => admin.status === "active")?.membership_id || ""} onChange={(event) => setTransferFromId(event.target.value)} className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white" required><option value="" disabled>Seleccionar responsable activo</option>{administrators.filter((admin) => admin.status === "active").map((admin) => <option key={admin.membership_id} value={admin.membership_id}>{admin.display_name || admin.email || admin.user_id}</option>)}</select></label>
              <label className="space-y-1"><span className="text-[11px] font-semibold text-slate-300">UUID del reemplazante</span><input value={transferToUserId} onChange={(event) => setTransferToUserId(event.target.value)} placeholder="UUID de usuario existente en Auth" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600" required/></label>
            </div>
            <label className="block space-y-1"><span className="text-[11px] font-semibold text-slate-300">Motivo del cambio (mínimo 12 caracteres)</span><input value={transferReason} onChange={(event) => setTransferReason(event.target.value)} minLength={12} maxLength={1000} placeholder="Motivo institucional del reemplazo" className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-600" required/></label>
            <button type="submit" disabled={!!busy || !selectedInstitution || selectedInstitution.status !== "active" || !administrators.some((admin) => admin.status === "active")} className="rounded-lg border border-amber-200/25 bg-amber-200/10 px-4 py-2.5 text-sm font-bold text-amber-100 disabled:opacity-50">{busy === "transfer" ? "Realizando cambio seguro…" : "Asignar reemplazante y luego revocar anterior"}</button>
            {administrators.filter((admin) => admin.status === "active").length === 0 && <p className="text-xs text-amber-200">No hay un responsable activo para reemplazar.</p>}
          </form>

          {message && <p role="status" className="rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] px-3 py-2 text-sm text-cyan-100">{message}</p>}

          <div className="overflow-hidden rounded-xl border border-white/10">
            <div className="space-y-3 bg-white/[0.04] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-white"><Users size={16}/> Responsables registrados</span>
                <span className="text-xs text-slate-400">{visibleAdministrators.length} de {administrators.length} · {administratorCounts.active} activos</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_190px]">
                <input value={adminSearch} onChange={(event) => setAdminSearch(event.target.value)} placeholder="Buscar por nombre, correo o identificador" aria-label="Buscar administradores" className="min-w-0 rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"/>
                <select value={adminStatusFilter} onChange={(event) => setAdminStatusFilter(event.target.value)} aria-label="Filtrar por estado" className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-xs text-white">
                  <option value="all">Todos los estados</option>
                  <option value="active">Activos ({administratorCounts.active})</option>
                  <option value="invited">Pendientes ({administratorCounts.invited})</option>
                  <option value="suspended">Suspendidos ({administratorCounts.suspended})</option>
                  <option value="inactive">Inactivos ({administratorCounts.inactive})</option>
                </select>
              </div>
            </div>
            {loading ? <p className="p-5 text-sm text-slate-400">Cargando administradores…</p> : administrators.length === 0 ? <p className="p-5 text-sm text-slate-400">No hay administradores asignados a esta institución.</p> : visibleAdministrators.length === 0 ? <p className="p-5 text-sm text-slate-400">No hay responsables que coincidan con la búsqueda y el estado seleccionados.</p> : (
              <div className="divide-y divide-white/[0.07]">
                {visibleAdministrators.map((admin) => (
                  <div key={admin.membership_id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">{admin.display_name || admin.email || "Usuario sin nombre"}</p>
                      <p className="mt-1 break-all text-xs text-slate-400">{admin.email || "Correo no disponible"} · {admin.status === "active" ? "Activo" : admin.status === "invited" ? "Pendiente de aprobación" : admin.status === "suspended" ? "Suspendido" : "Inactivo"}</p>
                      <p className="mt-1 font-mono text-[10px] text-slate-600">{admin.user_id} · versión {new Date(admin.updated_at).toLocaleString("es-AR")}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {admin.status === "active" ? <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-200"><ShieldCheck size={12}/> Activo</span> : <span className="text-xs text-slate-500">{admin.status === "suspended" ? "Suspendido" : "Inactivo"}</span>}
                      {["active","suspended"].includes(admin.status) && <button type="button" onClick={() => void editAdministrator(admin)} disabled={!!busy} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">Editar</button>}
                      {admin.status === "active" && <button type="button" onClick={() => void setAdministratorStatus(admin,"suspended")} disabled={!!busy} className="rounded-lg border border-amber-300/20 px-3 py-2 text-xs text-amber-100 disabled:opacity-50">Suspender</button>}
                      {admin.status === "suspended" && <button type="button" onClick={() => void setAdministratorStatus(admin,"active")} disabled={!!busy} className="rounded-lg border border-emerald-300/20 px-3 py-2 text-xs text-emerald-100 disabled:opacity-50">Reactivar</button>}
                      {admin.status === "active" && <button type="button" onClick={() => void revokeAdministrator(admin)} disabled={!!busy} className="inline-flex items-center gap-1 rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50"><UserRoundX size={14}/>{busy === admin.membership_id ? "Revocando…" : "Revocar"}</button>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {editingAdmin && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-4 py-8" role="dialog" aria-modal="true" aria-labelledby="admin-edit-title">
        <form onSubmit={saveAdministratorEdit} className="w-full max-w-xl space-y-4 rounded-2xl border border-violet-200/20 bg-slate-900 p-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3"><div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">MEMBRESÍA INSTITUCIONAL</p><h3 id="admin-edit-title" className="mt-1 text-lg font-bold text-white">Editar nombre visible</h3><p className="mt-1 text-xs text-slate-400">{editingAdmin.email || editingAdmin.user_id}</p></div>
            <button type="button" onClick={() => setEditingAdmin(null)} className="rounded-lg border border-white/15 px-3 py-2 text-sm">Cerrar</button></div>
          <label className="block space-y-1"><span className="text-xs font-semibold text-slate-300">Nombre visible en esta institución</span><input value={editDisplayName} onChange={event => setEditDisplayName(event.target.value)} minLength={2} maxLength={120} required className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white"/></label>
          <label className="block space-y-1"><span className="text-xs font-semibold text-slate-300">Motivo del cambio</span><textarea value={editReason} onChange={event => setEditReason(event.target.value)} minLength={12} maxLength={1000} required rows={2} className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white" placeholder="Motivo institucional (mínimo 12 caracteres)"/></label>
          {editConflict && <section className="space-y-3 rounded-xl border border-amber-300/30 bg-amber-300/[0.07] p-3">
            <div><h4 className="text-sm font-bold text-amber-100">El registro cambió en otra sesión</h4><p className="mt-1 text-xs text-slate-300">Tu nombre y motivo siguen en el formulario. Revisá el valor vigente antes de reintentar.</p></div>
            <div className="grid gap-2 text-xs sm:grid-cols-2"><div className="rounded-lg bg-black/20 p-3"><p className="text-slate-500">Nombre anterior</p><p className="mt-1 break-words text-slate-200">{editConflict.original.display_name || "—"}</p></div><div className="rounded-lg bg-black/20 p-3"><p className="text-amber-200">Nombre vigente</p><p className="mt-1 break-words text-white">{editConflict.latest.display_name || "—"}</p></div></div>
            {editConflictError && <p role="alert" className="text-xs text-rose-200">{editConflictError}</p>}
            <div className="flex flex-wrap gap-2"><button type="button" disabled={editConflictLoading} onClick={() => void refreshEditConflict(editingAdmin)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 disabled:opacity-50">{editConflictLoading ? "Actualizando…" : "Consultar nuevamente"}</button>
              <button type="button" disabled={editConflictLoading} onClick={() => { setEditingAdmin(editConflict.latest); setEditConflict(null); setEditConflictError(""); setMessage("Versión vigente aceptada. Tu nombre y motivo se conservaron; revisá y guardá nuevamente."); }} className="rounded-lg bg-amber-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">Aceptar versión vigente</button></div>
          </section>}
          {message && <p role="status" className="rounded-lg border border-amber-300/20 bg-amber-300/[0.06] px-3 py-2 text-xs text-amber-100">{message}</p>}
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setEditingAdmin(null)} className="rounded-lg border border-white/15 px-4 py-2 text-sm">Cancelar</button><button type="submit" disabled={!!busy} className="rounded-lg bg-violet-300 px-4 py-2 text-sm font-bold text-slate-950 disabled:opacity-50">{busy === editingAdmin.membership_id ? "Guardando…" : "Guardar cambios"}</button></div>
        </form>
      </div>}
    </section>
  );
}

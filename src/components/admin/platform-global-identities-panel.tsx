"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { PlatformInstitution } from "@/components/admin/platform-superadmin-console";

type MembershipRole = { key: string; name: string };
type GlobalMembership = {
  membership_id: string;
  institution_id: string;
  institution_name: string;
  institution_slug: string;
  user_id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  membership_status: string;
  director_subprofile: string | null;
  roles: MembershipRole[];
  created_at: string;
  updated_at: string;
};
type Cursor = { created_at: string; id: string };
type Page = { limit: number; has_more: boolean; next_cursor: Cursor | null };

const dateTime = (value: string | null | undefined) => {
  if (!value) return "No informado";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Fecha no disponible"
    : new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short" }).format(date);
};

const field = (label: string, value: string | null | undefined) => (
  <div key={label} className="min-w-0 rounded-lg border border-white/10 bg-black/10 p-3">
    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
    <dd className="mt-1 break-all text-sm text-slate-100">{value || "No informado"}</dd>
  </div>
);

const csvCell = (value: unknown) => {
  const raw = String(value ?? "");
  const safe = /^[=+@\-\\t\\r]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
};

const exportLoadedMembershipsCsv = (
  items: GlobalMembership[],
  filters: { institutionId: string; roleKey: string; membershipStatus: string; search: string },
  institutions: PlatformInstitution[],
  hasMore: boolean,
) => {
  if (!items.length) return;
  const institutionLabel = filters.institutionId
    ? institutions.find(item => item.id === filters.institutionId)?.display_name || filters.institutionId
    : "Todas";
  const metadata: unknown[][] = [
    ["seccion", "METADATOS_EXPORTACION"],
    ["alcance", "Solo membresías efectivamente cargadas en esta sesión"],
    ["registros_exportados", String(items.length)],
    ["institucion_filtro", institutionLabel],
    ["institucion_id_filtro", filters.institutionId || "Sin filtro"],
    ["perfil_clave_filtro", filters.roleKey.trim() || "Sin filtro"],
    ["estado_membresia_filtro", filters.membershipStatus.trim() || "Sin filtro"],
    ["busqueda_filtro", filters.search.trim() || "Sin filtro"],
    ["paginacion_parcial", hasMore ? "SI" : "NO"],
    ["advertencia_cobertura", hasMore
      ? "Exportación parcial: existen páginas pendientes; no representa el conjunto completo de coincidencias."
      : "Incluye únicamente los registros cargados; no constituye un total global independiente."],
    [],
    ["seccion", "DETALLE_MEMBRESIAS_CARGADAS"],
  ];
  const headers = [
    "auth_user_id", "auth_email",
    "perfil_personal_first_name", "perfil_personal_last_name", "perfil_personal_display_name",
    "membresia_id", "institucion_id", "institucion_nombre", "institucion_slug",
    "perfiles_claves", "perfiles_nombres", "subperfil_directivos", "estado_membresia",
    "membresia_created_at", "membresia_updated_at",
  ];
  const rows = items.map(item => [
    item.user_id, item.email,
    item.first_name, item.last_name, item.display_name,
    item.membership_id, item.institution_id, item.institution_name, item.institution_slug,
    (item.roles || []).map(role => role.key).join("|"),
    (item.roles || []).map(role => role.name).join("|"),
    item.director_subprofile, item.membership_status, item.created_at, item.updated_at,
  ]);
  const csv = "\uFEFF" + [
    ...metadata.map(row => row.map(csvCell).join(",")),
    headers.map(csvCell).join(","),
    ...rows.map(row => row.map(csvCell).join(",")),
  ].join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "edunexa-identidades-globales-cargadas-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

export default function PlatformGlobalIdentitiesPanel({ institutions }: { institutions: PlatformInstitution[] }) {
  const [institutionId, setInstitutionId] = useState("");
  const [roleKey, setRoleKey] = useState("");
  const [membershipStatus, setMembershipStatus] = useState("");
  const [search, setSearch] = useState("");
  const [appliedFilters, setAppliedFilters] = useState({ institutionId: "", roleKey: "", membershipStatus: "", search: "" });
  const [items, setItems] = useState<GlobalMembership[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState<GlobalMembership | null>(null);
  const [relatedMemberships, setRelatedMemberships] = useState<GlobalMembership[]>([]);
  const [relatedPage, setRelatedPage] = useState<Page | null>(null);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [relatedError, setRelatedError] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  async function loadPage(cursor: Cursor | null, append = false, filterOverride?: { institutionId: string; roleKey: string; membershipStatus: string; search: string }) {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      const filters = filterOverride ?? (append ? appliedFilters : { institutionId, roleKey, membershipStatus, search });
      if (filters.institutionId) params.set("institutionId", filters.institutionId);
      if (filters.roleKey.trim()) params.set("roleKey", filters.roleKey.trim());
      if (filters.membershipStatus.trim()) params.set("status", filters.membershipStatus.trim());
      if (filters.search.trim()) params.set("search", filters.search.trim());
      if (cursor) {
        params.set("beforeCreatedAt", cursor.created_at);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/platform/identities?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo consultar el registro global de membresías.");
      const nextItems = Array.isArray(data.items) ? data.items as GlobalMembership[] : [];
      const nextPage = data.page && typeof data.page === "object" ? data.page as Page : null;
      setItems(current => append ? [...current, ...nextItems] : nextItems);
      setPage(nextPage);
      if (!append) setAppliedFilters(filters);
      setLoaded(true);
      if (!append) setSelected(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Error al consultar identidades globales.");
      if (!append) { setItems([]); setPage(null); setSelected(null); }
    } finally {
      setLoading(false);
    }
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadPage(null);
  }

  async function loadUserMemberships(userId: string, cursor: Cursor | null = null, append = false) {
    setRelatedLoading(true);
    setRelatedError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (cursor) {
        params.set("beforeCreatedAt", cursor.created_at);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/platform/identities/${encodeURIComponent(userId)}/memberships?${params.toString()}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudieron consultar las membresías asociadas a la cuenta Auth.");
      const nextItems = Array.isArray(data.items) ? data.items as GlobalMembership[] : [];
      const nextPage = data.page && typeof data.page === "object" ? data.page as Page : null;
      setRelatedMemberships(current => append ? [...current, ...nextItems] : nextItems);
      setRelatedPage(nextPage);
    } catch (cause) {
      setRelatedError(cause instanceof Error ? cause.message : "Error al consultar las membresías asociadas.");
      if (!append) { setRelatedMemberships([]); setRelatedPage(null); }
    } finally {
      setRelatedLoading(false);
    }
  }

  function openDetails(item: GlobalMembership) {
    setSelected(item);
    setRelatedMemberships([]);
    setRelatedPage(null);
    void loadUserMemberships(item.user_id);
  }

  const selectedRoles = selected?.roles?.length
    ? selected.roles.map(role => role.name ? `${role.name} (${role.key})` : role.key).join(", ")
    : "Sin perfiles asociados";

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-slate-950/40 p-4 md:p-5">
      <header className="space-y-1">
        <p className="text-[11px] font-bold tracking-[0.16em] text-cyan-200">COBERTURA GLOBAL DE IDENTIDADES ORDINARIAS</p>
        <h3 className="text-lg font-bold text-white">Membresías de todas las instituciones</h3>
        <p className="max-w-4xl text-sm leading-6 text-slate-400">Consulta global de asignaciones institucionales con paginación por cursor y lectura auditada. La cuenta Auth, el perfil personal y cada membresía se muestran como ámbitos separados. Esta pantalla es de solo lectura.</p>
      </header>

      <form onSubmit={applyFilters} className="grid gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Institución
          <select value={institutionId} onChange={event => setInstitutionId(event.target.value)} className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white">
            <option value="">Todas las instituciones</option>
            {institutions.map(institution => <option key={institution.id} value={institution.id}>{institution.display_name}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Perfil (clave exacta)
          <input value={roleKey} onChange={event => setRoleKey(event.target.value)} maxLength={80} placeholder="Ej.: docente" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Estado de membresía (clave exacta)
          <input value={membershipStatus} onChange={event => setMembershipStatus(event.target.value)} maxLength={40} placeholder="Ingresar estado existente" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-300">
          Búsqueda
          <input value={search} onChange={event => setSearch(event.target.value)} maxLength={120} placeholder="Correo, nombre o identificador" className="w-full rounded-lg border border-white/15 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500"/>
        </label>
        <div className="flex flex-wrap items-end gap-2 md:col-span-2 xl:col-span-4">
          <button type="submit" disabled={loading} className="rounded-lg border border-cyan-200/30 bg-cyan-200/10 px-4 py-2.5 text-sm font-semibold text-cyan-100 disabled:opacity-50">{loading ? "Consultando…" : "Aplicar filtros"}</button>
          <button type="button" disabled={loading} onClick={() => { setInstitutionId(""); setRoleKey(""); setMembershipStatus(""); setSearch(""); void loadPage(null, false, { institutionId: "", roleKey: "", membershipStatus: "", search: "" }); }} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-300 disabled:opacity-50">Limpiar filtros</button>
          {loaded && <span className="text-xs text-slate-500">Mostrando {items.length} registros cargados; no representa necesariamente el total global.</span>}
          <button type="button" disabled={!loaded || items.length === 0 || loading} onClick={() => exportLoadedMembershipsCsv(items, appliedFilters, institutions, Boolean(page?.has_more))} className="rounded-lg border border-emerald-200/25 px-4 py-2.5 text-sm font-semibold text-emerald-100 disabled:opacity-40">Exportar CSV ({items.length})</button>
        </div>
      </form>

      {error && <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full min-w-[850px] text-left text-sm">
          <thead className="bg-white/[0.04] text-xs uppercase tracking-wide text-slate-400">
            <tr><th className="p-3">Persona / cuenta Auth</th><th className="p-3">Institución</th><th className="p-3">Perfiles</th><th className="p-3">Estado de membresía</th><th className="p-3">Actualización</th><th className="p-3">Detalle</th></tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item.membership_id} className="border-t border-white/[0.07] align-top">
                <td className="p-3"><p className="font-semibold text-white">{item.display_name || [item.first_name, item.last_name].filter(Boolean).join(" ") || "Nombre no informado"}</p><p className="mt-1 text-xs text-slate-400">{item.email || "Correo no informado"}</p><p className="mt-1 break-all font-mono text-[10px] text-slate-500">Auth: {item.user_id}</p></td>
                <td className="p-3"><p className="text-slate-200">{item.institution_name}</p><p className="mt-1 text-xs text-slate-500">{item.institution_slug}</p></td>
                <td className="p-3 text-slate-300">{item.roles?.length ? item.roles.map(role => role.name || role.key).join(", ") : "Sin perfiles"}</td>
                <td className="p-3"><span className="rounded-full border border-white/15 px-2 py-1 text-xs text-slate-200">{item.membership_status}</span></td>
                <td className="p-3 whitespace-nowrap text-xs text-slate-400">{dateTime(item.updated_at)}</td>
                <td className="p-3"><button type="button" onClick={() => openDetails(item)} className="rounded-lg border border-cyan-200/25 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-200/10">Ver detalle</button></td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={6} className="p-8 text-center text-sm text-slate-500">{loading ? "Cargando membresías…" : loaded ? "No hay membresías para los filtros aplicados." : "Aplicá los filtros para consultar las identidades globales."}</td></tr>}
          </tbody>
        </table>
      </div>

      {loaded && page?.has_more && <p className="rounded-lg border border-amber-200/20 bg-amber-200/[0.06] p-3 text-xs text-amber-100">La exportación incluirá solamente {items.length} membresías cargadas. Hay más páginas disponibles; el CSV indicará que la cobertura es parcial.</p>}

      {page?.has_more && page.next_cursor && (
        <div className="flex justify-center">
          <button type="button" disabled={loading} onClick={() => void loadPage(page.next_cursor, true)} className="rounded-lg border border-white/15 px-5 py-2.5 text-sm font-semibold text-slate-200 disabled:opacity-50">{loading ? "Cargando…" : "Cargar siguiente página"}</button>
        </div>
      )}

      {selected && (
        <section className="space-y-4 rounded-xl border border-cyan-200/20 bg-cyan-950/10 p-4" aria-label="Detalle de membresía">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-[11px] font-bold tracking-[0.14em] text-cyan-200">DETALLE DE IDENTIDAD</p><h4 className="mt-1 text-lg font-bold text-white">{selected.display_name || [selected.first_name, selected.last_name].filter(Boolean).join(" ") || "Identidad sin nombre"}</h4></div>
            <button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-300">Cerrar detalle</button>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Cuenta Auth</h5><dl className="grid gap-2">{field("ID de usuario", selected.user_id)}{field("Correo de Auth", selected.email)}</dl></section>
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Perfil personal compartido</h5><dl className="grid gap-2">{field("Nombre", selected.first_name)}{field("Apellido", selected.last_name)}{field("Nombre visible", selected.display_name)}</dl></section>
            <section className="space-y-2"><h5 className="font-semibold text-cyan-100">Membresía seleccionada</h5><dl className="grid gap-2">{field("ID de membresía", selected.membership_id)}{field("Institución", selected.institution_name)}{field("ID de institución", selected.institution_id)}{field("Estado", selected.membership_status)}{field("Perfiles asignados", selectedRoles)}{field("Subperfil Directivos", selected.director_subprofile)}{field("Creada", dateTime(selected.created_at))}{field("Actualizada", dateTime(selected.updated_at))}</dl></section>
          </div>
          <section className="space-y-3 rounded-lg border border-white/10 bg-black/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h5 className="font-semibold text-white">Membresías asociadas a esta cuenta Auth</h5><p className="text-xs text-slate-400">Consulta por coincidencia exacta de user_id; cada institución conserva su propia membresía y perfiles.</p></div>
              <span className="text-xs text-slate-400">{relatedMemberships.length} cargadas</span>
            </div>
            {relatedError && <p role="alert" className="text-sm text-rose-200">{relatedError}</p>}
            {relatedLoading && <p className="text-sm text-slate-400">Consultando membresías asociadas…</p>}
            {!relatedLoading && !relatedMemberships.length && !relatedError && <p className="text-sm text-slate-500">La consulta no devolvió membresías.</p>}
            {relatedMemberships.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-slate-400"><tr><th className="p-2">Institución</th><th className="p-2">ID membresía</th><th className="p-2">Perfiles de esa institución</th><th className="p-2">Subperfil</th><th className="p-2">Estado</th><th className="p-2">Actualizada</th></tr></thead><tbody>{relatedMemberships.map(membership => <tr key={membership.membership_id} className="border-t border-white/10"><td className="p-2 text-slate-200">{membership.institution_name}<span className="block text-slate-500">{membership.institution_slug}</span></td><td className="p-2 break-all font-mono text-slate-400">{membership.membership_id}</td><td className="p-2 text-slate-300">{membership.roles?.length ? membership.roles.map(role => role.name || role.key).join(", ") : "Sin perfiles"}</td><td className="p-2 text-slate-300">{membership.director_subprofile || "—"}</td><td className="p-2 text-slate-300">{membership.membership_status}</td><td className="p-2 whitespace-nowrap text-slate-400">{dateTime(membership.updated_at)}</td></tr>)}</tbody></table></div>}
            {relatedPage?.has_more && relatedPage.next_cursor && <div className="flex justify-center"><button type="button" disabled={relatedLoading} onClick={() => void loadUserMemberships(selected.user_id, relatedPage.next_cursor, true)} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">{relatedLoading ? "Cargando…" : "Cargar más membresías"}</button></div>}
            {relatedPage?.has_more && <p className="text-xs text-amber-200">Hay más páginas pendientes; la lista de membresías asociadas todavía es parcial.</p>}
          </section>
          <p className="text-xs text-slate-500">La vista no permite modificar la cuenta Auth, el perfil personal ni ninguna membresía. Cada ámbito conserva su aislamiento institucional y requiere un contrato de escritura independiente.</p>
        </section>
      )}
    </section>
  );
}

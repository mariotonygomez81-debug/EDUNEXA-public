"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";
import { ArrowLeft, CheckCircle2, FileSpreadsheet, LoaderCircle, MailPlus, RefreshCw, ShieldCheck, UploadCloud, UserRound, UserRoundX } from "lucide-react";
import Link from "next/link";

type Role = { key: string; name: string };
type Member = {
  director_subprofile?: string | null;
  membership_id: string; user_id: string; status: "invited" | "active" | "suspended" | "ended";
  joined_at: string | null; email: string; display_name: string; role_key: string; role_name: string;
  role_keys?: string[]; role_names?: string[];
};
type Payload = { users?: Member[]; roles?: Role[]; error?: string; message?: string; preview?: { total: number; active: number; invited: number; suspended: number } };

const directorSubprofiles = [
  ["rector", "Rector"], ["vicerrector", "Vicerrector"], ["secretaria", "Secretaría"],
  ["director_proyectos", "Director de Proyectos"], ["director_deportes", "Director de Deportes"],
  ["representante_legal", "Representante Legal"], ["pedagoga", "Pedagoga"],
] as const;

type ImportRow = { email: string; firstName: string; lastName: string; status: "ready" | "sent" | "error"; error?: string };

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim()); cell = "";
      if (row.some(value => value.length)) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(value => value.length)) rows.push(row);
  return rows;
}

const statusLabels: Record<Member["status"], string> = {
  invited: "Pendiente de aprobación", active: "Activo", suspended: "Suspendido", ended: "Finalizado",
};

export default function InstitutionUsersManager({ slug }: { slug: string }) {
  const [users, setUsers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [draftRoles, setDraftRoles] = useState<Record<string, string[]>>({});
  const [draftSubprofiles, setDraftSubprofiles] = useState<Record<string, string>>({});
  const [directorSubprofile, setDirectorSubprofile] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [roleKeys, setRoleKeys] = useState<string[]>(["teacher"]);
  const [importRows, setImportRows] = useState<ImportRow[]>([]);
  const [importRoleKey, setImportRoleKey] = useState("teacher");
  const [importDirectorSubprofile, setImportDirectorSubprofile] = useState("");
  const [importFileName, setImportFileName] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [resetRoleKey, setResetRoleKey] = useState("");
  const [resetPreview, setResetPreview] = useState<{total:number;active:number;invited:number;suspended:number}|null>(null);
  const [resetBusy, setResetBusy] = useState(false);



  const invoke = useCallback(async (body: Record<string, string | string[]>) => {
    const supabase = createClient();
    const { data, error } = await supabase.functions.invoke<Payload>("manage-institution-users", { body: { ...body, slug } });
    if (error) throw new Error(error.message || "No se pudo conectar con el servicio de usuarios.");
    if (data?.error) throw new Error(data.error);
    return data ?? {};
  }, [slug]);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await invoke({ action: "list" });
      setUsers(data.users ?? []);
      setRoles(data.roles ?? []);
      setDraftRoles(Object.fromEntries((data.users ?? []).map((u) => [u.membership_id, u.role_keys?.length ? u.role_keys : (u.role_key ? [u.role_key] : [])])));
      setDraftSubprofiles(Object.fromEntries((data.users ?? []).map((u) => [u.membership_id, u.director_subprofile ?? ""])));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No pudimos cargar las cuentas.");
    } finally { setLoading(false); }
  }, [invoke]);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      await Promise.resolve();
      if (!cancelled) await load();
    }
    void start();
    return () => { cancelled = true; };
  }, [load]);

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy("invite"); setError(""); setNotice("");
    try {
      if (!roleKeys.length) throw new Error("Seleccioná al menos un perfil.");
      if (roleKeys.includes("director") && !directorSubprofile) throw new Error("Seleccioná el subperfil de Directivos.");
      const data = await invoke({ action: "invite", email, first_name: firstName, last_name: lastName, role_keys: roleKeys, director_subprofile: directorSubprofile });
      setNotice(data.message ?? "Invitación enviada. El acceso quedará pendiente hasta su aprobación.");
      setEmail(""); setFirstName(""); setLastName(""); setDirectorSubprofile("");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo enviar la invitación."); }
    finally { setBusy(""); }
  }

  async function readImportFile(file?: File) {
    setImportMessage("");
    if (!file) return;
    setImportFileName(file.name);
    try {
      const records = parseCsv(await file.text());
      if (records.length < 2) throw new Error("El CSV debe incluir encabezados y al menos una fila.");
      const headers = records[0].map(value => value.toLocaleLowerCase("es").replace(/^\uFEFF/, "").trim());
      const emailIndex = headers.indexOf("email");
      const firstIndex = headers.indexOf("first_name") >= 0 ? headers.indexOf("first_name") : headers.indexOf("nombre");
      const lastIndex = headers.indexOf("last_name") >= 0 ? headers.indexOf("last_name") : headers.indexOf("apellido");
      if (emailIndex < 0 || firstIndex < 0 || lastIndex < 0) {
        throw new Error("Faltan columnas requeridas: email, first_name y last_name (también se aceptan nombre y apellido).");
      }
      const rows = records.slice(1).map(record => ({
        email: (record[emailIndex] ?? "").toLowerCase().trim(),
        firstName: (record[firstIndex] ?? "").trim(),
        lastName: (record[lastIndex] ?? "").trim(),
        status: "ready" as const,
      }));
      if (rows.length > 20) throw new Error("El importador admite hasta 20 invitaciones por archivo para respetar el límite horario del servicio.");
      setImportRows(rows.map(row => {
        const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) && row.firstName.length >= 2 && row.lastName.length >= 2;
        return valid ? row : { ...row, status: "error" as const, error: "Revisá correo, nombre y apellido." };
      }));
    } catch (cause) {
      setImportRows([]);
      setImportMessage(cause instanceof Error ? cause.message : "No se pudo leer el CSV.");
    }
  }

  async function importUsers() {
    if (!importRows.some(row => row.status === "ready")) return;
    if (!roles.some(role => role.key === importRoleKey)) { setImportMessage("Seleccioná un perfil válido."); return; }
    if (importRoleKey === "director" && !importDirectorSubprofile) { setImportMessage("Seleccioná el subperfil de Directivos."); return; }
    setImportBusy(true); setImportMessage("");
    const nextRows = [...importRows];
    for (let index = 0; index < nextRows.length; index += 1) {
      const row = nextRows[index];
      if (row.status !== "ready") continue;
      try {
        await invoke({
          action: "invite", email: row.email, first_name: row.firstName, last_name: row.lastName,
          role_keys: [importRoleKey], director_subprofile: importRoleKey === "director" ? importDirectorSubprofile : "",
        });
        nextRows[index] = { ...row, status: "sent", error: undefined };
      } catch (cause) {
        nextRows[index] = { ...row, status: "error", error: cause instanceof Error ? cause.message : "No se pudo enviar la invitación." };
      }
      setImportRows([...nextRows]);
    }
    const sent = nextRows.filter(row => row.status === "sent").length;
    const failed = nextRows.filter(row => row.status === "error").length;
    setImportMessage(`Proceso finalizado: ${sent} invitaciones enviadas y ${failed} filas para revisar. Las cuentas quedan pendientes de confirmación y aprobación institucional.`);
    setImportBusy(false);
    await load();
  }

  async function changeRoles(member: Member) {
    const nextRoles = draftRoles[member.membership_id] ?? [];
    const currentRoles = member.role_keys?.length ? member.role_keys : (member.role_key ? [member.role_key] : []);
    if (!nextRoles.length) return;
    if (nextRoles.includes("director") && !draftSubprofiles[member.membership_id]) { setError("Seleccioná el subperfil de Directivos."); return; }
    if ([...nextRoles].sort().join("|") === [...currentRoles].sort().join("|") &&
        (draftSubprofiles[member.membership_id] ?? "") === (member.director_subprofile ?? "")) return;
    setBusy(member.membership_id); setError(""); setNotice("");
    try {
      await invoke({ action: "update_roles", membership_id: member.membership_id, role_keys: nextRoles, director_subprofile: nextRoles.includes("director") ? (draftSubprofiles[member.membership_id] ?? "") : "" });
      setNotice("Perfiles actualizados correctamente.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudieron actualizar los perfiles."); }
    finally { setBusy(""); }
  }

  async function approveInvitation(member: Member) {
    if (!window.confirm("¿Confirmás la habilitación de esta cuenta en esta institución?")) return;
    setBusy(member.membership_id); setError(""); setNotice("");
    try {
      await invoke({ action: "approve_invitation", membership_id: member.membership_id });
      setNotice("Invitación aprobada. El acceso institucional quedó habilitado.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo aprobar la invitación."); }
    finally { setBusy(""); }
  }

  async function previewReset() {
    setResetBusy(true); setError(""); setNotice(""); setResetPreview(null);
    try {
      const data = await invoke({
        action: "reset_preview",
        reset_scope: resetRoleKey ? "profile" : "all",
        role_key: resetRoleKey,
      });
      setResetPreview(data.preview ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo preparar el reseteo.");
    } finally { setResetBusy(false); }
  }

  async function executeReset() {
    if (!resetPreview?.total) return;
    const confirmation = window.prompt(
      "Esta acción finalizará los accesos institucionales seleccionados. No elimina cuentas Auth ni historiales. Para confirmar, escribí: RESETEAR " + slug
    );
    if (confirmation !== "RESETEAR " + slug) return;
    setResetBusy(true); setError(""); setNotice("");
    try {
      const data = await invoke({
        action: "reset_users",
        reset_scope: resetRoleKey ? "profile" : "all",
        role_key: resetRoleKey,
        confirmation,
      });
      setNotice(data.message ?? "Reseteo procesado.");
      setResetPreview(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar el reseteo.");
    } finally { setResetBusy(false); }
  }

  async function changeStatus(member: Member) {
    const nextStatus = member.status === "active" ? "suspended" : "active";
    if (!window.confirm(nextStatus === "suspended"
      ? "¿Querés suspender el acceso de esta cuenta a la institución?"
      : "¿Querés reactivar el acceso de esta cuenta?")) return;
    setBusy(member.membership_id); setError(""); setNotice("");
    try {
      await invoke({ action: "set_status", membership_id: member.membership_id, status: nextStatus });
      setNotice(nextStatus === "suspended" ? "Cuenta suspendida." : "Cuenta reactivada.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo cambiar el estado."); }
    finally { setBusy(""); }
  }

  return (
    <section className="member-content institution-users-page">
      <Link href={`/dashboard/${slug}`} className="back-link"><ArrowLeft size={16}/> Volver al espacio institucional</Link>
      <div className="users-heading">
        <div><span className="visual-kicker"><ShieldCheck size={14}/> ADMINISTRACIÓN INSTITUCIONAL</span><h1>Usuarios y accesos</h1><p>Invitá integrantes y administrá sus perfiles dentro de este colegio.</p></div>
        <button type="button" className="users-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={16}/> Actualizar</button>
      </div>

      {error && <div className="users-alert users-alert-error" role="alert">{error}</div>}
      {notice && <div className="users-alert users-alert-success" role="status">{notice}</div>}

      <div className="users-invite-card">
        <div className="users-card-title"><div className="users-card-icon"><MailPlus size={20}/></div><div><h2>Invitar a un usuario</h2><p>La persona confirmará su correo y luego un administrador deberá aprobar el acceso institucional.</p></div></div>
        <form className="users-invite-form" onSubmit={invite}>
          <label>Nombre<input value={firstName} onChange={e=>setFirstName(e.target.value)} minLength={2} maxLength={80} required placeholder="Nombre"/></label>
          <label>Apellido<input value={lastName} onChange={e=>setLastName(e.target.value)} minLength={2} maxLength={80} required placeholder="Apellido"/></label>
          <label>Correo electrónico<input type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} required placeholder="persona@institucion.edu"/></label>
          <label>Perfiles (podés seleccionar más de uno)
            <select multiple size={Math.min(roles.length, 5)} value={roleKeys}
              onChange={e=>setRoleKeys(Array.from(e.target.selectedOptions, option=>option.value))}>
              {roles.map(r=><option key={r.key} value={r.key}>{r.name}</option>)}
            </select>
          </label>
          {roleKeys.includes("director") && <label>Subperfil de Directivos
            <select value={directorSubprofile} onChange={e=>setDirectorSubprofile(e.target.value)} required>
              <option value="">Seleccionar cargo</option>
              {directorSubprofiles.map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
          <button className="login-submit users-invite-submit" disabled={busy==="invite" || loading || roleKeys.length===0}>{busy==="invite" ? <><LoaderCircle size={16} className="animate-spin"/> Enviando...</> : <>Enviar invitación <MailPlus size={16}/></>}</button>
        </form>
        <p className="users-security-note"><ShieldCheck size={15}/> Las invitaciones se procesan en el servidor. No se muestran ni se envían contraseñas desde esta pantalla.</p>
      </div>

      <section className="users-invite-card">
        <div className="users-card-title"><div className="users-card-icon"><FileSpreadsheet size={20}/></div><div><h2>Importar lista de usuarios</h2><p>Importá un CSV, elegí el perfil que corresponde a toda la lista y revisá las filas antes de enviar invitaciones.</p></div></div>
        <div className="grid gap-3 md:grid-cols-2">
          <label>Archivo CSV
            <input type="file" accept=".csv,text/csv" disabled={importBusy} onChange={event => void readImportFile(event.target.files?.[0])}/>
          </label>
          <label>Perfil para esta lista
            <select value={importRoleKey} onChange={event => setImportRoleKey(event.target.value)} disabled={importBusy}>
              {roles.map(role => <option key={role.key} value={role.key}>{role.name}</option>)}
            </select>
          </label>
          {importRoleKey === "director" && <label>Subperfil de Directivos
            <select value={importDirectorSubprofile} onChange={event => setImportDirectorSubprofile(event.target.value)} disabled={importBusy} required>
              <option value="">Seleccionar cargo</option>
              {directorSubprofiles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
        </div>
        <p className="mt-2 text-xs text-slate-500">Columnas requeridas: <code>email,first_name,last_name</code>. También se aceptan <code>nombre,apellido</code>. Máximo 20 filas por archivo; se utiliza el mismo flujo de invitación existente.</p>
        {importFileName && <p className="mt-2 text-xs text-cyan-200">Archivo: {importFileName}</p>}
        {importMessage && <p role="status" className="mt-3 rounded-lg border border-cyan-200/20 bg-cyan-200/[0.06] p-3 text-xs text-cyan-100">{importMessage}</p>}
        {importRows.length > 0 && <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-white">Vista previa · {importRows.length} filas</p><button type="button" onClick={() => void importUsers()} disabled={importBusy || !importRows.some(row => row.status === "ready")} className="inline-flex items-center gap-2 rounded-lg bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{importBusy ? <LoaderCircle size={14} className="animate-spin"/> : <UploadCloud size={14}/>} {importBusy ? "Enviando invitaciones…" : "Importar usuarios"}</button></div>
          <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-white/10"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-2">Correo</th><th className="p-2">Nombre</th><th className="p-2">Estado</th></tr></thead><tbody>{importRows.map((row,index)=><tr key={row.email + index} className="border-t border-white/5"><td className="p-2 text-slate-200">{row.email || "—"}</td><td className="p-2 text-slate-300">{[row.firstName,row.lastName].filter(Boolean).join(" ") || "—"}</td><td className="p-2"><span className={row.status === "sent" ? "text-emerald-200" : row.status === "error" ? "text-rose-200" : "text-amber-200"}>{row.status === "sent" ? "Invitación enviada" : row.status === "error" ? row.error ?? "Revisar fila" : "Lista para importar"}</span></td></tr>)}</tbody></table></div>
        </>}
      </section>

      <section className="users-invite-card border border-rose-200/30">
        <div className="users-card-title">
          <div className="users-card-icon"><UserRoundX size={20}/></div>
          <div><h2>Reseteo de usuarios institucionales</h2>
            <p>Finaliza los accesos de todos los integrantes o solo de quienes tengan un perfil seleccionado.</p></div>
        </div>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <label>Alcance del reseteo
            <select value={resetRoleKey} onChange={event=>{setResetRoleKey(event.target.value);setResetPreview(null);}} disabled={resetBusy}>
              <option value="">Todos los perfiles · reseteo general</option>
              {roles.map(role=><option key={role.key} value={role.key}>{role.name}</option>)}
            </select>
          </label>
          <button type="button" className="users-status-action danger" onClick={()=>void previewReset()} disabled={resetBusy || loading}>
            {resetBusy ? <LoaderCircle size={15} className="animate-spin"/> : <ShieldCheck size={15}/>} Preparar reseteo
          </button>
        </div>
        <p className="users-security-note"><ShieldCheck size={15}/> No elimina cuentas globales de autenticación, perfiles personales ni historiales académicos. No incluye tu propia cuenta administradora. Los accesos finalizados quedan registrados en la auditoría institucional.</p>
        {resetPreview && <div className="mt-3 rounded-xl border border-rose-200/30 bg-rose-950/20 p-4 text-sm text-slate-100">
          <strong>Vista previa · {resetPreview.total} cuenta(s) alcanzadas</strong>
          <p className="mt-1 text-xs text-slate-300">Activas: {resetPreview.active} · Invitaciones: {resetPreview.invited} · Suspendidas: {resetPreview.suspended}</p>
          <p className="mt-2 text-xs text-rose-100">La acción finaliza la membresía completa de cada cuenta alcanzada. Si una persona tiene varios perfiles, también perderá los demás accesos de esta institución. No se borran sus cuentas de otras instituciones.</p>
          <button type="button" className="users-status-action danger mt-3" onClick={()=>void executeReset()} disabled={resetBusy || resetPreview.total===0}>
            {resetBusy ? <LoaderCircle size={15} className="animate-spin"/> : <UserRoundX size={15}/>} Confirmar reseteo
          </button>
        </div>}
      </section>

      <div className="users-list-card">
        <div className="users-list-heading"><div><h2>Integrantes de la institución</h2><p>{users.length} cuenta{users.length===1?"":"s"} registrada{users.length===1?"":"s"}</p></div></div>
        {loading ? <div className="users-empty"><LoaderCircle className="animate-spin" size={22}/> Cargando cuentas...</div> : users.length === 0 ? <div className="users-empty"><UserRound size={24}/> Todavía no hay integrantes para mostrar.</div> : (
          <div className="users-table-wrap"><table className="users-table"><thead><tr><th>Persona</th><th>Perfil</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
            {users.map(member => <tr key={member.membership_id}>
              <td><div className="users-person"><span className="users-avatar"><UserRound size={17}/></span><span><strong>{member.display_name}</strong><small>{member.email}</small></span></div></td>
              <td><div className="users-role-control">
                <select multiple size={Math.min(roles.length, 4)} aria-label={`Perfiles de ${member.display_name}`}
                  value={draftRoles[member.membership_id] ?? (member.role_keys?.length ? member.role_keys : (member.role_key ? [member.role_key] : []))}
                  onChange={e=>setDraftRoles(prev=>({...prev,[member.membership_id]:Array.from(e.target.selectedOptions, option=>option.value)}))}
                  disabled={member.status!=="active" || busy===member.membership_id}>
                  {roles.map(r=><option key={r.key} value={r.key}>{r.name}</option>)}
                </select>
                <button type="button" onClick={()=>void changeRoles(member)} disabled={member.status!=="active" || busy===member.membership_id || !(draftRoles[member.membership_id]?.length)}>Guardar</button>
                {(draftRoles[member.membership_id] ?? member.role_keys ?? [member.role_key]).includes("director") && <select aria-label={`Subperfil de ${member.display_name}`} value={draftSubprofiles[member.membership_id] ?? ""} onChange={e=>setDraftSubprofiles(prev=>({...prev,[member.membership_id]:e.target.value}))} disabled={member.status!=="active" || busy===member.membership_id}>
                  <option value="">Seleccionar subperfil</option>
                  {directorSubprofiles.map(([value,label])=><option key={value} value={value}>{label}</option>)}
                </select>}
                <small>{(member.role_names ?? [member.role_name]).join(" · ")}{member.director_subprofile ? ` · ${directorSubprofiles.find(([value])=>value===member.director_subprofile)?.[1] ?? member.director_subprofile}` : ""}</small>
              </div></td>
              <td><span className={`users-status status-${member.status}`}>{statusLabels[member.status]}</span></td>
              <td>{member.status==="invited" ? <button type="button" className="users-status-action" disabled={busy===member.membership_id} onClick={()=>void approveInvitation(member)}><CheckCircle2 size={15}/> Aprobar acceso</button> : member.status==="ended" ? <span className="users-muted">Sin acceso</span> : <button type="button" className={`users-status-action ${member.status==="active"?"danger":""}`} disabled={busy===member.membership_id} onClick={()=>void changeStatus(member)}>{member.status==="active" ? <><UserRoundX size={15}/> Suspender</> : <><ShieldCheck size={15}/> Reactivar</>}</button>}</td>
            </tr>)}
          </tbody></table></div>
        )}
      </div>
    </section>
  );
}

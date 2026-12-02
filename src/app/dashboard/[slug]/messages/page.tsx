import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, MessageCircle, MessagesSquare, Plus, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { createDirectConversation } from "./actions";

type Contact = {
  membership_id: string;
  display_name: string;
  role_keys: string[];
};

type Conversation = {
  conversation_id: string;
  subject: string | null;
  counterpart_membership_id?: string;
  counterpart_name?: string;
  counterpart_role_keys?: string[];
  participants?: string[];
  message_count?: number;
  last_message_body: string | null;
  last_message_at: string | null;
  unread_count: number;
};

const roleLabels: Record<string, string> = {
  institution_admin: "Administrador",
  director: "Directivo",
  administrative: "Administrativo",
  teacher: "Docente",
  prefect: "Preceptor",
  student: "Estudiante",
  guardian: "Familia",
  previous_subject_contact: "Materia previa",
};

function formatDate(value: string | null) {
  if (!value) return "Sin mensajes";
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function roleText(keys: string[]) {
  return keys.map((key) => roleLabels[key] ?? key).join(" · ");
}

export default async function MessagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ error?: string; subject?: string }>;
}) {
  const { slug } = await params;
  const query = searchParams ? await searchParams : {};
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const isGlobalSuperadmin = isPlatformSuperAdmin(user);
  let institution: { id: string; display_name: string } | null = null;
  let isSuperadminWorkspace = false;
  if (isGlobalSuperadmin) {
    const { data: workspace, error: workspaceError } = await supabase.rpc(
      "platform_resolve_institution_workspace_by_slug", { p_slug: slug },
    );
    const resolved = workspace && typeof workspace === "object"
      ? workspace as { status?: string; identity_mode?: string; institution?: { id?: string; display_name?: string } }
      : null;
    if (workspaceError || resolved?.status !== "active" || resolved.identity_mode !== "global_superadmin"
      || !resolved.institution?.id || !resolved.institution.display_name) redirect("/dashboard/platform");
    institution = { id: resolved.institution.id, display_name: resolved.institution.display_name };
    isSuperadminWorkspace = true;
  } else {
    const { data } = await supabase.from("institutions")
      .select("id,display_name").eq("slug", slug).eq("status", "active").maybeSingle();
    institution = data;
  }
  if (!institution) redirect("/dashboard");
  const { data: membership } = isSuperadminWorkspace ? { data: null } : await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id)
    .eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership && !isSuperadminWorkspace) redirect("/dashboard");

  if (isSuperadminWorkspace) {
    const { data: auditResult, error: auditError } = await supabase.rpc("platform_audit_workspace_messages_read", {
      p_institution_id: institution.id,
      p_conversation_id: null,
    });
    if (auditError || auditResult !== true) redirect("/dashboard/platform");
  }

  const contactsResult = isSuperadminWorkspace
    ? { data: [] as Contact[], error: null }
    : await supabase.rpc("list_messageable_contacts", { p_institution_id: institution.id });
  const conversationsResult = isSuperadminWorkspace
    ? await supabase.rpc("platform_list_workspace_conversations", { p_institution_id: institution.id })
    : await supabase.rpc("list_my_conversations", { p_institution_id: institution.id });

  const contacts = (contactsResult.data ?? []) as Contact[];
  const initialSubject = query.subject === "citation" ? "Solicitud de citación" : "";
  const conversations = (conversationsResult.data ?? []) as Conversation[];

  return (
    <main className="student-subpage min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <Link href={`/dashboard/${slug}`} className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-violet-700">
          <ArrowLeft size={16} /> Volver al espacio institucional
        </Link>

        <header className="student-subpage-hero rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-violet-900 p-7 text-white shadow-sm sm:p-9">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold tracking-wide text-indigo-100">
            <MessagesSquare size={14} /> MENSAJERÍA PRIVADA
          </span>
          <h1 className="mt-5 text-3xl font-bold tracking-tight">Mensajes</h1>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-indigo-100">
            {isSuperadminWorkspace ? "Supervisión de conversaciones institucionales con acceso de solo lectura y registro de auditoría." : `Conversaciones privadas dentro de ${institution.display_name}, limitadas a los vínculos y permisos de tu perfil.`}
          </p>
        </header>

        {query.error ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
            {query.error === "scope"
              ? "No podés iniciar una conversación con ese contacto."
              : query.error === "invalid"
                ? "Revisá el contacto y el asunto."
                : query.error === "read_only"
                  ? "Acción rechazada y auditada: el Superadministrador solo puede consultar conversaciones, no crearlas, enviar mensajes ni modificar lecturas."
                  : query.error === "audit"
                    ? "La acción fue bloqueada, pero no se pudo registrar el intento. No se realizó ningún cambio."
                    : "No se pudo iniciar la conversación. Intentá nuevamente."}
          </div>
        ) : null}

        {!isSuperadminWorkspace ? <section className="student-panel rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-3">
            <div className="rounded-xl bg-violet-100 p-3 text-violet-700"><Plus size={21} /></div>
            <div>
              <h2 className="font-semibold text-slate-900">Nueva conversación</h2>
              <p className="text-sm text-slate-500">Solo aparecen contactos con los que tu perfil está autorizado a comunicarse.</p>
            </div>
          </div>

          {contactsResult.error ? (
            <p className="text-sm text-amber-800">No fue posible cargar los contactos habilitados.</p>
          ) : contacts.length ? (
            <form action={createDirectConversation} className="student-interactive-form grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <input type="hidden" name="slug" value={slug} />
              <label className="block text-sm font-medium text-slate-700">
                Contacto
                <select name="recipient_membership_id" required defaultValue=""
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal">
                  <option value="" disabled>Seleccioná una persona</option>
                  {contacts.map((contact) => (
                    <option key={contact.membership_id} value={contact.membership_id}>
                      {contact.display_name} — {roleText(contact.role_keys)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Asunto (opcional)
                <input name="subject" maxLength={120}
                  defaultValue={initialSubject}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal"
                  placeholder="Ej.: Consulta académica" />
              </label>
              <button type="submit"
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-violet-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-800">
                <MessageCircle size={16} /> Abrir chat
              </button>
            </form>
          ) : (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
              No hay contactos disponibles dentro del alcance de tu perfil.
            </p>
          )}
        </section> : <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900"><strong>Modo de supervisión · Solo lectura</strong><p className="mt-1">El Superadministrador puede consultar conversaciones dentro del contexto temporal. No se incorpora como participante ni envía mensajes en nombre de otra persona.</p></section>}

        <section className="student-stagger space-y-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">{isSuperadminWorkspace ? "Conversaciones institucionales" : "Tus conversaciones"}</h2>
            <p className="text-sm text-slate-500">Los mensajes y las confirmaciones de lectura son privados para sus participantes.</p>
          </div>

          {conversationsResult.error ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              No fue posible consultar las conversaciones.
            </div>
          ) : conversations.length ? (
            <div className="space-y-3">
              {conversations.map((conversation) => (
                <Link key={conversation.conversation_id}
                  href={`/dashboard/${slug}/messages/${conversation.conversation_id}`}
                  className="student-message-row flex flex-wrap items-center justify-between gap-4 bg-white shadow-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="rounded-full bg-indigo-100 p-3 text-indigo-700"><MessageCircle size={20} /></div>
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{isSuperadminWorkspace ? (conversation.participants ?? []).join(" · ") : conversation.counterpart_name}</p>
                      {isSuperadminWorkspace ? <p className="text-xs text-slate-500">{conversation.message_count ?? 0} mensajes · supervisión auditada</p> : <p className="text-xs text-slate-500">{roleText(conversation.counterpart_role_keys ?? [])}</p>}
                      <p className="mt-1 truncate text-sm text-slate-600">
                        {conversation.subject || "Conversación"}{conversation.last_message_body ? ` · ${conversation.last_message_body}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="ml-auto flex items-center gap-3">
                    <time className="text-xs text-slate-500">{formatDate(conversation.last_message_at)}</time>
                    {!isSuperadminWorkspace && (conversation.unread_count ?? 0) > 0 ? (
                      <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-violet-700 px-2 py-1 text-xs font-bold text-white">
                        {conversation.unread_count ?? 0}
                      </span>
                    ) : null}
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <ShieldCheck className="mx-auto text-slate-300" size={30} />
              <p className="mt-3 text-sm text-slate-500">{isSuperadminWorkspace ? "Todavía no hay conversaciones institucionales." : "Todavía no tenés conversaciones."}</p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

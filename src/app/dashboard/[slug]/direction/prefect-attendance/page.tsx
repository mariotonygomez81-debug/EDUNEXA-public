import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ChevronLeft, ChevronRight, ClipboardList, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Course = { id: string; name: string };
type Division = { id: string; name: string; course_id: string };
type Session = { id: string; division_id: string; held_on: string; period_label: string | null; status: string };

const PAGE_SIZE = 20;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value?: string) {
  if (!value || !datePattern.test(value)) return undefined;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
}

export default async function PrefectAttendanceHistoryPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ from?: string; to?: string; courseId?: string; divisionId?: string; page?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const rpc = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    from: (table: string) => any;
  };
  const superadmin = isPlatformSuperAdmin(user);
  let institution: { id: string; display_name: string } | null = null;

  if (superadmin) {
    const resolved = await rpc.rpc("platform_resolve_institution_workspace_by_slug", { p_slug: slug });
    const context = resolved.data && typeof resolved.data === "object"
      ? resolved.data as { status?: string; identity_mode?: string; institution?: { id?: string; display_name?: string } }
      : null;
    if (resolved.error || context?.status !== "active" || context.identity_mode !== "global_superadmin" ||
      !context.institution?.id || !context.institution.display_name) redirect("/dashboard/platform");
    institution = { id: context.institution.id, display_name: context.institution.display_name };
  } else {
    const { data } = await supabase.from("institutions").select("id,display_name")
      .eq("slug", slug).eq("status", "active").maybeSingle();
    institution = data;
  }
  if (!institution) redirect("/dashboard");

  if (!superadmin) {
    const { data: membership } = await supabase.from("memberships").select("id")
      .eq("institution_id", institution.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
    if (!membership) redirect("/dashboard");
    const [{ data: roles, error: rolesError }, permissions] = await Promise.all([
      supabase.from("membership_roles").select("roles(key)")
        .eq("membership_id", membership.id).eq("institution_id", institution.id),
      getMembershipPermissions(supabase, membership.id),
    ]);
    if (rolesError || !(roles ?? []).some((row: any) =>
      row.roles?.key === "director" || row.roles?.key === "institution_admin") ||
      !permissions.has("attendance.read") || !permissions.has("students.read")) redirect(`/dashboard/${slug}`);
  }

  const [{ data: courses, error: coursesError }, { data: divisions, error: divisionsError }] = await Promise.all([
    supabase.from("courses").select("id,name").eq("institution_id", institution.id).order("name"),
    supabase.from("divisions").select("id,name,course_id").eq("institution_id", institution.id).order("name"),
  ]);
  if (coursesError || divisionsError) throw new Error("No se pudo cargar la estructura académica institucional.");
  const courseRows = (courses ?? []) as Course[];
  const divisionRows = (divisions ?? []) as Division[];
  const selectedCourse = courseRows.find(item => item.id === query.courseId) ?? null;
  const selectedDivision = divisionRows.find(item =>
    item.id === query.divisionId && (!selectedCourse || item.course_id === selectedCourse.id)) ?? null;
  if ((query.courseId && !selectedCourse) || (query.divisionId && !selectedDivision)) redirect(`/dashboard/${slug}/direction/prefect-attendance`);
  const fromDate = validDate(query.from);
  const toDate = validDate(query.to);
  if ((query.from && !fromDate) || (query.to && !toDate) || (fromDate && toDate && fromDate > toDate)) {
    redirect(`/dashboard/${slug}/direction/prefect-attendance`);
  }
  const pageNumber = query.page && /^\d+$/.test(query.page) ? Math.max(1, Math.min(100000, Number(query.page))) : 1;
  const matchingDivisionIds = selectedCourse
    ? divisionRows.filter(item => item.course_id === selectedCourse.id).map(item => item.id)
    : null;

  const { error: auditError } = await rpc.rpc("audit_prefect_attendance_history_read", {
    p_institution_id: institution.id,
    p_from_date: fromDate ?? null,
    p_to_date: toDate ?? null,
    p_course_id: selectedCourse?.id ?? null,
    p_division_id: selectedDivision?.id ?? null,
    p_page: pageNumber,
    p_page_size: PAGE_SIZE,
  });
  if (auditError) {
    if (auditError.message.includes("not found")) redirect(`/dashboard/${slug}`);
    throw new Error("No se pudo auditar la consulta histórica. Los resultados no fueron cargados.");
  }

  let request = rpc.from("prefect_attendance_sessions")
    .select("id,division_id,held_on,period_label,status", { count: "exact" })
    .eq("institution_id", institution.id)
    .order("held_on", { ascending: false }).order("id", { ascending: false });
  if (fromDate) request = request.gte("held_on", fromDate);
  if (toDate) request = request.lte("held_on", toDate);
  if (selectedDivision) request = request.eq("division_id", selectedDivision.id);
  else if (matchingDivisionIds) {
    if (matchingDivisionIds.length) request = request.in("division_id", matchingDivisionIds);
    else request = request.eq("division_id", "00000000-0000-0000-0000-000000000000");
  }
  const start = (pageNumber - 1) * PAGE_SIZE;
  const { data: sessions, count, error } = await request.range(start, start + PAGE_SIZE - 1);
  if (error) throw new Error("No se pudo cargar el historial de planillas de Preceptoría.");
  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = (sessions ?? []) as Session[];
  const pageDivisionIds = [...new Set(rows.map(row => row.division_id))];
  const visibleDivisions = divisionRows.filter(item => pageDivisionIds.includes(item.id));
  const courseById = new Map(courseRows.map(item => [item.id, item.name]));
  const divisionById = new Map(visibleDivisions.map(item => [item.id, item]));
  const statusLabel: Record<string, string> = { open: "Abierta", submitted: "Presentada", locked: "Cerrada", closed: "Cerrada" };

  const queryString = (nextPage: number) => {
    const params = new URLSearchParams();
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (selectedCourse) params.set("courseId", selectedCourse.id);
    if (selectedDivision) params.set("divisionId", selectedDivision.id);
    params.set("page", String(nextPage));
    return `/dashboard/${slug}/direction/prefect-attendance?${params.toString()}`;
  };

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-8">
    <div className="mx-auto max-w-6xl space-y-5">
      <Link href={`/dashboard/${slug}/direction`} className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-violet-700"><ArrowLeft size={16}/> Volver al panel directivo</Link>
      <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-violet-900 p-7 text-white shadow-sm">
        <div className="flex items-center gap-3"><span className="rounded-xl bg-white/10 p-3"><ClipboardList size={23}/></span>
          <div><p className="text-xs font-bold uppercase tracking-widest text-indigo-100">Supervisión académica · Preceptoría</p><h1 className="mt-1 text-2xl font-bold sm:text-3xl">Historial de planillas</h1></div>
        </div>
        <p className="mt-3 text-sm text-indigo-100">{institution.display_name} · Consulta histórica institucional de solo lectura.</p>
      </header>

      <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
        <div className="flex items-center gap-2"><ShieldCheck size={19}/><p className="font-semibold">Acceso de solo lectura y consulta auditada</p></div>
        <p className="mt-1 text-xs">Cada búsqueda registra institución, filtros, página y usuario. No se habilitan modificaciones.</p>
      </section>

      <form method="get" className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-sm font-medium text-slate-700">Desde
          <input type="date" name="from" defaultValue={fromDate} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"/>
        </label>
        <label className="text-sm font-medium text-slate-700">Hasta
          <input type="date" name="to" defaultValue={toDate} min={fromDate} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"/>
        </label>
        <label className="text-sm font-medium text-slate-700">Curso
          <select name="courseId" defaultValue={selectedCourse?.id ?? ""} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2">
            <option value="">Todos los cursos</option>
            {courseRows.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">División
          <select name="divisionId" defaultValue={selectedDivision?.id ?? ""} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2">
            <option value="">Todas las divisiones</option>
            {divisionRows.filter(item => !selectedCourse || item.course_id === selectedCourse.id).map(item =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="flex items-end gap-2"><button type="submit" className="w-full rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-800">Aplicar filtros</button>
          <Link href={`/dashboard/${slug}/direction/prefect-attendance`} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700">Limpiar</Link>
        </div>
      </form>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-semibold">Resultados</h2><p className="mt-1 text-xs text-slate-500">{total} planillas · Página {Math.min(pageNumber, totalPages)} de {totalPages} · 20 por página</p></div>
        {rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3">Fecha</th><th className="px-5 py-3">Curso</th><th className="px-5 py-3">División</th><th className="px-5 py-3">Turno / período</th><th className="px-5 py-3">Estado</th><th className="px-5 py-3">Detalle</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{rows.map(row => {
            const division = divisionById.get(row.division_id);
            return <tr key={row.id}>
              <td className="px-5 py-3">{new Date(`${row.held_on}T12:00:00`).toLocaleDateString("es-AR")}</td>
              <td className="px-5 py-3">{division ? courseById.get(division.course_id) ?? "—" : "—"}</td>
              <td className="px-5 py-3">{division?.name ?? "—"}</td>
              <td className="px-5 py-3">{row.period_label || "—"}</td>
              <td className="px-5 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold">{statusLabel[row.status] ?? row.status}</span></td>
              <td className="px-5 py-3"><Link href={`/dashboard/${slug}/direction/prefect-attendance/${row.id}`} className="font-semibold text-violet-700 underline-offset-4 hover:underline">Ver planilla</Link></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="p-8 text-center text-sm text-slate-500">No hay planillas para los filtros seleccionados.</p>}
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-4 text-sm">
          <span className="text-slate-500">Mostrando {rows.length ? start + 1 : 0}–{Math.min(start + rows.length, total)} de {total}</span>
          <div className="flex gap-2">
            {pageNumber > 1 ? <Link href={queryString(pageNumber - 1)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 font-medium"><ChevronLeft size={16}/> Anterior</Link> : <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-300"><ChevronLeft size={16}/> Anterior</span>}
            {pageNumber < totalPages ? <Link href={queryString(pageNumber + 1)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 font-medium">Siguiente <ChevronRight size={16}/></Link> : <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-300">Siguiente <ChevronRight size={16}/></span>}
          </div>
        </div>
      </section>
    </div>
  </main>;
}

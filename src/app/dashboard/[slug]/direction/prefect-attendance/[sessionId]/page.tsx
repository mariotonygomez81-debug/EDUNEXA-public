import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, ClipboardList, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

type Session = {
  id: string;
  institution_id: string;
  division_id: string;
  held_on: string;
  period_label: string | null;
  status: string;
};

type Student = {
  id: string;
  first_name: string;
  last_name: string;
  student_number: string | null;
};

type AttendanceRecord = {
  student_id: string;
  status: string;
  note: string | null;
};

type PrefectAttendanceQueryResult<T> = {
  data: T | null;
  error: { message: string } | null;
};

type PrefectAttendanceQuery<T> = Promise<PrefectAttendanceQueryResult<T>> & {
  select: (columns: string) => PrefectAttendanceQuery<T>;
  eq: (column: string, value: string) => PrefectAttendanceQuery<T>;
  maybeSingle: () => Promise<PrefectAttendanceQueryResult<T>>;
};

type PrefectAttendanceDb = {
  from: (table: "prefect_attendance_sessions") => PrefectAttendanceQuery<Session>;
} & {
  from: (table: "prefect_attendance_records") => PrefectAttendanceQuery<AttendanceRecord[]>;
};

const statusLabels: Record<string, string> = {
  present: "Presente",
  absent: "Ausente",
  late: "Llegó tarde",
  justified: "Justificada",
  early_departure: "Retiro anticipado",
  half_absence: "Media falta",
};

export default async function PrefectAttendanceDetailPage({
  params,
}: {
  params: Promise<{ slug: string; sessionId: string }>;
}) {
  const { slug, sessionId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const rpc = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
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

  let membershipId: string | null = null;
  if (!superadmin) {
    const { data: membership } = await supabase.from("memberships").select("id")
      .eq("institution_id", institution.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
    if (!membership) redirect("/dashboard");
    membershipId = membership.id;

    const [{ data: roleRows, error: roleError }, permissions] = await Promise.all([
      supabase.from("membership_roles").select("roles(key)")
        .eq("membership_id", membershipId).eq("institution_id", institution.id),
      getMembershipPermissions(supabase, membershipId),
    ]);
    const roleKeys = (roleRows ?? []).map(row => row.roles?.key);
    if (roleError || !roleKeys.some(role => role === "director" || role === "institution_admin") ||
      !permissions.has("attendance.read") || !permissions.has("students.read")) redirect(`/dashboard/${slug}`);
  }

  const { error: auditError } = await rpc.rpc("audit_prefect_attendance_detail_read", {
    p_institution_id: institution.id,
    p_session_id: sessionId,
  });
  if (auditError) {
    if (auditError.message.includes("not found")) notFound();
    throw new Error("No se pudo auditar la consulta de la planilla. El detalle no fue cargado.");
  }

  const db = supabase as unknown as PrefectAttendanceDb;
  const { data: session, error: sessionError } = await db.from("prefect_attendance_sessions")
    .select("id,institution_id,division_id,held_on,period_label,status")
    .eq("id", sessionId).eq("institution_id", institution.id).maybeSingle() as { data: Session | null; error: { message: string } | null };
  if (sessionError) throw new Error("No se pudo cargar la planilla de Preceptoría.");
  if (!session) notFound();

  const [{ data: division, error: divisionError }, { data: enrollments, error: enrollmentError }, { data: recordRows, error: recordsError }] = await Promise.all([
    supabase.from("divisions").select("id,name,course_id,courses(name)")
      .eq("id", session.division_id).eq("institution_id", institution.id).maybeSingle(),
    supabase.from("enrollments").select("students(id,first_name,last_name,student_number)")
      .eq("institution_id", institution.id).eq("division_id", session.division_id)
      .eq("status", "active").lte("enrolled_on", session.held_on)
      .or(`ended_on.is.null,ended_on.gte.${session.held_on}`),
    db.from("prefect_attendance_records").select("student_id,status,note")
      .eq("institution_id", institution.id).eq("session_id", session.id),
  ]);
  if (divisionError || enrollmentError || recordsError) throw new Error("No se pudo cargar el detalle institucional de la planilla.");
  if (!division) notFound();

  const students = (enrollments ?? []).map(row => row.students as unknown as Student | null)
    .filter((student): student is Student => Boolean(student))
    .sort((a, b) => a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));
  const visibleStudentIds = new Set(students.map(student => student.id));
  const records = new Map((recordRows ?? [])
    .filter(record => visibleStudentIds.has(record.student_id))
    .map(record => [record.student_id, record]));
  const course = division?.courses && !Array.isArray(division.courses)
    ? (division.courses as { name?: string }).name : null;
  const marked = students.filter(student => records.has(student.id)).length;
  const statusCounts = new Map<string, number>();
  for (const record of records.values()) statusCounts.set(record.status, (statusCounts.get(record.status) ?? 0) + 1);

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        <Link href={`/dashboard/${slug}/direction`} className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-violet-700">
          <ArrowLeft size={16}/> Volver al panel directivo
        </Link>
        <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-violet-900 p-7 text-white shadow-sm">
          <div className="flex items-center gap-3">
            <span className="rounded-xl bg-white/10 p-3"><ClipboardList size={23}/></span>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-indigo-100">Supervisión académica · Preceptoría</p>
              <h1 className="mt-1 text-2xl font-bold sm:text-3xl">Planilla detallada de asistencia</h1>
            </div>
          </div>
          <p className="mt-3 text-sm text-indigo-100">{institution.display_name} · {course ?? "Curso"} · {division?.name ?? "División"}</p>
          <p className="mt-1 text-sm text-indigo-100">{new Date(`${session.held_on}T12:00:00`).toLocaleDateString("es-AR", { dateStyle: "full" })} · {session.period_label || "Turno no especificado"}</p>
        </header>

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <div className="flex items-center gap-2"><ShieldCheck size={19}/><div><p className="font-semibold">Consulta de solo lectura</p><p className="text-xs">No hay acciones para editar, guardar ni cerrar esta planilla.</p></div></div>
          <p className="text-sm font-semibold tabular-nums">{marked} de {students.length} alumnos con registro</p>
        </section>

        <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: "Presentes", value: statusCounts.get("present") ?? 0 },
            { label: "Ausentes", value: statusCounts.get("absent") ?? 0 },
            { label: "Llegadas tarde", value: statusCounts.get("late") ?? 0 },
            { label: "Justificadas", value: statusCounts.get("justified") ?? 0 },
            { label: "Retiros", value: statusCounts.get("early_departure") ?? 0 },
            { label: "Media falta", value: statusCounts.get("half_absence") ?? 0 },
          ].map(item => <div key={item.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">{item.label}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{item.value}</p>
          </div>)}
        </section>

        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold text-slate-900">Detalle por alumno</h2>
            <p className="mt-1 text-xs text-slate-500">Los datos corresponden a la matrícula vigente en la fecha de la planilla.</p>
          </div>
          {students.length ? <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-5 py-3">Alumno</th><th className="px-5 py-3">Legajo</th><th className="px-5 py-3">Asistencia</th><th className="px-5 py-3">Observación</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {students.map(student => {
                  const record = records.get(student.id);
                  return <tr key={student.id}>
                    <td className="px-5 py-3 font-medium text-slate-900">{student.last_name} {student.first_name}</td>
                    <td className="px-5 py-3 text-slate-500">{student.student_number || "—"}</td>
                    <td className="px-5 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{record ? statusLabels[record.status] ?? record.status : "Sin registrar"}</span></td>
                    <td className="max-w-sm whitespace-pre-wrap px-5 py-3 text-slate-600">{record?.note || "—"}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div> : <p className="p-8 text-center text-sm text-slate-500">No había alumnos matriculados en esta división para la fecha seleccionada.</p>}
        </section>
        <p className="text-xs text-slate-500">La consulta queda registrada en la auditoría institucional con el usuario, la institución, la división y la planilla consultada.</p>
      </div>
    </main>
  );
}

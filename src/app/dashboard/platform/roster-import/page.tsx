import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileSpreadsheet, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import PlatformGlobalRosterImport from "@/components/admin/platform-global-roster-import";

export const dynamic = "force-dynamic";

type InstitutionOption = {
  id: string;
  display_name: string;
  slug: string;
  status: string;
};

export default async function PlatformRosterImportPage() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) redirect("/login");
  if (!isPlatformSuperAdmin(user)) redirect("/dashboard");

  const rpcClient = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{
      data: unknown;
      error: { message: string } | null;
    }>;
  };
  const { data, error } = await rpcClient.rpc("platform_list_institutions", {
    p_limit: 100,
    p_before: null,
    p_status: null,
    p_search: null,
  });

  const institutions = (Array.isArray(data) ? data : []) as InstitutionOption[];

  return (
    <main className="min-h-screen bg-slate-950 px-3 py-5 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-slate-900/80 p-4 sm:p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-100">
              <FileSpreadsheet size={21} />
            </span>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[.18em] text-violet-200">EDUNEXA GLOBAL · HERRAMIENTA INDEPENDIENTE</p>
              <h1 className="mt-1 text-xl font-bold text-white sm:text-2xl">Importación masiva de padrón institucional</h1>
              <p className="mt-1 text-xs text-slate-400">Panel independiente para cargar y procesar el padrón por etapas, sin saturar el centro global.</p>
            </div>
          </div>
          <Link href="/dashboard/platform#platform-global-identities" className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/10">
            <ArrowLeft size={16} /> Volver al panel global
          </Link>
        </header>

        <div className="flex items-start gap-3 rounded-xl border border-cyan-200/20 bg-cyan-200/[.06] p-4">
          <ShieldCheck size={19} className="mt-0.5 shrink-0 text-cyan-200" />
          <div>
            <p className="text-sm font-semibold text-cyan-100">Acceso exclusivo de Superadministrador</p>
            <p className="mt-1 text-xs leading-5 text-slate-300">Al seleccionar el colegio, el sistema registra automáticamente el motivo, el vencimiento y la operación en la auditoría global. La importación se ejecuta por etapas y conserva las aprobaciones institucionales pendientes.</p>
          </div>
        </div>

        {error ? (
          <div role="alert" className="rounded-xl border border-rose-200/20 bg-rose-200/[.06] p-4 text-sm text-rose-100">
            No se pudo consultar el inventario global de instituciones. No se intenta eludir las políticas de acceso.
          </div>
        ) : (
          <PlatformGlobalRosterImport institutions={institutions} />
        )}
      </div>
    </main>
  );
}

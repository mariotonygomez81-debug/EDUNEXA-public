import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { signOut } from "../../actions";
import PlatformGovernancePanel from "@/components/admin/platform-governance-panel";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ search?: string }> }) {
  const query = await searchParams;
  const initialAuditSearch = (query.search ?? "").trim().slice(0, 120);
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) redirect("/login");
  if (!isPlatformSuperAdmin(user)) redirect("/dashboard");

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-white/10 bg-slate-950/90">
        <div className="mx-auto flex max-w-[1500px] items-center justify-between gap-3 px-5 py-4 lg:px-8">
          <div>
            <p className="text-xs font-bold tracking-[.2em] text-cyan-200">EDUNEXA GLOBAL</p>
            <h1 className="mt-1 text-lg font-bold text-white">Auditoría global</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/dashboard/platform" className="rounded-xl border border-cyan-200/25 px-3 py-2 text-sm font-semibold text-cyan-100 hover:bg-cyan-200/10">← Panel principal</Link>
            <form action={signOut}><button className="rounded-xl border border-white/15 px-3 py-2 text-sm text-slate-200 hover:bg-white/10" type="submit">Cerrar sesión</button></form>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-[1500px] space-y-5 px-5 py-7 lg:px-8">
        <div className="max-w-4xl">
          <p className="text-sm leading-6 text-slate-400">Bitácora global append-only con filtros por institución, acción, actor y resultado; detalle con metadata redactada, paginación y exportación CSV de los eventos cargados.</p>
        </div>
        <PlatformGovernancePanel mode="audit" initialAuditSearch={initialAuditSearch} />
      </div>
    </main>
  );
}

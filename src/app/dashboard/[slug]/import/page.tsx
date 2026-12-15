import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileSpreadsheet } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import InstitutionalImporter from "./importer-client";

export default async function InstitutionalImportPage({params}:{params:Promise<{slug:string}>}) {
 const {slug}=await params;
 const supabase=await createClient();
 const {data:{user}}=await supabase.auth.getUser();
 if(!user) redirect("/login");

 const isSuperadmin=isPlatformSuperAdmin(user);
 let institution:{id:string;display_name:string}|null=null;
 let available:string[]=[];

 if(isSuperadmin){
  // Global Superadmins must resolve the tenant through the audited workspace RPC.
  // A direct institutions SELECT is intentionally avoided because tenant RLS only exposes
  // institutions to active members; Superadmin access must never depend on fake membership.
  const rpc=supabase as unknown as {rpc:(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:{message:string}|null}>};
  const {data:workspace,error:workspaceError}=await rpc.rpc("platform_resolve_institution_workspace_by_slug",{p_slug:slug});
  const state=workspace as {status?:string;identity_mode?:string;institution_id?:string;display_name?:string}|null;
  if(workspaceError||state?.status!=="active"||state.identity_mode!=="global_superadmin"||!state.institution_id) redirect("/dashboard/platform");

  institution={id:state.institution_id,display_name:state.display_name??slug};
  const {data:workspacePermissions,error:permissionsError}=await rpc.rpc("platform_list_workspace_permissions",{p_institution_id:institution.id});
  if(permissionsError||!Array.isArray(workspacePermissions)) redirect("/dashboard/platform");
  available=["institution.manage","students.manage","memberships.manage"].filter(permission=>workspacePermissions.includes(permission));
 }else{
  const {data:ordinaryInstitution}=await supabase.from("institutions").select("id,display_name").eq("slug",slug).eq("status","active").maybeSingle();
  if(!ordinaryInstitution) redirect("/dashboard");
  institution=ordinaryInstitution;
  const {data:membership}=await supabase.from("memberships").select("id").eq("institution_id",institution.id).eq("user_id",user.id).eq("status","active").maybeSingle();
  if(!membership) redirect("/dashboard");
  const permissions=await getMembershipPermissions(supabase,membership.id);
  available=["institution.manage","students.manage","memberships.manage"].filter(permission=>permissions.has(permission));
 }

 if(!institution||!available.length) redirect(isSuperadmin?"/dashboard/platform":"/dashboard/"+slug);
 const {data:academicYearsData}=await supabase.from("academic_years").select("id,name,status,starts_on").eq("institution_id",institution.id).order("starts_on",{ascending:false});
 const academicYears=(academicYearsData??[]).map(year=>({id:year.id,name:year.name,status:year.status,starts_on:year.starts_on}));

 return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-8"><div className="mx-auto max-w-6xl space-y-6">
  <Link href={`/dashboard/${slug}/admin-center`} className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-violet-700"><ArrowLeft size={16}/> Volver al Centro de control</Link>
  <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-violet-900 p-7 text-white shadow-sm sm:p-9">
   <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold tracking-wide text-indigo-100"><FileSpreadsheet size={14}/> HERRAMIENTAS INSTITUCIONALES</span>
   <h1 className="mt-5 text-3xl font-bold tracking-tight">Importación masiva</h1>
   <p className="mt-3 max-w-3xl text-sm leading-6 text-indigo-100">{isSuperadmin?"Importá los CSV y creá cuentas institucionales ficticias sin invitaciones por correo en "+institution.display_name+".":"Previsualizá, validá y cargá archivos CSV por etapas dentro de "+institution.display_name+"."}</p>
  </header>
  <InstitutionalImporter slug={slug} permissions={available} academicYears={academicYears} readOnly={false}/>
 </div></main>;
}

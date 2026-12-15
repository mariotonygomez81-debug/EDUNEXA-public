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
  const {data:context,error:contextError}=await supabase.functions.invoke("manage-institution-users",{body:{action:"resolve_import_context",slug}});
  const state=context as {ok?:boolean;institution?:{id:string;display_name?:string};permissions?:string[]}|null;
  if(contextError||state?.ok!==true||state.institution?.id!=="49a2c80a-6d53-40d9-b93e-4307fa82462b"||!Array.isArray(state.permissions)) redirect("/dashboard/platform");
  institution={id:state.institution.id,display_name:state.institution.display_name??slug};
  available=["institution.manage","students.manage","memberships.manage"].filter(permission=>state.permissions!.includes(permission));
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
   <p className="mt-3 max-w-3xl text-sm leading-6 text-indigo-100">{isSuperadmin?(slug==="01"?"Entorno de prueba controlado: cargá Alumnos, Personal y Tutores ficticios con correos .test en "+institution.display_name+". No se envían invitaciones ni correos.":"Modo de consulta Superadministrador: podés previsualizar el padrón; las escrituras están restringidas a la institución de prueba 01."):"Previsualizá, validá y cargá archivos CSV por etapas dentro de "+institution.display_name+"."}</p>
  </header>
  <InstitutionalImporter slug={slug} permissions={available} academicYears={academicYears} readOnly={isSuperadmin&&slug!=="01"} syntheticOnly={isSuperadmin&&slug==="01"} continueHref={`/dashboard/${slug}/admin-center`}/>
 </div></main>;
}

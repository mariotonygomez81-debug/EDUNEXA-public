import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import InstitutionBackupManager from "./backup-manager";

export default async function InstitutionBackupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (isPlatformSuperAdmin(user)) redirect("/dashboard/platform");

  const { data: institution } = await supabase.from("institutions")
    .select("id,slug,display_name").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) redirect("/dashboard");

  const { data: membership } = await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id)
    .eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) redirect("/dashboard");

  const permissions = await getMembershipPermissions(supabase, membership.id);
  const { data: roleRows } = await supabase.from("membership_roles")
    .select("roles(key)").eq("membership_id", membership.id).eq("institution_id", institution.id);
  const isInstitutionAdmin = (roleRows ?? []).some((row) => {
    const role = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    return role?.key === "institution_admin";
  });
  if (!isInstitutionAdmin || !permissions.has("institution.manage") ||
      !permissions.has("memberships.manage") || !permissions.has("students.read")) {
    redirect(`/dashboard/${slug}`);
  }

  return <InstitutionBackupManager slug={institution.slug} institutionName={institution.display_name}/>;
}

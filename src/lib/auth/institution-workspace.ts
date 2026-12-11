import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMembershipPermissions } from "@/lib/auth/permissions";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export type InstitutionActionContext = {
  supabase: SupabaseServerClient;
  user: { id: string };
  institution: { id: string; slug: string; display_name: string };
  membership: { id: string } | null;
  permissions: Set<string>;
  isSuperadminWorkspace: boolean;
};

/**
 * Resolve an institutional action context without impersonating an institutional member.
 * Global Superadmins must have an active, audited, time-bounded workspace for this institution.
 * Ordinary users continue to require an active membership and the requested permission.
 * Database RLS/RPC authorization remains authoritative for every read and write.
 */
export async function requireInstitutionActionContext(
  slug: string,
  permissionKey: string | string[],
): Promise<InstitutionActionContext> {
  const requiredPermissions = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
  const safeSlug = encodeURIComponent(slug);
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) redirect("/login");

  if (isPlatformSuperAdmin(user)) {
    const client = supabase as unknown as {
      rpc: (name: string, args: Record<string, unknown>) => Promise<{
        data: unknown;
        error: { message: string } | null;
      }>;
    };
    const { data, error } = await client.rpc("platform_resolve_institution_workspace_by_slug", {
      p_slug: slug,
    });
    const workspace = data && typeof data === "object"
      ? data as {
          status?: string;
          identity_mode?: string;
          institution_id?: string;
          institution?: { id?: string; slug?: string; display_name?: string };
        }
      : null;
    const institutionId = workspace?.institution?.id ?? workspace?.institution_id;
    const institutionSlug = workspace?.institution?.slug ?? slug;
    const displayName = workspace?.institution?.display_name;
    if (error || workspace?.status !== "active" ||
        workspace.identity_mode !== "global_superadmin" || !institutionId || !displayName) {
      redirect("/dashboard/platform");
    }
    const { data: permissionData, error: permissionError } = await client.rpc(
      "platform_list_workspace_permissions",
      { p_institution_id: institutionId },
    );
    const permissions = new Set(
      Array.isArray(permissionData)
        ? permissionData.filter((value): value is string => typeof value === "string")
        : [],
    );
    if (permissionError || !requiredPermissions.every((key) => permissions.has(key))) {
      redirect("/dashboard/platform");
    }
    return {
      supabase,
      user,
      institution: { id: institutionId, slug: institutionSlug, display_name: displayName },
      membership: null,
      permissions,
      isSuperadminWorkspace: true,
    };
  }

  const { data: institution } = await supabase.from("institutions")
    .select("id,slug,display_name").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) redirect("/dashboard");
  const { data: membership } = await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id)
    .eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) redirect("/dashboard");
  const permissions = await getMembershipPermissions(supabase, membership.id);
  if (!requiredPermissions.every((key) => permissions.has(key))) {
    redirect(`/dashboard/${safeSlug}`);
  }

  return {
    supabase,
    user,
    institution,
    membership,
    permissions,
    isSuperadminWorkspace: false,
  };
}

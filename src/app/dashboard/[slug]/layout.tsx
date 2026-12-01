import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import SuperadminWorkspaceBanner from "@/components/admin/superadmin-workspace-banner";

export const dynamic = "force-dynamic";

type WorkspaceResolution = {
  workspace_id?: string;
  institution_id?: string;
  reason?: string;
  status?: string;
  expires_at?: string;
  identity_mode?: string;
  institution?: { id?: string; display_name?: string; slug?: string };
};

export default async function InstitutionWorkspaceLayout({
  children, params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return children;

  if (!isPlatformSuperAdmin(user)) return children;

  const client = supabase as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  };
  const { data, error } = await client.rpc("platform_resolve_institution_workspace_by_slug", { p_slug: slug });
  if (error) return children;
  const workspace = data && typeof data === "object" ? data as WorkspaceResolution : null;
  if (!workspace || workspace.identity_mode !== "global_superadmin" || workspace.status !== "active"
    || !workspace.workspace_id || !workspace.expires_at || !workspace.institution?.display_name) {
    redirect("/dashboard/platform");
  }

  return <>
    <SuperadminWorkspaceBanner
      workspaceId={workspace.workspace_id}
      institutionName={workspace.institution.display_name}
      expiresAt={workspace.expires_at}
    />
    {children}
  </>;
}

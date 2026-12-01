"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { requireInstitutionActionContext } from "@/lib/auth/institution-workspace";

function field(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

async function auditRejectedPrefectAction(supabase: Awaited<ReturnType<typeof createClient>>, slug: string, action: "prefect_novelties.create" | "prefect_novelties.update") {
  const { error } = await supabase.rpc("platform_audit_rejected_module_action", {
    p_module_key: "prefect_novelties", p_action_key: action,
    p_institution_slug: slug.slice(0, 80),
    p_request_id: `superadmin-prefect-${crypto.randomUUID()}`,
  });
  return !error;
}

async function auditInvalidPrefectAttempt(slug: string, action: "prefect_novelties.create" | "prefect_novelties.update") {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !isPlatformSuperAdmin(user)) return;
  await auditRejectedPrefectAction(supabase, slug, action);
}

async function getContext(slug: string, action: "prefect_novelties.create" | "prefect_novelties.update") {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (isPlatformSuperAdmin(user)) {
    const { data: workspace, error: workspaceError } = await supabase.rpc(
      "platform_resolve_institution_workspace_by_slug", { p_slug: slug },
    );
    const resolved = workspace && typeof workspace === "object"
      ? workspace as { status?: string; identity_mode?: string }
      : null;
    if (workspaceError || resolved?.status !== "active" || resolved.identity_mode !== "global_superadmin") {
      const { error: auditError } = await supabase.rpc("platform_audit_rejected_module_action", {
        p_module_key: "prefect_novelties", p_action_key: action,
        p_institution_slug: slug.slice(0, 80),
        p_request_id: `superadmin-prefect-${crypto.randomUUID()}`,
      });
      redirect(`/dashboard/${encodeURIComponent(slug)}/prefect/novelties?error=${auditError ? "audit" : "read_only"}`);
    }
  }
  return requireInstitutionActionContext(slug, "prefect_notes.manage");
}

export async function createPrefectNovelty(formData: FormData) {
  const slug = field(formData, "slug");
  const divisionId = field(formData, "division_id");
  const studentSelection = field(formData, "student_id");
  const [selectedDivisionId, studentId] = studentSelection ? studentSelection.split("|") : ["", ""];
  const category = field(formData, "category");
  const title = field(formData, "title");
  const description = field(formData, "description");
  const eventDate = field(formData, "event_date");
  const superadminReason = field(formData, "superadmin_reason");
  const categories = ["convivencia","asistencia","academica","familia","salud","otra"];
  if (!slug || !divisionId || (studentId && selectedDivisionId !== divisionId) || !categories.includes(category) ||
      title.length < 3 || title.length > 120 ||
      !description || description.length > 5000 ||
      (eventDate && !/^\d{4}-\d{2}-\d{2}$/.test(eventDate))) {
    await auditInvalidPrefectAttempt(slug, "prefect_novelties.create");
    redirect(`/dashboard/${encodeURIComponent(slug)}/prefect/novelties?error=invalid`);
  }
  const { supabase, user, institution, isSuperadminWorkspace } = await getContext(slug, "prefect_novelties.create");
  if (isSuperadminWorkspace) {
    if (superadminReason.length < 12 || superadminReason.length > 1000) {
      const audited = await auditRejectedPrefectAction(supabase, slug, "prefect_novelties.create");
      redirect(`/dashboard/${slug}/prefect/novelties?error=${audited ? "reason" : "audit"}`);
    }
    const platformRpc = supabase as unknown as {
      rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const { data, error } = await platformRpc.rpc("platform_create_prefect_novelty", {
      p_institution_id: institution.id, p_division_id: divisionId, p_student_id: studentId || null,
      p_category: category, p_title: title, p_description: description,
      p_event_date: eventDate || new Date().toISOString().slice(0,10), p_reason: superadminReason,
      p_request_id: `superadmin-prefect-create-${crypto.randomUUID()}`,
    });
    if (error || !data) {
      const audited = await auditRejectedPrefectAction(supabase, slug, "prefect_novelties.create");
      redirect(`/dashboard/${slug}/prefect/novelties?error=${audited ? "save" : "audit"}`);
    }
    revalidatePath(`/dashboard/${slug}/prefect/novelties`);
    redirect(`/dashboard/${slug}/prefect/novelties?saved=1`);
  }
  const { error } = await supabase.from("prefect_novelties").insert({
    institution_id: institution.id,
    division_id: divisionId,
    student_id: studentId || null,
    category,
    title,
    description,
    event_date: eventDate || new Date().toISOString().slice(0,10),
    created_by: user.id,
  });
  if (error) redirect(`/dashboard/${slug}/prefect/novelties?error=save`);
  revalidatePath(`/dashboard/${slug}/prefect/novelties`);
  redirect(`/dashboard/${slug}/prefect/novelties?saved=1`);
}

export async function updatePrefectNovelty(formData: FormData) {
  const slug = field(formData, "slug");
  const id = field(formData, "novelty_id");
  const status = field(formData, "status");
  const followUp = field(formData, "follow_up");
  const superadminReason = field(formData, "superadmin_reason");
  if (!slug || !id || !["open","in_progress","resolved"].includes(status) || followUp.length > 3000) {
    await auditInvalidPrefectAttempt(slug, "prefect_novelties.update");
    redirect(`/dashboard/${encodeURIComponent(slug)}/prefect/novelties?error=invalid`);
  }
  const { supabase, institution, isSuperadminWorkspace } = await getContext(slug, "prefect_novelties.update");
  if (isSuperadminWorkspace) {
    if (superadminReason.length < 12 || superadminReason.length > 1000) {
      const audited = await auditRejectedPrefectAction(supabase, slug, "prefect_novelties.update");
      redirect(`/dashboard/${slug}/prefect/novelties?error=${audited ? "reason" : "audit"}`);
    }
    const platformRpc = supabase as unknown as {
      rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    };
    const { data, error } = await platformRpc.rpc("platform_update_prefect_novelty", {
      p_institution_id: institution.id, p_novelty_id: id, p_status: status,
      p_follow_up: followUp || null, p_reason: superadminReason,
      p_request_id: `superadmin-prefect-update-${crypto.randomUUID()}`,
    });
    if (error || !data) {
      const audited = await auditRejectedPrefectAction(supabase, slug, "prefect_novelties.update");
      redirect(`/dashboard/${slug}/prefect/novelties?error=${audited ? "save" : "audit"}`);
    }
    revalidatePath(`/dashboard/${slug}/prefect/novelties`);
    redirect(`/dashboard/${slug}/prefect/novelties?updated=1`);
  }
  const { error } = await supabase.from("prefect_novelties")
    .update({ status, follow_up: followUp || null })
    .eq("id", id).eq("institution_id", institution.id);
  if (error) redirect(`/dashboard/${slug}/prefect/novelties?error=save`);
  revalidatePath(`/dashboard/${slug}/prefect/novelties`);
  redirect(`/dashboard/${slug}/prefect/novelties?updated=1`);
}

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";

function value(formData: FormData, key: string) {
  const item = formData.get(key);
  return typeof item === "string" ? item.trim() : "";
}

async function auditRejectedSuperadminAction(
  supabase: Awaited<ReturnType<typeof createClient>>,
  slug: string,
  action: "appointments.respond" | "appointments.create" | "appointments.update_invalid" | "appointments.update",
) {
  const { error } = await supabase.rpc("platform_audit_rejected_module_action", {
    p_module_key: "appointments",
    p_action_key: action,
    p_institution_slug: slug.slice(0, 80),
    p_request_id: `superadmin-appointments-${crypto.randomUUID()}`,
  });
  return !error;
}

async function authenticatedActionClient() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return { supabase, user };
}

export async function respondToAppointment(formData: FormData) {
  const slug = value(formData, "slug");
  const appointmentId = value(formData, "appointment_id");
  const response = value(formData, "response");
  const path = `/dashboard/${encodeURIComponent(slug)}/appointments`;
  const { supabase, user } = await authenticatedActionClient();
  if (isPlatformSuperAdmin(user)) {
    const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.respond");
    redirect(`${path}?error=${audited ? "read_only" : "audit"}`);
  }
  if (!/^[a-z0-9-]{2,80}$/i.test(slug) ||
      !/^[0-9a-f-]{36}$/i.test(appointmentId) ||
      !["confirmed", "rejected"].includes(response)) {
    redirect(`${path}?error=invalid`);
  }
  const { data, error } = await supabase.rpc("respond_teacher_guardian_appointment", {
    p_appointment_id: appointmentId,
    p_response: response,
  });
  if (error || !data) redirect(`${path}?error=response`);
  revalidatePath(path);
  revalidatePath(`/dashboard/${slug}/portal`);
  redirect(`${path}?updated=1`);
}

export async function updateAppointmentStatus(formData: FormData) {
  const slug = value(formData, "slug");
  const appointmentId = value(formData, "appointment_id");
  const status = value(formData, "status");
  const path = `/dashboard/${encodeURIComponent(slug)}/appointments`;
  const { supabase, user } = await authenticatedActionClient();
  if (!/^[a-z0-9-]{2,80}$/i.test(slug) ||
      !/^[0-9a-f-]{36}$/i.test(appointmentId) ||
      !["completed", "cancelled"].includes(status)) {
    if (isPlatformSuperAdmin(user)) {
      const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.update_invalid");
      redirect(`${path}?error=${audited ? "invalid" : "audit"}`);
    }
    redirect(`${path}?error=invalid`);
  }

  if (isPlatformSuperAdmin(user)) {
    // Resolve the active workspace explicitly so rejected attempts are still
    // appended to the platform audit log when the workspace is absent/expired.
    const { data: workspaceData, error: workspaceError } = await supabase.rpc(
      "platform_resolve_institution_workspace_by_slug",
      { p_slug: slug },
    );
    const workspace = workspaceData && typeof workspaceData === "object"
      ? workspaceData as {
          status?: string;
          identity_mode?: string;
          institution?: { id?: string };
          institution_id?: string;
        }
      : null;
    const institutionId = workspace?.institution?.id ?? workspace?.institution_id;
    if (workspaceError || workspace?.status !== "active" ||
        workspace.identity_mode !== "global_superadmin" || !institutionId) {
      const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.update");
      redirect(`src/app/dashboard/[slug]/appointments/actions.ts?error=${audited ? "read_only" : "audit"}`);
    }

    const reason = value(formData, "superadmin_reason");
    if (reason.length < 12 || reason.length > 1000) {
      const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.update_invalid");
      redirect(`src/app/dashboard/[slug]/appointments/actions.ts?error=${audited ? "reason" : "audit"}`);
    }
    const { data, error } = await supabase.rpc("platform_update_workspace_appointment", {
      p_institution_id: institutionId,
      p_appointment_id: appointmentId,
      p_status: status,
      p_reason: reason,
      p_request_id: `superadmin-appointment-${crypto.randomUUID()}`,
    });
    if (error || !data) {
      const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.update");
      redirect(`${path}?error=${audited ? "status" : "audit"}`);
    }
    revalidatePath(path);
    redirect(`${path}?updated=1`);
  }
  const { data: institution } = await supabase.from("institutions")
    .select("id").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) redirect("/dashboard");
  const { data: membership } = await supabase.from("memberships").select("id")
    .eq("institution_id", institution.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) redirect("/dashboard");
  const { data: roleRows } = await supabase.from("membership_roles")
    .select("roles(key)").eq("institution_id", institution.id).eq("membership_id", membership.id);
  const roleKeys = (roleRows ?? []).map((row) => row.roles?.key);
  const isPrefect = roleKeys.includes("prefect");
  if (!isPrefect && !roleKeys.includes("teacher")) redirect(`/dashboard/${slug}`);
  const { data, error } = await supabase.rpc(
    isPrefect ? "update_prefect_guardian_appointment" : "update_teacher_guardian_appointment",
    { p_appointment_id: appointmentId, p_status: status },
  );
  if (error || !data) redirect(`${path}?error=status`);
  revalidatePath(path);
  redirect(`${path}?updated=1`);
}

export async function createAppointment(formData: FormData) {
  const slug = String(formData.get("slug") ?? "").trim();
  const contact = String(formData.get("contact") ?? "").trim();
  const scheduledAt = String(formData.get("scheduled_at") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  const path = `/dashboard/${encodeURIComponent(slug)}/appointments`;
  const { supabase, user } = await authenticatedActionClient();
  if (isPlatformSuperAdmin(user)) {
    const audited = await auditRejectedSuperadminAction(supabase, slug, "appointments.create");
    redirect(`/dashboard/${encodeURIComponent(slug)}/appointments/new?error=${audited ? "read_only" : "audit"}`);
  }
  const match = /^([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(contact);
  if (!/^[a-z0-9-]{2,80}$/i.test(slug) || !match ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledAt) ||
      reason.length < 3 || reason.length > 1000) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/appointments/new?error=invalid`);
  }

  // Colegio Demo uses Argentina local time (UTC-03:00).
  const scheduledDate = new Date(`${scheduledAt}:00-03:00`);
  if (!Number.isFinite(scheduledDate.getTime()) || scheduledDate.getTime() <= Date.now()) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/appointments/new?error=date`);
  }

  const { data: institution } = await supabase.from("institutions")
    .select("id").eq("slug", slug).eq("status", "active").maybeSingle();
  if (!institution) redirect("/dashboard");
  const { data: membership } = await supabase.from("memberships")
    .select("id").eq("institution_id", institution.id)
    .eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) redirect("/dashboard");
  const { data: roles } = await supabase.from("membership_roles")
    .select("roles(key)").eq("membership_id", membership.id).eq("institution_id", institution.id);
  const roleKeys = (roles ?? []).map((row) => row.roles?.key);
  const isTeacher = roleKeys.includes("teacher");
  const isPrefect = roleKeys.includes("prefect");
  if (!isTeacher && !isPrefect) redirect(`/dashboard/${slug}`);

  const { error } = await supabase.rpc(
    isPrefect ? "create_prefect_guardian_appointment" : "create_teacher_guardian_appointment",
    {
      p_student_id: match[1],
      p_guardian_membership_id: match[2],
      p_scheduled_at: scheduledDate.toISOString(),
      p_reason: reason,
    },
  );
  if (error) redirect(`/dashboard/${slug}/appointments/new?error=save`);
  revalidatePath(path);
  redirect(`${path}?created=1`);
}

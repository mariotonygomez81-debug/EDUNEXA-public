"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isPlatformSuperAdmin } from "@/lib/auth/platform-admin";
import { requireInstitutionActionContext } from "@/lib/auth/institution-workspace";

function value(formData: FormData, key: string) {
  const item = formData.get(key);
  return typeof item === "string" ? item.trim() : "";
}

async function auditRejectedAdministrativeAction(supabase: Awaited<ReturnType<typeof createClient>>, slug: string, action: "administrative_records.create" | "administrative_records.update") {
  const { error } = await supabase.rpc("platform_audit_rejected_module_action", {
    p_module_key: "administrative_records", p_action_key: action,
    p_institution_slug: slug.slice(0, 80),
    p_request_id: `superadmin-administrative-${crypto.randomUUID()}`,
  });
  return !error;
}

async function auditInvalidAdministrativeAttempt(slug: string, action: "administrative_records.create" | "administrative_records.update") {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !isPlatformSuperAdmin(user)) return;
  await auditRejectedAdministrativeAction(supabase, slug, action);
}

async function context(slug: string, action: "administrative_records.create" | "administrative_records.update") {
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
        p_module_key: "administrative_records", p_action_key: action,
        p_institution_slug: slug.slice(0, 80),
        p_request_id: `superadmin-administrative-${crypto.randomUUID()}`,
      });
      redirect(`/dashboard/${encodeURIComponent(slug)}/administrative?error=${auditError ? "audit" : "read_only"}`);
    }
  }
  return requireInstitutionActionContext(slug, "administrative_records.manage");
}

const categories = ["documentacion","tramites","personal","compras","mantenimiento","inventario","otro"];
const statuses = ["open","in_progress","closed"];

function isValidDate(value: string) {
  if (!(/^\d{4}-\d{2}-\d{2}$/).test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function createAdministrativeRecord(formData: FormData) {
  const slug=value(formData,"slug");
  const category=value(formData,"category");
  const recordCode=value(formData,"record_code");
  const title=value(formData,"title");
  const description=value(formData,"description");
  const recordDate=value(formData,"record_date");
  const dueDate=value(formData,"due_date");
  const superadminReason=value(formData,"superadmin_reason");
  if (!slug || !categories.includes(category) || title.length<3 || title.length>160 ||
      !description || description.length>5000 || recordCode.length>50 ||
      !isValidDate(recordDate) ||
      (dueDate && (!isValidDate(dueDate) || dueDate<recordDate))) {
    await auditInvalidAdministrativeAttempt(slug, "administrative_records.create");
    redirect(`/dashboard/${encodeURIComponent(slug)}/administrative?error=invalid`);
  }
  const {supabase,user,institution,membership,isSuperadminWorkspace}=await context(slug, "administrative_records.create");
  if(isSuperadminWorkspace){
    if(superadminReason.length<12||superadminReason.length>1000) { const audited=await auditRejectedAdministrativeAction(supabase,slug,"administrative_records.create"); redirect(`/dashboard/${slug}/administrative?error=${audited?"reason":"audit"}`); }
    const {error}=await supabase.rpc("platform_create_administrative_record",{
      p_institution_id:institution.id,p_category:category,p_record_code:recordCode||null,
      p_title:title,p_description:description,p_record_date:recordDate,p_due_date:dueDate||null,
      p_reason:superadminReason,p_request_id:`superadmin-admin-create-${crypto.randomUUID()}`,
    });
    if(error) { const audited=await auditRejectedAdministrativeAction(supabase,slug,"administrative_records.create"); redirect(`/dashboard/${slug}/administrative?error=${audited?"save":"audit"}`); }
  }else{
    const {error}=await supabase.from("administrative_records").insert({
      institution_id:institution.id,created_by_membership_id:membership!.id,created_by_user_id:user.id,
      category,record_code:recordCode||null,title,description,record_date:recordDate,due_date:dueDate||null,status:"open",
    });
    if(error) redirect(`/dashboard/${slug}/administrative?error=save`);
  }
  revalidatePath(`/dashboard/${slug}/administrative`);
  redirect(`/dashboard/${slug}/administrative?created=1`);
}

export async function updateAdministrativeRecord(formData: FormData) {
  const slug=value(formData,"slug");
  const id=value(formData,"record_id");
  const status=value(formData,"status");
  const resolutionNotes=value(formData,"resolution_notes");
  const superadminReason=value(formData,"superadmin_reason");
  if(!slug || !id || !statuses.includes(status) || resolutionNotes.length>3000) {
    await auditInvalidAdministrativeAttempt(slug, "administrative_records.update");
    redirect(`/dashboard/${encodeURIComponent(slug)}/administrative?error=invalid`);
  }
  const {supabase,user,institution,membership,isSuperadminWorkspace}=await context(slug, "administrative_records.update");
  if(isSuperadminWorkspace){
    if(superadminReason.length<12||superadminReason.length>1000) { const audited=await auditRejectedAdministrativeAction(supabase,slug,"administrative_records.update"); redirect(`/dashboard/${slug}/administrative?error=${audited?"reason":"audit"}`); }
    const {error}=await supabase.rpc("platform_update_administrative_record",{
      p_institution_id:institution.id,p_record_id:id,p_status:status,p_resolution_notes:resolutionNotes||null,
      p_reason:superadminReason,p_request_id:`superadmin-admin-update-${crypto.randomUUID()}`,
    });
    if(error) { const audited=await auditRejectedAdministrativeAction(supabase,slug,"administrative_records.update"); redirect(`/dashboard/${slug}/administrative?error=${audited?"update":"audit"}`); }
  }else{
    const {error}=await supabase.from("administrative_records").update({
      status,resolution_notes:resolutionNotes||null,updated_by_membership_id:membership!.id,updated_by_user_id:user.id,
    }).eq("id",id).eq("institution_id",institution.id);
    if(error) redirect(`/dashboard/${slug}/administrative?error=update`);
  }
  revalidatePath(`/dashboard/${slug}/administrative`);
  redirect(`/dashboard/${slug}/administrative?updated=1`);
}

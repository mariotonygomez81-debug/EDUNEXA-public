"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireInstitutionActionContext } from "@/lib/auth/institution-workspace";

function field(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

async function adminContext(slug: string) {
  const context = await requireInstitutionActionContext(slug, "institution.manage");
  if (context.isSuperadminWorkspace) {
    if (!context.permissions.has("academic_calendar.manage")) {
      redirect("/dashboard/platform");
    }
  } else {
    if (!context.membership) redirect("/dashboard");
    const { data: roles } = await context.supabase.from("membership_roles")
      .select("roles(key)").eq("membership_id", context.membership.id);
    if (!(roles ?? []).some((row) => row.roles?.key === "institution_admin")) {
      redirect(`/dashboard/${slug}`);
    }
  }
  return { supabase: context.supabase, institution: context.institution };
}

export async function createAcademicYear(formData: FormData) {
  const slug = field(formData, "slug");
  const name = field(formData, "name");
  const startsOn = field(formData, "starts_on");
  const endsOn = field(formData, "ends_on");
  const status = field(formData, "status");
  if (!slug || name.length < 2 || name.length > 80 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(startsOn) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(endsOn) ||
      endsOn <= startsOn || !["planned", "active", "closed"].includes(status)) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/settings/academic-calendar?error=year_invalid`);
  }
  const { supabase, institution } = await adminContext(slug);
  const { data: overlaps } = await supabase.from("academic_years").select("id")
    .eq("institution_id", institution.id).lte("starts_on", endsOn).gte("ends_on", startsOn);
  if (overlaps?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=year_overlap`);
  const { data: periodsOutsideYear } = await supabase.from("grading_periods")
    .select("id,starts_on,ends_on").eq("institution_id", institution.id)
    .eq("academic_year_id", id);
  if ((periodsOutsideYear ?? []).some((period) => period.starts_on < startsOn || period.ends_on > endsOn)) {
    redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_range`);
  }
  if (status === "active") {
    const { data: activeYears } = await supabase.from("academic_years").select("id")
      .eq("institution_id", institution.id).eq("status", "active");
    if (activeYears?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=active_year_exists`);
  }
  const { error } = await supabase.from("academic_years").insert({
    institution_id: institution.id, name, starts_on: startsOn, ends_on: endsOn, status,
  });
  if (error) redirect(`/dashboard/${slug}/settings/academic-calendar?error=year_save`);
  revalidatePath(`/dashboard/${slug}/settings/academic-calendar`);
  redirect(`/dashboard/${slug}/settings/academic-calendar?created=year`);
}

export async function createGradingPeriod(formData: FormData) {
  const slug = field(formData, "slug");
  const academicYearId = field(formData, "academic_year_id");
  const name = field(formData, "name");
  const startsOn = field(formData, "starts_on");
  const endsOn = field(formData, "ends_on");
  const sortOrder = Number(field(formData, "sort_order") || "0");
  if (!slug || !academicYearId || name.length < 2 || name.length > 80 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(startsOn) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(endsOn) ||
      endsOn < startsOn || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/settings/academic-calendar?error=period_invalid`);
  }
  const { supabase, institution } = await adminContext(slug);
  const { data: year } = await supabase.from("academic_years")
    .select("id,starts_on,ends_on").eq("id", academicYearId)
    .eq("institution_id", institution.id).maybeSingle();
  if (!year || startsOn < year.starts_on || endsOn > year.ends_on) {
    redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_range`);
  }
  const { data: overlaps } = await supabase.from("grading_periods").select("id")
    .eq("institution_id", institution.id).eq("academic_year_id", academicYearId)
    .lte("starts_on", endsOn).gte("ends_on", startsOn);
  if (overlaps?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_overlap`);
  const { error } = await supabase.from("grading_periods").insert({
    institution_id: institution.id, academic_year_id: academicYearId,
    name, starts_on: startsOn, ends_on: endsOn, sort_order: sortOrder,
  });
  if (error) redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_save`);
  revalidatePath(`/dashboard/${slug}/settings/academic-calendar`);
  revalidatePath(`/dashboard/${slug}/grades`);
  redirect(`/dashboard/${slug}/settings/academic-calendar?created=period`);
}

export async function updateAcademicYear(formData: FormData) {
  const slug = field(formData, "slug");
  const id = field(formData, "id");
  const name = field(formData, "name");
  const startsOn = field(formData, "starts_on");
  const endsOn = field(formData, "ends_on");
  const status = field(formData, "status");
  if (!slug || !id || name.length < 2 || name.length > 80 ||
      !/^\\d{4}-\\d{2}-\\d{2}$/.test(startsOn) ||
      !/^\\d{4}-\\d{2}-\\d{2}$/.test(endsOn) ||
      endsOn <= startsOn || !["planned", "active", "closed"].includes(status)) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/settings/academic-calendar?error=year_invalid`);
  }
  const { supabase, institution } = await adminContext(slug);
  const { data: overlaps } = await supabase.from("academic_years").select("id")
    .eq("institution_id", institution.id).neq("id", id)
    .lte("starts_on", endsOn).gte("ends_on", startsOn);
  if (overlaps?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=year_overlap`);
  if (status === "active") {
    const { data: activeYears } = await supabase.from("academic_years").select("id")
      .eq("institution_id", institution.id).eq("status", "active").neq("id", id);
    if (activeYears?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=active_year_exists`);
  }
  const { error } = await supabase.from("academic_years").update({
    name, starts_on: startsOn, ends_on: endsOn, status,
  }).eq("id", id).eq("institution_id", institution.id);
  if (error) redirect(`/dashboard/${slug}/settings/academic-calendar?error=year_save`);
  revalidatePath(`/dashboard/${slug}/settings/academic-calendar`);
  redirect(`/dashboard/${slug}/settings/academic-calendar?updated=year`);
}

export async function updateGradingPeriod(formData: FormData) {
  const slug = field(formData, "slug");
  const id = field(formData, "id");
  const academicYearId = field(formData, "academic_year_id");
  const name = field(formData, "name");
  const startsOn = field(formData, "starts_on");
  const endsOn = field(formData, "ends_on");
  const sortOrder = Number(field(formData, "sort_order") || "0");
  if (!slug || !id || !academicYearId || name.length < 2 || name.length > 80 ||
      !/^\\d{4}-\\d{2}-\\d{2}$/.test(startsOn) ||
      !/^\\d{4}-\\d{2}-\\d{2}$/.test(endsOn) ||
      endsOn < startsOn || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100) {
    redirect(`/dashboard/${encodeURIComponent(slug)}/settings/academic-calendar?error=period_invalid`);
  }
  const { supabase, institution } = await adminContext(slug);
  const { data: year } = await supabase.from("academic_years")
    .select("id,starts_on,ends_on").eq("id", academicYearId)
    .eq("institution_id", institution.id).maybeSingle();
  if (!year || startsOn < year.starts_on || endsOn > year.ends_on) {
    redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_range`);
  }
  const { data: overlaps } = await supabase.from("grading_periods").select("id")
    .eq("institution_id", institution.id).eq("academic_year_id", academicYearId)
    .neq("id", id).lte("starts_on", endsOn).gte("ends_on", startsOn);
  if (overlaps?.length) redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_overlap`);
  const { error } = await supabase.from("grading_periods").update({
    academic_year_id: academicYearId, name, starts_on: startsOn,
    ends_on: endsOn, sort_order: sortOrder,
  }).eq("id", id).eq("institution_id", institution.id).eq("status", "open");
  if (error) redirect(`/dashboard/${slug}/settings/academic-calendar?error=period_save`);
  revalidatePath(`/dashboard/${slug}/settings/academic-calendar`);
  revalidatePath(`/dashboard/${slug}/grades`);
  redirect(`/dashboard/${slug}/settings/academic-calendar?updated=period`);
}

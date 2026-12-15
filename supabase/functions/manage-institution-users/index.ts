import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}")["default"] ??
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!serviceKey) throw new Error("Missing Supabase server secret.");

const admin = createClient(supabaseUrl, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const directorSubprofiles = new Set([
  "rector", "vicerrector", "director_proyectos",
  "director_deportes", "representante_legal", "pedagoga",
]);
const allowedRoles = new Set([
  "institution_admin", "director", "administrative", "teacher",
  "prefect", "student", "guardian",
]);
const appUrl = Deno.env.get("EDUNEXA_APP_URL") ?? "https://edunexa-tutor-preview.onrender.com";
const allowedOrigins = new Set([
  new URL(appUrl).origin,
  "https://edunexa-tutor-preview.onrender.com",
  "http://localhost:3000",
]);

function response(data: unknown, status = 200, origin = "") {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
  if (allowedOrigins.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return new Response(JSON.stringify(data), { status, headers });
}
function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function clean(value: unknown, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Resolve the workspace with the caller's JWT, not the service-role identity.
 * The RPC enforces global Superadmin status, actor ownership, institution scope,
 * active status and expiry, and appends the platform audit event.
 */
async function requireActiveSuperadminWorkspace(token: string, slug: string, institutionId: string, requiredPermission = "memberships.manage") {
  const actorScoped = createClient(supabaseUrl, serviceKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await actorScoped.rpc("platform_resolve_institution_workspace_by_slug", {
    p_slug: slug,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return false;
  const workspace = data as Record<string, unknown>;
  const expiresAt = typeof workspace.expires_at === "string"
    ? Date.parse(workspace.expires_at)
    : Number.NaN;
  const workspaceIsActive = workspace.status === "active"
    && workspace.identity_mode === "global_superadmin"
    && workspace.institution_id === institutionId
    && typeof workspace.workspace_id === "string"
    && /^[0-9a-f-]{36}$/i.test(workspace.workspace_id)
    && Number.isFinite(expiresAt)
    && expiresAt > Date.now()
    && typeof workspace.reason === "string"
    && workspace.reason.trim().length >= 12;
  if (!workspaceIsActive) return false;

  const { data: permissions, error: permissionsError } = await actorScoped.rpc(
    "platform_list_workspace_permissions",
    { p_institution_id: institutionId },
  );
  return !permissionsError
    && Array.isArray(permissions)
    && permissions.includes(requiredPermission);
}
async function getActiveSuperadminWorkspacePermissions(token: string, institutionId: string): Promise<string[] | null> {
  const actorScoped = createClient(supabaseUrl, serviceKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await actorScoped.rpc("platform_list_workspace_permissions", {
    p_institution_id: institutionId,
  });
  return !error && Array.isArray(data) ? data as string[] : null;
}
async function requireActiveSuperadminWorkspaceReadOnly(token: string, institutionId: string, requiredPermission = "memberships.manage") {
  const permissions = await getActiveSuperadminWorkspacePermissions(token, institutionId);
  return Boolean(permissions?.includes(requiredPermission));
}
async function audit(institutionId: string, actorId: string, action: string, entityId: string, metadata: Record<string, unknown>) {
  const { error } = await admin.from("audit_logs").insert({
    institution_id: institutionId, actor_user_id: actorId,
    action, entity_type: "membership", entity_id: entityId, metadata,
  });
  if (error) throw error;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return response({ ok: true }, 200, origin);
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405, origin);

  try {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return response({ error: "Authentication required." }, 401, origin);
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    const actor = authData.user;
    if (authError || !actor || actor.is_anonymous) return response({ error: "Invalid session." }, 401, origin);

    const body = await req.json();
    const action = clean(body.action, 40);
    if (actor.app_metadata?.platform_role === "superadmin" && action === "invite") {
      return response({ error: "Las invitaciones por correo están deshabilitadas para el Superadministrador." }, 403, origin);
    }
    const slug = clean(body.slug, 80);
    if (!slug) return response({ error: "Institution is required." }, 400, origin);

    const { data: institution, error: institutionError } = await admin
      .from("institutions").select("id,display_name,status").eq("slug", slug).single();
    if (institutionError || !institution || institution.status !== "active") {
      return response({ error: "Institution not found or inactive." }, 404, origin);
    }

    if (action === "resolve_import_context") {
      if (actor.app_metadata?.platform_role !== "superadmin") {
        return response({ error: "La resolución de contexto de importación requiere identidad Superadministrador." }, 403, origin);
      }
      const permissions = await getActiveSuperadminWorkspacePermissions(token, institution.id);
      if (!permissions?.includes("memberships.manage")) {
        return response({ error: "Se requiere un contexto Superadministrador activo con memberships.manage." }, 403, origin);
      }
      return response({ ok: true, institution: { id: institution.id, display_name: institution.display_name, slug }, permissions }, 200, origin);
    }

    const superadminImportAction = actor.app_metadata?.platform_role === "superadmin"
      && ["list_import_roles", "validate_import_rows", "list"].includes(action);
    if (superadminImportAction) {
      const workspaceAuthorized = await requireActiveSuperadminWorkspaceReadOnly(token, institution.id);
      if (!workspaceAuthorized) {
        return response({
          error: "Se requiere un contexto institucional Superadministrador activo, vigente y auditado para esta operación.",
        }, 403, origin);
      }
    }

    if (action === "create_synthetic_user") {
      // Direct, no-email provisioning for controlled .test datasets only.
      // The returned password is shown once to the importing administrator.
      const reason = clean(body.reason, 1000);
      const email = clean(body.email, 254).toLowerCase();
      const firstName = clean(body.first_name, 80);
      const lastName = clean(body.last_name, 80);
      const externalId = clean(body.external_id, 128);
      const roleKey = clean(body.role_key, 40);
      const subprofile = clean(body.director_subprofile, 40);
      const studentId = clean(body.student_id, 80);
      if (!/^[^\s@]+@[^\s@]+\.test$/.test(email) || firstName.length < 2 ||
        lastName.length < 2 || !externalId || reason.length < 12 ||
        !allowedRoles.has(roleKey) ||
        (roleKey === "director" && !directorSubprofiles.has(subprofile)) ||
        (roleKey === "student" && !studentId)) {
        return response({ error: "Se requieren email .test, nombre, apellido, identificador externo, motivo y perfil válidos; los alumnos deben incluir student_id." }, 400, origin);
      }

      let authorized = false;
      if (actor.app_metadata?.platform_role === "superadmin") {
        authorized = slug === "01" && institution.id === "49a2c80a-6d53-40d9-b93e-4307fa82462b"
          && email.endsWith(".test")
          && await requireActiveSuperadminWorkspaceReadOnly(token, institution.id, "memberships.manage")
          && (roleKey !== "student" || await requireActiveSuperadminWorkspaceReadOnly(token, institution.id, "students.manage"));
      } else {
        const { data: actorMembership, error: actorMembershipError } = await admin.from("memberships")
          .select("id").eq("institution_id", institution.id).eq("user_id", actor.id).eq("status", "active").maybeSingle();
        if (!actorMembershipError && actorMembership) {
          const { data: actorRoles, error: actorRolesError } = await admin.from("membership_roles")
            .select("role_id").eq("membership_id", actorMembership.id);
          if (actorRolesError) throw actorRolesError;
          const ids = (actorRoles ?? []).map((item) => item.role_id);
          const { data: grants, error: grantsError } = await admin.from("role_permissions")
            .select("permissions!inner(key)").in("role_id", ids);
          if (grantsError) throw grantsError;
          authorized = (grants ?? []).some((g) => firstRelation(g.permissions)?.key === "memberships.manage");
        }
      }
      if (!authorized) return response({ error: "Se requiere contexto Superadministrador auditado o permiso institucional memberships.manage." }, 403, origin);

      const { data: role, error: roleError } = await admin.from("roles").select("id,key").eq("key", roleKey).maybeSingle();
      if (roleError) throw roleError;
      if (!role) return response({ error: "El perfil solicitado no existe en el catálogo de roles." }, 400, origin);
      if (roleKey === "student") {
        const { data: student, error: studentError } = await admin.from("students").select("id")
          .eq("id", studentId).eq("institution_id", institution.id).maybeSingle();
        if (studentError) throw studentError;
        if (!student) return response({ error: "El legajo indicado no pertenece a la institución seleccionada." }, 409, origin);
      }

      // Idempotency: an external source key may only resolve to the same synthetic identity.
      const { data: allUsers, error: usersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (usersError) throw usersError;
      const existingByEmail = allUsers.users.find((u) => u.email?.toLowerCase() === email);
      const existingByExternalId = allUsers.users.find((u) =>
        u.app_metadata?.edunexa_synthetic === true &&
        u.app_metadata?.synthetic_institution_id === institution.id &&
        u.app_metadata?.synthetic_external_id === externalId
      );
      if (existingByEmail && existingByExternalId && existingByEmail.id !== existingByExternalId.id) {
        return response({ error: "El correo y el identificador externo corresponden a identidades distintas; no se modificó ninguna." }, 409, origin);
      }
      const existing = existingByExternalId ?? existingByEmail;
      if (existing) {
        const sameSynthetic = existing.app_metadata?.edunexa_synthetic === true &&
          existing.app_metadata?.synthetic_institution_id === institution.id &&
          existing.app_metadata?.synthetic_external_id === externalId;
        if (!sameSynthetic) return response({ error: "El correo o identificador externo ya pertenece a otra identidad; no se modificó." }, 409, origin);
        const { data: existingMembership, error: existingMembershipError } = await admin.from("memberships").select("id,status")
          .eq("institution_id", institution.id).eq("user_id", existing.id).maybeSingle();
        if (existingMembershipError) throw existingMembershipError;
        if (!existingMembership || existingMembership.status !== "active") {
          return response({ error: "La identidad sintética existe, pero su membresía no está activa; no se alteró su estado." }, 409, origin);
        }
        if (existing.app_metadata?.synthetic_role !== roleKey) {
          return response({ error: "La identidad ya existe con otro perfil institucional. No se cambió el rol ni se alteraron sus relaciones; requiere un cambio de perfil separado y auditado." }, 409, origin);
        }
        const { error: profileError } = await admin.from("profiles").upsert({
          id: existing.id, first_name: firstName, last_name: lastName,
          display_name: firstName + " " + lastName,
        }, { onConflict: "id" });
        if (profileError) throw profileError;
        const { error: membershipUpdateError } = await admin.from("memberships").update({
          director_subprofile: roleKey === "director" ? subprofile : null,
        }).eq("id", existingMembership.id).eq("institution_id", institution.id);
        if (membershipUpdateError) throw membershipUpdateError;

        if (roleKey === "guardian") {
          const { data: guardian, error: guardianLookupError } = await admin.from("guardians").select("id")
            .eq("institution_id", institution.id).eq("membership_id", existingMembership.id).maybeSingle();
          if (guardianLookupError) throw guardianLookupError;
          const guardianValues = { relationship_label: clean(body.relationship_label, 80) || null, receives_notifications: false };
          const { error } = guardian
            ? await admin.from("guardians").update(guardianValues).eq("id", guardian.id).eq("institution_id", institution.id)
            : await admin.from("guardians").insert({ institution_id: institution.id, membership_id: existingMembership.id, ...guardianValues });
          if (error) throw error;
        }
        if (roleKey === "student") {
          const { data: studentMembership, error: studentMembershipLookupError } = await admin.from("student_memberships").select("id")
            .eq("institution_id", institution.id).eq("membership_id", existingMembership.id).maybeSingle();
          if (studentMembershipLookupError) throw studentMembershipLookupError;
          const studentValues = { student_id: studentId };
          const { error } = studentMembership
            ? await admin.from("student_memberships").update(studentValues).eq("id", studentMembership.id).eq("institution_id", institution.id)
            : await admin.from("student_memberships").insert({ institution_id: institution.id, membership_id: existingMembership.id, ...studentValues });
          if (error) throw error;
        }
        const { error: metadataError } = await admin.auth.admin.updateUserById(existing.id, {
          email, email_confirm: true,
          user_metadata: { ...existing.user_metadata, first_name: firstName, last_name: lastName, display_name: firstName + " " + lastName },
        });
        if (metadataError) throw metadataError;
        await audit(institution.id, actor.id, "membership.synthetic_reimported", existingMembership.id, {
          external_id: externalId, role_key: roleKey, synthetic: true, reason,
          password_preserved: true,
        });
        return response({ ok: true, reused: true, user_id: existing.id,
          membership_id: existingMembership.id, membership_status: existingMembership.status,
          email, role_key: roleKey, synthetic: true, password_preserved: true,
          message: "Identidad y contraseña conservadas; datos y perfil institucional actualizados." }, 200, origin);
      }

      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
      const random = new Uint8Array(24);
      crypto.getRandomValues(random);
      const password = Array.from(random, (n) => alphabet[n % alphabet.length]).join("") + "aA7!";
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { first_name: firstName, last_name: lastName, display_name: firstName + " " + lastName },
        app_metadata: { edunexa_synthetic: true, synthetic_institution_id: institution.id,
          synthetic_institution_slug: slug, synthetic_external_id: externalId, synthetic_role: roleKey },
      });
      if (createError || !created.user) {
        return response({ error: createError?.message ?? "No se pudo crear la identidad Auth." }, 502, origin);
      }
      let membershipId: string | null = null;
      try {
        const { error: profileError } = await admin.from("profiles").upsert({
          id: created.user.id, first_name: firstName, last_name: lastName,
          display_name: firstName + " " + lastName,
        }, { onConflict: "id" });
        if (profileError) throw profileError;
        const { data: membership, error: membershipError } = await admin.from("memberships").insert({
          institution_id: institution.id, user_id: created.user.id, status: "active",
          joined_at: new Date().toISOString(),
          director_subprofile: roleKey === "director" ? subprofile : null,
        }).select("id").single();
        if (membershipError || !membership) throw membershipError ?? new Error("No se creó la membresía.");
        membershipId = membership.id;
        const { error: roleInsertError } = await admin.from("membership_roles").insert({
          membership_id: membership.id, institution_id: institution.id, role_id: role.id,
        });
        if (roleInsertError) throw roleInsertError;
        if (roleKey === "guardian") {
          const { error } = await admin.from("guardians").insert({
            institution_id: institution.id, membership_id: membership.id,
            relationship_label: clean(body.relationship_label, 80) || null, receives_notifications: false,
          });
          if (error) throw error;
        }
        if (roleKey === "student") {
          const { error } = await admin.from("student_memberships").insert({
            institution_id: institution.id, student_id: studentId, membership_id: membership.id,
          });
          if (error) throw error;
        }
        await audit(institution.id, actor.id, "membership.synthetic_created", membership.id, {
          external_id: externalId, role_key: roleKey, synthetic: true, reason,
        });
      } catch (provisionError) {
        if (membershipId) {
          await admin.from("student_memberships").delete().eq("membership_id", membershipId).eq("institution_id", institution.id);
          await admin.from("guardians").delete().eq("membership_id", membershipId).eq("institution_id", institution.id);
          await admin.from("membership_roles").delete().eq("membership_id", membershipId).eq("institution_id", institution.id);
          await admin.from("memberships").delete().eq("id", membershipId).eq("institution_id", institution.id);
        }
        await admin.auth.admin.deleteUser(created.user.id);
        throw provisionError;
      }
      return response({ ok: true, user_id: created.user.id, membership_id: membershipId,
        email, password, role_key: roleKey, synthetic: true,
        message: "Cuenta ficticia creada y activa. La contraseña se entrega una sola vez; guardá el archivo de credenciales." }, 201, origin);
    }

    if (action === "prepare_synthetic_membership") {
      if (actor.app_metadata?.platform_role === "superadmin") {
        return response({ error: "El contexto Superadministrador es de solo lectura; no puede crear membresías sintéticas." }, 403, origin);
      }
      if (slug !== "colegio-demo" || Deno.env.get("EDUNEXA_ENABLE_SYNTHETIC_MEMBERSHIPS") !== "true") {
        return response({ error: "La preparación sintética está deshabilitada para esta institución o entorno." }, 403, origin);
      }
      if (body.approved !== true) return response({ error: "Se requiere aprobación explícita para cada alta sintética." }, 400, origin);
      const reason = clean(body.approval_reason, 1000);
      const email = clean(body.email, 254).toLowerCase();
      const firstName = clean(body.first_name, 80);
      const lastName = clean(body.last_name, 80);
      const externalId = clean(body.external_id, 128);
      const roleKey = clean(body.role_key, 40);
      const subprofile = clean(body.director_subprofile, 40);
      if (reason.length < 12 || !externalId || !/^[^\s@]+@[^\s@]+\.test$/.test(email)
        || firstName.length < 2 || lastName.length < 2
        || !["teacher","prefect","director","administrative","institution_admin","guardian"].includes(roleKey)
        || (roleKey === "director" && !directorSubprofiles.has(subprofile))) {
        return response({ error: "Los datos sintéticos o el motivo de aprobación no cumplen los requisitos." }, 400, origin);
      }
      const { data: actorMembership, error: actorMembershipError } = await admin.from("memberships")
        .select("id").eq("institution_id", institution.id).eq("user_id", actor.id).eq("status", "active").maybeSingle();
      if (actorMembershipError || !actorMembership) return response({ error: "Se requiere una membresía administrativa activa." }, 403, origin);
      const { data: actorRoles, error: actorRolesError } = await admin.from("membership_roles")
        .select("role_id").eq("membership_id", actorMembership.id);
      if (actorRolesError) throw actorRolesError;
      const actorRoleIds = (actorRoles ?? []).map((item) => item.role_id);
      const { data: institutionAdminRole, error: institutionAdminRoleError } = await admin.from("roles")
        .select("id").eq("key", "institution_admin").maybeSingle();
      if (institutionAdminRoleError) throw institutionAdminRoleError;
      if (!institutionAdminRole || !actorRoleIds.includes(institutionAdminRole.id)) {
        return response({ error: "La aprobación de membresías sintéticas está reservada al Administrador institucional activo." }, 403, origin);
      }
      const { data: grants, error: grantsError } = await admin.from("role_permissions")
        .select("permissions!inner(key)").in("role_id", actorRoleIds);
      if (grantsError) throw grantsError;
      if (!(grants ?? []).some((grant) => firstRelation(grant.permissions)?.key === "memberships.manage")) {
        return response({ error: "Falta el permiso efectivo memberships.manage." }, 403, origin);
      }
      let authUser: { id: string; email?: string; email_confirmed_at?: string | null; app_metadata?: Record<string, unknown> } | null = null;
      for (let page = 1; page <= 10 && !authUser; page++) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) throw error;
        authUser = data.users.find((candidate) => candidate.email?.toLowerCase() === email) as typeof authUser;
        if (data.users.length < 1000) break;
      }
      if (!authUser || !authUser.email_confirmed_at
        || authUser.app_metadata?.edunexa_synthetic !== true
        || authUser.app_metadata?.synthetic_institution_slug !== slug) {
        return response({ error: "La identidad Auth debe existir, tener correo confirmado y estar previamente marcada como sintética para colegio-demo. No se crean cuentas ni se convierten cuentas reales en sintéticas desde este flujo." }, 409, origin);
      }
      const { data: otherMemberships, error: otherMembershipsError } = await admin.from("memberships")
        .select("id,institution_id").eq("user_id", authUser.id);
      if (otherMembershipsError) throw otherMembershipsError;
      if ((otherMemberships ?? []).some((item) => item.institution_id !== institution.id)) {
        return response({ error: "La identidad ya está vinculada a otra institución y no puede convertirse en cuenta sintética de colegio-demo." }, 409, origin);
      }
      const { data: role, error: roleError } = await admin.from("roles").select("id,key").eq("key", roleKey).maybeSingle();
      if (roleError) throw roleError;
      if (!role) return response({ error: "El perfil institucional solicitado no existe." }, 400, origin);
      const { data: existing, error: existingError } = await admin.from("memberships")
        .select("id,status").eq("institution_id", institution.id).eq("user_id", authUser.id).maybeSingle();
      if (existingError) throw existingError;
      if (existing) return response({ error: "La identidad ya tiene una membresía en esta institución; no se modificó su estado ni sus perfiles.", membership_id: existing.id, membership_status: existing.status }, 409, origin);
      const { data: membership, error: membershipError } = await admin.from("memberships").insert({
        institution_id: institution.id, user_id: authUser.id, status: "active",
        director_subprofile: roleKey === "director" ? subprofile : null,
      }).select("id").single();
      if (membershipError || !membership) throw membershipError ?? new Error("No se pudo crear la membresía sintética.");
      const { error: roleInsertError } = await admin.from("membership_roles").insert({
        membership_id: membership.id, institution_id: institution.id, role_id: role.id,
      });
      if (roleInsertError) {
        await admin.from("memberships").delete().eq("id", membership.id).eq("institution_id", institution.id);
        throw roleInsertError;
      }
      if (roleKey === "guardian") {
        const { error: guardianError } = await admin.from("guardians").insert({
          institution_id: institution.id, membership_id: membership.id,
          relationship_label: clean(body.relationship_label, 80) || null, receives_notifications: false,
        });
        if (guardianError) {
          await admin.from("membership_roles").delete().eq("membership_id", membership.id).eq("institution_id", institution.id);
          await admin.from("memberships").delete().eq("id", membership.id).eq("institution_id", institution.id);
          throw guardianError;
        }
      }
      const traceDataset = roleKey === "guardian" ? "tutores" : "personal_institucional";
      const trace = {
        process_version: "1.0.0", dataset: traceDataset, occurred_at: new Date().toISOString(),
        source_rows: 1, imported: 1, skipped: 0, pending: 0, errors: [],
        external_to_internal: [{
          source_external_id: externalId,
          target_type: roleKey === "guardian" ? "guardian_membership" : "staff_membership",
          target_id: membership.id, target_status: "active", target_roles: [roleKey],
          synthetic: true,
        }],
        mapping_coverage: 1, synthetic: true,
      };
      const { error: traceError } = await admin.rpc("record_institution_import_trace", {
        p_institution_id: institution.id, p_batch_id: crypto.randomUUID(), p_trace: trace,
      });
      if (traceError) {
        if (roleKey === "guardian") await admin.from("guardians").delete().eq("institution_id", institution.id).eq("membership_id", membership.id);
        await admin.from("membership_roles").delete().eq("membership_id", membership.id).eq("institution_id", institution.id);
        await admin.from("memberships").delete().eq("id", membership.id).eq("institution_id", institution.id);
        throw traceError;
      }
      await audit(institution.id, actor.id, "membership.synthetic_prepared", membership.id, {
        external_id: externalId, email, role_key: roleKey, synthetic: true, approval_reason: reason,
      });
      return response({ ok: true, membership_id: membership.id, membership_status: "active", message: "Membresía sintética creada y aprobada. No se enviaron correos ni invitaciones." }, 200, origin);
    }

    if (action === "list_import_roles") {
      if (!superadminImportAction) return response({ error: "Platform superadministrator access required." }, 403, origin);
      const { data: roleRows, error: roleError } = await admin.from("roles")
        .select("id,key,name").in("key", [...allowedRoles]).order("name");
      if (roleError) throw roleError;
      return response({ roles: (roleRows ?? []).map(role => ({ key: role.key, name: role.name })) }, 200, origin);
    }

    if (["list_guardians", "link_guardian", "unlink_guardian"].includes(action)) {
      const superadminGuardianRead = actor.app_metadata?.platform_role === "superadmin" && action === "list_guardians";
      if (superadminGuardianRead) {
        const workspaceAuthorized = await requireActiveSuperadminWorkspaceReadOnly(token, institution.id, "students.manage");
        if (!workspaceAuthorized) return response({ error: "Se requiere contexto Superadministrador auditado con permiso efectivo students.manage para consultar tutores." }, 403, origin);
      } else {
        const { data: actorMembership, error: actorMembershipError } = await admin
          .from("memberships").select("id").eq("institution_id", institution.id)
          .eq("user_id", actor.id).eq("status", "active").maybeSingle();
        if (actorMembershipError || !actorMembership) {
          return response({ error: "Institution access denied." }, 403, origin);
        }
        const { data: actorRoles, error: actorRolesError } = await admin
          .from("membership_roles").select("role_id").eq("membership_id", actorMembership.id);
        if (actorRolesError) throw actorRolesError;
        const actorRoleIds = (actorRoles ?? []).map((r) => r.role_id);
        const { data: grants, error: grantsError } = await admin
          .from("role_permissions").select("permissions!inner(key)").in("role_id", actorRoleIds);
        if (grantsError) throw grantsError;
        const canManageStudents = (grants ?? []).some((g) => firstRelation(g.permissions)?.key === "students.manage");
        if (!canManageStudents) return response({ error: "You cannot manage student records." }, 403, origin);
      }

      if (action === "list_guardians") {
        const { data: guardianRows, error: guardianError } = await admin.from("guardians")
          .select("id,membership_id,relationship_label,receives_notifications")
          .eq("institution_id", institution.id);
        if (guardianError) throw guardianError;
        const membershipIds = (guardianRows ?? []).map((g) => g.membership_id);
        const { data: memberships, error: membershipError } = membershipIds.length
          ? await admin.from("memberships").select("id,user_id,status").in("id", membershipIds).eq("institution_id", institution.id)
          : { data: [], error: null };
        if (membershipError) throw membershipError;
        const activeMemberships = (memberships ?? []).filter((m) => m.status === "active");
        const userIds = activeMemberships.map((m) => m.user_id);
        const { data: profiles, error: profileError } = userIds.length
          ? await admin.from("profiles").select("id,first_name,last_name,display_name").in("id", userIds)
          : { data: [], error: null };
        if (profileError) throw profileError;
        const profileMap = new Map((profiles ?? []).map((p) => [p.id, p]));
        const membershipMap = new Map(activeMemberships.map((m) => [m.id, m]));
        const emailMap = new Map<string, string>();
        for (let page = 1; page <= 10; page++) {
          const { data, error: usersError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
          if (usersError) throw usersError;
          for (const u of data.users) if (userIds.includes(u.id)) emailMap.set(u.id, u.email ?? "");
          if (data.users.length < 1000) break;
        }
        const guardians = (guardianRows ?? []).flatMap((g) => {
          const member = membershipMap.get(g.membership_id);
          if (!member) return [];
          const profile = profileMap.get(member.user_id);
          return [{
            id: g.id,
            membership_id: g.membership_id,
            display_name: profile?.display_name || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Tutor",
            email: emailMap.get(member.user_id) ?? "",
            relationship_label: g.relationship_label ?? "Familiar",
            receives_notifications: g.receives_notifications,
          }];
        });
        return response({ guardians }, 200, origin);
      }

      const studentId = clean(body.student_id, 80);
      const guardianId = clean(body.guardian_id, 80);
      if (!/^[0-9a-f-]{36}$/i.test(studentId) || !/^[0-9a-f-]{36}$/i.test(guardianId)) {
        return response({ error: "Student and guardian are required." }, 400, origin);
      }
      const { data: student, error: studentError } = await admin.from("students")
        .select("id").eq("id", studentId).eq("institution_id", institution.id).maybeSingle();
      if (studentError || !student) return response({ error: "Student not found." }, 404, origin);
      const { data: guardian, error: guardianError } = await admin.from("guardians")
        .select("id,membership_id").eq("id", guardianId).eq("institution_id", institution.id).maybeSingle();
      if (guardianError || !guardian) return response({ error: "Guardian not found in this institution." }, 404, origin);
      const { data: guardianMembership, error: guardianMembershipError } = await admin.from("memberships")
        .select("id,status").eq("id", guardian.membership_id).eq("institution_id", institution.id).maybeSingle();
      if (guardianMembershipError || !guardianMembership || guardianMembership.status !== "active") {
        return response({ error: "The guardian account is not active." }, 409, origin);
      }
      const { data: guardianRoleRows, error: guardianRoleError } = await admin.from("membership_roles")
        .select("roles!inner(key)").eq("membership_id", guardian.membership_id);
      if (guardianRoleError) throw guardianRoleError;
      if (!(guardianRoleRows ?? []).some((row) => firstRelation(row.roles)?.key === "guardian")) {
        return response({ error: "The selected account does not have the guardian profile." }, 409, origin);
      }

      if (action === "link_guardian") {
        const { error } = await admin.from("student_guardians").upsert({
          institution_id: institution.id,
          student_id: student.id,
          guardian_id: guardian.id,
          is_primary: body.is_primary === true,
          can_view_grades: body.can_view_grades === true,
          can_view_attendance: body.can_view_attendance === true,
          can_view_report_cards: body.can_view_report_cards === true,
          can_authorize: false,
        }, { onConflict: "student_id,guardian_id" });
        if (error) throw error;
        await audit(institution.id, actor.id, "student.guardian_linked", student.id, {
          guardian_id: guardian.id,
          can_view_grades: body.can_view_grades === true,
          can_view_attendance: body.can_view_attendance === true,
          can_view_report_cards: body.can_view_report_cards === true,
        });
        return response({ ok: true }, 200, origin);
      }

      const { error } = await admin.from("student_guardians").delete()
        .eq("institution_id", institution.id).eq("student_id", student.id).eq("guardian_id", guardian.id);
      if (error) throw error;
      await audit(institution.id, actor.id, "student.guardian_unlinked", student.id, {
        guardian_id: guardian.id,
      });
      return response({ ok: true }, 200, origin);
    }

    if (action === "activate_self") {
      return response({ error: "Email confirmation does not activate institutional access. An institution administrator must approve the invitation." }, 410, origin);
    }

    if (action === "validate_import_rows" && !superadminImportAction) {
      return response({ error: "Platform superadministrator access required." }, 403, origin);
    }

    if (!superadminImportAction) {
      const { data: actorMembership, error: actorMembershipError } = await admin
        .from("memberships").select("id").eq("institution_id", institution.id)
        .eq("user_id", actor.id).eq("status", "active").maybeSingle();
      if (actorMembershipError || !actorMembership) return response({ error: "Institution access denied." }, 403, origin);

      const { data: actorRoles, error: actorRolesError } = await admin
        .from("membership_roles").select("role_id").eq("membership_id", actorMembership.id);
      if (actorRolesError) throw actorRolesError;
      const actorRoleIds = (actorRoles ?? []).map((r) => r.role_id);
      const { data: grants, error: grantsError } = await admin
        .from("role_permissions").select("permissions!inner(key)")
        .in("role_id", actorRoleIds);
      if (grantsError) throw grantsError;
      const canManage = (grants ?? []).some((g) => firstRelation(g.permissions)?.key === "memberships.manage");
      if (!canManage) return response({ error: "You cannot manage institutional accounts." }, 403, origin);
    }

    const { data: roleRows, error: roleError } = await admin.from("roles")
      .select("id,key,name").in("key", [...allowedRoles]);
    if (roleError) throw roleError;
    const roles = new Map((roleRows ?? []).map((r) => [r.key, r]));

    if (action === "validate_import_rows") {
      const roleKey = clean(body.role_key, 40);
      const directorSubprofile = clean(body.director_subprofile, 40);
      const inputRows = Array.isArray(body.rows) ? body.rows : [];
      if (!inputRows.length || inputRows.length > 20 || !roles.has(roleKey) || !allowedRoles.has(roleKey)) {
        return response({ error: "Select one configured profile and between 1 and 20 rows." }, 400, origin);
      }
      if (roleKey === "director" && !directorSubprofiles.has(directorSubprofile)) {
        return response({ error: "Select a valid Directivos subprofile." }, 400, origin);
      }
      if (roleKey !== "director" && directorSubprofile) {
        return response({ error: "The subprofile only applies to Directivos." }, 400, origin);
      }
      const { count: recentInvites, error: rateError } = await admin.from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("institution_id", institution.id).eq("actor_user_id", actor.id)
        .eq("action", "membership.invited")
        .gte("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
      if (rateError) throw rateError;
      const existingEmails = new Set<string>();
      for (let page = 1; page <= 10; page++) {
        const { data, error: usersError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        if (usersError) throw usersError;
        for (const user of data.users) if (user.email) existingEmails.add(user.email.toLowerCase());
        if (data.users.length < 1000) break;
      }
      const seen = new Set<string>();
      let accepted = 0;
      const validatedRows = inputRows.map((value, index) => {
        const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
        const rawEmail = typeof row.email === "string" ? row.email.trim() : "";
        const rawFirstName = typeof (row.firstName ?? row.first_name) === "string" ? String(row.firstName ?? row.first_name).trim() : "";
        const rawLastName = typeof (row.lastName ?? row.last_name) === "string" ? String(row.lastName ?? row.last_name).trim() : "";
        const email = rawEmail.toLowerCase();
        const firstName = rawFirstName;
        const lastName = rawLastName;
        const rawNumber = row.rowNumber ?? row.row_number;
        const rowNumber = Number.isSafeInteger(Number(rawNumber)) && Number(rawNumber) >= 2
          ? Number(rawNumber) : index + 2;
        let detail = "";
        if (email.length > 254 || firstName.length > 80 || lastName.length > 80
          || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || firstName.length < 2 || lastName.length < 2) {
          detail = "Correo, nombre o apellido inválido.";
        } else if (seen.has(email)) {
          detail = "Correo duplicado dentro del archivo.";
        } else if (existingEmails.has(email)) {
          detail = "Ya existe una cuenta Auth con este correo; el flujo actual no permite invitar cuentas existentes.";
        } else if ((recentInvites ?? 0) + accepted >= 20) {
          detail = "Se alcanzó el límite de 20 invitaciones por hora para este actor e institución.";
        }
        seen.add(email);
        if (!detail) accepted += 1;
        return { row_number: rowNumber, email, first_name: firstName, last_name: lastName,
          status: detail ? "error" : "ready", detail };
      });
      const validationRequestId = clean(body.request_id, 80);
      const validationIdempotencyKey = clean(body.idempotency_key, 200);
      if (!/^[0-9a-f-]{36}$/i.test(validationRequestId) || validationIdempotencyKey.length < 16) {
        return response({ error: "Validation request id and idempotency key are required." }, 400, origin);
      }
      if (actor.app_metadata?.platform_role !== "superadmin") {
        const { error: validationAuditError } = await admin.rpc("platform_user_import_validation_audit", {
          p_actor_id: actor.id, p_institution_id: institution.id, p_role_key: roleKey,
          p_request_id: validationRequestId, p_idempotency_key: validationIdempotencyKey,
          p_rows: validatedRows.map(row => ({
            row_number: row.row_number, email: row.email, status: row.status, detail: row.detail,
          })),
        });
        if (validationAuditError) throw validationAuditError;
      }
      return response({ rows: validatedRows, role_key: roleKey, request_id: validationRequestId }, 200, origin);
    }



    if (action === "reset_preview" || action === "reset_users") {
      const scope = clean(body.reset_scope, 20);
      const roleKey = clean(body.role_key, 40);
      if (scope !== "all" && scope !== "profile") {
        return response({ error: "Select a valid reset scope." }, 400, origin);
      }
      if (scope === "profile" && (!roleKey || !allowedRoles.has(roleKey))) {
        return response({ error: "Select a valid institutional profile." }, 400, origin);
      }
      if (scope === "all" && roleKey) {
        return response({ error: "A profile cannot be combined with a general reset." }, 400, origin);
      }
      // Global platform accounts are not institution-owned identities and must never be reset here.
      const globalAccountIds = new Set<string>();
      for (let page = 1; ; page++) {
        const { data, error: usersError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        if (usersError) throw usersError;
        for (const account of data.users) {
          if (account.app_metadata?.platform_role === "superadmin") globalAccountIds.add(account.id);
        }
        if (data.users.length < 1000) break;
      }
      const { data: candidateRows, error: candidateError } = await admin.from("memberships")
        .select("id,user_id,status,membership_roles(role_id,roles(key))")
        .eq("institution_id", institution.id)
        .neq("status", "ended");
      if (candidateError) throw candidateError;
      const scopedRows = candidateRows ?? [];
      const protectedGlobalAccounts = scopedRows.filter((membership) => globalAccountIds.has(membership.user_id)).length;
      const candidates = scopedRows.filter((membership) => {
        if (membership.user_id === actor.id || globalAccountIds.has(membership.user_id)) return false;
        if (scope === "all") return true;
        return (membership.membership_roles ?? []).some((item) =>
          firstRelation(item.roles)?.key === roleKey
        );
      });
      const counts = candidates.reduce((acc, membership) => {
        acc.total += 1;
        const status = membership.status as string;
        if (status === "active") acc.active += 1;
        else if (status === "invited") acc.invited += 1;
        else if (status === "suspended") acc.suspended += 1;
        return acc;
      }, { total: 0, active: 0, invited: 0, suspended: 0 });
      if (action === "reset_preview") {
        return response({
          preview: counts,
          scope,
          role_key: scope === "profile" ? roleKey : null,
          protected_actor: true,
          protected_global_accounts: protectedGlobalAccounts,
          account_auth_deletion: false,
          institutional_history_preserved: true,
        }, 200, origin);
      }
      const expectedConfirmation = "RESETEAR " + slug;
      if (clean(body.confirmation, 120) !== expectedConfirmation) {
        return response({ error: "La confirmación no coincide con la institución seleccionada." }, 400, origin);
      }
      if (!candidates.length) return response({ ok: true, reset: 0, message: "No hay cuentas para resetear en el alcance seleccionado." }, 200, origin);
      let reset = 0;
      const failures: string[] = [];
      for (const membership of candidates) {
        if (scope === "profile") {
          const targetRole = (membership.membership_roles ?? []).find((item) =>
            firstRelation(item.roles)?.key === roleKey
          );
          if (!targetRole?.role_id) continue;
          const { data: deletedRole, error: deleteRoleError } = await admin.from("membership_roles")
            .delete().eq("membership_id", membership.id).eq("role_id", targetRole.role_id)
            .select("role_id").maybeSingle();
          if (deleteRoleError || !deletedRole) {
            failures.push(membership.id);
            continue;
          }
          const { data: remainingRoleRows, error: remainingRoleError } = await admin.from("membership_roles")
            .select("role_id").eq("membership_id", membership.id);
          if (remainingRoleError) {
            const { error: restoreRoleError } = await admin.from("membership_roles")
              .insert({ membership_id: membership.id, role_id: targetRole.role_id });
            failures.push(membership.id);
            if (restoreRoleError) console.error("[institution-user-reset] failed to restore profile after role lookup error", { remainingRoleError, restoreRoleError, membershipId: membership.id });
            continue;
          }
          const remainingRoles = remainingRoleRows?.length ?? 0;
          let membershipEnded = false;
          if (remainingRoles === 0) {
            const { data: updated, error: updateError } = await admin.from("memberships")
              .update({ status: "ended" }).eq("id", membership.id)
              .eq("institution_id", institution.id).neq("status", "ended")
              .select("id").maybeSingle();
            if (updateError || !updated) {
              const { error: restoreRoleError } = await admin.from("membership_roles")
                .insert({ membership_id: membership.id, role_id: targetRole.role_id });
              failures.push(membership.id);
              if (restoreRoleError) console.error("[institution-user-reset] failed to restore removed profile", { restoreRoleError, membershipId: membership.id });
              continue;
            }
            membershipEnded = true;
          }
          try {
            await audit(institution.id, actor.id, "membership.institution_reset", membership.id, {
              reset_scope: "profile",
              role_key: roleKey,
              profile_removed: true,
              remaining_profiles: remainingRoles,
              previous_status: membership.status,
              access_status: membershipEnded ? "ended" : membership.status,
              auth_user_preserved: true,
              institutional_history_preserved: true,
            });
            reset += 1;
          } catch (auditError) {
            const rollbackErrors: unknown[] = [];
            if (membershipEnded) {
              const { error } = await admin.from("memberships").update({ status: membership.status })
                .eq("id", membership.id).eq("institution_id", institution.id).eq("status", "ended");
              if (error) rollbackErrors.push(error);
            }
            const { error: restoreRoleError } = await admin.from("membership_roles")
              .insert({ membership_id: membership.id, role_id: targetRole.role_id });
            if (restoreRoleError) rollbackErrors.push(restoreRoleError);
            failures.push(membership.id);
            console.error("[institution-user-reset] profile reset audit failed; compensating", { auditError, rollbackErrors, membershipId: membership.id });
          }
          continue;
        }

        const { data: updated, error: updateError } = await admin.from("memberships")
          .update({ status: "ended" })
          .eq("id", membership.id)
          .eq("institution_id", institution.id)
          .neq("status", "ended")
          .select("id").maybeSingle();
        if (updateError) {
          failures.push(membership.id);
          continue;
        }
        if (!updated) continue;
        try {
          await audit(institution.id, actor.id, "membership.institution_reset", membership.id, {
            reset_scope: "all",
            role_key: null,
            previous_status: membership.status,
            access_status: "ended",
            auth_user_preserved: true,
            institutional_history_preserved: true,
          });
          reset += 1;
        } catch (auditError) {
          const { error: rollbackError } = await admin.from("memberships")
            .update({ status: membership.status })
            .eq("id", membership.id)
            .eq("institution_id", institution.id)
            .eq("status", "ended");
          failures.push(membership.id);
          if (rollbackError) {
            console.error("[institution-user-reset] audit and rollback failed", { auditError, rollbackError, membershipId: membership.id });
          } else {
            console.error("[institution-user-reset] audit failed; membership status restored", auditError);
          }
        }
      }
      return response({
        ok: failures.length === 0,
        reset,
        failed: failures.length,
        message: failures.length
          ? "El reseteo quedó parcial. Revisá los registros informados antes de repetir la operación."
          : scope === "profile"
            ? "Perfil retirado de la institución. Los demás perfiles y el historial se conservaron."
            : "Accesos institucionales finalizados. Las cuentas Auth y el historial se conservaron.",
      }, failures.length ? 207 : 200, origin);
    }

    if (action === "record_synthetic_import_trace") {
      if (actor.app_metadata?.platform_role !== "superadmin" || slug !== "01"
        || institution.id !== "49a2c80a-6d53-40d9-b93e-4307fa82462b") {
        return response({ error: "La trazabilidad sintética solo está habilitada para la institución de prueba 01." }, 403, origin);
      }
      const requiredTracePermission = body.trace?.dataset === "alumnos" ? "students.manage" : "memberships.manage";
      if (!await requireActiveSuperadminWorkspaceReadOnly(token, institution.id, "memberships.manage")
        || (requiredTracePermission === "students.manage" && !await requireActiveSuperadminWorkspaceReadOnly(token, institution.id, "students.manage"))) {
        return response({ error: "Se requiere un contexto Superadministrador activo con permisos efectivos para el conjunto importado." }, 403, origin);
      }
      const batchId = clean(body.batch_id, 36);
      const trace = body.trace;
      if (!/^[0-9a-f-]{36}$/i.test(batchId) || !trace || typeof trace !== "object" || Array.isArray(trace)
        || trace.process_version !== "1.0.0" || !["alumnos", "personal_institucional", "tutores"].includes(String(trace.dataset))
        || !Array.isArray(trace.errors) || !Array.isArray(trace.external_to_internal)
        || !Number.isInteger(trace.source_rows) || Number(trace.source_rows) < 1 || Number(trace.source_rows) > 500) {
        return response({ error: "La trazabilidad de importación sintética es inválida." }, 400, origin);
      }
      const serializedTrace = JSON.stringify(trace);
      if (serializedTrace.length > 1048576
        || /"(password|access_token|refresh_token|token|secret|authorization|email|auth_user_id)"\s*:/i.test(serializedTrace)) {
        return response({ error: "La trazabilidad contiene campos sensibles o supera el límite permitido." }, 400, origin);
      }
      const { data: existingTrace, error: existingTraceError } = await admin.from("audit_logs").select("id")
        .eq("institution_id", institution.id).eq("action", "institution.import.batch_completed")
        .eq("entity_type", "institution_import_batch").eq("entity_id", batchId).maybeSingle();
      if (existingTraceError) throw existingTraceError;
      if (existingTrace) return response({ ok: true, duplicate: true }, 200, origin);
      const { error: traceError } = await admin.from("audit_logs").insert({
        institution_id: institution.id, actor_user_id: actor.id,
        action: "institution.import.batch_completed", entity_type: "institution_import_batch",
        entity_id: batchId, metadata: trace,
      });
      if (traceError) throw traceError;
      return response({ ok: true, duplicate: false }, 201, origin);
    }

    if (action === "list") {
      const { data: memberships, error } = await admin.from("memberships")
        .select("id,user_id,status,joined_at,director_subprofile,membership_roles(role_id,roles(key,name))")
        .eq("institution_id", institution.id).order("created_at", { ascending: false });
      if (error) throw error;
      const ids = (memberships ?? []).map((m) => m.user_id);
      const { data: profileRows, error: profileError } = ids.length
        ? await admin.from("profiles").select("id,first_name,last_name,display_name").in("id", ids)
        : { data: [], error: null };
      if (profileError) throw profileError;
      const profileMap = new Map((profileRows ?? []).map((p) => [p.id, p]));
      const usersById = new Map<string, { email?: string; is_synthetic?: boolean }>();
      for (let page = 1; page <= 10; page++) {
        const { data, error: usersError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        if (usersError) throw usersError;
        for (const u of data.users) usersById.set(u.id, { email: u.email, is_synthetic: u.app_metadata?.edunexa_synthetic === true && u.app_metadata?.synthetic_institution_slug === slug });
        if (data.users.length < 1000) break;
      }
      return response({
        institution: institution.display_name,
        users: (memberships ?? []).map((m) => {
          const p = profileMap.get(m.user_id);
          const userRoles = (m.membership_roles ?? []).map((mr) => firstRelation(mr.roles)).filter((role): role is NonNullable<typeof role> => Boolean(role));
          return {
            membership_id: m.id, user_id: m.user_id, status: m.status,
            joined_at: m.joined_at, director_subprofile: m.director_subprofile, email: usersById.get(m.user_id)?.email ?? "", is_synthetic: usersById.get(m.user_id)?.is_synthetic === true,
            display_name: p?.display_name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || "Usuario",
            role_key: userRoles[0]?.key ?? "", role_name: userRoles[0]?.name ?? "Sin perfil",
            role_keys: userRoles.map((role) => role.key),
            role_names: userRoles.map((role) => role.name),
          };
        }),
        roles: [...roles.values()].map((r) => ({ key: r.key, name: r.name })),
      }, 200, origin);
    }

    if (action === "invite") {
      const rawEmail = typeof body.email === "string" ? body.email.trim() : "";
      const rawFirstName = typeof body.first_name === "string" ? body.first_name.trim() : "";
      const rawLastName = typeof body.last_name === "string" ? body.last_name.trim() : "";
      if (superadminImportAction && (rawEmail.length > 254 || rawFirstName.length > 80 || rawLastName.length > 80)) {
        return response({ error: "El correo admite hasta 254 caracteres y los nombres hasta 80." }, 400, origin);
      }
      const email = clean(rawEmail, 254).toLowerCase();
      const firstName = clean(rawFirstName, 80);
      const lastName = clean(rawLastName, 80);
      const requestedRoleKeys = Array.isArray(body.role_keys)
        ? body.role_keys.map((key: unknown) => clean(key, 40))
        : [clean(body.role_key, 40)];
      const roleKeys: string[] = [...new Set<string>(requestedRoleKeys)];
      const directorSubprofile = clean(body.director_subprofile, 40);
      if (roleKeys.includes("director") && !directorSubprofiles.has(directorSubprofile)) {
        return response({ error: "Select a Directivos subprofile." }, 400, origin);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          firstName.length < 2 || lastName.length < 2 || !roleKeys.length ||
          (superadminImportAction && roleKeys.length !== 1) ||
          roleKeys.some((key) => !allowedRoles.has(key) || !roles.has(key))) {
        return response({ error: "Check the email, name and selected profiles." }, 400, origin);
      }

      let pendingImport: {
        actorId: string; institutionId: string; email: string; roleKey: string;
        requestId: string; idempotencyKey: string; userId: string | null; membershipId: string | null;
      } | null = null;
      const finishImport = async (outcome: "success" | "failed", detail: string) => {
        if (!pendingImport) return;
        const { error: completionError } = await admin.rpc("platform_user_import_complete", {
          p_actor_id: pendingImport.actorId, p_institution_id: pendingImport.institutionId,
          p_email: pendingImport.email, p_role_key: pendingImport.roleKey,
          p_request_id: pendingImport.requestId, p_idempotency_key: pendingImport.idempotencyKey,
          p_outcome: outcome, p_detail: detail.slice(0, 1000),
          p_user_id: pendingImport.userId, p_membership_id: pendingImport.membershipId,
        });
        if (completionError) throw completionError;
        pendingImport = null;
      };

      if (superadminImportAction) {
        const importRequestId = clean(body.request_id, 80);
        const importIdempotencyKey = clean(body.idempotency_key, 200);
        const importReason = clean(body.reason, 1000);
        if (!/^[0-9a-f-]{36}$/i.test(importRequestId) || importIdempotencyKey.length < 16
          || !importReason || importReason.length < 12) {
          return response({ error: "Import request id, idempotency key and a reason of at least 12 characters are required." }, 400, origin);
        }
        const { data: claim, error: claimError } = await admin.rpc("platform_user_import_claim", {
          p_actor_id: actor.id, p_institution_id: institution.id, p_email: email,
          p_role_key: roleKeys[0], p_director_subprofile: directorSubprofile,
          p_first_name: firstName, p_last_name: lastName, p_reason: importReason,
          p_request_id: importRequestId, p_idempotency_key: importIdempotencyKey,
        });
        if (claimError) throw claimError;
        if (claim?.claimed === false) {
          const cached = claim?.result;
          if (cached && typeof cached === "object") return response(cached, cached.ok === true ? 200 : 409, origin);
          return response({ error: "Esta fila ya está siendo procesada. Consultá nuevamente antes de reintentar." }, 409, origin);
        }
        pendingImport = {
          actorId: actor.id, institutionId: institution.id, email, roleKey: roleKeys[0],
          requestId: importRequestId, idempotencyKey: importIdempotencyKey, userId: null, membershipId: null,
        };
      }

      try {
        const { count: recentInvites, error: rateError } = await admin.from("audit_logs")
          .select("id", { count: "exact", head: true })
          .eq("institution_id", institution.id).eq("actor_user_id", actor.id)
          .eq("action", "membership.invited")
          .gte("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
        if (rateError) throw rateError;
        if ((recentInvites ?? 0) >= 20) {
          await finishImport("failed", "Se alcanzó el límite de 20 invitaciones por hora.");
          return response({ error: "You have reached the hourly invitation limit. Try again later." }, 429, origin);
        }
        let emailExists = false;
        for (let page = 1; page <= 10; page++) {
          const { data: allUsers, error: usersError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
          if (usersError) throw usersError;
          if (allUsers.users.some((user) => user.email?.toLowerCase() === email)) { emailExists = true; break; }
          if (allUsers.users.length < 1000) break;
        }
        if (emailExists) {
          // Reuse the existing Auth identity without inviting, creating, deleting or changing it.
          // A new institutional membership remains invited until an administrator approves it.
          let existingUser: { id: string } | null = null;
          for (let page = 1; page <= 10 && !existingUser; page++) {
            const { data: pageData, error: pageError } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
            if (pageError) throw pageError;
            existingUser = pageData.users.find((candidate) => candidate.email?.toLowerCase() === email) ?? null;
            if (pageData.users.length < 1000) break;
          }
          if (!existingUser) return response({ error: "Existing Auth identity could not be resolved." }, 409, origin);
          const { data: existingMembership, error: existingMembershipError } = await admin.from("memberships")
            .select("id,status").eq("institution_id", institution.id).eq("user_id", existingUser.id).maybeSingle();
          if (existingMembershipError) throw existingMembershipError;
          let membershipId = existingMembership?.id ?? "";
          if (!existingMembership) {
            const { data: createdMembership, error: createMembershipError } = await admin.from("memberships").insert({
              institution_id: institution.id, user_id: existingUser.id, status: "invited",
              director_subprofile: roleKeys.includes("director") ? directorSubprofile : null,
            }).select("id").single();
            if (createMembershipError || !createdMembership) throw createMembershipError ?? new Error("Institutional membership could not be created.");
            membershipId = createdMembership.id;
          } else {
            membershipId = existingMembership.id;
          }
          const { data: assignedRoles, error: assignedRolesError } = await admin.from("membership_roles")
            .select("role_id").eq("membership_id", membershipId).eq("institution_id", institution.id);
          if (assignedRolesError) throw assignedRolesError;
          const assignedRoleIds = new Set((assignedRoles ?? []).map((item) => item.role_id));
          const missingRoles = roleKeys.map((key) => roles.get(key)!).filter((role) => role && !assignedRoleIds.has(role.id));
          if (missingRoles.length) {
            const { error: roleInsertError } = await admin.from("membership_roles").insert(
              missingRoles.map((role) => ({ membership_id: membershipId, institution_id: institution.id, role_id: role.id })),
            );
            if (roleInsertError) throw roleInsertError;
          }
          if (roleKeys.includes("guardian")) {
            const { data: guardianRow, error: guardianLookupError } = await admin.from("guardians")
              .select("id").eq("institution_id", institution.id).eq("membership_id", membershipId).maybeSingle();
            if (guardianLookupError) throw guardianLookupError;
            if (!guardianRow) {
              const { error: guardianInsertError } = await admin.from("guardians").insert({
                institution_id: institution.id, membership_id: membershipId,
                relationship_label: clean(body.relationship_label, 80) || null, receives_notifications: true,
              });
              if (guardianInsertError) throw guardianInsertError;
            }
          }
          if (pendingImport) {
            await finishImport("success", existingMembership
              ? "Perfiles institucionales faltantes vinculados a una identidad Auth existente; estado conservado."
              : "Identidad Auth existente vinculada; membresía pendiente de aprobación institucional.");
          }
          await audit(institution.id, actor.id, existingMembership ? "membership.roles_reconciled" : "membership.existing_auth_linked",
            membershipId, { email, roles: roleKeys, membership_status_preserved: existingMembership?.status ?? "invited" });
          return response({ ok: true, membership_id: membershipId, reused_auth_identity: true,
            membership_status: existingMembership?.status ?? "invited",
            message: existingMembership
              ? "La cuenta existente ya pertenece a esta institución; se completaron únicamente los perfiles faltantes y se conservó su estado."
              : "Cuenta Auth existente vinculada a esta institución. La membresía queda pendiente de aprobación institucional." }, 200, origin);
        }

        const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
          data: { first_name: firstName, last_name: lastName, display_name: firstName + " " + lastName },
          redirectTo: appUrl.replace(/\/$/, "") + "/auth/confirm?next=/reset-password&institution=" + encodeURIComponent(slug),
        });
        if (error || !data.user) {
          await finishImport("failed", error?.message ?? "Invitation could not be created.");
          return response({ error: error?.message ?? "Invitation could not be created." }, 502, origin);
        }
        if (pendingImport) pendingImport.userId = data.user.id;

        const { data: membership, error: membershipError } = await admin.from("memberships").insert({
          institution_id: institution.id, user_id: data.user.id, status: "invited",
          director_subprofile: roleKeys.includes("director") ? directorSubprofile : null,
        }).select("id").single();
        if (membershipError || !membership) {
          await admin.auth.admin.deleteUser(data.user.id);
          await finishImport("failed", membershipError?.message ?? "Membership could not be created.");
          throw membershipError ?? new Error("Membership could not be created.");
        }
        if (pendingImport) pendingImport.membershipId = membership.id;
        const selectedRoles = roleKeys.map((key) => roles.get(key)!).filter(Boolean);
        const { error: assignError } = await admin.from("membership_roles").insert(
          selectedRoles.map((role) => ({
            membership_id: membership.id, institution_id: institution.id, role_id: role.id,
          })),
        );
        if (assignError) {
          await admin.from("memberships").delete().eq("id", membership.id).eq("institution_id", institution.id);
          await admin.auth.admin.deleteUser(data.user.id);
          await finishImport("failed", assignError.message ?? "Profile assignment failed.");
          throw assignError;
        }
        if (roleKeys.includes("guardian")) {
          const { error: guardianCreateError } = await admin.from("guardians").insert({
            institution_id: institution.id, membership_id: membership.id,
            relationship_label: clean(body.relationship_label, 80) || null,
            receives_notifications: true,
          });
          if (guardianCreateError) {
            await admin.from("membership_roles").delete().eq("membership_id", membership.id).eq("institution_id", institution.id);
            await admin.from("memberships").delete().eq("id", membership.id).eq("institution_id", institution.id);
            await admin.auth.admin.deleteUser(data.user.id);
            await finishImport("failed", guardianCreateError.message ?? "Guardian profile creation failed.");
            throw guardianCreateError;
          }
        }
        const invitationMessage = "Invitación enviada; la membresía queda pendiente de aprobación institucional.";
        if (pendingImport) {
          await finishImport("success", invitationMessage);
          try {
            await audit(institution.id, actor.id, "membership.invited", membership.id, { email, roles: roleKeys });
          } catch (auditError) {
            console.error("[platform-user-import] legacy institutional audit mirror failed", auditError);
          }
        } else {
          await audit(institution.id, actor.id, "membership.invited", membership.id, { email, roles: roleKeys });
        }
        return response({ ok: true, membership_id: membership.id, message: invitationMessage }, 201, origin);
      } catch (error) {
        if (pendingImport) {
          try { await finishImport("failed", error instanceof Error ? error.message : "La invitación no pudo completarse."); }
          catch (completionError) { console.error("[platform-user-import] audit completion failed", completionError); }
        }
        throw error;
      }
    }

    const membershipId = clean(body.membership_id, 80);
    if (!membershipId) return response({ error: "Membership is required." }, 400, origin);
    const { data: target, error: targetError } = await admin.from("memberships")
      .select("id,user_id,status,membership_roles(role_id,roles(key))")
      .eq("id", membershipId).eq("institution_id", institution.id).maybeSingle();
    if (targetError || !target) return response({ error: "Account not found in this institution." }, 404, origin);
    if (target.user_id === actor.id) return response({ error: "You cannot change your own access from this screen." }, 409, origin);

    if (action === "approve_invitation") {
      if (target.status !== "invited") return response({ error: "Only pending invitations can be approved." }, 409, origin);
      const { data: invitedUser, error: invitedUserError } = await admin.auth.admin.getUserById(target.user_id);
      if (invitedUserError) throw invitedUserError;
      if (!invitedUser.user?.email_confirmed_at) {
        return response({ error: "The invited person must confirm their email before approval." }, 409, origin);
      }
      const approvedAt = new Date().toISOString();
      const { data: approved, error: approvalError } = await admin.from("memberships").update({
        status: "active", joined_at: approvedAt,
      }).eq("id", membershipId).eq("institution_id", institution.id).eq("status", "invited")
        .select("id").maybeSingle();
      if (approvalError) throw approvalError;
      if (!approved) return response({ error: "This invitation was already processed. Refresh the list." }, 409, origin);
      await audit(institution.id, actor.id, "membership.invitation_approved", membershipId, {
        approved_user_id: target.user_id, approved_at: approvedAt,
      });
      return response({ ok: true, status: "active", approved_at: approvedAt }, 200, origin);
    }

    const currentRoleKeys = (target.membership_roles ?? [])
      .map((item) => firstRelation(item.roles)?.key)
      .filter((key): key is string => Boolean(key));
    if (currentRoleKeys.includes("institution_admin") && ["update_role", "update_roles"].includes(action)) {
      const requestedRoleKeys = action === "update_roles" && Array.isArray(body.role_keys)
        ? [...new Set(body.role_keys.map((key: unknown) => clean(key, 40)))]
        : [clean(body.role_key, 40)];
      if (!requestedRoleKeys.includes("institution_admin")) {
      const { data: adminRole, error: adminRoleError } = await admin.from("roles")
        .select("id").eq("key", "institution_admin").single();
      if (adminRoleError) throw adminRoleError;
      if (!adminRole) return response({ error: "Institution administrator role is not configured." }, 500, origin);
      const { data: admins, error: adminsError } = await admin.from("membership_roles")
        .select("membership_id").eq("institution_id", institution.id).eq("role_id", adminRole.id);
      if (adminsError) throw adminsError;
      const { data: activeMemberships, error: activeError } = await admin.from("memberships")
        .select("id").eq("institution_id", institution.id).eq("status", "active");
      if (activeError) throw activeError;
      const activeIds = new Set((activeMemberships ?? []).map((m) => m.id));
      const remaining = (admins ?? []).filter((a) => a.membership_id !== membershipId && activeIds.has(a.membership_id));
      if (!remaining.length) return response({ error: "The institution must keep at least one active administrator." }, 409, origin);
      }
    }

    if (["update_role", "update_roles"].includes(action)) {
      if (target.status !== "active") {
        return response({ error: "Only active memberships can have their roles changed." }, 409, origin);
      }
      const requestedRoleKeys = action === "update_roles" && Array.isArray(body.role_keys)
        ? body.role_keys.map((key: unknown) => clean(key, 40))
        : [clean(body.role_key, 40)];
      const nextRoleKeys: string[] = [...new Set<string>(requestedRoleKeys)];
      const directorSubprofile = clean(body.director_subprofile, 40);
      if (nextRoleKeys.includes("director") && !directorSubprofiles.has(directorSubprofile)) {
        return response({ error: "Select a Directivos subprofile." }, 400, origin);
      }
      if (!nextRoleKeys.length || nextRoleKeys.some((key) => !allowedRoles.has(key) || !roles.has(key))) {
        return response({ error: "Select at least one valid profile." }, 400, origin);
      }
      const nextRoles = nextRoleKeys.map((key) => roles.get(key)!);
      const { error: removeError } = await admin.from("membership_roles").delete()
        .eq("membership_id", membershipId).eq("institution_id", institution.id);
      if (removeError) throw removeError;
      const { error: insertError } = await admin.from("membership_roles").insert(
        nextRoles.map((role) => ({
          membership_id: membershipId, institution_id: institution.id, role_id: role.id,
        })),
      );
      if (insertError) {
        const previousRoles = currentRoleKeys.map((key) => roles.get(key)).filter((role) => Boolean(role));
        if (previousRoles.length) {
          await admin.from("membership_roles").insert(
            previousRoles.map((role) => ({
              membership_id: membershipId, institution_id: institution.id, role_id: role!.id,
            })),
          );
        }
        throw insertError;
      }
      const { error: subprofileError } = await admin.from("memberships").update({
        director_subprofile: nextRoleKeys.includes("director") ? directorSubprofile : null,
      }).eq("id", membershipId).eq("institution_id", institution.id);
      if (subprofileError) throw subprofileError;
      await audit(institution.id, actor.id, "membership.roles_changed", membershipId, {
        from: currentRoleKeys, to: nextRoleKeys,
      });
      return response({ ok: true }, 200, origin);
    }

    if (action === "set_status") {
      const status = clean(body.status, 20);
      if (!["active", "suspended"].includes(status)) return response({ error: "Invalid account status." }, 400, origin);
      if (!["active", "suspended"].includes(target.status)) {
        return response({ error: "Pending invitations and ended memberships cannot be activated through status changes. Use explicit invitation approval." }, 409, origin);
      }
      if (target.status === "active" && status === "suspended" && currentRoleKeys.includes("institution_admin")) {
        const { data: adminRole } = await admin.from("roles").select("id").eq("key", "institution_admin").single();
        if (!adminRole) return response({ error: "Institution administrator role is not configured." }, 500, origin);
        const { data: otherAdmins, error } = await admin.from("membership_roles")
          .select("membership_id").eq("institution_id", institution.id).eq("role_id", adminRole.id);
        if (error) throw error;
        const { data: activeMemberships, error: activeError } = await admin.from("memberships")
          .select("id").eq("institution_id", institution.id).eq("status", "active");
        if (activeError) throw activeError;
        const activeIds = new Set((activeMemberships ?? []).map((m) => m.id));
        const remaining = (otherAdmins ?? []).filter((a) => a.membership_id !== membershipId && activeIds.has(a.membership_id));
        if (!remaining.length) return response({ error: "The institution must keep at least one active administrator." }, 409, origin);
      }
      const { error } = await admin.from("memberships").update({ status }).eq("id", membershipId).eq("institution_id", institution.id);
      if (error) throw error;
      await audit(institution.id, actor.id, status === "suspended" ? "membership.suspended" : "membership.reactivated", membershipId, {
        previous_status: target.status, status,
      });
      return response({ ok: true }, 200, origin);
    }
    return response({ error: "Unsupported action." }, 400, origin);
  } catch (error) {
    console.error("manage-institution-users:", error);
    return response({ error: "The operation could not be completed. Check the institution configuration and try again." }, 500, origin);
  }
});

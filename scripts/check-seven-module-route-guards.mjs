import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const read = (path) => readFileSync(join(process.cwd(), path), "utf8");
const workspace = read("src/app/dashboard/[slug]/page.tsx");
const teaching = read("src/app/dashboard/[slug]/teaching/page.tsx");
const prefect = read("src/app/dashboard/[slug]/prefect/page.tsx");
const student = read("src/app/dashboard/[slug]/student/page.tsx");
const tutor = read("src/app/dashboard/[slug]/portal/page.tsx");
const direction = read("src/app/dashboard/[slug]/direction/page.tsx");
const administrative = read("src/app/dashboard/[slug]/administrative/page.tsx");
const adminCenter = read("src/app/dashboard/[slug]/admin-center/page.tsx");
const appointment = read("src/app/dashboard/[slug]/teaching/[divisionId]/actions.ts");
const prefectAttendance = read("src/app/dashboard/[slug]/prefect/attendance/actions.ts");
const attendance = read("src/app/dashboard/[slug]/attendance/actions.ts");
const grades = read("src/app/dashboard/[slug]/grades/actions.ts");
const reportWorkflow = read("src/app/dashboard/[slug]/report-cards/workflow-actions.ts");
const studentActions = read("src/app/dashboard/[slug]/students/actions.ts");
const administrativeActions = read("src/app/dashboard/[slug]/administrative/actions.ts");
const prefectActions = read("src/app/dashboard/[slug]/prefect/actions.ts");
const studentProfile = read("src/app/dashboard/[slug]/student/profile/page.tsx");
const studentTasks = read("src/app/dashboard/[slug]/student/tasks/page.tsx");
const guardianAttendance = read("src/app/dashboard/[slug]/portal/attendance/[studentId]/page.tsx");
const gradesPage = read("src/app/dashboard/[slug]/grades/page.tsx");
const attendancePage = read("src/app/dashboard/[slug]/attendance/page.tsx");
const reportCardsPage = read("src/app/dashboard/[slug]/report-cards/page.tsx");
const messagesActions = read("src/app/dashboard/[slug]/messages/actions.ts");
const prefectNovelties = read("src/app/dashboard/[slug]/prefect/novelties/page.tsx");
const administrativePage = read("src/app/dashboard/[slug]/administrative/page.tsx");
const appointmentsPage = read("src/app/dashboard/[slug]/appointments/page.tsx");
const appointmentsActions = read("src/app/dashboard/[slug]/appointments/actions.ts");
const messagesPage = read("src/app/dashboard/[slug]/messages/page.tsx");
const rejectedModuleAudit = read("supabase/migrations/20261201210000_superadmin_rejected_module_actions_audit.sql");
const rejectedPrefectAdminAudit = read("supabase/migrations/20261201220000_superadmin_rejected_prefect_admin_actions_audit.sql");
const messageDetailPage = read("src/app/dashboard/[slug]/messages/[conversationId]/page.tsx");
const classroomPage = read("src/app/dashboard/[slug]/classroom/[classroomId]/page.tsx");
const classroomResources = read("src/app/dashboard/[slug]/classroom/[classroomId]/assignment-resources.tsx");
const classroomResourceAudit = read("supabase/migrations/20261201180000_superadmin_classroom_assignment_resources_audit.sql");
const moduleReadAudit = read("supabase/migrations/20261201190000_superadmin_module_read_audit.sql");
const prefectDivisionScopeFix = read("supabase/migrations/20261201230000_superadmin_prefect_division_scope_fix.sql");
const reportActions = read("src/app/dashboard/[slug]/report-cards/actions.ts");
const announcementsActions = read("src/app/dashboard/[slug]/announcements/actions.ts");
const pages = [
  ["Docentes", teaching, 'row.roles?.key === "teacher"', 'permissions.has("classroom.read")'],
  ["Preceptor", prefect, 'row.roles?.key === "prefect"', 'permissions.has("attendance.read")'],
  ["Alumnos", student, 'roles.includes("student")', '.eq("status", "active")'],
  ["Tutor", tutor, 'roleKeys.includes("guardian")', '.eq("status", "active")'],
  ["Directivos", direction, 'role==="director" || role==="institution_admin"', 'permissions.has("grades.read")'],
  ["Administrativos", administrative, 'role==="administrative" || role==="institution_admin"', 'permissions.has("administrative_records.read")'],
  ["Administrador", adminCenter, 'row.roles?.key === "institution_admin"', 'permissions.has("institution.manage")'],
];
for (const [name, source, roleGuard, permissionGuard] of pages) {
  assert.ok(source.includes(roleGuard), name + ": role guard missing");
  assert.ok(source.includes(permissionGuard), name + ": permission guard missing");
  assert.ok(source.includes("auth.getUser()"), name + ": server authentication missing");
  assert.ok(source.includes("redirect("), name + ": unauthorized profile must be rejected, not merely hidden");
  assert.match(source, /\.eq\("status",\s*"active"\)/, name + ": active institution/membership guard missing");
  assert.match(source, /role|roles|roleKeys/, name + ": profile identity check missing");
}
assert.ok(workspace.includes('.eq("status", "active").maybeSingle()'), "inactive institution must not open");
assert.ok(workspace.includes("module.permissions.every"), "navigation must require every declared permission");
assert.ok(workspace.includes("roleKeys.includes(module.role)"), "navigation must match institutional role");
assert.ok(tutor.includes('roleKeys.includes("guardian")'), "Tutor route must require guardian role");
assert.ok(!tutor.includes('roleKeys.includes("student")'), "student must be denied the Tutor route");
assert.ok(administrative.includes('role==="administrative" || role==="institution_admin"'), "administrative route must require an authorized institutional profile");
assert.ok(direction.includes("if(roleError) redirect"), "Directivos must fail closed when role lookup fails");
assert.ok(teaching.includes("if (roleError) throw"), "Docentes must fail closed when role lookup fails");
assert.ok(adminCenter.includes("isAdmin"), "Administrador must require institutional admin identity");
for (const [name, source] of [["perfil de alumno", studentProfile], ["tareas de alumno", studentTasks], ["asistencia de tutor", guardianAttendance], ["calificaciones", gradesPage], ["asistencia", attendancePage], ["boletines", reportCardsPage]]) {
  assert.match(source, /\.eq\("status",\s*"active"\)/, name + ": active institution/membership guard missing");
  assert.match(source, /role|roles|roleKeys/, name + ": profile identity check missing");
}
assert.ok(student.includes('.eq("recipient_membership_id", membership.id)'), "student notification count must be membership-scoped");
const slash = String.fromCharCode(92);
const validDatePattern = "!/^" + slash + "d{4}-" + slash + "d{2}-" + slash + "d{2}T" + slash + "d{2}:" + slash + "d{2}$/.test(scheduledRaw)";
const doubleEscapedDatePattern = "!/^" + slash + slash + "d{4}";
assert.ok(appointment.includes(validDatePattern), "appointment datetime regex must use single escapes");
assert.ok(!appointment.includes(doubleEscapedDatePattern), "appointment datetime regex must not match literal backslash-d");
assert.ok(appointment.includes("create_teacher_guardian_appointment"));
assert.ok(appointment.includes("auth.getUser()"));
assert.ok(appointment.includes("if(error||!data) redirect"), "appointments must fail closed when the scoped RPC rejects the request");
assert.ok(prefectAttendance.includes('permissions.has("attendance.manage")'));
assert.ok(prefectAttendance.includes('assignment_type","prefect"'));
assert.ok(attendance.includes('permissions.has("attendance.manage")'));
assert.ok(attendance.includes("canManageDivision"));
assert.ok(attendance.includes('.from("course_subjects")'), "subject-based staff assignments must grant attendance only within their course");
assert.ok(grades.includes('permissions.has("grades.manage")'));
assert.ok(reportWorkflow.includes('"report_cards.approve"'));
assert.ok(reportWorkflow.includes('"report_cards.publish"'));
assert.ok(studentActions.includes('permissions.has("students.manage")'));
assert.ok(administrative.includes('permissions.has("administrative_records.read")'), "administrative read requires its explicit permission");
assert.ok(administrative.includes('platform_list_workspace_permissions'), "Superadmin administrative access must use the effective workspace permission RPC");
assert.ok(administrative.includes('permissions.has("administrative_records.manage")'), "Superadmin administrative mutations must require the effective manage permission");
assert.ok(administrativeActions.includes('requireInstitutionActionContext(slug, "administrative_records.manage")'), "administrative writes must use the shared active-workspace permission guard");
assert.ok(administrativeActions.includes('"administrative_records.create"') && administrativeActions.includes('"administrative_records.update"'), "Superadmin administrative writes rejected without an active workspace must be audited");
assert.ok(administrativeActions.includes("auditRejectedAdministrativeAction") && administrativeActions.includes("auditInvalidAdministrativeAttempt"), "failed and invalid Superadmin administrative submissions must record their rejected attempt");
assert.ok(prefectActions.includes('"prefect_novelties.create"') && prefectActions.includes('"prefect_novelties.update"'), "Superadmin prefect novelty writes rejected without an active workspace must be audited");
assert.ok(prefectActions.includes("auditRejectedPrefectAction") && prefectActions.includes("auditInvalidPrefectAttempt"), "failed and invalid Superadmin prefect novelty submissions must record their rejected attempt");
assert.ok(rejectedPrefectAdminAudit.includes("'administrative_records.create'") && rejectedPrefectAdminAudit.includes("'prefect_novelties.update'"), "rejected-action audit RPC must allowlist the audited administrative and prefect actions");

for (const [name, source] of [["calificaciones", grades], ["alumnos", studentActions], ["asistencia", attendance], ["boletines", reportActions], ["anuncios", announcementsActions]]) {
  assert.match(source, /\.eq\("status",\s*"active"\)/, name + ": active institution/membership guard missing");
  assert.match(source, /permissions\.has\(/, name + ": explicit permission check missing");
}
assert.ok(appointmentsActions.includes("platform_audit_rejected_module_action"), "rejected Superadmin citation actions must be audited");
assert.ok(appointmentsActions.includes('"appointments.respond"') && appointmentsActions.includes('"appointments.create"'), "Superadmin citation response and creation attempts must be logged before rejection");
assert.ok(appointmentsActions.includes('"platform_resolve_institution_workspace_by_slug"') && appointmentsActions.includes('"appointments.update")'), "Superadmin appointment updates rejected without an active workspace must still be audited");
assert.ok(messagesActions.includes("platform_audit_rejected_module_action"), "rejected Superadmin messaging actions must be audited");
for (const action of ["messages.conversation.create", "messages.send", "messages.mark_read"]) {
  assert.ok(messagesActions.includes(`"${action}"`), `Superadmin messaging action ${action} must be audited before rejection`);
}
assert.ok(rejectedModuleAudit.includes("private.require_platform_superadmin()"), "rejected-action audit RPC must verify the global Superadmin identity");
assert.ok(rejectedModuleAudit.includes("'platform.superadmin.module_action.denied'") && rejectedModuleAudit.includes("'denied'"), "rejected Superadmin actions must append denied audit events");
assert.ok(rejectedModuleAudit.includes("revoke all on function public.platform_audit_rejected_module_action") && rejectedModuleAudit.includes("to authenticated"), "rejected-action audit RPC must not be executable by public or anon");
assert.ok(messagesActions.includes("auth.getUser()"), "messages must authenticate on the server");
assert.ok(messagesActions.includes('.eq("status", "active")'), "messages must require an active institution membership");
for (const rpc of ["create_direct_conversation", "send_conversation_message", "mark_conversation_read"]) {
  assert.ok(messagesActions.includes(`rpc("${rpc}"`), `messages must use the authorized ${rpc} RPC`);
}
assert.ok((messagesActions.match(/if \(error/g) ?? []).length >= 2, "message writes must fail closed on RPC errors");
assert.ok(prefectNovelties.includes("platform_audit_workspace_prefect_novelties_read"), "Superadmin Preceptoría reads must be audited");
assert.ok(prefectDivisionScopeFix.includes("'prefect_notes.manage'"), "Superadmin workspace must be explicitly allowed to manage prefect novelties");
assert.ok(prefectDivisionScopeFix.includes("d.id = p_division_id") && prefectDivisionScopeFix.includes("d.institution_id = p_institution_id"), "Superadmin division access must verify that the division belongs to the active institution");

assert.ok(administrativePage.includes("platform_audit_workspace_administrative_records_read"), "Superadmin administrative reads must be audited");
assert.ok(appointmentsPage.includes("platform_list_workspace_appointments"), "Superadmin appointments must use the audited workspace RPC");
assert.ok(messagesPage.includes("platform_list_workspace_conversations"), "Superadmin message lists must use the audited workspace RPC");
assert.ok(messageDetailPage.includes("platform_list_workspace_conversation_messages"), "Superadmin message detail must use the audited workspace RPC");
assert.ok(messageDetailPage.includes("No se puede enviar un mensaje hasta recuperar el historial de esta conversación.") && messageDetailPage.includes(": !isSuperadminWorkspace ? <form action={sendConversationMessage}"), "message sending must be blocked when the conversation history/audit read fails");
assert.ok(classroomPage.includes("canManage={canEditAssignments} isSuperadminWorkspace={isSuperadminWorkspace}"), "Superadmin must receive only the audited assignment-resource controls");
assert.ok(classroomResources.includes("p_reason:isSuperadminWorkspace?reason.trim():null"), "Superadmin resource mutations must pass their reason");
assert.ok(classroomResources.includes("p_request_id:requestId"), "Superadmin resource mutations must pass a request id");
assert.ok(classroomResourceAudit.includes("platform.superadmin.classroom.assignment_resource.upload_finalize"), "Superadmin resource uploads must be audited on finalization");
assert.ok(moduleReadAudit.includes("platform.superadmin.prefect_novelties.read") && moduleReadAudit.includes("platform.superadmin.administrative_records.read"), "Superadmin module reads must be appended to the audit log");
console.log("Passed seven institutional route guards, active institution/membership checks, role-permission navigation and representative write-action authorization checks.");

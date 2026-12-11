export const INSTITUTION_EXPORT_MODULES = [
  { key: "campuses", title: "Sedes" },
  { key: "grading_scales", title: "Escalas de calificación" },
  { key: "grading_scale_levels", title: "Niveles de escala" },
  { key: "academic_years", title: "Ciclos lectivos" },
  { key: "education_levels", title: "Niveles educativos" },
  { key: "courses", title: "Cursos" },
  { key: "subjects", title: "Materias" },
  { key: "divisions", title: "Divisiones" },
  { key: "course_subjects", title: "Materias por curso" },
  { key: "students", title: "Alumnos" },
  { key: "student_memberships", title: "Vínculos de alumnos" },
  { key: "guardians", title: "Tutores" },
  { key: "enrollments", title: "Matrículas" },
  { key: "enrollment_events", title: "Historial de matrículas" },
  { key: "student_guardians", title: "Relaciones tutor-alumno" },
  { key: "staff_assignments", title: "Asignaciones de personal" },
  { key: "administrative_records", title: "Legajos administrativos" },
  { key: "admin_documents", title: "Documentación administrativa" },
  { key: "prefect_novelties", title: "Novedades de preceptoría" },
  { key: "teacher_guardian_appointments", title: "Citaciones" },
  { key: "prefect_attendance_sessions", title: "Sesiones de asistencia de preceptoría" },
  { key: "prefect_attendance_records", title: "Registros de asistencia de preceptoría" },
  { key: "notifications", title: "Notificaciones" },
  { key: "notification_preferences", title: "Preferencias de notificación" },
  { key: "grading_periods", title: "Períodos de calificación" },
  { key: "grading_period_events", title: "Historial de períodos" },
  { key: "report_card_workflows", title: "Flujos de boletines" },
  { key: "report_card_workflow_events", title: "Historial de boletines" },
  { key: "report_card_snapshots", title: "Boletines emitidos" },
  { key: "student_period_observations", title: "Observaciones por período" },
  { key: "academic_calendar_events", title: "Calendario académico" },
  { key: "attendance_sessions", title: "Sesiones de asistencia" },
  { key: "attendance_records", title: "Registros de asistencia" },
  { key: "assessments", title: "Evaluaciones" },
  { key: "grade_records", title: "Calificaciones" },
  { key: "grade_record_events", title: "Historial de calificaciones" },
  { key: "virtual_classrooms", title: "Aulas virtuales" },
  { key: "classroom_members", title: "Integrantes de aulas" },
  { key: "classroom_teacher_permissions", title: "Permisos docentes delegados" },
  { key: "classroom_teacher_permission_events", title: "Historial de permisos docentes" },
  { key: "classroom_materials", title: "Materiales de aula" },
  { key: "classroom_assignment_resources", title: "Recursos de tareas" },
  { key: "classroom_file_objects", title: "Metadatos de archivos de aula" },
  { key: "assignments", title: "Tareas" },
  { key: "submissions", title: "Entregas" },
  { key: "submission_revisions", title: "Revisiones de entregas" },
  { key: "submission_grade_events", title: "Historial de devoluciones" },
  { key: "submission_file_events", title: "Historial de adjuntos entregados" },
  { key: "classroom_term_feedback", title: "Seguimiento trimestral cualitativo" },
  { key: "classroom_term_feedback_events", title: "Historial de seguimiento trimestral" },
  { key: "announcements", title: "Anuncios" },
  { key: "conversations", title: "Conversaciones" },
  { key: "conversation_members", title: "Participantes de conversaciones" },
  { key: "messages", title: "Mensajes" },
  { key: "public_site_pages", title: "Páginas institucionales" },
  { key: "import_trace", title: "Trazabilidad de importaciones" },
] as const;

export type InstitutionExportModule = typeof INSTITUTION_EXPORT_MODULES[number]["key"];

export function csvForRows(rows: Array<Record<string, unknown>>) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
  const quote = (value: unknown) => {
    const raw = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return '"' + raw.replace(/"/g, '""') + '"';
  };
  return [columns.map(quote).join(","), ...rows.map((row) => columns.map((key) => quote(row[key])).join(","))].join("\r\n");
}

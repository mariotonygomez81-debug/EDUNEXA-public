import { ClipboardList, Save, Link2 } from "lucide-react";
import { linkClassroomAssignmentAssessment, updateClassroomAssignment } from "./actions";
import AjaxForm from "./ajax-form";

type Assignment = { id:string; title:string; instructions:string|null; due_at:string|null; max_score:number|null; published_at:string|null };
export type AssessmentOption = {
  assignment_id: string;
  assessment_id: string | null;
  assessment_title: string | null;
  assessment_max_score: number | null;
  grading_period_id: string | null;
  grading_period_name: string | null;
  linked_assessment_id: string | null;
};

function toLocalInput(value:string|null) {
  if(!value) return "";
  const date=new Date(value);
  if(Number.isNaN(date.getTime())) return "";
  const local=new Date(date.getTime()-date.getTimezoneOffset()*60000);
  return local.toISOString().slice(0,16);
}

export default function ClassroomAssignmentEditor({
  slug,classroomId,assignment,isSuperadminWorkspace=false,assessmentOptions=[],canLinkAssessment=false,
}:{slug:string;classroomId:string;assignment:Assignment;isSuperadminWorkspace?:boolean;assessmentOptions?:AssessmentOption[];canLinkAssessment?:boolean}) {
  const linkedAssessmentId=assessmentOptions.find(option=>option.linked_assessment_id)?.linked_assessment_id??null;
  const candidates=assessmentOptions.filter(option=>option.assessment_id!==null);
  const linked=candidates.find(option=>option.assessment_id===linkedAssessmentId);
  return <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-indigo-700"><ClipboardList size={16}/> Configurar actividad</summary>
    <div className="space-y-4 border-t border-slate-200 p-4">
      <AjaxForm action={updateClassroomAssignment} className="grid gap-3">
        <input type="hidden" name="slug" value={slug}/><input type="hidden" name="classroom_id" value={classroomId}/><input type="hidden" name="assignment_id" value={assignment.id}/>
        <label className="block text-sm font-medium">Título<input name="title" required minLength={3} maxLength={160} defaultValue={assignment.title} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"/></label>
        <label className="block text-sm font-medium">Consigna<textarea name="instructions" maxLength={20000} rows={4} defaultValue={assignment.instructions??""} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"/></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium">Fecha límite<input name="due_at" type="datetime-local" defaultValue={toLocalInput(assignment.due_at)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"/></label>
          <label className="block text-sm font-medium">Evaluación<select name="grading_mode" defaultValue={assignment.max_score===null?"ungraded":"graded"} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"><option value="graded">Con calificación · 100%</option><option value="ungraded">Sin puntaje · devolución cualitativa</option></select></label>
        </div>
        <p className="text-xs text-slate-500">La actividad puede ser calificada sobre 100 o recibir solamente devolución cualitativa.</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publish" defaultChecked={Boolean(assignment.published_at)}/> Publicada y visible para los participantes</label>
        <p className="text-xs text-slate-500">No se podrá cambiar a “Sin puntaje” si la actividad ya tiene calificaciones numéricas guardadas.</p>
        {isSuperadminWorkspace ? <label className="block text-sm font-medium">Motivo de supervisión (obligatorio)<textarea name="superadmin_reason" required minLength={12} maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2" placeholder="Explicá por qué se modifica esta actividad desde la supervisión global."/></label> : null}
        <button className="inline-flex w-fit items-center gap-2 rounded-lg border border-violet-200 bg-violet-100 px-4 py-2 text-sm font-semibold text-violet-950 hover:bg-violet-200"><Save size={15}/> Guardar configuración</button>
      </AjaxForm>
      {canLinkAssessment && assignment.max_score!==null ? <section className="rounded-xl border border-indigo-100 bg-white p-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Link2 size={16}/> Impacto en el boletín</div>
        {linked ? <p className="mt-2 text-sm text-emerald-800">Vinculada con <strong>{linked.assessment_title}</strong> · {linked.grading_period_name}. Las próximas calificaciones se sincronizan de forma auditada.</p>
          : candidates.length ? <AjaxForm action={linkClassroomAssignmentAssessment} className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]">
            <input type="hidden" name="slug" value={slug}/><input type="hidden" name="classroom_id" value={classroomId}/><input type="hidden" name="assignment_id" value={assignment.id}/>
            <label className="text-xs font-medium text-slate-600">Vincular con una evaluación académica
              <select name="assessment_id" required defaultValue="" className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                <option value="" disabled>Seleccionar evaluación…</option>
                {candidates.map(option=><option key={option.assessment_id} value={option.assessment_id!}>{option.assessment_title} · {option.grading_period_name} · máximo {option.assessment_max_score}</option>)}
              </select>
            </label>
            <button className="self-end rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800">Vincular</button>
          </AjaxForm>
          : <p className="mt-2 text-xs text-slate-500">No hay evaluaciones abiertas y compatibles de esta materia y división. Las demás actividades no afectan el boletín.</p>}
      </section> : null}
    </div>
  </details>;
}

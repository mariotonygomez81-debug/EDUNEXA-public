import { FileText, Save } from "lucide-react";
import { updateClassroomMaterial } from "./actions";
import AjaxForm from "./ajax-form";

type Material = { id:string; title:string; body:string|null; published_at:string|null };

export default function ClassroomMaterialEditor({slug,classroomId,material,isSuperadminWorkspace=false}:{slug:string;classroomId:string;material:Material;isSuperadminWorkspace?:boolean}) {
  return <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-indigo-700"><FileText size={16}/> Editar mensaje</summary>
    <AjaxForm action={updateClassroomMaterial} className="grid gap-3 border-t border-slate-200 p-4">
      <input type="hidden" name="slug" value={slug}/><input type="hidden" name="classroom_id" value={classroomId}/><input type="hidden" name="material_id" value={material.id}/>
      <label className="block text-sm font-medium">Título<input name="title" required minLength={3} maxLength={160} defaultValue={material.title} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"/></label>
      <label className="block text-sm font-medium">Contenido<textarea name="body" maxLength={20000} rows={4} defaultValue={material.body??""} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2"/></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publish" defaultChecked={Boolean(material.published_at)}/> Publicado y visible para los participantes</label>{isSuperadminWorkspace ? <label className="block text-sm font-medium">Motivo de supervisión (obligatorio)<textarea name="superadmin_reason" required minLength={12} maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2" placeholder="Explicá por qué se modifica este mensaje desde la supervisión global."/></label> : null}
      <button className="inline-flex w-fit items-center gap-2 rounded-lg border border-violet-200 bg-violet-100 px-4 py-2 text-sm font-semibold text-violet-950 hover:bg-violet-200"><Save size={15}/> Guardar material</button>
    </AjaxForm>
  </details>;
}

"use client";

import { ArrowUpRight, Globe2, Languages, LockKeyhole, Network, Settings2, ShieldCheck } from "lucide-react";

const available = [
  { title: "Perfil regional institucional", detail: "Idioma (locale) y zona horaria se guardan por institución en public.institutions. Su edición está disponible en el ABM global de instituciones.", icon: Globe2, href: "/dashboard/platform/institutions", action: "Abrir ABM de instituciones" },
  { title: "Parámetros de clonación", detail: "El registro privado de configuración sincroniza perfil institucional, calendario académico, escalas de calificación y estructura académica. La copia está limitada a configuration_only.", icon: Network },
  { title: "Políticas de privilegios", detail: "El backend exige app_metadata.platform_role para Superadministrador, aprobación por una segunda persona para cambios de privilegio y protección del último Superadministrador.", icon: LockKeyhole },
  { title: "Políticas de acceso institucional", detail: "Los administradores operan dentro de su institución y membresía activa. El acceso delegado tiene institución, módulos autorizados, aprobación independiente y vencimiento máximo de 30 minutos.", icon: ShieldCheck },
];

const pending = [
  "No existe una entidad ni API de configuración global general para planes comerciales, límites de uso o cuotas.",
  "No se encontró un registro central de dominios institucionales ni un administrador global de dominios.",
  "No se encontró un catálogo central de plantillas globales de notificaciones.",
  "No hay un panel de parámetros regionales globales: locale y timezone pertenecen a cada institución.",
  "Las categorías branding, timetable_templates, notification_templates y module_settings están reservadas para clonación, pero no tienen una fuente general sincronizada identificada.",
];

export default function PlatformGlobalSettingsPanel() {
  return <section id="platform-global-settings" className="scroll-mt-6 space-y-4 rounded-2xl border border-violet-200/15 bg-violet-950/15 p-5">
    <header className="flex items-center gap-3">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-violet-200/20 bg-violet-200/10 text-violet-200"><Settings2 size={20}/></span>
      <div><p className="text-[11px] font-bold tracking-[.16em] text-violet-200">GOBIERNO DE PARÁMETROS</p><h2 className="text-xl font-bold text-white">Configuración global</h2><p className="mt-1 text-sm text-slate-400">Capacidades existentes y límites confirmados en el repositorio.</p></div>
    </header>

    <div className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 p-4">
      <div className="flex items-start gap-3"><ShieldCheck size={18} className="mt-0.5 shrink-0 text-emerald-200"/><div><p className="text-sm font-semibold text-emerald-100">Configuración disponible identificada</p><p className="mt-1 text-xs leading-5 text-slate-300">El repositorio contiene parámetros institucionales y políticas de autorización en backend. No contiene un almacén editable de parámetros globales de toda la plataforma.</p></div></div>
    </div>

    <div className="grid gap-3 md:grid-cols-2">
      {available.map(item => <article key={item.title} className="rounded-xl border border-white/10 bg-slate-950/45 p-4">
        <div className="flex items-center gap-2 text-violet-200"><item.icon size={17}/><h3 className="text-sm font-semibold text-white">{item.title}</h3></div>
        <p className="mt-2 text-xs leading-5 text-slate-400">{item.detail}</p>
        {item.href && <a href={item.href} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-violet-200 hover:text-violet-100">{item.action} <ArrowUpRight size={13}/></a>}
      </article>)}
    </div>

    <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-4">
      <div className="flex items-center gap-2 text-amber-200"><Languages size={17}/><h3 className="text-sm font-semibold text-amber-100">Capacidades globales todavía no implementadas</h3></div>
      <ul className="mt-3 space-y-2 text-xs leading-5 text-slate-300">{pending.map(item => <li key={item} className="flex gap-2"><span className="text-amber-200">•</span><span>{item}</span></li>)}</ul>
    </div>

    <p className="text-[11px] leading-5 text-slate-500">Panel informativo y de navegación. No altera políticas, planes, dominios, notificaciones ni parámetros institucionales. La inspección corresponde al código versionado; no se consultó ni modificó la configuración alojada.</p>
  </section>;
}

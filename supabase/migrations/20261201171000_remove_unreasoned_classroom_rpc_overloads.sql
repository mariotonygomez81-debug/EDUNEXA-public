-- Remove legacy overloads that could otherwise bypass mandatory Superadmin audit reasons.
drop function if exists public.create_classroom_material(uuid,text,text,boolean);
drop function if exists public.create_classroom_assignment(uuid,text,text,timestamptz,numeric,boolean);
drop function if exists public.update_classroom_material(uuid,uuid,text,text,boolean);
drop function if exists public.update_classroom_assignment(uuid,uuid,text,text,timestamptz,numeric,boolean);

drop function if exists private.create_classroom_material_impl(uuid,text,text,boolean);
drop function if exists private.create_classroom_assignment_impl(uuid,text,text,timestamptz,numeric,boolean);
drop function if exists private.update_classroom_material_impl(uuid,uuid,text,text,boolean);
drop function if exists private.update_classroom_assignment_impl(uuid,uuid,text,text,timestamptz,numeric,boolean);

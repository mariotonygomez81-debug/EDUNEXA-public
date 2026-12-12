-- Secretaría has explicit student read/manage permissions, so the shared
-- student-scope helper must recognize that role for RLS-protected reads.
--
-- The earlier division-scope hardening migration may already have included
-- secretary in this role list. Keep this historical follow-up safe for a clean
-- replay: accept the desired state, otherwise add the role to the exact
-- institution-administrator allowlist without rewriting unrelated role checks.
do $migration$
declare
  v_definition text;
  v_old_pattern text := $pattern$r\.key\s+in\s*\(\s*'institution_admin'\s*,\s*'administrative'\s*,\s*'director'\s*\)$pattern$;
  v_new text := $$r.key in ('institution_admin', 'administrative', 'director', 'secretary')$$;
begin
  select pg_get_functiondef('private.can_access_student(uuid,uuid,text)'::regprocedure)
    into v_definition;

  if v_definition is null then
    raise exception 'private.can_access_student(uuid,uuid,text) is required before enabling secretary student reads';
  end if;

  if v_definition ~* 'r\.key\s+in\s*\([^)]*''secretary''[^)]*\)' then
    return;
  end if;

  if v_definition !~* v_old_pattern then
    raise exception 'Expected institution student-read role allowlist was not found; migration stopped';
  end if;

  v_definition := regexp_replace(v_definition, v_old_pattern, v_new, 'i');
  execute v_definition;
end
$migration$;

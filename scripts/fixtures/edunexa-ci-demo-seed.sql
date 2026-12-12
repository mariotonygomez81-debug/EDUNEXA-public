-- Synthetic, CI-only prerequisite for the historical Colegio Demo trimester seed.
-- This row is never applied to the hosted Supabase project and contains no personal data.

insert into public.institutions (
  id, legal_name, display_name, slug, status, timezone, locale
) values (
  'c05e3742-66f3-4df6-890a-eeccb443291f',
  'Colegio Demo CI',
  'Colegio Demo CI',
  'colegio-demo-ci',
  'active',
  'America/Argentina/Buenos_Aires',
  'es-AR'
)
on conflict (id) do nothing;

insert into public.academic_years (
  id, institution_id, name, starts_on, ends_on, status
) values (
  '828ddad7-9025-444d-992e-b6193e75cedf',
  'c05e3742-66f3-4df6-890a-eeccb443291f',
  'Ciclo lectivo 2026 — CI',
  date '2026-01-01',
  date '2026-12-18',
  'active'
)
on conflict (id) do nothing;

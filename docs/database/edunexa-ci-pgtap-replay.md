# EDUNEXA — isolated classroom assessment pgTAP replay

## Purpose

Run the 29 structural assertions in
`supabase/tests/database/classroom_assignment_assessment_sync.test.sql`
against a disposable PostgreSQL database in GitHub Actions. The job must not
connect to the hosted Supabase project.

## Isolation boundary

- GitHub Actions starts the Supabase CLI stack locally and obtains its local
  `DB_URL` from `supabase status -o env`.
- The runner does not call `supabase link`, `supabase db push`, or any hosted
  project API. It uses only the local connection string created in that job.
- No hosted credentials, application rows, users, students, guardians, or
  institution records are copied into CI.
- The only hosted-project information used to build this replay is schema
  metadata and the SQL migration history. No table data was exported.

## Foundation baseline

The repository did not contain the pre-migration DDL for these eight tables:

- `public.institutions`
- `public.campuses`
- `public.memberships`
- `public.profiles`
- `public.roles`
- `public.permissions`
- `public.membership_roles`
- `public.role_permissions`

`scripts/fixtures/edunexa-foundation-ci.sql` recreates their initial columns,
defaults, primary/unique/foreign-key/check constraints, and RLS-enabled state.
It deliberately excludes columns added by later migrations, so those changes
are applied in their original sequence:

- `profiles.address`, `profiles.professional_titles`,
  `profiles.avatar_style`
- `memberships.director_subprofile`, `memberships.updated_at`,
  `memberships.invitation_accepted_at`
- institution contact, address, country, website, and logo fields

Supabase local supplies its own Auth schema, `auth.users`, `auth.uid()`, and
the platform database roles. The baseline contains no INSERT statements or
application data.

One historical migration (`20261121233000_classroom_term_gradebook.sql`) adds
the second and third trimester periods for the demo school. The runner inserts
only the two required synthetic parent rows (a CI-only `Colegio Demo`
institution and its 2026 academic year) from
`scripts/fixtures/edunexa-ci-demo-seed.sql` immediately before that migration.
This seed is not exported from Supabase, is never applied to the hosted project,
and contains no user or student records.

## Ordered migration replay

`scripts/ci/edunexa-migration-order.txt` is a committed, deterministic replay
manifest. It includes:

- all 239 migration versions registered in the hosted migration history;
- the second, separately versioned institution-branding revision, which
  shared a normalized migration name with an earlier revision;
- 10 branch-only migrations, interleaved by their version timestamps.

The manifest therefore contains 249 replay entries. For a migration name that
exists in the repository, the runner uses the current branch file. Missing
history entries were restored as SQL migration files from the authorized
read-only migration-history query. Some repository migration files differ
from their hosted historical statement text; the CI intentionally tests the
current branch's files, not a claim that the hosted project and branch are
identical.

## Runner behavior

`scripts/ci/run-classroom-assessment-pgtap.sh`:

1. Applies the eight-table foundation baseline to the disposable local DB.
2. Applies each path in the committed migration manifest, in manifest order,
   stopping immediately on a missing file or SQL error.
3. Installs pgTAP in the local `extensions` schema.
4. Runs the 29-assertion test in its own transaction and rolls it back.
5. Fails the job if any assertion is `not ok`, if the count is not 29, or if
   the plan is not `1..29`.

The separate `classroom-assessment-pgtap` workflow job starts and stops its
own disposable local Supabase stack. It is independent of the application
build job so the pgTAP result remains visible even if lint or another
application validation fails.

## Scope of the 29 assertions

These are structural/security-contract assertions: RLS and direct table
privileges, source-submission columns and uniqueness, RPC existence and
security modes, snapshot v3 content, immutability and guard triggers, deferred
restore FK, export/restore integration, and prevention of overwriting manual
grades.

They do not yet replace behavioral integration tests that create synthetic
institutions, assignments, submissions, and grade changes and exercise the
full transaction path end to end.

The clean replay also exercises historical follow-up migrations against the
actual ordered branch history. The Secretary student-read migration is
idempotent because the earlier division-scope hardening migration already
contains the Secretary role in the shared student-access allowlist.

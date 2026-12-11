-- EDUNEXA CI-only foundation baseline.
-- Reconstructs the pre-migration DDL for the eight institutional foundation tables.
-- Derived from read-only PostgreSQL catalog metadata; no application rows are included.
-- Later-added columns/constraints are intentionally left to their versioned migrations:
--   profiles: address, professional_titles, avatar_style
--   memberships: director_subprofile, updated_at, invitation_accepted_at
--   institutions: contact_email, contact_phone, address_line, city, province,
--                country, website_url, logo_path
-- Supabase local provides auth.users and the anon/authenticated/service_role roles.

create table public.institutions (
  id uuid not null default gen_random_uuid(),
  legal_name text not null,
  display_name text not null,
  slug text not null,
  tax_id text,
  status text not null default 'pending'::text,
  timezone text not null default 'America/Argentina/Buenos_Aires'::text,
  locale text not null default 'es-AR'::text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint institutions_pkey primary key (id),
  constraint institutions_slug_key unique (slug),
  constraint institutions_status_check
    check (status = any (array['pending'::text, 'active'::text, 'suspended'::text, 'archived'::text]))
);

create table public.roles (
  id uuid not null default gen_random_uuid(),
  key text not null,
  name text not null,
  description text,
  is_system boolean not null default true,
  created_at timestamptz not null default now(),
  constraint roles_pkey primary key (id),
  constraint roles_key_key unique (key)
);

create table public.permissions (
  id uuid not null default gen_random_uuid(),
  key text not null,
  description text not null,
  created_at timestamptz not null default now(),
  constraint permissions_pkey primary key (id),
  constraint permissions_key_key unique (key)
);

create table public.memberships (
  id uuid not null default gen_random_uuid(),
  institution_id uuid not null,
  user_id uuid not null,
  status text not null default 'invited'::text,
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  constraint memberships_pkey primary key (id),
  constraint memberships_id_institution_id_key unique (id, institution_id),
  constraint memberships_institution_id_user_id_key unique (institution_id, user_id),
  constraint memberships_institution_id_fkey
    foreign key (institution_id) references public.institutions(id) on delete cascade,
  constraint memberships_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade,
  constraint memberships_status_check
    check (status = any (array['invited'::text, 'active'::text, 'suspended'::text, 'ended'::text]))
);

create table public.campuses (
  id uuid not null default gen_random_uuid(),
  institution_id uuid not null,
  name text not null,
  code text,
  address text,
  phone text,
  is_main boolean not null default false,
  created_at timestamptz not null default now(),
  constraint campuses_pkey primary key (id),
  constraint campuses_id_institution_id_key unique (id, institution_id),
  constraint campuses_institution_id_code_key unique (institution_id, code),
  constraint campuses_institution_id_fkey
    foreign key (institution_id) references public.institutions(id) on delete cascade
);

create table public.profiles (
  id uuid not null,
  first_name text,
  last_name text,
  display_name text,
  phone text,
  avatar_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_pkey primary key (id),
  constraint profiles_id_fkey
    foreign key (id) references auth.users(id) on delete cascade
);

create table public.membership_roles (
  membership_id uuid not null,
  institution_id uuid not null,
  role_id uuid not null,
  assigned_at timestamptz not null default now(),
  constraint membership_roles_pkey primary key (membership_id, role_id),
  constraint membership_roles_membership_id_institution_id_fkey
    foreign key (membership_id, institution_id)
    references public.memberships(id, institution_id) on delete cascade,
  constraint membership_roles_role_id_fkey
    foreign key (role_id) references public.roles(id) on delete restrict
);

create table public.role_permissions (
  role_id uuid not null,
  permission_id uuid not null,
  constraint role_permissions_pkey primary key (role_id, permission_id),
  constraint role_permissions_permission_id_fkey
    foreign key (permission_id) references public.permissions(id) on delete cascade,
  constraint role_permissions_role_id_fkey
    foreign key (role_id) references public.roles(id) on delete cascade
);

alter table public.institutions enable row level security;
alter table public.campuses enable row level security;
alter table public.memberships enable row level security;
alter table public.profiles enable row level security;
alter table public.roles enable row level security;
alter table public.permissions enable row level security;
alter table public.membership_roles enable row level security;
alter table public.role_permissions enable row level security;

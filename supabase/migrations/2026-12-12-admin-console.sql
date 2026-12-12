-- Admin console (/admin in the web app, /v1/admin/* here): who may open it, what visits are
-- counted, and a log of what admins change.
--
-- Run once in Supabase → SQL Editor, BEFORE deploying the backend that serves /v1/admin.
-- Safe to run again: every statement only adds what is missing. Nothing is deleted.
-- The same statements are part of schema.sql (which sets up a database from nothing).
--
-- Then make yourself an admin (replace the address with your own sign-in email):
--   update public.users set is_admin = true where email = lower('you@example.com');

-- ---------------------------------------------------------------- who may open the admin console
alter table public.users add column if not exists is_admin boolean not null default false;

-- ---------------------------------------------------------------- visits
-- One row per page view or editor action, sent by the web app (POST /v1/events).
-- `visitor` is a random id the browser keeps (not a person, not an IP); `user_id` is set only when
-- the visitor is signed in. No IP address, user agent or referrer is stored.
-- The API deletes rows older than 400 days when the admin overview is read.
create table if not exists public.site_events (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  -- 'view' | 'editor_open' | 'export' | 'template_use'
  kind        text not null,
  path        text,
  visitor     text,
  user_id     text references public.users (id) on delete set null
);
create index if not exists site_events_created_idx on public.site_events (created_at);
create index if not exists site_events_kind_idx on public.site_events (kind, created_at);
create index if not exists site_events_user_idx on public.site_events (user_id, created_at desc) where user_id is not null;
alter table public.site_events enable row level security;

-- ---------------------------------------------------------------- what admins changed
create table if not exists public.admin_actions (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(),
  admin_id        text references public.users (id) on delete set null,
  target_user_id  text references public.users (id) on delete set null,
  -- 'credits' | 'status' | 'plan'
  action          text not null,
  detail          jsonb not null default '{}'::jsonb
);
create index if not exists admin_actions_created_idx on public.admin_actions (created_at desc);
create index if not exists admin_actions_target_idx on public.admin_actions (target_user_id, created_at desc);
alter table public.admin_actions enable row level security;

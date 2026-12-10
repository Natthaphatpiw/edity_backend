-- Edity database schema for Supabase (Postgres 15+).
--
-- How to apply: Supabase dashboard → SQL Editor → New query → paste this whole file → Run.
-- Then (optional, demo data) run supabase/seed.sql the same way.
--
-- The backend connects with DATABASE_URL as the `postgres` role, which owns these tables and
-- bypasses row-level security. RLS is switched on for every table with no policies, so the
-- public anon/authenticated keys (PostgREST) cannot read or write anything here.
--
-- Safe to re-run: every statement is idempotent.

-- ---------------------------------------------------------------- users
-- One row per account. Better Auth (in the web app) creates and updates the identity columns
-- (name, email, email_verified, image); the API owns the rest.
create table if not exists public.users (
  id          text primary key,
  name        text not null,
  email       text not null unique,
  role        text not null default 'creator' check (role in ('creator', 'brand')),
  -- creator profile id when role = creator (no FK: creators.user_id points back here)
  creator_id  text,
  -- true only for sample accounts from seed.sql
  demo        boolean not null default false,
  created_at  timestamptz not null default now()
);
-- columns added with real sign-in and credits (kept as ALTERs so re-running upgrades an old database)
alter table public.users alter column demo set default false;
alter table public.users alter column role set default 'creator';
alter table public.users add column if not exists email_verified  boolean not null default false;
alter table public.users add column if not exists image           text;
alter table public.users add column if not exists updated_at      timestamptz not null default now();
-- standard: pays with credits · trial: uses the AI free (credits untouched) · suspended: AI off.
-- Change it by hand in Supabase (Table Editor → users → status).
alter table public.users add column if not exists status          text not null default 'standard';
-- whole credits left; can dip below 0 while a run that started above 0 finishes
alter table public.users add column if not exists credits         integer not null default 0;
-- the part of a credit already used but not yet taken from `credits` (always 0 ≤ carry < 1)
alter table public.users add column if not exists credit_carry    numeric(10, 4) not null default 0;
-- when the free sign-up credits were given (null = not yet)
alter table public.users add column if not exists signup_bonus_at timestamptz;
do $$ begin
  alter table public.users add constraint users_status_check check (status in ('standard', 'trial', 'suspended'));
exception when duplicate_object then null; end $$;
-- Better Auth looks accounts up by lower-case email
update public.users set email = lower(email) where email <> lower(email);

-- ---------------------------------------------------------------- what the AI remembers ("Creator Editing DNA")
create table if not exists public.creator_memory (
  user_id     text primary key references public.users (id) on delete cascade,
  -- { edits, avgSfxPct, captionModes, musicModes, pacing }
  habits      jsonb not null default '{"edits":0,"avgSfxPct":null,"captionModes":{},"musicModes":{},"pacing":{}}'::jsonb,
  -- things the user told us directly, e.g. "ไม่ชอบเพลงดัง"
  notes       jsonb not null default '[]'::jsonb,
  -- last 40 events: { id, at, kind, text }
  events      jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now()
);

create table if not exists public.style_profiles (
  id           text primary key,
  user_id      text not null references public.users (id) on delete cascade,
  name         text not null,
  source_name  text not null default '',
  -- StyleDNA read from the reference clip
  dna          jsonb not null,
  is_default   boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists style_profiles_user_id_idx on public.style_profiles (user_id, created_at desc);

-- ---------------------------------------------------------------- templates (CapCut-style)
create table if not exists public.templates (
  id             text primary key,
  title          text not null,
  description    text not null default '',
  category       text not null,
  tags           jsonb not null default '[]'::jsonb,
  aspect_ratio   text not null,
  duration       double precision not null,
  slot_count     integer not null,
  spec           jsonb not null,
  -- Vercel Blob URL, or a path served by the web app (/brand/...)
  cover          text not null,
  preview_video  text,
  -- author can be a user id or a seeded creator id, so no FK
  author_id      text not null,
  author_name    text not null,
  author_handle  text not null,
  price          integer not null default 0 check (price >= 0),
  uses           integer not null default 0,
  saves          integer not null default 0,
  source         text not null check (source in ('edity', 'community', 'ai')),
  status         text not null check (status in ('draft', 'published')),
  created_at     timestamptz not null default now()
);
create index if not exists templates_feed_idx on public.templates (status, uses desc);
create index if not exists templates_author_idx on public.templates (author_id);

create table if not exists public.saved_templates (
  user_id      text not null references public.users (id) on delete cascade,
  template_id  text not null references public.templates (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (user_id, template_id)
);

create table if not exists public.template_purchases (
  user_id      text not null references public.users (id) on delete cascade,
  template_id  text not null references public.templates (id) on delete cascade,
  price        integer not null,
  created_at   timestamptz not null default now(),
  primary key (user_id, template_id)
);
create index if not exists template_purchases_template_idx on public.template_purchases (template_id);

-- ---------------------------------------------------------------- KOL marketplace
create table if not exists public.creators (
  id                text primary key,
  user_id           text unique references public.users (id) on delete set null,
  handle            text not null unique,
  name              text not null,
  bio               text not null default '',
  city              text not null default '',
  categories        jsonb not null default '[]'::jsonb,
  -- [{ platform, followers, avgViews }]
  platforms         jsonb not null default '[]'::jsonb,
  rating            double precision not null default 0,
  review_count      integer not null default 0,
  completed_orders  integer not null default 0,
  repeat_clients    integer not null default 0,
  response_hours    integer not null default 0,
  on_time_pct       integer not null default 100,
  verified          boolean not null default false,
  level             text not null default 'new' check (level in ('new', 'rising', 'pro')),
  -- [{ title, platform, views, thumb }]
  portfolio         jsonb not null default '[]'::jsonb,
  joined_at         timestamptz not null default now(),
  -- seed profiles shown before real creators sign up
  demo              boolean not null default false
);

create table if not exists public.services (
  id            text primary key,
  creator_id    text not null references public.creators (id) on delete cascade,
  title         text not null,
  category      text not null,
  platforms     jsonb not null default '[]'::jsonb,
  cover         text not null default '',
  description   text not null default '',
  -- [{ tier, name, description, price, days, revisions, deliverables, usageRights }]
  packages      jsonb not null,
  faq           jsonb not null default '[]'::jsonb,
  rating        double precision not null default 0,
  review_count  integer not null default 0,
  orders        integer not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists services_creator_idx on public.services (creator_id);
create index if not exists services_category_idx on public.services (category);

create table if not exists public.reviews (
  id          text primary key,
  order_id    text not null,
  service_id  text,
  creator_id  text not null references public.creators (id) on delete cascade,
  buyer_name  text not null,
  rating      double precision not null,
  -- { response, service, skill, value } each 1–5
  scores      jsonb not null,
  text        text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists reviews_creator_idx on public.reviews (creator_id, created_at desc);

create table if not exists public.jobs (
  id              text primary key,
  -- the poster; seeded jobs belong to brands that have no account, so no FK
  owner_id        text not null,
  brand_name      text not null,
  title           text not null,
  body            text not null,
  category        text not null,
  platforms       jsonb not null default '[]'::jsonb,
  budget_min      integer not null default 0,
  budget_max      integer not null default 0,
  deliverables    jsonb not null default '[]'::jsonb,
  follower_min    integer not null default 0,
  -- YYYY-MM-DD
  due             text not null,
  status          text not null default 'open' check (status in ('open', 'closed')),
  proposal_count  integer not null default 0,
  created_at      timestamptz not null default now()
);
create index if not exists jobs_open_idx on public.jobs (status, created_at desc);
create index if not exists jobs_owner_idx on public.jobs (owner_id);

create table if not exists public.proposals (
  id          text primary key,
  job_id      text not null references public.jobs (id) on delete cascade,
  creator_id  text not null references public.creators (id) on delete cascade,
  message     text not null,
  price       integer not null,
  days        integer not null,
  status      text not null default 'sent' check (status in ('sent', 'accepted', 'declined')),
  created_at  timestamptz not null default now(),
  unique (job_id, creator_id)
);
create index if not exists proposals_creator_idx on public.proposals (creator_id);

create table if not exists public.orders (
  id                 text primary key,
  buyer_id           text not null references public.users (id) on delete cascade,
  buyer_name         text not null,
  creator_id         text not null references public.creators (id) on delete cascade,
  creator_name       text not null,
  service_id         text,
  job_id             text,
  proposal_id        text,
  title              text not null,
  package_name       text not null,
  deliverables       jsonb not null default '[]'::jsonb,
  price              integer not null,
  buyer_fee          integer not null,
  creator_fee        integer not null,
  days               integer not null,
  revisions_allowed  integer not null,
  revisions_used     integer not null default 0,
  status             text not null check (status in (
                       'awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested',
                       'draft_approved', 'posted', 'completed', 'cancelled', 'disputed', 'refunded')),
  -- when the next automatic step happens if the buyer does nothing (72h)
  auto_at            timestamptz,
  -- [{ at, status, by, note }]
  events             jsonb not null default '[]'::jsonb,
  -- [{ at, kind: draft|post, link, note }]  link may be a Vercel Blob URL
  deliveries         jsonb not null default '[]'::jsonb,
  -- [{ id, at, from, text }]
  messages           jsonb not null default '[]'::jsonb,
  -- { rating, text, at }
  review             jsonb,
  contact_unlocked   boolean not null default false,
  created_at         timestamptz not null default now()
);
create index if not exists orders_buyer_idx on public.orders (buyer_id, created_at desc);
create index if not exists orders_creator_idx on public.orders (creator_id, created_at desc);
create index if not exists orders_proposal_idx on public.orders (proposal_id);

-- ---------------------------------------------------------------- lock down the public API
-- Only the backend (postgres role via DATABASE_URL) touches these tables.
alter table public.users              enable row level security;
alter table public.creator_memory     enable row level security;
alter table public.style_profiles     enable row level security;
alter table public.templates          enable row level security;
alter table public.saved_templates    enable row level security;
alter table public.template_purchases enable row level security;
alter table public.creators           enable row level security;
alter table public.services           enable row level security;
alter table public.reviews            enable row level security;
alter table public.jobs               enable row level security;
alter table public.proposals          enable row level security;
alter table public.orders             enable row level security;

-- ---------------------------------------------------------------- AI jobs (Upstash Workflow queue)
-- One row per queued AI stage. The browser polls it; the API deletes rows older than a day.
create table if not exists public.ai_jobs (
  id            text primary key,
  user_id       text references public.users (id) on delete cascade,
  kind          text not null,
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  result        jsonb,
  error         text,
  error_status  int,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists ai_jobs_created_idx on public.ai_jobs (created_at);
alter table public.ai_jobs enable row level security;

-- ---------------------------------------------------------------- sign-in (Better Auth)
-- Written by Better Auth, which runs inside the web app (etidy: src/lib/auth.ts maps its models
-- to these names). The API only reads auth_sessions to turn a Bearer token into a user.
create table if not exists public.auth_sessions (
  id          text primary key,
  token       text not null unique,
  user_id     text not null references public.users (id) on delete cascade,
  expires_at  timestamptz not null,
  ip_address  text,
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists auth_sessions_user_idx on public.auth_sessions (user_id);

-- how an account signs in: provider_id "credential" (password hash in `password`) or "google"
create table if not exists public.auth_accounts (
  id                        text primary key,
  account_id                text not null,
  provider_id               text not null,
  user_id                   text not null references public.users (id) on delete cascade,
  access_token              text,
  refresh_token             text,
  id_token                  text,
  access_token_expires_at   timestamptz,
  refresh_token_expires_at  timestamptz,
  scope                     text,
  password                  text,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
create index if not exists auth_accounts_user_idx on public.auth_accounts (user_id);
create index if not exists auth_accounts_provider_idx on public.auth_accounts (provider_id, account_id);

-- short-lived values: emailed codes (hashed), OAuth state
create table if not exists public.auth_verifications (
  id          text primary key,
  identifier  text not null,
  value       text not null,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists auth_verifications_identifier_idx on public.auth_verifications (identifier);

-- Better Auth's request limiter (per IP and path)
create table if not exists public.auth_rate_limits (
  id            text primary key,
  key           text not null unique,
  count         integer not null,
  last_request  bigint not null
);

alter table public.auth_sessions      enable row level security;
alter table public.auth_accounts      enable row level security;
alter table public.auth_verifications enable row level security;
alter table public.auth_rate_limits   enable row level security;

-- the old demo sign-in kept its tokens here; nothing reads it any more
-- drop table if exists public.sessions;

-- ---------------------------------------------------------------- credits
-- Every AI call is priced from the tokens it really used (src/lib/pricing.ts) and written here.
-- `amount` is the exact value in credits (negative = used, positive = added); `charged` is the
-- whole credits that moved on users.credits with this entry (the rest waits in credit_carry).
create table if not exists public.credit_ledger (
  id             bigint generated always as identity primary key,
  user_id        text not null references public.users (id) on delete cascade,
  created_at     timestamptz not null default now(),
  -- 'grant' (credits added) or what was used: a stage name, 'image', 'search'
  kind           text not null,
  -- one edit in the web app (many AI calls share it), so history can show one line per clip
  run_id         text,
  -- makes an entry safe to write twice (a queued job that is retried): 'job:<id>'
  ref            text unique,
  amount         numeric(12, 4) not null,
  charged        integer not null,
  balance        integer not null,
  -- trial account: recorded for the books, nothing taken
  free           boolean not null default false,
  model          text,
  input_tokens   integer,
  output_tokens  integer,
  cost_usd       numeric(12, 6),
  note           text
);
create index if not exists credit_ledger_user_idx on public.credit_ledger (user_id, created_at desc);
create index if not exists credit_ledger_run_idx on public.credit_ledger (user_id, run_id);
alter table public.credit_ledger enable row level security;

-- Add (or take back, with a negative number) credits by hand, with a line in the history:
--   select public.grant_credits('someone@example.com', 500, 'โอนเงิน 12 ธ.ค.');
create or replace function public.grant_credits(p_email text, p_amount integer, p_note text default null)
returns integer language plpgsql as $$
declare
  v_id text;
  v_balance integer;
begin
  update public.users set credits = credits + p_amount where email = lower(p_email) returning id, credits into v_id, v_balance;
  if v_id is null then raise exception 'no user with email %', p_email; end if;
  insert into public.credit_ledger (user_id, kind, amount, charged, balance, note)
  values (v_id, 'grant', p_amount, p_amount, v_balance, p_note);
  return v_balance;
end $$;
-- only the backend's own role may call it (not the public anon/authenticated keys)
revoke all on function public.grant_credits(text, integer, text) from public;
do $$ begin
  revoke all on function public.grant_credits(text, integer, text) from anon, authenticated;
exception when undefined_object then null; end $$;

-- ---------------------------------------------------------------- send limits
-- Daily counters that keep sign-in emails from being abused (etidy: src/lib/auth.ts):
-- codes sent per address and per IP. Days are Bangkok days.
create table if not exists public.usage_counters (
  subject  text not null,
  day      date not null,
  kind     text not null,
  count    int  not null default 0,
  primary key (subject, day, kind)
);
create index if not exists usage_counters_day_idx on public.usage_counters (day);
alter table public.usage_counters enable row level security;

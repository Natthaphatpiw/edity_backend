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

-- ---------------------------------------------------------------- users & sessions
create table if not exists public.users (
  id          text primary key,
  name        text not null,
  email       text not null unique,
  role        text not null check (role in ('creator', 'brand')),
  -- creator profile id when role = creator (no FK: creators.user_id points back here)
  creator_id  text,
  demo        boolean not null default true,
  created_at  timestamptz not null default now()
);

create table if not exists public.sessions (
  token       text primary key,
  user_id     text not null references public.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists sessions_user_id_idx on public.sessions (user_id);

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
alter table public.sessions           enable row level security;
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

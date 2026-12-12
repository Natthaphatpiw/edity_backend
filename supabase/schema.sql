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

-- ---------------------------------------------------------------- sound library
-- Music and sound effects the editor offers. The files live in Vercel Blob (sounds/<kind>/<id>).
-- A row keeps where to load the file from (a blob URL, or the path /v1/files/… when the store is
-- private and this API serves it), the licence and the source. Filled by `npm run db:sounds`.
create table if not exists public.sounds (
  id           text primary key,
  kind         text not null check (kind in ('music', 'sfx')),
  title        text not null,
  label        text not null,
  category     text not null,
  tags         jsonb not null default '[]'::jsonb,
  duration     numeric not null,
  url          text not null,
  bytes        integer not null default 0,
  licence      text not null,
  author       text not null default '',
  source_name  text not null default '',
  source_url   text not null default '',
  status       text not null default 'published',
  created_at   timestamptz not null default now()
);
create index if not exists sounds_kind_idx on public.sounds (kind, category);
alter table public.sounds enable row level security;

-- ================================================================ v0.6
-- Creator Hub, employers, the planner and the memory switch. Kept as "add what is missing"
-- statements (the same ones as migrations/2026-12-11-creator-hub.sql), so running this file
-- on an older database upgrades it.

-- ---------------------------------------------------------------- memory: on / off
-- false = paused: the AI neither reads nor adds to this memory; what is stored stays
alter table public.creator_memory add column if not exists enabled boolean not null default true;

-- ---------------------------------------------------------------- Creator Hub plans
-- free | pro. A plan pays for storage (videos); credits pay for AI work. They are separate.
-- Change a plan by hand:  update users set plan = 'pro', plan_until = now() + interval '30 days' where email = '…';
alter table public.users add column if not exists plan             text not null default 'free';
-- when the paid period ends; null with plan = 'pro' means no end date (set by the Edity team)
alter table public.users add column if not exists plan_until       timestamptz;
-- when the plan's monthly credits were last given
alter table public.users add column if not exists plan_credits_at  timestamptz;
do $$ begin
  alter table public.users add constraint users_plan_check check (plan in ('free', 'pro'));
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- creators: the profile employers see
-- `status` decides who can find a profile. Added once: sample profiles and profiles that were
-- already filled in stay visible, empty ones (made automatically at sign-up) become drafts.
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'creators' and column_name = 'status') then
    alter table public.creators add column status text not null default 'draft';
    update public.creators set status = 'published'
    where demo or (length(bio) >= 40 and jsonb_array_length(categories) > 0 and jsonb_array_length(platforms) > 0);
  end if;
end $$;
do $$ begin
  alter table public.creators add constraint creators_status_check check (status in ('draft', 'published'));
exception when duplicate_object then null; end $$;
alter table public.creators add column if not exists avatar        text;
alter table public.creators add column if not exists tagline       text not null default '';
-- content styles: keys of CONTENT_STYLES in the API types
alter table public.creators add column if not exists styles        jsonb not null default '[]'::jsonb;
-- how the creator takes work: paid | affiliate | barter | retainer
alter table public.creators add column if not exists deal_types    jsonb not null default '[]'::jsonb;
-- lowest price for one clip, baht; 0 = not stated
alter table public.creators add column if not exists rate_from     integer not null default 0;
alter table public.creators add column if not exists availability  text not null default 'open';
-- { femalePct, ages, note }: typed in by the creator from their own channel analytics
alter table public.creators add column if not exists audience      jsonb not null default '{}'::jsonb;
-- { line, phone, email }: private; a buyer sees it once an order is paid
alter table public.creators add column if not exists contact       jsonb not null default '{}'::jsonb;
alter table public.creators add column if not exists updated_at    timestamptz not null default now();
do $$ begin
  alter table public.creators add constraint creators_availability_check check (availability in ('open', 'limited', 'closed'));
exception when duplicate_object then null; end $$;
create index if not exists creators_status_idx on public.creators (status);

-- sample profiles get the new fields too, so the creator search and the AI match have something
-- to read. Only fills what is still empty.
update public.creators c set
  tagline = v.tagline, styles = v.styles::jsonb, deal_types = v.deal_types::jsonb,
  rate_from = coalesce((select min((p ->> 'price')::int) from public.services s, jsonb_array_elements(s.packages) p where s.creator_id = c.id), 0)
from (values
  ('cr_mint', 'รีวิวสกินแคร์ที่ใช้จริงทุกวัน ผิวผสมเป็นสิวง่าย',        '["honest","beforeafter","howto"]', '["paid","affiliate"]'),
  ('cr_noi',  'ป้ายยาของใช้ในบ้านกับเครื่องสำอางราคาไม่แรง',           '["funny","honest","live"]',        '["paid","affiliate","barter"]'),
  ('cr_guy',  'พากินร้านเด็ดทั่วไทย รีวิวตรง จ่ายเองก็บอก',             '["honest","story","daily"]',       '["paid","barter"]'),
  ('cr_faii', 'แต่งบ้านกับแต่งตัวโทนมินิมอล ภาพสวย ข้อความน้อย',        '["aesthetic","daily"]',            '["paid","barter"]'),
  ('cr_oat',  'ทดสอบแกดเจ็ตจริงจัง มีตัวเลขวัดผล',                     '["honest","howto","unbox"]',       '["paid","affiliate"]'),
  ('cr_puk',  'แม่ลูกสอง รีวิวของใช้เด็กที่ใช้จริงในบ้าน',               '["daily","honest","story"]',       '["paid","affiliate","barter"]'),
  ('cr_ham',  'แมวสามตัวในคอนโด คลิปตลกกับของใช้แมว',                 '["funny","daily","unbox"]',        '["paid","affiliate","barter"]'),
  ('cr_beam', 'เที่ยวเหนือแบบไม่แพง ที่พัก คาเฟ่ วิวสวย',                '["aesthetic","story"]',            '["paid","barter"]'),
  ('cr_toey', 'ถ่ายคลิป UGC สำหรับยิงแอด ส่งไฟล์ต้นฉบับครบ',            '["voiceover","howto","unbox"]',    '["paid","retainer"]'),
  ('cr_ton',  'ไลฟ์ขายของ TikTok และ Shopee มีทีมแอดมินตอบแชต',       '["live","funny"]',                 '["paid","affiliate","retainer"]'),
  ('cr_plai', 'ผิวแพ้ง่าย รีวิวช้า ๆ ใช้นาน บอกส่วนผสมที่ควรระวัง',       '["honest","howto","beforeafter"]', '["paid","affiliate"]')
) as v (id, tagline, styles, deal_types)
where c.id = v.id and c.demo and c.tagline = '';

-- ---------------------------------------------------------------- services: draft / published / paused
-- services that already exist are live, so they stay published
alter table public.services add column if not exists status text not null default 'published';
do $$ begin
  alter table public.services add constraint services_status_check check (status in ('draft', 'published', 'paused'));
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- jobs: what creators need to know before offering
alter table public.jobs add column if not exists deal_type        text not null default 'paid';
alter table public.jobs add column if not exists reference_url    text;
alter table public.jobs add column if not exists creators_wanted  integer not null default 1;
-- how the brand will reuse the clip, e.g. "ยิงแอด 30 วัน"; empty = organic post only
alter table public.jobs add column if not exists usage_rights     text not null default '';
alter table public.jobs add column if not exists sends_product    boolean not null default false;

-- ---------------------------------------------------------------- employers
-- One per account. An account can hold a creator profile and an employer profile at once.
create table if not exists public.employers (
  id             text primary key,
  user_id        text not null unique references public.users (id) on delete cascade,
  name           text not null,
  -- shop | brand | agency | person
  kind           text not null default 'shop',
  logo           text,
  about          text not null default '',
  categories     jsonb not null default '[]'::jsonb,
  website        text not null default '',
  shop_url       text not null default '',
  city           text not null default '',
  verified       boolean not null default false,
  -- the person creators talk to; never shown publicly
  contact_name   text not null default '',
  contact_line   text not null default '',
  contact_phone  text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- creators an employer keeps for later
create table if not exists public.saved_creators (
  user_id     text not null references public.users (id) on delete cascade,
  creator_id  text not null references public.creators (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, creator_id)
);

-- ---------------------------------------------------------------- video library (paid plans)
-- Files live in Vercel Blob under <prefix>/videos/<user id>/; this is the list and the sizes
-- the storage limit is counted from.
create table if not exists public.creator_videos (
  id          text primary key,
  user_id     text not null references public.users (id) on delete cascade,
  title       text not null,
  url         text not null,
  thumb       text,
  bytes       bigint not null,
  duration    double precision not null default 0,
  width       integer not null default 0,
  height      integer not null default 0,
  -- upload: sent from the device · edity: saved from the Edity editor
  source      text not null default 'upload' check (source in ('upload', 'edity')),
  created_at  timestamptz not null default now()
);
create index if not exists creator_videos_user_idx on public.creator_videos (user_id, created_at desc);

-- ---------------------------------------------------------------- planner
create table if not exists public.planner_items (
  id          text primary key,
  user_id     text not null references public.users (id) on delete cascade,
  -- content: own clip · job: paid work · income: money only
  kind        text not null default 'content' check (kind in ('content', 'job', 'income')),
  title       text not null,
  -- idea | script | shoot | edit | ready | posted
  status      text not null default 'idea',
  -- YYYY-MM-DD and HH:MM, as the creator typed them (their own time zone)
  date        text,
  time        text,
  platforms   jsonb not null default '[]'::jsonb,
  brand       text not null default '',
  deal_type   text,
  -- baht
  amount      integer not null default 0,
  -- none | waiting | paid
  pay         text not null default 'none',
  notes       text not null default '',
  -- [{ id, text, done }]
  checklist   jsonb not null default '[]'::jsonb,
  draft_url   text,
  post_url    text,
  views       integer,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists planner_items_user_idx on public.planner_items (user_id, date);

-- ---------------------------------------------------------------- access
-- like every other table: reached only through the API's own connection
alter table public.employers       enable row level security;
alter table public.saved_creators  enable row level security;
alter table public.creator_videos  enable row level security;
alter table public.planner_items   enable row level security;

-- ================================================================ admin console
-- (also supabase/migrations/2026-12-12-admin-console.sql for a database that already exists)
-- Make an account an admin: update public.users set is_admin = true where email = lower('you@example.com');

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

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
  -- address of a stored file, or a path served by the web app (/brand/...)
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
  -- [{ at, kind: draft|post, link, note }]  link may be a stored file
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
-- One row per AI stage. The app polls it, and finds it again after it was closed (run_id + step).
-- Results are kept for 7 days (JOB_KEEP_DAYS in src/ai/jobs.ts), then the API deletes them.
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
-- the edit it belongs to (X-Edity-Run), which part of it, and the editor project it is for
alter table public.ai_jobs add column if not exists run_id text;
alter table public.ai_jobs add column if not exists step text;
alter table public.ai_jobs add column if not exists project_id text;
-- run inside one request instead of the queue
alter table public.ai_jobs add column if not exists direct boolean not null default false;
-- one live job per step of an edit: asking for the same step again finds this one instead of paying twice
create unique index if not exists ai_jobs_step_idx on public.ai_jobs (user_id, run_id, kind, step)
  where step is not null and status <> 'failed';
create index if not exists ai_jobs_user_idx on public.ai_jobs (user_id, created_at desc);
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
-- Music and sound effects the editor offers. The files live in the file store (sounds/<kind>/<id>).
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
-- Files live in the file store under <prefix>/videos/<user id>/; this is the list and the sizes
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

-- ================================================================ Creator OS, B2B and payments
-- (the same text as supabase/migrations/2026-12-13-creator-os-b2b.sql, for a database that already exists)
-- ---------------------------------------------------------------- 1. invite a friend
alter table public.users add column if not exists referral_code text;
alter table public.users add column if not exists referred_by   text;
create unique index if not exists users_referral_code_uidx on public.users (referral_code) where referral_code is not null;

create table if not exists public.referrals (
  id             text primary key,
  referrer_id    text not null references public.users (id) on delete cascade,
  referee_id     text not null unique references public.users (id) on delete cascade,
  code           text not null,
  -- pending until the friend's email is verified
  status         text not null default 'pending' check (status in ('pending', 'rewarded')),
  bonus_credits  integer not null default 50 check (bonus_credits >= 0),
  created_at     timestamptz not null default now(),
  rewarded_at    timestamptz
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, created_at desc);
alter table public.referrals enable row level security;

-- ---------------------------------------------------------------- 2. payments (PromptPay)
-- One row per thing someone started to pay for.
--   pending → review → paid | rejected      a slip waits for an admin (manual mode)
--   pending → paid                          the slip service confirmed it (auto mode)
--   pending → expired                       nobody paid in time
create table if not exists public.payment_orders (
  id             text primary key,
  user_id        text references public.users (id) on delete set null,
  kind           text not null,
  item_id        text not null default '',
  label          text not null default '',
  amount_thb     integer not null check (amount_thb >= 0),
  credits_grant  integer not null default 0,
  status         text not null default 'pending',
  provider       text not null default 'promptpay_slip',
  qr_payload     text not null default '',
  -- the bank's own number for the transfer: one transfer can pay for one thing only
  slip_ref       text,
  slip_url       text,
  slip_at        timestamptz,
  note           text not null default '',
  reviewed_by    text references public.users (id) on delete set null,
  -- the orders this payment is for (one, or every unpaid hire of a campaign)
  refs           jsonb not null default '[]'::jsonb,
  -- money that has to go back (the work was called off, or a dispute was lost), and what already did
  refund_thb     integer not null default 0,
  refunded_thb   integer not null default 0,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz,
  paid_at        timestamptz
);
alter table public.payment_orders add column if not exists slip_at     timestamptz;
alter table public.payment_orders add column if not exists note        text not null default '';
alter table public.payment_orders add column if not exists reviewed_by text references public.users (id) on delete set null;
alter table public.payment_orders add column if not exists refs         jsonb not null default '[]'::jsonb;
alter table public.payment_orders add column if not exists refund_thb   integer not null default 0;
alter table public.payment_orders add column if not exists refunded_thb integer not null default 0;
alter table public.payment_orders add column if not exists expires_at  timestamptz;
alter table public.payment_orders drop column if exists meta;
alter table public.payment_orders alter column user_id drop not null;
alter table public.payment_orders drop constraint if exists payment_orders_user_id_fkey;
alter table public.payment_orders add  constraint payment_orders_user_id_fkey foreign key (user_id) references public.users (id) on delete set null;
alter table public.payment_orders drop constraint if exists payment_orders_kind_check;
alter table public.payment_orders add  constraint payment_orders_kind_check
  check (kind in ('credits', 'pro_plan', 'employer_pro', 'agency_plan', 'ugc_pack', 'style_pack', 'order', 'campaign', 'job_featured', 'profile_boost'));
alter table public.payment_orders drop constraint if exists payment_orders_status_check;
alter table public.payment_orders add  constraint payment_orders_status_check
  check (status in ('pending', 'review', 'paid', 'rejected', 'expired', 'cancelled'));
alter table public.payment_orders drop constraint if exists payment_orders_provider_check;
alter table public.payment_orders add  constraint payment_orders_provider_check
  check (provider in ('promptpay_slip', 'manual', 'simulated'));
create index if not exists payment_orders_user_idx   on public.payment_orders (user_id, created_at desc);
create index if not exists payment_orders_status_idx on public.payment_orders (status, created_at desc);
drop index if exists public.payment_orders_slip_ref_uidx;
create unique index if not exists payment_orders_slip_uidx on public.payment_orders (slip_ref) where slip_ref is not null and status in ('review', 'paid');
alter table public.payment_orders enable row level security;

-- What Edity owes people. A row is written when the work is finished and the money is theirs;
-- an admin transfers it and marks it paid. `ref` makes every debt appear once.
create table if not exists public.payouts (
  id            text primary key,
  user_id       text references public.users (id) on delete set null,
  source        text not null check (source in ('order', 'style_pack', 'royalty')),
  ref           text not null unique,
  label         text not null default '',
  gross_thb     integer not null check (gross_thb >= 0),
  fee_thb       integer not null default 0,
  net_thb       integer not null check (net_thb >= 0),
  -- tax withheld when it was transferred
  wht_thb       integer not null default 0,
  status        text not null default 'pending' check (status in ('pending', 'paid', 'void')),
  transfer_ref  text not null default '',
  paid_by       text references public.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  paid_at       timestamptz
);
create index if not exists payouts_user_idx   on public.payouts (user_id, created_at desc);
create index if not exists payouts_status_idx on public.payouts (status, created_at);
alter table public.payouts enable row level security;

-- ---------------------------------------------------------------- 3. video library: the project behind a clip
alter table public.creator_videos add column if not exists project_json    jsonb;
alter table public.creator_videos add column if not exists aspect_ratio    text not null default '9:16';
alter table public.creator_videos add column if not exists parent_video_id text;
alter table public.creator_videos add column if not exists variant_label   text not null default '';

-- ---------------------------------------------------------------- 4. review links
create table if not exists public.review_links (
  id                    text primary key,
  token                 text not null unique,
  owner_id              text not null references public.users (id) on delete cascade,
  video_id              text references public.creator_videos (id) on delete set null,
  -- the real clip: never sent to a viewer before it is released
  video_url             text not null,
  -- the copy with the watermark burned in, which is what viewers get
  preview_url           text,
  title                 text not null,
  access_mode           text not null default 'public' check (access_mode in ('public', 'password', 'emails')),
  password_hash         text,
  allowed_emails        jsonb not null default '[]'::jsonb,
  expires_at            timestamptz,
  order_id              text references public.orders (id) on delete set null,
  -- +1 each time a new version replaces the draft
  round                 integer not null default 1,
  approved_at           timestamptz,
  approved_by           text,
  changes_requested_at  timestamptz,
  -- the owner lets viewers download the real clip
  allow_download        boolean not null default false,
  open_count            integer not null default 0,
  created_at            timestamptz not null default now()
);
alter table public.review_links add column if not exists preview_url          text;
alter table public.review_links add column if not exists round                integer not null default 1;
alter table public.review_links add column if not exists changes_requested_at timestamptz;
alter table public.review_links add column if not exists open_count           integer not null default 0;
alter table public.review_links drop column if exists mode;
alter table public.review_links drop column if exists hide_branding;
create index if not exists review_links_owner_idx on public.review_links (owner_id, created_at desc);
create index if not exists review_links_order_idx on public.review_links (order_id) where order_id is not null;
alter table public.review_links enable row level security;

create table if not exists public.review_comments (
  id            text primary key,
  review_id     text not null references public.review_links (id) on delete cascade,
  time_sec      double precision not null default 0,
  author_name   text not null,
  author_email  text not null default '',
  author_role   text not null default 'client' check (author_role in ('owner', 'client')),
  tag           text not null default '',
  text          text not null,
  round         integer not null default 1,
  resolved      boolean not null default false,
  created_at    timestamptz not null default now()
);
alter table public.review_comments add column if not exists round integer not null default 1;
create index if not exists review_comments_review_idx on public.review_comments (review_id, time_sec, created_at);
alter table public.review_comments enable row level security;

-- ---------------------------------------------------------------- 5. media kit
alter table public.creators add column if not exists media_kit   jsonb not null default '{}'::jsonb;
-- name, tax id, address and payout account; private, read only by routes/hub.ts and the admin console
alter table public.creators add column if not exists tax_info    jsonb not null default '{}'::jsonb;
alter table public.creators add column if not exists boost_until timestamptz;

-- `viewer_key` is a one-way hash that changes every day; no IP address or user agent is stored.
-- `viewer_company` is the name on an employer profile, never a person's own name.
create table if not exists public.profile_views (
  id               bigint generated always as identity primary key,
  creator_id       text not null references public.creators (id) on delete cascade,
  viewer_user_id   text references public.users (id) on delete set null,
  viewer_company   text not null default '',
  viewer_category  text not null default '',
  action           text not null default 'view' check (action in ('view', 'ratecard', 'clip', 'inquiry')),
  target_id        text not null default '',
  viewer_key       text not null default '',
  day              date not null default current_date,
  created_at       timestamptz not null default now()
);
alter table public.profile_views add column if not exists viewer_key text not null default '';
alter table public.profile_views add column if not exists day date not null default current_date;
create index if not exists profile_views_creator_idx on public.profile_views (creator_id, created_at desc);
-- the same visitor doing the same thing on the same day counts once
create unique index if not exists profile_views_once_uidx on public.profile_views (creator_id, action, target_id, viewer_key, day) where viewer_key <> '';
alter table public.profile_views enable row level security;

create table if not exists public.media_inquiries (
  id               text primary key,
  creator_id       text not null references public.creators (id) on delete cascade,
  brand_name       text not null,
  contact          text not null,
  budget           integer not null default 0,
  message          text not null default '',
  status           text not null default 'new' check (status in ('new', 'replied', 'converted')),
  planner_item_id  text,
  created_at       timestamptz not null default now()
);
create index if not exists media_inquiries_creator_idx on public.media_inquiries (creator_id, created_at desc);
alter table public.media_inquiries enable row level security;

-- ---------------------------------------------------------------- 6. planner: deals, scripts, tax papers
alter table public.planner_items add column if not exists crm_stage       text;
alter table public.planner_items add column if not exists script_data     jsonb;
alter table public.planner_items add column if not exists gmv             integer;
-- null = not set yet: the creator says how much tax the client withholds, nothing is assumed
alter table public.planner_items add column if not exists wht_pct         integer;
alter table public.planner_items alter column wht_pct drop default;
alter table public.planner_items alter column wht_pct drop not null;
alter table public.planner_items add column if not exists tax_doc_url     text;
alter table public.planner_items add column if not exists tax_year        integer;
alter table public.planner_items add column if not exists invoice_no      text;
alter table public.planner_items add column if not exists posted_at       timestamptz;
-- when the money came in: what year it is taxed in, and how fast a brand pays
alter table public.planner_items add column if not exists paid_at         timestamptz;
alter table public.planner_items add column if not exists client_contact  text not null default '';
alter table public.planner_items add column if not exists client_tax_id   text not null default '';
alter table public.planner_items add column if not exists client_address  text not null default '';

-- ---------------------------------------------------------------- 7. employers: plans and campaigns
alter table public.employers add column if not exists plan         text not null default 'free';
alter table public.employers add column if not exists plan_until   timestamptz;
alter table public.employers add column if not exists tax_id       text not null default '';
alter table public.employers add column if not exists tax_address  text not null default '';
alter table public.employers drop constraint if exists employers_plan_check;
alter table public.employers add  constraint employers_plan_check check (plan in ('free', 'pro', 'agency'));

create table if not exists public.campaigns (
  id                  text primary key,
  employer_user_id    text not null references public.users (id) on delete cascade,
  title               text not null,
  goal                text not null default 'ugc_ads',
  product_name        text not null default '',
  brand_name          text not null default '',
  category            text not null default 'beauty',
  platforms           jsonb not null default '["tiktok"]'::jsonb,
  brief               jsonb not null default '{}'::jsonb,
  budget_per_creator  integer not null default 0,
  creators_wanted     integer not null default 5,
  days                integer not null default 7,
  evergreen           boolean not null default false,
  three_hooks         boolean not null default false,
  spark_ads_days      integer not null default 0,
  editable_handoff    boolean not null default false,
  sends_product       boolean not null default false,
  agreement_text      text not null default '',
  -- the public job post creators apply through, and the prepaid pack that pays for hires
  job_id              text,
  pack_order_id       text,
  status              text not null default 'open' check (status in ('open', 'active', 'completed')),
  created_at          timestamptz not null default now()
);
alter table public.campaigns add column if not exists brand_name    text not null default '';
alter table public.campaigns add column if not exists days          integer not null default 7;
alter table public.campaigns add column if not exists sends_product boolean not null default false;
alter table public.campaigns add column if not exists job_id        text;
alter table public.campaigns add column if not exists pack_order_id text;
create index if not exists campaigns_employer_idx on public.campaigns (employer_user_id, created_at desc);
alter table public.campaigns enable row level security;

-- Before hiring, a row is an invitation or an application; after hiring, its status is read from
-- the order (parcel, draft, ad code and post link live there and only there).
create table if not exists public.campaign_members (
  id            text primary key,
  campaign_id   text not null references public.campaigns (id) on delete cascade,
  creator_id    text not null references public.creators (id) on delete cascade,
  status        text not null default 'invited',
  price         integer,
  message       text not null default '',
  order_id      text references public.orders (id) on delete set null,
  note          text not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (campaign_id, creator_id)
);
alter table public.campaign_members add column if not exists price   integer;
alter table public.campaign_members add column if not exists message text not null default '';
alter table public.campaign_members drop column if exists tracking_no;
alter table public.campaign_members drop column if exists carrier;
alter table public.campaign_members drop column if exists received_at;
alter table public.campaign_members drop column if exists review_token;
alter table public.campaign_members drop column if exists spark_code;
alter table public.campaign_members drop column if exists post_url;
alter table public.campaign_members drop constraint if exists campaign_members_status_check;
alter table public.campaign_members add  constraint campaign_members_status_check
  check (status in ('invited', 'declined', 'applied', 'selected', 'shipped', 'draft_submitted', 'approved', 'posted', 'completed'));
create index if not exists campaign_members_campaign_idx on public.campaign_members (campaign_id, updated_at desc);
create index if not exists campaign_members_creator_idx on public.campaign_members (creator_id);
alter table public.campaign_members enable row level security;

create table if not exists public.ugc_pack_orders (
  id                text primary key,
  employer_user_id  text references public.users (id) on delete set null,
  pack_id           text not null check (pack_id in ('starter5', 'growth10')),
  clips_total       integer not null,
  clips_used        integer not null default 0,
  price_thb         integer not null,
  status            text not null default 'active' check (status in ('active', 'completed')),
  campaign_id       text references public.campaigns (id) on delete set null,
  payment_order_id  text references public.payment_orders (id) on delete set null,
  created_at        timestamptz not null default now()
);
alter table public.ugc_pack_orders alter column employer_user_id drop not null;
alter table public.ugc_pack_orders drop constraint if exists ugc_pack_orders_employer_user_id_fkey;
alter table public.ugc_pack_orders add  constraint ugc_pack_orders_employer_user_id_fkey foreign key (employer_user_id) references public.users (id) on delete set null;
alter table public.ugc_pack_orders drop constraint if exists ugc_pack_orders_used_check;
alter table public.ugc_pack_orders add  constraint ugc_pack_orders_used_check check (clips_used between 0 and clips_total);
create index if not exists ugc_pack_orders_employer_idx on public.ugc_pack_orders (employer_user_id, created_at desc);
alter table public.ugc_pack_orders enable row level security;

-- ---------------------------------------------------------------- 8. job posts and orders
alter table public.jobs add column if not exists goal              text not null default 'organic';
alter table public.jobs add column if not exists smart_brief       jsonb not null default '{}'::jsonb;
alter table public.jobs add column if not exists evergreen         boolean not null default false;
alter table public.jobs add column if not exists three_hooks       boolean not null default false;
alter table public.jobs add column if not exists spark_ads_days    integer not null default 0;
alter table public.jobs add column if not exists editable_handoff  boolean not null default false;
alter table public.jobs add column if not exists agreement_text    text not null default '';
alter table public.jobs add column if not exists featured_until    timestamptz;
alter table public.jobs add column if not exists campaign_id       text;
alter table public.jobs drop column if exists featured;

alter table public.orders add column if not exists is_byoc              boolean not null default false;
alter table public.orders add column if not exists editable_handoff     boolean not null default false;
alter table public.orders add column if not exists editable_project     jsonb;
alter table public.orders add column if not exists spark_ads_days       integer not null default 0;
alter table public.orders add column if not exists spark_code           text not null default '';
alter table public.orders add column if not exists review_token         text;
alter table public.orders add column if not exists sends_product        boolean not null default false;
alter table public.orders add column if not exists tracking_no          text not null default '';
alter table public.orders add column if not exists carrier              text not null default '';
alter table public.orders add column if not exists product_received_at  timestamptz;
alter table public.orders add column if not exists due_at               timestamptz;
alter table public.orders add column if not exists terms_text           text not null default '';
alter table public.orders add column if not exists buyer_agreed_at      timestamptz;
alter table public.orders add column if not exists creator_agreed_at    timestamptz;
alter table public.orders add column if not exists tax_invoice_no       text not null default '';
alter table public.orders add column if not exists campaign_id          text;
alter table public.orders add column if not exists payment_id           text references public.payment_orders (id) on delete set null;
-- false for clips the brand only runs as ads: approving the draft finishes the work
alter table public.orders add column if not exists needs_post           boolean not null default true;
alter table public.orders drop column if exists wht_cert_url;
create index if not exists orders_auto_idx on public.orders (auto_at) where auto_at is not null;

-- a deal a creator made outside Edity; the client accepts it at /deal/<token>
create table if not exists public.deal_invites (
  id                text primary key,
  token             text not null unique,
  creator_id        text not null references public.creators (id) on delete cascade,
  title             text not null,
  client_name       text not null default '',
  price             integer not null check (price > 0),
  days              integer not null default 7,
  revisions         integer not null default 2,
  deliverables      jsonb not null default '[]'::jsonb,
  note              text not null default '',
  spark_ads_days    integer not null default 0,
  editable_handoff  boolean not null default false,
  sends_product     boolean not null default false,
  terms_text        text not null default '',
  status            text not null default 'open' check (status in ('open', 'accepted', 'cancelled')),
  order_id          text references public.orders (id) on delete set null,
  expires_at        timestamptz not null,
  created_at        timestamptz not null default now()
);
create index if not exists deal_invites_creator_idx on public.deal_invites (creator_id, created_at desc);
alter table public.deal_invites enable row level security;

-- ---------------------------------------------------------------- 9. templates and style packs
alter table public.templates add column if not exists pro_uses      integer not null default 0;
alter table public.templates add column if not exists credit_price  integer not null default 12;

-- one Pro account finishing a clip with one paid template in one month: what royalties are shared by
create table if not exists public.template_exports (
  template_id  text not null references public.templates (id) on delete cascade,
  user_id      text not null references public.users (id) on delete cascade,
  month        text not null,
  created_at   timestamptz not null default now(),
  primary key (template_id, user_id, month)
);
create index if not exists template_exports_month_idx on public.template_exports (month);
alter table public.template_exports enable row level security;

alter table public.style_profiles add column if not exists pack_id text;

create table if not exists public.style_packs (
  id             text primary key,
  author_id      text references public.users (id) on delete set null,
  author_name    text not null,
  author_handle  text not null,
  title          text not null,
  description    text not null default '',
  category       text not null default 'beauty',
  price          integer not null default 149,
  dna            jsonb not null,
  sample_before  text not null default '',
  sample_after   text not null default '',
  sales          integer not null default 0,
  status         text not null default 'published' check (status in ('draft', 'published')),
  created_at     timestamptz not null default now()
);
alter table public.style_packs alter column author_id drop not null;
alter table public.style_packs drop constraint if exists style_packs_author_id_fkey;
alter table public.style_packs add  constraint style_packs_author_id_fkey foreign key (author_id) references public.users (id) on delete set null;
alter table public.style_packs drop constraint if exists style_packs_price_check;
alter table public.style_packs add  constraint style_packs_price_check check (price = 0 or price between 99 and 299);
create index if not exists style_packs_feed_idx on public.style_packs (status, sales desc, created_at desc);
create index if not exists style_packs_author_idx on public.style_packs (author_id);
alter table public.style_packs enable row level security;

create table if not exists public.style_pack_purchases (
  user_id     text not null references public.users (id) on delete cascade,
  pack_id     text not null references public.style_packs (id) on delete restrict,
  price       integer not null,
  commission  integer not null default 0,
  created_at  timestamptz not null default now(),
  primary key (user_id, pack_id)
);
alter table public.style_pack_purchases drop constraint if exists style_pack_purchases_pack_id_fkey;
alter table public.style_pack_purchases add  constraint style_pack_purchases_pack_id_fkey foreign key (pack_id) references public.style_packs (id) on delete restrict;
create index if not exists style_pack_purchases_pack_idx on public.style_pack_purchases (pack_id);
alter table public.style_pack_purchases enable row level security;

-- ---------------------------------------------------------------- 10. see 15 seconds before paying
-- an edit of the first 15 seconds that costs the account nothing (one a month); its AI calls are
-- written to credit_ledger with free = true, so the real cost stays visible
create table if not exists public.preview_runs (
  run_id      text primary key,
  user_id     text not null references public.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists preview_runs_user_idx on public.preview_runs (user_id, created_at desc);
alter table public.preview_runs enable row level security;

-- ================================================================ Report and block
-- (the same tables as supabase/migrations/2026-12-18-report-block.sql, for a database that already exists)
-- who blocked whom. Either side's row hides the two from each other
create table if not exists public.blocks (
  id               text primary key,
  user_id          text not null references public.users (id) on delete cascade,
  blocked_user_id  text not null references public.users (id) on delete cascade,
  -- which of their names the blocker knows: the creator profile's, or the shop's
  seen_as          text not null default 'creator' check (seen_as in ('creator', 'employer')),
  created_at       timestamptz not null default now(),
  unique (user_id, blocked_user_id),
  check (user_id <> blocked_user_id)
);
create index if not exists blocks_blocked_idx on public.blocks (blocked_user_id, user_id);
alter table public.blocks enable row level security;

-- what people reported, for the admin console
create table if not exists public.reports (
  id                text primary key,
  created_at        timestamptz not null default now(),
  reporter_id       text references public.users (id) on delete set null,
  target            text not null check (target in ('user', 'message', 'job', 'service', 'review', 'template', 'style_pack')),
  -- users.id or creators.id, the message's id inside orders.messages, or the id in its own table
  target_id         text not null,
  -- the account behind it; null for a sample profile
  reported_user_id  text references public.users (id) on delete set null,
  order_id          text references public.orders (id) on delete set null,
  reason            text not null check (reason in ('scam', 'harassment', 'sexual', 'danger', 'fake', 'copyright', 'spam', 'other')),
  note              text not null default '',
  -- { title, text, path? } as it was when it was reported: the owner may edit or delete it later
  content           jsonb not null default '{}'::jsonb,
  status            text not null default 'open' check (status in ('open', 'resolved')),
  outcome           text check (outcome in ('action_taken', 'no_action')),
  resolve_note      text not null default '',
  resolved_by       text references public.users (id) on delete set null,
  resolved_at       timestamptz,
  check ((status = 'resolved') = (outcome is not null and resolved_at is not null))
);
-- one open report per person and thing: pressing twice does not fill the queue
create unique index if not exists reports_open_once on public.reports (reporter_id, target, target_id) where status = 'open';
create index if not exists reports_queue_idx on public.reports (status, created_at desc, id);
create index if not exists reports_about_idx on public.reports (reported_user_id);
alter table public.reports enable row level security;

-- set = the Edity team took it down: only its owner still gets it. `status` stays the owner's own.
-- A message keeps its own in orders.messages[].removedAt, and a removed review also has orders.review.removedAt
alter table public.services add column if not exists removed_at timestamptz;
alter table public.jobs     add column if not exists removed_at timestamptz;
alter table public.reviews  add column if not exists removed_at timestamptz;

-- ================================================================ Development plan of 2026-12-18
-- (the same as supabase/migrations/2026-12-18-plan-dev.sql, for a database that already exists)
-- pictures of a job post, in order: up to four links into <prefix>/images/<user id>/
alter table public.jobs add column if not exists images jsonb not null default '[]'::jsonb;

-- templates and style packs can be reported and taken down like services and jobs
alter table public.templates   add column if not exists removed_at timestamptz;
alter table public.style_packs add column if not exists removed_at timestamptz;
alter table public.reports drop constraint if exists reports_target_check;
alter table public.reports add  constraint reports_target_check check (target in ('user', 'message', 'job', 'service', 'review', 'template', 'style_pack'));

-- what the Edity team did to something a person posted, until they press that they have read it
create table if not exists public.notices (
  id          text primary key,
  user_id     text not null references public.users (id) on delete cascade,
  kind        text not null check (kind in ('takedown', 'restore')),
  target      text not null,
  target_id   text not null,
  title       text not null default '',
  reason      text,
  path        text,
  created_at  timestamptz not null default now(),
  read_at     timestamptz
);
create index if not exists notices_unread_idx on public.notices (user_id, created_at desc) where read_at is null;
alter table public.notices enable row level security;

-- editor projects kept in the account. `id` is the project's own, made by the app, so it is unique per person only
create table if not exists public.projects (
  user_id       text not null references public.users (id) on delete cascade,
  id            text not null,
  name          text not null default '',
  aspect_ratio  text not null default '9:16',
  duration      double precision not null default 0,
  -- a small picture as a data URL, for lists
  thumb         text,
  -- the timeline: no file, no link to a file and no thumbnail inside
  data          jsonb not null,
  -- ids of the user's own files it uses
  asset_ids     text[] not null default '{}',
  -- goes up by one with every save; a save from an older version is refused
  version       integer not null default 1,
  -- the last save's own id: the same save sent twice counts once
  save_id       text not null default '',
  device        text not null default '',
  keep_files    boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists projects_recent_idx on public.projects (user_id, updated_at desc, id);
alter table public.projects enable row level security;

-- the footage of those projects, under <prefix>/projects/<user id>/. One file serves every project that uses it
create table if not exists public.project_media (
  user_id       text not null references public.users (id) on delete cascade,
  asset_id      text not null,
  url           text not null,
  name          text not null default '',
  content_type  text not null default '',
  bytes         bigint not null,
  created_at    timestamptz not null default now(),
  primary key (user_id, asset_id)
);
alter table public.project_media enable row level security;

-- a creator's own channel numbers, typed in or read from TikTok with their permission. Nobody else sees them
create table if not exists public.channels (
  user_id          text primary key references public.users (id) on delete cascade,
  handle           text not null default '',
  url              text not null default '',
  -- set while a TikTok account is connected. `token` is encrypted with TIKTOK_TOKEN_KEY
  open_id          text,
  token            text,
  token_until      timestamptz,
  refresh_until    timestamptz,
  synced_at        timestamptz,
  expired          boolean not null default false,
  updated_at       timestamptz not null default now()
);
create index if not exists channels_sync_idx on public.channels (synced_at) where token is not null;
alter table public.channels enable row level security;

create table if not exists public.channel_days (
  user_id     text not null references public.users (id) on delete cascade,
  day         date not null,
  followers   bigint,
  likes       bigint,
  videos      integer,
  source      text not null check (source in ('manual', 'tiktok')),
  updated_at  timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.channel_days enable row level security;

create table if not exists public.channel_clips (
  user_id     text not null references public.users (id) on delete cascade,
  -- TikTok's number of the video
  id          text not null,
  title       text not null default '',
  url         text not null,
  thumb       text,
  posted_at   timestamptz,
  views       bigint not null default 0,
  likes       bigint not null default 0,
  comments    bigint not null default 0,
  shares      bigint not null default 0,
  source      text not null check (source in ('manual', 'tiktok')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.channel_clips enable row level security;

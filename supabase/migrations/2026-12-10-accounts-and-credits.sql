-- Accounts (Better Auth) and credits: everything an existing Edity database needs for v0.5.
--
-- Run once in Supabase → SQL Editor, BEFORE deploying the new web app and backend.
-- Safe to run again: every statement only adds what is missing. Nothing is deleted.
-- The same statements are part of schema.sql (which sets up a database from nothing).

-- ---------------------------------------------------------------- users: new columns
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

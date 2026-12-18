-- Edity • Report and block. Run once per environment BEFORE deploying the API version that has
-- /v1/safety: signed-in lists (services, creators, jobs, orders) read public.blocks. Safe to run again.
begin;
set local lock_timeout = '5s';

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
  target            text not null check (target in ('user', 'message', 'job', 'service', 'review')),
  -- users.id or creators.id, the message's id inside orders.messages, jobs.id, services.id, reviews.id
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

revoke all on table public.blocks, public.reports from public;
do $$ declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select from pg_roles where rolname = r) then
      execute format('revoke all on table public.blocks, public.reports from %I', r);
    end if;
  end loop;
end $$;
commit;

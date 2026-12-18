-- Edity • Development plan of 2026-12-18: pictures on job posts, reports on templates and style packs,
-- notices, projects kept in the account, channel numbers. Run once per environment, after
-- 2026-12-18-report-takedown.sql and BEFORE deploying the API version that has /v1/projects.
-- Safe to run again, and no existing row changes.
begin;
set local lock_timeout = '5s';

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

revoke all on table public.notices, public.projects, public.project_media, public.channels, public.channel_days, public.channel_clips from public;
do $$ declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select from pg_roles where rolname = r) then
      execute format('revoke all on table public.notices, public.projects, public.project_media, public.channels, public.channel_days, public.channel_clips from %I', r);
    end if;
  end loop;
end $$;
commit;

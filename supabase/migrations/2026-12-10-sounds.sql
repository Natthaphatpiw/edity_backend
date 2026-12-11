-- Sound library: music and sound effects the editor offers (safe to run more than once).
-- The files live in Vercel Blob; a row keeps where to load the file from (a blob URL, or the path
-- /v1/files/… when the store is private), the licence and where the file came from.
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

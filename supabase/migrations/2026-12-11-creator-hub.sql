-- Creator Hub, employers, the planner and the memory switch: everything an existing Edity
-- database needs for v0.6.
--
-- Run once in Supabase → SQL Editor, BEFORE deploying the new web app and backend.
-- Safe to run again: every statement only adds what is missing. Nothing is deleted.
-- The same statements are part of schema.sql (which sets up a database from nothing).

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

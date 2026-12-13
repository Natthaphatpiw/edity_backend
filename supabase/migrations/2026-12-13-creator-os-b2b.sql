-- Creator OS + B2B + payments. Run BEFORE the matching API version is deployed.
-- Supabase Dashboard → SQL Editor → New query → paste → Run.
--
-- * Safe to run twice, and safe on a database where an earlier draft of this file was run.
-- * Keeps every existing row: it only adds columns and tables. The few `drop column` lines remove
--   columns that only that earlier draft had.
-- * Rows about money (payments, payouts, purchases) outlive the account they belong to.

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

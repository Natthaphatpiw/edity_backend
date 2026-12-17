-- Edity • Run once per environment after the Creator OS migrations. Safe to run again.
-- No provider credentials or registration tokens belong in this file.
begin;
set local lock_timeout = '5s';
create table if not exists public.push_devices (
  id uuid primary key default gen_random_uuid(),
  installation_hash text not null unique,
  token_hash text not null unique,
  token_ciphertext text not null,
  user_id text not null references public.users(id) on delete cascade,
  session_id text not null references public.auth_sessions(id) on delete cascade,
  platform text not null check (platform in ('ios','android')),
  environment text not null check (environment in ('sandbox','production')),
  topics text[] not null check (topics <@ array['messages','orders','reviews','payments','invites','ai']::text[]),
  refreshed_at timestamptz not null default now()
);
create index if not exists push_devices_recipient on public.push_devices(user_id,session_id);
create index if not exists push_devices_session on public.push_devices(session_id);
alter table public.push_devices enable row level security;

create table if not exists public.push_outbox (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.push_devices(id) on delete cascade,
  event_key text not null,
  topic text not null check (topic in ('messages','orders','reviews','payments','invites','ai')),
  path text not null check (path ~ '^/[A-Za-z0-9_/-]{1,160}$'),
  created_at timestamptz not null default now(),
  due_at timestamptz not null default now(),
  attempts smallint not null default 0,
  lease uuid,
  outcome text check (outcome in ('accepted','failed','skipped')),
  unique(device_id,event_key)
);
alter table public.push_outbox enable row level security;
create index if not exists push_outbox_pending on public.push_outbox(due_at) where outcome is null;
revoke all on table public.push_devices, public.push_outbox from public;
do $$ declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if exists(select from pg_roles where rolname=r) then
      execute format('revoke all on table public.push_devices, public.push_outbox from %I',r);
    end if;
  end loop;
end $$;

-- Enqueue in the same transaction. Only persist routing metadata, never chat text or review secrets.
create or replace function public.edity_queue_push(recipient text, category text, event_id text, destination text)
returns void language sql security invoker set search_path = pg_catalog, public as $$
  insert into public.push_outbox(device_id,event_key,topic,path)
  select d.id,event_id,category,destination from public.push_devices d
  join public.auth_sessions s on s.id=d.session_id and s.user_id=d.user_id
  where d.user_id=recipient and category=any(d.topics) and s.expires_at>now()
    and d.refreshed_at>now()-interval '60 days'
  on conflict (device_id,event_key) do nothing;
$$;
revoke all on function public.edity_queue_push(text,text,text,text) from public;

create or replace function public.edity_push_changes() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare target_user text; owner_user text; item jsonb; audience text; event_id text; destination text;
begin
  if tg_table_name = 'orders' then
    select user_id into owner_user from public.creators where id=new.creator_id;
    destination := '/orders/'||new.id;
    if tg_op='INSERT' or new.status is distinct from old.status then
      item := new.events -> -1;
      audience := coalesce(item->>'by','system');
      event_id := 'order:'||new.id||':'||new.status||':'||jsonb_array_length(new.events);
      if audience <> 'creator' then perform public.edity_queue_push(owner_user,'orders',event_id,destination); end if;
      if audience <> 'buyer' then perform public.edity_queue_push(new.buyer_id,'orders',event_id,destination); end if;
    elsif new.messages is distinct from old.messages then
      for item in select value from jsonb_array_elements(new.messages) with ordinality m(value,pos)
                   where pos > jsonb_array_length(old.messages) loop
        target_user := case item->>'from' when 'buyer' then owner_user when 'creator' then new.buyer_id end;
        if target_user is not null and item->>'id' is not null then
          perform public.edity_queue_push(target_user,'messages','message:'||new.id||':'||(item->>'id'),destination);
        end if;
      end loop;
    end if;
  elsif tg_table_name='review_comments' then
    if new.author_role='client' then
      select owner_id into target_user from public.review_links where id=new.review_id;
      perform public.edity_queue_push(target_user,'reviews','comment:'||new.id,'/hub/videos');
    end if;
  elsif tg_table_name='payment_orders' then
    if old.status is distinct from new.status then
      destination := case
        when new.kind='order' and new.item_id ~ '^[A-Za-z0-9_-]{1,100}$' then '/orders/'||new.item_id
        when new.kind='campaign' then '/employer/campaigns'
        when new.kind='ugc_pack' then '/employer/packs'
        else '/account' end;
      perform public.edity_queue_push(new.user_id,'payments','payment:'||new.id||':'||new.status,destination);
    end if;
  elsif tg_table_name='campaign_members' then
    if new.status='invited' then
      select user_id into target_user from public.creators where id=new.creator_id;
      perform public.edity_queue_push(target_user,'invites','invite:'||new.id,'/hub/deals');
    end if;
  elsif tg_table_name='ai_jobs' then
    if new.status in ('done','failed') and old.status is distinct from new.status then
      perform public.edity_queue_push(new.user_id,'ai','ai:'||new.id||':'||new.status,'/studio');
    end if;
  end if;
  return new;
end $$;
revoke all on function public.edity_push_changes() from public;
-- Supabase projects may grant EXECUTE to these roles individually by default.
do $$ declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if exists(select from pg_roles where rolname=r) then
      execute format('revoke execute on function public.edity_queue_push(text,text,text,text) from %I',r);
      execute format('revoke execute on function public.edity_push_changes() from %I',r);
    end if;
  end loop;
end $$;
create or replace trigger edity_push_order after insert or update of status,messages on public.orders
  for each row execute function public.edity_push_changes();
create or replace trigger edity_push_review after insert on public.review_comments
  for each row execute function public.edity_push_changes();
create or replace trigger edity_push_payment after update of status on public.payment_orders
  for each row execute function public.edity_push_changes();
create or replace trigger edity_push_invite after insert on public.campaign_members
  for each row execute function public.edity_push_changes();
create or replace trigger edity_push_ai after update of status on public.ai_jobs
  for each row execute function public.edity_push_changes();
commit;

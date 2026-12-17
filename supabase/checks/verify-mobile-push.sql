-- Read-only. Run as the database owner after 2026-12-16-mobile-push.sql.
-- Every check should return true. No rows from devices or queues are printed.
with tables as (
  select oid, relrowsecurity
    from pg_class where relnamespace = 'public'::regnamespace
    and relkind = 'r' and relname in ('push_devices', 'push_outbox')
), functions as (
  select oid, prosecdef from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname in ('edity_queue_push', 'edity_push_changes')
), clients as (
  select oid from pg_roles where rolname in ('anon', 'authenticated')
), checks as (
  select 'tables_and_rls' as name, count(*) = 2 and bool_and(relrowsecurity) as ok from tables
  union all select 'no_client_table_access', not exists (
    select 1 from clients c cross join tables t where
      has_table_privilege(c.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  union all select 'functions_invoker_only', count(*) = 2 and not bool_or(prosecdef) from functions
  union all select 'no_client_rpc', not exists (
    select 1 from clients c cross join functions f where has_function_privilege(c.oid,f.oid,'EXECUTE'))
  union all select 'five_event_triggers', count(*) = 5 from pg_trigger t join functions f on f.oid=t.tgfoid
    where not t.tgisinternal and t.tgenabled in ('O','A') and t.tgname in
      ('edity_push_order','edity_push_review','edity_push_payment','edity_push_invite','edity_push_ai')
  union all select 'three_cascading_foreign_keys', count(*) = 3 from pg_constraint
    where conrelid in (select oid from tables) and contype='f' and confdeltype='c' and convalidated
  union all select 'three_unique_constraints', count(*) = 3 from pg_constraint
    where conrelid in (select oid from tables) and contype='u' and convalidated
)
select name, coalesce(ok,false) as ok from checks order by name;

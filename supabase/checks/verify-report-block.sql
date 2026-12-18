-- Read-only. After supabase/migrations/2026-12-18-report-block.sql: every row should say ok = true.
select t.name, to_regclass('public.' || t.name) is not null as ok,
       coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t.name)), false) as rls_on
from (values ('blocks'), ('reports')) as t (name);

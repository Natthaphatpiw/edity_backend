-- Read-only. After supabase/migrations/2026-12-18-plan-dev.sql: every row should say ok = true.
select 'jobs.images' as name, exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'jobs' and column_name = 'images') as ok
union all
select t.name || '.removed_at', exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.name and c.column_name = 'removed_at')
from (values ('templates'), ('style_packs')) as t (name)
union all
select 'reports take templates and style packs', exists (select 1 from pg_constraint where conname = 'reports_target_check' and pg_get_constraintdef(oid) like '%style_pack%')
union all
select t.name || ' is there and locked', coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t.name)), false)
from (values ('notices'), ('projects'), ('project_media'), ('channels'), ('channel_days'), ('channel_clips')) as t (name);

-- Read-only. After supabase/migrations/2026-12-18-report-takedown.sql: every row should say ok = true.
select t.name || '.removed_at' as name,
       exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.name and c.column_name = 'removed_at' and c.data_type = 'timestamp with time zone') as ok
from (values ('services'), ('jobs'), ('reviews')) as t (name);

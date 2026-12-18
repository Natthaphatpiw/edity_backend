-- Edity • AI jobs an app can find again after it was closed. Run once per environment. Safe to run again.
-- Run it before deploying the API that uses it. Without it the API keeps working as before: it answers
-- `resume: false` in GET /v1/ai/status, and the apps do not offer to go on with an interrupted edit.
begin;
set local lock_timeout = '5s';
-- the edit a job belongs to (X-Edity-Run), which part of it, and the editor project it is for
alter table public.ai_jobs add column if not exists run_id text;
alter table public.ai_jobs add column if not exists step text;
alter table public.ai_jobs add column if not exists project_id text;
-- run inside one request instead of the queue
alter table public.ai_jobs add column if not exists direct boolean not null default false;
-- one live job per step of an edit: asking for the same step again finds this one instead of paying twice
create unique index if not exists ai_jobs_step_idx on public.ai_jobs (user_id, run_id, kind, step)
  where step is not null and status <> 'failed';
create index if not exists ai_jobs_user_idx on public.ai_jobs (user_id, created_at desc);
commit;

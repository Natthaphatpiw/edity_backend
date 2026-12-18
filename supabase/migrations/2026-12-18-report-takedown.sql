-- Edity • Taking reported content down. Run once per environment, after 2026-12-18-report-block.sql and
-- BEFORE deploying the API version that has /v1/admin/reports/:id/takedown: every list of services,
-- jobs and reviews reads these columns. Safe to run again, and no existing row changes.
begin;
set local lock_timeout = '5s';

-- set = the Edity team took it down: only its owner still gets it. The owner's own status stays as it
-- was, so restoring (null again) brings it back the way they left it.
alter table public.services add column if not exists removed_at timestamptz;
alter table public.jobs     add column if not exists removed_at timestamptz;
alter table public.reviews  add column if not exists removed_at timestamptz;
-- a message keeps its own: orders.messages[].removedAt, and a removed review also has orders.review.removedAt

commit;

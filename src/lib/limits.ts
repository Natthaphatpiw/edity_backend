/** Per-day counters (table usage_counters): a cheap brake on things that cost storage or money. */
import { sql } from "../db/sql";

/** counts one use of `kind` today for `subject`; false when the day's limit is already used up */
export async function underDailyLimit(subject: string, kind: string, max: number): Promise<boolean> {
  const [r] = await sql`
    insert into usage_counters (subject, day, kind, count) values (${subject}, current_date, ${kind}, 1)
    on conflict (subject, day, kind) do update set count = usage_counters.count + 1
    returning count`;
  return Number(r?.count ?? 0) <= max;
}

/** the same per calendar month (kept on the month's first day); deleting what was made gives nothing back */
export async function underMonthlyLimit(subject: string, kind: string, max: number): Promise<boolean> {
  const [r] = await sql`
    insert into usage_counters (subject, day, kind, count) values (${subject}, date_trunc('month', now())::date, ${`${kind}:month`}, 1)
    on conflict (subject, day, kind) do update set count = usage_counters.count + 1
    returning count`;
  return Number(r?.count ?? 0) <= max;
}

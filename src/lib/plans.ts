/**
 * Creator Hub plans.
 *
 * A plan is not credits. Credits pay for AI work and are used up; a plan pays for what Edity
 * keeps for a creator (video storage) and runs by the month. A paid plan also adds credits at
 * the start of each paid month, which is the only place the two meet.
 *
 * There is no payment provider yet. A plan changes in one of two ways:
 * - by hand in Supabase (users.plan, users.plan_until), or
 * - by the account itself when PLANS_SELF_SERVE=1 (test mode: nothing is charged, and the web
 *   app says so).
 *
 * Numbers come from the environment so they can change without a deploy:
 *   PLAN_PRO_PRICE_THB (199) · PLAN_PRO_CREDITS (150) · PLAN_PRO_STORAGE_GB (10) · PLAN_PRO_MAX_VIDEO_MB (500)
 */
import { sql, tx } from "../db/sql";
import type { PlanId, PlanInfo, PlanState, User } from "../shared/api/types";

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isFinite(n) && n >= 0 ? n : fallback;
};
const GB = 1024 ** 3;
const MB = 1024 ** 2;

export const PLANS: Record<PlanId, PlanInfo> = {
  free: { id: "free", name: "ฟรี", priceThb: 0, monthlyCredits: 0, storageBytes: 0, maxVideoBytes: 0 },
  pro: {
    id: "pro",
    name: "Pro",
    priceThb: Math.round(num("PLAN_PRO_PRICE_THB", 199)),
    monthlyCredits: Math.round(num("PLAN_PRO_CREDITS", 150)),
    storageBytes: Math.round(num("PLAN_PRO_STORAGE_GB", 10) * GB),
    maxVideoBytes: Math.round(num("PLAN_PRO_MAX_VIDEO_MB", 500) * MB),
  },
};

export const SELF_SERVE = ["1", "true", "on"].includes((process.env.PLANS_SELF_SERVE || "").toLowerCase());
/** length of one paid period */
const PERIOD_DAYS = 30;
const DAY = 86_400_000;

/** the plan in effect: a paid plan past its end date counts as free (the row keeps what was stored) */
export function withPlan<T extends User | null | undefined>(u: T): T {
  if (!u) return u;
  const ended = !!u.planUntil && Date.parse(u.planUntil) <= Date.now();
  u.plan = u.plan === "pro" && !ended ? "pro" : "free";
  return u;
}

export const planOf = (u: User): PlanInfo => PLANS[u.plan] ?? PLANS.free;

export async function storageUsed(userId: string): Promise<{ usedBytes: number; videos: number }> {
  const [r] = await sql`select coalesce(sum(bytes), 0)::float8 as used, count(*)::int as n from creator_videos where user_id = ${userId}`;
  return { usedBytes: Number(r?.used ?? 0), videos: Number(r?.n ?? 0) };
}

/**
 * Gives a paid plan's credits for the month, once per 30 days of the plan. Called when the
 * account is read, so no scheduler is needed; a month nobody opened the app in is not made up
 * later. Returns the credits given now (0 = none due).
 */
export async function grantPlanCredits(userId: string): Promise<number> {
  const amount = PLANS.pro.monthlyCredits;
  if (amount <= 0) return 0;
  return tx(async (q) => {
    const [u] = await q`
      update users set credits = credits + ${amount}, plan_credits_at = now()
      where id = ${userId} and plan = 'pro' and (plan_until is null or plan_until > now())
        and (plan_credits_at is null or plan_credits_at <= now() - make_interval(days => ${PERIOD_DAYS}))
      returning credits`;
    if (!u) return 0;
    await q`insert into credit_ledger (user_id, kind, amount, charged, balance, note)
            values (${userId}, 'grant', ${amount}, ${amount}, ${u.credits}, 'เครดิตประจำเดือนของแพ็กเกจ Pro')`;
    return amount;
  });
}

export async function planState(user: User): Promise<PlanState> {
  const [r] = await sql`select plan_credits_at from users where id = ${user.id}`;
  const info = planOf(user);
  const { usedBytes, videos } = await storageUsed(user.id);
  const last = r?.plan_credits_at ? new Date(r.plan_credits_at as string).getTime() : null;
  const next = user.plan === "pro" && last && info.monthlyCredits > 0 ? last + PERIOD_DAYS * DAY : null;
  return {
    plan: user.plan,
    ...(user.plan !== "free" && user.planUntil ? { until: user.planUntil } : {}),
    plans: PLANS,
    storage: { usedBytes, limitBytes: info.storageBytes, videos },
    // credits for a month that starts after the plan ends never arrive
    ...(next && (!user.planUntil || next < Date.parse(user.planUntil)) ? { nextCreditsAt: new Date(next).toISOString() } : {}),
    selfServe: SELF_SERVE,
  };
}

/**
 * Test mode only. "pro" starts a 30-day period, or adds 30 days to one that is still running;
 * "free" ends the plan now. Stored videos are kept either way.
 */
export async function switchPlan(userId: string, to: PlanId): Promise<void> {
  if (to === "pro")
    await sql`
      update users set plan = 'pro', updated_at = now(),
        plan_until = greatest(coalesce(case when plan = 'pro' then plan_until end, now()), now()) + make_interval(days => ${PERIOD_DAYS})
      where id = ${userId}`;
  else await sql`update users set plan = 'free', plan_until = null, updated_at = now() where id = ${userId}`;
}

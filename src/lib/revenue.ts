/**
 * The revenue model for the admin console: the pricing knobs as the server runs them, the money
 * admins recorded, and what finished clips really cost next to the estimate the prices rest on.
 *
 * There is no payment provider yet. A payment is a number an admin types when adding credits or
 * giving Pro; it is kept in admin_actions.detail.thb (baht, negative = given back) and that is
 * the only record of income. Days are Bangkok days, like the rest of the console.
 */
import { sql } from "../db/sql";
import type { AITier } from "../shared/ai/contracts";
import type { AdminClipCost, AdminIncome, AdminPricing, AdminRevenue, AdminSale } from "../shared/api/types";
import { CREDITS_PER_USD, CREDIT_PACKS, OVERDRAFT, PRICING_STAGE, PRO_PLAN_DISCOUNT_PCT, SIGNUP_BONUS, TIER_MULTIPLIERS, TYPICAL_USD, USD_THB, pricingPresets } from "./pricing";
import { PLANS } from "./plans";

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** the quality mode of a ledger line; charge() writes it at the start of the note */
export const tierSql = () => sql`(case when note like 'tier:pro%' then 'pro' when note like 'tier:balanced%' then 'balanced' end)`;
/** the Pro-plan discount of a ledger line in percent, e.g. "tier:pro (-20% Pro)" → 20 */
const discountSql = () => sql`coalesce(substring(note from '^tier:pro \\(-([0-9.]+)%')::numeric, 0)`;

/** reads the same two things from a note already fetched */
export function noteTier(note: unknown): { tier?: AITier; discountPct?: number } {
  const m = /^tier:(pro|balanced)(?: \(-([0-9.]+)%)?/.exec(typeof note === "string" ? note : "");
  return m ? { tier: m[1] as AITier, ...(m[2] ? { discountPct: Number(m[2]) } : {}) } : {};
}

export function pricingModel(): AdminPricing {
  const { presets, overrides } = pricingPresets();
  return {
    stage: PRICING_STAGE,
    creditsPerUsd: CREDITS_PER_USD,
    tierMultipliers: TIER_MULTIPLIERS,
    proDiscountPct: PRO_PLAN_DISCOUNT_PCT,
    overrides,
    presets,
    packs: CREDIT_PACKS,
    proPlan: PLANS.pro,
    typicalUsd: TYPICAL_USD,
    signupBonus: SIGNUP_BONUS,
    overdraft: OVERDRAFT,
    usdThb: USD_THB,
  };
}

/** admin_actions rows that carry money */
const paid = () => sql`action in ('credits', 'plan') and detail ? 'thb' and (detail->>'thb')::numeric <> 0`;

export async function readIncome(start: Date): Promise<AdminIncome & { allTimeThb: number }> {
  const [r] = await sql`
    with p as (select created_at, action, target_user_id, (detail->>'thb')::numeric as thb from admin_actions where ${paid()})
    select coalesce(sum(thb) filter (where created_at >= ${start}), 0) as total,
           coalesce(sum(thb) filter (where created_at >= ${start} and action = 'credits'), 0) as packs,
           coalesce(sum(thb) filter (where created_at >= ${start} and action = 'plan'), 0) as plans,
           count(*) filter (where created_at >= ${start} and thb > 0) as sales,
           count(distinct target_user_id) filter (where created_at >= ${start} and thb > 0) as payers,
           coalesce(sum(thb), 0) as all_time
    from p`;
  return { totalThb: n(r.total), packThb: n(r.packs), planThb: n(r.plans), sales: n(r.sales), payers: n(r.payers), allTimeThb: n(r.all_time) };
}

async function readClips(start: Date): Promise<Record<AITier, AdminClipCost>> {
  // one run = one edit; a run that reached `plan` made a clip. Only the stages the estimate covers count
  const rows = await sql`
    with run as (
      select run_id, max(${tierSql()}) filter (where kind = 'plan') as tier, sum(cost_usd) as usd, -sum(amount) as credits, bool_or(free) as free,
             bool_or(kind = 'review') as reviewed, bool_or(kind = 'style-reference') as with_ref
      from credit_ledger
      where run_id is not null and created_at >= ${start}
        and kind in ('refine', 'analyze', 'assess', 'clarify', 'synthesize', 'plan', 'review', 'style-reference')
      group by run_id having bool_or(kind = 'plan')
    )
    select tier, count(*) as clips, avg(usd) as usd, avg(credits) filter (where not free) as credits,
           count(*) filter (where reviewed) as reviewed, count(*) filter (where with_ref) as with_ref
    from run where tier is not null group by tier`;
  const of = (tier: AITier): AdminClipCost => {
    const r = rows.find((x) => x.tier === tier);
    const clips = n(r?.clips);
    const withReference = n(r?.with_ref);
    const est = TYPICAL_USD[tier];
    return {
      clips,
      avgUsd: n(r?.usd),
      avgCredits: n(r?.credits),
      reviewed: n(r?.reviewed),
      withReference,
      expectedUsd: clips ? ((clips - withReference) * est.clip + withReference * est.clipWithReference) / clips : est.clip,
    };
  };
  return { pro: of("pro"), balanced: of("balanced") };
}

export async function readRevenue(days: number, start: Date): Promise<AdminRevenue> {
  const income = await readIncome(start);
  const byPack = await sql`
    select case when action = 'plan' then 'pro-plan' else coalesce(detail->>'pack', 'custom') end as id,
           count(*) filter (where (detail->>'thb')::numeric > 0) as sales, sum((detail->>'thb')::numeric) as thb,
           coalesce(sum((detail->>'amount')::numeric) filter (where action = 'credits'), 0) as credits
    from admin_actions where ${paid()} and created_at >= ${start} group by 1 order by thb desc`;
  const sales = await sql`
    select a.*, ad.name as admin_name, t.name as target_name, t.email as target_email
    from admin_actions a left join users ad on ad.id = a.admin_id left join users t on t.id = a.target_user_id
    where a.action in ('credits', 'plan') and a.detail ? 'thb' and (a.detail->>'thb')::numeric <> 0 and a.created_at >= ${start}
    order by a.created_at desc limit 50`;
  const [cost] = await sql`
    select coalesce(sum(cost_usd), 0) as usd, coalesce(sum(cost_usd) filter (where free), 0) as free_usd, coalesce(-sum(charged), 0) as charged,
           coalesce(sum(-amount * ${discountSql()} / nullif(100 - ${discountSql()}, 0)) filter (where not free), 0) as discounted
    from credit_ledger where kind <> 'grant' and created_at >= ${start}`;
  const [given] = await sql`
    select coalesce(sum(charged), 0) as total,
           coalesce(sum(charged) filter (where note = 'เครดิตต้อนรับสมาชิกใหม่'), 0) as bonus,
           coalesce(sum(charged) filter (where note = 'เครดิตประจำเดือนของแพ็กเกจ Pro'), 0) as plan
    from credit_ledger where kind = 'grant' and created_at >= ${start}`;
  const [sold] = await sql`
    select coalesce(sum((detail->>'amount')::numeric), 0) as credits from admin_actions
    where action = 'credits' and ${paid()} and created_at >= ${start}`;
  const [held] = await sql`select coalesce(sum(credits) filter (where credits > 0), 0) as credits from users where not demo and status = 'standard'`;

  return {
    days,
    income,
    byPack: byPack.map((r) => ({ id: String(r.id), sales: n(r.sales), thb: n(r.thb), credits: n(r.credits) })),
    sales: sales.map((r): AdminSale => {
      const d = r.detail as { thb: number; amount?: number; pack?: string };
      return {
        id: String(r.id),
        at: new Date(r.created_at as string).toISOString(),
        kind: r.action as AdminSale["kind"],
        ...(d.pack ? { pack: String(d.pack) } : {}),
        ...(r.action === "credits" ? { credits: n(d.amount) } : {}),
        thb: n(d.thb),
        target: r.target_user_id ? { id: String(r.target_user_id), name: String(r.target_name ?? ""), email: String(r.target_email ?? "") } : null,
        admin: r.admin_id ? String(r.admin_name ?? "") : null,
      };
    }),
    cost: { totalUsd: n(cost.usd), freeUsd: n(cost.free_usd) },
    credits: {
      charged: n(cost.charged),
      discounted: n(cost.discounted),
      sold: n(sold.credits),
      bonus: n(given.bonus),
      plan: n(given.plan),
      gifted: n(given.total) - n(given.bonus) - n(given.plan) - n(sold.credits),
      outstanding: n(held.credits),
    },
    clips: await readClips(start),
    pricing: pricingModel(),
  };
}

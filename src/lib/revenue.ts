/**
 * The revenue model for the admin console: the pricing knobs as the server runs them, the money
 * that came in, and what finished clips really cost next to the estimate the prices rest on.
 *
 * Income comes from three places that never overlap:
 * - payment_orders: credits, plans and promoted posts paid in the app (less what was given back)
 * - payouts: Edity's part of finished marketplace work and style packs
 * - admin_actions.detail.thb: money an admin typed in when adding credits or giving Pro by hand
 * Money held for work that is not finished is not income; it is shown as `heldThb`.
 * Days are Bangkok days, like the rest of the console.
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

/** one line per sale: when, what, how much (baht), for whom */
const sales = () => sql`(
  select id::text as id, created_at as at, action as kind, case when action = 'plan' then 'pro-plan' else coalesce(detail->>'pack', 'custom') end as item,
         (detail->>'thb')::numeric as thb, case when action = 'credits' then (detail->>'amount')::numeric end as credits, target_user_id as user_id, admin_id
  from admin_actions where ${paid()}
  union all
  select id, paid_at, case when kind = 'credits' then 'credits' when kind in ('pro_plan', 'employer_pro', 'agency_plan') then 'plan' else 'market' end,
         case when kind = 'credits' then item_id when kind = 'pro_plan' then 'pro-plan' else kind end,
         amount_thb - refund_thb, nullif(credits_grant, 0), user_id, reviewed_by
  from payment_orders
  where status = 'paid' and provider <> 'simulated' and amount_thb > refund_thb
    and kind in ('credits', 'pro_plan', 'employer_pro', 'agency_plan', 'job_featured', 'profile_boost')
  union all
  select id, created_at, 'market', 'fee-' || source, fee_thb, null, user_id, null
  from payouts where source in ('order', 'style_pack') and status <> 'void' and fee_thb > 0
)`;

/** buyers' money for work that is not finished: paid in, not given back, not yet owed to a creator */
export async function readHeld(): Promise<number> {
  const [r] = await sql`
    select (select coalesce(sum(amount_thb - refund_thb), 0) from payment_orders
            where status = 'paid' and provider <> 'simulated' and kind in ('order', 'campaign', 'ugc_pack'))
         - (select coalesce(sum(gross_thb), 0) from payouts where source = 'order' and status <> 'void') as thb`;
  return Math.max(0, n(r.thb));
}

export async function readIncome(start: Date): Promise<AdminIncome & { allTimeThb: number }> {
  const [r] = await sql`
    select coalesce(sum(thb) filter (where at >= ${start}), 0) as total,
           coalesce(sum(thb) filter (where at >= ${start} and kind = 'credits'), 0) as packs,
           coalesce(sum(thb) filter (where at >= ${start} and kind = 'plan'), 0) as plans,
           coalesce(sum(thb) filter (where at >= ${start} and kind = 'market'), 0) as market,
           count(*) filter (where at >= ${start} and thb > 0) as sales,
           count(distinct user_id) filter (where at >= ${start} and thb > 0 and kind <> 'market') as payers,
           coalesce(sum(thb), 0) as all_time
    from ${sales()} s`;
  return { totalThb: n(r.total), packThb: n(r.packs), planThb: n(r.plans), marketThb: n(r.market), heldThb: await readHeld(), sales: n(r.sales), payers: n(r.payers), allTimeThb: n(r.all_time) };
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
    select item as id, count(*) filter (where thb > 0) as sales, sum(thb) as thb, coalesce(sum(credits), 0) as credits
    from ${sales()} s where at >= ${start} group by 1 order by thb desc`;
  const latest = await sql`
    select s.*, ad.name as admin_name, t.name as target_name, t.email as target_email
    from ${sales()} s left join users ad on ad.id = s.admin_id left join users t on t.id = s.user_id
    where s.at >= ${start} order by s.at desc limit 50`;
  const [cost] = await sql`
    select coalesce(sum(cost_usd), 0) as usd, coalesce(sum(cost_usd) filter (where free), 0) as free_usd, coalesce(-sum(charged), 0) as charged,
           coalesce(sum(-amount * ${discountSql()} / nullif(100 - ${discountSql()}, 0)) filter (where not free), 0) as discounted
    from credit_ledger where kind <> 'grant' and created_at >= ${start}`;
  const [given] = await sql`
    select coalesce(sum(charged), 0) as total,
           coalesce(sum(charged) filter (where note = 'เครดิตต้อนรับสมาชิกใหม่'), 0) as bonus,
           coalesce(sum(charged) filter (where note = 'เครดิตประจำเดือนของแพ็กเกจ Pro'), 0) as plan
    from credit_ledger where kind = 'grant' and created_at >= ${start}`;
  const [sold] = await sql`select coalesce(sum(credits), 0) as credits from ${sales()} s where kind = 'credits' and at >= ${start}`;
  const [held] = await sql`select coalesce(sum(credits) filter (where credits > 0), 0) as credits from users where not demo and status = 'standard'`;

  return {
    days,
    income,
    byPack: byPack.map((r) => ({ id: String(r.id), sales: n(r.sales), thb: n(r.thb), credits: n(r.credits) })),
    sales: latest.map(
      (r): AdminSale => ({
        id: String(r.id),
        at: new Date(r.at as string).toISOString(),
        kind: r.kind as AdminSale["kind"],
        pack: String(r.item),
        ...(r.credits !== null ? { credits: n(r.credits) } : {}),
        thb: n(r.thb),
        target: r.user_id ? { id: String(r.user_id), name: String(r.target_name ?? ""), email: String(r.target_email ?? "") } : null,
        admin: r.admin_id ? String(r.admin_name ?? "") : null,
      }),
    ),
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

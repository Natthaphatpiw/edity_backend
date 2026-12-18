/**
 * Creator plans, employer plans and prepaid clip packs: limits, prices and the words the app shows.
 * Plans are paid for through lib/payments.ts, or given by an admin.
 */
import { sql, tx, type Q } from "../db/sql";
import {
  FEES,
  type EmployerPlanId,
  type EmployerPlanInfo,
  type PlanId,
  type PlanInfo,
  type PlanState,
  type UgcPackDef,
  type UgcPackId,
  type User,
} from "../shared/api/types";
import { PRO_PLAN_DISCOUNT_PCT } from "./pricing";

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isFinite(n) && n >= 0 ? n : fallback;
};
const GB = 1024 ** 3;
const MB = 1024 ** 2;

export const PLANS: Record<PlanId, PlanInfo> = {
  free: {
    id: "free",
    name: "ฟรี",
    priceThb: 0,
    monthlyCredits: 0,
    storageBytes: Math.round(num("PLAN_FREE_STORAGE_GB", 2) * GB),
    maxVideoBytes: Math.round(num("PLAN_FREE_MAX_VIDEO_MB", 250) * MB),
    maxVideos: Math.round(num("PLAN_FREE_MAX_VIDEOS", 5)),
    styleLimit: 1,
    creatorFeePct: FEES.creatorPct,
    proAiDiscountPct: 0,
    reviewLinksPerMonth: 1,
    scriptsPerMonth: 3,
    maxProjects: Math.round(num("PLAN_FREE_MAX_PROJECTS", 10)),
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceThb: Math.round(num("PLAN_PRO_PRICE_THB", 199)),
    monthlyCredits: Math.round(num("PLAN_PRO_CREDITS", 150)),
    storageBytes: Math.round(num("PLAN_PRO_STORAGE_GB", 10) * GB),
    maxVideoBytes: Math.round(num("PLAN_PRO_MAX_VIDEO_MB", 500) * MB),
    maxVideos: Math.round(num("PLAN_PRO_MAX_VIDEOS", 300)),
    styleLimit: 30,
    creatorFeePct: FEES.creatorProPct,
    proAiDiscountPct: PRO_PLAN_DISCOUNT_PCT,
    reviewLinksPerMonth: -1,
    scriptsPerMonth: -1,
    maxProjects: Math.round(num("PLAN_PRO_MAX_PROJECTS", 200)),
  },
};

export const EMPLOYER_PLANS: Record<EmployerPlanId, EmployerPlanInfo> = {
  free: {
    id: "free",
    name: "ฟรี",
    priceThb: 0,
    buyerFeePct: FEES.buyerPct,
    aiMatchesPerMonth: 2,
    maxCreatorsPerCampaign: 5,
    features: [
      "ประกาศงานและค้นหาครีเอเตอร์",
      "AI Match 2 ครั้งต่อเดือน",
      `ค่าบริการ ${FEES.buyerPct}% ต่องาน`,
      "แคมเปญละไม่เกิน 5 คน",
    ],
  },
  pro: {
    id: "pro",
    name: "Employer Pro",
    priceThb: Math.round(num("PLAN_EMPLOYER_PRO_THB", 1990)),
    buyerFeePct: FEES.buyerProPct,
    aiMatchesPerMonth: -1,
    maxCreatorsPerCampaign: 30,
    features: [
      `ค่าบริการเหลือ ${FEES.buyerProPct}% ต่องาน`,
      "AI Match ไม่จำกัด และชวนทีเดียวหลายคน",
      "แคมเปญละไม่เกิน 30 คน",
    ],
  },
  agency: {
    id: "agency",
    name: "Agency",
    priceThb: Math.round(num("PLAN_EMPLOYER_AGENCY_THB", 4990)),
    buyerFeePct: FEES.buyerProPct,
    aiMatchesPerMonth: -1,
    maxCreatorsPerCampaign: 200,
    features: [
      `ค่าบริการ ${FEES.buyerProPct}% ต่องาน`,
      "ตั้งชื่อแบรนด์ของลูกค้าแยกในแต่ละแคมเปญ",
      "ห้องตรวจงานไม่มีโลโก้ Edity",
      "แคมเปญละไม่เกิน 200 คน",
    ],
  },
};

/**
 * A pack is paid once; every hire from it is an order the pack covers. `creatorThb` is what the
 * creator is offered per clip. The rest (before the creator's own fee) runs the service.
 */
export const UGC_PACKS: Record<UgcPackId, UgcPackDef> = {
  starter5: {
    id: "starter5",
    name: "แพ็ก UGC 5 คลิป",
    clips: 5,
    priceThb: 9900,
    perClipThb: 1980,
    creatorThb: 1500,
    adDays: 30,
    editableHandoff: false,
    includes: ["คลิปแนวตั้งพร้อมใช้ 5 คลิป", "ใช้ยิงแอดได้ 30 วัน", "ตรวจร่างและขอแก้ได้คลิปละ 2 รอบ"],
  },
  growth10: {
    id: "growth10",
    name: "แพ็ก UGC 10 คลิป",
    clips: 10,
    priceThb: 18900,
    perClipThb: 1890,
    creatorThb: 1400,
    adDays: 90,
    editableHandoff: true,
    includes: ["คลิปแนวตั้งพร้อมใช้ 10 คลิป", "ใช้ยิงแอดได้ 90 วัน", "ได้ไฟล์โปรเจกต์ไปแก้ต่อใน Edity", "ตรวจร่างและขอแก้ได้คลิปละ 2 รอบ"],
  },
};

/** test switch: plans change without paying. Never on a deployed server */
export const SELF_SERVE = ["1", "true", "on"].includes((process.env.PLANS_SELF_SERVE || "").toLowerCase()) && !process.env.VERCEL;
const PERIOD_DAYS = 30;
const DAY = 86_400_000;

export function withPlan<T extends User | null | undefined>(u: T): T {
  if (!u) return u;
  const ended = !!u.planUntil && Date.parse(u.planUntil) <= Date.now();
  u.plan = u.plan === "pro" && !ended ? "pro" : "free";
  return u;
}

export function activeEmployerPlan(plan?: string | null, planUntil?: string | null): EmployerPlanId {
  const ended = !!planUntil && Date.parse(planUntil) <= Date.now();
  if (!ended && (plan === "pro" || plan === "agency")) return plan;
  return "free";
}

export const planOf = (u: User): PlanInfo => PLANS[u.plan] ?? PLANS.free;

/** what the account's storage holds: the video library and the footage kept with projects count together */
export async function storageUsed(userId: string, q: Q = sql): Promise<{ usedBytes: number; videos: number; projectBytes: number; projects: number }> {
  const [r] = await q`
    select (select coalesce(sum(bytes), 0)::float8 from creator_videos where user_id = ${userId}) as clips,
           (select count(*)::int from creator_videos where user_id = ${userId}) as n,
           (select coalesce(sum(bytes), 0)::float8 from project_media where user_id = ${userId}) as media,
           (select count(*)::int from projects where user_id = ${userId}) as projects`;
  return { usedBytes: r.clips + r.media, videos: r.n, projectBytes: r.media, projects: r.projects };
}

/**
 * This month's Pro credits, once per 30 days however often it is called. Pass `q` when the caller
 * already holds a transaction on the account.
 */
export async function grantPlanCredits(userId: string, q?: Q): Promise<number> {
  const amount = PLANS.pro.monthlyCredits;
  if (amount <= 0) return 0;
  const give = async (t: Q) => {
    const [u] = await t`
      update users set credits = credits + ${amount}, plan_credits_at = now()
      where id = ${userId} and plan = 'pro' and (plan_until is null or plan_until > now())
        and (plan_credits_at is null or plan_credits_at <= now() - make_interval(days => ${PERIOD_DAYS}))
      returning credits`;
    if (!u) return 0;
    await t`insert into credit_ledger (user_id, kind, amount, charged, balance, note)
            values (${userId}, 'grant', ${amount}, ${amount}, ${u.credits}, 'เครดิตประจำเดือนของแพ็กเกจ Pro')`;
    return amount;
  };
  return q ? give(q) : tx(give);
}

export async function planState(user: User): Promise<PlanState> {
  const [r] = await sql`select plan_credits_at from users where id = ${user.id}`;
  const info = planOf(user);
  const { usedBytes, videos, projectBytes, projects } = await storageUsed(user.id);
  const last = r?.plan_credits_at ? new Date(r.plan_credits_at as string).getTime() : null;
  const next = user.plan === "pro" && last && info.monthlyCredits > 0 ? last + PERIOD_DAYS * DAY : null;
  // work of the last 30 days: what the lower Pro fee would have saved on it (own clients pay the same fee on either plan)
  const [vol] = user.creatorId
    ? await sql`
        select coalesce(sum(price), 0)::int as total
        from orders
        where creator_id = ${user.creatorId} and not is_byoc
          and status not in ('awaiting_payment', 'cancelled', 'refunded')
          and created_at >= now() - interval '30 days'`
    : [{ total: 0 }];
  const monthlyOrderVolume = Number(vol?.total ?? 0);
  const proSavingsThb = Math.round((monthlyOrderVolume * (FEES.creatorPct - FEES.creatorProPct)) / 100);
  return {
    plan: user.plan,
    ...(user.plan !== "free" && user.planUntil ? { until: user.planUntil } : {}),
    plans: PLANS,
    storage: { usedBytes, limitBytes: info.storageBytes, videos, maxVideos: info.maxVideos, projectBytes, projects, maxProjects: info.maxProjects },
    ...(next && (!user.planUntil || next < Date.parse(user.planUntil)) ? { nextCreditsAt: new Date(next).toISOString() } : {}),
    selfServe: SELF_SERVE,
    proDiscountPct: PRO_PLAN_DISCOUNT_PCT,
    feeMath: {
      monthlyOrderVolume,
      proSavingsThb,
      creatorFeePct: FEES.creatorPct,
      proFeePct: FEES.creatorProPct,
    },
  };
}

export async function switchPlan(userId: string, to: PlanId): Promise<void> {
  if (to === "pro")
    await sql`
      update users set plan = 'pro', updated_at = now(),
        plan_until = greatest(coalesce(case when plan = 'pro' then plan_until end, now()), now()) + make_interval(days => ${PERIOD_DAYS})
      where id = ${userId}`;
  else await sql`update users set plan = 'free', plan_until = null, updated_at = now() where id = ${userId}`;
}

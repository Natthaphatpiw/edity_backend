/**
 * Creator Hub: what a creator manages about themself.
 *
 *   /profile     the profile employers see (draft until the creator publishes it), private contact
 *   /services    the creator's own services: create, edit, pause, delete
 *   /portfolio   past work shown on the profile
 *   /videos      the video library: clips kept in Edity's storage, with the project behind them
 *   /plan        the Creator Hub plan and storage used
 *   /planner     content calendar, deals (CRM) and income the creator tracks themself
 *   /channel     the numbers of their own TikTok channel (routes/channel.ts)
 *   /finance     the year's income, tax withheld, who still owes, and what Edity owes them
 *   /invites     campaigns that asked this creator to join
 *   /overview    what needs attention now
 *
 * Every route needs a signed-in user and only ever touches that user's own rows.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CAMPAIGN_MEMBERS, CAMPAIGNS, CREATORS, fromRow, fromRows, insert, PAYOUTS, PLANNER, remove, save, SERVICES, USERS, VIDEOS, type PlannerRow, type VideoRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, blobPathname, deleteBlob, servedUrl, statBlob, viewableUrl } from "../lib/blob";
import { briefText } from "../lib/campaigns";
import { createCreatorFor, freeHandle, missingFor } from "../lib/creators";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { creatorNet } from "../lib/orders";
import { asked, page, type Asked } from "../lib/page";
import { grantPlanCredits, planOf, planState, SELF_SERVE, storageUsed, switchPlan, withPlan } from "../lib/plans";
import { areBlocked, unblocked } from "../lib/safety";
import { hiring, madeFromRemoved, postRemoved, removedService } from "../lib/takedown";
import {
  AGE_GROUPS,
  CONTENT_STYLES,
  CRM_STAGES,
  DEAL_TYPES,
  MARKET_CATEGORIES,
  PLANNER_STATUS,
  PLATFORMS,
  type AgeGroup,
  type CampaignInvite,
  type CreatorContact,
  type CreatorProfile,
  type CreatorTaxInfo,
  type CreatorVideo,
  type CrmStage,
  type DealType,
  type FinanceSummary,
  type HandleCheck,
  type HubOverview,
  type HubProfile,
  type Paged,
  type Payout,
  type PlannerData,
  type PlannerItem,
  type PlannerOrder,
  type Platform,
  type PlatformStat,
  type PortfolioItem,
  type ScriptData,
  type Service,
  type ServicePackage,
  type User,
} from "../shared/api/types";

const MAX_SERVICES = 12;
const MAX_PORTFOLIO = 12;
const MAX_VIDEOS = 300;
const MAX_PLANNER_ITEMS = 1500;
/** the project kept with a library clip (its media are separate files), and a planner item's script */
const MAX_PROJECT_BYTES = 3_500_000;
const MAX_SCRIPT_CHARS = 40_000;
const DAY = 86_400_000;
/** YYYY-MM-DD in Thailand */
const thaiDay = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10);

/* ---------------- input helpers ---------------- */
const link = (v: unknown, max = 300) => {
  const s = str(v, max);
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : "";
};
/** the valid, distinct members of `v` */
function pick<T extends string>(v: unknown, all: Record<T, unknown> | readonly T[], max: number): T[] {
  const ok = (x: unknown): x is T => typeof x === "string" && (Array.isArray(all) ? (all as readonly string[]).includes(x) : x in (all as object));
  return Array.isArray(v) ? [...new Set(v.filter(ok))].slice(0, max) : [];
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * A picture the account may show: one it uploaded (its own folder in the store), a picture that
 * ships with the web app, or its sign-in picture. "" clears it. Anything else is refused, so a
 * profile can never point at a file on someone else's server.
 */
function picture(v: unknown, u: User): string {
  const s = str(v, 600);
  if (!s) return "";
  if (/^\/brand\/[\w./-]+$/.test(s) && !s.includes("..")) return s;
  if (u.image && s === u.image) return s;
  const served = servedUrl(s, blobPath("images", u.id));
  if (!served) throw bad("ใช้ได้เฉพาะรูปที่อัปโหลดผ่าน Edity");
  return served;
}

/** the user's row (locked) and creator profile; `create` makes an empty draft when there is none */
async function mine(q: Q, userId: string, create: boolean): Promise<{ user: User; creator?: CreatorProfile }> {
  const user = (await byKey(q, USERS, userId, true))!;
  let creator = await byKey(q, CREATORS, user.creatorId, true);
  if (!creator && create) {
    creator = await createCreatorFor(q, user);
    await q`update users set creator_id = ${creator.id}, updated_at = now() where id = ${user.id}`;
  }
  return { user, creator };
}

const handleFrom = (v: unknown) => str(v, 24).toLowerCase().replace(/^@/, "");
/** why a link name cannot be used by this profile; "" when it can */
async function handleProblem(q: Q, handle: string, creatorId?: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9._]{2,23}$/.test(handle)) return "ชื่อลิงก์ใช้ได้เฉพาะ a-z ตัวเลข จุด และขีดล่าง ยาว 3 ถึง 24 ตัว";
  return (await freeHandle(q, handle, creatorId)) === handle ? "" : "ชื่อลิงก์นี้มีคนใช้แล้ว";
}

async function contactOf(q: Q, creatorId: string | undefined): Promise<CreatorContact> {
  const [r] = creatorId ? await q`select contact from creators where id = ${creatorId}` : [];
  const c = (r?.contact ?? {}) as Partial<CreatorContact>;
  return { line: c.line ?? "", phone: c.phone ?? "", email: c.email ?? "" };
}

const profileOut = async (q: Q, creator: CreatorProfile | undefined): Promise<HubProfile> => ({
  ...(creator ? { creator } : {}),
  contact: await contactOf(q, creator?.id),
  missing: creator ? missingFor(creator) : ["name", "bio", "categories", "platforms"],
});

/* ---------------- services ---------------- */
const TIERS: ServicePackage["tier"][] = ["basic", "standard", "premium"];
const TIER_NAME = { basic: "เริ่มต้น", standard: "มาตรฐาน", premium: "จัดเต็ม" } as const;

function packagesFrom(v: unknown): ServicePackage[] {
  const list = (Array.isArray(v) ? v : []).slice(0, 3) as Partial<ServicePackage>[];
  if (!list.length) throw bad("ใส่แพ็กเกจอย่างน้อยหนึ่งแบบ");
  return list.map((p, i) => {
    const price = int(p.price);
    if (price < 100 || price > 1_000_000) throw bad("ราคาแพ็กเกจต้องอยู่ระหว่าง 100 ถึง 1,000,000 บาท");
    const deliverables = (Array.isArray(p.deliverables) ? p.deliverables : []).map((d) => str(d, 120)).filter(Boolean).slice(0, 8);
    if (!deliverables.length) throw bad("บอกว่าลูกค้าจะได้อะไรในแต่ละแพ็กเกจ อย่างน้อยหนึ่งข้อ");
    return {
      tier: TIERS[i],
      name: str(p.name, 40) || TIER_NAME[TIERS[i]],
      description: str(p.description, 200),
      price,
      days: clamp(int(p.days, 7), 1, 90),
      revisions: clamp(int(p.revisions, 1), 0, 10),
      deliverables,
      usageRights: str(p.usageRights, 120),
    };
  });
}

/** a service from a request body; `base` is the row being edited */
function serviceFrom(b: Partial<Service>, u: User, base: Service): Service {
  const title = str(b.title ?? base.title, 100);
  if (title.length < 8) throw bad("ชื่อบริการสั้นเกินไป (อย่างน้อย 8 ตัวอักษร)");
  const description = str(b.description ?? base.description, 3000);
  if (description.length < 30) throw bad("เล่ารายละเอียดบริการอย่างน้อย 30 ตัวอักษร");
  const platforms = b.platforms !== undefined ? pick(b.platforms, PLATFORMS, 4) : base.platforms;
  if (!platforms.length) throw bad("เลือกแพลตฟอร์มที่จะลงงานอย่างน้อยหนึ่งที่");
  return {
    ...base,
    title,
    description,
    category: b.category && b.category in MARKET_CATEGORIES ? b.category : base.category,
    platforms,
    cover: b.cover !== undefined ? picture(b.cover, u) : base.cover,
    packages: b.packages !== undefined ? packagesFrom(b.packages) : base.packages,
    faq:
      b.faq !== undefined
        ? (Array.isArray(b.faq) ? b.faq : [])
            .map((f) => ({ q: str(f?.q, 120), a: str(f?.a, 400) }))
            .filter((f) => f.q && f.a)
            .slice(0, 6)
        : base.faq,
  };
}

/* ---------------- planner ---------------- */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** a day that exists: 2026-02-30 does not */
const realDate = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** applies the keys present in `b` to `it`; null clears an optional field */
function applyPlanner(it: PlannerItem, b: Record<string, unknown>, u: User) {
  if ("kind" in b && ["content", "job", "income"].includes(b.kind as string)) it.kind = b.kind as PlannerItem["kind"];
  if ("title" in b) {
    const t = str(b.title, 120);
    if (!t) throw bad("ใส่ชื่อรายการ");
    it.title = t;
  }
  if ("status" in b && typeof b.status === "string" && b.status in PLANNER_STATUS) it.status = b.status as PlannerItem["status"];
  if ("date" in b) it.date = typeof b.date === "string" && realDate(b.date) ? b.date : undefined;
  if ("time" in b) it.time = typeof b.time === "string" && TIME.test(b.time) ? b.time : undefined;
  // a time belongs to a day: without a date there is nothing for it to be the time of
  if (!it.date) it.time = undefined;
  if ("platforms" in b) it.platforms = pick(b.platforms, PLATFORMS, 7);
  if ("brand" in b) it.brand = str(b.brand, 60);
  if ("dealType" in b) it.dealType = typeof b.dealType === "string" && b.dealType in DEAL_TYPES ? (b.dealType as DealType) : undefined;
  if ("amount" in b) it.amount = clamp(int(b.amount), 0, 100_000_000);
  if ("pay" in b && ["none", "waiting", "paid"].includes(b.pay as string)) it.pay = b.pay as PlannerItem["pay"];
  if ("paidAt" in b) it.paidAt = typeof b.paidAt === "string" && !Number.isNaN(Date.parse(b.paidAt)) ? new Date(b.paidAt).toISOString() : undefined;
  if ("notes" in b) it.notes = str(b.notes, 4000);
  if ("checklist" in b)
    it.checklist = (Array.isArray(b.checklist) ? b.checklist : [])
      .map((c: { id?: unknown; text?: unknown; done?: unknown }) => ({ id: str(c?.id, 24) || id("chk"), text: str(c?.text, 160), done: !!c?.done }))
      .filter((c) => c.text)
      .slice(0, 30);
  if ("draftUrl" in b) it.draftUrl = link(b.draftUrl) || undefined;
  if ("postUrl" in b) it.postUrl = link(b.postUrl) || undefined;
  if ("views" in b) it.views = b.views === null || b.views === "" || b.views === undefined ? undefined : clamp(int(b.views), 0, 2_000_000_000);
  if ("crmStage" in b) it.crmStage = typeof b.crmStage === "string" && b.crmStage in CRM_STAGES ? (b.crmStage as CrmStage) : undefined;
  if ("scriptData" in b) {
    it.scriptData = b.scriptData && typeof b.scriptData === "object" ? (b.scriptData as ScriptData) : undefined;
    if (it.scriptData && JSON.stringify(it.scriptData).length > MAX_SCRIPT_CHARS) throw bad("สคริปต์นี้ยาวเกินไป");
  }
  if ("gmv" in b) it.gmv = b.gmv === null || b.gmv === "" || b.gmv === undefined ? undefined : clamp(int(b.gmv), 0, 2_000_000_000);
  // nothing is assumed: empty means "not set", and no tax is counted
  if ("whtPct" in b) it.whtPct = b.whtPct === null || b.whtPct === "" || b.whtPct === undefined ? undefined : clamp(int(b.whtPct), 0, 15);
  if ("taxDocUrl" in b) {
    const doc = str(b.taxDocUrl, 800);
    const p = doc ? blobPathname(doc) : null;
    // the signed link the app was given points at the same file: nothing to change
    if (!doc) it.taxDocUrl = undefined;
    else if (p !== (it.taxDocUrl ? blobPathname(it.taxDocUrl) : "")) {
      if (u.plan !== "pro") throw new HttpError(402, "เก็บเอกสารภาษีได้ในแพ็กเกจ Pro", "plan");
      if (!p?.startsWith(`${blobPath("docs", u.id)}/`)) throw bad("แนบไฟล์ผ่าน Edity ก่อน");
      it.taxDocUrl = doc;
    }
  }
  if ("taxYear" in b) {
    // people write the Buddhist year on tax papers
    const y = int(b.taxYear);
    it.taxYear = y ? clamp(y > 2400 ? y - 543 : y, 2020, 2100) : undefined;
  }
  if ("invoiceNo" in b) it.invoiceNo = str(b.invoiceNo, 60) || undefined;
  if ("postedAt" in b) it.postedAt = typeof b.postedAt === "string" && !Number.isNaN(Date.parse(b.postedAt)) ? b.postedAt : undefined;
  if ("clientContact" in b) it.clientContact = str(b.clientContact, 120);
  if ("clientTaxId" in b) it.clientTaxId = str(b.clientTaxId, 30);
  if ("clientAddress" in b) it.clientAddress = str(b.clientAddress, 300);
  if (it.status === "posted" && !it.postedAt) it.postedAt = now();
  // money needs a state: an amount with "none" would never show up in the income sums
  if (it.amount > 0 && it.pay === "none") it.pay = "waiting";
  // the creator's own clip earns nothing by itself: money is tracked on jobs and income only, so
  // an item changed back to "content" drops the amount it carried and no sum counts it
  if (it.kind === "content") it.amount = 0;
  if (it.amount === 0 && it.kind !== "income") it.pay = "none";
  if (it.pay !== "paid") it.paidAt = undefined;
  else it.paidAt ??= now();
  // done or paid with no day given: it belongs to the day it happened, so the month's sums include it
  const happened = it.pay === "paid" ? it.paidAt : it.status === "posted" ? it.postedAt : undefined;
  if (!it.date && happened && !("date" in b)) it.date = thaiDay(new Date(happened).toISOString());
  it.updatedAt = now();
}

/** tax papers are private: they open through links that expire */
const plannerOut = ({ userId, ...it }: PlannerRow): PlannerItem => ({ ...it, ...(it.taxDocUrl ? { taxDocUrl: viewableUrl(it.taxDocUrl, blobPath("docs", userId)) } : {}) });
const videoOut = ({ userId: _u, projectJson, ...v }: VideoRow): CreatorVideo => ({ ...v, ...(projectJson ? { hasProject: true } : {}) });
/** every column of a clip except its project, for lists */
const videoList = (q: Q) => q`${q(VIDEOS.cols.map(([, col]) => col).filter((col) => col !== "project_json"))}, (project_json is not null) as has_project`;
const gb = (bytes: number) => `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB`;

/** what the account keeps beside its clips */
const TAX_FIELDS = { fullName: 120, taxId: 20, address: 300, promptPayId: 30, bankName: 60, bankAccount: 40 } as const;

/** transferred in that year, Thai time */
const paidIn = (year: number) => sql`extract(year from paid_at at time zone 'Asia/Bangkok') = ${year}`;

/** what Edity owes or has paid this person, newest first */
async function payoutsOf(userId: string, year: number | undefined, ask: Asked = {}): Promise<Paged<Payout>> {
  const { rows, ...more } = await page(ask, {
    name: "payouts",
    max: 100,
    select: sql`*`,
    from: sql`payouts`,
    where: sql`user_id = ${userId} ${year ? sql`and (status = 'pending' or (status = 'paid' and ${paidIn(year)}))` : sql``}`,
    order: [
      { by: sql`created_at`, type: "time", desc: true },
      { by: sql`id`, type: "text" },
    ],
  });
  return { items: fromRows(PAYOUTS, rows).map(({ userId: _u, ...p }) => p), ...more };
}

/** the jobs this person is doing or did for others, on the planner's calendar, newest first */
async function plannerOrders(userId: string, ask: Asked = {}): Promise<Paged<PlannerOrder>> {
  const { rows, ...more } = await page(ask, {
    name: "planner.orders",
    max: 200,
    select: sql`o.id, o.title, o.buyer_name, o.status, o.created_at, o.due_at, o.days, o.price, o.creator_fee, o.editable_handoff`,
    from: sql`orders o join creators cr on cr.id = o.creator_id`,
    where: sql`cr.user_id = ${userId} and o.status not in ('awaiting_payment', 'cancelled', 'refunded')`,
    order: [
      { by: sql`o.created_at`, type: "time", desc: true },
      { by: sql`o.id`, type: "text" },
    ],
  });
  const items = rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    brand: r.buyer_name as string,
    status: r.status as PlannerOrder["status"],
    date: thaiDay(r.due_at ? new Date(r.due_at as string).toISOString() : new Date(new Date(r.created_at as string).getTime() + Number(r.days) * DAY).toISOString()),
    net: creatorNet({ price: Number(r.price), creatorFee: Number(r.creator_fee), editableHandoff: !!r.editable_handoff }),
    paid: r.status === "completed",
  }));
  return { items, ...more };
}

export const hub = new Hono<Env>()
  /* ---- overview ---- */
  .get("/overview", async (c) => {
    try {
      const u = requireUser(c);
      const cr = await byKey(sql, CREATORS, u.creatorId);
      const out: HubOverview = {
        profile: cr ? { status: cr.status ?? "draft", missing: missingFor(cr), handle: cr.handle } : { status: "none", missing: ["name", "bio", "categories", "platforms"] },
        services: { published: 0, draft: 0 },
        proposalsWaiting: 0,
        ordersActive: 0,
        ordersToDo: 0,
        jobsForMe: 0,
        invitesNew: 0,
        inquiriesNew: 0,
        overduePayments: 0,
      };
      const [late] = await sql`
        select count(*)::int as n from planner_items
        where user_id = ${u.id} and pay = 'waiting' and amount > 0 and status = 'posted'
          and coalesce(to_char(posted_at, 'YYYY-MM-DD'), date, to_char(updated_at, 'YYYY-MM-DD')) <= to_char(now() - interval '15 days', 'YYYY-MM-DD')`;
      out.overduePayments = late.n;
      if (cr) {
        const [s] = await sql`
          select count(*) filter (where status = 'published')::int as published, count(*) filter (where status <> 'published')::int as draft
          from services where creator_id = ${cr.id} and removed_at is null`;
        out.services = { published: s.published, draft: s.draft };
        const [p] = await sql`
          select count(*)::int as n from proposals p join jobs j on j.id = p.job_id
          where p.creator_id = ${cr.id} and p.status = 'sent' and ${hiring()} and ${unblocked(u, sql`j.owner_id`)}`;
        out.proposalsWaiting = p.n;
        const [o] = await sql`
          select count(*) filter (where status in ('in_progress', 'draft_submitted', 'revision_requested', 'draft_approved', 'posted'))::int as active,
                 count(*) filter (where status in ('in_progress', 'revision_requested', 'draft_approved'))::int as todo
          from orders where creator_id = ${cr.id}`;
        const [w] = await sql`
          select (select count(*)::int from campaign_members m join campaigns cp on cp.id = m.campaign_id where m.creator_id = ${cr.id} and m.status = 'invited' and cp.status <> 'completed' and not ${postRemoved()} and ${unblocked(u, sql`cp.employer_user_id`)}) as invites,
                 (select count(*)::int from media_inquiries where creator_id = ${cr.id} and status = 'new') as inquiries`;
        out.invitesNew = w.invites;
        out.inquiriesNew = w.inquiries;
        out.ordersActive = o.active;
        out.ordersToDo = o.todo;
        if (cr.categories.length) {
          const [j] = await sql`select count(*)::int as n from jobs j where ${hiring()} and owner_id <> ${u.id} and category in ${sql(cr.categories)} and ${unblocked(u, sql`owner_id`)}`;
          out.jobsForMe = j.n;
        }
      }
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- profile ---- */
  .get("/profile", async (c) => {
    try {
      const u = requireUser(c);
      return c.json(await profileOut(sql, await byKey(sql, CREATORS, u.creatorId)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * Saves the fields that are present. `publish: true` asks to make the profile visible to
   * employers (refused while required fields are missing); `publish: false` hides it again.
   */
  .put("/profile", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<CreatorProfile> & { contact?: Partial<CreatorContact>; publish?: boolean };
      const out = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        if (b.name !== undefined) {
          const name = str(b.name, 60);
          if (name.length < 2) throw bad("ใส่ชื่อที่ใช้ในวงการ อย่างน้อย 2 ตัวอักษร");
          cr.name = name;
        }
        if (b.handle !== undefined) {
          const handle = handleFrom(b.handle);
          const wrong = await handleProblem(q, handle, cr.id);
          if (wrong) throw bad(wrong);
          cr.handle = handle;
        }
        if (b.tagline !== undefined) cr.tagline = str(b.tagline, 80);
        if (b.bio !== undefined) cr.bio = str(b.bio, 600);
        if (b.city !== undefined) cr.city = str(b.city, 60);
        if (b.avatar !== undefined) cr.avatar = picture(b.avatar, user) || undefined;
        if (b.categories !== undefined) cr.categories = pick(b.categories, MARKET_CATEGORIES, 4);
        if (b.styles !== undefined) cr.styles = pick(b.styles, CONTENT_STYLES, 4);
        if (b.dealTypes !== undefined) cr.dealTypes = pick(b.dealTypes, DEAL_TYPES, 4);
        if (b.rateFrom !== undefined) cr.rateFrom = clamp(int(b.rateFrom), 0, 10_000_000);
        if (b.availability !== undefined && ["open", "limited", "closed"].includes(b.availability)) cr.availability = b.availability;
        if (b.platforms !== undefined) {
          const seen = new Set<string>();
          cr.platforms = (Array.isArray(b.platforms) ? b.platforms : [])
            .filter((p): p is PlatformStat => !!p && typeof p.platform === "string" && p.platform in PLATFORMS && !seen.has(p.platform) && !!seen.add(p.platform))
            .slice(0, 7)
            .map((p) => {
              const url = link(p.url, 200);
              return { platform: p.platform, followers: clamp(int(p.followers), 0, 500_000_000), avgViews: clamp(int(p.avgViews), 0, 2_000_000_000), ...(url ? { url } : {}) };
            });
        }
        if (b.audience !== undefined) {
          const a = b.audience ?? {};
          const pct = a.femalePct === undefined || a.femalePct === null || (a.femalePct as unknown) === "" ? undefined : clamp(int(a.femalePct), 0, 100);
          const ages = pick<AgeGroup>(a.ages, AGE_GROUPS, AGE_GROUPS.length);
          const note = str(a.note, 160);
          cr.audience = { ...(pct !== undefined ? { femalePct: pct } : {}), ...(ages.length ? { ages } : {}), ...(note ? { note } : {}) };
        }
        const missing = missingFor(cr);
        if (b.publish === true) {
          if (missing.length) throw new HttpError(400, "ยังเปิดโปรไฟล์ไม่ได้ กรอกข้อมูลที่จำเป็นให้ครบก่อน", "incomplete");
          cr.status = "published";
        } else if (b.publish === false) cr.status = "draft";
        // a published profile that loses a required field goes back to draft instead of showing half-empty
        else if (cr.status === "published" && missing.length) cr.status = "draft";
        await save(q, CREATORS, cr);
        if (b.contact) {
          const contact: CreatorContact = { line: str(b.contact.line, 60), phone: str(b.contact.phone, 20), email: str(b.contact.email, 120) };
          await q`update creators set contact = ${q.json({ ...contact })}, updated_at = now() where id = ${cr.id}`;
        } else await q`update creators set updated_at = now() where id = ${cr.id}`;
        return profileOut(q, cr);
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** while typing: may this link name be used? The save checks again */
  .get("/handle", async (c) => {
    try {
      const u = requireUser(c);
      const message = await handleProblem(sql, handleFrom(c.req.query("value")), u.creatorId);
      c.header("cache-control", "no-store");
      return c.json({ ok: !message, ...(message ? { message } : {}) } satisfies HandleCheck);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- portfolio ---- */
  .put("/portfolio", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as { items?: Partial<PortfolioItem>[] };
      const out = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        const list = (Array.isArray(b.items) ? b.items : []).slice(0, MAX_PORTFOLIO);
        const wanted = list.map((i) => str(i.videoUrl, 600)).filter(Boolean);
        const library = wanted.length ? fromRows(VIDEOS, await q`select * from creator_videos where user_id = ${user.id} and url in ${q(wanted)}`) : [];
        cr.portfolio = list.map((i) => {
          const title = str(i.title, 80);
          if (!title) throw bad("ใส่ชื่อผลงานทุกชิ้น");
          const video = i.videoUrl ? library.find((v) => v.url === i.videoUrl) : undefined;
          if (i.videoUrl && !video) throw bad("คลิปนี้ไม่อยู่ในคลังวิดีโอของคุณ");
          const url = link(i.url);
          const brand = str(i.brand, 60);
          return {
            id: str(i.id, 40) || id("pf"),
            title,
            platform: typeof i.platform === "string" && i.platform in PLATFORMS ? (i.platform as Platform) : "tiktok",
            views: clamp(int(i.views), 0, 2_000_000_000),
            thumb: picture(i.thumb, user) || video?.thumb || "",
            ...(url ? { url } : {}),
            ...(video ? { videoUrl: video.url } : {}),
            ...(brand ? { brand } : {}),
          };
        });
        await save(q, CREATORS, cr);
        return profileOut(q, cr);
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- services ---- */
  .get("/services", async (c) => {
    try {
      const u = requireUser(c);
      const rows = u.creatorId ? await sql`select * from services where creator_id = ${u.creatorId} order by created_at desc, id` : [];
      return c.json({ items: fromRows(SERVICES, rows) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/services", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<Service> & { publish?: boolean };
      const s = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        const [{ n }] = await q`select count(*)::int as n from services where creator_id = ${cr.id}`;
        if (n >= MAX_SERVICES) throw bad(`ลงบริการได้ไม่เกิน ${MAX_SERVICES} รายการ`);
        const base: Service = {
          id: id("svc"),
          creatorId: cr.id,
          title: "",
          category: cr.categories[0] ?? "beauty",
          platforms: cr.platforms.map((p) => p.platform).slice(0, 1),
          cover: "",
          description: "",
          packages: [],
          faq: [],
          rating: 0,
          reviewCount: 0,
          orders: 0,
          createdAt: now(),
          status: "draft",
        };
        const s = serviceFrom({ ...b, packages: b.packages ?? [] }, user, base);
        // a service is listed only under a profile employers can open
        s.status = b.publish && cr.status === "published" ? "published" : "draft";
        return insert(q, SERVICES, s);
      });
      return c.json({ service: s });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/services/:id", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<Service> & { publish?: boolean };
      const s = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, false);
        const cur = await byKey(q, SERVICES, c.req.param("id"), true);
        if (!cur || !creator || cur.creatorId !== creator.id) throw notFound("บริการ");
        if (cur.removedAt) throw removedService();
        const s = serviceFrom(b, user, cur);
        if (b.publish === true) {
          if (creator.status !== "published") throw new HttpError(400, "เปิดโปรไฟล์ก่อน แล้วค่อยเปิดขายบริการ", "profile");
          s.status = "published";
        } else if (b.status === "paused" || b.status === "draft") s.status = b.status;
        return save(q, SERVICES, s);
      });
      return c.json({ service: s });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/services/:id", async (c) => {
    try {
      const me = requireUser(c);
      await tx(async (q) => {
        const cur = await byKey(q, SERVICES, c.req.param("id"), true);
        if (!cur || !me.creatorId || cur.creatorId !== me.creatorId) throw notFound("บริการ");
        const [o] = await q`select 1 from orders where service_id = ${cur.id} limit 1`;
        // orders and reviews point at the service: keep the row, take it off the shelf
        if (o) throw bad("บริการนี้มีออเดอร์แล้ว ลบไม่ได้ ใช้ปิดการขายแทน");
        await remove(q, SERVICES, cur.id);
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- video library ---- */
  .get("/videos", async (c) => {
    try {
      const u = requireUser(c);
      const family = str(c.req.query("family"), 60);
      const { rows, ...more } = await page(asked(c), {
        name: "videos",
        max: MAX_VIDEOS,
        select: videoList(sql),
        from: sql`creator_videos`,
        // `project=1`: only clips that still have the project they were made from
        // `family=<id>`: that clip and the versions made from it
        where: sql`user_id = ${u.id} ${c.req.query("project") === "1" ? sql`and project_json is not null` : sql``}
          ${family ? sql`and (id = ${family} or parent_video_id = ${family})` : sql``}`,
        order: [
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
      });
      return c.json({ items: rows.map((r) => ({ ...videoOut(fromRow(VIDEOS, r)), ...(r.has_project ? { hasProject: true } : {}) })), ...more });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** one clip, with the project it was made from */
  .get("/videos/:id", async (c) => {
    try {
      const u = requireUser(c);
      const v = await byKey(sql, VIDEOS, c.req.param("id"));
      if (!v || v.userId !== u.id) throw notFound("คลิป");
      return c.json({ video: { ...videoOut(v), ...(v.projectJson ? { projectJson: v.projectJson } : {}) } });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** records a clip the browser has just uploaded to `${prefix}/videos/<user id>/` */
  .post("/videos", async (c) => {
    try {
      const u = requireUser(c);
      const info = planOf(u);
      const b = (await c.req.json()) as Partial<CreatorVideo>;
      const folder = blobPath("videos", u.id);
      const url = servedUrl(str(b.url, 600), folder);
      if (!url) throw bad("ไฟล์นี้ไม่ได้อัปโหลดผ่าน Edity");
      const meta = await statBlob(str(b.url, 600));
      if (!meta) throw notFound("ไฟล์ที่อัปโหลด");
      if (!/^video\//.test(meta.contentType)) {
        await deleteBlob(url, folder);
        throw bad("ไฟล์นี้ไม่ใช่วิดีโอ");
      }
      const maxClips = info.maxVideos ?? MAX_VIDEOS;
      const project = b.projectJson ?? undefined;
      if (project !== undefined) {
        if (typeof project !== "object" || Array.isArray(project)) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
        if (Buffer.byteLength(JSON.stringify(project), "utf8") > MAX_PROJECT_BYTES)
          return c.json({ error: "โปรเจกต์ใหญ่เกิน 3.5 MB ลดจำนวนคลิปหรือแยกเป็นสองโปรเจกต์ก่อนบันทึก", projectSaved: false }, 413);
      }
      const row = await tx(async (q) => {
        // one upload at a time per account, so two tabs cannot both slip under the limit
        await q`select 1 from users where id = ${u.id} for update`;
        const [dup] = await q`select 1 from creator_videos where user_id = ${u.id} and url = ${url}`;
        if (dup) throw bad("คลิปนี้อยู่ในคลังแล้ว");
        const t = await storageUsed(u.id, q);
        if (t.videos >= maxClips) return "count" as const;
        if (t.usedBytes + meta.size > info.storageBytes || meta.size > info.maxVideoBytes) return "full" as const;
        const thumb = b.thumb ? servedUrl(str(b.thumb, 600), blobPath("images", u.id)) : null;
        const v: VideoRow = {
          id: id("vid"),
          userId: u.id,
          title: str(b.title, 100) || "คลิปไม่มีชื่อ",
          url,
          ...(thumb ? { thumb } : {}),
          bytes: meta.size,
          duration: clamp(Number(b.duration) || 0, 0, 36_000),
          width: clamp(int(b.width), 0, 16_384),
          height: clamp(int(b.height), 0, 16_384),
          source: b.source === "edity" ? "edity" : "upload",
          ...(project ? { projectJson: project } : {}),
          aspectRatio: str(b.aspectRatio, 16) || "9:16",
          ...(b.parentVideoId ? { parentVideoId: str(b.parentVideoId, 60) } : {}),
          variantLabel: str(b.variantLabel, 80),
          createdAt: now(),
        };
        return insert(q, VIDEOS, v);
      });
      if (row === "count" || row === "full") {
        await deleteBlob(url, folder);
        throw new HttpError(
          413,
          row === "full"
            ? `พื้นที่คลังวิดีโอ ${gb(info.storageBytes)} ไม่พอสำหรับคลิปนี้ ลบคลิปที่ไม่ใช้ก่อน`
            : `คลังวิดีโอเก็บได้ ${maxClips} คลิป และตอนนี้เต็มแล้ว ลบคลิปที่ไม่ใช้ก่อน`,
          u.plan === "free" ? "plan" : "storage",
        );
      }
      // the clip is in, its project was too large to keep: the caller says so instead of promising "open to edit"
      return c.json({ video: videoOut(row) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/videos/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { title?: string };
      const title = str(b.title, 100);
      if (!title) throw bad("ใส่ชื่อคลิป");
      const rows = await sql`update creator_videos set title = ${title} where id = ${c.req.param("id")} and user_id = ${u.id} returning *`;
      if (!rows[0]) throw notFound("คลิป");
      return c.json({ video: videoOut(fromRows(VIDEOS, rows)[0]) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/videos/:id", async (c) => {
    try {
      const u = requireUser(c);
      const v = await tx(async (q) => {
        const [room] = await q`select title from review_links where video_id = ${c.req.param("id")} and owner_id = ${u.id} limit 1`;
        if (room) throw bad(`คลิปนี้ใช้อยู่ในลิงก์ตรวจงาน "${String(room.title)}" ลบลิงก์นั้นก่อน`);
        const [pack] = await q`
          select p.title from style_packs p join creator_videos v on v.url in (p.sample_before, p.sample_after)
          where v.id = ${c.req.param("id")} and v.user_id = ${u.id} and p.author_id = ${u.id} limit 1`;
        if (pack) throw bad(`คลิปนี้เป็นตัวอย่างของ Style Pack "${String(pack.title)}" เปลี่ยนตัวอย่างหรือลบแพ็กนั้นก่อน`);
        const rows = await q`delete from creator_videos where id = ${c.req.param("id")} and user_id = ${u.id} returning *`;
        if (!rows[0]) throw notFound("คลิป");
        const v = fromRows(VIDEOS, rows)[0];
        // a portfolio piece that played this clip keeps its title and link, without the clip
        const cr = await byKey(q, CREATORS, u.creatorId, true);
        if (cr?.portfolio.some((p) => p.videoUrl === v.url)) {
          cr.portfolio = cr.portfolio.map(({ videoUrl, ...p }) => (videoUrl === v.url ? p : { ...p, videoUrl }));
          await save(q, CREATORS, cr);
        }
        return v;
      });
      await deleteBlob(v.url, blobPath("videos", u.id));
      await deleteBlob(v.thumb, blobPath("images", u.id));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- plan ---- */
  .get("/plan", async (c) => {
    try {
      const u = requireUser(c);
      if (u.plan === "pro") await grantPlanCredits(u.id);
      c.header("cache-control", "no-store");
      return c.json(await planState(u));
    } catch (e) {
      return toResponse(e);
    }
  })
  /** test mode only (PLANS_SELF_SERVE=1): nothing is charged */
  .post("/plan", async (c) => {
    try {
      const me = requireUser(c);
      if (!SELF_SERVE) throw forbidden("ยังสมัครหรือเปลี่ยนแพ็กเกจเองในเว็บไม่ได้ ติดต่อทีม Edity");
      const b = (await c.req.json()) as { plan?: string };
      if (b.plan !== "pro" && b.plan !== "free") throw bad("ไม่รู้จักแพ็กเกจนี้");
      await switchPlan(me.id, b.plan);
      const granted = b.plan === "pro" ? await grantPlanCredits(me.id) : 0;
      const u = withPlan(await byKey(sql, USERS, me.id))!;
      return c.json({ ...(await planState(u)), creditsAdded: granted, credits: u.credits });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- planner ---- */
  .get("/planner", async (c) => {
    try {
      const u = requireUser(c);
      const items = fromRows(PLANNER, await sql`select * from planner_items where user_id = ${u.id} order by date nulls last, time nulls last, created_at limit ${MAX_PLANNER_ITEMS}`).map(plannerOut);
      const { items: orders, ...ordersPage } = await plannerOrders(u.id);
      c.header("cache-control", "no-store");
      return c.json({ items, orders, ordersPage } satisfies PlannerData);
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/planner/orders", async (c) => {
    try {
      c.header("cache-control", "no-store");
      return c.json(await plannerOrders(requireUser(c).id, asked(c)));
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/planner/items", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Record<string, unknown>;
      const [{ n }] = await sql`select count(*)::int as n from planner_items where user_id = ${u.id}`;
      if (n >= MAX_PLANNER_ITEMS) throw bad("รายการในแพลนเนอร์เต็มแล้ว ลบรายการเก่าที่ไม่ใช้ก่อน");
      const it: PlannerRow = {
        id: id("pln"),
        userId: u.id,
        kind: "content",
        title: "",
        status: "idea",
        platforms: [],
        brand: "",
        amount: 0,
        pay: "none",
        notes: "",
        checklist: [],
        createdAt: now(),
        updatedAt: now(),
      };
      applyPlanner(it, { title: "", ...b }, u);
      // money that came in has nothing left to make
      if (it.kind === "income" && !("status" in b)) it.status = "posted";
      await insert(sql, PLANNER, it);
      return c.json({ item: plannerOut(it) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/planner/items/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Record<string, unknown>;
      const it = await tx(async (q) => {
        const cur = await byKey(q, PLANNER, c.req.param("id"), true);
        if (!cur || cur.userId !== u.id) throw notFound("รายการ");
        applyPlanner(cur, b, u);
        return save(q, PLANNER, cur);
      });
      return c.json({ item: plannerOut(it) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/planner/items/:id", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`delete from planner_items where id = ${c.req.param("id")} and user_id = ${u.id} returning id`;
      if (!rows[0]) throw notFound("รายการ");
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- finance ---- */
  /**
   * One year of income. Money counts in the year it came in (how personal income tax works in
   * Thailand) unless the creator set another tax year on the item. Documents, monthly and
   * per-brand tables are part of Pro; the totals and reminders are for everyone.
   */
  .get("/finance/summary", async (c) => {
    try {
      const u = requireUser(c);
      const isPro = u.plan === "pro";
      const thisYear = Number(thaiDay(now()).slice(0, 4));
      const year = clamp(int(c.req.query("year"), thisYear), 2020, 2100);
      const rows = await sql`select * from planner_items where user_id = ${u.id} and amount > 0 order by created_at desc limit ${MAX_PLANNER_ITEMS}`;
      const all = fromRows(PLANNER, rows).map(plannerOut);
      const dayOf = (it: PlannerItem) => (it.pay === "paid" && it.paidAt ? thaiDay(it.paidAt) : (it.date ?? thaiDay(it.createdAt)));
      const yearOf = (it: PlannerItem) => it.taxYear ?? Number(dayOf(it).slice(0, 4));
      const items = all.filter((it) => yearOf(it) === year).sort((a, b) => dayOf(b).localeCompare(dayOf(a)));

      const sum = { gross: 0, wht: 0, pending: 0, paidN: 0, pendingN: 0 };
      const months = new Map<string, { gross: number; wht: number; net: number }>();
      const brands = new Map<string, { deals: number; total: number; paid: number; waiting: number; lastAt: string; waits: number[] }>();
      for (const it of items) {
        const wht = Math.round((it.amount * (it.whtPct ?? 0)) / 100);
        const day = dayOf(it);
        const b = brands.get(it.brand || "") ?? { deals: 0, total: 0, paid: 0, waiting: 0, lastAt: day, waits: [] };
        b.deals++;
        b.total += it.amount;
        if (day > b.lastAt) b.lastAt = day;
        if (it.pay === "paid") {
          sum.gross += it.amount;
          sum.wht += wht;
          sum.paidN++;
          b.paid += it.amount;
          if (it.postedAt && it.paidAt) b.waits.push(Math.max(0, (Date.parse(it.paidAt) - Date.parse(it.postedAt)) / DAY));
          const key = day.startsWith(String(year)) ? day.slice(0, 7) : `${year}-12`;
          const m = months.get(key) ?? { gross: 0, wht: 0, net: 0 };
          months.set(key, { gross: m.gross + it.amount, wht: m.wht + wht, net: m.net + it.amount - wht });
        } else if (it.pay === "waiting") {
          sum.pending += it.amount;
          sum.pendingN++;
          b.waiting += it.amount;
        }
        brands.set(it.brand || "", b);
      }

      const late = all
        .filter((it) => it.pay === "waiting" && it.status === "posted")
        .map((it) => ({ it, days: Math.floor((Date.now() - Date.parse(it.postedAt ?? (it.date ? `${it.date}T00:00:00+07:00` : it.updatedAt))) / DAY) }));
      const [cr] = u.creatorId ? await sql`select tax_info from creators where id = ${u.creatorId}` : [];
      const tax = (cr?.tax_info ?? {}) as Partial<CreatorTaxInfo>;
      const { items: payouts, ...payoutsPage } = await payoutsOf(u.id, year);
      const [edity] = await sql`select coalesce(sum(net_thb - wht_thb), 0)::int as thb from payouts where user_id = ${u.id} and status = 'paid' and ${paidIn(year)}`;

      const out: FinanceSummary = {
        year,
        years: [...new Set([thisYear, ...all.map(yearOf)])].sort((a, b) => b - a),
        isPro,
        grossThb: sum.gross,
        whtThb: sum.wht,
        netThb: sum.gross - sum.wht,
        pendingThb: sum.pending,
        paidCount: sum.paidN,
        pendingCount: sum.pendingN,
        items,
        overdue15: late.filter((x) => x.days >= 15 && x.days < 30).map((x) => x.it),
        overdue30: late.filter((x) => x.days >= 30).map((x) => x.it),
        byMonth: isPro ? [...months].sort((a, b) => a[0].localeCompare(b[0])).map(([month, v]) => ({ month, ...v })) : [],
        byBrand: isPro
          ? [...brands]
              .sort((a, b) => b[1].total - a[1].total)
              .map(([brand, { waits, ...v }]) => ({ brand, ...v, ...(waits.length ? { avgPayDays: Math.round(waits.reduce((s, n) => s + n, 0) / waits.length) } : {}) }))
          : [],
        taxInfo: { fullName: tax.fullName ?? "", taxId: tax.taxId ?? "", address: tax.address ?? "", promptPayId: tax.promptPayId ?? "", bankName: tax.bankName ?? "", bankAccount: tax.bankAccount ?? "" },
        payouts,
        payoutsPage,
        fromEdityThb: edity.thb,
      };
      c.header("cache-control", "no-store");
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** every payout, newest first: the summary opens with the first page */
  .get("/finance/payouts", async (c) => {
    try {
      c.header("cache-control", "no-store");
      const year = int(c.req.query("year"), 0);
      return c.json(await payoutsOf(requireUser(c).id, year ? clamp(year, 2020, 2100) : undefined, asked(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** name, tax id and where to be paid: printed on documents, and where Edity sends payouts */
  .put("/finance/tax-info", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<CreatorTaxInfo>;
      const info = Object.fromEntries(Object.entries(TAX_FIELDS).map(([k, max]) => [k, str(b[k as keyof CreatorTaxInfo], max)])) as unknown as CreatorTaxInfo;
      if (info.taxId && !/^\d{13}$/.test(info.taxId.replace(/[\s-]/g, ""))) throw bad("เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก");
      if (info.promptPayId && !/^(0\d{9}|\d{13}|\d{15})$/.test(info.promptPayId.replace(/[\s-]/g, ""))) throw bad("พร้อมเพย์ใส่เบอร์มือถือ 10 หลัก หรือเลขประจำตัว 13 หลัก");
      await tx(async (q) => {
        const { creator } = await mine(q, u.id, true);
        await q`update creators set tax_info = ${q.json(info as never)}, updated_at = now() where id = ${creator!.id}`;
      });
      return c.json({ taxInfo: info });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- campaign invitations ---- */
  .get("/invites", async (c) => {
    try {
      const u = requireUser(c);
      const from = sql`campaign_members m join campaigns cp on cp.id = m.campaign_id`;
      // `unhired=1`: without the ones that became an order, which are in the list of orders
      const where = sql`m.creator_id = ${u.creatorId ?? ""} and ${c.req.query("unhired") === "1" ? sql`cp.status <> 'completed' and m.order_id is null` : sql`(cp.status <> 'completed' or m.order_id is not null)`}
        and (m.order_id is not null or (not ${postRemoved()} and ${unblocked(u, sql`cp.employer_user_id`)}))`;
      const [{ rows, ...more }, [n]] = await Promise.all([
        page(asked(c), {
          name: "invites",
          max: 100,
          select: sql`m.*, to_jsonb(cp.*) as campaign_row`,
          from,
          where,
          order: [
            { by: sql`(m.status = 'invited')`, type: "bool", desc: true },
            { by: sql`m.updated_at`, type: "time", desc: true },
            { by: sql`m.id`, type: "text" },
          ],
        }),
        sql`select count(*)::int as waiting from ${from} where ${where} and m.status = 'invited'`,
      ]);
      const items: CampaignInvite[] = rows.map((r) => {
        const m = fromRow(CAMPAIGN_MEMBERS, r);
        const { employerUserId: _e, brief, creatorsWanted: _n, status: _s, jobId: _j, packOrderId, createdAt: _c, ...campaign } = fromRow(CAMPAIGNS, r.campaign_row as Record<string, unknown>);
        return {
          id: m.id,
          status: m.status,
          note: m.note,
          createdAt: m.createdAt,
          ...(m.orderId ? { orderId: m.orderId } : {}),
          ...(m.price ? { price: m.price } : {}),
          fixedPrice: !!packOrderId,
          campaign: { ...campaign, brief, details: briefText(brief, 2000) },
        };
      });
      return c.json({ items, ...more, waiting: n.waiting });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** yes or no to an invitation; a yes may name another price (not for work paid from a pack) */
  .post("/invites/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { accept?: boolean; price?: number; message?: string };
      const m = await tx(async (q) => {
        const m = await byKey(q, CAMPAIGN_MEMBERS, c.req.param("id"), true);
        if (!m || !u.creatorId || m.creatorId !== u.creatorId) throw notFound("คำชวน");
        if (m.orderId) throw bad("งานนี้เริ่มไปแล้ว");
        const camp = (await byKey(q, CAMPAIGNS, m.campaignId))!;
        if ((await areBlocked(q, u.id, camp.employerUserId)) || (await madeFromRemoved(q, camp))) throw notFound("คำชวน");
        if (camp.status === "completed") throw bad("แคมเปญนี้ปิดแล้ว");
        m.status = b.accept ? "applied" : "declined";
        const price = int(b.price);
        m.price = b.accept && !camp.packOrderId && price >= 100 ? clamp(price, 100, 1_000_000) : undefined;
        m.message = str(b.message, 1000);
        m.updatedAt = now();
        // an offer sent on the public post shows the same price as this answer
        if (b.accept && camp.jobId && !camp.packOrderId) await q`update proposals set price = ${m.price ?? camp.budgetPerCreator} where job_id = ${camp.jobId} and creator_id = ${m.creatorId} and status = 'sent'`;
        return save(q, CAMPAIGN_MEMBERS, m);
      });
      return c.json({ status: m.status, ...(m.price ? { price: m.price } : {}) });
    } catch (e) {
      return toResponse(e);
    }
  });

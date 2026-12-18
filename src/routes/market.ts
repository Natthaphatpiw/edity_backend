/**
 * KOL marketplace, modelled on how Fastwork works (services with packages, job board with offers,
 * money held until the buyer approves) and adapted to creator work: the creator submits a draft
 * for approval before posting, then the live post link.
 *
 * The rules of an order (who may press what, fees, deadlines, payouts) are in lib/orders.ts;
 * taking the money is lib/payments.ts. Sample creators (seed data) take no real money: the buyer
 * rehearses the whole flow, the creator's side included, and the app says so.
 *
 *   /deals   a client the creator found outside Edity: the creator writes the deal, the client
 *            accepts it at /deal/<token> and pays here, for FEES.byocPct
 */
import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { contains, sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, DEAL_INVITES, fromRow, fromRows, insert, JOBS, ORDERS, PROPOSALS, REVIEWS, save, SERVICES, TEMPLATES, type CreatorRow, type DealInviteRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { briefObject, hire, joinCampaign, packPrice } from "../lib/campaigns";
import { jobCards, jobImages } from "../lib/jobs";
import { templateOutline } from "../lib/template-view";
import { creatorCard, creatorPublic, isBoosted } from "../lib/creators";
import { employerOf, employerPublic, ensureEmployer } from "../lib/employers";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { asked, limitOf, newest, page, type Asked, type Key } from "../lib/page";
import { act, adDays, canActAs, loadCtx, newOrder, ordersOf, orderView, partyOf, slipInReview, sweepOrders, systemMessage, withOrder, type ActionBody, type Ctx } from "../lib/orders";
import { activeEmployerPlan } from "../lib/plans";
import { areBlocked, chatClosed, closedChat, unblocked } from "../lib/safety";
import { hiring, listed, madeFromRemoved, messageStands, removedPost, removedSource, reviewStands } from "../lib/takedown";
import {
  CAMPAIGN_GOALS,
  CONTENT_STYLES,
  DEAL_TYPES,
  FEES,
  MARKET_CATEGORIES,
  PLATFORMS,
  type CampaignGoal,
  type ContentStyle,
  type CreatorProfile,
  type DealInvite,
  type DealType,
  type JobPost,
  type MarketCategory,
  type OrderAction,
  type OrderParty,
  type Paged,
  type Platform,
  type Proposal,
  type Review,
  type Service,
  type ServiceCard,
  type User,
} from "../shared/api/types";

/* ---------------- services ---------------- */
/** service row + its creator as JSON, so one query builds a card */
const withCreator = (q: Q) => q`select s.*, to_jsonb(c.*) as creator_row from services s join creators c on c.id = s.creator_id`;

function card(row: Record<string, unknown>): ServiceCard {
  const s = fromRow(SERVICES, row);
  const c: CreatorRow = fromRow(CREATORS, row.creator_row as Record<string, unknown>);
  return {
    ...s,
    creator: { id: c.id, handle: c.handle, name: c.name, level: c.level, verified: c.verified, platforms: c.platforms, responseHours: c.responseHours, demo: c.demo, avatar: c.avatar },
    startingPrice: Math.min(...s.packages.map((p) => p.price)),
    ...(isBoosted(c) ? { boosted: true } : {}),
  };
}

/** a draft profile is its owner's alone */
const canSee = (c: CreatorProfile, u: User | null) => (c.status ?? "published") === "published" || (!!c.userId && c.userId === u?.id);

/** a review by someone the viewer blocked, or who blocked them, is hidden from the viewer only; one an admin took down, from all but its writer (alias `r`) */
const reviewVisible = (u: User | null) => sql`${unblocked(u, sql`(select o.buyer_id from orders o where o.id = r.order_id)`)} and ${reviewStands(u)}`;

/** the poster's count of offers, without the ones a block hides from them */
const withoutHidden = (j: JobPost, hidden: number): JobPost => (hidden ? { ...j, proposalCount: Math.max(0, j.proposalCount - hidden) } : j);

/* ---------------- deals brought from outside ---------------- */

/** these two already work together, or met, on Edity: the normal fees apply */
async function metOnEdity(q: Q, buyerId: string, creatorId: string): Promise<boolean> {
  const [r] = await q`
    select exists (select 1 from orders where buyer_id = ${buyerId} and creator_id = ${creatorId} and not is_byoc and status not in ('cancelled', 'awaiting_payment'))
        or exists (select 1 from proposals p join jobs j on j.id = p.job_id where j.owner_id = ${buyerId} and p.creator_id = ${creatorId})
        or exists (select 1 from campaign_members m join campaigns c on c.id = m.campaign_id where c.employer_user_id = ${buyerId} and m.creator_id = ${creatorId}) as met`;
  return !!r?.met;
}

const dealPublic = ({ creatorId: _c, ...d }: DealInviteRow): DealInvite => ({
  ...d,
  status: d.status === "open" && Date.parse(d.expiresAt) < Date.now() ? "cancelled" : d.status,
});

/** reviews of a creator that the viewer may read, newest first */
async function reviewsOf(creatorId: string, u: User | null, ask: Asked = {}): Promise<Paged<Review>> {
  const { rows, ...more } = await page(ask, {
    name: "reviews",
    max: 50,
    select: sql`r.*`,
    from: sql`reviews r`,
    where: sql`r.creator_id = ${creatorId} and ${reviewVisible(u)}`,
    order: [
      { by: sql`r.created_at`, type: "time", desc: true },
      { by: sql`r.id`, type: "text" },
    ],
  });
  return { items: fromRows(REVIEWS, rows), ...more };
}

/** the average of each side of the work over every review the viewer may read, so it does not depend on how many are on screen. One that was taken down counts for nobody, its writer included */
async function reviewScores(creatorId: string, u: User | null): Promise<Review["scores"] | null> {
  const [r] = await sql`
    select count(*)::int as n,
           avg((scores->>'response')::float8)::float8 as response, avg((scores->>'service')::float8)::float8 as service,
           avg((scores->>'skill')::float8)::float8 as skill, avg((scores->>'value')::float8)::float8 as value
    from reviews r where r.creator_id = ${creatorId} and r.removed_at is null and ${reviewVisible(u)}`;
  return r.n ? { response: r.response, service: r.service, skill: r.skill, value: r.value } : null;
}

/** ?messages=40: the order comes with its newest 40 messages instead of all of them */
const chatLimit = (c: Context) => (c.req.query("messages") ? limitOf(c.req.query("messages"), 100) : undefined);

/** proposal with the public bits of its creator */
const proposalWithCreator = (p: Proposal, cr: CreatorProfile | undefined): Proposal =>
  cr
    ? { ...p, creator: { id: cr.id, handle: cr.handle, name: cr.name, level: cr.level, verified: cr.verified, platforms: cr.platforms, rating: cr.rating, reviewCount: cr.reviewCount, completedOrders: cr.completedOrders, tagline: cr.tagline, ...(cr.avatar ? { avatar: cr.avatar } : {}) } }
    : p;

/* ---------------- routes ---------------- */
export const market = new Hono<Env>()
  .get("/meta", (c) => c.json({ categories: MARKET_CATEGORIES, platforms: PLATFORMS, fees: FEES }))

  .get("/services", async (c) => {
    try {
      const q = str(c.req.query("q"), 80);
      const category = c.req.query("category") as MarketCategory | undefined;
      const platform = c.req.query("platform") as Platform | undefined;
      const minF = int(c.req.query("minFollowers"));
      const maxPrice = int(c.req.query("maxPrice"));
      const verified = c.req.query("verified") === "1";
      const sort = c.req.query("sort") || "recommended";
      const startingPrice = sql`coalesce((select min((p->>'price')::int) from jsonb_array_elements(s.packages) p), 0)`;
      const followers = sql`coalesce((select max((p->>'followers')::bigint) from jsonb_array_elements(c.platforms) p), 0)`;
      const orders: Record<string, Key[]> = {
        rating: [
          { by: sql`s.rating`, type: "number", desc: true },
          { by: sql`s.review_count`, type: "number", desc: true },
        ],
        orders: [{ by: sql`s.orders`, type: "number", desc: true }],
        price_asc: [{ by: startingPrice, type: "number" }],
        price_desc: [{ by: startingPrice, type: "number", desc: true }],
        recommended: [
          { by: sql`coalesce(c.boost_until > now(), false)`, type: "bool", desc: true },
          { by: sql`(s.rating * 20 + log(1 + s.orders) * 8 - c.response_hours)::float8`, type: "number", desc: true },
        ],
      };
      const by = Object.hasOwn(orders, sort) ? sort : "recommended";
      const { rows, ...more } = await page(asked(c), {
        name: `services.${by}`,
        max: 300,
        select: sql`s.*, to_jsonb(c.*) as creator_row`,
        from: sql`services s join creators c on c.id = s.creator_id`,
        order: [...orders[by], { by: sql`s.id`, type: "text" }],
        where: sql`${listed()} and c.status = 'published' and ${unblocked(c.get("user"), sql`c.user_id`)}
        ${category && category in MARKET_CATEGORIES ? sql`and (s.category = ${category} or c.categories @> jsonb_build_array(${category}::text))` : sql``}
        ${platform && platform in PLATFORMS ? sql`and s.platforms @> jsonb_build_array(${platform}::text)` : sql``}
        ${minF ? sql`and ${followers} >= ${minF}` : sql``}
        ${maxPrice ? sql`and ${startingPrice} <= ${maxPrice}` : sql``}
        ${verified ? sql`and c.verified` : sql``}
        ${q ? sql`and concat_ws(' ', s.title, s.description, c.name, c.handle) ilike ${contains(q)}` : sql``}`,
      });
      return c.json({ items: rows.map(card), ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/services/:id", async (c) => {
    try {
      const [row] = await sql`${withCreator(sql)} where s.id = ${c.req.param("id")}`;
      if (!row) throw notFound("บริการ");
      const service = card(row);
      const cr = fromRow(CREATORS, row.creator_row as Record<string, unknown>);
      const u = c.get("user");
      const mine = !!cr.userId && cr.userId === u?.id;
      // drafts and paused services open only for their owner (a preview)
      if (!mine && (service.status !== "published" || service.removedAt || !canSee(cr, u) || (await areBlocked(sql, u?.id, cr.userId)))) throw notFound("บริการ");
      const { items: reviews, ...reviewsPage } = await reviewsOf(cr.id, u);
      const scores = await reviewScores(cr.id, u);
      const more = await sql`${withCreator(sql)} where s.creator_id = ${cr.id} and s.id <> ${service.id} and ${listed()} order by s.created_at`;
      const similar = await sql`
        ${withCreator(sql)} where s.category = ${service.category} and s.creator_id <> ${cr.id} and ${listed()} and c.status = 'published'
          and ${unblocked(u, sql`c.user_id`)}
        order by s.created_at limit 4`;
      return c.json({ service, creator: creatorPublic(cr), reviews, reviewsPage, reviewScores: scores, more: more.map(card), similar: similar.map(card), mine });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** creators employers can find: published profiles, filtered and sorted */
  .get("/creators", async (c) => {
    try {
      const u = c.get("user");
      const q = str(c.req.query("q"), 80);
      const category = c.req.query("category") as MarketCategory | undefined;
      const platform = c.req.query("platform") as Platform | undefined;
      const style = c.req.query("style") as ContentStyle | undefined;
      const deal = c.req.query("deal") as DealType | undefined;
      const minF = int(c.req.query("minFollowers"));
      const maxPrice = int(c.req.query("maxPrice"));
      const sort = c.req.query("sort") || "recommended";
      const followers = sql`coalesce((select max((p->>'followers')::bigint) from jsonb_array_elements(c.platforms) p), 0)`;
      // a creator's lowest price: what they stated, else the cheapest package they sell
      const price = sql`coalesce(nullif(c.rate_from, 0), (select min((p->>'price')::int) from services s, jsonb_array_elements(s.packages) p where s.creator_id = c.id and ${listed()}), 0)`;
      const orders: Record<string, Key[]> = {
        followers: [{ by: followers, type: "number", desc: true }],
        rating: [
          { by: sql`c.rating`, type: "number", desc: true },
          { by: sql`c.review_count`, type: "number", desc: true },
        ],
        new: [{ by: sql`c.joined_at`, type: "time", desc: true }],
        // no price stated comes last
        price_asc: [{ by: sql`coalesce(nullif(${price}, 0), 2147483647)`, type: "number" }],
        // promoted profiles (labelled in the app), open for work, then track record; a new profile still gets a turn
        recommended: [
          { by: sql`coalesce(c.boost_until > now(), false)`, type: "bool", desc: true },
          { by: sql`(c.availability <> 'closed')`, type: "bool", desc: true },
          {
            by: sql`(c.rating * 20 + log(1 + c.completed_orders) * 8 + (case when c.completed_orders >= 3 then (c.on_time_pct - 90) * 0.3 else 0 end) + (case when c.verified then 6 else 0 end))::float8`,
            type: "number",
            desc: true,
          },
          { by: sql`c.joined_at`, type: "time", desc: true },
        ],
      };
      const by = Object.hasOwn(orders, sort) ? sort : "recommended";
      const { rows, ...more } = await page(asked(c), {
        name: `creators.${by}`,
        max: 200,
        select: sql`c.*, ${price} as price_from,
          (select count(*)::int from services s where s.creator_id = c.id and ${listed()}) as service_count,
          ${u ? sql`exists (select 1 from saved_creators sc where sc.user_id = ${u.id} and sc.creator_id = c.id)` : sql`false`} as saved`,
        from: sql`creators c`,
        order: [...orders[by], { by: sql`c.id`, type: "text" }],
        where: sql`c.status = 'published' and ${unblocked(u, sql`c.user_id`)}
        ${category && category in MARKET_CATEGORIES ? sql`and c.categories @> jsonb_build_array(${category}::text)` : sql``}
        ${platform && platform in PLATFORMS ? sql`and exists (select 1 from jsonb_array_elements(c.platforms) p where p->>'platform' = ${platform})` : sql``}
        ${style && style in CONTENT_STYLES ? sql`and c.styles @> jsonb_build_array(${style}::text)` : sql``}
        ${deal && deal in DEAL_TYPES ? sql`and c.deal_types @> jsonb_build_array(${deal}::text)` : sql``}
        ${minF ? sql`and ${followers} >= ${minF}` : sql``}
        ${maxPrice ? sql`and ${price} between 1 and ${maxPrice}` : sql``}
        ${c.req.query("open") === "1" ? sql`and c.availability <> 'closed'` : sql``}
        ${c.req.query("verified") === "1" ? sql`and c.verified` : sql``}
        ${q ? sql`and concat_ws(' ', c.name, c.handle, c.tagline, c.bio, c.city) ilike ${contains(q)}` : sql``}`,
      });
      const items = rows.map((r) => {
        const cr = fromRow(CREATORS, r);
        return creatorCard({ ...cr, rateFrom: Number(r.price_from ?? 0) }, { serviceCount: Number(r.service_count), ...(u ? { saved: !!r.saved } : {}) });
      });
      return c.json({ items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/creators/:id", async (c) => {
    try {
      const key = c.req.param("id");
      const u = c.get("user");
      const [row] = await sql`select * from creators where id = ${key} or handle = ${key} limit 1`;
      if (!row) throw notFound("ครีเอเตอร์");
      const cr = fromRow(CREATORS, row);
      if (!canSee(cr, u) || (await areBlocked(sql, u?.id, cr.userId))) throw notFound("ครีเอเตอร์");
      const mine = !!cr.userId && cr.userId === u?.id;
      const [sv] = u && !mine ? await sql`select 1 from saved_creators where user_id = ${u.id} and creator_id = ${cr.id}` : [];
      const services = await sql`${withCreator(sql)} where s.creator_id = ${cr.id} ${mine ? sql`` : sql`and ${listed()}`} order by s.created_at`;
      const { items: reviews, ...reviewsPage } = await reviewsOf(cr.id, u);
      const authors = cr.userId ? [cr.id, cr.userId] : [cr.id];
      const templates = await sql`select * from templates where status = 'published' and removed_at is null and author_id in ${sql(authors)} order by uses desc`;
      return c.json({
        creator: creatorPublic(cr),
        services: services.map(card),
        reviews,
        reviewsPage,
        templates: fromRows(TEMPLATES, templates).map(templateOutline),
        mine,
        ...(u && !mine ? { saved: !!sv } : {}),
      });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** every review of a creator, newest first: the profile and their services open with the first page */
  .get("/creators/:id/reviews", async (c) => {
    try {
      const key = c.req.param("id");
      const u = c.get("user");
      const [row] = await sql`select * from creators where id = ${key} or handle = ${key} limit 1`;
      const cr = row ? fromRow(CREATORS, row) : undefined;
      if (!cr || !canSee(cr, u) || (await areBlocked(sql, u?.id, cr.userId))) throw notFound("ครีเอเตอร์");
      return c.json(await reviewsOf(cr.id, u, asked(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** a buyer orders a service package */
  .post("/orders", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { serviceId?: string; tier?: string; note?: string; editableHandoff?: boolean; sparkAdsDays?: number };
      const s: Service | undefined = await byKey(sql, SERVICES, b.serviceId);
      if (!s || s.removedAt || (s.status ?? "published") !== "published") throw notFound("บริการ");
      const p = s.packages.find((x) => x.tier === b.tier) ?? s.packages[0];
      const cr = await byKey(sql, CREATORS, s.creatorId);
      if (!cr || (cr.status ?? "published") !== "published") throw notFound("ครีเอเตอร์");
      if (cr.userId === u.id) throw bad("สั่งงานตัวเองไม่ได้");
      const o = await newOrder(sql, {
        buyer: u,
        creator: cr,
        title: s.title,
        packageName: p.name,
        deliverables: p.deliverables,
        price: p.price,
        days: p.days,
        revisions: p.revisions,
        serviceId: s.id,
        note: str(b.note, 1000) || undefined,
        editableHandoff: !!b.editableHandoff,
        sparkAdsDays: int(b.sparkAdsDays, 0),
      });
      return c.json(await orderView({ o, c: cr }, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- deals brought from outside (BYOC) ---- */
  .get("/deals", async (c) => {
    try {
      const u = requireUser(c);
      const { rows, ...more } = await page(asked(c), {
        name: "deals",
        max: 50,
        select: sql`*`,
        from: sql`deal_invites`,
        where: sql`creator_id = ${u.creatorId ?? ""}`,
        order: [
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
      });
      return c.json({ items: fromRows(DEAL_INVITES, rows).map(dealPublic), ...more });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/deals", async (c) => {
    try {
      const u = requireUser(c);
      const cr = await byKey(sql, CREATORS, u.creatorId);
      if (!cr) throw new HttpError(403, "สร้างโปรไฟล์ครีเอเตอร์ใน Creator Hub ก่อน", "profile");
      const b = (await c.req.json()) as Partial<DealInvite>;
      const title = str(b.title, 100);
      if (title.length < 4) throw bad("ใส่ชื่องานอย่างน้อย 4 ตัวอักษร");
      const price = int(b.price);
      if (price < 300 || price > 1_000_000) throw bad("ราคาต้องอยู่ระหว่าง 300 ถึง 1,000,000 บาท");
      if (!(await underDailyLimit(`user:${u.id}`, "deal", 20))) throw new HttpError(429, "สร้างลิงก์ดีลครบจำนวนของวันนี้แล้ว");
      const deliverables = (Array.isArray(b.deliverables) ? b.deliverables : []).map((d) => str(d, 120)).filter(Boolean).slice(0, 8);
      const d = await insert(sql, DEAL_INVITES, {
        id: id("deal"),
        token: randomBytes(12).toString("base64url"),
        creatorId: cr.id,
        title,
        clientName: str(b.clientName, 80),
        price,
        days: Math.min(90, Math.max(1, int(b.days, 7))),
        revisions: Math.min(10, Math.max(0, int(b.revisions, 2))),
        deliverables: deliverables.length ? deliverables : ["คลิปแนวตั้ง 1 คลิป"],
        note: str(b.note, 1000),
        sparkAdsDays: adDays(b.sparkAdsDays),
        editableHandoff: !!b.editableHandoff,
        sendsProduct: !!b.sendsProduct,
        termsText: str(b.termsText, 2000),
        status: "open",
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        createdAt: now(),
      });
      return c.json({ deal: dealPublic(d) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/deals/:id/cancel", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`
        update deal_invites set status = 'cancelled' where id = ${c.req.param("id")} and creator_id = ${u.creatorId ?? ""} and status = 'open' returning *`;
      if (!rows[0]) throw notFound("ดีลที่ยังเปิดอยู่");
      return c.json({ deal: dealPublic(fromRow(DEAL_INVITES, rows[0])) });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** what the client sees at /deal/<token>; anyone with the link may read it */
  .get("/deals/:token", async (c) => {
    try {
      const [row] = await sql`select * from deal_invites where token = ${c.req.param("token")}`;
      if (!row) throw notFound("ดีลนี้");
      const d = fromRow(DEAL_INVITES, row);
      const cr = await byKey(sql, CREATORS, d.creatorId);
      const u = c.get("user");
      if (!cr || (await areBlocked(sql, u?.id, cr.userId))) throw notFound("ดีลนี้");
      const met = u ? await metOnEdity(sql, u.id, cr.id) : false;
      const emp = met ? await employerOf(sql, u!.id) : undefined;
      const pct = met ? (activeEmployerPlan(emp?.plan, emp?.planUntil) !== "free" ? FEES.buyerProPct : FEES.buyerPct) : 0;
      const base = d.price + (d.editableHandoff ? FEES.editableHandoffThb : 0);
      const buyerFee = Math.round((base * pct) / 100);
      const deal = dealPublic(d);
      const mine = !!u && cr.userId === u.id;
      const [o] = u && d.orderId ? await sql`select buyer_id from orders where id = ${d.orderId}` : [];
      const canOpen = mine || (!!o && o.buyer_id === u?.id);
      return c.json({
        deal: { ...deal, creator: creatorCard(cr), ...(canOpen ? {} : { orderId: undefined }) },
        mine,
        buyerFee,
        total: base + buyerFee,
      });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/deals/:token/accept", async (c) => {
    try {
      const u = requireUser(c);
      const ctx = await tx(async (q): Promise<Ctx> => {
        const [row] = await q`select * from deal_invites where token = ${c.req.param("token")} for update`;
        if (!row) throw notFound("ดีลนี้");
        const d = fromRow(DEAL_INVITES, row);
        const cr = await byKey(q, CREATORS, d.creatorId);
        if (!cr) throw notFound("ดีลนี้");
        if (cr.userId === u.id) throw bad("นี่คือดีลของคุณเอง ส่งลิงก์นี้ให้ลูกค้ากดรับ");
        if (d.status === "accepted") {
          const o = await byKey(q, ORDERS, d.orderId);
          if (o?.buyerId === u.id) return { o, c: cr };
          throw bad("ดีลนี้มีคนกดรับไปแล้ว");
        }
        if (dealPublic(d).status !== "open") throw bad("ดีลนี้ปิดแล้ว ขอลิงก์ใหม่จากครีเอเตอร์");
        const o = await newOrder(q, {
          buyer: u,
          creator: cr,
          title: d.title,
          packageName: "ดีลจากลิงก์ของครีเอเตอร์",
          deliverables: d.deliverables,
          price: d.price,
          days: d.days,
          revisions: d.revisions,
          isByoc: !(await metOnEdity(q, u.id, cr.id)),
          editableHandoff: d.editableHandoff,
          sparkAdsDays: d.sparkAdsDays,
          sendsProduct: d.sendsProduct,
          extraTerms: d.termsText,
          creatorAgreed: true,
        });
        if (d.note) systemMessage(o, `ข้อความจากครีเอเตอร์: ${d.note}`);
        await save(q, ORDERS, o);
        d.status = "accepted";
        d.orderId = o.id;
        await save(q, DEAL_INVITES, d);
        return { o, c: cr };
      });
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders", async (c) => {
    try {
      return c.json(await ordersOf(requireUser(c), { ...asked(c), side: c.req.query("side"), state: c.req.query("state"), sort: c.req.query("sort"), chats: c.req.query("chats") }));
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders/:id", async (c) => {
    try {
      const u = requireUser(c);
      const oid = c.req.param("id");
      let ctx = await loadCtx(sql, oid);
      if (!ctx || !partyOf(ctx, u)) throw notFound("ออเดอร์");
      if (ctx.o.autoAt && Date.parse(ctx.o.autoAt) <= Date.now() && (await sweepOrders([oid]))) ctx = (await loadCtx(sql, oid))!;
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** the conversation, backwards from the newest message: `nextCursor` leads to older ones */
  .get("/orders/:id/messages", async (c) => {
    try {
      const u = requireUser(c);
      const ctx = await loadCtx(sql, c.req.param("id"));
      if (!ctx || !partyOf(ctx, u)) throw notFound("ออเดอร์");
      if (await chatClosed(sql, ctx)) throw closedChat();
      const ask = asked(c);
      return c.json(newest("messages", ctx.o.messages, limitOf(ask.limit, 100), ask.cursor, messageStands((who) => canActAs(ctx, u, who))));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/actions", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as ActionBody & { action: OrderAction };
      const { ctx } = await withOrder(c.req.param("id"), u, async (ctx, q) => {
        if (b.action === "cancel" && (await slipInReview(q, ctx.o.id))) throw bad("มีสลิปของงานนี้รอทีม Edity ตรวจอยู่ ยกเลิกได้หลังตรวจเสร็จ");
        // a block stops new deals: an order nobody has paid for does not start. One that is paid goes on
        if (b.action === "pay" && (await chatClosed(q, ctx))) throw new HttpError(403, "ชำระงานนี้ไม่ได้ เพราะติดต่อกับอีกฝ่ายไม่ได้แล้ว ยกเลิกออเดอร์นี้ได้เลย", "blocked");
        if (b.action === "pay" && (await madeFromRemoved(q, ctx.o))) throw removedSource();
        act(ctx, u, b.action, b);
      });
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/messages", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { text?: string; as?: "creator" };
      let text = str(b.text, 1000);
      if (!text) throw bad("พิมพ์ข้อความก่อน");
      const { ctx } = await withOrder(c.req.param("id"), u, async (ctx, q) => {
        const { o } = ctx;
        if (await chatClosed(q, ctx)) throw closedChat();
        // like Fastwork: no phone/LINE before payment
        if (!o.contactUnlocked && /(\b0\d{8,9}\b|line\s*(id)?\s*[:：]|@\w{3,}\.?\w*\s*line)/i.test(text)) {
          text = text.replace(/\b0\d{8,9}\b/g, "[ซ่อนเบอร์]");
          o.messages.push({ id: id("msg"), at: now(), from: "system", text: "แลกช่องทางติดต่อได้หลังชำระเงิน เพื่อให้เงินของทั้งสองฝ่ายได้รับความคุ้มครอง" });
        }
        const from: OrderParty = b.as === "creator" && canActAs(ctx, u, "creator") ? "creator" : (partyOf(ctx, u) ?? "buyer");
        o.messages.push({ id: id("msg"), at: now(), from, text });
      });
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/review", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { scores?: { response: number; service: number; skill: number; value: number }; text?: string };
      const { ctx } = await withOrder(
        c.req.param("id"),
        u,
        async ({ o }, q) => {
          if (o.status !== "completed") throw bad("รีวิวได้หลังงานเสร็จ");
          if (o.review) throw bad("รีวิวแล้ว แก้ไขรีวิวไม่ได้");
          const clamp = (n: number) => Math.max(1, Math.min(5, Math.round(Number(n) || 5)));
          const scores = { response: clamp(b.scores?.response ?? 5), service: clamp(b.scores?.service ?? 5), skill: clamp(b.scores?.skill ?? 5), value: clamp(b.scores?.value ?? 5) };
          const rating = Math.round(((scores.response + scores.service + scores.skill + scores.value) / 4) * 10) / 10;
          const text = str(b.text, 800);
          o.review = { rating, text, at: now() };
          await insert(q, REVIEWS, { id: id("rev"), orderId: o.id, serviceId: o.serviceId, creatorId: o.creatorId, buyerName: u.name, rating, scores, text, at: now() });
          // running average, rounded to one decimal like the seed data
          await q`
            update creators
            set rating = round(((rating * review_count + ${rating}) / (review_count + 1))::numeric, 1)::float8, review_count = review_count + 1
            where id = ${o.creatorId}`;
          if (o.serviceId)
            await q`
              update services
              set rating = round(((rating * review_count + ${rating}) / (review_count + 1))::numeric, 1)::float8, review_count = review_count + 1
              where id = ${o.serviceId}`;
        },
        { buyerOnly: true },
      );
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- job board ---- */
  .get("/jobs", async (c) => {
    try {
      const q = str(c.req.query("q"), 80);
      const category = c.req.query("category") as MarketCategory | undefined;
      const platform = c.req.query("platform") as Platform | undefined;
      const { rows, ...more } = await page(asked(c), {
        name: "jobs",
        max: 300,
        select: sql`*`,
        from: sql`jobs j`,
        order: [
          { by: sql`coalesce(featured_until > now(), false)`, type: "bool", desc: true },
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
        where: sql`${hiring()} and ${unblocked(c.get("user"), sql`owner_id`)}
        ${category && category in MARKET_CATEGORIES ? sql`and category = ${category}` : sql``}
        ${platform && platform in PLATFORMS ? sql`and platforms @> jsonb_build_array(${platform}::text)` : sql``}
        ${q ? sql`and concat_ws(' ', title, body, brand_name) ilike ${contains(q)}` : sql``}`,
      });
      return c.json({ items: await jobCards(sql, fromRows(JOBS, rows), c.get("user")), ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/jobs/mine", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`
        select j.*, (select count(*)::int from proposals p join creators c on c.id = p.creator_id where p.job_id = j.id and not ${unblocked(u, sql`c.user_id`)}) as hidden
        from jobs j where owner_id = ${u.id} order by created_at desc`;
      const posted = (await jobCards(sql, fromRows(JOBS, rows), u)).map((j, i) => withoutHidden(j, Number(rows[i].hidden)));
      const offered = u.creatorId
        ? (
            await sql`
              select p.*, to_jsonb(j.*) as job_row
              from proposals p join jobs j on j.id = p.job_id
              where p.creator_id = ${u.creatorId} and j.removed_at is null and ${unblocked(u, sql`j.owner_id`)}
              order by p.created_at desc`
          ).map((r) => ({ ...fromRow(PROPOSALS, r), job: fromRow(JOBS, r.job_row as Record<string, unknown>) }))
        : [];
      return c.json({ posted, offered });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/jobs/:id", async (c) => {
    try {
      const u = c.get("user");
      const j = await byKey(sql, JOBS, c.req.param("id"));
      if (!j) throw notFound("ประกาศงาน");
      const isOwner = u?.id === j.ownerId;
      if (!isOwner && (j.removedAt || (await areBlocked(sql, u?.id, j.ownerId)))) throw notFound("ประกาศงาน");
      // like Fastwork: only the poster sees offers and prices; a creator sees their own
      const rows =
        isOwner || u?.creatorId
          ? await sql`
              select p.*, to_jsonb(c.*) as creator_row, ${unblocked(u, sql`c.user_id`)} as shown
              from proposals p left join creators c on c.id = p.creator_id
              where p.job_id = ${j.id}
              ${isOwner ? sql`` : sql`and p.creator_id = ${u!.creatorId!}`}
              order by p.created_at, p.id`
          : [];
      const shown = rows.filter((r) => r.shown);
      const proposals = shown.map((r) =>
        proposalWithCreator(fromRow(PROPOSALS, r), r.creator_row ? fromRow(CREATORS, r.creator_row as Record<string, unknown>) : undefined),
      );
      const emp = await employerOf(sql, j.ownerId);
      const fixed = await packPrice(sql, j.campaignId);
      return c.json({ job: { ...withoutHidden((await jobCards(sql, [j], u))[0], rows.length - shown.length), ...(fixed ? { fixedPrice: fixed } : {}) }, isOwner, proposals, ...(emp ? { employer: await employerPublic(sql, emp) } : {}) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/jobs", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<JobPost>;
      const title = str(b.title, 100);
      if (title.length < 8) throw bad("หัวข้องานสั้นเกินไป (อย่างน้อย 8 ตัวอักษร)");
      const body = str(b.body, 1500);
      if (body.length < 20) throw bad("รายละเอียดงานอย่างน้อย 20 ตัวอักษร");
      const budgetMin = Math.max(0, int(b.budgetMin));
      const budgetMax = Math.max(budgetMin, int(b.budgetMax, budgetMin));
      const platforms = (b.platforms ?? []).filter((p): p is Platform => p in PLATFORMS).slice(0, 4);
      const referenceUrl = str(b.referenceUrl, 300);
      const images = jobImages(b.images, u.id);
      const j = await tx(async (q) => {
        // a first post also starts the employer profile; later posts go out under its name
        const emp = await ensureEmployer(q, u, str(b.brandName, 60));
        const j: JobPost = {
          id: id("job"),
          ownerId: u.id,
          brandName: emp.name,
          title,
          body,
          category: b.category && b.category in MARKET_CATEGORIES ? b.category : "beauty",
          platforms: platforms.length ? platforms : ["tiktok"],
          budgetMin,
          budgetMax,
          deliverables: (b.deliverables ?? []).map((d) => str(d, 120)).filter(Boolean).slice(0, 8),
          followerMin: Math.max(0, int(b.followerMin)),
          due: /^\d{4}-\d{2}-\d{2}$/.test(String(b.due)) ? String(b.due) : new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
          status: "open",
          proposalCount: 0,
          createdAt: now(),
          images,
          dealType: b.dealType && b.dealType in DEAL_TYPES ? b.dealType : "paid",
          ...(/^https?:\/\/[^\s<>"']+$/i.test(referenceUrl) ? { referenceUrl } : {}),
          creatorsWanted: Math.min(50, Math.max(1, int(b.creatorsWanted, 1))),
          usageRights: str(b.usageRights, 120),
          sendsProduct: !!b.sendsProduct,
          goal: b.goal && b.goal in CAMPAIGN_GOALS ? (b.goal as CampaignGoal) : "organic",
          smartBrief: briefObject(b.smartBrief),
          evergreen: !!b.evergreen,
          threeHooks: !!b.threeHooks,
          sparkAdsDays: adDays(b.sparkAdsDays),
          editableHandoff: !!b.editableHandoff,
          agreementText: str(b.agreementText, 4000),
        };
        return insert(q, JOBS, j);
      });
      return c.json({ job: (await jobCards(sql, [j], u))[0] });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/jobs/:id/close", async (c) => {
    try {
      const u = requireUser(c);
      const j = await tx(async (q) => {
        const j = await byKey(q, JOBS, c.req.param("id"), true);
        if (!j) throw notFound("ประกาศงาน");
        if (j.ownerId !== u.id) throw forbidden();
        j.status = "closed";
        return save(q, JOBS, j);
      });
      return c.json({ job: j });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** creator sends an offer; the price is visible only to the poster */
  .post("/jobs/:id/proposals", async (c) => {
    try {
      const u = requireUser(c);
      const creatorId = u.creatorId;
      const me = await byKey(sql, CREATORS, creatorId);
      // the poster decides from the profile, so there has to be one they can open
      if (!creatorId || !me || (me.status ?? "published") !== "published")
        throw new HttpError(403, "เปิดโปรไฟล์ครีเอเตอร์ใน Creator Hub ก่อน แล้วค่อยยื่นข้อเสนอ", "profile");
      const b = (await c.req.json()) as { message?: string; price?: number; days?: number };
      const message = str(b.message, 2000);
      const price = int(b.price);
      const p = await tx(async (q) => {
        const j = await byKey(q, JOBS, c.req.param("id"), true);
        if (!j || j.status !== "open" || j.removedAt || (await areBlocked(q, u.id, j.ownerId))) throw notFound("ประกาศงานที่เปิดรับ");
        if (j.ownerId === u.id) throw bad("ยื่นข้อเสนอให้งานของตัวเองไม่ได้");
        const [dup] = await q`select 1 from proposals where job_id = ${j.id} and creator_id = ${creatorId}`;
        if (dup) throw bad("คุณยื่นข้อเสนองานนี้แล้ว");
        const fixed = await packPrice(q, j.campaignId);
        if (fixed && price !== fixed) throw bad(`งานนี้แบรนด์จ่ายล่วงหน้าไว้แล้ว ค่าจ้างคนละ ${fixed.toLocaleString()} บาท ต่อรองราคาไม่ได้`);
        // a product-for-a-post job may have no fee at all
        if (price < 100 && !(j.dealType === "barter" && price === 0)) throw bad("ใส่ราคาที่เสนอ อย่างน้อย 100 บาท");
        const p: Proposal = { id: id("prp"), jobId: j.id, creatorId, message, price, days: Math.min(90, Math.max(1, int(b.days, 7))), status: "sent", createdAt: now() };
        await insert(q, PROPOSALS, p);
        await q`update jobs set proposal_count = proposal_count + 1 where id = ${j.id}`;
        if (j.campaignId) await joinCampaign(q, j.campaignId, creatorId, id("cmem"), { price, message });
        return p;
      });
      return c.json({ proposal: p });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** poster accepts an offer → order awaiting payment */
  .post("/jobs/:id/proposals/:pid/accept", async (c) => {
    try {
      const u = requireUser(c);
      const ctx = await tx(async (q): Promise<Ctx> => {
        const j = await byKey(q, JOBS, c.req.param("id"), true);
        if (!j) throw notFound("ประกาศงาน");
        if (j.ownerId !== u.id) throw forbidden("เฉพาะคนประกาศงานเท่านั้น");
        const [pr] = await q`select * from proposals where id = ${c.req.param("pid")} and job_id = ${j.id} for update`;
        if (!pr) throw notFound("ข้อเสนอ");
        const p = fromRow(PROPOSALS, pr);
        const cr = await byKey(q, CREATORS, p.creatorId);
        if (!cr) throw notFound("ครีเอเตอร์");
        if (p.status === "accepted") {
          const [existing] = await q`select * from orders where proposal_id = ${p.id} limit 1`;
          if (existing) return { o: fromRow(ORDERS, existing), c: cr };
        }
        if (j.removedAt) throw removedPost();
        p.status = "accepted";
        await save(q, PROPOSALS, p);
        if (j.campaignId) {
          const [m] = await q`select id from campaign_members where campaign_id = ${j.campaignId} and creator_id = ${cr.id}`;
          if (m) return hire(q, u, j.campaignId, String(m.id), { id: p.id, days: p.days });
        }
        const o = await newOrder(q, {
          buyer: u,
          creator: cr,
          title: j.title.replace(/^ฉันหา/, "").trim() || j.title,
          packageName: "ข้อเสนอจากประกาศงาน",
          deliverables: j.deliverables,
          price: p.price,
          days: p.days,
          revisions: 2,
          jobId: j.id,
          proposalId: p.id,
          note: `รับข้อเสนอจากประกาศ "${j.title}"`,
          editableHandoff: !!j.editableHandoff,
          sparkAdsDays: j.sparkAdsDays ?? 0,
          sendsProduct: j.sendsProduct,
          needsPost: j.goal !== "ugc_ads",
          extraTerms: j.agreementText,
          creatorAgreed: true,
        });
        return { o, c: cr };
      });
      return c.json(await orderView(ctx, u, chatLimit(c)));
    } catch (e) {
      return toResponse(e);
    }
  });

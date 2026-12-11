/**
 * KOL marketplace, modelled on how Fastwork works (services with packages, job board with
 * offers, money held until the buyer approves) and adapted to creator work: the creator
 * submits a draft for approval BEFORE posting, then submits the live post link.
 *
 * Payments are simulated. With demo creators (seed data, no real owner) the buyer may also
 * play the creator's side so the whole flow can be tried alone; the UI says so.
 *
 * Every order change is one transaction that locks the order row (`select … for update`),
 * so two tabs pressing buttons at once cannot both win.
 */
import { Hono } from "hono";
import { blobPath, viewableUrl } from "../lib/blob";
import { contains, sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, fromRows, insert, JOBS, ORDERS, PROPOSALS, REVIEWS, save, SERVICES, TEMPLATES } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { creatorCard, creatorPublic } from "../lib/creators";
import { employerOf, employerPublic, ensureEmployer } from "../lib/employers";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import {
  CONTENT_STYLES,
  DEAL_TYPES,
  FEES,
  MARKET_CATEGORIES,
  PLATFORMS,
  type ContentStyle,
  type CreatorContact,
  type CreatorProfile,
  type DealType,
  type JobPost,
  type MarketCategory,
  type Order,
  type OrderAction,
  type OrderParty,
  type OrderStatus,
  type Platform,
  type Proposal,
  type Service,
  type ServiceCard,
  type User,
} from "../shared/api/types";

const HOUR = 3_600_000;

/* ---------------- services ---------------- */
/** service row + its creator as JSON, so one query builds a card */
const withCreator = (q: Q) => q`select s.*, to_jsonb(c.*) as creator_row from services s join creators c on c.id = s.creator_id`;

function card(row: Record<string, unknown>): ServiceCard {
  const s = fromRow(SERVICES, row);
  const c = fromRow(CREATORS, row.creator_row as Record<string, unknown>);
  return {
    ...s,
    creator: { id: c.id, handle: c.handle, name: c.name, level: c.level, verified: c.verified, platforms: c.platforms, responseHours: c.responseHours, demo: c.demo, avatar: c.avatar },
    startingPrice: Math.min(...s.packages.map((p) => p.price)),
  };
}

/** a draft profile is its owner's alone */
const canSee = (c: CreatorProfile, u: User | null) => (c.status ?? "published") === "published" || (!!c.userId && c.userId === u?.id);

/* ---------------- orders ---------------- */
/** an order and the creator it belongs to; the creator decides who may act */
type Ctx = { o: Order; c: CreatorProfile | undefined };

function partyOf({ o, c }: Ctx, u: User): OrderParty | null {
  if (o.buyerId === u.id) return "buyer";
  if (c?.userId === u.id) return "creator";
  return null;
}

/** buyer may also act for a demo creator (seed profile without a real owner) */
function canActAs({ o, c }: Ctx, u: User, need: "buyer" | "creator") {
  if (need === "buyer") return o.buyerId === u.id;
  return c?.userId === u.id || (!!c?.demo && !c.userId && o.buyerId === u.id);
}

function push(o: Order, status: OrderStatus, by: OrderParty, note?: string) {
  o.status = status;
  o.events.push({ at: now(), status, by, note });
}

/**
 * Auto-approve the draft / auto-confirm the post when the buyer goes quiet (72h, like
 * Fastwork's 3 days). Returns what changed so the caller can persist it.
 */
function sweep(o: Order): { changed: boolean; completed: boolean } {
  if (!o.autoAt || Date.parse(o.autoAt) > Date.now()) return { changed: false, completed: false };
  if (o.status === "draft_submitted") {
    push(o, "draft_approved", "system", "อนุมัติร่างอัตโนมัติ เพราะไม่มีการตอบกลับภายใน 72 ชั่วโมง");
    o.autoAt = undefined;
    return { changed: true, completed: false };
  }
  if (o.status === "posted") {
    push(o, "completed", "system", "ยืนยันโพสต์อัตโนมัติ ปล่อยเงินให้ครีเอเตอร์");
    o.autoAt = undefined;
    return { changed: true, completed: true };
  }
  return { changed: false, completed: false };
}

/** a finished order counts toward the creator's record and the service's order count */
async function bumpCreator(q: Q, o: Order) {
  const [{ n }] = await q`
    select count(*)::int as n from orders
    where id <> ${o.id} and buyer_id = ${o.buyerId} and creator_id = ${o.creatorId} and status = 'completed'`;
  await q`
    update creators
    set completed_orders = completed_orders + 1, repeat_clients = repeat_clients + ${n === 1 ? 1 : 0}
    where id = ${o.creatorId}`;
  if (o.serviceId) await q`update services set orders = orders + 1 where id = ${o.serviceId}`;
}

async function loadCtx(q: Q, orderId: string, lock = false): Promise<Ctx | undefined> {
  const o = await byKey(q, ORDERS, orderId, lock);
  if (!o) return undefined;
  return { o, c: await byKey(q, CREATORS, o.creatorId) };
}

/** locks the order, applies any due auto-step, then runs `fn`; saves the order afterwards */
async function withOrder<T>(orderId: string, u: User, fn: (ctx: Ctx, q: Q) => T | Promise<T>, opts: { buyerOnly?: boolean } = {}) {
  return tx(async (q) => {
    const ctx = await loadCtx(q, orderId, true);
    if (!ctx || !partyOf(ctx, u) || (opts.buyerOnly && ctx.o.buyerId !== u.id)) throw notFound("ออเดอร์");
    const swept = sweep(ctx.o);
    if (swept.completed) await bumpCreator(q, ctx.o);
    const out = await fn(ctx, q);
    await save(q, ORDERS, ctx.o);
    return { ctx, out };
  });
}

/** catches up orders whose 72h timer ran out (each in its own short transaction) */
async function sweepDue(orders: Order[]) {
  const due = orders.filter((o) => o.autoAt && Date.parse(o.autoAt) <= Date.now());
  for (const d of due)
    await tx(async (q) => {
      const o = await byKey(q, ORDERS, d.id, true);
      if (!o) return;
      const swept = sweep(o);
      if (!swept.changed) return;
      if (swept.completed) await bumpCreator(q, o);
      await save(q, ORDERS, o);
      Object.assign(d, o, { autoAt: o.autoAt });
    });
}

async function orderView(ctx: Ctx, u: User) {
  const { o, c } = ctx;
  // what the creator chose to share with paying buyers (Creator Hub → profile); the buyer sees it once the order is paid
  let reach: Partial<CreatorContact> = {};
  if (o.contactUnlocked && c && o.buyerId === u.id) {
    const [r] = await sql`select contact from creators where id = ${c.id}`;
    reach = (r?.contact ?? {}) as Partial<CreatorContact>;
  }
  // files attached from a private Blob store open through signed links that expire
  const folder = blobPath("orders", o.id);
  const deliveries = o.deliveries.map((d) => ({ ...d, link: viewableUrl(d.link, folder) }));
  return {
    order: { ...o, deliveries },
    party: partyOf(ctx, u),
    actingAsDemoCreator: !!c?.demo && !c.userId && o.buyerId === u.id,
    creator: c ? creatorPublic(c) : undefined,
    contact:
      o.contactUnlocked && c
        ? {
            handle: c.handle,
            note: "ติดต่อผ่านแชตนี้ได้เลย ข้อมูลติดต่อเปิดให้หลังชำระเงิน",
            ...(reach.line ? { line: reach.line } : {}),
            ...(reach.phone ? { phone: reach.phone } : {}),
            ...(reach.email ? { email: reach.email } : {}),
          }
        : undefined,
  };
}

async function newOrder(
  q: Q,
  args: {
    buyer: User;
    creator: CreatorProfile;
    title: string;
    packageName: string;
    deliverables: string[];
    price: number;
    days: number;
    revisions: number;
    serviceId?: string;
    jobId?: string;
    proposalId?: string;
    note?: string;
  },
): Promise<Order> {
  const o: Order = {
    id: id("ord"),
    buyerId: args.buyer.id,
    buyerName: args.buyer.name,
    creatorId: args.creator.id,
    creatorName: args.creator.name,
    serviceId: args.serviceId,
    jobId: args.jobId,
    proposalId: args.proposalId,
    title: args.title,
    packageName: args.packageName,
    deliverables: args.deliverables,
    price: args.price,
    buyerFee: Math.round((args.price * FEES.buyerPct) / 100),
    creatorFee: Math.round((args.price * FEES.creatorPct) / 100),
    days: args.days,
    revisionsAllowed: args.revisions,
    revisionsUsed: 0,
    status: "awaiting_payment",
    events: [{ at: now(), status: "awaiting_payment", by: "buyer", note: "สร้างออเดอร์" }],
    deliveries: [],
    messages: [],
    contactUnlocked: false,
    createdAt: now(),
  };
  if (args.note) o.messages.push({ id: id("msg"), at: now(), from: "buyer", text: args.note });
  o.messages.push({
    id: id("msg"),
    at: now(),
    from: "system",
    text: `ชำระเงินแล้วเงินจะพักไว้กับ Edity จนกว่าคุณอนุมัติงาน ข้อมูลติดต่อนอกแพลตฟอร์มจะเปิดให้หลังชำระเงิน`,
  });
  return insert(q, ORDERS, o);
}

const LINK = /^https?:\/\/\S+$/i;

/** applies one action to the order in memory; returns true when the order just completed */
function act(ctx: Ctx, u: User, action: OrderAction, b: { note?: string; link?: string }): boolean {
  const { o } = ctx;
  const note = str(b.note, 1000);
  const link = str(b.link, 400);
  const need = (who: "buyer" | "creator") => {
    if (!canActAs(ctx, u, who)) throw forbidden(who === "buyer" ? "ขั้นนี้นายจ้างเป็นคนกด" : "ขั้นนี้ครีเอเตอร์เป็นคนกด");
  };
  const from = (...s: OrderStatus[]) => {
    if (!s.includes(o.status)) throw bad("ทำรายการนี้ในสถานะปัจจุบันไม่ได้");
  };
  switch (action) {
    case "pay":
      need("buyer");
      from("awaiting_payment");
      push(o, "in_progress", "buyer", `ชำระ ฿${(o.price + o.buyerFee).toLocaleString()} (จำลอง) เงินพักไว้กับ Edity`);
      o.contactUnlocked = true;
      return false;
    case "submit_draft":
      need("creator");
      from("in_progress", "revision_requested");
      if (!LINK.test(link)) throw bad("แนบลิงก์ร่างคลิป (ขึ้นต้นด้วย https://)");
      o.deliveries.push({ at: now(), kind: "draft", link, note });
      push(o, "draft_submitted", "creator", note || "ส่งร่างให้ตรวจ");
      o.autoAt = new Date(Date.now() + FEES.autoApproveHours * HOUR).toISOString();
      return false;
    case "request_revision":
      need("buyer");
      from("draft_submitted");
      if (o.revisionsUsed >= o.revisionsAllowed) throw bad(`ขอแก้ครบ ${o.revisionsAllowed} ครั้งตามแพ็กเกจแล้ว อนุมัติงานหรือคุยในแชตเพื่อเพิ่มรอบแก้`);
      if (note.length < 5) throw bad("บอกจุดที่อยากให้แก้สั้น ๆ");
      o.revisionsUsed++;
      o.autoAt = undefined;
      push(o, "revision_requested", "buyer", note);
      return false;
    case "approve_draft":
      need("buyer");
      from("draft_submitted");
      o.autoAt = undefined;
      push(o, "draft_approved", "buyer", note || "อนุมัติร่าง ลงโพสต์ได้");
      return false;
    case "submit_post":
      need("creator");
      from("draft_approved");
      if (!LINK.test(link)) throw bad("แนบลิงก์โพสต์จริง (ขึ้นต้นด้วย https://)");
      o.deliveries.push({ at: now(), kind: "post", link, note });
      push(o, "posted", "creator", note || "ลงโพสต์แล้ว");
      o.autoAt = new Date(Date.now() + FEES.autoApproveHours * HOUR).toISOString();
      return false;
    case "confirm_post":
      need("buyer");
      from("posted");
      o.autoAt = undefined;
      push(o, "completed", "buyer", `ยืนยันโพสต์ ปล่อยเงิน ฿${(o.price - o.creatorFee).toLocaleString()} ให้ครีเอเตอร์`);
      return true;
    case "cancel":
      from("awaiting_payment");
      if (!canActAs(ctx, u, "buyer") && !canActAs(ctx, u, "creator")) throw forbidden();
      push(o, "cancelled", o.buyerId === u.id ? "buyer" : "creator", note || "ยกเลิกก่อนชำระเงิน");
      return false;
    case "dispute":
      from("in_progress", "draft_submitted", "revision_requested", "draft_approved", "posted");
      if (!canActAs(ctx, u, "buyer") && !canActAs(ctx, u, "creator")) throw forbidden();
      if (note.length < 10) throw bad("อธิบายปัญหาอย่างน้อย 10 ตัวอักษร");
      o.autoAt = undefined;
      push(o, "disputed", o.buyerId === u.id ? "buyer" : "creator", note);
      o.messages.push({ id: id("msg"), at: now(), from: "system", text: "ทีม Edity รับเรื่องแล้ว เงินยังพักไว้จนกว่าจะตัดสิน (โหมดทดลอง: ยังไม่มีทีมตัดสินจริง)" });
      return false;
    default:
      throw bad("ไม่รู้จักคำสั่งนี้");
  }
}

/** proposal with the public bits of its creator */
const proposalWithCreator = (p: Proposal, cr: CreatorProfile | undefined): Proposal =>
  cr
    ? { ...p, creator: { id: cr.id, handle: cr.handle, name: cr.name, level: cr.level, verified: cr.verified, platforms: cr.platforms, rating: cr.rating, reviewCount: cr.reviewCount } }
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
      const startingPrice = sql`(select min((p->>'price')::int) from jsonb_array_elements(s.packages) p)`;
      const followers = sql`coalesce((select max((p->>'followers')::bigint) from jsonb_array_elements(c.platforms) p), 0)`;
      const order =
        sort === "rating"
          ? sql`s.rating desc, s.review_count desc`
          : sort === "orders"
            ? sql`s.orders desc`
            : sort === "price_asc"
              ? sql`${startingPrice} asc`
              : sort === "price_desc"
                ? sql`${startingPrice} desc`
                : sql`(s.rating * 20 + log(1 + s.orders) * 8 - c.response_hours) desc`;
      const rows = await sql`
        select s.*, to_jsonb(c.*) as creator_row
        from services s join creators c on c.id = s.creator_id
        where s.status = 'published' and c.status = 'published'
        ${category && category in MARKET_CATEGORIES ? sql`and (s.category = ${category} or c.categories @> jsonb_build_array(${category}::text))` : sql``}
        ${platform && platform in PLATFORMS ? sql`and s.platforms @> jsonb_build_array(${platform}::text)` : sql``}
        ${minF ? sql`and ${followers} >= ${minF}` : sql``}
        ${maxPrice ? sql`and ${startingPrice} <= ${maxPrice}` : sql``}
        ${verified ? sql`and c.verified` : sql``}
        ${q ? sql`and concat_ws(' ', s.title, s.description, c.name, c.handle) ilike ${contains(q)}` : sql``}
        order by ${order}, s.id
        limit 300`;
      const items = rows.map(card);
      return c.json({ items, total: items.length });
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
      if (!mine && (service.status !== "published" || !canSee(cr, u))) throw notFound("บริการ");
      const reviews = await sql`select * from reviews where creator_id = ${cr.id} order by created_at desc limit 50`;
      const more = await sql`${withCreator(sql)} where s.creator_id = ${cr.id} and s.id <> ${service.id} and s.status = 'published' order by s.created_at`;
      const similar = await sql`
        ${withCreator(sql)} where s.category = ${service.category} and s.creator_id <> ${cr.id} and s.status = 'published' and c.status = 'published'
        order by s.created_at limit 4`;
      return c.json({ service, creator: creatorPublic(cr), reviews: fromRows(REVIEWS, reviews), more: more.map(card), similar: similar.map(card), mine });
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
      const price = sql`coalesce(nullif(c.rate_from, 0), (select min((p->>'price')::int) from services s, jsonb_array_elements(s.packages) p where s.creator_id = c.id and s.status = 'published'), 0)`;
      const order =
        sort === "followers"
          ? sql`${followers} desc`
          : sort === "rating"
            ? sql`c.rating desc, c.review_count desc`
            : sort === "new"
              ? sql`c.joined_at desc`
              : sort === "price_asc"
                ? sql`nullif(${price}, 0) asc nulls last`
                : // open for work first, then track record; a new profile with no orders still gets a turn
                  sql`(case c.availability when 'closed' then 0 else 1 end) desc, (c.rating * 20 + log(1 + c.completed_orders) * 8 + (case when c.verified then 6 else 0 end)) desc, c.joined_at desc`;
      const rows = await sql`
        select c.*, ${price} as price_from,
          (select count(*)::int from services s where s.creator_id = c.id and s.status = 'published') as service_count,
          ${u ? sql`exists (select 1 from saved_creators sc where sc.user_id = ${u.id} and sc.creator_id = c.id)` : sql`false`} as saved
        from creators c
        where c.status = 'published'
        ${category && category in MARKET_CATEGORIES ? sql`and c.categories @> jsonb_build_array(${category}::text)` : sql``}
        ${platform && platform in PLATFORMS ? sql`and exists (select 1 from jsonb_array_elements(c.platforms) p where p->>'platform' = ${platform})` : sql``}
        ${style && style in CONTENT_STYLES ? sql`and c.styles @> jsonb_build_array(${style}::text)` : sql``}
        ${deal && deal in DEAL_TYPES ? sql`and c.deal_types @> jsonb_build_array(${deal}::text)` : sql``}
        ${minF ? sql`and ${followers} >= ${minF}` : sql``}
        ${maxPrice ? sql`and ${price} between 1 and ${maxPrice}` : sql``}
        ${c.req.query("open") === "1" ? sql`and c.availability <> 'closed'` : sql``}
        ${c.req.query("verified") === "1" ? sql`and c.verified` : sql``}
        ${q ? sql`and concat_ws(' ', c.name, c.handle, c.tagline, c.bio, c.city) ilike ${contains(q)}` : sql``}
        order by ${order}, c.id
        limit 200`;
      const items = rows.map((r) => {
        const cr = fromRow(CREATORS, r);
        return creatorCard({ ...cr, rateFrom: Number(r.price_from ?? 0) }, { serviceCount: Number(r.service_count), ...(u ? { saved: !!r.saved } : {}) });
      });
      return c.json({ items, total: items.length });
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
      if (!canSee(cr, u)) throw notFound("ครีเอเตอร์");
      const mine = !!cr.userId && cr.userId === u?.id;
      const [sv] = u && !mine ? await sql`select 1 from saved_creators where user_id = ${u.id} and creator_id = ${cr.id}` : [];
      const services = await sql`${withCreator(sql)} where s.creator_id = ${cr.id} ${mine ? sql`` : sql`and s.status = 'published'`} order by s.created_at`;
      const reviews = await sql`select * from reviews where creator_id = ${cr.id} order by created_at desc limit 50`;
      const authors = cr.userId ? [cr.id, cr.userId] : [cr.id];
      const templates = await sql`select * from templates where status = 'published' and author_id in ${sql(authors)} order by uses desc`;
      return c.json({
        creator: creatorPublic(cr),
        services: services.map(card),
        reviews: fromRows(REVIEWS, reviews),
        templates: fromRows(TEMPLATES, templates),
        mine,
        ...(u && !mine ? { saved: !!sv } : {}),
      });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** buyer orders a service package */
  .post("/orders", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { serviceId?: string; tier?: string; note?: string };
      const s: Service | undefined = await byKey(sql, SERVICES, b.serviceId);
      if (!s || (s.status ?? "published") !== "published") throw notFound("บริการ");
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
      });
      return c.json(await orderView({ o, c: cr }, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`
        select o.* from orders o left join creators c on c.id = o.creator_id
        where o.buyer_id = ${u.id} or c.user_id = ${u.id}
        order by o.created_at desc
        limit 200`;
      const mine = fromRows(ORDERS, rows);
      await sweepDue(mine);
      return c.json({ items: mine, total: mine.length });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders/:id", async (c) => {
    try {
      const u = requireUser(c);
      const { ctx } = await withOrder(c.req.param("id"), u, () => undefined);
      return c.json(await orderView(ctx, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/actions", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { action: OrderAction; note?: string; link?: string };
      const { ctx } = await withOrder(c.req.param("id"), u, async (ctx, q) => {
        if (act(ctx, u, b.action, b)) await bumpCreator(q, ctx.o);
      });
      return c.json(await orderView(ctx, u));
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
      const { ctx } = await withOrder(c.req.param("id"), u, (ctx) => {
        const { o } = ctx;
        // like Fastwork: no phone/LINE before payment
        if (!o.contactUnlocked && /(\b0\d{8,9}\b|line\s*(id)?\s*[:：]|@\w{3,}\.?\w*\s*line)/i.test(text)) {
          text = text.replace(/\b0\d{8,9}\b/g, "[ซ่อนเบอร์]");
          o.messages.push({ id: id("msg"), at: now(), from: "system", text: "แลกช่องทางติดต่อได้หลังชำระเงิน เพื่อให้เงินของทั้งสองฝ่ายได้รับความคุ้มครอง" });
        }
        const from: OrderParty = b.as === "creator" && canActAs(ctx, u, "creator") ? "creator" : (partyOf(ctx, u) ?? "buyer");
        o.messages.push({ id: id("msg"), at: now(), from, text });
      });
      return c.json(await orderView(ctx, u));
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
      return c.json(await orderView(ctx, u));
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
      const rows = await sql`
        select * from jobs
        where status = 'open'
        ${category && category in MARKET_CATEGORIES ? sql`and category = ${category}` : sql``}
        ${platform && platform in PLATFORMS ? sql`and platforms @> jsonb_build_array(${platform}::text)` : sql``}
        ${q ? sql`and concat_ws(' ', title, body, brand_name) ilike ${contains(q)}` : sql``}
        order by created_at desc, id
        limit 300`;
      const items = fromRows(JOBS, rows);
      return c.json({ items, total: items.length });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/jobs/mine", async (c) => {
    try {
      const u = requireUser(c);
      const posted = fromRows(JOBS, await sql`select * from jobs where owner_id = ${u.id} order by created_at desc`);
      const offered = u.creatorId
        ? (
            await sql`
              select p.*, to_jsonb(j.*) as job_row
              from proposals p join jobs j on j.id = p.job_id
              where p.creator_id = ${u.creatorId}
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
      // like Fastwork: only the poster sees offers and prices; a creator sees their own
      const rows =
        isOwner || u?.creatorId
          ? await sql`
              select p.*, to_jsonb(c.*) as creator_row
              from proposals p left join creators c on c.id = p.creator_id
              where p.job_id = ${j.id}
              ${isOwner ? sql`` : sql`and p.creator_id = ${u!.creatorId!}`}
              order by p.created_at, p.id`
          : [];
      const proposals = rows.map((r) =>
        proposalWithCreator(fromRow(PROPOSALS, r), r.creator_row ? fromRow(CREATORS, r.creator_row as Record<string, unknown>) : undefined),
      );
      const emp = await employerOf(sql, j.ownerId);
      return c.json({ job: j, isOwner, proposals, ...(emp ? { employer: await employerPublic(sql, emp) } : {}) });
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
          dealType: b.dealType && b.dealType in DEAL_TYPES ? b.dealType : "paid",
          ...(/^https?:\/\/[^\s<>"']+$/i.test(referenceUrl) ? { referenceUrl } : {}),
          creatorsWanted: Math.min(50, Math.max(1, int(b.creatorsWanted, 1))),
          usageRights: str(b.usageRights, 120),
          sendsProduct: !!b.sendsProduct,
        };
        return insert(q, JOBS, j);
      });
      return c.json({ job: j });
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
        if (!j || j.status !== "open") throw notFound("ประกาศงานที่เปิดรับ");
        if (j.ownerId === u.id) throw bad("ยื่นข้อเสนอให้งานของตัวเองไม่ได้");
        const [dup] = await q`select 1 from proposals where job_id = ${j.id} and creator_id = ${creatorId}`;
        if (dup) throw bad("คุณยื่นข้อเสนองานนี้แล้ว");
        if (message.length < 30) throw bad("เล่าว่าจะทำงานนี้ยังไงอย่างน้อย 30 ตัวอักษร");
        if (price < 100) throw bad("ใส่ราคาที่เสนอ");
        const p: Proposal = { id: id("prp"), jobId: j.id, creatorId, message, price, days: Math.max(1, int(b.days, 7)), status: "sent", createdAt: now() };
        await insert(q, PROPOSALS, p);
        await q`update jobs set proposal_count = proposal_count + 1 where id = ${j.id}`;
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
        p.status = "accepted";
        await save(q, PROPOSALS, p);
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
        });
        return { o, c: cr };
      });
      return c.json(await orderView(ctx, u));
    } catch (e) {
      return toResponse(e);
    }
  });

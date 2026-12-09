/**
 * KOL marketplace, modelled on how Fastwork works (services with packages, job board with
 * offers, money held until the buyer approves) and adapted to creator work: the creator
 * submits a draft for approval BEFORE posting, then submits the live post link.
 *
 * Payments are simulated. With demo creators (seed data, no real owner) the buyer may also
 * play the creator's side so the whole flow can be tried alone; the UI says so.
 */
import { Hono } from "hono";
import { db } from "../db/store";
import { requireUser, type Env } from "../lib/auth";
import { bad, forbidden, id, int, notFound, now, str, toResponse } from "../lib/http";
import {
  FEES,
  MARKET_CATEGORIES,
  PLATFORMS,
  type CreatorProfile,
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
const creatorById = (cid: string) => db.data.creators.find((c) => c.id === cid);

function card(s: Service): ServiceCard | null {
  const c = creatorById(s.creatorId);
  if (!c) return null;
  return {
    ...s,
    creator: { id: c.id, handle: c.handle, name: c.name, level: c.level, verified: c.verified, platforms: c.platforms, responseHours: c.responseHours },
    startingPrice: Math.min(...s.packages.map((p) => p.price)),
  };
}

const followersOf = (c: Pick<CreatorProfile, "platforms">) => c.platforms.reduce((m, p) => Math.max(m, p.followers), 0);

function creatorPublic(c: CreatorProfile) {
  const { userId: _u, ...rest } = c;
  return rest;
}

/* ---------------- orders ---------------- */
function partyOf(o: Order, u: User): OrderParty | null {
  if (o.buyerId === u.id) return "buyer";
  const c = creatorById(o.creatorId);
  if (c?.userId === u.id) return "creator";
  return null;
}
/** buyer may also act for a demo creator (seed profile without a real owner) */
function canActAs(o: Order, u: User, need: "buyer" | "creator") {
  if (need === "buyer") return o.buyerId === u.id;
  const c = creatorById(o.creatorId);
  return c?.userId === u.id || (!!c?.demo && !c.userId && o.buyerId === u.id);
}

function push(o: Order, status: OrderStatus, by: OrderParty, note?: string) {
  o.status = status;
  o.events.push({ at: now(), status, by, note });
}

/** auto-approve the draft / auto-confirm the post when the buyer goes quiet (72h, like Fastwork's 3 days) */
function sweep(o: Order) {
  if (!o.autoAt || Date.parse(o.autoAt) > Date.now()) return;
  if (o.status === "draft_submitted") {
    push(o, "draft_approved", "system", "อนุมัติร่างอัตโนมัติ เพราะไม่มีการตอบกลับภายใน 72 ชั่วโมง");
    o.autoAt = undefined;
  } else if (o.status === "posted") {
    push(o, "completed", "system", "ยืนยันโพสต์อัตโนมัติ ปล่อยเงินให้ครีเอเตอร์");
    o.autoAt = undefined;
    bumpCreator(o);
  }
}

function bumpCreator(o: Order) {
  const c = creatorById(o.creatorId);
  if (!c) return;
  c.completedOrders++;
  const earlier = db.data.orders.filter((x) => x.id !== o.id && x.buyerId === o.buyerId && x.creatorId === o.creatorId && x.status === "completed");
  if (earlier.length === 1) c.repeatClients++;
  const svc = o.serviceId ? db.data.services.find((s) => s.id === o.serviceId) : undefined;
  if (svc) svc.orders++;
}

function orderView(o: Order, u: User) {
  sweep(o);
  const c = creatorById(o.creatorId);
  return {
    order: o,
    party: partyOf(o, u),
    actingAsDemoCreator: !!c?.demo && !c.userId && o.buyerId === u.id,
    creator: c ? creatorPublic(c) : undefined,
    contact: o.contactUnlocked && c ? { handle: c.handle, note: "ติดต่อผ่านแชตนี้ได้เลย ข้อมูลติดต่อเปิดให้หลังชำระเงิน" } : undefined,
  };
}

function newOrder(args: {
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
}): Order {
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
  db.data.orders.unshift(o);
  return o;
}

const LINK = /^https?:\/\/\S+$/i;

function act(o: Order, u: User, action: OrderAction, b: { note?: string; link?: string }) {
  const note = str(b.note, 1000);
  const link = str(b.link, 400);
  const need = (who: "buyer" | "creator") => {
    if (!canActAs(o, u, who)) throw forbidden(who === "buyer" ? "ขั้นนี้ผู้ว่าจ้างเป็นคนกด" : "ขั้นนี้ครีเอเตอร์เป็นคนกด");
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
      break;
    case "submit_draft":
      need("creator");
      from("in_progress", "revision_requested");
      if (!LINK.test(link)) throw bad("แนบลิงก์ร่างคลิป (ขึ้นต้นด้วย https://)");
      o.deliveries.push({ at: now(), kind: "draft", link, note });
      push(o, "draft_submitted", "creator", note || "ส่งร่างให้ตรวจ");
      o.autoAt = new Date(Date.now() + FEES.autoApproveHours * HOUR).toISOString();
      break;
    case "request_revision":
      need("buyer");
      from("draft_submitted");
      if (o.revisionsUsed >= o.revisionsAllowed) throw bad(`ขอแก้ครบ ${o.revisionsAllowed} ครั้งตามแพ็กเกจแล้ว อนุมัติงานหรือคุยในแชตเพื่อเพิ่มรอบแก้`);
      if (note.length < 5) throw bad("บอกจุดที่อยากให้แก้สั้น ๆ");
      o.revisionsUsed++;
      o.autoAt = undefined;
      push(o, "revision_requested", "buyer", note);
      break;
    case "approve_draft":
      need("buyer");
      from("draft_submitted");
      o.autoAt = undefined;
      push(o, "draft_approved", "buyer", note || "อนุมัติร่าง ลงโพสต์ได้");
      break;
    case "submit_post":
      need("creator");
      from("draft_approved");
      if (!LINK.test(link)) throw bad("แนบลิงก์โพสต์จริง (ขึ้นต้นด้วย https://)");
      o.deliveries.push({ at: now(), kind: "post", link, note });
      push(o, "posted", "creator", note || "ลงโพสต์แล้ว");
      o.autoAt = new Date(Date.now() + FEES.autoApproveHours * HOUR).toISOString();
      break;
    case "confirm_post":
      need("buyer");
      from("posted");
      o.autoAt = undefined;
      push(o, "completed", "buyer", `ยืนยันโพสต์ ปล่อยเงิน ฿${(o.price - o.creatorFee).toLocaleString()} ให้ครีเอเตอร์`);
      bumpCreator(o);
      break;
    case "cancel": {
      from("awaiting_payment");
      if (!canActAs(o, u, "buyer") && !canActAs(o, u, "creator")) throw forbidden();
      push(o, "cancelled", o.buyerId === u.id ? "buyer" : "creator", note || "ยกเลิกก่อนชำระเงิน");
      break;
    }
    case "dispute":
      from("in_progress", "draft_submitted", "revision_requested", "draft_approved", "posted");
      if (!canActAs(o, u, "buyer") && !canActAs(o, u, "creator")) throw forbidden();
      if (note.length < 10) throw bad("อธิบายปัญหาอย่างน้อย 10 ตัวอักษร");
      o.autoAt = undefined;
      push(o, "disputed", o.buyerId === u.id ? "buyer" : "creator", note);
      o.messages.push({ id: id("msg"), at: now(), from: "system", text: "ทีม Edity รับเรื่องแล้ว เงินยังพักไว้จนกว่าจะตัดสิน (โหมดทดลอง: ยังไม่มีทีมตัดสินจริง)" });
      break;
    default:
      throw bad("ไม่รู้จักคำสั่งนี้");
  }
}

/* ---------------- routes ---------------- */
export const market = new Hono<Env>()
  .get("/meta", (c) => c.json({ categories: MARKET_CATEGORIES, platforms: PLATFORMS, fees: FEES }))

  .get("/services", (c) => {
    const q = str(c.req.query("q"), 80).toLowerCase();
    const category = c.req.query("category") as MarketCategory | undefined;
    const platform = c.req.query("platform") as Platform | undefined;
    const minF = int(c.req.query("minFollowers"));
    const maxPrice = int(c.req.query("maxPrice"));
    const verified = c.req.query("verified") === "1";
    const sort = c.req.query("sort") || "recommended";
    let list = db.data.services.map(card).filter((x): x is ServiceCard => !!x);
    if (category && category in MARKET_CATEGORIES) list = list.filter((s) => s.category === category || creatorById(s.creatorId)?.categories.includes(category));
    if (platform && platform in PLATFORMS) list = list.filter((s) => s.platforms.includes(platform));
    if (minF) list = list.filter((s) => followersOf(s.creator) >= minF);
    if (maxPrice) list = list.filter((s) => s.startingPrice <= maxPrice);
    if (verified) list = list.filter((s) => s.creator.verified);
    if (q) list = list.filter((s) => `${s.title} ${s.description} ${s.creator.name} ${s.creator.handle}`.toLowerCase().includes(q));
    const score = (s: ServiceCard) => s.rating * 20 + Math.log10(1 + s.orders) * 8 - s.creator.responseHours;
    list.sort((a, b) =>
      sort === "rating"
        ? b.rating - a.rating || b.reviewCount - a.reviewCount
        : sort === "orders"
          ? b.orders - a.orders
          : sort === "price_asc"
            ? a.startingPrice - b.startingPrice
            : sort === "price_desc"
              ? b.startingPrice - a.startingPrice
              : score(b) - score(a),
    );
    return c.json({ items: list, total: list.length });
  })

  .get("/services/:id", (c) => {
    try {
      const s = db.data.services.find((x) => x.id === c.req.param("id"));
      const cardView = s && card(s);
      if (!s || !cardView) throw notFound("บริการ");
      const cr = creatorById(s.creatorId)!;
      const reviews = db.data.reviews.filter((r) => r.creatorId === cr.id).sort((a, b) => b.at.localeCompare(a.at));
      const more = db.data.services
        .filter((x) => x.creatorId === cr.id && x.id !== s.id)
        .map(card)
        .filter(Boolean);
      const similar = db.data.services
        .filter((x) => x.category === s.category && x.creatorId !== cr.id)
        .map(card)
        .filter(Boolean)
        .slice(0, 4);
      return c.json({ service: cardView, creator: creatorPublic(cr), reviews, more, similar });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/creators/:id", (c) => {
    try {
      const key = c.req.param("id");
      const cr = db.data.creators.find((x) => x.id === key || x.handle === key);
      if (!cr) throw notFound("ครีเอเตอร์");
      const services = db.data.services.filter((s) => s.creatorId === cr.id).map(card);
      const reviews = db.data.reviews.filter((r) => r.creatorId === cr.id).sort((a, b) => b.at.localeCompare(a.at));
      const templates = db.data.templates.filter((t) => t.status === "published" && (t.author.id === cr.id || t.author.id === cr.userId));
      return c.json({ creator: creatorPublic(cr), services, reviews, templates });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** buyer orders a service package */
  .post("/orders", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { serviceId?: string; tier?: string; note?: string };
      const s = db.data.services.find((x) => x.id === b.serviceId);
      if (!s) throw notFound("บริการ");
      const p = s.packages.find((x) => x.tier === b.tier) ?? s.packages[0];
      const cr = creatorById(s.creatorId)!;
      if (cr.userId === u.id) throw bad("สั่งงานตัวเองไม่ได้");
      const o = newOrder({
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
      db.save();
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders", (c) => {
    try {
      const u = requireUser(c);
      const mine = db.data.orders.filter((o) => partyOf(o, u));
      mine.forEach(sweep);
      return c.json({ items: mine, total: mine.length });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/orders/:id", (c) => {
    try {
      const u = requireUser(c);
      const o = db.data.orders.find((x) => x.id === c.req.param("id"));
      if (!o || !partyOf(o, u)) throw notFound("ออเดอร์");
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/actions", async (c) => {
    try {
      const u = requireUser(c);
      const o = db.data.orders.find((x) => x.id === c.req.param("id"));
      if (!o || !partyOf(o, u)) throw notFound("ออเดอร์");
      sweep(o);
      const b = (await c.req.json()) as { action: OrderAction; note?: string; link?: string };
      act(o, u, b.action, b);
      db.save();
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/messages", async (c) => {
    try {
      const u = requireUser(c);
      const o = db.data.orders.find((x) => x.id === c.req.param("id"));
      if (!o || !partyOf(o, u)) throw notFound("ออเดอร์");
      const b = (await c.req.json()) as { text?: string; as?: "creator" };
      let text = str(b.text, 1000);
      if (!text) throw bad("พิมพ์ข้อความก่อน");
      // like Fastwork: no phone/LINE before payment
      if (!o.contactUnlocked && /(\b0\d{8,9}\b|line\s*(id)?\s*[:：]|@\w{3,}\.?\w*\s*line)/i.test(text)) {
        text = text.replace(/\b0\d{8,9}\b/g, "[ซ่อนเบอร์]");
        o.messages.push({ id: id("msg"), at: now(), from: "system", text: "แลกช่องทางติดต่อได้หลังชำระเงิน เพื่อให้เงินของทั้งสองฝ่ายได้รับความคุ้มครอง" });
      }
      const from: OrderParty = b.as === "creator" && canActAs(o, u, "creator") ? "creator" : (partyOf(o, u) ?? "buyer");
      o.messages.push({ id: id("msg"), at: now(), from, text });
      db.save();
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/review", async (c) => {
    try {
      const u = requireUser(c);
      const o = db.data.orders.find((x) => x.id === c.req.param("id"));
      if (!o || o.buyerId !== u.id) throw notFound("ออเดอร์");
      if (o.status !== "completed") throw bad("รีวิวได้หลังงานเสร็จ");
      if (o.review) throw bad("รีวิวแล้ว แก้ไขรีวิวไม่ได้");
      const b = (await c.req.json()) as { scores?: { response: number; service: number; skill: number; value: number }; text?: string };
      const clamp = (n: number) => Math.max(1, Math.min(5, Math.round(Number(n) || 5)));
      const scores = { response: clamp(b.scores?.response ?? 5), service: clamp(b.scores?.service ?? 5), skill: clamp(b.scores?.skill ?? 5), value: clamp(b.scores?.value ?? 5) };
      const rating = Math.round(((scores.response + scores.service + scores.skill + scores.value) / 4) * 10) / 10;
      const text = str(b.text, 800);
      o.review = { rating, text, at: now() };
      db.data.reviews.unshift({ id: id("rev"), orderId: o.id, serviceId: o.serviceId, creatorId: o.creatorId, buyerName: u.name, rating, scores, text, at: now() });
      const cr = creatorById(o.creatorId);
      if (cr) {
        cr.rating = Math.round(((cr.rating * cr.reviewCount + rating) / (cr.reviewCount + 1)) * 10) / 10;
        cr.reviewCount++;
      }
      const svc = o.serviceId ? db.data.services.find((s) => s.id === o.serviceId) : undefined;
      if (svc) {
        svc.rating = Math.round(((svc.rating * svc.reviewCount + rating) / (svc.reviewCount + 1)) * 10) / 10;
        svc.reviewCount++;
      }
      db.save();
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- job board ---- */
  .get("/jobs", (c) => {
    const q = str(c.req.query("q"), 80).toLowerCase();
    const category = c.req.query("category") as MarketCategory | undefined;
    const platform = c.req.query("platform") as Platform | undefined;
    let list = db.data.jobs.filter((j) => j.status === "open");
    if (category && category in MARKET_CATEGORIES) list = list.filter((j) => j.category === category);
    if (platform && platform in PLATFORMS) list = list.filter((j) => j.platforms.includes(platform));
    if (q) list = list.filter((j) => `${j.title} ${j.body} ${j.brandName}`.toLowerCase().includes(q));
    list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json({ items: list, total: list.length });
  })

  .get("/jobs/mine", (c) => {
    try {
      const u = requireUser(c);
      const posted = db.data.jobs.filter((j) => j.ownerId === u.id);
      const offered = u.creatorId ? db.data.proposals.filter((p) => p.creatorId === u.creatorId) : [];
      return c.json({ posted, offered: offered.map((p) => ({ ...p, job: db.data.jobs.find((j) => j.id === p.jobId) })) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/jobs/:id", (c) => {
    try {
      const u = c.get("user");
      const j = db.data.jobs.find((x) => x.id === c.req.param("id"));
      if (!j) throw notFound("ประกาศงาน");
      const isOwner = u?.id === j.ownerId;
      const withCreator = (p: Proposal): Proposal => {
        const cr = creatorById(p.creatorId);
        return cr
          ? { ...p, creator: { id: cr.id, handle: cr.handle, name: cr.name, level: cr.level, verified: cr.verified, platforms: cr.platforms, rating: cr.rating, reviewCount: cr.reviewCount } }
          : p;
      };
      const all = db.data.proposals.filter((p) => p.jobId === j.id);
      // like Fastwork: only the poster sees offers and prices; a creator sees their own
      const proposals = isOwner ? all.map(withCreator) : all.filter((p) => u?.creatorId && p.creatorId === u.creatorId).map(withCreator);
      return c.json({ job: j, isOwner, proposals });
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
      const j: JobPost = {
        id: id("job"),
        ownerId: u.id,
        brandName: str(b.brandName, 60) || u.name,
        title,
        body,
        category: b.category && b.category in MARKET_CATEGORIES ? b.category : "beauty",
        platforms: (b.platforms ?? []).filter((p): p is Platform => p in PLATFORMS).slice(0, 4),
        budgetMin,
        budgetMax,
        deliverables: (b.deliverables ?? []).map((d) => str(d, 120)).filter(Boolean).slice(0, 8),
        followerMin: Math.max(0, int(b.followerMin)),
        due: /^\d{4}-\d{2}-\d{2}$/.test(String(b.due)) ? String(b.due) : new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        status: "open",
        proposalCount: 0,
        createdAt: now(),
      };
      if (!j.platforms.length) j.platforms = ["tiktok"];
      db.data.jobs.unshift(j);
      db.save();
      return c.json({ job: j });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/jobs/:id/close", (c) => {
    try {
      const u = requireUser(c);
      const j = db.data.jobs.find((x) => x.id === c.req.param("id"));
      if (!j) throw notFound("ประกาศงาน");
      if (j.ownerId !== u.id) throw forbidden();
      j.status = "closed";
      db.save();
      return c.json({ job: j });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** creator sends an offer; the price is visible only to the poster */
  .post("/jobs/:id/proposals", async (c) => {
    try {
      const u = requireUser(c);
      if (!u.creatorId) throw forbidden("ยื่นข้อเสนอได้เฉพาะบัญชีครีเอเตอร์ (เปลี่ยนบทบาทได้ที่หน้าบัญชี)");
      const j = db.data.jobs.find((x) => x.id === c.req.param("id"));
      if (!j || j.status !== "open") throw notFound("ประกาศงานที่เปิดรับ");
      if (j.ownerId === u.id) throw bad("ยื่นข้อเสนอให้งานของตัวเองไม่ได้");
      if (db.data.proposals.some((p) => p.jobId === j.id && p.creatorId === u.creatorId)) throw bad("คุณยื่นข้อเสนองานนี้แล้ว");
      const b = (await c.req.json()) as { message?: string; price?: number; days?: number };
      const message = str(b.message, 2000);
      if (message.length < 30) throw bad("เล่าว่าจะทำงานนี้ยังไงอย่างน้อย 30 ตัวอักษร");
      const price = int(b.price);
      if (price < 100) throw bad("ใส่ราคาที่เสนอ");
      const p: Proposal = { id: id("prp"), jobId: j.id, creatorId: u.creatorId, message, price, days: Math.max(1, int(b.days, 7)), status: "sent", createdAt: now() };
      db.data.proposals.push(p);
      j.proposalCount++;
      db.save();
      return c.json({ proposal: p });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** poster accepts an offer → order awaiting payment */
  .post("/jobs/:id/proposals/:pid/accept", (c) => {
    try {
      const u = requireUser(c);
      const j = db.data.jobs.find((x) => x.id === c.req.param("id"));
      if (!j) throw notFound("ประกาศงาน");
      if (j.ownerId !== u.id) throw forbidden("เฉพาะคนประกาศงานเท่านั้น");
      const p = db.data.proposals.find((x) => x.id === c.req.param("pid") && x.jobId === j.id);
      if (!p) throw notFound("ข้อเสนอ");
      if (p.status === "accepted") {
        const existing = db.data.orders.find((o) => o.proposalId === p.id);
        if (existing) return c.json(orderView(existing, u));
      }
      const cr = creatorById(p.creatorId);
      if (!cr) throw notFound("ครีเอเตอร์");
      p.status = "accepted";
      const o = newOrder({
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
      db.save();
      return c.json(orderView(o, u));
    } catch (e) {
      return toResponse(e);
    }
  });

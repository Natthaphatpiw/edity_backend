/**
 * Payments: what can be bought, opening a checkout, and what happens when the money is there.
 *
 *   openPayment()     prices the item on the server and opens (or reuses) a payment with its QR
 *   submitSlip()      the buyer's slip: checked by the slip service (auto) or left for an admin (manual)
 *   settle()          the money arrived: marks the row paid and hands over the item, in one transaction
 *   rejectPayment()   an admin turned the slip down
 *
 * Nothing the browser sends is trusted: price, credits and label come from here, the slip is read
 * from our own file store, and one bank transfer (slip_ref) can pay for one thing only.
 */
import { createHash } from "node:crypto";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, insert, JOBS, ORDERS, PAYMENTS, save, STYLE_PACKS, USERS, type PaymentRow } from "../db/tables";
import { blobPath, blobPathname, readBlob } from "./blob";
import { ensureEmployer } from "./employers";
import { bad, HttpError, id, notFound, now } from "./http";
import { underDailyLimit } from "./limits";
import { changeOrder, loadCtx, payable, push, startWork, systemMessage } from "./orders";
import { chatClosed, unblocked } from "./safety";
import { madeFromRemoved, removedSource, sourceRemoved } from "./takedown";
import { activeEmployerPlan, EMPLOYER_PLANS, grantPlanCredits, PLANS, UGC_PACKS, withPlan } from "./plans";
import { CREDIT_PACKS } from "./pricing";
import { checkSlip, paymentConfig, promptPayQr, type PaymentConfig } from "./promptpay";
import { FEES, PAYMENT_KINDS, type PaymentKind, type PaymentOrder, type UgcPackId, type User } from "../shared/api/types";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** how long the QR is shown */
const OPEN_FOR = 30 * MINUTE;
/** a slip is still taken this long after the QR was made: the money may already be on its way */
const SLIP_WITHIN = 3 * DAY;
const MAX_SLIP_BYTES = 4 * 1024 * 1024;
const PLAN_DAYS = 30;

export const ADDONS = [
  { kind: "job_featured" as const, name: "ดันประกาศงานขึ้นบนสุด", priceThb: 299, days: 7 },
  { kind: "profile_boost" as const, name: "ดันโปรไฟล์ในผลค้นหา", priceThb: 199, days: 7 },
];
const addon = (kind: "job_featured" | "profile_boost") => ADDONS.find((a) => a.kind === kind)!;

export function paymentView(p: PaymentRow, cfg: PaymentConfig = paymentConfig()): PaymentOrder {
  const late = p.status === "pending" && !!p.expiresAt && Date.parse(p.expiresAt) < Date.now();
  const status = late ? "expired" : p.status;
  return {
    id: p.id,
    kind: p.kind,
    itemId: p.itemId,
    label: p.label,
    amountThb: p.amountThb,
    creditsGrant: p.creditsGrant,
    status,
    provider: p.provider,
    mode: cfg.mode,
    qrPayload: status === "pending" ? p.qrPayload : "",
    accountName: cfg.accountName,
    createdAt: p.createdAt,
    ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}),
    ...(p.paidAt ? { paidAt: p.paidAt } : {}),
    ...(p.note ? { note: p.note } : {}),
  };
}

/* ---------------- what it costs ---------------- */

interface Item {
  itemId: string;
  label: string;
  amountThb: number;
  creditsGrant?: number;
  /** the orders this pays for */
  refs?: string[];
}

const until = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" }) : "");

/** the price of `kind` for this account right now; throws when it cannot be bought */
async function priceOf(u: User, kind: PaymentKind, itemId: string): Promise<Item> {
  switch (kind) {
    case "credits": {
      const pack = CREDIT_PACKS.find((p) => p.id === itemId);
      if (!pack) throw bad("เลือกแพ็กเครดิตก่อน");
      return { itemId: pack.id, label: `แพ็กเครดิต ${pack.name} (${pack.credits.toLocaleString()} เครดิต)`, amountThb: pack.priceThb, creditsGrant: pack.credits };
    }
    case "pro_plan": {
      const me = withPlan((await byKey(sql, USERS, u.id))!);
      if (me.plan === "pro" && !me.planUntil) throw bad("บัญชีนี้ใช้ Pro ได้ไม่มีวันหมดอายุอยู่แล้ว");
      return { itemId: "pro", label: `Edity Pro ${PLAN_DAYS} วัน`, amountThb: PLANS.pro.priceThb };
    }
    case "employer_pro":
    case "agency_plan": {
      const to = kind === "agency_plan" ? "agency" : "pro";
      const [e] = await sql`select plan, plan_until from employers where user_id = ${u.id}`;
      const cur = activeEmployerPlan(e?.plan as string, e?.plan_until ? new Date(e.plan_until as string).toISOString() : undefined);
      if (cur !== "free" && !e?.plan_until) throw bad("แพ็กเกจของคุณไม่มีวันหมดอายุอยู่แล้ว");
      if (cur === "agency" && to === "pro") throw bad(`แพ็กเกจ Agency ยังใช้ได้ถึง ${until(new Date(e!.plan_until as string).toISOString())} เปลี่ยนเป็น Pro ได้หลังจากนั้น`);
      return { itemId: to, label: `${EMPLOYER_PLANS[to].name} ${PLAN_DAYS} วัน`, amountThb: EMPLOYER_PLANS[to].priceThb };
    }
    case "ugc_pack": {
      const pack = UGC_PACKS[itemId as UgcPackId];
      if (!pack) throw bad("ไม่พบแพ็กคลิปนี้");
      return { itemId: pack.id, label: pack.name, amountThb: pack.priceThb };
    }
    case "style_pack": {
      const pack = await byKey(sql, STYLE_PACKS, itemId);
      if (!pack || pack.status !== "published" || pack.removedAt) throw notFound("Style Pack");
      if (pack.authorId === u.id) throw bad("นี่คือ Style Pack ของคุณเอง");
      const [own] = await sql`select 1 from style_pack_purchases where user_id = ${u.id} and pack_id = ${pack.id}`;
      if (own) throw bad("คุณมี Style Pack นี้แล้ว");
      if (pack.price <= 0) throw bad("Style Pack นี้ใช้ฟรี ไม่ต้องชำระเงิน");
      return { itemId: pack.id, label: `Style Pack: ${pack.title}`, amountThb: pack.price };
    }
    case "order": {
      const ctx = await loadCtx(sql, itemId);
      if (!ctx || ctx.o.buyerId !== u.id) throw notFound("ออเดอร์");
      if (ctx.o.status !== "awaiting_payment") throw bad("ออเดอร์นี้ไม่ได้รอชำระเงิน");
      if (await chatClosed(sql, ctx)) throw new HttpError(403, "ชำระงานนี้ไม่ได้ เพราะติดต่อกับอีกฝ่ายไม่ได้แล้ว ยกเลิกออเดอร์นี้ได้เลย", "blocked");
      if (await madeFromRemoved(sql, ctx.o)) throw removedSource();
      if (ctx.c?.demo && !ctx.c.userId) throw bad("ครีเอเตอร์ตัวอย่างรับเงินจริงไม่ได้ กดซ้อมจ่ายในหน้าออเดอร์แทน");
      return { itemId: ctx.o.id, label: `ค่าจ้าง: ${ctx.o.title}`, amountThb: payable(ctx.o), refs: [ctx.o.id] };
    }
    case "campaign": {
      const [camp] = await sql`select title from campaigns where id = ${itemId} and employer_user_id = ${u.id}`;
      if (!camp) throw notFound("แคมเปญ");
      const rows = await sql`
        select o.* from orders o join creators c on c.id = o.creator_id
        where o.campaign_id = ${itemId} and o.buyer_id = ${u.id} and o.status = 'awaiting_payment' and not (c.demo and c.user_id is null)
          and ${unblocked(u, sql`c.user_id`)} and not ${sourceRemoved("o")}
        order by o.created_at, o.id`;
      const orders = rows.map((r) => fromRow(ORDERS, r));
      if (!orders.length) throw bad("แคมเปญนี้ไม่มีงานที่รอชำระเงิน");
      return { itemId, label: `ค่าจ้าง ${orders.length} คน: ${String(camp.title)}`, amountThb: orders.reduce((s, o) => s + payable(o), 0), refs: orders.map((o) => o.id) };
    }
    case "job_featured": {
      const j = await byKey(sql, JOBS, itemId);
      if (!j || j.ownerId !== u.id) throw notFound("ประกาศงาน");
      if (j.removedAt) throw bad("ทีม Edity นำประกาศนี้ออกแล้ว จึงดันไม่ได้");
      if (j.status !== "open") throw bad("ประกาศนี้ปิดรับแล้ว เปิดรับก่อนจึงดันได้");
      const a = addon("job_featured");
      return { itemId: j.id, label: `${a.name} ${a.days} วัน: ${j.title}`, amountThb: a.priceThb };
    }
    case "profile_boost": {
      const cr = u.creatorId ? await byKey(sql, CREATORS, u.creatorId) : undefined;
      if (!cr || cr.status !== "published") throw bad("เผยแพร่โปรไฟล์ก่อนจึงดันได้");
      const a = addon("profile_boost");
      return { itemId: cr.id, label: `${a.name} ${a.days} วัน`, amountThb: a.priceThb };
    }
    default:
      throw bad("ไม่รู้จักรายการนี้");
  }
}

/* ---------------- checkout ---------------- */

export async function openPayment(u: User, kind: PaymentKind, rawItem: string): Promise<PaymentOrder> {
  if (!Object.hasOwn(PAYMENT_KINDS, kind ?? "")) throw bad("ไม่รู้จักรายการนี้");
  const cfg = paymentConfig();
  if (cfg.mode === "closed") throw new HttpError(503, "Edity ยังไม่เปิดรับชำระเงิน", "payments_closed");
  const item = await priceOf(u, kind, rawItem);
  const refs = item.refs ?? [];
  // a slip for the same work is already with an admin: show that instead of asking for money twice
  if (refs.length) {
    const [held] = await sql`
      select * from payment_orders where user_id = ${u.id} and status = 'review'
        and exists (select 1 from jsonb_array_elements_text(refs) r(id) where r.id in ${sql(refs)}) limit 1`;
    if (held) return paymentView(fromRow(PAYMENTS, held), cfg);
  }
  const rows = await sql`
    select * from payment_orders
    where user_id = ${u.id} and kind = ${kind} and item_id = ${item.itemId} and status in ('pending', 'review') order by created_at desc limit 5`;
  const open = rows.map((r) => fromRow(PAYMENTS, r));
  // credits and plans may be bought again while one slip is in review; a style pack only once
  const waiting = open.find((p) => p.status === "review" && kind === "style_pack");
  if (waiting) return paymentView(waiting, cfg);
  const provider = cfg.mode === "test" ? "simulated" : "promptpay_slip";
  const usable = open.find(
    (p) => p.status === "pending" && p.amountThb === item.amountThb && p.refs.join() === refs.join() && p.provider === provider && Date.parse(p.expiresAt ?? "") > Date.now() + 10 * MINUTE,
  );
  if (usable) return paymentView(usable, cfg);

  if (!(await underDailyLimit(`user:${u.id}`, "checkout", 40))) throw new HttpError(429, "เปิดรายการชำระเงินบ่อยเกินไป ลองใหม่พรุ่งนี้");
  const qr = cfg.mode === "test" ? "" : promptPayQr(cfg.id, item.amountThb);
  if (qr === null) throw new HttpError(503, "Edity ยังไม่เปิดรับชำระเงิน", "payments_closed");
  const row = await insert(sql, PAYMENTS, {
    id: id("pay"),
    userId: u.id,
    kind,
    itemId: item.itemId,
    label: item.label,
    amountThb: item.amountThb,
    creditsGrant: item.creditsGrant ?? 0,
    status: "pending",
    provider,
    qrPayload: qr,
    note: "",
    refs,
    refundThb: 0,
    refundedThb: 0,
    createdAt: now(),
    expiresAt: new Date(Date.now() + OPEN_FOR).toISOString(),
  });
  return paymentView(row, cfg);
}

export async function myPayment(u: User, paymentId: string): Promise<PaymentRow> {
  const p = await byKey(sql, PAYMENTS, paymentId);
  if (!p || p.userId !== u.id) throw notFound("รายการชำระเงิน");
  return p;
}

/* ---------------- the slip ---------------- */

const takesSlip = (p: PaymentRow) =>
  (p.status === "pending" || p.status === "expired" || p.status === "rejected") && Date.parse(p.createdAt) > Date.now() - SLIP_WITHIN;

/** the buyer's slip, read from their own folder of our file store (never from an address they type) */
async function readSlip(u: User, url: string) {
  const p = blobPathname(url);
  if (!p?.startsWith(`${blobPath("docs", u.id)}/`)) throw bad("แนบรูปสลิปก่อน");
  const res = await readBlob(p).catch(() => null);
  if (!res?.ok) throw bad("เปิดรูปสลิปไม่ได้ ลองแนบใหม่");
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0];
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) throw bad("ใช้รูปสลิปแบบ JPG หรือ PNG");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_SLIP_BYTES) throw bad("รูปสลิปใหญ่เกิน 4 MB");
  return { bytes, contentType };
}

export async function submitSlip(u: User, paymentId: string, slipUrl: string): Promise<PaymentRow> {
  const cfg = paymentConfig();
  if (cfg.mode === "closed" || cfg.mode === "test") throw new HttpError(503, "Edity ยังไม่เปิดรับชำระเงิน", "payments_closed");
  const p = await myPayment(u, paymentId);
  if (p.status === "paid" || p.status === "review") return p;
  if (!takesSlip(p)) throw bad("รายการนี้ปิดแล้ว ถ้าโอนเงินไปแล้วติดต่อทีม Edity พร้อมสลิป");
  if (!(await underDailyLimit(`user:${u.id}`, "slip", 15))) throw new HttpError(429, "ส่งสลิปบ่อยเกินไป ลองใหม่พรุ่งนี้ หรือติดต่อทีม Edity");
  const image = await readSlip(u, slipUrl);
  // the same picture sent twice is caught even when nobody can read the bank's reference number
  const picture = `img:${createHash("sha256").update(image.bytes).digest("hex").slice(0, 32)}`;

  if (cfg.mode === "auto") {
    const check = await checkSlip(image, p.amountThb, cfg);
    if (check.result === "no") throw new HttpError(400, check.message, "slip");
    if (check.result === "ok") {
      await settle(p.id, { provider: "promptpay_slip", slipRef: check.ref, slipUrl });
      return myPayment(u, paymentId);
    }
    return toReview(p.id, check.ref || picture, slipUrl, check.why);
  }
  return toReview(p.id, picture, slipUrl, "");
}

/** stands in for the bank's number when nobody has read it yet: a fingerprint of the picture */
export const isPictureRef = (ref?: string) => !ref || ref.startsWith("img:");
/** one spelling for a transfer number, however it was typed or read */
export const bankRef = (ref: string) => (ref.startsWith("img:") ? ref : ref.replace(/[^0-9a-z]/gi, "").toUpperCase());

const usedSlip = () => new HttpError(409, "สลิปนี้ใช้กับรายการอื่นไปแล้ว", "slip");
/** one transfer pays for one thing: the unique index on slip_ref is the last word */
const isDuplicate = (e: unknown) => (e as { code?: string })?.code === "23505";

async function toReview(paymentId: string, slipRef: string, slipUrl: string, note: string): Promise<PaymentRow> {
  try {
    return await tx(async (q) => {
      const p = (await byKey(q, PAYMENTS, paymentId, true))!;
      if (p.status === "paid" || p.status === "review") return p;
      Object.assign(p, { status: "review", slipRef: bankRef(slipRef), slipUrl, slipAt: now(), note });
      await save(q, PAYMENTS, p);
      return p;
    });
  } catch (e) {
    throw isDuplicate(e) ? usedSlip() : e;
  }
}

/* ---------------- the money is there ---------------- */

export interface Settlement {
  provider: PaymentRow["provider"];
  slipRef?: string;
  slipUrl?: string;
  reviewedBy?: string;
}

/** marks a payment paid and hands over what was bought; calling it again changes nothing */
export async function settle(paymentId: string, s: Settlement): Promise<PaymentRow> {
  try {
    return await tx(async (q) => {
      const p = await byKey(q, PAYMENTS, paymentId, true);
      if (!p) throw notFound("รายการชำระเงิน");
      if (p.status === "paid") return p;
      Object.assign(p, { status: "paid", provider: s.provider, paidAt: now(), note: "", ...(s.slipRef ? { slipRef: bankRef(s.slipRef) } : {}), ...(s.slipUrl ? { slipUrl: s.slipUrl, slipAt: p.slipAt ?? now() } : {}) });
      const problem = await handOver(q, p);
      if (problem) Object.assign(p, { refundThb: problem.thb ?? p.amountThb, note: problem.why });
      await save(q, PAYMENTS, p);
      if (s.reviewedBy) await q`update payment_orders set reviewed_by = ${s.reviewedBy} where id = ${p.id}`;
      return p;
    });
  } catch (e) {
    throw isDuplicate(e) ? usedSlip() : e;
  }
}

/** what could not be delivered any more, and how much has to go back (missing = all of it) */
type Undelivered = { why: string; thb?: number };
const undelivered = (why: string, thb?: number): Undelivered => ({ why, thb });

/**
 * The order's money is in: work starts. False when it does not, and the money has to go back: the order
 * is no longer waiting for it, or while the slip was on its way the post or service behind it was taken
 * down, or one side blocked the other. Such an order is cancelled here, because it could never be paid again.
 */
async function startPaidOrder(q: Q, p: PaymentRow, orderId: string): Promise<{ started: boolean; thb: number }> {
  const ctx = await loadCtx(q, orderId, true);
  if (!ctx) return { started: false, thb: 0 };
  const thb = payable(ctx.o);
  if (ctx.o.status !== "awaiting_payment") return { started: false, thb };
  const why = (await madeFromRemoved(q, ctx.o)) ? "ทีม Edity นำบริการหรือประกาศของงานนี้ออกก่อนเงินเข้า" : (await chatClosed(q, ctx)) ? "ติดต่อกับอีกฝ่ายไม่ได้แล้วตอนเงินเข้า" : "";
  if (why) {
    await changeOrder(q, ctx, () => {
      push(ctx.o, "cancelled", "system", why);
      systemMessage(ctx.o, `งานนี้ไม่ได้เริ่ม เพราะ${why} ทีม Edity จะโอนเงินคืนผู้จ้างเต็มจำนวน`);
    });
    return { started: false, thb };
  }
  await changeOrder(q, ctx, () => {
    // a rehearsal payment holds no money, so it never becomes a payout
    if (p.provider !== "simulated") ctx.o.paymentId = p.id;
    startWork(ctx.o, p.provider === "simulated" ? "ชำระในโหมดทดสอบ ไม่มีการเก็บเงินจริง" : `ชำระแล้ว ฿${thb.toLocaleString()} เงินพักไว้ที่ Edity`);
  });
  return { started: true, thb };
}

/** gives the buyer what they paid for */
async function handOver(q: Q, p: PaymentRow): Promise<Undelivered | null> {
  const userId = p.userId;
  const buyer = userId ? await byKey(q, USERS, userId, true) : undefined;
  if (!userId || !buyer) return undelivered("ไม่พบบัญชีผู้ซื้อแล้ว");

  switch (p.kind) {
    case "credits": {
      const [u] = await q`update users set credits = credits + ${p.creditsGrant}, updated_at = now() where id = ${userId} returning credits`;
      await q`
        insert into credit_ledger (user_id, kind, ref, amount, charged, balance, note)
        values (${userId}, 'grant', ${`pay:${p.id}`}, ${p.creditsGrant}, ${p.creditsGrant}, ${u.credits}, ${`เติมเครดิต ฿${p.amountThb.toLocaleString()}`})`;
      return null;
    }
    case "pro_plan":
      if (withPlan(buyer).plan === "pro" && !buyer.planUntil) return undelivered("บัญชีนี้ใช้ Pro ได้ไม่มีวันหมดอายุอยู่แล้ว");
      await q`
        update users set plan = 'pro', updated_at = now(),
          plan_until = greatest(coalesce(case when plan = 'pro' then plan_until end, now()), now()) + make_interval(days => ${PLAN_DAYS})
        where id = ${userId}`;
      // the month's credits: now for a new member, or on the next monthly date for one who renews early
      await grantPlanCredits(userId, q);
      return null;
    case "employer_pro":
    case "agency_plan": {
      const to = p.kind === "agency_plan" ? "agency" : "pro";
      const e = await ensureEmployer(q, buyer, buyer.name);
      const cur = activeEmployerPlan(e.plan, e.planUntil);
      // a plan without an end date stays that way
      if (cur !== "free" && !e.planUntil) return undelivered("บัญชีนี้มีแพ็กเกจที่ไม่มีวันหมดอายุอยู่แล้ว");
      // a Pro slip confirmed after Agency was bought: Agency stays, longer by what Pro was worth
      if (cur === "agency" && to === "pro") {
        const extra = PLAN_DAYS * DAY * (EMPLOYER_PLANS.pro.priceThb / Math.max(1, EMPLOYER_PLANS.agency.priceThb));
        await q`update employers set plan_until = ${new Date(Date.parse(e.planUntil!) + extra).toISOString()}, updated_at = now() where user_id = ${userId}`;
        return null;
      }
      const leftMs = cur !== "free" && e.planUntil ? Math.max(0, Date.parse(e.planUntil) - Date.now()) : 0;
      // the unused part of a smaller plan is carried over at its own price
      const carried = cur === to ? leftMs : cur === "pro" && to === "agency" ? leftMs * (EMPLOYER_PLANS.pro.priceThb / Math.max(1, EMPLOYER_PLANS.agency.priceThb)) : 0;
      await q`update employers set plan = ${to}, plan_until = ${new Date(Date.now() + PLAN_DAYS * DAY + carried).toISOString()}, updated_at = now() where user_id = ${userId}`;
      return null;
    }
    case "ugc_pack": {
      const pack = UGC_PACKS[p.itemId as UgcPackId];
      if (!pack) return undelivered("แพ็กนี้เลิกขายแล้ว");
      await ensureEmployer(q, buyer, buyer.name);
      await q`
        insert into ugc_pack_orders (id, employer_user_id, pack_id, clips_total, price_thb, payment_order_id)
        values (${id("ugp")}, ${userId}, ${pack.id}, ${pack.clips}, ${p.amountThb}, ${p.provider === "simulated" ? null : p.id})`;
      return null;
    }
    case "style_pack": {
      const pack = await byKey(q, STYLE_PACKS, p.itemId, true);
      if (!pack || pack.removedAt) return undelivered(pack ? "ทีม Edity นำ Style Pack นี้ออกแล้ว" : "Style Pack นี้ถูกลบไปแล้ว");
      const commission = Math.round((p.amountThb * FEES.stylePackPct) / 100);
      const bought = await q`
        insert into style_pack_purchases (user_id, pack_id, price, commission) values (${userId}, ${pack.id}, ${p.amountThb}, ${commission})
        on conflict (user_id, pack_id) do nothing returning pack_id`;
      if (!bought.length) return undelivered("ซื้อ Style Pack นี้ไปแล้วก่อนหน้า");
      await q`update style_packs set sales = sales + 1 where id = ${pack.id}`;
      await addPackStyle(q, userId, pack);
      if (p.provider !== "simulated")
        await q`
          insert into payouts ${q({
            id: id("pyo"),
            user_id: pack.authorId ?? null,
            source: "style_pack",
            ref: `style_pack:${p.id}`,
            label: `ขาย Style Pack: ${pack.title}`,
            gross_thb: p.amountThb,
            fee_thb: commission,
            net_thb: p.amountThb - commission,
          })} on conflict (ref) do nothing`;
      return null;
    }
    case "order":
    case "campaign": {
      let back = 0;
      for (const orderId of p.refs) {
        const r = await startPaidOrder(q, p, orderId);
        if (!r.started) back += r.thb;
      }
      if (!back) return null;
      return undelivered("มีงานที่เริ่มไม่ได้แล้วตอนเงินเข้า ต้องโอนส่วนนั้นคืน", Math.min(back, p.amountThb));
    }
    case "job_featured": {
      const days = addon("job_featured").days;
      const r = await q`
        update jobs set featured_until = greatest(coalesce(featured_until, now()), now()) + make_interval(days => ${days}) where id = ${p.itemId} and removed_at is null returning id`;
      return r.length ? null : undelivered("ประกาศงานนี้ถูกลบหรือถูกนำออกไปแล้ว");
    }
    case "profile_boost": {
      const days = addon("profile_boost").days;
      const r = await q`
        update creators set boost_until = greatest(coalesce(boost_until, now()), now()) + make_interval(days => ${days}) where id = ${p.itemId} returning id`;
      return r.length ? null : undelivered("ไม่พบโปรไฟล์นี้แล้ว");
    }
    default:
      return undelivered("ไม่รู้จักรายการนี้");
  }
}

/** copies a pack's style into the buyer's own styles (it does not count against their style limit) */
export async function addPackStyle(q: Q, userId: string, pack: { id: string; title: string; authorName: string; dna?: unknown }) {
  const [has] = await q`select 1 from style_profiles where user_id = ${userId} and pack_id = ${pack.id}`;
  if (has) return;
  await q`
    insert into style_profiles (id, user_id, name, source_name, dna, is_default, pack_id)
    values (${id("sty")}, ${userId}, ${pack.title}, ${`Style Pack โดย ${pack.authorName}`}, ${q.json(pack.dna as never)}, false, ${pack.id})`;
}

/** an admin could not find the money, or the slip is wrong: the buyer sees `note` and may send another slip */
export async function rejectPayment(paymentId: string, adminId: string, note: string): Promise<PaymentRow> {
  return tx(async (q) => {
    const p = await byKey(q, PAYMENTS, paymentId, true);
    if (!p) throw notFound("รายการชำระเงิน");
    if (p.status !== "review") throw bad("รายการนี้ไม่ได้รอตรวจ");
    Object.assign(p, { status: "rejected", note });
    await save(q, PAYMENTS, p);
    await q`update payment_orders set reviewed_by = ${adminId} where id = ${p.id}`;
    for (const orderId of p.refs) {
      const ctx = await loadCtx(q, orderId, true);
      if (ctx?.o.status !== "awaiting_payment") continue;
      systemMessage(ctx.o, "สลิปยังไม่ผ่านการตรวจ ผู้จ้างแนบสลิปใหม่ได้ในหน้าชำระเงิน");
      await save(q, ORDERS, ctx.o);
    }
    return p;
  });
}

/** closes checkouts nobody paid (kept as history); returns how many */
export async function expirePayments(): Promise<number> {
  const r = await sql`
    update payment_orders set status = 'expired' where status = 'pending' and expires_at is not null and expires_at < now() - interval '1 day' returning id`;
  return r.length;
}

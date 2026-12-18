/**
 * Orders: the rules of a job between a buyer and a creator, shared by the marketplace, the review
 * room, campaigns and payments.
 *
 *   awaiting_payment → in_progress → draft_submitted ⇄ revision_requested
 *   draft_submitted → draft_approved → posted → completed
 *   draft_submitted → completed                  (needsPost = false: an ad-only clip)
 *   any paid state → disputed → completed | refunded   (an admin decides)
 *   awaiting_payment → cancelled
 *
 * Every change is one transaction that locks the order row (`select … for update`), so two tabs
 * pressing buttons at once cannot both win. Money:
 * - a real creator's order starts only when a payment for it is confirmed (lib/payments.ts);
 *   `paymentId` points at that payment, and finishing the order writes what the creator is owed
 *   to `payouts` exactly once
 * - orders with sample creators (seed data, nobody behind them) are a rehearsal: the buyer presses
 *   "pay" for nothing, plays the creator's side too, and no payout is written
 */
import { blobPath, blobPathname, viewableUrl } from "./blob";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, insert, ORDERS, save, USERS, type CreatorRow } from "../db/tables";
import { creatorPublic } from "./creators";
import { employerOf } from "./employers";
import { bad, forbidden, HttpError, id, int, notFound, now, str } from "./http";
import { newest, page, type Asked, type Key } from "./page";
import { activeEmployerPlan, withPlan } from "./plans";
import { paymentConfig } from "./promptpay";
import { areBlocked, blockBetween, unblocked } from "./safety";
import { madeFromRemoved, messageStands, removedPost, sourceRemoved, withoutRemoved } from "./takedown";
import { AD_RIGHTS_DAYS, FEES, orderNet, orderTotal, type CreatorContact, type CreatorProfile, type Order, type OrderAction, type OrderMessage, type OrderParty, type OrderStatus, type OrdersPage, type PageInfo, type User } from "../shared/api/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** the largest project file an order carries (its clips are separate files) */
const MAX_PROJECT_CHARS = 1_500_000;

/** an order and the creator it belongs to; the creator decides who may act */
export type Ctx = { o: Order; c: CreatorRow | undefined };

/** seed data with no account behind it */
export const isSample = (c: CreatorProfile | undefined) => !!c?.demo && !c.userId;

export function partyOf({ o, c }: Ctx, u: User): "buyer" | "creator" | null {
  if (o.buyerId === u.id) return "buyer";
  if (c?.userId === u.id) return "creator";
  return null;
}

/** the buyer may also act for a sample creator */
export function canActAs({ o, c }: Ctx, u: User, need: "buyer" | "creator") {
  if (need === "buyer") return o.buyerId === u.id;
  return c?.userId === u.id || (isSample(c) && o.buyerId === u.id);
}

/** what each side pays and receives: the same sums the web shows */
export const payable = orderTotal;
export const creatorNet = orderNet;
/** ad rights: only the lengths on offer; anything else rounds down to one of them */
export const adDays = (v: unknown) => AD_RIGHTS_DAYS.reduce<number>((best, d) => (d <= int(v, 0) ? d : best), 0);

export const systemMessage = (o: Order, text: string) => void o.messages.push({ id: id("msg"), at: now(), from: "system", text });

export function push(o: Order, status: OrderStatus, by: OrderParty, note?: string) {
  o.status = status;
  o.events.push({ at: now(), status, by, note });
}

const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

/** money is in: work starts. The clock runs from now, or from when the product arrives */
export function startWork(o: Order, note: string) {
  o.contactUnlocked = true;
  o.buyerAgreedAt ??= now();
  if (!o.sendsProduct) o.dueAt = new Date(Date.now() + o.days * DAY).toISOString();
  push(o, "in_progress", "buyer", note);
}

/** the buyer accepts the draft; an ad-only clip is finished right there */
function approve(o: Order, by: OrderParty, note: string) {
  o.autoAt = undefined;
  if (o.needsPost === false) push(o, "completed", by, note);
  else push(o, "draft_approved", by, note);
}

/** a draft is in: the buyer has 72 hours before it counts as approved */
function draftIn(o: Order, link: string, note: string) {
  if (o.termsText && !o.creatorAgreedAt) throw bad("กดยืนยันข้อตกลงของงานนี้ก่อนส่งร่าง");
  o.deliveries.push({ at: now(), kind: "draft", link, note });
  push(o, "draft_submitted", "creator", note);
  o.autoAt = inHours(FEES.autoApproveHours);
}

/** steps that happen by themselves when the buyer goes quiet (72 h); true when something changed */
function sweep(o: Order): boolean {
  if (!o.autoAt || Date.parse(o.autoAt) > Date.now()) return false;
  if (o.status === "draft_submitted") approve(o, "system", "อนุมัติร่างอัตโนมัติ เพราะไม่มีการตอบกลับภายใน 72 ชั่วโมง");
  else if (o.status === "posted") {
    push(o, "completed", "system", "ยืนยันโพสต์อัตโนมัติ เพราะไม่มีการตอบกลับภายใน 72 ชั่วโมง");
    o.autoAt = undefined;
  } else {
    o.autoAt = undefined;
  }
  return true;
}

/** runs once, right after an order became completed: the creator's record and the money they are owed */
async function onCompleted(q: Q, { o, c }: Ctx) {
  const [{ n }] = await q`
    select count(*)::int as n from orders
    where id <> ${o.id} and buyer_id = ${o.buyerId} and creator_id = ${o.creatorId} and status = 'completed'`;
  // on time = the first draft came before its deadline; orders from before deadlines were kept do not count
  const [t] = await q`
    select count(*)::int as all_n, count(*) filter (where (deliveries->0->>'at')::timestamptz <= due_at)::int as ok_n
    from orders where creator_id = ${o.creatorId} and status = 'completed' and due_at is not null and jsonb_array_length(deliveries) > 0`;
  await q`
    update creators
    set completed_orders = completed_orders + 1, repeat_clients = repeat_clients + ${n === 1 ? 1 : 0}
        ${t.all_n ? q`, on_time_pct = ${Math.round((100 * t.ok_n) / t.all_n)}` : q``}
    where id = ${o.creatorId}`;
  if (o.serviceId) await q`update services set orders = orders + 1 where id = ${o.serviceId}`;
  if (o.paymentId) await owe(q, { o, c });
}

/** writes what the creator of a paid, finished order is owed (once: payouts.ref is unique) */
async function owe(q: Q, { o, c }: Ctx) {
  // a hire paid from a prepaid pack brought in one clip's share of the pack
  const [pack] = await q`select price_thb, clips_total from ugc_pack_orders where payment_order_id = ${o.paymentId!}`;
  const gross = pack ? Math.round(Number(pack.price_thb) / Number(pack.clips_total)) : payable(o);
  const net = creatorNet(o);
  await q`
    insert into payouts ${q({
      id: id("pyo"),
      user_id: c?.userId ?? null,
      source: "order",
      ref: `order:${o.id}`,
      label: o.title,
      gross_thb: Math.max(gross, net),
      fee_thb: Math.max(0, gross - net),
      net_thb: net,
    })} on conflict (ref) do nothing`;
}

export async function loadCtx(q: Q, orderId: string | undefined, lock = false): Promise<Ctx | undefined> {
  const o = await byKey(q, ORDERS, orderId, lock);
  if (!o) return undefined;
  return { o, c: await byKey(q, CREATORS, o.creatorId) };
}

/** inside a transaction: applies any due automatic step, runs `fn`, saves, and settles a finished order */
export async function changeOrder<T>(q: Q, ctx: Ctx, fn: () => T | Promise<T>): Promise<T> {
  const before = ctx.o.status;
  sweep(ctx.o);
  const out = await fn();
  await save(q, ORDERS, ctx.o);
  if (ctx.o.status === "completed" && before !== "completed") await onCompleted(q, ctx);
  return out;
}

/** locks an order the user is a party of, and changes it with `fn` */
export async function withOrder<T>(orderId: string, u: User, fn: (ctx: Ctx, q: Q) => T | Promise<T>, opts: { buyerOnly?: boolean } = {}) {
  return tx(async (q) => {
    const ctx = await loadCtx(q, orderId, true);
    if (!ctx || !partyOf(ctx, u) || (opts.buyerOnly && ctx.o.buyerId !== u.id)) throw notFound("ออเดอร์");
    const out = await changeOrder(q, ctx, () => fn(ctx, q));
    return { ctx, out };
  });
}

/** catches up orders whose 72 h timer ran out, each in its own short transaction; returns how many */
export async function sweepOrders(ids: string[]): Promise<number> {
  let n = 0;
  for (const oid of ids)
    await tx(async (q) => {
      const ctx = await loadCtx(q, oid, true);
      if (!ctx?.o.autoAt || Date.parse(ctx.o.autoAt) > Date.now()) return;
      await changeOrder(q, ctx, () => undefined);
      n++;
    });
  return n;
}

/* ---------------- what each side sees ---------------- */

const APPROVED: OrderStatus[] = ["draft_approved", "posted", "completed"];
/** the buyer has accepted the draft: the real files and the project are theirs to open */
export const isApproved = (o: Order) => APPROVED.includes(o.status);

/** an order for a list: no project file */
export function orderBrief(o: Order): Order {
  const { editableProject, ...rest } = o;
  return { ...rest, ...(editableProject ? { hasProject: true } : {}) };
}

/** every column of an order except the project file, for lists */
const orderListColumns = ORDERS.cols.map(([, col]) => col).filter((col) => col !== "editable_project");

/* whose move it is, in SQL. The screens say the same in words: `nextOf` on the web, `employerNext` and
   `creatorNext` in the apps. A change there has to come here too, or the counts stop matching the rows */
const overSql = sql`o.status in ('completed', 'cancelled', 'refunded')`;
/** an order that a block or a takedown stopped before payment waits for nobody (`isStuck` on the web, `stuck` in the apps) */
const buyerMoves = (u: User) => sql`((o.status = 'awaiting_payment' and ${unblocked(u, sql`c.user_id`)} and not ${sourceRemoved("o")})
  or o.status in ('draft_submitted', 'posted')
  or (o.status in ('in_progress', 'revision_requested') and o.sends_product and o.product_received_at is null and o.tracking_no = ''))`;
const adCodeMissing = sql`(o.spark_ads_days > 0 and o.needs_post and o.spark_code = '')`;
const creatorMoves = sql`(case o.status
  when 'in_progress' then (o.terms_text <> '' and o.creator_agreed_at is null) or not o.sends_product or o.product_received_at is not null or o.tracking_no <> ''
  when 'revision_requested' then true
  when 'draft_approved' then true
  when 'posted' then ${adCodeMissing}
  when 'completed' then ${adCodeMissing} or (o.editable_handoff and o.editable_project is null)
  else false end)`;

/** messages that come along with an order in a list: enough for the last line and the unread count */
const LIST_MESSAGES = 30;

/** one page of the orders a person buys or works on: what the parameters mean is at `OrdersPage` in the API types */
export async function ordersOf(u: User, ask: Asked & { side?: string; state?: string; sort?: string; chats?: string }): Promise<OrdersPage> {
  const buying = sql`o.buyer_id = ${u.id}`;
  const selling = sql`(c.user_id = ${u.id} and o.buyer_id <> ${u.id})`;
  const from = sql`orders o left join creators c on c.id = o.creator_id`;
  const closed = sql`(not ${unblocked(u, sql`case when o.buyer_id = ${u.id} then c.user_id else o.buyer_id end`)})`;
  // `chats=1`: a closed chat is no conversation, but paid work in it goes on and must not be missed
  const chats = ask.chats === "1";
  const mine = sql`((o.buyer_id = ${u.id} or c.user_id = ${u.id}) ${chats ? sql`and not (${closed} and (o.status = 'awaiting_payment' or ${overSql}))` : sql``})`;
  const waiting = sql`(case when ${buying} then ${buyerMoves(u)} else ${creatorMoves} end)`;
  const done = sql`(${overSql} and not ${waiting})`;

  // the 72 hours of some may have run out since anyone looked: their next step comes first, then the list
  const due = await sql`select o.id from ${from} where ${mine} and o.auto_at <= now() order by o.auto_at limit 200`;
  if (due.length) await sweepOrders(due.map((r) => String(r.id)));

  const side = ask.side === "buyer" ? buying : ask.side === "creator" ? selling : sql`true`;
  const states: Record<string, typeof side> = {
    waiting,
    moving: sql`(not ${waiting} and not ${overSql})`,
    done,
    open: sql`not ${overSql}`,
    drafting: sql`o.status in ('in_progress', 'revision_requested')`,
    finished: sql`o.status in ('completed', 'refunded')`,
  };
  const state = ask.state && Object.hasOwn(states, ask.state) ? states[ask.state] : sql`true`;
  const newestFirst: Key = { by: sql`o.created_at`, type: "time", desc: true };
  const sorts: Record<string, Key[]> = {
    created: [newestFirst],
    turn: [{ by: sql`(case when ${waiting} then 0 when ${overSql} then 2 else 1 end)`, type: "number" }, newestFirst],
    activity: [
      { by: done, type: "bool" },
      { by: sql`greatest(o.created_at, (o.events->-1->>'at')::timestamptz, (o.messages->-1->>'at')::timestamptz)`, type: "time", desc: true },
    ],
  };
  const sort = ask.sort && Object.hasOwn(sorts, ask.sort) ? ask.sort : "created";

  const [{ rows, ...more }, [n]] = await Promise.all([
    page(ask, {
      name: `orders.${sort}${chats ? ".chats" : ""}`,
      max: 200,
      select: sql`${sql(orderListColumns.map((col) => `o.${col}`))}, (o.editable_project is not null) as has_project,
        c.user_id as creator_user, coalesce(c.demo, false) as creator_demo,
        (o.status = 'awaiting_payment' and ${sourceRemoved("o")}) as source_removed, ${closed} as chat_closed`,
      from,
      where: sql`${mine} and ${side} and ${state}`,
      // closed chats last, in one piece while the list grows
      order: [...(chats ? [{ by: closed, type: "bool" } satisfies Key] : []), ...sorts[sort], { by: sql`o.id`, type: "text" }],
    }),
    sql`
      select count(*) filter (where ${side} and ${waiting})::int as waiting,
             count(*) filter (where ${side} and not ${waiting} and not ${overSql})::int as moving,
             count(*) filter (where ${side} and ${done})::int as done,
             count(*) filter (where ${buying})::int as buying,
             count(*) filter (where ${selling})::int as selling
      from ${from} where ${mine}`,
  ]);
  const items = rows.map((r) => {
    const o = fromRow(ORDERS, r);
    // a sample creator's side is the buyer's to play, and so is what it wrote
    const wrote = (who: "buyer" | "creator") => (who === "buyer" ? o.buyerId === u.id : r.creator_user ? r.creator_user === u.id : !!r.creator_demo);
    const { messages, review } = withoutRemoved(o, wrote);
    return {
      ...orderBrief(o),
      review,
      // a closed chat stays empty, whatever was asked for
      messages: r.chat_closed ? [] : ask.limit ? messages.slice(-LIST_MESSAGES) : messages,
      ...(r.has_project ? { hasProject: true } : {}),
      ...(r.source_removed ? { sourceRemoved: true } : {}),
      ...(r.chat_closed ? { chatClosed: true } : {}),
    };
  });
  return { items, ...more, counts: { waiting: n.waiting, moving: n.moving, done: n.done, buying: n.buying, selling: n.selling } };
}

/** the brief behind an order: the job post or campaign it came from */
async function briefOf(o: Order) {
  const [r] = o.campaignId
    ? await sql`select title, brief, goal, evergreen, three_hooks from campaigns where id = ${o.campaignId}`
    : o.jobId
      ? await sql`select title, body, smart_brief as brief, goal, evergreen, three_hooks from jobs where id = ${o.jobId}`
      : [];
  if (!r) return undefined;
  return { title: String(r.title), body: String(r.body ?? ""), goal: String(r.goal), evergreen: !!r.evergreen, threeHooks: !!r.three_hooks, details: (r.brief ?? {}) as Record<string, unknown> };
}

/** links inside a stored project open through signed URLs, like every other file of the order */
function signedProject(project: Record<string, unknown>, folder: string) {
  const assets = Array.isArray(project.assets) ? (project.assets as Record<string, unknown>[]) : [];
  return { ...project, assets: assets.map((a) => (typeof a.url === "string" ? { ...a, url: viewableUrl(a.url, folder) } : a)) };
}

/** `chat` = how many of the newest messages come along; without it all of them, as before there were pages */
export async function orderView(ctx: Ctx, u: User, chat?: number) {
  const { o, c } = ctx;
  const party = partyOf(ctx, u);
  // an admin who settles a dispute is no party, and sees the chat as it is
  const block = await blockBetween(sql, party ? u.id : undefined, party === "buyer" ? c?.userId : o.buyerId);
  const wrote = (who: "buyer" | "creator") => !party || canActAs(ctx, u, who);
  const { review } = withoutRemoved(o, wrote);
  // a closed chat has no page at all, so there is no cursor into it either
  const { items: messages, ...messagesPage }: { items: OrderMessage[] } & PageInfo = newest("messages", block.closed ? [] : o.messages, chat ?? Infinity, undefined, messageStands(wrote));
  // what the creator chose to share with paying buyers (Creator Hub → profile)
  let reach: Partial<CreatorContact> = {};
  if (o.contactUnlocked && c && party === "buyer" && !block.closed) {
    const [r] = await sql`select contact from creators where id = ${c.id}`;
    reach = (r?.contact ?? {}) as Partial<CreatorContact>;
  }
  // files in a private Blob store open through signed links that expire
  const folder = blobPath("orders", o.id);
  const deliveries = o.deliveries.map((d) => ({ ...d, link: viewableUrl(d.link, folder) }));
  const projectOpen = !!o.editableProject && (canActAs(ctx, u, "creator") || isApproved(o));
  const stopped = o.status === "awaiting_payment" && (await madeFromRemoved(sql, o));
  return {
    order: {
      ...orderBrief(o),
      review,
      messages,
      ...(stopped ? { sourceRemoved: true } : {}),
      ...(block.closed ? { chatClosed: true, ...(block.mine ? { blockId: block.mine } : {}) } : {}),
      deliveries,
      ...(projectOpen ? { editableProject: signedProject(o.editableProject!, folder) } : {}),
    },
    /** GET /v1/market/orders/:id/messages?cursor= goes on from here, towards older ones */
    messagesPage,
    party,
    actingAsDemoCreator: isSample(c) && o.buyerId === u.id,
    /** "pay" is a button (a rehearsal); otherwise checkout takes real money */
    freePay: isSample(c) || paymentConfig().mode === "test",
    payable: payable(o),
    creatorNet: creatorNet(o),
    creator: c ? creatorPublic(c) : undefined,
    brief: await briefOf(o),
    contact:
      o.contactUnlocked && c && !block.closed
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

/* ---------------- making an order ---------------- */

export interface NewOrder {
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
  campaignId?: string;
  note?: string;
  isByoc?: boolean;
  editableHandoff?: boolean;
  sparkAdsDays?: number;
  sendsProduct?: boolean;
  needsPost?: boolean;
  /** anything the brand wrote on top of the standard terms */
  extraTerms?: string;
  /** the creator already accepted this scope (their own offer, invitation or deal link) */
  creatorAgreed?: boolean;
  /** hired from a prepaid pack: already paid, the pack covers the brand's side */
  prepaid?: { paymentId: string; note: string };
}

/** the agreement both sides accept: short, in plain words, always the same order */
function termsOf(a: NewOrder, sparkDays: number): string {
  const lines = [
    `1. งานที่ส่ง: ${a.deliverables.length ? a.deliverables.join(" / ") : a.packageName}`,
    `2. ส่งร่างแรกภายใน ${a.days} วัน นับจาก${a.sendsProduct ? "วันที่ครีเอเตอร์กดรับสินค้า" : "วันที่ชำระเงิน"} ขอแก้ได้ ${a.revisions} รอบ`,
    a.needsPost === false ? "3. คลิปนี้แบรนด์นำไปใช้เอง ครีเอเตอร์ไม่ต้องลงโพสต์" : "3. ครีเอเตอร์ลงโพสต์หลังแบรนด์อนุมัติร่างแล้วเท่านั้น",
    sparkDays > 0 ? `4. แบรนด์ใช้คลิปนี้ยิงแอดได้ ${sparkDays} วัน หลังจากนั้นต้องตกลงกันใหม่` : "4. ไม่รวมสิทธิ์นำคลิปไปยิงแอด",
    `5. เงินพักไว้ที่ Edity จนงานเสร็จ ถ้าแบรนด์ไม่ตอบภายใน ${FEES.autoApproveHours} ชั่วโมงหลังส่งงาน ถือว่าอนุมัติ`,
  ];
  const extra = str(a.extraTerms, 3000);
  return extra ? `${lines.join("\n")}\n\nเพิ่มเติมจากแบรนด์\n${extra}` : lines.join("\n");
}

export async function newOrder(q: Q, a: NewOrder): Promise<Order> {
  // every way to hire someone ends here: a service, an offer, a campaign, a deal link
  if (await areBlocked(q, a.buyer.id, a.creator.userId)) throw notFound("ครีเอเตอร์");
  if (await madeFromRemoved(q, a)) throw a.serviceId ? notFound("บริการ") : removedPost();
  // creator: 2% for a client they brought, 5% on Pro, else 10%. Buyer: 0% for BYOC or a pack, 2.5% on a paid plan, else 5%
  const owner = a.creator.userId ? withPlan(await byKey(q, USERS, a.creator.userId)) : undefined;
  const creatorPct = a.isByoc ? FEES.byocPct : owner?.plan === "pro" ? FEES.creatorProPct : FEES.creatorPct;
  const emp = await employerOf(q, a.buyer.id);
  const paidPlan = activeEmployerPlan(emp?.plan, emp?.planUntil) !== "free";
  const buyerPct = a.isByoc || a.prepaid ? 0 : paidPlan ? FEES.buyerProPct : FEES.buyerPct;
  const handoff = a.editableHandoff ? FEES.editableHandoffThb : 0;
  const sparkAdsDays = adDays(a.sparkAdsDays);
  const at = now();

  const o: Order = {
    id: id("ord"),
    buyerId: a.buyer.id,
    buyerName: emp?.name || a.buyer.name,
    creatorId: a.creator.id,
    creatorName: a.creator.name,
    serviceId: a.serviceId,
    jobId: a.jobId,
    proposalId: a.proposalId,
    campaignId: a.campaignId,
    title: a.title,
    packageName: a.packageName,
    deliverables: a.deliverables,
    price: a.price,
    buyerFee: Math.round(((a.price + handoff) * buyerPct) / 100),
    creatorFee: Math.round((a.price * creatorPct) / 100),
    days: a.days,
    revisionsAllowed: a.revisions,
    revisionsUsed: 0,
    status: "awaiting_payment",
    events: [{ at, status: "awaiting_payment", by: "buyer", note: "สร้างออเดอร์" }],
    deliveries: [],
    messages: [],
    contactUnlocked: false,
    isByoc: !!a.isByoc,
    editableHandoff: !!a.editableHandoff,
    sparkAdsDays,
    sparkCode: "",
    sendsProduct: !!a.sendsProduct,
    needsPost: a.needsPost !== false,
    trackingNo: "",
    carrier: "",
    termsText: termsOf(a, sparkAdsDays),
    buyerAgreedAt: at,
    ...(a.creatorAgreed ? { creatorAgreedAt: at } : {}),
    createdAt: at,
  };
  if (a.note) o.messages.push({ id: id("msg"), at, from: "buyer", text: a.note });
  systemMessage(o, `ค่าบริการฝั่งผู้จ้าง ${buyerPct}% · ฝั่งครีเอเตอร์ ${creatorPct}% · เงินพักไว้ที่ Edity จนงานเสร็จ`);
  if (a.prepaid) {
    o.paymentId = a.prepaid.paymentId || undefined;
    startWork(o, a.prepaid.note);
  }
  // product for a post, no fee: there is nothing to pay, so work starts right away
  else if (payable(o) <= 0) startWork(o, "งานแลกสินค้า ไม่มีค่าจ้าง เริ่มงานได้เลย");
  return insert(q, ORDERS, o);
}

/* ---------------- what people press ---------------- */

const LINK = /^https?:\/\/\S+$/i;

export interface ActionBody {
  note?: string;
  link?: string;
  trackingNo?: string;
  carrier?: string;
  sparkCode?: string;
  editableProject?: Record<string, unknown>;
}

/** a project handed to the buyer: the editor's own JSON, whose files are in this order's folder */
function cleanProject(p: unknown, orderId: string): Record<string, unknown> {
  if (!p || typeof p !== "object" || Array.isArray(p)) throw bad("ไม่พบข้อมูลโปรเจกต์");
  const project = p as Record<string, unknown>;
  if (!Array.isArray(project.assets) || !Array.isArray(project.tracks) || !Array.isArray(project.clips)) throw bad("ไฟล์โปรเจกต์ไม่ครบ ลองแนบใหม่");
  if (JSON.stringify(project).length > MAX_PROJECT_CHARS) throw bad("โปรเจกต์นี้ใหญ่เกินไป ลบชั้นที่ไม่ใช้แล้วลองใหม่");
  const folder = `${blobPath("orders", orderId)}/`;
  for (const a of project.assets as { source?: string; url?: string }[])
    if (a.source === "upload" && !blobPathname(String(a.url ?? ""))?.startsWith(folder)) throw bad("ไฟล์ในโปรเจกต์ยังอัปโหลดไม่ครบ ลองแนบใหม่");
  return project;
}

/** applies one action to the order in memory */
export function act(ctx: Ctx, u: User, action: OrderAction, b: ActionBody): void {
  const { o } = ctx;
  const note = str(b.note, 1000);
  const link = str(b.link, 400);
  const need = (who: "buyer" | "creator") => {
    if (!canActAs(ctx, u, who)) throw forbidden(who === "buyer" ? "ขั้นนี้ผู้จ้างเป็นคนกด" : "ขั้นนี้ครีเอเตอร์เป็นคนกด");
  };
  const from = (...s: OrderStatus[]) => {
    if (!s.includes(o.status)) throw bad("ทำรายการนี้ในสถานะปัจจุบันไม่ได้");
  };
  const side = (): "buyer" | "creator" => (o.buyerId === u.id ? "buyer" : "creator");
  const say = (who: "buyer" | "creator", text: string) => void o.messages.push({ id: id("msg"), at: now(), from: who, text });

  switch (action) {
    case "pay":
      need("buyer");
      from("awaiting_payment");
      // real money never comes through here: see lib/payments.ts
      if (!isSample(ctx.c) && paymentConfig().mode !== "test") throw new HttpError(402, "ชำระผ่าน PromptPay ก่อน งานจึงจะเริ่ม", "payment");
      startWork(o, isSample(ctx.c) ? "ซ้อมจ่าย (ครีเอเตอร์ตัวอย่าง ไม่มีการเก็บเงินจริง)" : "ชำระในโหมดทดสอบ ไม่มีการเก็บเงินจริง");
      return;
    case "accept_terms": {
      const who = o.buyerId === u.id && !o.buyerAgreedAt ? "buyer" : "creator";
      need(who);
      from("awaiting_payment", "in_progress", "draft_submitted", "revision_requested");
      if (who === "buyer") o.buyerAgreedAt = now();
      else o.creatorAgreedAt ??= now();
      return;
    }
    case "set_tracking":
      need("buyer");
      from("in_progress", "revision_requested");
      if (!str(b.trackingNo, 60)) throw bad("ใส่เลขพัสดุก่อนบันทึก");
      o.trackingNo = str(b.trackingNo, 60);
      o.carrier = str(b.carrier, 40);
      // telling them about a parcel makes it part of the deal, also when the brief did not say so
      if (!o.sendsProduct) {
        o.sendsProduct = true;
        if (!o.deliveries.length) o.dueAt = undefined;
      }
      say("buyer", `ส่งสินค้าแล้ว ${[o.carrier, o.trackingNo].filter(Boolean).join(" ")}`);
      return;
    case "confirm_received":
      need("creator");
      from("in_progress", "revision_requested");
      if (o.productReceivedAt) return;
      o.productReceivedAt = now();
      o.dueAt = new Date(Date.now() + o.days * DAY).toISOString();
      say("creator", "ได้รับสินค้าแล้ว เริ่มถ่ายตามบรีฟ");
      return;
    case "submit_spark_code":
      need("creator");
      from("draft_approved", "posted", "completed");
      if (!str(b.sparkCode, 160)) throw bad("วางรหัสโฆษณาจาก TikTok ก่อนบันทึก");
      o.sparkCode = str(b.sparkCode, 160);
      say("creator", "แนบรหัสโฆษณา (Spark Ads) แล้ว");
      return;
    case "handoff_project":
      need("creator");
      from("in_progress", "draft_submitted", "revision_requested", "draft_approved", "posted", "completed");
      o.editableProject = cleanProject(b.editableProject, o.id);
      say("creator", "แนบไฟล์โปรเจกต์ Edity แล้ว แบรนด์เปิดแก้ต่อได้หลังอนุมัติร่าง");
      return;
    case "submit_draft":
      need("creator");
      from("in_progress", "revision_requested");
      if (!LINK.test(link)) throw bad("แนบลิงก์ร่าง (ขึ้นต้นด้วย https://)");
      draftIn(o, link, note || "ส่งร่างให้ตรวจ");
      return;
    case "request_revision":
      need("buyer");
      from("draft_submitted");
      if (o.revisionsUsed >= o.revisionsAllowed) throw bad(`ขอแก้ครบ ${o.revisionsAllowed} รอบตามข้อตกลงแล้ว อนุมัติงานหรือคุยในแชตเพื่อเพิ่มรอบแก้`);
      if (note.length < 5) throw bad("บอกจุดที่อยากให้แก้สั้น ๆ");
      o.revisionsUsed++;
      o.autoAt = undefined;
      push(o, "revision_requested", "buyer", note);
      return;
    case "approve_draft":
      need("buyer");
      from("draft_submitted");
      approve(o, "buyer", note || (o.needsPost === false ? "อนุมัติงาน ปิดออเดอร์" : "อนุมัติร่าง ลงโพสต์ได้"));
      return;
    case "submit_post":
      need("creator");
      from("draft_approved");
      if (!LINK.test(link)) throw bad("แนบลิงก์โพสต์จริง (ขึ้นต้นด้วย https://)");
      o.deliveries.push({ at: now(), kind: "post", link, note });
      push(o, "posted", "creator", note || "ลงโพสต์แล้ว");
      o.autoAt = inHours(FEES.autoApproveHours);
      return;
    case "confirm_post":
      need("buyer");
      from("posted");
      o.autoAt = undefined;
      push(o, "completed", "buyer", "ยืนยันโพสต์ ปิดงาน");
      return;
    case "cancel":
      from("awaiting_payment");
      if (!canActAs(ctx, u, "buyer") && !canActAs(ctx, u, "creator")) throw forbidden();
      push(o, "cancelled", side(), note || "ยกเลิกก่อนชำระเงิน");
      return;
    case "dispute":
      from("in_progress", "draft_submitted", "revision_requested", "draft_approved", "posted");
      if (!canActAs(ctx, u, "buyer") && !canActAs(ctx, u, "creator")) throw forbidden();
      if (note.length < 10) throw bad("อธิบายปัญหาอย่างน้อย 10 ตัวอักษร");
      o.autoAt = undefined;
      push(o, "disputed", side(), note);
      systemMessage(o, isSample(ctx.c) ? "นี่คืองานซ้อมกับครีเอเตอร์ตัวอย่าง จึงไม่มีทีมงานมาตัดสิน" : "ทีม Edity รับเรื่องแล้ว เงินยังพักไว้จนกว่าจะตัดสิน");
      return;
    default:
      throw bad("ไม่รู้จักคำสั่งนี้");
  }
}

/** the creator sends a review link as the draft of this order (first time, or a new round) */
export function submitReviewLink(ctx: Ctx, u: User, token: string, note: string) {
  if (!canActAs(ctx, u, "creator")) throw forbidden("เฉพาะครีเอเตอร์ของงานนี้ส่งร่างได้");
  if (!["in_progress", "revision_requested"].includes(ctx.o.status)) throw bad("งานนี้ยังไม่ถึงขั้นส่งร่าง หรือส่งไปแล้ว");
  ctx.o.reviewToken = token;
  draftIn(ctx.o, `/review/${token}`, note);
}

/** an admin settles a dispute: the creator is paid, or the buyer gets the money back */
export function settleDispute(o: Order, outcome: "release" | "refund", note: string) {
  if (o.status !== "disputed") throw bad("ออเดอร์นี้ไม่ได้รอตัดสิน");
  push(o, outcome === "release" ? "completed" : "refunded", "system", note);
  systemMessage(o, outcome === "release" ? "ทีม Edity ตัดสินให้ปล่อยเงินแก่ครีเอเตอร์" : "ทีม Edity ตัดสินให้คืนเงินผู้จ้าง");
}

/** a slip for this order is waiting for an admin: the order must not be cancelled meanwhile */
export async function slipInReview(q: Q, orderId: string): Promise<boolean> {
  const [p] = await q`select 1 from payment_orders where status = 'review' and refs @> jsonb_build_array(${orderId}::text) limit 1`;
  return !!p;
}

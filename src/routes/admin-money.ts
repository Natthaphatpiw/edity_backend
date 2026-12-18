/**
 * /v1/admin/money/*: everything about money that a person has to decide. Admins only.
 *
 *   GET   /                          slips to check, payments with no slip, payouts to transfer, refunds, disputes
 *   GET   /list/:name?cursor=        the rest of one of those lists: review, recent, unpaid, payouts, disputes
 *   GET   /orders/:id                one order as both sides see it (read-only, logged)
 *   POST  /payments/:id/confirm      { bankRef? }  the money is in the account: hands over what was bought
 *   POST  /payments/:id/reject       { note }      the buyer sees the note and may send another slip
 *   POST  /payments/:id/refunded     { ref }       the refund that was due has been transferred back
 *   POST  /payouts/:id/paid          { transferRef, whtThb? }
 *   POST  /payouts/:id/void          { note }      nothing is owed after all
 *   POST  /orders/:id/settle         { outcome: "release" | "refund", note }
 *   GET   /royalties?month=YYYY-MM   paid templates finished by Pro members that month
 *   POST  /royalties                 { month, poolThb }  writes one payout per author (once a month)
 *
 * Edity moves no money by itself: transfers are made in the bank app and recorded here. Every
 * change is written to admin_actions.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, fromRow, PAYMENTS, PAYOUTS, save, type PaymentRow } from "../db/tables";
import { requireAdmin } from "../lib/admin";
import type { Env } from "../lib/auth";
import { blobPath, viewableUrl } from "../lib/blob";
import { returnPackClip } from "../lib/campaigns";
import { bad, id, int, notFound, now, str, toResponse } from "../lib/http";
import { changeOrder, loadCtx, orderView, payable, settleDispute } from "../lib/orders";
import { bankRef, isPictureRef, paymentView, rejectPayment, settle } from "../lib/payments";
import { asked, page, type Asked, type Key, type PageQuery, type Piece } from "../lib/page";
import { paymentConfig } from "../lib/promptpay";
import { readHeld } from "../lib/revenue";
import { FEES, type AdminDispute, type AdminMoney, type AdminMoneyList, type AdminOrder, type AdminPayment, type AdminPayout, type AdminRoyalties, type CreatorTaxInfo } from "../shared/api/types";

type Row = Record<string, unknown>;

const log = (q: Q, adminId: string, userId: unknown, action: string, detail: Row) =>
  q`insert into admin_actions (admin_id, target_user_id, action, detail) values (${adminId}, ${(userId as string) ?? null}, ${action}, ${q.json(detail as never)})`;

const person = (r: Row) => (r.user_id ? { id: String(r.user_id), name: String(r.u_name ?? ""), email: String(r.u_email ?? "") } : null);

function paymentRow(r: Row): AdminPayment {
  const p = fromRow(PAYMENTS, r);
  return {
    ...paymentView(p),
    user: person(r),
    ...(p.slipUrl && p.userId ? { slipUrl: viewableUrl(p.slipUrl, blobPath("docs", p.userId)) } : {}),
    ...(isPictureRef(p.slipRef) ? {} : { slipRef: p.slipRef }),
    ...(p.slipAt ? { slipAt: p.slipAt } : {}),
    refundThb: p.refundThb,
    refundedThb: p.refundedThb,
  };
}

function payoutRow(r: Row): AdminPayout {
  const { userId: _u, ...p } = fromRow(PAYOUTS, r);
  return { ...p, user: person(r), account: (r.tax_info as CreatorTaxInfo | null) ?? null };
}

async function onePayment(paymentId: string): Promise<AdminPayment> {
  const [r] = await sql`select p.*, u.name as u_name, u.email as u_email from payment_orders p left join users u on u.id = p.user_id where p.id = ${paymentId}`;
  if (!r) throw notFound("รายการชำระเงิน");
  return paymentRow(r);
}

function disputeRow(r: Row): AdminDispute {
  const last = [...((r.events as { at: string; status: string; note?: string }[]) ?? [])].reverse().find((e) => e.status === "disputed");
  return {
    id: String(r.id),
    title: String(r.title),
    buyerName: String(r.buyer_name),
    creatorName: String(r.creator_name),
    amountThb: Number(r.price) + Number(r.buyer_fee) + (r.editable_handoff ? FEES.editableHandoffThb : 0),
    note: last?.note ?? "",
    at: last?.at ?? new Date(r.created_at as string).toISOString(),
    ...(r.payment_id ? { paymentId: String(r.payment_id) } : {}),
  };
}

const paymentList = (where: Piece, max: number, order: Key[]) => ({
  query: {
    max,
    select: sql`p.*, u.name as u_name, u.email as u_email`,
    from: sql`payment_orders p left join users u on u.id = p.user_id`,
    where,
    order: [...order, { by: sql`p.id`, type: "text" } satisfies Key],
  },
  row: paymentRow as (r: Row) => AdminPayment | AdminPayout | AdminDispute,
});

/** the five lists of the money page; each goes on at GET /list/:name?cursor= */
const LISTS: Record<AdminMoneyList, { query: Omit<PageQuery, "name">; row: (r: Row) => AdminPayment | AdminPayout | AdminDispute }> = {
  review: paymentList(sql`p.status = 'review'`, 200, [{ by: sql`coalesce(p.slip_at, p.created_at)`, type: "time" }]),
  // a refund that is still due stays on top
  recent: paymentList(sql`(p.status in ('paid', 'rejected') or p.refund_thb > p.refunded_thb)`, 60, [
    { by: sql`(p.refund_thb > p.refunded_thb)`, type: "bool", desc: true },
    { by: sql`coalesce(p.paid_at, p.created_at)`, type: "time", desc: true },
  ]),
  // opened in the last two weeks and never answered with a slip: the money may still have come in
  unpaid: paymentList(sql`p.status in ('pending', 'expired') and p.provider <> 'simulated' and p.created_at > now() - interval '14 days'`, 60, [{ by: sql`p.created_at`, type: "time", desc: true }]),
  payouts: {
    query: {
      max: 200,
      select: sql`y.*, u.name as u_name, u.email as u_email, cr.tax_info`,
      from: sql`payouts y left join users u on u.id = y.user_id left join creators cr on cr.id = u.creator_id`,
      order: [
        { by: sql`(y.status = 'pending')`, type: "bool", desc: true },
        // what waits longest first, then what was closed last
        { by: sql`(case when y.status = 'pending' then 1 else -1 end * extract(epoch from y.created_at))::float8`, type: "number" },
        { by: sql`y.id`, type: "text" },
      ],
    },
    row: payoutRow,
  },
  disputes: {
    query: {
      max: 100,
      select: sql`o.*`,
      from: sql`orders o join creators cr on cr.id = o.creator_id`,
      where: sql`o.status = 'disputed' and not (cr.demo and cr.user_id is null)`,
      order: [
        { by: sql`o.created_at`, type: "time" },
        { by: sql`o.id`, type: "text" },
      ],
    },
    row: disputeRow,
  },
};

async function listOf(name: AdminMoneyList, ask: Asked = {}) {
  const { query, row } = LISTS[name];
  const { rows, ...more } = await page(ask, { name: `money.${name}`, ...query });
  return { items: rows.map(row), ...more };
}

const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const thaiMonth = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);

/**
 * Each Pro member's month is worth the same, split between the templates they finished clips with.
 * One member opening hundreds of templates of a friend moves no more money than any other member.
 */
async function royaltiesOf(month: string): Promise<AdminRoyalties> {
  const rows = await sql`
    with used as (
      select t.author_id, 1.0 / count(*) over (partition by e.user_id) as weight
      from template_exports e join templates t on t.id = e.template_id
      where e.month = ${month} and t.source <> 'edity'
    )
    select u.id as user_id, u.name, count(*)::int as n, sum(used.weight)::float8 as weight, sum(sum(used.weight)) over ()::float8 as total
    from used join users u on u.id = used.author_id group by 1, 2 order by weight desc, 1`;
  const [pro] = await sql`
    select (select coalesce(sum(amount_thb - refund_thb), 0) from payment_orders
            where kind = 'pro_plan' and status = 'paid' and provider <> 'simulated' and to_char(paid_at at time zone 'Asia/Bangkok', 'YYYY-MM') = ${month})
         + (select coalesce(sum((detail->>'thb')::numeric), 0) from admin_actions
            where action = 'plan' and detail ? 'thb' and to_char(created_at at time zone 'Asia/Bangkok', 'YYYY-MM') = ${month}) as thb`;
  const given = await sql`select user_id, gross_thb from payouts where source = 'royalty' and ref like ${`royalty:${month}:%`} and status <> 'void'`;
  const thbOf = new Map(given.map((g) => [String(g.user_id), Number(g.gross_thb)]));
  const total = rows.reduce((s, r) => s + Number(r.n), 0);
  const proThb = Math.max(0, Math.round(Number(pro.thb)));
  return {
    month,
    proThb,
    suggestedThb: Math.round((proThb * FEES.royaltyPct) / 100),
    exports: total,
    authors: rows.map((r) => ({ userId: String(r.user_id), name: String(r.name), exports: Number(r.n), share: Number(r.weight) / Number(r.total), ...(given.length ? { thb: thbOf.get(String(r.user_id)) ?? 0 } : {}) })),
    ...(given.length ? { sharedThb: given.reduce((s, g) => s + Number(g.gross_thb), 0) } : {}),
  };
}

export const adminMoney = new Hono<Env>()
  .get("/", async (c) => {
    try {
      await requireAdmin(c);
      const first = await Promise.all((Object.keys(LISTS) as AdminMoneyList[]).map(async (name) => [name, await listOf(name)] as const));
      const lists = Object.fromEntries(first) as Record<AdminMoneyList, Awaited<ReturnType<typeof listOf>>>;
      const items = <T>(name: AdminMoneyList) => lists[name].items as T[];
      // over everything that waits, not only over what is on screen
      const [sum] = await sql`
        select (select coalesce(sum(amount_thb), 0)::int from payment_orders where status = 'review') as review,
               (select coalesce(sum(net_thb), 0)::int from payouts where status = 'pending') as payouts`;
      const out: AdminMoney = {
        mode: paymentConfig().mode,
        review: items<AdminPayment>("review"),
        recent: items<AdminPayment>("recent"),
        unpaid: items<AdminPayment>("unpaid"),
        payouts: items<AdminPayout>("payouts"),
        disputes: items<AdminDispute>("disputes"),
        pages: Object.fromEntries(first.map(([name, { items: _i, ...info }]) => [name, info])) as AdminMoney["pages"],
        totals: { reviewThb: sum.review, payoutsThb: sum.payouts, heldThb: await readHeld() },
      };
      c.header("cache-control", "no-store");
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/list/:name", async (c) => {
    try {
      await requireAdmin(c);
      const name = c.req.param("name");
      if (!Object.hasOwn(LISTS, name)) throw notFound("รายการนี้");
      c.header("cache-control", "no-store");
      return c.json(await listOf(name as AdminMoneyList, asked(c)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** one order as both sides see it, to settle a dispute. Read-only, and every look is logged */
  .get("/orders/:id", async (c) => {
    try {
      const me = await requireAdmin(c);
      const ctx = await loadCtx(sql, c.req.param("id"));
      if (!ctx) throw notFound("ออเดอร์");
      const comments = await sql`
        select m.time_sec, m.text, m.author_name, m.round, m.resolved, m.created_at from review_comments m join review_links l on l.id = m.review_id
        where l.order_id = ${ctx.o.id} order by m.created_at limit 200`;
      await log(sql, me.id, ctx.o.buyerId, "order", { order: ctx.o.id, title: ctx.o.title });
      const { contact: _contact, ...view } = await orderView(ctx, me);
      c.header("cache-control", "no-store");
      return c.json({
        ...view,
        comments: comments.map((m) => ({ timeSec: Number(m.time_sec), text: String(m.text), by: String(m.author_name), round: Number(m.round), resolved: !!m.resolved, at: new Date(m.created_at as string).toISOString() })),
      } satisfies AdminOrder);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/payments/:id/confirm", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json().catch(() => ({}))) as { bankRef?: string };
      const ref = bankRef(str(b.bankRef, 60));
      const before = await byKey(sql, PAYMENTS, c.req.param("id"));
      if (!before) throw notFound("รายการชำระเงิน");
      if (before.status === "paid") return c.json({ payment: await onePayment(before.id) });
      // the bank's own number is what stops one transfer from paying twice, so someone has to have read it
      if ((before.status !== "review" || isPictureRef(before.slipRef)) && ref.length < 6) throw bad("ใส่เลขอ้างอิงของรายการโอนก่อนยืนยัน อย่างน้อย 6 ตัว");
      const p = await settle(before.id, { provider: "manual", ...(ref ? { slipRef: ref } : {}), reviewedBy: me.id });
      await log(sql, me.id, p.userId, "payment", { payment: p.id, to: "paid", label: p.label, amountThb: p.amountThb, ...(ref ? { bankRef: ref } : {}) });
      return c.json({ payment: await onePayment(p.id) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/payments/:id/reject", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json()) as { note?: string };
      const note = str(b.note, 300);
      if (note.length < 4) throw bad("บอกเหตุผลสั้น ๆ ให้ผู้ซื้อรู้ว่าต้องแก้อะไร");
      const p = await rejectPayment(c.req.param("id"), me.id, note);
      await log(sql, me.id, p.userId, "payment", { payment: p.id, to: "rejected", label: p.label, amountThb: p.amountThb, note });
      return c.json({ payment: await onePayment(p.id) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/payments/:id/refunded", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json()) as { ref?: string };
      const ref = str(b.ref, 80);
      if (ref.length < 4) throw bad("ใส่เลขอ้างอิงการโอนคืนก่อน");
      const p = await tx(async (q) => {
        const p = await byKey(q, PAYMENTS, c.req.param("id"), true);
        if (!p) throw notFound("รายการชำระเงิน");
        const due = p.refundThb - p.refundedThb;
        if (due <= 0) throw bad("รายการนี้ไม่มียอดที่ต้องคืน");
        p.refundedThb = p.refundThb;
        await save(q, PAYMENTS, p);
        await log(q, me.id, p.userId, "payment", { payment: p.id, to: "refunded", label: p.label, refundedThb: due, transferRef: ref });
        return p;
      });
      return c.json({ payment: await onePayment(p.id) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/payouts/:id/paid", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json()) as { transferRef?: string; whtThb?: number };
      const transferRef = str(b.transferRef, 80);
      if (transferRef.length < 4) throw bad("ใส่เลขอ้างอิงการโอนก่อน");
      await tx(async (q) => {
        const p = await byKey(q, PAYOUTS, c.req.param("id"), true);
        if (!p) throw notFound("ยอดที่ต้องโอน");
        if (p.status !== "pending") throw bad("รายการนี้ปิดไปแล้ว");
        const whtThb = int(b.whtThb, 0);
        if (whtThb < 0 || whtThb > p.netThb * 0.15) throw bad("ยอดภาษีหัก ณ ที่จ่ายไม่ถูกต้อง");
        Object.assign(p, { status: "paid", transferRef, whtThb, paidAt: now() });
        await save(q, PAYOUTS, p);
        await q`update payouts set paid_by = ${me.id} where id = ${p.id}`;
        await log(q, me.id, p.userId, "payout", { payout: p.id, to: "paid", label: p.label, netThb: p.netThb, whtThb, transferRef });
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/payouts/:id/void", async (c) => {
    try {
      const me = await requireAdmin(c);
      const note = str(((await c.req.json()) as { note?: string }).note, 300);
      if (note.length < 4) throw bad("บอกเหตุผลสั้น ๆ");
      await tx(async (q) => {
        const p = await byKey(q, PAYOUTS, c.req.param("id"), true);
        if (!p) throw notFound("ยอดที่ต้องโอน");
        if (p.status !== "pending") throw bad("รายการนี้ปิดไปแล้ว");
        p.status = "void";
        await save(q, PAYOUTS, p);
        await log(q, me.id, p.userId, "payout", { payout: p.id, to: "void", label: p.label, netThb: p.netThb, note });
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/orders/:id/settle", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json()) as { outcome?: string; note?: string };
      if (b.outcome !== "release" && b.outcome !== "refund") throw bad("เลือกว่าจะปล่อยเงินหรือคืนเงิน");
      const outcome = b.outcome;
      const note = str(b.note, 1000);
      if (note.length < 10) throw bad("เขียนเหตุผลที่ตัดสิน ทั้งสองฝั่งจะเห็นข้อความนี้");
      await tx(async (q) => {
        const ctx = await loadCtx(q, c.req.param("id"), true);
        if (!ctx) throw notFound("ออเดอร์");
        const { o } = ctx;
        await changeOrder(q, ctx, () => settleDispute(o, outcome, note));
        if (outcome === "refund") {
          // a pack clip goes back into the pack; otherwise the money goes back to the buyer
          const pack = await returnPackClip(q, o);
          if (!pack && o.paymentId) {
            const p = (await byKey(q, PAYMENTS, o.paymentId, true)) as PaymentRow | undefined;
            if (p) {
              p.refundThb = Math.min(p.amountThb, p.refundThb + payable(o));
              p.note = [p.note, `คืนเงินงาน ${o.title}`].filter(Boolean).join(" · ").slice(0, 400);
              await save(q, PAYMENTS, p);
            }
          }
        }
        await log(q, me.id, o.buyerId, "dispute", { order: o.id, title: o.title, outcome, note });
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/royalties", async (c) => {
    try {
      await requireAdmin(c);
      const month = c.req.query("month") ?? "";
      if (!MONTH.test(month)) throw bad("เลือกเดือน");
      return c.json(await royaltiesOf(month));
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/royalties", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json()) as { month?: string; poolThb?: number };
      const month = str(b.month, 7);
      if (!MONTH.test(month) || month >= thaiMonth()) throw bad("แบ่งได้เมื่อจบเดือนแล้ว");
      const pool = int(b.poolThb, 0);
      if (pool < 1 || pool > 1_000_000) throw bad("ใส่ยอดที่จะแบ่ง");
      const r = await royaltiesOf(month);
      if (r.sharedThb !== undefined) throw bad("เดือนนี้แบ่งไปแล้ว");
      if (!r.exports) throw bad("เดือนนี้ไม่มีการใช้เทมเพลตที่ต้องแบ่ง");
      await tx(async (q) => {
        for (const a of r.authors) {
          const thb = Math.floor(pool * a.share + 1e-6);
          if (thb < 1) continue;
          await q`
            insert into payouts (id, user_id, source, ref, label, gross_thb, fee_thb, net_thb)
            values (${id("pyo")}, ${a.userId}, 'royalty', ${`royalty:${month}:${a.userId}`}, ${`ส่วนแบ่งเทมเพลตเดือน ${month} (${a.exports} ครั้ง)`}, ${thb}, 0, ${thb})
            on conflict (ref) do nothing`;
        }
        await log(q, me.id, null, "royalty", { month, poolThb: pool, authors: r.authors.length });
      });
      return c.json(await royaltiesOf(month));
    } catch (e) {
      return toResponse(e);
    }
  });

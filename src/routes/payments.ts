/**
 * Paying by PromptPay. The rules are in lib/payments.ts; how slips are checked is in lib/promptpay.ts.
 *
 *   GET  /v1/payments/catalog    what is on sale, and whether this server takes money at all
 *   POST /v1/payments/checkout   { kind, itemId } → a payment with its QR (the open one is reused)
 *   GET  /v1/payments            the account's payments, in pages (`payments` is the same list as `items`, for older apps)
 *   GET  /v1/payments/:id        one of them (the checkout window polls it while an admin checks)
 *   POST /v1/payments/:id/slip   { slipUrl } an uploaded slip (POST /v1/uploads with kind "doc")
 *   POST /v1/payments/:id/test   test mode only: counts as paid, nothing is charged
 */
import { Hono } from "hono";
import { sql } from "../db/sql";
import { fromRows, PAYMENTS, type PaymentRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { forbidden, str, toResponse } from "../lib/http";
import { ADDONS, myPayment, openPayment, paymentView, settle, submitSlip } from "../lib/payments";
import { asked, page } from "../lib/page";
import { EMPLOYER_PLANS, PLANS, UGC_PACKS } from "../lib/plans";
import { CREDIT_PACKS } from "../lib/pricing";
import { mobileDigitalSales, paymentConfig, taxInvoiceReady } from "../lib/promptpay";
import type { PaymentCatalog, PaymentKind } from "../shared/api/types";

/** the payment, plus what it may have changed on the account */
async function answer(userId: string, p: PaymentRow) {
  const [u] = await sql`select credits, plan, plan_until from users where id = ${userId}`;
  return {
    payment: paymentView(p),
    credits: Number(u?.credits ?? 0),
    plan: String(u?.plan ?? "free"),
    ...(u?.plan_until ? { planUntil: new Date(u.plan_until as string).toISOString() } : {}),
  };
}

// An additional stale-config guard for native checkout. Platform identification
// is only a channel hint. Ownership, price and fulfillment remain server-side.
function checkChannel(headers: Headers, kind: PaymentKind) {
  const native = ["ios", "android"].includes(headers.get("x-edity-platform") ?? "")
    || /^Edity\/\S+ \((?:Android|iOS)\b/.test(headers.get("user-agent") ?? "");
  if (native && !["order", "campaign", "ugc_pack"].includes(kind) && !mobileDigitalSales())
    throw forbidden("ยังไม่เปิดขายสินค้าดิจิทัลในแอป");
}

export const payments = new Hono<Env>()
  .get("/catalog", (c) => {
    const cfg = paymentConfig();
    const body: PaymentCatalog = {
      mode: cfg.mode,
      accountName: cfg.mode === "closed" ? "" : cfg.accountName,
      creditPacks: CREDIT_PACKS,
      proPlan: PLANS.pro,
      employerPlans: Object.values(EMPLOYER_PLANS),
      ugcPacks: Object.values(UGC_PACKS),
      addons: ADDONS,
      taxInvoice: taxInvoiceReady(),
    };
    return c.json(body);
  })

  .post("/checkout", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as { kind?: PaymentKind; itemId?: string };
      checkChannel(c.req.raw.headers, b.kind as PaymentKind);
      return c.json({ payment: await openPayment(u, b.kind as PaymentKind, str(b.itemId, 80)) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/", async (c) => {
    try {
      const u = requireUser(c);
      const { rows, ...more } = await page(asked(c), {
        name: "payments",
        max: 50,
        select: sql`*`,
        from: sql`payment_orders`,
        where: sql`user_id = ${u.id} and status not in ('pending', 'expired')`,
        order: [
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
      });
      const items = fromRows(PAYMENTS, rows).map((p) => paymentView(p));
      return c.json({ items, payments: items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/:id", async (c) => {
    try {
      const u = requireUser(c);
      return c.json(await answer(u.id, await myPayment(u, c.req.param("id"))));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:id/slip", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as { slipUrl?: string };
      checkChannel(c.req.raw.headers, (await myPayment(u, c.req.param("id"))).kind);
      return c.json(await answer(u.id, await submitSlip(u, c.req.param("id"), str(b.slipUrl, 800))));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:id/test", async (c) => {
    try {
      const u = requireUser(c);
      if (paymentConfig().mode !== "test") throw forbidden("ใช้ได้เฉพาะเครื่องทดสอบ");
      const p = await myPayment(u, c.req.param("id"));
      checkChannel(c.req.raw.headers, p.kind);
      return c.json(await answer(u.id, await settle(p.id, { provider: "simulated" })));
    } catch (e) {
      return toResponse(e);
    }
  });

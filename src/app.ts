/**
 * The HTTP app: middleware and routes, no server. Two entry points run it:
 *   src/index.ts   a long-running Node server (npm run dev / start, Docker)
 *   src/vercel.ts  a Vercel Function (bundled by scripts/build-vercel.mjs)
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { ENV, originAllowed } from "./env";
import { sql } from "./db/sql";
import { session, type Env } from "./lib/auth";
import { blobReady } from "./lib/blob";
import { ai } from "./routes/ai";
import { QUEUE_PATH, queueReady, workflow } from "./ai/queue";
import { forgetOldJobs } from "./ai/jobs";
import { auth } from "./routes/auth";
import { credits } from "./routes/credits";
import { CREDITS_PER_USD, OVERDRAFT, PRICING_STAGE, PRO_PLAN_DISCOUNT_PCT, SIGNUP_BONUS } from "./lib/pricing";
import { configuredProviders } from "./ai/models";
import { market } from "./routes/market";
import { me } from "./routes/me";
import { memory } from "./routes/memory";
import { templates } from "./routes/templates";
import { sounds } from "./routes/sounds";
import { files } from "./routes/files";
import { channel } from "./routes/channel";
import { hub } from "./routes/hub";
import { projects, sweepProjectFiles } from "./routes/projects";
import { employer } from "./routes/employer";
import { uploads } from "./routes/uploads";
import { events } from "./routes/events";
import { admin } from "./routes/admin";
import { adminMoney } from "./routes/admin-money";
import { adminReports } from "./routes/admin-reports";
import { expirePayments } from "./lib/payments";
import { sweepOrders } from "./lib/orders";
import { syncChannels } from "./lib/channel";
import { drain } from "./lib/push";
import { ready as pushConfigured } from "./lib/push-provider";
import { sameText } from "./lib/secret";
import { payments } from "./routes/payments";
import { referrals } from "./routes/referrals";
import { reviews } from "./routes/review";
import { mediakit } from "./routes/mediakit";
import { aiTools } from "./routes/ai-tools";
import { edit } from "./routes/edit";
import { appInfo } from "./routes/app";
import { stylePacks } from "./routes/style-packs";
import { safety } from "./routes/safety";

/** whether the sign-in and credit tables exist (GET /health) */
const tablesReady = () =>
  sql`select to_regclass('public.auth_sessions') is not null and to_regclass('public.credit_ledger') is not null as ok`.then(
    (r) => !!r[0]?.ok,
    () => false,
  );

export const app = new Hono<Env>()
  .use("*", logger((m) => (m.includes("/health") ? undefined : console.log(m))))
  .use(
    "*",
    cors({
      origin: (origin) => (originAllowed(origin) ? origin : null),
      allowHeaders: ["Content-Type", "Authorization", "X-Edity-Run", "X-Edity-Step", "X-Edity-Project", "X-Edity-Account", "X-Review-Pass", "Range"],
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      // nothing here reads a cookie. It is for the website's downloads: a browser opens a second line only for a request with cookies (src/lib/api/download.ts there)
      credentials: true,
      maxAge: 600,
    }),
  )
  .use("*", session)
  // opening the API's address in a browser shows this instead of a 404
  .get("/", (c) =>
    c.json({ ok: true, service: "edity-backend", health: "/health", docs: "https://github.com/Natthaphatpiw/edity_backend/blob/main/docs/API.md" }),
  )
  .get("/health", async (c) => {
    // `db: false` means the API is up but Supabase is unreachable (wrong DATABASE_URL, paused project…)
    const db = await sql`select 1`.then(
      () => true,
      () => false,
    );
    return c.json(
      {
        ok: true,
        db,
        // false = the variable is missing in this environment (check Vercel → Settings → Environment Variables)
        dbConfigured: !!ENV.databaseUrl,
        blob: blobReady(),
        // web app origins allowed to call this API (CORS_ORIGINS, normalized)
        corsOrigins: ENV.corsOrigins,
        // where links to stored files point (PUBLIC_URL or the Vercel production domain)
        publicUrl: ENV.publicUrl,
        // AI jobs go through Upstash Workflow (QSTASH_* set); false = stages run directly
        queue: queueReady(),
        // real sign-in and credits need their tables (false = run supabase/schema.sql)
        auth: db ? await tablesReady() : false,
        providers: configuredProviders(),
        credits: { stage: PRICING_STAGE, perUsd: CREDITS_PER_USD, proDiscountPct: PRO_PLAN_DISCOUNT_PCT, signupBonus: SIGNUP_BONUS, overdraft: OVERDRAFT },
        service: "edity-backend",
        version: "0.7.0",
      },
      db ? 200 : 503,
    );
  })
  .route("/v1/ai", ai)
  // called by QStash only (requests are signature-checked); 503 while the queue is off
  .post(QUEUE_PATH, async (c) => {
    if (!queueReady()) return c.json({ error: "คิวงาน AI ยังไม่เปิด" }, 503);
    const res = await workflow(c as never);
    if (res.ok) return res;
    // the SDK's error bodies carry a stack trace with server paths: keep only the message
    const j = (await res.clone().json().catch(() => null)) as { message?: string } | null;
    if (!j) return res;
    const unsigned = /Failed to verify that the Workflow request comes from QStash/.test(j.message ?? "");
    return c.json({ error: unsigned ? "ต้องเรียกผ่าน QStash เท่านั้น" : (j.message ?? "workflow error").split("\n")[0] }, unsigned ? 401 : (res.status as 500));
  })
  .route("/v1/auth", auth)
  .route("/v1/credits", credits)
  .route("/v1/me/memory", memory)
  .route("/v1/me", me)
  .route("/v1/safety", safety)
  .route("/v1/templates", templates)
  .route("/v1/sounds", sounds)
  .route("/v1/market", market)
  .route("/v1/hub/channel", channel)
  .route("/v1/hub", hub)
  .route("/v1/projects", projects)
  .route("/v1/employer", employer)
  .route("/v1/uploads", uploads)
  .route("/v1/files", files)
  .route("/v1/events", events)
  .route("/v1/admin/money", adminMoney)
  .route("/v1/admin/reports", adminReports)
  .route("/v1/admin", admin)
  .route("/v1/payments", payments)
  .route("/v1/referrals", referrals)
  .route("/v1/reviews", reviews)
  .route("/v1/mediakit", mediakit)
  .route("/v1/ai-tools", aiTools)
  .route("/v1/edit", edit)
  .route("/v1/app", appInfo)
  .route("/v1/style-packs", stylePacks)
  // once a day, by Vercel Cron (scripts/build-vercel.mjs), which sends CRON_SECRET: orders whose 72 hours
  // ran out while nobody had them open, checkouts nobody paid, media kit visits older than 400 days, AI results past their
  // week, project files no project uses, and the day's numbers of connected TikTok channels
  .get("/v1/cron/push", async (c) => {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret || !sameText(c.req.header("authorization") ?? "", `Bearer ${secret}`)) return c.json({ error: "unauthorized" }, 401);
    if (!pushConfigured("ios") && !pushConfigured("android")) return c.json({ error: "disabled" }, 503);
    c.header("cache-control", "no-store");
    return c.json(await drain());
  })
  .get("/v1/cron/sweep", async (c) => {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return c.json({ error: "CRON_SECRET is not set" }, 503);
    if (!sameText(c.req.header("authorization") ?? "", `Bearer ${secret}`)) return c.json({ error: "unauthorized" }, 401);
    const due = await sql`select id from orders where auto_at is not null and auto_at <= now() order by auto_at limit 500`;
    const orders = await sweepOrders(due.map((r) => String(r.id)));
    await sql`delete from profile_views where created_at < now() - interval '400 days'`;
    const aiJobs = await forgetOldJobs().catch(() => 0);
    const projectFiles = await sweepProjectFiles().catch(() => 0);
    const payments = await expirePayments();
    // last, because it is the only step that waits for somebody else's server
    return c.json({ ok: true, orders, payments, aiJobs, projectFiles, channels: await syncChannels().catch(() => 0) });
  })
  .notFound((c) => c.json({ error: "ไม่พบเส้นทางนี้" }, 404))
  .onError((e, c) => {
    console.error("[api] unhandled", e);
    return c.json({ error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง" }, 500);
  });

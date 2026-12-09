import "./env"; // must stay first: loads .env before modules read process.env
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { ENV } from "./env";
import { sql } from "./db/sql";
import { session, type Env } from "./lib/auth";
import { ai } from "./routes/ai";
import { auth } from "./routes/auth";
import { market } from "./routes/market";
import { memory } from "./routes/memory";
import { templates } from "./routes/templates";
import { uploads } from "./routes/uploads";

export const app = new Hono<Env>()
  .use("*", logger((m) => (m.includes("/health") ? undefined : console.log(m))))
  .use(
    "*",
    cors({
      origin: (origin) => (ENV.corsOrigins.includes("*") || ENV.corsOrigins.includes(origin) ? origin : null),
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      maxAge: 600,
    }),
  )
  .use("*", session)
  .get("/health", async (c) => {
    // `db: false` means the API is up but Supabase is unreachable (wrong DATABASE_URL, paused project…)
    const db = await sql`select 1`.then(
      () => true,
      () => false,
    );
    return c.json({ ok: true, db, service: "edity-backend", version: "0.2.0" }, db ? 200 : 503);
  })
  .route("/v1/ai", ai)
  .route("/v1/auth", auth)
  .route("/v1/me/memory", memory)
  .route("/v1/templates", templates)
  .route("/v1/market", market)
  .route("/v1/uploads", uploads)
  .notFound((c) => c.json({ error: "ไม่พบเส้นทางนี้" }, 404))
  .onError((e, c) => {
    console.error("[api] unhandled", e);
    return c.json({ error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง" }, 500);
  });

if (!ENV.databaseUrl) {
  console.error("DATABASE_URL is not set. Put the Supabase connection string in .env — see .env.example and supabase/README.md.");
  process.exit(1);
}

const server = serve({ fetch: app.fetch, port: ENV.port }, (info) => {
  console.log(`edity-backend listening on http://localhost:${info.port} (CORS: ${ENV.corsOrigins.join(", ")})`);
});
// AI stages can run up to ~5 minutes (video analysis, large uploads): don't let Node cut them off
if ("requestTimeout" in server) {
  server.requestTimeout = 0;
  server.headersTimeout = 120_000;
}

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    void sql.end({ timeout: 5 }).finally(() => process.exit(0));
  });

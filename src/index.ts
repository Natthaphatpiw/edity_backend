import "./env"; // must stay first: loads .env before modules read process.env
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { ENV } from "./env";
import { db } from "./db/store";
import { session, type Env } from "./lib/auth";
import { ai } from "./routes/ai";
import { auth } from "./routes/auth";
import { market } from "./routes/market";
import { memory } from "./routes/memory";
import { templates } from "./routes/templates";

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
  .get("/health", (c) => c.json({ ok: true, service: "edity-backend", version: "0.1.0" }))
  .route("/v1/ai", ai)
  .route("/v1/auth", auth)
  .route("/v1/me/memory", memory)
  .route("/v1/templates", templates)
  .route("/v1/market", market)
  .notFound((c) => c.json({ error: "ไม่พบเส้นทางนี้" }, 404))
  .onError((e, c) => {
    console.error("[api] unhandled", e);
    return c.json({ error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง" }, 500);
  });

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
    db.flush();
    process.exit(0);
  });

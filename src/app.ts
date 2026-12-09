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
import { auth } from "./routes/auth";
import { market } from "./routes/market";
import { memory } from "./routes/memory";
import { templates } from "./routes/templates";
import { files } from "./routes/files";
import { uploads } from "./routes/uploads";

export const app = new Hono<Env>()
  .use("*", logger((m) => (m.includes("/health") ? undefined : console.log(m))))
  .use(
    "*",
    cors({
      origin: (origin) => (originAllowed(origin) ? origin : null),
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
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
        // where links to files in a private Blob store point (PUBLIC_URL or the Vercel production domain)
        publicUrl: ENV.publicUrl,
        service: "edity-backend",
        version: "0.3.1",
      },
      db ? 200 : 503,
    );
  })
  .route("/v1/ai", ai)
  .route("/v1/auth", auth)
  .route("/v1/me/memory", memory)
  .route("/v1/templates", templates)
  .route("/v1/market", market)
  .route("/v1/uploads", uploads)
  .route("/v1/files", files)
  .notFound((c) => c.json({ error: "ไม่พบเส้นทางนี้" }, 404))
  .onError((e, c) => {
    console.error("[api] unhandled", e);
    return c.json({ error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง" }, 500);
  });

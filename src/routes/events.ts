/**
 * POST /v1/events: what the web app counts about visits, for the admin console.
 *
 * Body: { kind, path, visitor }. `visitor` is a random id the browser keeps; the account is taken
 * from the session when there is one. Nothing else about the visitor is stored: no IP, no user
 * agent, no referrer. Always answers 204, so a counting problem never shows in the app.
 */
import { Hono } from "hono";
import { sql } from "../db/sql";
import type { Env } from "../lib/auth";
import type { SiteEventKind } from "../shared/api/types";

const KINDS = new Set<SiteEventKind>(["view", "editor_open", "export", "template_use"]);
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor|curl|wget|python|node-fetch/i;
/** events one visitor may add per minute on one server instance (a loop in a tab, or someone scripting it) */
const PER_MINUTE = 40;
const recent = new Map<string, { minute: number; n: number }>();

function overLimit(visitor: string): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  const r = recent.get(visitor);
  if (!r || r.minute !== minute) {
    if (recent.size > 5000) recent.clear();
    recent.set(visitor, { minute, n: 1 });
    return false;
  }
  r.n += 1;
  return r.n > PER_MINUTE;
}

export const events = new Hono<Env>().post("/", async (c) => {
  try {
    if (BOT.test(c.req.header("user-agent") ?? "")) return c.body(null, 204);
    const b = (await c.req.json().catch(() => null)) as { kind?: unknown; path?: unknown; visitor?: unknown } | null;
    const kind = typeof b?.kind === "string" && KINDS.has(b.kind as SiteEventKind) ? (b.kind as SiteEventKind) : null;
    const visitor = typeof b?.visitor === "string" && /^[\w-]{8,64}$/.test(b.visitor) ? b.visitor : null;
    // a path on this site only, without its query or hash (a query can carry an email or a code)
    const rawPath = typeof b?.path === "string" ? b.path.split(/[?#]/)[0] : "";
    const path = rawPath.startsWith("/") && !rawPath.startsWith("//") ? rawPath.slice(0, 160) : null;
    if (!kind || !visitor || overLimit(visitor)) return c.body(null, 204);
    const user = c.get("user");
    await sql`insert into site_events (kind, path, visitor, user_id) values (${kind}, ${path}, ${visitor}, ${user?.id ?? null})`;
  } catch (e) {
    // 42P01: the table is not there yet (migration not run): counting is simply off
    if ((e as { code?: string }).code !== "42P01") console.error("[events]", e instanceof Error ? e.message : e);
  }
  return c.body(null, 204);
});

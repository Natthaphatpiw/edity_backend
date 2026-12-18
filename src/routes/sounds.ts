/**
 * Sound library: the music and sound effects the editor offers on top of its built-in set.
 * Read-only and public (anyone can browse and use them without signing in). Rows are written
 * by `npm run db:sounds`. A stored `url` is one of three things: a blob URL (public store), a path
 * under `/v1/files/` (private store: this API serves the file, so its own address goes in front
 * here), or another path starting with `/` (a file that ships with the web app).
 */
import { Hono } from "hono";
import { contains, sql } from "../db/sql";
import { fromRows, SOUNDS } from "../db/tables";
import { ENV } from "../env";
import type { Env } from "../lib/auth";
import { str, toResponse } from "../lib/http";
import { asked, page } from "../lib/page";
import type { Paged, Sound } from "../shared/api/types";

const MAX = 400;

export const sounds = new Hono<Env>().get("/", async (c) => {
  try {
    const kind = c.req.query("kind");
    const category = str(c.req.query("category"), 40);
    const q = str(c.req.query("q"), 60).trim();
    const like = contains(q);
    const { rows, ...more } = await page(asked(c), {
      name: "sounds",
      max: MAX,
      select: sql`*`,
      from: sql`sounds`,
      order: ["kind", "category", "label", "id"].map((col) => ({ by: sql`${sql(col)}`, type: "text" })),
      where: sql`status = 'published'
        ${kind === "music" || kind === "sfx" ? sql`and kind = ${kind}` : sql``}
        ${category ? sql`and category = ${category}` : sql``}
        ${q ? sql`and (label ilike ${like} or title ilike ${like} or tags::text ilike ${like})` : sql``}`,
    });
    const items: Sound[] = fromRows(SOUNDS, rows).map(({ bytes: _b, status: _s, createdAt: _c, ...s }) => ({
      ...s,
      url: s.url.startsWith("/v1/files/") ? `${ENV.publicUrl}${s.url}` : s.url,
    }));
    // the library changes only when someone runs the import: let browsers and the CDN keep it a while
    c.header("cache-control", "public, max-age=300, s-maxage=600");
    return c.json({ items, ...more } satisfies Paged<Sound>);
  } catch (e) {
    return toResponse(e);
  }
});

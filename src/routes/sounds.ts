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
import { SOUND_CATEGORIES, type Paged, type Sound } from "../shared/api/types";

const MAX = 400;

/** the categories in the order the app shows them */
const CATEGORIES = Object.values(SOUND_CATEGORIES).flatMap((g) => Object.keys(g));
/** the categories whose Thai name has the searched word in it */
const named = (q: string) =>
  Object.values(SOUND_CATEGORIES).flatMap((g) =>
    Object.entries(g)
      .filter(([, label]) => q && label.includes(q))
      .map(([k]) => k),
  );

export const sounds = new Hono<Env>().get("/", async (c) => {
  try {
    const kind = c.req.query("kind");
    const category = str(c.req.query("category"), 40);
    const q = str(c.req.query("q"), 60).trim();
    const like = contains(q);
    const ofKind = kind === "music" || kind === "sfx" ? sql`and kind = ${kind}` : sql``;
    const { rows, ...more } = await page(asked(c), {
      name: "sounds",
      max: MAX,
      select: sql`*`,
      from: sql`sounds`,
      order: [
        { by: sql`kind`, type: "text" },
        { by: sql`coalesce(array_position(${CATEGORIES}::text[], category), 99)`, type: "number" },
        { by: sql`label`, type: "text" },
        { by: sql`id`, type: "text" },
      ],
      where: sql`status = 'published' ${ofKind}
        ${category ? sql`and category = ${category}` : sql``}
        ${q ? sql`and (label ilike ${like} or title ilike ${like} or tags::text ilike ${like} or author ilike ${like} or category = any(${named(q)}::text[]))` : sql``}`,
    });
    // what there is to filter by: a page does not tell
    const found = await sql`select distinct category from sounds where status = 'published' ${ofKind}`;
    const categories = CATEGORIES.filter((k) => found.some((r) => r.category === k));
    const items: Sound[] = fromRows(SOUNDS, rows).map(({ bytes: _b, status: _s, createdAt: _c, ...s }) => ({
      ...s,
      url: s.url.startsWith("/v1/files/") ? `${ENV.publicUrl}${s.url}` : s.url,
    }));
    // the library changes only when someone runs the import: let browsers and the CDN keep it a while
    c.header("cache-control", "public, max-age=300, s-maxage=600");
    return c.json({ items, ...more, categories } satisfies Paged<Sound> & { categories: string[] });
  } catch (e) {
    return toResponse(e);
  }
});

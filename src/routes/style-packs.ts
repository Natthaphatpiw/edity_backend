/**
 * Style packs (/v1/style-packs): a creator puts one of their own saved styles on sale (or gives it
 * away). Whoever gets it keeps a copy in their own styles, outside the free plan's style limit.
 * Paid packs are bought through /v1/payments (kind "style_pack"); Edity keeps FEES.stylePackPct.
 * A pack someone bought can be taken off sale but not deleted. One the Edity team took down
 * (lib/takedown.ts) is left to its author and to whoever has it.
 */
import { Hono } from "hono";
import { contains, sql, tx } from "../db/sql";
import { byKey, fromRows, insert, save, STYLE_PACKS, STYLES } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, servedUrl } from "../lib/blob";
import { bad, id, int, notFound, now, str, toResponse } from "../lib/http";
import { asked, page } from "../lib/page";
import { addPackStyle } from "../lib/payments";
import { removedWork } from "../lib/takedown";
import { MARKET_CATEGORIES, STYLE_PACK_PRICE, type StylePack, type User } from "../shared/api/types";

const MAX_PACKS = 50;

interface PackBody {
  styleProfileId?: string;
  title?: string;
  description?: string;
  category?: string;
  price?: number;
  sampleBefore?: string;
  sampleAfter?: string;
  publish?: boolean;
}

function priceFrom(v: unknown): number {
  const p = int(v, 0);
  if (p === 0) return 0;
  if (p < STYLE_PACK_PRICE.min || p > STYLE_PACK_PRICE.max) throw bad(`ตั้งราคา ${STYLE_PACK_PRICE.min} ถึง ${STYLE_PACK_PRICE.max} บาท หรือแจกฟรี`);
  return p;
}
/** a sample is a picture or clip the author uploaded to Edity */
function sampleFrom(u: User, v: unknown): string {
  const s = str(v, 600);
  if (!s) return "";
  const url = servedUrl(s, blobPath("images", u.id)) ?? servedUrl(s, blobPath("videos", u.id));
  if (!url) throw bad("อัปโหลดตัวอย่างผ่าน Edity ก่อน");
  return url;
}
function apply(p: StylePack, b: PackBody, u: User) {
  if (b.title !== undefined) p.title = str(b.title, 60);
  if (p.title.length < 3) throw bad("ตั้งชื่ออย่างน้อย 3 ตัวอักษร");
  if (b.description !== undefined) p.description = str(b.description, 400);
  if (b.category && b.category in MARKET_CATEGORIES) p.category = b.category;
  if (b.price !== undefined) p.price = priceFrom(b.price);
  if (b.sampleBefore !== undefined) p.sampleBefore = sampleFrom(u, b.sampleBefore);
  if (b.sampleAfter !== undefined) p.sampleAfter = sampleFrom(u, b.sampleAfter);
  if (b.publish !== undefined) p.status = b.publish ? "published" : "draft";
  // buyers decide by what it looks like, so a paid pack has to show it
  if (p.status === "published" && p.price > 0 && !p.sampleAfter) throw bad("ใส่ตัวอย่างหลังใช้สไตล์ก่อนตั้งขาย");
}

/** the style itself goes only to people who have the pack */
const card = (p: StylePack, owned: boolean): StylePack => {
  const { dna, ...rest } = p;
  return { ...rest, summary: dna?.summary ?? "", owned, ...(owned ? { dna } : {}) } as StylePack;
};

async function ownedBy(userId: string | undefined): Promise<Set<string>> {
  if (!userId) return new Set();
  return new Set((await sql`select pack_id from style_pack_purchases where user_id = ${userId}`).map((r) => String(r.pack_id)));
}

export const stylePacks = new Hono<Env>()
  .get("/", async (c) => {
    try {
      const uid = c.get("user")?.id;
      const q = str(c.req.query("q"), 80);
      const category = str(c.req.query("category"), 40);
      // the author sees their own in /mine
      const others = c.req.query("others") === "1" && uid;
      // for an app that may not sell: what can be taken without paying
      const usable = c.req.query("usable") === "1";
      const { rows, ...more } = await page(asked(c), {
        name: "style-packs",
        max: 100,
        select: sql`*`,
        from: sql`style_packs`,
        order: [
          { by: sql`sales`, type: "number", desc: true },
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
        where: sql`status = 'published' and removed_at is null
        ${category ? sql`and category = ${category}` : sql``}
        ${others ? sql`and author_id <> ${others}` : sql``}
        ${usable ? sql`and (price <= 0 ${uid ? sql`or author_id = ${uid} or exists (select 1 from style_pack_purchases p where p.user_id = ${uid} and p.pack_id = style_packs.id)` : sql``})` : sql``}
        ${q ? sql`and concat_ws(' ', title, description, author_name) ilike ${contains(q)}` : sql``}`,
      });
      const has = await ownedBy(uid);
      const items = fromRows(STYLE_PACKS, rows).map((p) => card(p, p.authorId === uid || has.has(p.id)));
      return c.json({ items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/mine", async (c) => {
    try {
      const u = requireUser(c);
      const made = fromRows(STYLE_PACKS, await sql`select * from style_packs where author_id = ${u.id} order by created_at desc`).map((p) => card(p, true));
      const bought = fromRows(STYLE_PACKS, await sql`select sp.* from style_pack_purchases p join style_packs sp on sp.id = p.pack_id where p.user_id = ${u.id} order by p.created_at desc`).map((p) => card(p, true));
      const [earn] = await sql`select coalesce(sum(net_thb), 0)::int as net from payouts where user_id = ${u.id} and source = 'style_pack' and status <> 'void'`;
      return c.json({ made, bought, earningsNetThb: earn.net });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** one pack, for its own screen: the list comes in pages, so it may not hold the one a link names */
  .get("/:id", async (c) => {
    try {
      const uid = c.get("user")?.id;
      const p = await byKey(sql, STYLE_PACKS, c.req.param("id"));
      const owned = !!p && !!uid && (p.authorId === uid || (await ownedBy(uid)).has(p.id));
      if (!p || ((p.status !== "published" || p.removedAt) && !owned)) throw notFound("สไตล์นี้");
      return c.json({ pack: card(p, owned) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** puts one of the account's own styles on offer */
  .post("/", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as PackBody;
      const style = await byKey(sql, STYLES, b.styleProfileId);
      if (!style || style.userId !== u.id) throw notFound("สไตล์ของคุณ");
      if (style.packId) throw bad("สไตล์นี้ได้มาจาก Style Pack ของคนอื่น นำมาขายต่อไม่ได้");
      const [{ n }] = await sql`select count(*)::int as n from style_packs where author_id = ${u.id}`;
      if (n >= MAX_PACKS) throw bad(`มี Style Pack ได้ไม่เกิน ${MAX_PACKS} ชุด`);
      const [cr] = u.creatorId ? await sql`select handle, categories from creators where id = ${u.creatorId} and status = 'published'` : [];
      const pack: StylePack = {
        id: id("spk"),
        authorId: u.id,
        authorName: u.name,
        authorHandle: String(cr?.handle ?? ""),
        title: style.name,
        description: style.dna.summary,
        category: (cr?.categories as string[] | undefined)?.[0] ?? "beauty",
        price: 0,
        dna: style.dna,
        sampleBefore: "",
        sampleAfter: "",
        sales: 0,
        status: "published",
        createdAt: now(),
      };
      apply(pack, b, u);
      await insert(sql, STYLE_PACKS, pack);
      return c.json({ pack: card(pack, true) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .patch("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as PackBody;
      const pack = await tx(async (q) => {
        const p = await byKey(q, STYLE_PACKS, c.req.param("id"), true);
        if (!p || p.authorId !== u.id) throw notFound("Style Pack");
        if (p.removedAt) throw removedWork(" Style Pack ");
        apply(p, b, u);
        return save(q, STYLE_PACKS, p);
      });
      return c.json({ pack: card(pack, true) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** takes a free pack */
  .post("/:id/claim", async (c) => {
    try {
      const u = requireUser(c);
      const pack = await tx(async (q) => {
        const p = await byKey(q, STYLE_PACKS, c.req.param("id"), true);
        if (!p || p.status !== "published" || p.removedAt) throw notFound("Style Pack");
        if (p.authorId === u.id) throw bad("นี่คือสไตล์ของคุณเอง");
        if (p.price > 0) throw bad("Style Pack นี้ต้องชำระเงินก่อน");
        const got = await q`
          insert into style_pack_purchases (user_id, pack_id, price, commission) values (${u.id}, ${p.id}, 0, 0)
          on conflict do nothing returning pack_id`;
        if (got.length) {
          await q`update style_packs set sales = sales + 1 where id = ${p.id}`;
          p.sales++;
        }
        await addPackStyle(q, u.id, p);
        return p;
      });
      return c.json({ ok: true, pack: card(pack, true) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** deletes a pack nobody has; one that people have is only taken off sale */
  .delete("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const deleted = await tx(async (q) => {
        const p = await byKey(q, STYLE_PACKS, c.req.param("id"), true);
        if (!p || p.authorId !== u.id) throw notFound("Style Pack");
        const [has] = await q`select 1 from style_pack_purchases where pack_id = ${p.id} limit 1`;
        if (has) await q`update style_packs set status = 'draft' where id = ${p.id}`;
        else await q`delete from style_packs where id = ${p.id}`;
        return !has;
      });
      return c.json({ ok: true, deleted });
    } catch (e) {
      return toResponse(e);
    }
  });

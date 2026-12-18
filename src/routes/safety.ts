/**
 * Reporting people and what they post, and blocking them. The App Store and Google Play ask for both
 * wherever people can write to each other. What a block does is in lib/safety.ts; admins answer
 * reports at /v1/admin/reports (routes/admin-reports.ts).
 *
 *   POST   /reports       ReportRequest → ReportAnswer
 *   GET    /blocks        who I blocked, newest first
 *   POST   /blocks        { id }  a creator profile's id or an account's id
 *   DELETE /blocks/:id    the block's id
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, JOBS, REVIEWS, SERVICES, STYLE_PACKS, TEMPLATES, type CreatorRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { employerOf } from "../lib/employers";
import { bad, HttpError, id, notFound, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { loadCtx, partyOf } from "../lib/orders";
import { block, type SeenAs } from "../lib/safety";
import { REPORT_NOTE_MAX, REPORT_REASONS, REPORT_TARGETS, type AdminReport, type BlockedPerson, type ReportAnswer, type ReportRequest, type User } from "../shared/api/types";

const REPORTS_PER_DAY = 40;
const BLOCKS_PER_DAY = 200;

const creatorPath = (cr: CreatorRow) => ((cr.status ?? "published") === "published" ? `/hire/creators/${cr.handle}` : undefined);

/** a person, by the id of their creator profile or of their account: the two a client is given */
async function personOf(q: Q, key: string): Promise<{ userId?: string; seenAs: SeenAs; name: string; text: string; path?: string }> {
  const cr = await byKey(q, CREATORS, key);
  if (cr) return { userId: cr.userId, seenAs: "creator", name: cr.name, text: [cr.tagline, cr.bio].filter(Boolean).join("\n"), path: creatorPath(cr) };
  const [u] = key ? await q`select id, name from users where id = ${key}` : [];
  if (!u) throw notFound("ผู้ใช้");
  const emp = await employerOf(q, String(u.id));
  return { userId: String(u.id), seenAs: "employer", name: emp?.name || String(u.name), text: emp?.about ?? "" };
}

/** the account that made it; undefined for Edity's own and for samples, which have no account */
async function authorOf(q: Q, userId: string | undefined): Promise<string | undefined> {
  const [u] = userId ? await q`select id from users where id = ${userId}` : [];
  return u ? String(u.id) : undefined;
}

interface Found {
  /** undefined: a sample profile, nobody behind it */
  userId?: string;
  seenAs: SeenAs;
  orderId?: string;
  content: AdminReport["content"] & { path?: string };
}

/** what is being reported, copied as it is now, and whose it is */
async function find(q: Q, me: User, b: ReportRequest): Promise<Found> {
  const key = str(b.id, 80);
  const orderId = str(b.orderId, 80);
  switch (b.target) {
    case "user": {
      const p = await personOf(q, key);
      // from a chat: the admin can open the order, but only one that the two really share
      const ctx = orderId ? await loadCtx(q, orderId) : undefined;
      const shared = !!ctx && !!partyOf(ctx, me) && [ctx.o.buyerId, ctx.c?.userId].includes(p.userId);
      return { userId: p.userId, seenAs: p.seenAs, ...(shared ? { orderId } : {}), content: { title: p.name, text: p.text, path: p.path } };
    }
    case "message": {
      const ctx = await loadCtx(q, orderId);
      const party = ctx && partyOf(ctx, me);
      if (!ctx || !party) throw notFound("ออเดอร์");
      const m = ctx.o.messages.find((x) => x.id === key);
      if (!m || m.removedAt) throw notFound("ข้อความ");
      if (m.from === "system") throw bad("ข้อความจากระบบรายงานไม่ได้");
      if (m.from === party) throw bad("รายงานข้อความของตัวเองไม่ได้");
      const buyer = m.from === "buyer";
      return {
        userId: buyer ? ctx.o.buyerId : ctx.c?.userId,
        seenAs: buyer ? "employer" : "creator",
        orderId: ctx.o.id,
        content: { title: `${buyer ? ctx.o.buyerName : ctx.o.creatorName} ในแชตงาน "${ctx.o.title}"`, text: m.text },
      };
    }
    case "job": {
      const j = await byKey(q, JOBS, key);
      if (!j || j.removedAt) throw notFound("ประกาศงาน");
      return { userId: j.ownerId, seenAs: "employer", content: { title: `${j.title} (${j.brandName})`, text: j.body, path: `/jobs/${j.id}`, ...(j.images.length ? { images: j.images } : {}) } };
    }
    case "service": {
      const s = await byKey(q, SERVICES, key);
      const cr = s && (await byKey(q, CREATORS, s.creatorId));
      if (!s || s.removedAt || !cr) throw notFound("บริการ");
      return { userId: cr.userId, seenAs: "creator", content: { title: `${s.title} (${cr.name})`, text: s.description, path: `/hire/services/${s.id}` } };
    }
    case "template": {
      const t = await byKey(q, TEMPLATES, key);
      if (!t || t.status !== "published" || t.removedAt) throw notFound("เทมเพลต");
      return {
        userId: await authorOf(q, t.author.id),
        seenAs: "creator",
        content: { title: `${t.title} (${t.author.name})`, text: t.description, path: `/templates/${t.id}`, ...(/^https?:/.test(t.cover) ? { images: [t.cover] } : {}) },
      };
    }
    case "style_pack": {
      const p = await byKey(q, STYLE_PACKS, key);
      if (!p || p.status !== "published" || p.removedAt) throw notFound("Style Pack");
      return { userId: await authorOf(q, p.authorId), seenAs: "creator", content: { title: `${p.title} (${p.authorName})`, text: p.description } };
    }
    case "review": {
      const r = await byKey(q, REVIEWS, key);
      if (!r || r.removedAt) throw notFound("รีวิว");
      const [o] = await q`select buyer_id from orders where id = ${r.orderId}`;
      const cr = await byKey(q, CREATORS, r.creatorId);
      return {
        userId: o ? String(o.buyer_id) : undefined,
        seenAs: "employer",
        content: { title: `รีวิว ${r.rating} คะแนน โดย ${r.buyerName}`, text: r.text, path: cr && creatorPath(cr) },
      };
    }
    default:
      throw bad("เลือกสิ่งที่จะรายงานก่อน");
  }
}

export const safety = new Hono<Env>()
  .post("/reports", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as ReportRequest;
      if (!Object.hasOwn(REPORT_TARGETS, String(b.target))) throw bad("เลือกสิ่งที่จะรายงานก่อน");
      if (!Object.hasOwn(REPORT_REASONS, String(b.reason))) throw bad("เลือกเหตุผลก่อนส่ง");
      const found = await find(sql, me, b);
      if (found.userId === me.id) throw bad("รายงานตัวเองไม่ได้");
      if (!(await underDailyLimit(`user:${me.id}`, "report", REPORTS_PER_DAY))) throw new HttpError(429, "วันนี้ส่งรายงานครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
      const { path, ...content } = found.content;
      const blocked = !!b.block && !!found.userId;
      await tx(async (q) => {
        await q`
          insert into reports (id, reporter_id, target, target_id, reported_user_id, order_id, reason, note, content)
          values (${id("rpt")}, ${me.id}, ${b.target}, ${str(b.id, 80)}, ${found.userId ?? null}, ${found.orderId ?? null}, ${b.reason},
            ${str(b.note, REPORT_NOTE_MAX)}, ${q.json({ ...content, ...(path ? { path } : {}) })})
          on conflict (reporter_id, target, target_id) where status = 'open'
            do update set reason = excluded.reason, note = excluded.note, content = excluded.content, order_id = excluded.order_id`;
        if (blocked) await block(q, me, found.userId!, found.seenAs);
      });
      return c.json({ ok: true, blocked } satisfies ReportAnswer);
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/blocks", async (c) => {
    try {
      const me = requireUser(c);
      c.header("cache-control", "no-store");
      const items = await blockedBy(sql, me.id);
      return c.json({ items, nextCursor: null, total: items.length });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/blocks", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as { id?: string };
      const p = await personOf(sql, str(b.id, 80));
      if (!p.userId) throw bad("นี่คือโปรไฟล์ตัวอย่าง ไม่มีคนใช้บัญชีนี้ จึงบล็อกไม่ได้");
      if (!(await underDailyLimit(`user:${me.id}`, "block", BLOCKS_PER_DAY))) throw new HttpError(429, "วันนี้บล็อกครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
      await block(sql, me, p.userId, p.seenAs);
      const [made] = await blockedBy(sql, me.id, p.userId);
      return c.json({ block: made });
    } catch (e) {
      return toResponse(e);
    }
  })

  .delete("/blocks/:id", async (c) => {
    try {
      const me = requireUser(c);
      const [gone] = await sql`delete from blocks where id = ${c.req.param("id")} and user_id = ${me.id} returning id`;
      if (!gone) throw notFound("คนที่บล็อก");
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

/** the people `userId` blocked (or just one of them), under the name they were known by */
async function blockedBy(q: Q, userId: string, onlyId?: string): Promise<BlockedPerson[]> {
  const rows = await q`
    select b.id, b.seen_as, b.created_at, u.name, to_jsonb(c.*) as creator_row, e.name as shop, e.logo
    from blocks b join users u on u.id = b.blocked_user_id
      left join creators c on c.id = u.creator_id
      left join employers e on e.user_id = u.id
    where b.user_id = ${userId} ${onlyId ? q`and b.blocked_user_id = ${onlyId}` : q``}
    order by b.created_at desc, b.id`;
  return rows.map((r) => {
    const cr = r.creator_row ? fromRow(CREATORS, r.creator_row as Record<string, unknown>) : undefined;
    const asCreator = r.seen_as === "creator" && cr;
    const avatar = asCreator ? cr.avatar : r.logo ? String(r.logo) : undefined;
    return {
      id: String(r.id),
      name: asCreator ? cr.name : String(r.shop || r.name),
      ...(avatar ? { avatar } : {}),
      ...(asCreator && (cr.status ?? "published") === "published" ? { handle: cr.handle } : {}),
      at: new Date(r.created_at as string).toISOString(),
    };
  });
}

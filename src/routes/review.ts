/**
 * Draft review rooms (/review/<token> in the web app): a client watches a clip, pins comments to
 * moments, and approves it or asks for changes.
 *
 * Who gets in: anyone with the link, a password, or a list of emails. The buyer of the order a
 * link was sent for always gets in.
 *
 * What a viewer gets: a copy with the watermark burned into the picture (`previewUrl`, made in the
 * owner's browser and kept in a folder that only opens through signed links). The real clip's
 * address is never in a viewer's answer until it is released, so there is nothing to copy from
 * the page. The owner may turn the watermark off for a client they trust; the room then says so.
 *
 * When the real clip is released:
 * - linked to an order: when its buyer approves the draft (their money is already held), from here
 *   or from the order page. Everything goes through the order's own rules (lib/orders.ts)
 * - no order: the owner presses "release" after being paid. A viewer's approval is only a message
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Hono, type Context } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, fromRows, insert, ORDERS, REVIEW_COMMENTS, REVIEW_LINKS, save, USERS, VIDEOS, type ReviewLinkRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, blobPathname, deleteBlob, statBlob, viewableUrl } from "../lib/blob";
import { employerOf } from "../lib/employers";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { underDailyLimit, underMonthlyLimit } from "../lib/limits";
import { act, changeOrder, isApproved, loadCtx, submitReviewLink, type Ctx } from "../lib/orders";
import { asked, page } from "../lib/page";
import { activeEmployerPlan, planOf, withPlan } from "../lib/plans";
import { areBlocked, closedChat } from "../lib/safety";
import { addressKey, hmac, sameText, visitorKey } from "../lib/secret";
import { REVIEW_TAGS, type ReviewAccessMode, type ReviewComment, type ReviewLink, type ReviewRoomData, type User } from "../shared/api/types";

const scrypt = promisify(scryptCb) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
const PASS_FOR = 7 * 86_400_000;
const MAX_COMMENTS = 500;

/* ---------------- passwords ---------------- */

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await scrypt(password, salt, 32)).toString("hex")}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const got = await scrypt(password, salt, 32);
  const want = Buffer.from(key, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
/** what a browser keeps after the right password: ends after a week, or when the password changes */
const passOf = (r: ReviewLinkRow, exp: number) => `${exp}.${hmac("review-pass", `${r.id}|${exp}|${r.passwordHash ?? ""}`)}`;
function passOk(r: ReviewLinkRow, pass: string | undefined): boolean {
  const exp = Number(pass?.split(".")[0]);
  return !!pass && Number.isFinite(exp) && exp > Date.now() && sameText(pass, passOf(r, exp));
}

/* ---------------- the room ---------------- */

type Role = ReviewRoomData["role"];
interface Room {
  r: ReviewLinkRow;
  role: Role;
  locked?: ReviewRoomData["locked"];
  order?: Ctx;
}

async function openRoom(token: string, viewer: User | null, pass: string | undefined): Promise<Room> {
  const [row] = await sql`select * from review_links where token = ${str(token, 60)}`;
  if (!row) throw notFound("ลิงก์ตรวจงาน");
  const r = fromRow(REVIEW_LINKS, row);
  const order = r.orderId ? await loadCtx(sql, r.orderId) : undefined;
  if (viewer?.id === r.ownerId) return { r, role: "owner", order };
  if (viewer && order?.o.buyerId === viewer.id) return { r, role: "buyer", order };
  if (await areBlocked(sql, viewer?.id, r.ownerId)) throw notFound("ลิงก์ตรวจงาน");
  const locked: Room["locked"] =
    r.expiresAt && Date.parse(r.expiresAt) <= Date.now()
      ? "expired"
      : r.accessMode === "password"
        ? passOk(r, pass) ? undefined : "password"
        : r.accessMode === "emails"
          ? !viewer ? "signin" : r.allowedEmails.includes(viewer.email.toLowerCase()) ? undefined : "forbidden"
          : undefined;
  return { r, role: "guest", locked, order };
}

/** the buyer approved the draft, here or on the order page, or 72 hours passed */
const releasedTo = ({ r, order }: Room) => r.released || (!!order && isApproved(order.o));
const realUrl = (r: ReviewLinkRow) => viewableUrl(r.videoUrl, blobPath("videos", r.ownerId));

function linkView(room: Room, hideBranding: boolean): ReviewLink {
  const { r, role, order } = room;
  const { ownerId: _o, videoUrl: _v, previewUrl, passwordHash: _p, openCount, ...rest } = r;
  const approvedByOrder = order && isApproved(order.o) ? [...order.o.events].reverse().find((e) => e.status === "draft_approved" || e.status === "completed") : undefined;
  return {
    ...rest,
    ...(approvedByOrder && !r.approvedAt ? { approvedAt: approvedByOrder.at, approvedBy: order!.o.buyerName } : {}),
    released: releasedTo(room),
    watermarked: !!previewUrl,
    hideBranding,
    // the guest list and the counter are the owner's business
    allowedEmails: role === "owner" ? r.allowedEmails : [],
    ...(role === "owner" ? { openCount } : {}),
  };
}

async function roomData(room: Room): Promise<ReviewRoomData> {
  const { r, role, order, locked } = room;
  const owner = withPlan(await byKey(sql, USERS, r.ownerId));
  const cr = await byKey(sql, CREATORS, owner?.creatorId);
  const who = { ownerName: cr?.name || owner?.name || "ครีเอเตอร์บน Edity", ...(cr?.status === "published" ? { ownerHandle: cr.handle } : {}) };
  if (locked) return { locked, ...who, role, comments: [] };
  const agency = order ? await employerOf(sql, order.o.buyerId).then((e) => activeEmployerPlan(e?.plan, e?.planUntil) === "agency") : false;
  const rows = await sql`select * from review_comments where review_id = ${r.id} order by round desc, time_sec, created_at limit ${MAX_COMMENTS}`;
  const comments = fromRows(REVIEW_COMMENTS, rows).map(({ authorEmail, ...m }) => (role === "owner" && authorEmail ? { ...m, authorEmail } : m));
  const real = realUrl(r);
  const free = role === "owner" || releasedTo(room);
  return {
    ...who,
    role,
    review: linkView(room, owner?.plan === "pro" || agency),
    comments,
    streamUrl: free || !r.previewUrl ? real : viewableUrl(r.previewUrl, blobPath("previews", r.ownerId)),
    ...(free ? { downloadUrl: real } : {}),
    ...(order && role !== "guest" ? { order: { id: order.o.id, title: order.o.title, status: order.o.status, revisionsLeft: Math.max(0, order.o.revisionsAllowed - order.o.revisionsUsed) } } : {}),
  };
}

const passFrom = (c: Context) => c.req.header("x-review-pass") || undefined;
/** the room, or an error when the caller may not be inside */
async function inside(c: Context<Env>): Promise<Room> {
  const room = await openRoom(c.req.param("token") ?? "", c.get("user"), passFrom(c));
  if (room.locked) throw new HttpError(403, "เปิดลิงก์ตรวจงานใหม่อีกครั้งก่อน", room.locked);
  return room;
}
const slowDown = () => new HttpError(429, "ทำรายการบ่อยเกินไป ลองใหม่ภายหลัง");

/* ---------------- making a link ---------------- */

interface LinkBody {
  videoId?: string;
  /** the copy with the watermark, uploaded with kind "preview" */
  previewUrl?: string;
  /** the owner chose to show viewers the real clip */
  unprotected?: boolean;
  title?: string;
  accessMode?: ReviewAccessMode;
  password?: string;
  allowedEmails?: string[];
  expiresDays?: number;
  orderId?: string;
  note?: string;
}

/** the clip of a draft: one from the owner's library, with its watermarked copy */
async function clipOf(u: User, b: LinkBody): Promise<{ videoId: string; videoUrl: string; previewUrl?: string; title: string }> {
  const v = await byKey(sql, VIDEOS, str(b.videoId, 60));
  if (!v || v.userId !== u.id) throw notFound("คลิปในคลังวิดีโอ");
  const base = { videoId: v.id, videoUrl: v.url, title: v.title };
  if (b.unprotected) return base;
  const preview = str(b.previewUrl, 800);
  if (!blobPathname(preview)?.startsWith(`${blobPath("previews", u.id)}/`)) throw bad("ยังไม่มีไฟล์ตัวอย่างที่ใส่ลายน้ำ ลองสร้างลิงก์ใหม่");
  if (!(await statBlob(preview))) throw notFound("ไฟล์ตัวอย่างที่อัปโหลด");
  return { ...base, previewUrl: preview };
}

/** who may open it; `r` is changed in place */
async function applyAccess(r: ReviewLinkRow, b: LinkBody) {
  if (b.accessMode === undefined) return;
  const mode: ReviewAccessMode = b.accessMode === "password" || b.accessMode === "emails" ? b.accessMode : "public";
  if (mode === "password") {
    const password = typeof b.password === "string" ? b.password.trim().slice(0, 64) : "";
    if (password || !r.passwordHash) {
      if (password.length < 6) throw bad("ตั้งรหัสผ่านอย่างน้อย 6 ตัวอักษร");
      r.passwordHash = await hashPassword(password);
    }
  } else r.passwordHash = undefined;
  if (mode === "emails") {
    const emails = [...new Set((Array.isArray(b.allowedEmails) ? b.allowedEmails : []).map((e) => str(e, 120).toLowerCase()).filter((e) => /^\S+@\S+\.\S+$/.test(e)))].slice(0, 30);
    // the buyer of the linked order is let in without being on the list
    if (!emails.length && !r.orderId) throw bad("ใส่อีเมลของคนที่เปิดดูได้อย่างน้อย 1 อีเมล");
    r.allowedEmails = emails;
  } else r.allowedEmails = [];
  r.accessMode = mode;
}

/** a new version in the same link: old comments stay, marked with the round they were written on */
function nextRound(r: ReviewLinkRow, clip: { videoId: string; videoUrl: string; previewUrl?: string }) {
  Object.assign(r, { videoId: clip.videoId, videoUrl: clip.videoUrl, previewUrl: clip.previewUrl, round: r.round + 1, approvedAt: undefined, approvedBy: undefined, changesRequestedAt: undefined });
}

async function sendToOrder(q: Q, orderId: string, u: User, token: string, note: string) {
  const ctx = await loadCtx(q, orderId, true);
  if (!ctx) throw notFound("ออเดอร์");
  await changeOrder(q, ctx, () => submitReviewLink(ctx, u, token, note || "ส่งร่างให้ตรวจ"));
}

export const reviews = new Hono<Env>()
  .get("/mine", async (c) => {
    try {
      const u = requireUser(c);
      const video = str(c.req.query("video"), 60);
      const order = str(c.req.query("order"), 60);
      // `open=1`: links that can take another round of a clip, so not an order's and not handed over yet
      const open = c.req.query("open") === "1";
      const { rows, ...more } = await page(asked(c), {
        name: "review-links",
        max: 200,
        select: sql`r.*, o.status as order_status,
          (select count(*)::int from review_comments rc where rc.review_id = r.id and not rc.resolved and rc.author_role = 'client') as comment_count`,
        from: sql`review_links r left join orders o on o.id = r.order_id`,
        where: sql`r.owner_id = ${u.id} ${video ? sql`and r.video_id = ${video}` : sql``} ${order ? sql`and r.order_id = ${order}` : sql``} ${open ? sql`and r.order_id is null and not r.allow_download` : sql``}`,
        order: [
          { by: sql`r.created_at`, type: "time", desc: true },
          { by: sql`r.id`, type: "text" },
        ],
      });
      const items = rows.map((row) => {
        const r = fromRow(REVIEW_LINKS, row);
        const order = row.order_status ? ({ o: { status: row.order_status, events: [], buyerName: "" } } as unknown as Ctx) : undefined;
        return { ...linkView({ r, role: "owner", order }, u.plan === "pro"), commentCount: Number(row.comment_count) };
      });
      return c.json({ items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as LinkBody;
      const clip = await clipOf(u, b);
      const note = str(b.note, 1000);
      const orderId = str(b.orderId, 60) || undefined;
      const draft: ReviewLinkRow = {
        id: id("revl"),
        token: randomBytes(12).toString("base64url"),
        ownerId: u.id,
        videoId: clip.videoId,
        videoUrl: clip.videoUrl,
        previewUrl: clip.previewUrl,
        title: str(b.title, 120) || clip.title || "ร่างรอตรวจ",
        accessMode: "public",
        allowedEmails: [],
        orderId,
        round: 1,
        released: false,
        openCount: 0,
        createdAt: now(),
      };
      // a draft for an order opens for its buyer only, unless the creator says otherwise
      await applyAccess(draft, { ...b, accessMode: b.accessMode ?? (orderId ? "emails" : "public") });
      const days = int(b.expiresDays, 0);
      if (days > 0 && !orderId) draft.expiresAt = new Date(Date.now() + Math.min(90, days) * 86_400_000).toISOString();

      // links for work on Edity are part of that work and never count against the plan
      const perMonth = planOf(u).reviewLinksPerMonth ?? 1;
      if (!orderId && perMonth >= 0 && !(await underMonthlyLimit(u.id, "review-link", perMonth)))
        throw new HttpError(402, `แพ็กเกจฟรีสร้างลิงก์ตรวจงานได้เดือนละ ${perMonth} ลิงก์ และเดือนนี้ใช้ครบแล้ว`, "plan");

      const saved = await tx(async (q) => {
        if (!orderId) return insert(q, REVIEW_LINKS, draft);
        // one link per order: sending again is the next round of the same link
        const [cur] = await q`select * from review_links where order_id = ${orderId} and owner_id = ${u.id} order by created_at desc limit 1 for update`;
        let r = draft;
        if (cur) {
          r = fromRow(REVIEW_LINKS, cur);
          nextRound(r, clip);
          await save(q, REVIEW_LINKS, r);
        } else await insert(q, REVIEW_LINKS, r);
        await sendToOrder(q, orderId, u, r.token, note);
        return r;
      });
      return c.json({ review: linkView({ r: saved, role: "owner" }, u.plan === "pro") });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** who may open it, its title and its end date */
  .patch("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as LinkBody;
      const r = await tx(async (q) => {
        const r = await byKey(q, REVIEW_LINKS, c.req.param("id"), true);
        if (!r || r.ownerId !== u.id) throw notFound("ลิงก์ตรวจงาน");
        await applyAccess(r, b);
        if (b.title !== undefined) r.title = str(b.title, 120) || r.title;
        if (b.expiresDays !== undefined) r.expiresAt = int(b.expiresDays) > 0 ? new Date(Date.now() + Math.min(90, int(b.expiresDays)) * 86_400_000).toISOString() : undefined;
        return save(q, REVIEW_LINKS, r);
      });
      return c.json({ review: linkView({ r, role: "owner", order: r.orderId ? await loadCtx(sql, r.orderId) : undefined }, u.plan === "pro") });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** the next version of the draft, at the same address */
  .post("/:id/version", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as LinkBody;
      const clip = await clipOf(u, b);
      let old: string | undefined;
      const r = await tx(async (q) => {
        const r = await byKey(q, REVIEW_LINKS, c.req.param("id"), true);
        if (!r || r.ownerId !== u.id) throw notFound("ลิงก์ตรวจงาน");
        if (r.released) throw bad("ปล่อยไฟล์จริงไปแล้ว สร้างลิงก์ใหม่สำหรับคลิปใหม่");
        old = r.previewUrl;
        nextRound(r, clip);
        await save(q, REVIEW_LINKS, r);
        if (r.orderId) await sendToOrder(q, r.orderId, u, r.token, str(b.note, 1000));
        return r;
      });
      await deleteBlob(old, blobPath("previews", u.id));
      return c.json({ review: linkView({ r, role: "owner", order: r.orderId ? await loadCtx(sql, r.orderId) : undefined }, u.plan === "pro") });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** the owner has been paid: viewers may download the real clip (or stop) */
  .post("/:id/release", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as { released?: boolean };
      const r = await tx(async (q) => {
        const r = await byKey(q, REVIEW_LINKS, c.req.param("id"), true);
        if (!r || r.ownerId !== u.id) throw notFound("ลิงก์ตรวจงาน");
        if (r.orderId) throw bad("งานนี้อยู่ในออเดอร์ ไฟล์จริงเปิดให้ผู้จ้างเองเมื่ออนุมัติร่าง");
        r.released = b.released !== false;
        return save(q, REVIEW_LINKS, r);
      });
      return c.json({ review: linkView({ r, role: "owner" }, u.plan === "pro") });
    } catch (e) {
      return toResponse(e);
    }
  })

  .delete("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const r = await byKey(sql, REVIEW_LINKS, c.req.param("id"));
      if (!r || r.ownerId !== u.id) throw notFound("ลิงก์ตรวจงาน");
      if (r.orderId) {
        const o = await byKey(sql, ORDERS, r.orderId);
        if (o && !["completed", "refunded", "cancelled"].includes(o.status)) throw bad("ลิงก์นี้ใช้กับงานที่ยังไม่จบ ลบได้หลังปิดงาน");
      }
      await sql`delete from review_links where id = ${r.id}`;
      await deleteBlob(r.previewUrl, blobPath("previews", u.id));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- inside the room ---- */
  .get("/:token", async (c) => {
    try {
      c.header("cache-control", "no-store");
      const room = await openRoom(c.req.param("token"), c.get("user"), passFrom(c));
      if (!room.locked && room.role !== "owner" && (await underDailyLimit(`room:${room.r.id}:${visitorKey(c)}`, "review-open", 1)))
        await sql`update review_links set open_count = open_count + 1 where id = ${room.r.id}`;
      return c.json(await roomData(room));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:token/unlock", async (c) => {
    try {
      const b = (await c.req.json()) as { password?: string };
      const room = await openRoom(c.req.param("token"), c.get("user"), undefined);
      const { r } = room;
      if (room.locked !== "password" || !r.passwordHash) return c.json({ room: await roomData(room) });
      // guessing is slow from one address, and slow for the link as a whole
      if (!(await underDailyLimit(`room:${r.id}:${addressKey(c)}`, "review-unlock", 15)) || !(await underDailyLimit(`room:${r.id}`, "review-unlock", 300)))
        throw new HttpError(429, "ลองรหัสผ่านหลายครั้งเกินไป ลองใหม่พรุ่งนี้ หรือขอลิงก์ใหม่จากเจ้าของ");
      if (!(await verifyPassword(str(b.password, 64), r.passwordHash))) throw new HttpError(403, "รหัสผ่านไม่ถูกต้อง", "password");
      const pass = passOf(r, Date.now() + PASS_FOR);
      c.header("cache-control", "no-store");
      return c.json({ room: await roomData({ ...room, locked: undefined }), pass });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:token/comments", async (c) => {
    try {
      const room = await inside(c);
      const u = c.get("user");
      const b = (await c.req.json()) as { timeSec?: number; authorName?: string; tag?: string; text?: string };
      const text = str(b.text, 600);
      if (!text) throw bad("พิมพ์คอมเมนต์ก่อนส่ง");
      const name = u?.name || str(b.authorName, 60);
      if (!name) throw bad("ใส่ชื่อของคุณก่อนส่งคอมเมนต์");
      // notes on the draft are part of paid work; once that work is over, a block stops them like any message
      const { order } = room;
      if (order && room.role !== "guest" && ["completed", "cancelled", "refunded"].includes(order.o.status) && (await areBlocked(sql, order.o.buyerId, order.c?.userId))) throw closedChat();
      if (!(await underDailyLimit(`room:${room.r.id}:${addressKey(c)}`, "review-comment", 120))) throw slowDown();
      const [{ n }] = await sql`select count(*)::int as n from review_comments where review_id = ${room.r.id}`;
      if (n >= MAX_COMMENTS) throw bad("ลิงก์นี้มีคอมเมนต์เต็มแล้ว");
      const t = Number(b.timeSec);
      const m: ReviewComment = {
        id: id("rcm"),
        reviewId: room.r.id,
        timeSec: Number.isFinite(t) ? Math.min(36_000, Math.max(0, Math.round(t * 10) / 10)) : 0,
        authorName: name,
        authorEmail: u?.email ?? "",
        authorRole: room.role === "owner" ? "owner" : "client",
        tag: b.tag && b.tag in REVIEW_TAGS ? b.tag : "",
        text,
        round: room.r.round,
        resolved: false,
        createdAt: now(),
      };
      await insert(sql, REVIEW_COMMENTS, m);
      const { authorEmail: _e, ...out } = m;
      return c.json({ comment: out });
    } catch (e) {
      return toResponse(e);
    }
  })

  .patch("/:token/comments/:cid", async (c) => {
    try {
      const room = await inside(c);
      if (room.role !== "owner") throw forbidden("เจ้าของคลิปเป็นคนติ๊กว่าแก้แล้ว");
      const b = (await c.req.json()) as { resolved?: boolean };
      const [row] = await sql`update review_comments set resolved = ${!!b.resolved} where id = ${c.req.param("cid")} and review_id = ${room.r.id} returning *`;
      if (!row) throw notFound("คอมเมนต์");
      return c.json({ comment: fromRow(REVIEW_COMMENTS, row) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:token/approve", async (c) => {
    try {
      const room = await inside(c);
      const u = c.get("user");
      const { r, role, order } = room;
      if (role === "owner") throw forbidden("ลูกค้าเป็นคนอนุมัติ");
      const b = (await c.req.json().catch(() => ({}))) as { name?: string };
      const name = u?.name || str(b.name, 60);
      if (!name) throw bad("ใส่ชื่อของคุณก่อนอนุมัติ");
      if (order) {
        if (role !== "buyer" || !u) throw forbidden("งานนี้อยู่ในออเดอร์ ผู้จ้างต้องเข้าสู่ระบบแล้วอนุมัติเอง");
        await tx(async (q) => {
          const ctx = (await loadCtx(q, order.o.id, true))!;
          await changeOrder(q, ctx, () => act(ctx, u, "approve_draft", {}));
          await q`update review_links set approved_at = now(), approved_by = ${name}, changes_requested_at = null where id = ${r.id}`;
        });
      } else {
        if (!(await underDailyLimit(`room:${r.id}:${addressKey(c)}`, "review-answer", 20))) throw slowDown();
        await sql`update review_links set approved_at = coalesce(approved_at, now()), approved_by = coalesce(approved_by, ${name}), changes_requested_at = null where id = ${r.id}`;
      }
      return c.json(await roomData(await openRoom(r.token, u, passFrom(c))));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** "please change these": uses one of the order's revision rounds when there is an order */
  .post("/:token/changes", async (c) => {
    try {
      const room = await inside(c);
      const u = c.get("user");
      const { r, role, order } = room;
      if (role === "owner") throw forbidden("ลูกค้าเป็นคนขอแก้");
      const b = (await c.req.json().catch(() => ({}))) as { note?: string };
      const note = str(b.note, 600);
      const [{ n }] = await sql`select count(*)::int as n from review_comments where review_id = ${r.id} and round = ${r.round} and author_role = 'client'`;
      if (!n && note.length < 5) throw bad("ปักคอมเมนต์ในคลิป หรือเขียนจุดที่อยากให้แก้ก่อน");
      if (order) {
        if (role !== "buyer" || !u) throw forbidden("งานนี้อยู่ในออเดอร์ ผู้จ้างต้องเข้าสู่ระบบแล้วส่งขอแก้เอง");
        await tx(async (q) => {
          const ctx = (await loadCtx(q, order.o.id, true))!;
          await changeOrder(q, ctx, () => act(ctx, u, "request_revision", { note: note.length >= 5 ? note : `ขอแก้ตามคอมเมนต์ ${n} จุดในห้องตรวจงาน` }));
          await q`update review_links set changes_requested_at = now() where id = ${r.id}`;
        });
      } else {
        if (r.approvedAt) throw bad("คลิปนี้อนุมัติไปแล้ว");
        if (!(await underDailyLimit(`room:${r.id}:${addressKey(c)}`, "review-answer", 20))) throw slowDown();
        await sql`update review_links set changes_requested_at = now() where id = ${r.id}`;
      }
      return c.json(await roomData(await openRoom(r.token, u, passFrom(c))));
    } catch (e) {
      return toResponse(e);
    }
  });

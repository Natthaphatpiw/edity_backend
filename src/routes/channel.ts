/**
 * The numbers of a creator's own channel (/v1/hub/channel). Works without TikTok's keys: the creator
 * links the channel and types the numbers, and Edity keeps the history.
 *
 *   GET    /             ChannelStats
 *   PUT    /             ChannelInput: today's numbers
 *   PUT    /clips        ChannelClipInput: one clip, by its link
 *   DELETE /clips/:id
 *   DELETE /days/:day    a day that was typed in wrong
 *   POST   /connect      { client } → ChannelConnect
 *   POST   /connected    { code, state } what TikTok's page answered with
 *   POST   /refresh      reads TikTok again now
 *   DELETE /             disconnects, and deletes every number kept
 */
import { Hono } from "hono";
import { sql, tx } from "../db/sql";
import { requireUser, type Env } from "../lib/auth";
import { channelOf, forgetChannel, handIn, MAX_CLIPS, refreshIfOld, saveGrant, syncChannel, thaiToday } from "../lib/channel";
import { bad, forbidden, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { authorizeUrl, Disconnected, exchange, stateHolds, tiktokReady, titleOf } from "../lib/tiktok";
import type { ChannelClipInput, ChannelConnect, ChannelInput, User } from "../shared/api/types";

const MAX_COUNT = 100_000_000_000;
/** a number that was given; undefined when the field is missing or empty */
function count(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = int(v, -1);
  if (n < 0 || n > MAX_COUNT) throw bad("ใส่ตัวเลขตั้งแต่ 0 ขึ้นไป");
  return n;
}

/** a TikTok link, whatever it has after it; null for any other address */
function tiktokLink(v: string): URL | null {
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return /^https?:$/.test(u.protocol) && /(^|\.)tiktok\.com$/i.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

/** "@name", "name" or a link to the profile */
function accountFrom(v: unknown): { handle: string; url: string } {
  const s = str(v, 300);
  const link = s.includes("/") ? tiktokLink(s) : null;
  const handle = (link ? (/^\/@([^/]+)/.exec(decodeURIComponent(link.pathname))?.[1] ?? "") : s.replace(/^@/, "")).toLowerCase();
  if (!/^[a-z0-9._]{2,24}$/.test(handle)) throw bad("ใส่ลิงก์โปรไฟล์ TikTok หรือชื่อบัญชี เช่น @name");
  return { handle, url: `https://www.tiktok.com/@${handle}` };
}

/** which clip a link is: TikTok's own number, or the code of a short link */
function clipFrom(v: unknown): { id: string; url: string } {
  const u = tiktokLink(str(v, 500));
  const long = u && /^\/@[^/]+\/(?:video|photo)\/(\d{6,25})/.exec(decodeURIComponent(u.pathname));
  const short = u && /^\/(?:t\/)?([A-Za-z0-9]{6,20})\/?$/.exec(u.pathname);
  if (!u || (!long && !short)) throw bad("ใส่ลิงก์ของคลิปใน TikTok");
  return { id: long ? long[1] : `s_${short![1]}`, url: `https://${u.hostname.toLowerCase()}${u.pathname}` };
}

const isConnected = async (u: User) => (await sql`select 1 from channels where user_id = ${u.id} and token is not null`).length > 0;
/** typed numbers and TikTok's do not go into one graph */
async function typed(u: User) {
  if (await isConnected(u)) throw new HttpError(400, "ช่องนี้เชื่อมกับ TikTok อยู่ ตัวเลขมาจาก TikTok โดยตรง", "connected");
}

export const channel = new Hono<Env>()
  .use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    await next();
  })
  .get("/", async (c) => {
    try {
      const u = requireUser(c);
      await refreshIfOld(u.id);
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .put("/", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as ChannelInput;
      await typed(u);
      const account = b.account !== undefined ? accountFrom(b.account) : undefined;
      const [followers, likes, videos] = [count(b.followers), count(b.likes), count(b.videos)];
      await tx(async (q) => {
        await q`
          insert into channels (user_id, handle, url) values (${u.id}, ${account?.handle ?? ""}, ${account?.url ?? ""})
          on conflict (user_id) do update set updated_at = now() ${account ? q`, handle = excluded.handle, url = excluded.url` : q``}`;
        if (followers === undefined && likes === undefined && videos === undefined) return;
        await q`
          insert into channel_days (user_id, day, followers, likes, videos, source)
          values (${u.id}, ${thaiToday()}, ${followers ?? null}, ${likes ?? null}, ${videos ?? null}, 'manual')
          on conflict (user_id, day) do update set updated_at = now(), source = 'manual',
            followers = coalesce(excluded.followers, channel_days.followers), likes = coalesce(excluded.likes, channel_days.likes), videos = coalesce(excluded.videos, channel_days.videos)`;
      });
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .put("/clips", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as Partial<ChannelClipInput>;
      await typed(u);
      const { id, url } = clipFrom(b.url);
      const numbers = { views: count(b.views), likes: count(b.likes), comments: count(b.comments), shares: count(b.shares) };
      const posted = /^\d{4}-\d{2}-\d{2}$/.test(String(b.postedAt)) && !Number.isNaN(Date.parse(String(b.postedAt))) ? `${b.postedAt}T00:00:00+07:00` : null;
      const [has] = await sql`select title from channel_clips where user_id = ${u.id} and id = ${id}`;
      if (!has) {
        const [{ n }] = await sql`select count(*)::int as n from channel_clips where user_id = ${u.id}`;
        if (n >= MAX_CLIPS) throw bad(`เก็บได้ ${MAX_CLIPS} คลิป ลบคลิปเก่าก่อน`);
      }
      const title = str(b.title, 150) || String(has?.title ?? "") || (await titleOf(url)) || "คลิป TikTok";
      await sql`
        insert into channel_clips (user_id, id, title, url, posted_at, views, likes, comments, shares, source)
        values (${u.id}, ${id}, ${title}, ${url}, ${posted}, ${numbers.views ?? 0}, ${numbers.likes ?? 0}, ${numbers.comments ?? 0}, ${numbers.shares ?? 0}, 'manual')
        on conflict (user_id, id) do update set title = excluded.title, updated_at = now(), posted_at = coalesce(excluded.posted_at, channel_clips.posted_at),
          views = coalesce(${numbers.views ?? null}::bigint, channel_clips.views), likes = coalesce(${numbers.likes ?? null}::bigint, channel_clips.likes),
          comments = coalesce(${numbers.comments ?? null}::bigint, channel_clips.comments), shares = coalesce(${numbers.shares ?? null}::bigint, channel_clips.shares)`;
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/clips/:id", async (c) => {
    try {
      const u = requireUser(c);
      await typed(u);
      const [gone] = await sql`delete from channel_clips where user_id = ${u.id} and id = ${c.req.param("id")} returning id`;
      if (!gone) throw notFound("คลิปนี้");
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/days/:day", async (c) => {
    try {
      const u = requireUser(c);
      await typed(u);
      const day = c.req.param("day");
      const [gone] = /^\d{4}-\d{2}-\d{2}$/.test(day) ? await sql`delete from channel_days where user_id = ${u.id} and to_char(day, 'YYYY-MM-DD') = ${day} returning day` : [];
      if (!gone) throw notFound("ตัวเลขของวันนี้");
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/connect", async (c) => {
    try {
      const u = requireUser(c);
      if (!tiktokReady()) throw new HttpError(503, "ยังเชื่อมกับ TikTok ไม่ได้ ใส่ตัวเลขเองไปก่อนได้");
      const b = (await c.req.json().catch(() => ({}))) as { client?: string };
      return c.json({ url: authorizeUrl(u.id, b.client === "app" ? "app" : "web") } satisfies ChannelConnect);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/connected", async (c) => {
    try {
      const u = requireUser(c);
      if (!tiktokReady()) throw new HttpError(503, "ยังเชื่อมกับ TikTok ไม่ได้ ใส่ตัวเลขเองไปก่อนได้");
      const b = (await c.req.json().catch(() => ({}))) as { code?: string; state?: string };
      if (!stateHolds(u.id, str(b.state, 400))) throw forbidden("การเชื่อมนี้หมดเวลาหรือเริ่มจากบัญชีอื่น กดเชื่อม TikTok ใหม่อีกครั้ง");
      const grant = await exchange(str(b.code, 2000)).catch((e) => {
        throw e instanceof Disconnected ? bad("TikTok ไม่รับการเชื่อมนี้ ลองเชื่อมใหม่อีกครั้ง") : e;
      });
      const [other] = await sql`select 1 from channels where open_id = ${grant.openId} and user_id <> ${u.id}`;
      if (other) throw bad("ช่อง TikTok นี้เชื่อมกับบัญชี Edity อื่นอยู่ ยกเลิกการเชื่อมที่บัญชีนั้นก่อน");
      await saveGrant(u.id, grant);
      await syncChannel(u.id);
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/refresh", async (c) => {
    try {
      const u = requireUser(c);
      if (!(await isConnected(u))) throw bad("ยังไม่ได้เชื่อมกับ TikTok");
      if (!(await underDailyLimit(`user:${u.id}`, "channel-refresh", 20))) throw new HttpError(429, "วันนี้อัปเดตบ่อยแล้ว ลองใหม่พรุ่งนี้");
      if (!(await syncChannel(u.id)) && !(await channelOf(u)).expired) throw new HttpError(502, "TikTok ไม่ตอบ ลองใหม่อีกครั้ง");
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  })

  .delete("/", async (c) => {
    try {
      const u = requireUser(c);
      await handIn(await tx((q) => forgetChannel(q, u.id)));
      return c.json(await channelOf(u));
    } catch (e) {
      return toResponse(e);
    }
  });

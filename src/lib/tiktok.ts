/**
 * TikTok's Display API (Login Kit): a creator's own numbers, read with their permission.
 * https://developers.tiktok.com/doc/display-api-overview
 *
 * Off until all four are set: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI (a page of
 * the web app, exactly as registered with TikTok) and TIKTOK_TOKEN_KEY (32 random bytes in base64,
 * encrypts the tokens we keep). TIKTOK_API_BASE points at a stand-in, on this machine only.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { HttpError } from "./http";
import { hmac, sameText } from "./secret";

const env = (name: string) => process.env[name]?.trim() ?? "";
const standIn = (() => {
  try {
    const u = new URL(env("TIKTOK_API_BASE"));
    return ["localhost", "127.0.0.1"].includes(u.hostname) && !process.env.VERCEL ? u.origin : "";
  } catch {
    return "";
  }
})();
const API = standIn || "https://open.tiktokapis.com";
const SITE = standIn || "https://www.tiktok.com";
const SCOPES = ["user.info.basic", "user.info.profile", "user.info.stats", "video.list"];
const STATE_FOR = 15 * 60_000;
const tokenKey = () => Buffer.from(env("TIKTOK_TOKEN_KEY"), "base64");

export const tiktokReady = () => !!env("TIKTOK_CLIENT_KEY") && !!env("TIKTOK_CLIENT_SECRET") && /^https?:\/\//.test(env("TIKTOK_REDIRECT_URI")) && tokenKey().length === 32;

/** TikTok does not know this connection any more: the person has to connect again */
export class Disconnected extends Error {}

export interface Tokens {
  access: string;
  refresh: string;
}
export interface Grant {
  tokens: Tokens;
  openId: string;
  until: Date;
  refreshUntil: Date;
}

export function seal(t: Tokens): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", tokenKey(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(t), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function unseal(v: string): Tokens {
  const b = Buffer.from(v, "base64");
  const d = createDecipheriv("aes-256-gcm", tokenKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
}

/* ---------------- asking for permission ---------------- */

/** the page to open. `state` only works for the account that asked, for 15 minutes; it starts with who gets the answer */
export function authorizeUrl(userId: string, client: "web" | "app"): string {
  const body = `${client}.${Date.now() + STATE_FOR}.${randomBytes(9).toString("hex")}`;
  const u = new URL(`${SITE}/v2/auth/authorize/`);
  u.search = new URLSearchParams({
    client_key: env("TIKTOK_CLIENT_KEY"),
    scope: SCOPES.join(","),
    response_type: "code",
    redirect_uri: env("TIKTOK_REDIRECT_URI"),
    state: `${body}.${hmac("tiktok-state", `${userId}.${body}`)}`,
  }).toString();
  return u.href;
}
export function stateHolds(userId: string, state: string): boolean {
  const at = state.lastIndexOf(".");
  const body = state.slice(0, at);
  return at > 0 && sameText(state.slice(at + 1), hmac("tiktok-state", `${userId}.${body}`)) && Number(body.split(".")[1]) > Date.now();
}

async function form(path: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: env("TIKTOK_CLIENT_KEY"), client_secret: env("TIKTOK_CLIENT_SECRET"), ...fields }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (r.status >= 500) throw new HttpError(502, "TikTok ไม่ตอบ ลองใหม่อีกครั้ง");
  return j;
}
function grantFrom(j: Record<string, unknown>): Grant {
  if (typeof j.access_token !== "string" || typeof j.refresh_token !== "string") throw new Disconnected(String(j.error ?? "no token"));
  const given = String(j.scope ?? "").split(",");
  if (!SCOPES.every((s) => given.includes(s))) throw new HttpError(400, "ต้องอนุญาตให้ Edity อ่านโปรไฟล์ ยอดรวม และรายการคลิปครบทุกข้อ ลองเชื่อมใหม่อีกครั้ง", "scope");
  const at = (sec: unknown) => new Date(Date.now() + (Number(sec) || 0) * 1000);
  return { tokens: { access: j.access_token, refresh: j.refresh_token }, openId: String(j.open_id ?? ""), until: at(j.expires_in), refreshUntil: at(j.refresh_expires_in) };
}
export const exchange = async (code: string) => grantFrom(await form("/v2/oauth/token/", { code, grant_type: "authorization_code", redirect_uri: env("TIKTOK_REDIRECT_URI") }));
/** the old refresh token stops working the moment this answers: save the new one */
export const refresh = async (t: Tokens) => grantFrom(await form("/v2/oauth/token/", { grant_type: "refresh_token", refresh_token: t.refresh }));
export const revoke = (t: Tokens) => form("/v2/oauth/revoke/", { token: t.access }).then(() => undefined, () => undefined);

/* ---------------- reading ---------------- */

async function read(path: string, fields: string[], token: string, body?: object): Promise<Record<string, unknown>> {
  const r = await fetch(`${API}${path}?fields=${fields.join(",")}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  const j = (await r.json().catch(() => ({}))) as { data?: Record<string, unknown>; error?: { code?: string } };
  const code = j.error?.code ?? "";
  if (r.status === 401 || ["access_token_invalid", "scope_not_authorized"].includes(code)) throw new Disconnected(code);
  if (!r.ok || (code && code !== "ok")) throw new HttpError(502, "TikTok ไม่ตอบ ลองใหม่อีกครั้ง");
  return j.data ?? {};
}

export interface TikTokVideo {
  id: string;
  title: string;
  url: string;
  thumb?: string;
  postedAt?: Date;
  views: number;
  likes: number;
  comments: number;
  shares: number;
}

const count = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));

export async function profileOf(token: string) {
  const { user } = (await read("/v2/user/info/", ["open_id", "username", "profile_deep_link", "follower_count", "likes_count", "video_count"], token)) as { user?: Record<string, unknown> };
  return { handle: String(user?.username ?? ""), url: String(user?.profile_deep_link ?? ""), followers: count(user?.follower_count), likes: count(user?.likes_count), videos: count(user?.video_count) };
}

/** the newest public clips, `max` at most */
export async function videosOf(token: string, max: number): Promise<TikTokVideo[]> {
  const out: TikTokVideo[] = [];
  let cursor: unknown;
  while (out.length < max) {
    const d = (await read(
      "/v2/video/list/",
      ["id", "title", "video_description", "create_time", "cover_image_url", "share_url", "view_count", "like_count", "comment_count", "share_count"],
      token,
      { max_count: Math.min(20, max - out.length), ...(cursor ? { cursor } : {}) },
    )) as { videos?: Record<string, unknown>[]; cursor?: unknown; has_more?: boolean };
    for (const v of d.videos ?? [])
      out.push({
        id: String(v.id),
        title: String(v.title || v.video_description || "").slice(0, 150),
        url: String(v.share_url ?? ""),
        ...(v.cover_image_url ? { thumb: String(v.cover_image_url) } : {}),
        ...(v.create_time ? { postedAt: new Date(Number(v.create_time) * 1000) } : {}),
        views: count(v.view_count),
        likes: count(v.like_count),
        comments: count(v.comment_count),
        shares: count(v.share_count),
      });
    if (!d.has_more || !d.videos?.length) break;
    cursor = d.cursor;
  }
  return out;
}

/** what a public clip is called, from TikTok's public oEmbed address; "" when it does not say */
export async function titleOf(url: string): Promise<string> {
  const r = await fetch(`${SITE}/oembed?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(4_000) }).catch(() => null);
  const j = r?.ok ? ((await r.json().catch(() => null)) as { title?: unknown } | null) : null;
  return typeof j?.title === "string" ? j.title.trim().slice(0, 150) : "";
}

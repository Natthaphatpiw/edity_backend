/**
 * Direct uploads. The browser or phone says what it wants to store and gets links that take exactly
 * that file; the file goes straight to the store and never passes through this server, so large
 * clips are fine. Where files go and how the store is spoken to stays in here: clients only PUT.
 *
 *   POST /          { kind | orderId, name, contentType, size } → UploadTarget
 *   POST /finish    { ticket } → UploadFinish, for a file sent in parts
 *
 * Type and size are part of each link's signature, so a link takes no other file. A whole file is
 * never written over (`if-none-match`): a draft cannot change after it was handed in.
 *
 * What is being uploaded:
 * - `{ orderId }`: a draft clip, or the files of a project handed over with an order (signed-in
 *   party of that order), under `${prefix}/orders/<orderId>/`
 * - `{ kind: "ai" }`: a clip for the AI to watch, under `${prefix}/ai/`. POST /v1/ai/upload hands it
 *   to Gemini and deletes it; a 1-day lifecycle rule on the bucket cleans up clips that never got
 *   that far.
 * - `{ kind: "image" }`: a picture a creator or employer publishes (profile picture, cover,
 *   portfolio thumbnail), under `${prefix}/images/<user id>/`. Small, and limited per day.
 * - `{ kind: "video" }`: a clip for the creator's video library, under
 *   `${prefix}/videos/<user id>/`. Never past the plan's storage limit. POST /v1/hub/videos then
 *   records it (and checks the real size again).
 * - `{ kind: "preview" }`: the watermarked copy of a draft for a review room, under
 *   `${prefix}/previews/<user id>/`. Opens only through signed links.
 * - `{ kind: "project" }`: the user's own footage, kept with a project, under
 *   `${prefix}/projects/<user id>/`. Counts against the plan's storage like the video library;
 *   POST /v1/projects/files then records it. Opens only through signed links.
 * - `{ kind: "doc" }`: a payment slip or a tax paper, under `${prefix}/docs/<user id>/`. Same.
 */
import { Hono } from "hono";
import { sql } from "../db/sql";
import { requireUser, sameAccount, type Env } from "../lib/auth";
import { blobPath, blobReady, fileUrl, unguessable } from "../lib/blob";
import { bad, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { planOf, storageUsed } from "../lib/plans";
import { headObject, joinParts, listParts, presign, startParts } from "../lib/r2";
import { hmac, sameText } from "../lib/secret";
import type { UploadFinish, UploadPart, UploadStatus, UploadTarget, User } from "../shared/api/types";

const MAX_BYTES = 500 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** pictures one account may upload in a day */
const IMAGES_PER_DAY = 80;

/** room left in the account's storage (video library and project files), and the largest file the plan takes */
export async function videoRoom(u: { id: string; plan: "free" | "pro" }) {
  const info = planOf(u as never);
  const { usedBytes } = await storageUsed(u.id);
  return { limit: info.storageBytes, left: Math.max(0, info.storageBytes - usedBytes), maxFile: info.maxVideoBytes };
}

type Rules = { folder: string; types: string[]; max: number };
const VIDEO = ["video/mp4", "video/quicktime", "video/webm"];
const PICTURE = ["image/jpeg", "image/png", "image/webp"];
const FOOTAGE = ["video/*", "image/*", "audio/*"];

/** where this file goes and what it may be, or why not */
async function rulesFor(u: User, kind: string, orderId: string): Promise<Rules> {
  if (orderId) {
    // buyer, the creator who owns the profile, or the buyer playing a demo creator
    const [ok] = await sql`
      select 1 from orders o left join creators c on c.id = o.creator_id
      where o.id = ${orderId} and (o.buyer_id = ${u.id} or c.user_id = ${u.id})`;
    if (!ok) throw notFound("ออเดอร์");
    return { folder: blobPath("orders", orderId), types: FOOTAGE, max: MAX_BYTES };
  }
  if (kind === "ai") return { folder: blobPath("ai"), types: ["video/*"], max: MAX_BYTES };
  if (kind === "image") {
    if (!(await underDailyLimit(u.id, "image-upload", IMAGES_PER_DAY))) throw new HttpError(429, "วันนี้อัปโหลดรูปครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return { folder: blobPath("images", u.id), types: PICTURE, max: MAX_IMAGE_BYTES };
  }
  if (kind === "video") {
    const room = await videoRoom(u);
    if (room.limit <= 0) throw new HttpError(402, "อัปเกรดเป็น Pro เพื่อเพิ่มพื้นที่คลังวิดีโอ", "plan");
    if (room.left <= 0) throw new HttpError(413, "พื้นที่เก็บวิดีโอเต็มแล้ว ลบคลิปเก่าหรืออัปเกรดเป็น Pro (10 GB)", "storage");
    return { folder: blobPath("videos", u.id), types: VIDEO, max: Math.min(room.maxFile, room.left) };
  }
  if (kind === "project") {
    const room = await videoRoom(u);
    if (room.left <= 0) throw new HttpError(413, "พื้นที่เก็บไฟล์เต็มแล้ว ลบคลิปหรือโปรเจกต์เก่า หรือเพิ่มพื้นที่ด้วย Pro", "storage");
    return { folder: blobPath("projects", u.id), types: FOOTAGE, max: Math.min(room.maxFile, room.left) };
  }
  if (kind === "preview") {
    if (!(await underDailyLimit(u.id, "preview-upload", 40))) throw new HttpError(429, "วันนี้สร้างลิงก์ตรวจงานครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return { folder: blobPath("previews", u.id), types: ["video/mp4", "video/webm"], max: 200 * 1024 * 1024 };
  }
  if (kind === "doc") {
    if (!(await underDailyLimit(u.id, "doc-upload", 40))) throw new HttpError(429, "วันนี้อัปโหลดเอกสารครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return { folder: blobPath("docs", u.id), types: ["application/pdf", ...PICTURE], max: 10 * 1024 * 1024 };
  }
  throw bad("ไม่ระบุว่าอัปโหลดไฟล์อะไร");
}

/* ---------------- files in parts ---------------- */

/** R2 wants every part but the last the same size, and at least 5 MB */
const PART = 8 * 1024 * 1024;
/** how long a link takes a file, and how long an upload in parts can go on */
const LINK = 3600;
const DAY = 24 * 3600_000;

/** what an upload in parts is, held by the client and signed here: nothing about it is stored */
type Ticket = { user: string; path: string; id: string; size: number; until: number };
const seal = (t: Ticket) => {
  const body = Buffer.from(JSON.stringify(t)).toString("base64url");
  return `${body}.${hmac("upload", body)}`;
};
function unseal(ticket: string, u: User): Ticket {
  const [body, sig] = ticket.split(".");
  if (!body || !sig || !sameText(hmac("upload", body), sig)) throw bad("คำขอไม่ถูกต้อง");
  const t = JSON.parse(Buffer.from(body, "base64url").toString()) as Ticket;
  if (t.user !== u.id) throw bad("คำขอไม่ถูกต้อง");
  if (t.until < Date.now()) throw new HttpError(410, "อัปโหลดนี้หมดเวลาแล้ว เริ่มส่งใหม่อีกครั้ง");
  return t;
}

/** links for the parts that are not among `there` */
function partsLeft(t: Ticket, there: Set<number>, host: string): UploadPart[] {
  const left: UploadPart[] = [];
  for (let n = 1; (n - 1) * PART < t.size; n++) {
    const length = Math.min(PART, t.size - (n - 1) * PART);
    if (!there.has(n)) left.push({ n, url: presign("PUT", t.path, { seconds: LINK, query: { partNumber: String(n), uploadId: t.id }, headers: { "content-length": String(length) }, host }) });
  }
  return left;
}

/* ---------------- routes ---------------- */

async function uploadTarget(u: User, b: Record<string, unknown>, host: string): Promise<UploadTarget> {
  const size = int(b.size);
  if (size <= 0) throw bad("อ่านขนาดไฟล์ไม่ได้ ลองเลือกไฟล์ใหม่");
  const contentType = str(b.contentType, 100).toLowerCase();
  const rules = await rulesFor(u, str(b.kind, 20), str(b.orderId, 60));
  if (!rules.types.some((t) => (t.endsWith("/*") ? contentType.startsWith(t.slice(0, -1)) : t === contentType))) throw bad("ไฟล์ชนิดนี้อัปโหลดไม่ได้");
  if (size > rules.max) throw new HttpError(413, `ไฟล์ใหญ่เกิน ${Math.floor(rules.max / 1048576)} MB`);
  // an ASCII name a player can tell the type from
  const name = str(b.name, 200);
  const ext = /\.[a-z0-9]{1,5}$/i.exec(name)?.[0].toLowerCase() ?? "";
  const stem = name.slice(0, name.length - ext.length).replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  const path = unguessable(`${rules.folder}/${stem || "file"}${ext}`);
  const url = fileUrl(path);
  if (size <= 2 * PART) {
    const headers = { "content-type": contentType, "if-none-match": "*" };
    return { url, put: { url: presign("PUT", path, { seconds: LINK, headers: { ...headers, "content-length": String(size) }, host }), headers } };
  }
  const t: Ticket = { user: u.id, path, id: await startParts(path, contentType), size, until: Date.now() + DAY };
  return { url, parts: { ticket: seal(t), partSize: PART, left: partsLeft(t, new Set(), host) } };
}

async function finishUpload(u: User, ticket: string, host: string): Promise<UploadFinish> {
  const t = unseal(ticket, u);
  const url = fileUrl(t.path);
  for (let tries = 1; ; tries++) {
    const there = await listParts(t.path, t.id);
    if (!there) {
      // joined before, and only the answer was lost
      if ((await headObject(t.path))?.size === t.size) return { url, left: [] };
      throw new HttpError(410, "อัปโหลดนี้หมดเวลาแล้ว เริ่มส่งใหม่อีกครั้ง");
    }
    const left = partsLeft(t, new Set(there.map((p) => p.n)), host);
    // a part that is gone after all is in the next list of what is left
    if (left.length || (await joinParts(t.path, t.id, there))) return { url, left };
    if (tries === 3) throw new Error("R2 join parts: InvalidPart");
  }
}

export const uploadStatus = (): UploadStatus => ({ ready: blobReady(), maxBytes: MAX_BYTES });

export const uploads = new Hono<Env>()
  .use("*", sameAccount)
  /** clients offer uploads only when ready */
  .get("/status", (c) => c.json(uploadStatus()))
  .post("/", async (c) => {
    try {
      const u = requireUser(c);
      if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์ แนบเป็นลิงก์แทนได้");
      const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      return c.json(await uploadTarget(u, b, new URL(c.req.url).hostname));
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/finish", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as { ticket?: unknown };
      return c.json(await finishUpload(u, str(b.ticket, 4000), new URL(c.req.url).hostname));
    } catch (e) {
      return toResponse(e);
    }
  });

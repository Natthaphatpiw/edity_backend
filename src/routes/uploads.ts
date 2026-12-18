/**
 * Direct browser → Vercel Blob uploads. The browser calls `upload()` from `@vercel/blob/client`
 * with `handleUploadUrl` pointing here; this route checks the request and returns a short-lived
 * client token. The file itself never passes through this server, so large clips are fine.
 *
 * clientPayload decides what is being uploaded:
 * - `{ orderId }`: a draft clip, or the files of a project handed over with an order (signed-in
 *   party of that order), under `${prefix}/orders/<orderId>/`
 * - `{ kind: "ai" }`: a clip for the AI to watch, under `${prefix}/ai/`. Open to guests like the
 *   AI routes themselves. POST /v1/ai/upload hands it to Gemini and deletes it; a 1-day expiry
 *   cleans up clips that never got that far.
 * - `{ kind: "image" }`: a picture a creator or employer publishes (profile picture, cover,
 *   portfolio thumbnail), under `${prefix}/images/<user id>/`. Small, and limited per day.
 * - `{ kind: "video" }`: a clip for the creator's video library, under
 *   `${prefix}/videos/<user id>/`. Paid plans only, and never past the plan's storage limit.
 *   POST /v1/hub/videos then records it (and checks the real size again).
 * - `{ kind: "preview" }`: the watermarked copy of a draft for a review room, under
 *   `${prefix}/previews/<user id>/`. Opens only through signed links.
 * - `{ kind: "project" }`: the user's own footage, kept with a project, under
 *   `${prefix}/projects/<user id>/`. Counts against the plan's storage like the video library;
 *   POST /v1/projects/files then records it. Opens only through signed links.
 * - `{ kind: "doc" }`: a payment slip or a tax paper, under `${prefix}/docs/<user id>/`. Same.
 *
 * The phone apps have no Blob SDK. They send `{ kind | orderId, name, contentType, size? }` to the same
 * address and get one ready request back, `{ method, url, headers }`: they add the file as the body
 * and take `url` from the answer. Where files go and how the store is spoken to stays in here.
 */
import { generateClientTokenFromReadWriteToken, handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { Hono } from "hono";
import { sql } from "../db/sql";
import { ENV } from "../env";
import { requireUser, sameAccount, type Env } from "../lib/auth";
import { blobAccess, blobPath, blobReady, localStore } from "../lib/blob";
import { bad, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { planOf, storageUsed } from "../lib/plans";
import type { UploadStatus, UploadTarget, User } from "../shared/api/types";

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

/** what may be stored at `pathname`, or why not */
async function rulesFor(u: User, pathname: string, { orderId, kind }: { orderId?: string; kind?: string }) {
  if (pathname.includes("..")) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
  if (kind === "ai") {
    if (!pathname.startsWith(`${blobPath("ai")}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    return {
      allowedContentTypes: ["video/*"],
      maximumSizeInBytes: MAX_BYTES,
      addRandomSuffix: true,
      ttlDays: 1,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (kind === "image") {
    if (!pathname.startsWith(`${blobPath("images", u.id)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    if (!(await underDailyLimit(u.id, "image-upload", IMAGES_PER_DAY))) throw new HttpError(429, "วันนี้อัปโหลดรูปครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return {
      allowedContentTypes: ["image/jpeg", "image/png", "image/webp"],
      maximumSizeInBytes: MAX_IMAGE_BYTES,
      addRandomSuffix: true,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (kind === "video") {
    if (!pathname.startsWith(`${blobPath("videos", u.id)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    const room = await videoRoom(u);
    if (room.limit <= 0) throw new HttpError(402, "อัปเกรดเป็น Pro เพื่อเพิ่มพื้นที่คลังวิดีโอ", "plan");
    if (room.left <= 0) throw new HttpError(413, "พื้นที่เก็บวิดีโอเต็มแล้ว ลบคลิปเก่าหรืออัปเกรดเป็น Pro (10 GB)", "storage");
    return {
      allowedContentTypes: ["video/mp4", "video/quicktime", "video/webm"],
      maximumSizeInBytes: Math.min(room.maxFile, room.left),
      addRandomSuffix: true,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (kind === "project") {
    if (!pathname.startsWith(`${blobPath("projects", u.id)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    const room = await videoRoom(u);
    if (room.left <= 0) throw new HttpError(413, "พื้นที่เก็บไฟล์เต็มแล้ว ลบคลิปหรือโปรเจกต์เก่า หรือเพิ่มพื้นที่ด้วย Pro", "storage");
    return {
      allowedContentTypes: ["video/*", "image/*", "audio/*"],
      maximumSizeInBytes: Math.min(room.maxFile, room.left),
      addRandomSuffix: true,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (kind === "preview") {
    if (!pathname.startsWith(`${blobPath("previews", u.id)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    if (!(await underDailyLimit(u.id, "preview-upload", 40))) throw new HttpError(429, "วันนี้สร้างลิงก์ตรวจงานครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return {
      allowedContentTypes: ["video/mp4", "video/webm"],
      maximumSizeInBytes: 200 * 1024 * 1024,
      addRandomSuffix: true,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (kind === "doc") {
    if (!pathname.startsWith(`${blobPath("docs", u.id)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
    if (!(await underDailyLimit(u.id, "doc-upload", 40))) throw new HttpError(429, "วันนี้อัปโหลดเอกสารครบจำนวนแล้ว ลองใหม่พรุ่งนี้");
    return {
      allowedContentTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
      maximumSizeInBytes: 10 * 1024 * 1024,
      addRandomSuffix: true,
      tokenPayload: JSON.stringify({ userId: u.id, kind }),
    };
  }
  if (!orderId) throw bad("ไม่ระบุออเดอร์");
  // buyer, the creator who owns the profile, or the buyer playing a demo creator
  const [ok] = await sql`
    select 1 from orders o left join creators c on c.id = o.creator_id
    where o.id = ${orderId} and (o.buyer_id = ${u.id} or c.user_id = ${u.id})`;
  if (!ok) throw notFound("ออเดอร์");
  if (!pathname.startsWith(`${blobPath("orders", orderId)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
  return {
    allowedContentTypes: ["video/*", "image/*", "audio/*"],
    maximumSizeInBytes: MAX_BYTES,
    addRandomSuffix: true,
    tokenPayload: JSON.stringify({ userId: u.id, orderId }),
  };
}

const KINDS = ["ai", "image", "video", "project", "preview", "doc"];

/** one request that stores one file: what the Blob SDK (2.9) would send, written out */
async function uploadTarget(u: User, b: Record<string, unknown>, host: string): Promise<UploadTarget> {
  const kind = str(b.kind, 20);
  const orderId = str(b.orderId, 60);
  if (!orderId && !KINDS.includes(kind)) throw bad("ไม่ระบุว่าอัปโหลดไฟล์อะไร");
  const name = str(b.name, 200);
  const ext = /\.[a-z0-9]{1,5}$/i.exec(name)?.[0].toLowerCase() ?? "";
  const stem = name.slice(0, name.length - ext.length).replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  const folder = orderId ? blobPath("orders", orderId) : kind === "ai" ? blobPath("ai") : blobPath({ image: "images", video: "videos", project: "projects", preview: "previews", doc: "docs" }[kind]!, u.id);
  const pathname = `${folder}/${stem || "file"}${ext}`;
  const contentType = str(b.contentType, 100).toLowerCase();
  const rules = await rulesFor(u, pathname, orderId ? { orderId } : { kind });
  if (!rules.allowedContentTypes.some((t) => (t.endsWith("/*") ? contentType.startsWith(t.slice(0, -1)) : t === contentType))) throw bad("ไฟล์ชนิดนี้อัปโหลดไม่ได้");
  if (int(b.size) > rules.maximumSizeInBytes) throw new HttpError(413, `ไฟล์ใหญ่เกิน ${Math.floor(rules.maximumSizeInBytes / 1048576)} MB`);
  const token = await generateClientTokenFromReadWriteToken({ ...rules, pathname, token: ENV.blobToken, validUntil: Date.now() + 3600_000 });
  const store = token.split("_")[3];
  const url = new URL(`${localStore || "https://vercel.com/api/blob"}/`);
  // an emulator reaches this machine under another name than localhost
  if (localStore) url.hostname = host;
  url.searchParams.set("pathname", pathname);
  return {
    method: "PUT",
    url: url.href,
    headers: {
      authorization: `Bearer ${token}`,
      "x-api-version": "13",
      "x-vercel-blob-access": await blobAccess(),
      "x-vercel-blob-store-id": store,
      "x-content-type": contentType,
      "x-api-blob-request-id": `${store}:${Date.now()}:${crypto.randomUUID().slice(0, 12)}`,
      "x-api-blob-request-attempt": "0",
    },
  };
}

/** `access` is the store's mode; uploads must use the same one */
export async function uploadStatus(): Promise<UploadStatus> {
  const access = blobReady() ? await blobAccess().catch(() => null) : null;
  return { ready: !!access, access, maxBytes: MAX_BYTES, prefix: ENV.blobPrefix };
}

export const uploads = new Hono<Env>()
  .use("*", sameAccount)
  /** the web app uploads to Blob only when ready; see the header for where files go */
  .get("/status", async (c) => c.json(await uploadStatus()))
  .post("/", async (c) => {
    try {
      // every upload belongs to a signed-in user; checked first (errors thrown inside
      // onBeforeGenerateToken come back from the Blob SDK as a 500)
      const u = requireUser(c);
      if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์ แนบเป็นลิงก์แทนได้");
      const sent = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (sent && !sent.type) return c.json(await uploadTarget(u, sent, new URL(c.req.url).hostname));
      const body = sent as unknown as HandleUploadBody | null;
      if (body?.type !== "blob.generate-client-token") throw bad("คำขอไม่ถูกต้อง");
      const result = await handleUpload({
        body,
        request: c.req.raw,
        token: ENV.blobToken,
        onBeforeGenerateToken: async (pathname, clientPayload) => rulesFor(u, pathname, JSON.parse(clientPayload || "{}")),
      });
      return c.json(result);
    } catch (e) {
      return toResponse(e);
    }
  });

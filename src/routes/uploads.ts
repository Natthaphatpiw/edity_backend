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
 * - `{ kind: "doc" }`: a payment slip or a tax paper, under `${prefix}/docs/<user id>/`. Same.
 */
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { Hono } from "hono";
import { sql } from "../db/sql";
import { ENV } from "../env";
import { requireUser, type Env } from "../lib/auth";
import { blobAccess, blobPath, blobReady } from "../lib/blob";
import { bad, HttpError, notFound, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { planOf, storageUsed } from "../lib/plans";

const MAX_BYTES = 500 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** pictures one account may upload in a day */
const IMAGES_PER_DAY = 80;

/** room left in the creator's video library, and the largest file the plan takes */
export async function videoRoom(u: { id: string; plan: "free" | "pro" }) {
  const info = planOf(u as never);
  const { usedBytes } = await storageUsed(u.id);
  return { limit: info.storageBytes, left: Math.max(0, info.storageBytes - usedBytes), maxFile: info.maxVideoBytes };
}

export const uploads = new Hono<Env>()
  /** the web app uploads to Blob only when ready; see the header for where files go */
  // `access` is the store's mode; browser uploads must use the same one
  .get("/status", async (c) => {
    const access = blobReady() ? await blobAccess().catch(() => null) : null;
    return c.json({ ready: !!access, access, maxBytes: MAX_BYTES, prefix: ENV.blobPrefix });
  })
  .post("/", async (c) => {
    try {
      // every upload belongs to a signed-in user; checked first (errors thrown inside
      // onBeforeGenerateToken come back from the Blob SDK as a 500)
      const u = requireUser(c);
      if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์ แนบเป็นลิงก์แทนได้");
      const body = (await c.req.json()) as HandleUploadBody;
      if (body.type !== "blob.generate-client-token") throw bad("คำขอไม่ถูกต้อง");
      const result = await handleUpload({
        body,
        request: c.req.raw,
        token: ENV.blobToken,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          const { orderId, kind } = JSON.parse(clientPayload || "{}") as { orderId?: string; kind?: string };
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
        },
      });
      return c.json(result);
    } catch (e) {
      return toResponse(e);
    }
  });

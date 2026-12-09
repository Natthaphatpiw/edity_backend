/**
 * Direct browser → Vercel Blob uploads (draft clips and images attached to an order).
 *
 * The browser calls `upload()` from `@vercel/blob/client` with `handleUploadUrl` pointing here;
 * this route checks the user may attach files to that order and returns a short-lived client
 * token. The file itself never passes through this server, so large clips are fine.
 */
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { Hono } from "hono";
import { sql } from "../db/sql";
import { ENV } from "../env";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, blobReady } from "../lib/blob";
import { bad, HttpError, notFound, toResponse } from "../lib/http";

const MAX_BYTES = 500 * 1024 * 1024;

export const uploads = new Hono<Env>()
  /** the web app shows "attach a file" only when ready; files go under `${prefix}/orders/<orderId>/` */
  .get("/status", (c) => c.json({ ready: blobReady(), maxBytes: MAX_BYTES, prefix: ENV.blobPrefix }))
  .post("/", async (c) => {
    try {
      const u = requireUser(c);
      if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์ แนบเป็นลิงก์แทนได้");
      const body = (await c.req.json()) as HandleUploadBody;
      if (body.type !== "blob.generate-client-token") throw bad("คำขอไม่ถูกต้อง");
      const result = await handleUpload({
        body,
        request: c.req.raw,
        token: ENV.blobToken,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          const { orderId } = JSON.parse(clientPayload || "{}") as { orderId?: string };
          if (!orderId) throw bad("ไม่ระบุออเดอร์");
          // buyer, the creator who owns the profile, or the buyer playing a demo creator
          const [ok] = await sql`
            select 1 from orders o left join creators c on c.id = o.creator_id
            where o.id = ${orderId} and (o.buyer_id = ${u.id} or c.user_id = ${u.id})`;
          if (!ok) throw notFound("ออเดอร์");
          if (!pathname.startsWith(`${blobPath("orders", orderId)}/`) || pathname.includes("..")) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
          return {
            allowedContentTypes: ["video/*", "image/*"],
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

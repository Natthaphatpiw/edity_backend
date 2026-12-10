/**
 * Direct browser → Vercel Blob uploads. The browser calls `upload()` from `@vercel/blob/client`
 * with `handleUploadUrl` pointing here; this route checks the request and returns a short-lived
 * client token. The file itself never passes through this server, so large clips are fine.
 *
 * clientPayload decides what is being uploaded:
 * - `{ orderId }`: a draft clip or image attached to an order (signed-in party of that order),
 *   under `${prefix}/orders/<orderId>/`
 * - `{ kind: "ai" }`: a clip for the AI to watch, under `${prefix}/ai/`. Open to guests like the
 *   AI routes themselves. POST /v1/ai/upload hands it to Gemini and deletes it; a 1-day expiry
 *   cleans up clips that never got that far.
 */
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { Hono } from "hono";
import { sql } from "../db/sql";
import { ENV } from "../env";
import { requireUser, type Env } from "../lib/auth";
import { blobAccess, blobPath, blobReady } from "../lib/blob";
import { bad, HttpError, notFound, toResponse } from "../lib/http";

const MAX_BYTES = 500 * 1024 * 1024;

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
          if (!orderId) throw bad("ไม่ระบุออเดอร์");
          // buyer, the creator who owns the profile, or the buyer playing a demo creator
          const [ok] = await sql`
            select 1 from orders o left join creators c on c.id = o.creator_id
            where o.id = ${orderId} and (o.buyer_id = ${u.id} or c.user_id = ${u.id})`;
          if (!ok) throw notFound("ออเดอร์");
          if (!pathname.startsWith(`${blobPath("orders", orderId)}/`)) throw bad("ตำแหน่งไฟล์ไม่ถูกต้อง");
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

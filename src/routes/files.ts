/**
 * GET /v1/files/<pathname>: serves files from a private Blob store. (A public store serves its
 * own URLs, so links never point here.)
 * - template covers (`${prefix}/templates/…`) are public content, cached by the CDN
 * - everything else needs the signed link the API handed out (`?exp=…&sig=…`)
 * Range requests pass through, so videos can seek.
 */
import { Hono } from "hono";
import type { Env } from "../lib/auth";
import { blobPath, blobPathname, blobReady, readBlob, verifyFileSignature } from "../lib/blob";
import { HttpError, notFound, toResponse } from "../lib/http";

const PASS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

export const files = new Hono<Env>().get("/*", async (c) => {
  try {
    const p = blobReady() ? blobPathname(c.req.url) : null;
    if (!p) throw notFound("ไฟล์");
    const isCover = p.startsWith(`${blobPath("templates")}/`);
    if (!isCover && !verifyFileSignature(p, c.req.query("exp"), c.req.query("sig")))
      throw new HttpError(403, "ลิงก์ไฟล์หมดอายุ เปิดจากหน้าออเดอร์อีกครั้ง");
    const r = await readBlob(p, c.req.header("range"));
    if (r.status === 404) throw notFound("ไฟล์");
    if (!r.ok && r.status !== 416) throw new HttpError(502, "อ่านไฟล์ไม่สำเร็จ");
    const h = new Headers();
    for (const k of PASS) {
      const v = r.headers.get(k);
      if (v) h.set(k, v);
    }
    h.set("cache-control", isCover ? "public, max-age=31536000, s-maxage=31536000, immutable" : "private, max-age=3600");
    // user uploads: shown in <img>/<video> on the web app, never run as a page on this origin
    h.set("content-security-policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'");
    h.set("x-content-type-options", "nosniff");
    return new Response(r.body, { status: r.status, headers: h });
  } catch (e) {
    return toResponse(e);
  }
});

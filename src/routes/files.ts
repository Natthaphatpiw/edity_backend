/**
 * GET /v1/files/<pathname>: opens a stored file.
 * - template covers (`${prefix}/templates/…`), library sounds (`${prefix}/sounds/…`), and what
 *   creators publish on their profile (`${prefix}/images/…`, `${prefix}/videos/…`) are public
 *   content. Uploaded files carry a random suffix, so they cannot be guessed.
 * - library sounds are also served from another environment's prefix (`<any prefix>/sounds/…`).
 *   Their rows keep a path, not a host, so a local API reading production rows is asked for
 *   production's folder; the library is the same public files everywhere. Nothing else crosses
 *   prefixes: every other path outside this API's own prefix is a 404.
 * - everything else needs the signed link the API handed out (`?exp=…&sig=…`)
 *
 * Everything passes through here, with Range, so clips can seek; the CDN keeps what is public. With
 * R2_DIRECT=1 clips and private files are answered with a redirect to a signed R2 link instead, which
 * costs no transfer here. It is off because parts of a clip that nobody has read yet come very slowly
 * from R2 to Bangkok. Measured on 19 December 2026 with pieces of 2 MB: 32 of 48 took more than 5
 * seconds over R2's own link, 22 of 150 through this server in Singapore. The old Vercel store had the
 * same 22 of 150, so what is left is the line between Vercel and Bangkok, and the clients leave a bad one.
 */
import { Hono } from "hono";
import { ENV } from "../env";
import type { Env } from "../lib/auth";
import { blobPath, blobPathname, blobReady, readBlob, storeLink, verifyFileSignature } from "../lib/blob";
import { HttpError, notFound, toResponse } from "../lib/http";

/** published content: anyone with the address may open it */
const SMALL = ["templates", "sounds", "images"];
const LARGE = ["videos"];
/** `<prefix>/sounds/<music|sfx>/<file>` whatever the prefix; null for anything else */
function librarySound(url: string): string | null {
  const m = /\/v1\/files\/((?:[\w-]+\/)+sounds\/(?:music|sfx)\/[\w][\w.-]*)$/.exec(decodeURIComponent(new URL(url).pathname));
  return m && !m[1].includes("..") ? m[1] : null;
}
const PASS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

export const files = new Hono<Env>().get("/*", async (c) => {
  try {
    const sound = blobReady() ? librarySound(c.req.url) : null;
    const p = blobReady() ? (blobPathname(c.req.url) ?? sound) : null;
    if (!p) throw notFound("ไฟล์");
    const within = (folders: string[]) => folders.some((folder) => p.startsWith(`${blobPath(folder)}/`));
    const small = !!sound || within(SMALL);
    const published = small || within(LARGE);
    if (!published && !verifyFileSignature(p, c.req.query("exp"), c.req.query("sig")))
      throw new HttpError(403, "ลิงก์ไฟล์หมดอายุ เปิดหน้าเดิมใหม่อีกครั้ง");
    if (ENV.r2.direct && !small) {
      // the R2 link outlives this answer by at least 11 hours, wherever the answer was kept
      const keep = published ? "public, max-age=3600, s-maxage=3600" : "private, max-age=3600";
      return new Response(null, { status: 302, headers: { location: storeLink(p, new URL(c.req.url).hostname), "cache-control": keep } });
    }
    const r = await readBlob(p, c.req.header("range"));
    if (r.status === 404) throw notFound("ไฟล์");
    if (!r.ok && r.status !== 416) throw new HttpError(502, "อ่านไฟล์ไม่สำเร็จ");
    const h = new Headers();
    for (const k of PASS) {
      const v = r.headers.get(k);
      if (v) h.set(k, v);
    }
    h.set("cache-control", published ? "public, max-age=31536000, s-maxage=31536000, immutable" : "private, max-age=3600");
    // user uploads: shown in <img>/<audio> on the web app, never run as a page on this origin
    h.set("content-security-policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'");
    h.set("x-content-type-options", "nosniff");
    return new Response(r.body, { status: r.status, headers: h });
  } catch (e) {
    return toResponse(e);
  }
});

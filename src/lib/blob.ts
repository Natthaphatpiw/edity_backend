/**
 * Object storage on Vercel Blob: template covers, files creators attach to orders, and clips
 * staged for the AI (deleted once Gemini has them). Database rows keep only a URL.
 *
 * Works with both kinds of store. A public store serves files at their blob URL. A private
 * store does not, so files are served by this API at `/v1/files/<pathname>`:
 * - template covers are public content and get a plain, cacheable read URL
 * - order files get a signed read URL that expires (see `signedFileUrl`)
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { del, head, put } from "@vercel/blob";
import { ENV } from "../env";
import { HttpError } from "./http";

export type BlobAccess = "public" | "private";

export const blobReady = () => !!ENV.blobToken;

/** full pathname inside the store, under BLOB_PREFIX */
export const blobPath = (...parts: string[]) => [ENV.blobPrefix, ...parts].filter(Boolean).join("/");

const isBlobUrl = (url: string) => /^https:\/\/[^/]+\.blob\.vercel-storage\.com\//.test(url);
const FILES_ROUTE = "/v1/files/";

let access: Promise<BlobAccess> | null = null;
/**
 * The store's access mode. BLOB_ACCESS wins when set; otherwise one tiny probe write per server
 * instance finds out (Vercel refuses the wrong mode, and the mode cannot change after creation).
 */
export function blobAccess(): Promise<BlobAccess> {
  if (ENV.blobAccess) return Promise.resolve(ENV.blobAccess);
  const probe = (a: BlobAccess) =>
    put(blobPath(".access-check"), "ok", { access: a, token: ENV.blobToken, contentType: "text/plain", allowOverwrite: true }).then(() => a);
  access ??= probe("private")
    .catch(() => probe("public"))
    .catch((e) => {
      access = null; // a network error: ask again next time
      throw e;
    });
  return access;
}

/** pathname of a blob URL of this store, or of one of our `/v1/files/` read URLs */
export function blobPathname(url: string): string | null {
  try {
    const u = new URL(url);
    let p = decodeURIComponent(u.pathname);
    if (isBlobUrl(u.href)) p = p.slice(1);
    else if (p.startsWith(FILES_ROUTE)) p = p.slice(FILES_ROUTE.length);
    else return null;
    return p.startsWith(`${ENV.blobPrefix}/`) && !p.split("/").includes("..") ? p : null;
  } catch {
    return null;
  }
}

/** true for anything this module stored: a blob URL or one of our read URLs */
export const isStoredUrl = (url: string) => blobPathname(url) !== null;

const fileUrl = (pathname: string) => `${ENV.publicUrl}${FILES_ROUTE}${pathname.split("/").map(encodeURIComponent).join("/")}`;

/* ---------------- signed read URLs for order files (private stores) ---------------- */

const signingKey = () => createHash("sha256").update(`edity-files:${ENV.fileSecret || ENV.blobToken}`).digest();
const sign = (pathname: string, exp: number) => createHmac("sha256", signingKey()).update(`${pathname}\n${exp}`).digest("base64url");
const WINDOW = 12 * 3600_000;

/**
 * A link that opens a private order file for 12–24 hours. The expiry is rounded to 12-hour
 * windows, so the same file keeps the same URL between polls and a playing video is not reloaded.
 */
export function signedFileUrl(pathname: string): string {
  const exp = (Math.floor(Date.now() / WINDOW) + 2) * WINDOW;
  return `${fileUrl(pathname)}?exp=${exp}&sig=${sign(pathname, exp)}`;
}

export function verifyFileSignature(pathname: string, exp: string | undefined, sig: string | undefined): boolean {
  const n = Number(exp);
  if (!sig || !Number.isFinite(n) || n < Date.now()) return false;
  const want = Buffer.from(sign(pathname, n));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * What the browser should open for a file attached to an order: a signed read URL when it is a
 * private blob inside that order's folder (`folder`), otherwise the link as it was submitted.
 */
export function viewableUrl(link: string, folder: string): string {
  if (!/\.private\.blob\.vercel-storage\.com\//.test(link)) return link;
  const p = blobPathname(link);
  return p?.startsWith(`${folder}/`) ? signedFileUrl(p) : link;
}

/** the blob URL of `pathname` in this store */
async function urlOf(pathname: string): Promise<string> {
  const storeId = ENV.blobToken.split("_")[3] ?? "";
  return `https://${storeId}.${await blobAccess()}.blob.vercel-storage.com/${pathname.split("/").map(encodeURIComponent).join("/")}`;
}

/** reads a blob of this store (private stores need the token); forwards a Range header */
export async function readBlob(pathname: string, range?: string | null): Promise<Response> {
  const a = await blobAccess();
  const url = await urlOf(pathname);
  return fetch(url, {
    headers: { ...(a === "private" ? { authorization: `Bearer ${ENV.blobToken}` } : {}), ...(range ? { range } : {}) },
  });
}

/* ---------------- writes ---------------- */

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** stores a `data:image/...;base64,` URL; returns the URL browsers can show it from */
export async function putDataUrl(pathNoExt: string, dataUrl: string): Promise<string> {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!m) throw new Error("not an image data URL");
  const a = await blobAccess();
  const res = await put(`${blobPath(pathNoExt)}.${EXT[m[1]]}`, Buffer.from(m[2], "base64"), {
    access: a,
    contentType: m[1],
    addRandomSuffix: true,
    token: ENV.blobToken,
  });
  return a === "public" ? res.url : fileUrl(res.pathname);
}

/**
 * A clip the browser staged under `${prefix}/ai/` for the AI. Only URLs of this store resolve
 * through `head` (it is asked with our token), so the server never fetches an arbitrary URL.
 */
export async function openStagedClip(url: string) {
  if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์");
  const p = isBlobUrl(url) ? blobPathname(url) : null;
  if (!p || !p.startsWith(`${blobPath("ai")}/`)) throw new HttpError(400, "ไฟล์นี้ไม่ได้อยู่ในที่เก็บของ Edity");
  const meta = await head(url, { token: ENV.blobToken }).catch(() => null);
  if (!meta) throw new HttpError(404, "ไม่พบคลิปที่อัปโหลด ลองใหม่อีกครั้ง");
  const r = await readBlob(meta.pathname);
  if (!r.ok || !r.body) throw new HttpError(502, "อ่านคลิปจากที่เก็บไฟล์ไม่สำเร็จ");
  return { body: r.body, size: meta.size, contentType: meta.contentType, url: meta.url, pathname: meta.pathname };
}

/**
 * Best effort: a missing blob is not an error for the caller. Only deletes inside `folder`
 * (a pathname prefix), so a URL that came from a client can never reach someone else's file.
 */
export async function deleteBlob(url: string | undefined, folder: string) {
  const p = url && blobReady() ? blobPathname(url) : null;
  if (!p?.startsWith(`${folder}/`)) return;
  try {
    await del(await urlOf(p), { token: ENV.blobToken });
  } catch (e) {
    console.warn("[blob] delete failed", p, e);
  }
}

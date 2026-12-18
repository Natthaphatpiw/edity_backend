/**
 * The files this API keeps: template covers, sounds, pictures and clips creators publish, files of
 * orders and projects, and clips staged for the AI (deleted once Gemini has them). They live in a
 * private Cloudflare R2 bucket (r2.ts). Database rows keep only an address.
 *
 * A file's address is `/v1/files/<pathname>` on this API, never the store's own, so the store can
 * change without touching a row. routes/files.ts says who may open it. Rows from before the move to
 * R2 (December 2026) hold a Vercel Blob address with the same pathname, which is read the same way.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ENV } from "../env";
import { HttpError } from "./http";
import { deleteObject, getObject, headObject, listObjects, presign, putObject } from "./r2";

export const blobReady = () => !!(ENV.r2.url && ENV.r2.keyId && ENV.r2.secret);

/** full pathname inside the store, under BLOB_PREFIX */
export const blobPath = (...parts: string[]) => [ENV.blobPrefix, ...parts].filter(Boolean).join("/");

const FILES_ROUTE = "/v1/files/";

/** pathname of one of our `/v1/files/` addresses, or of an old Vercel Blob one */
export function blobPathname(url: string): string | null {
  try {
    const u = new URL(url);
    let p = decodeURIComponent(u.pathname);
    if (/\.blob\.vercel-storage\.com$/.test(u.hostname)) p = p.slice(1);
    else if (p.startsWith(FILES_ROUTE)) p = p.slice(FILES_ROUTE.length);
    else return null;
    return p.startsWith(`${ENV.blobPrefix}/`) && !p.split("/").includes("..") ? p : null;
  } catch {
    return null;
  }
}

/** the address of a stored file: what rows keep, and what opens a published one */
export const fileUrl = (pathname: string) => `${ENV.publicUrl}${FILES_ROUTE}${pathname.split("/").map(encodeURIComponent).join("/")}`;

/* ---------------- signed links for private files ---------------- */

const signingKey = () => createHash("sha256").update(`edity-files:${ENV.fileSecret || ENV.r2.secret}`).digest();
const sign = (pathname: string, exp: number) => createHmac("sha256", signingKey()).update(`${pathname}\n${exp}`).digest("base64url");
const WINDOW = 12 * 3600_000;

/**
 * A link that opens a private file for 12–24 hours. The expiry is rounded to 12-hour windows, so
 * the same file keeps the same URL between polls and a playing video is not reloaded.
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
 * The store's own link to a file, where routes/files.ts sends whoever may open it: the bytes then
 * go from R2 to the viewer without passing through this server. Good for 12–24 hours like the link
 * that led to it, and the same for every ask in a window, so players can go on using it.
 */
export const storeLink = (pathname: string, host?: string) =>
  presign("GET", pathname, { at: Math.floor(Date.now() / WINDOW) * WINDOW, seconds: (2 * WINDOW) / 1000, host });

/** What to open for a file attached to an order: a signed link when it is in `folder`, otherwise the link as it was submitted */
export function viewableUrl(link: string, folder: string): string {
  const p = blobPathname(link);
  return p?.startsWith(`${folder}/`) ? signedFileUrl(p) : link;
}

/**
 * For files a creator publishes (profile pictures, covers, library videos): checks that `link` is a
 * file of this store inside `folder`, and returns the address it opens at. null = not ours.
 */
export function servedUrl(link: string | undefined, folder: string): string | null {
  const p = link ? blobPathname(link) : null;
  return p?.startsWith(`${folder}/`) ? fileUrl(p) : null;
}

/** size and type of a file of this store, or null when it is not there */
export async function statBlob(link: string): Promise<{ size: number; contentType: string; pathname: string } | null> {
  const p = blobReady() ? blobPathname(link) : null;
  const meta = p ? await headObject(p).catch(() => null) : null;
  return p && meta ? { ...meta, pathname: p } : null;
}

/** reads a file of this store; forwards a Range header */
export const readBlob = (pathname: string, range?: string | null): Promise<Response> => getObject(pathname, range);

/* ---------------- writes ---------------- */

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** the same name with something nobody can guess before its ending */
export const unguessable = (path: string) => path.replace(/(\.[a-z0-9]+)?$/i, (ext) => `-${randomBytes(16).toString("hex")}${ext}`);

/** stores a `data:image/...;base64,` URL; returns the URL browsers can show it from */
export async function putDataUrl(pathNoExt: string, dataUrl: string): Promise<string> {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!m) throw new Error("not an image data URL");
  return putPrivateFile(`${pathNoExt}.${EXT[m[1]]}`, Buffer.from(m[2], "base64"), m[1]);
}

/**
 * Stores a file under a name that cannot be guessed. Unless its folder is one of the public ones of
 * routes/files.ts, the address it returns opens nothing on its own.
 */
export async function putPrivateFile(path: string, body: Buffer, contentType: string): Promise<string> {
  const p = unguessable(blobPath(path));
  await putObject(p, body, contentType);
  return fileUrl(p);
}

/**
 * Stores a file of the shared library (a sound) at a fixed pathname, so uploading it again
 * replaces it. Returns the URL browsers load it from.
 */
export async function putLibraryFile(path: string, body: Buffer, contentType: string): Promise<string> {
  await putObject(blobPath(path), body, contentType);
  return fileUrl(blobPath(path));
}

/** A clip the browser staged under `${prefix}/ai/` for the AI. The server never fetches an arbitrary URL: only files of this store open here */
export async function openStagedClip(url: string) {
  if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์");
  const p = blobPathname(url);
  if (!p?.startsWith(`${blobPath("ai")}/`)) throw new HttpError(400, "ไฟล์นี้ไม่ได้อยู่ในที่เก็บของ Edity");
  const r = await readBlob(p);
  if (r.status === 404) throw new HttpError(404, "ไม่พบคลิปที่อัปโหลด ลองใหม่อีกครั้ง");
  if (!r.ok || !r.body) throw new HttpError(502, "อ่านคลิปจากที่เก็บไฟล์ไม่สำเร็จ");
  return { body: r.body, size: Number(r.headers.get("content-length")), contentType: r.headers.get("content-type") ?? "", url };
}

/**
 * Best effort: a missing file is not an error for the caller. Only deletes inside `folder`
 * (a pathname prefix), so a URL that came from a client can never reach someone else's file.
 */
export async function deleteBlob(url: string | undefined, folder: string) {
  const p = url && blobReady() ? blobPathname(url) : null;
  if (!p?.startsWith(`${folder}/`)) return;
  await deleteObject(p).catch((e) => console.warn("[files] delete failed", p, e));
}

/** deletes every file under `folder` but those in `keep` (pathnames). Best effort, like deleteBlob */
export async function deleteFolder(folder: string, keep: Set<string | null> = new Set()) {
  if (!blobReady()) return;
  try {
    const old = (await listObjects(`${folder}/`)).filter((f) => !keep.has(f.key));
    for (let i = 0; i < old.length; i += 20) await Promise.all(old.slice(i, i + 20).map((f) => deleteObject(f.key)));
  } catch (e) {
    console.warn("[files] delete failed", folder, e);
  }
}

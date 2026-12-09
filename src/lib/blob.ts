/**
 * Object storage on Vercel Blob: template covers, files creators attach to orders, and clips
 * staged for the AI (deleted once Gemini has them). Database rows keep only the blob URL.
 */
import { del, head, put } from "@vercel/blob";
import { ENV } from "../env";
import { HttpError } from "./http";

export const blobReady = () => !!ENV.blobToken;

/** full pathname inside the store, under BLOB_PREFIX */
export const blobPath = (...parts: string[]) => [ENV.blobPrefix, ...parts].filter(Boolean).join("/");

const isBlobUrl = (url: string) => /^https:\/\/[^/]+\.blob\.vercel-storage\.com\//.test(url);

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** stores a `data:image/...;base64,` URL and returns the public blob URL */
export async function putDataUrl(pathNoExt: string, dataUrl: string): Promise<string> {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!m) throw new Error("not an image data URL");
  const body = Buffer.from(m[2], "base64");
  const res = await put(`${blobPath(pathNoExt)}.${EXT[m[1]]}`, body, {
    access: "public",
    contentType: m[1],
    addRandomSuffix: true,
    token: ENV.blobToken,
  });
  return res.url;
}

/**
 * A clip the browser staged under `${prefix}/ai/` for the AI. Only URLs of this store resolve
 * through `head` (it is asked with our token), so the server never fetches an arbitrary URL.
 */
export async function openStagedClip(url: string) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new HttpError(400, "ลิงก์ไฟล์ไม่ถูกต้อง");
  }
  if (!blobReady()) throw new HttpError(503, "ยังไม่ได้ตั้งค่าที่เก็บไฟล์");
  if (!isBlobUrl(u.href) || !decodeURIComponent(u.pathname).startsWith(`/${blobPath("ai")}/`) || u.pathname.includes(".."))
    throw new HttpError(400, "ไฟล์นี้ไม่ได้อยู่ในที่เก็บของ Edity");
  const meta = await head(u.href, { token: ENV.blobToken }).catch(() => null);
  if (!meta) throw new HttpError(404, "ไม่พบคลิปที่อัปโหลด ลองใหม่อีกครั้ง");
  const r = await fetch(meta.url);
  if (!r.ok || !r.body) throw new HttpError(502, "อ่านคลิปจากที่เก็บไฟล์ไม่สำเร็จ");
  return { body: r.body, size: meta.size, contentType: meta.contentType, url: meta.url };
}

/** best effort: a missing blob is not an error for the caller */
export async function deleteBlob(url: string | undefined) {
  if (!url || !blobReady() || !isBlobUrl(url)) return;
  try {
    await del(url, { token: ENV.blobToken });
  } catch (e) {
    console.warn("[blob] delete failed", url, e);
  }
}

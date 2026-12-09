/**
 * Object storage on Vercel Blob: template covers, and files creators attach to orders.
 * Database rows keep only the blob URL.
 */
import { del, put } from "@vercel/blob";
import { ENV } from "../env";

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

/** best effort: a missing blob is not an error for the caller */
export async function deleteBlob(url: string | undefined) {
  if (!url || !blobReady() || !isBlobUrl(url)) return;
  try {
    await del(url, { token: ENV.blobToken });
  } catch (e) {
    console.warn("[blob] delete failed", url, e);
  }
}

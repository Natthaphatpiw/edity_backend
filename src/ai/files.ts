/**
 * Gemini Files API: getting a clip to Gemini, and waiting until Gemini can watch it.
 *
 * Vercel caps a request body at 4.5 MB, so the browser stages bigger clips in Vercel Blob and
 * this module streams them from there into a resumable Gemini upload, one 8 MB piece at a time.
 * A 500 MB clip never has to fit in memory or on disk.
 */
import { AIError, gemini } from "./gemini";
import { blobPath, deleteBlob, openStagedClip } from "../lib/blob";

const UPLOAD_URL = "https://generativelanguage.googleapis.com/upload/v1beta/files";
/** a multiple of the 256 KiB granularity Gemini requires for every piece but the last */
const PIECE = 8 * 1024 * 1024;

export type GeminiFile = { name: string; uri: string; mimeType: string; state: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toFile(f: { name?: string; uri?: string; mimeType?: string; state?: string }, mimeType: string): GeminiFile {
  if (!f.name || !f.uri) throw new AIError("Gemini ไม่ส่งข้อมูลไฟล์กลับมา", 502);
  return { name: f.name, uri: f.uri, mimeType: f.mimeType || mimeType, state: f.state || "PROCESSING" };
}

/** sends one piece; retries network errors and 5xx at the same offset, like the SDK does */
async function sendPiece(url: string, bytes: Uint8Array, offset: number, final: boolean): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "X-Goog-Upload-Command": final ? "upload, finalize" : "upload", "X-Goog-Upload-Offset": String(offset) },
        body: bytes as unknown as BodyInit,
      });
      if (r.ok) return r;
      if (r.status < 500 || attempt >= 2) throw new AIError(`อัปโหลดคลิปไปให้ Gemini ไม่สำเร็จ (HTTP ${r.status})`, 502);
    } catch (e) {
      if (e instanceof AIError || attempt >= 2) throw e instanceof AIError ? e : new AIError("อัปโหลดคลิปไปให้ Gemini ไม่สำเร็จ", 502);
    }
    await sleep(1000 * 2 ** attempt);
  }
}

/** streams `size` bytes into a new Gemini file; returns it as soon as the upload is final */
export async function streamToGemini(src: ReadableStream<Uint8Array>, size: number, mimeType: string, displayName: string): Promise<GeminiFile> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
  if (!(size > 0)) throw new AIError("ไฟล์ว่างเปล่า", 400);

  const start = await fetch(UPLOAD_URL, {
    method: "POST",
    headers: {
      "x-goog-api-key": key,
      "Content-Type": "application/json",
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(size),
      "X-Goog-Upload-Header-Content-Type": mimeType,
    },
    body: JSON.stringify({ file: { display_name: displayName.slice(0, 120) } }),
  });
  const url = start.headers.get("x-goog-upload-url");
  if (!start.ok || !url) throw new AIError(`เริ่มอัปโหลดไปให้ Gemini ไม่สำเร็จ (HTTP ${start.status})`, 502);

  // buffer the incoming stream and cut it into PIECE-sized uploads
  const queue: Uint8Array[] = [];
  let queued = 0;
  let offset = 0;
  let last: Response | null = null;
  const take = (n: number) => {
    const out = new Uint8Array(n);
    for (let filled = 0; filled < n; ) {
      const head = queue[0];
      const need = n - filled;
      if (head.length <= need) {
        out.set(head, filled);
        filled += head.length;
        queue.shift();
      } else {
        out.set(head.subarray(0, need), filled);
        queue[0] = head.subarray(need);
        filled += need;
      }
    }
    queued -= n;
    return out;
  };
  const send = async (n: number, final: boolean) => {
    last = await sendPiece(url, take(n), offset, final);
    offset += n;
  };

  const reader = src.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value?.length) {
        queue.push(value);
        queued += value.length;
      }
      // a full piece that is not the end of the file goes now; the end waits for `finalize`
      while (queued >= PIECE && offset + PIECE < size) await send(PIECE, false);
      if (queued + offset > size) throw new AIError("ขนาดไฟล์ไม่ตรงกับที่แจ้งไว้", 400);
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset + queued !== size) throw new AIError("ไฟล์มาไม่ครบ ลองอัปโหลดใหม่อีกครั้ง", 502);
  await send(queued, true);

  const res = last as Response | null;
  if (res?.headers.get("x-goog-upload-status") !== "final") throw new AIError("Gemini ยังรับไฟล์ไม่ครบ ลองใหม่อีกครั้ง", 502);
  const j = (await res.json()) as { file?: { name?: string; uri?: string; mimeType?: string; state?: string } };
  return toFile(j.file ?? {}, mimeType);
}

/**
 * Waits (at most `budgetMs`) for Gemini to finish processing a video. Returns the file in
 * whatever state it reached; the browser polls GET /v1/ai/files/:id for the rest, so one
 * request never runs into the function's time limit.
 */
export async function settle(file: GeminiFile, budgetMs: number): Promise<GeminiFile> {
  const client = gemini();
  if (!client) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
  const deadline = Date.now() + budgetMs;
  let f = file;
  while (f.state === "PROCESSING" && Date.now() < deadline) {
    await sleep(2500);
    f = toFile(await client.files.get({ name: f.name }), f.mimeType);
  }
  if (f.state === "FAILED") throw new AIError("Gemini ประมวลผลคลิปนี้ไม่ได้ ลองไฟล์ MP4 หรือ MOV", 422);
  return f;
}

/** current state of a Gemini file; FAILED is returned, not thrown, so callers decide */
export async function fileState(file: GeminiFile): Promise<GeminiFile> {
  const client = gemini();
  if (!client) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
  return toFile(await client.files.get({ name: file.name }), file.mimeType);
}

/** a usable video MIME type: what the browser said, else guessed from the file name */
export function videoMime(name: string, given?: string | null): string {
  if (given && given !== "application/octet-stream") return given;
  return /\.mov$/i.test(name) ? "video/quicktime" : /\.webm$/i.test(name) ? "video/webm" : "video/mp4";
}

/**
 * Hands a clip the browser staged in Blob to Gemini: streams it in, then deletes the blob
 * (whether or not Gemini took it; the browser uploads again on a retry).
 */
export async function handoffStagedClip(b: { blobUrl?: string; name?: string; mimeType?: string }): Promise<GeminiFile> {
  const clip = await openStagedClip(String(b.blobUrl || ""));
  try {
    const name = (typeof b.name === "string" ? b.name.trim().slice(0, 120) : "") || "clip";
    return await streamToGemini(clip.body, clip.size, videoMime(name, b.mimeType || clip.contentType), name);
  } finally {
    await deleteBlob(clip.url, blobPath("ai"));
  }
}

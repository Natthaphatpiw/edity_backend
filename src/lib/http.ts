import { AIError } from "../ai/gemini";

/** An error with an HTTP status and a Thai message the client can show as-is. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** machine-readable reason the web app acts on: "signin" (sign in first), "credits" (out of credits), "suspended" (AI paused for this account) */
    public code?: string,
  ) {
    super(message);
  }
}

export const bad = (msg: string) => new HttpError(400, msg);
export const notFound = (what = "ข้อมูล") => new HttpError(404, `ไม่พบ${what}`);
export const forbidden = (msg = "ไม่มีสิทธิ์ทำรายการนี้") => new HttpError(403, msg);
export const unauthorized = () => new HttpError(401, "กรุณาเข้าสู่ระบบก่อน");

export function toResponse(e: unknown): Response {
  const status = e instanceof HttpError || e instanceof AIError ? e.status : 500;
  const message = e instanceof Error ? e.message : String(e);
  if (status >= 500) console.error("[api]", message);
  const code = e instanceof HttpError ? e.code : undefined;
  return Response.json({ error: status >= 500 && !(e instanceof AIError) ? "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง" : message, ...(code ? { code } : {}) }, { status });
}

export const now = () => new Date().toISOString();
export const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

export function str(v: unknown, max = 2000): string {
  // cut in the middle of an emoji: the half that is left is not text a database takes
  return typeof v === "string" ? v.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, "") : "";
}
export function int(v: unknown, fallback = 0): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : fallback;
}

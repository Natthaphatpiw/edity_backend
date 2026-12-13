/**
 * Keyed hashes for things this API hands out and checks later: passes to a locked review room and
 * the daily visitor key of a media kit. Each purpose has its own key, all derived from
 * FILE_URL_SECRET (or the Blob token), like the signed file links in blob.ts.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { ENV } from "../env";

// a developer machine without either: a key that lasts until the process restarts
const root = ENV.fileSecret || ENV.blobToken || randomBytes(32).toString("hex");

export const hmac = (purpose: string, data: string) =>
  createHmac("sha256", createHash("sha256").update(`edity-${purpose}:${root}`).digest()).update(data).digest("base64url");

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Who is calling, for rate limits and "count each visitor once a day". A one-way hash that changes
 * every day; the address itself is never stored.
 */
export function visitorKey(c: Context): string {
  const ip = (c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? "local").split(",")[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  return hmac("visitor", `${day}|${ip}|${c.req.header("user-agent") ?? ""}`).slice(0, 22);
}

/** the same, from the address alone: a new browser does not reset a limit */
export function addressKey(c: Context): string {
  const ip = (c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? "local").split(",")[0].trim();
  return hmac("address", `${new Date().toISOString().slice(0, 10)}|${ip}`).slice(0, 22);
}

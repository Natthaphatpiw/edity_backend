/**
 * Where Gemini is. `GEMINI_BASE_URL` points this at the stand-in of scripts/fake-ai.mjs, so the queue and
 * the apps can be tried on one machine without spending anything. Only an address on this machine counts:
 * a key must never travel to another host because of an environment variable.
 */
const REAL = "https://generativelanguage.googleapis.com";

export function geminiBase(): string {
  const raw = process.env.GEMINI_BASE_URL?.trim();
  if (!raw) return REAL;
  try {
    const u = new URL(raw);
    if (["localhost", "127.0.0.1"].includes(u.hostname)) return u.origin;
  } catch {
    /* not an address */
  }
  console.error("[ai] GEMINI_BASE_URL is ignored: it must be an address on this machine");
  return REAL;
}

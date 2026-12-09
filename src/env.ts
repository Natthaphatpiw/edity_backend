/** Loads .env before any module reads process.env (imported first by index.ts). */
try {
  process.loadEnvFile(".env");
} catch {
  /* no .env — rely on the real environment */
}

/**
 * CORS_ORIGINS → normalized origins. Forgives the usual copy-paste slips: a trailing slash, a
 * path, quotes, upper case, spaces or newlines between entries. `*` inside an entry matches one
 * host label part, e.g. `https://edity-*.vercel.app` allows every Vercel preview of the web app.
 */
function parseOrigins(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean)
    .map((s) => {
      if (s === "*") return s;
      try {
        if (!s.includes("*")) return new URL(s).origin.toLowerCase();
      } catch {
        /* not a URL: keep as written */
      }
      // wildcard entry or something URL() rejects: keep scheme://host, drop any path
      const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)/i.exec(s);
      return (m ? m[1] : s.replace(/\/+$/, "")).toLowerCase();
    });
}

const corsOrigins = parseOrigins(process.env.CORS_ORIGINS || "http://localhost:3000");
const corsPatterns = corsOrigins
  .filter((o) => o.includes("*") && o !== "*")
  .map((o) => new RegExp(`^${o.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]*")}$`));

/** true when the browser origin may call the API */
export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return false;
  const o = origin.toLowerCase().replace(/\/+$/, "");
  return corsOrigins.includes("*") || corsOrigins.includes(o) || corsPatterns.some((re) => re.test(o));
}

export const ENV = {
  port: Number(process.env.PORT || 8787),
  corsOrigins,
  /** Supabase Postgres connection string (Transaction pooler, port 6543) */
  databaseUrl: process.env.DATABASE_URL || "",
  /** max connections this process opens; keep small on the Supabase pooler */
  dbPoolMax: Number(process.env.DB_POOL_MAX || 5),
  /** Vercel Blob read-write token; without it uploads are refused (and covers stay inline in dev) */
  blobToken: process.env.BLOB_READ_WRITE_TOKEN || "",
  /** folder prefix inside the Blob store, so several environments can share one store */
  blobPrefix: (process.env.BLOB_PREFIX || "edity").replace(/^\/+|\/+$/g, ""),
  /** "public" or "private", as chosen when the store was created; detected when unset */
  blobAccess: (["public", "private"].includes(process.env.BLOB_ACCESS || "") ? process.env.BLOB_ACCESS : undefined) as "public" | "private" | undefined,
  /** signs links to private order files; defaults to a key derived from the Blob token */
  fileSecret: process.env.FILE_URL_SECRET || "",
  /**
   * This API's own address, for file links it hands out (private stores). On Vercel the
   * production domain is known automatically; set PUBLIC_URL for a custom domain.
   */
  publicUrl: (
    process.env.PUBLIC_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${process.env.PORT || 8787}`)
  ).replace(/\/+$/, ""),
};

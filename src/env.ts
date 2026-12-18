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
  /**
   * The file store, a private Cloudflare R2 bucket: its "S3 API" address as the dashboard shows it
   * (https://<account>.r2.cloudflarestorage.com/<bucket>) and a key that may read and write that bucket.
   * Without them uploads are refused (and covers stay inline in dev).
   */
  r2: {
    url: (process.env.R2_URL || "").trim().replace(/\/+$/, ""),
    keyId: (process.env.R2_ACCESS_KEY_ID || "").trim(),
    secret: (process.env.R2_SECRET_ACCESS_KEY || "").trim(),
    /** R2_DIRECT=1: clips and private files come straight from R2 instead of through this API (routes/files.ts) */
    direct: process.env.R2_DIRECT === "1",
  },
  /** folder inside the bucket, so several environments can share one */
  blobPrefix: (process.env.BLOB_PREFIX || "edity").replace(/^\/+|\/+$/g, ""),
  /** signs links to private files; defaults to a key derived from the R2 secret */
  fileSecret: process.env.FILE_URL_SECRET || "",
  /**
   * This API's own address, for the file links it hands out. On Vercel the
   * production domain is known automatically; set PUBLIC_URL for a custom domain.
   */
  publicUrl: (
    process.env.PUBLIC_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${process.env.PORT || 8787}`)
  ).replace(/\/+$/, ""),
};

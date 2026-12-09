/** Loads .env before any module reads process.env (imported first by index.ts). */
try {
  process.loadEnvFile(".env");
} catch {
  /* no .env — rely on the real environment */
}

export const ENV = {
  port: Number(process.env.PORT || 8787),
  corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  /** Supabase Postgres connection string (Transaction pooler, port 6543) */
  databaseUrl: process.env.DATABASE_URL || "",
  /** max connections this process opens; keep small on the Supabase pooler */
  dbPoolMax: Number(process.env.DB_POOL_MAX || 5),
  /** Vercel Blob read-write token; without it uploads are refused (and covers stay inline in dev) */
  blobToken: process.env.BLOB_READ_WRITE_TOKEN || "",
  /** folder prefix inside the Blob store, so several environments can share one store */
  blobPrefix: (process.env.BLOB_PREFIX || "edity").replace(/^\/+|\/+$/g, ""),
};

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
  dataFile: process.env.DATA_FILE || "data/db.json",
};

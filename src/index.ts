import "./env"; // must stay first: loads .env before modules read process.env
import { serve } from "@hono/node-server";
import { app } from "./app";
import { sql } from "./db/sql";
import { ENV } from "./env";

if (!ENV.databaseUrl) {
  console.error("DATABASE_URL is not set. Put the Supabase connection string in .env — see .env.example and supabase/README.md.");
  process.exit(1);
}

const server = serve({ fetch: app.fetch, port: ENV.port }, (info) => {
  console.log(`edity-backend listening on http://localhost:${info.port} (CORS: ${ENV.corsOrigins.join(", ")})`);
});
// AI stages can run up to ~5 minutes (video analysis, large uploads): don't let Node cut them off
if ("requestTimeout" in server) {
  server.requestTimeout = 0;
  server.headersTimeout = 120_000;
}

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    void sql.end({ timeout: 5 }).finally(() => process.exit(0));
  });

// Builds the backend for Vercel using the Build Output API (https://vercel.com/docs/build-output-api).
//
// Why: Vercel's zero-config Hono support compiles src/ file by file, and Node then cannot
// resolve extensionless ESM imports like `import "./env"` → every request fails with
// FUNCTION_INVOCATION_FAILED. Here esbuild bundles src/vercel.ts and all dependencies into one
// file, and every path is routed to that single function.
//
// Optional build-time env: FUNCTION_REGION (default sin1, next to a Supabase project in
// Singapore), FUNCTION_MAX_DURATION in seconds (default 300, the AI stages can be slow).
import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const out = ".vercel/output";
const fn = `${out}/functions/index.func`;
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });

await build({
  entryPoints: ["src/vercel.ts"],
  outfile: `${fn}/index.mjs`,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // some dependencies are CommonJS and call require() for Node built-ins
  banner: { js: "import { createRequire as __edityRequire } from 'node:module'; const require = __edityRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "info",
});

const region = process.env.FUNCTION_REGION || "sin1";
const maxDuration = Number(process.env.FUNCTION_MAX_DURATION || 300);

writeFileSync(
  `${fn}/.vc-config.json`,
  JSON.stringify(
    {
      runtime: "nodejs24.x",
      handler: "index.mjs",
      launcherType: "Nodejs",
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
      maxDuration,
      regions: [region],
    },
    null,
    2,
  ),
);
writeFileSync(`${fn}/package.json`, JSON.stringify({ type: "module" }));
writeFileSync(
  `${out}/config.json`,
  JSON.stringify(
    {
      version: 3,
      routes: [{ src: "/(.*)", dest: "/index" }],
      // once a day (every plan allows that): 02:00 in Thailand. Vercel adds "Authorization: Bearer $CRON_SECRET"
      crons: [
        { path: "/v1/cron/sweep", schedule: "0 19 * * *" },
        ...(process.env.PUSH_CRON === "1" ? [{path:"/v1/cron/push", schedule:"* * * * *"}] : []),
      ],
    },
    null,
    2,
  ),
);
console.log(`vercel output ready: one function in ${region}, maxDuration ${maxDuration}s`);

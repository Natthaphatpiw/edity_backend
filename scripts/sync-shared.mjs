// Copies the code the frontend and backend share (AI contracts, prompts, tool catalog, API types)
// from the frontend repo into src/shared. The frontend is the source of truth for these files.
//   FRONTEND_DIR=../etidy npm run sync:shared
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const fe = resolve(root, process.env.FRONTEND_DIR ?? "../etidy");
const FILES = [
  "lib/ai/contracts.ts",
  "lib/ai/catalog.ts",
  "lib/ai/reference.ts",
  "lib/ai/template-spec.ts",
  "lib/editor/presets.ts",
  "lib/editor/font-meta.ts",
  "lib/editor/types.ts",
  "lib/library/catalog.ts",
  "lib/library/durations.json",
  "lib/library/sfx-catalog.json",
  "lib/api/types.ts",
];
if (!existsSync(join(fe, "src"))) {
  console.error(`frontend not found at ${fe} (set FRONTEND_DIR)`);
  process.exit(1);
}
for (const f of FILES) {
  const to = join(root, "src/shared", f.replace(/^lib\//, ""));
  mkdirSync(dirname(to), { recursive: true });
  cpSync(join(fe, "src", f), to);
  console.log("synced", f);
}

// Copies the code the frontend and backend share (AI contracts, prompts, tool catalog, API types,
// the cut compiler behind /v1/edit, labels) from the frontend repo into src/shared. The frontend is
// the source of truth for these files. They may import each other by relative path only: no "@/",
// no browser code, no packages.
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
  "lib/ai/cards.ts",
  "lib/ai/compiler.ts",
  "lib/ai/cut-text.ts",
  "lib/ai/framing.ts",
  "lib/ai/library-asset.ts",
  "lib/ai/local-planner.ts",
  "lib/ai/merge.ts",
  "lib/ai/picture-layout.ts",
  "lib/ai/pipeline-core.ts",
  "lib/ai/plan-check.ts",
  "lib/ai/revise.ts",
  "lib/ai/settle.ts",
  "lib/editor/easing.ts",
  "lib/editor/keyframes.ts",
  "lib/editor/ops.ts",
  "lib/editor/presets.ts",
  "lib/editor/speed.ts",
  "lib/editor/techniques.ts",
  "lib/editor/voices.ts",
  "lib/editor/font-meta.ts",
  "lib/editor/types.ts",
  "lib/library/catalog.ts",
  "lib/library/durations.json",
  "lib/library/sfx-catalog.json",
  "lib/api/types.ts",
  "lib/market/labels.ts",
  "lib/market/words.ts",
  "lib/templates/skeleton.ts",
  "lib/clips/openings.ts",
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

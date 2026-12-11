/**
 * Scores plans a past eval run saved, with today's validator, compiler and checks. No model is
 * called: this is how a change in code (not in a prompt) is measured on exactly the same plans.
 *
 *   DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/rescore.ts baseline --analyze analyze-3f91e1b5bf1d04b009c7.json
 *
 *   <label>            reads scripts/eval/out/<label>.raw.json (plans, style readings) and
 *                      <label>.json (the scores recorded when the plans were made)
 *   --analyze <file>   the cached video understanding those plans were made from (a file in
 *                      scripts/eval/.cache); not needed when the raw file carries it
 *   --footage <file>   as in run.ts (default talk.mp4)
 */
import "../../src/env";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { AssetUnderstanding, ChunkAnalysis, CreativeBrief, EditScript, PictureInfo, UserPreferences, VideoUnderstanding } from "../../src/shared/ai/contracts";
import { styleToPreferences, type StyleDNA } from "../../src/shared/ai/reference";
import type { MediaAsset, Project, TextClip } from "../../src/shared/editor/types";
import { scorePlan, scoreTraits, type CompilerApi, type SpeechTruth } from "./checks";
import { CACHE_DIR, HERE, OUT_DIR, compact, probe } from "./lib";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const label = args[0];
if (!label || label.startsWith("--")) throw new Error("usage: rescore.ts <label> [--analyze <cache file>]");
const FRONTEND = resolve(HERE, "../..", process.env.FRONTEND_DIR ?? "../etidy");
// test footage and pictures are made by the two .swift scripts here and are not committed
const MEDIA = resolve(process.env.EVAL_MEDIA ?? join(HERE, "media"));
const pathOf = (name: string) => (isAbsolute(name) ? name : existsSync(join(MEDIA, name)) ? join(MEDIA, name) : resolve(name));
/** which style reference each case used (as in run.ts) */
const REFERENCE: Record<string, string> = { "ref-perfume": "perfume-notes", "ref-outfit": "outfit-price", "pics-ref": "outfit-price" };

async function main() {
  const compiler = (await import(join(FRONTEND, "src/lib/ai/compiler.ts"))) as CompilerApi;
  const merge = (await import(join(FRONTEND, "src/lib/ai/merge.ts"))) as {
    chunkWindows: (d: number) => { start: number; end: number }[];
    mergeChunks: (meta: { assetId: string; assetName: string; duration: number; signalSilences: { start: number; end: number }[] }, parts: { win: { start: number; end: number }; analysis: ChunkAnalysis | null }[]) => AssetUnderstanding;
  };
  const planCheck = (await import(join(FRONTEND, "src/lib/ai/plan-check.ts"))) as {
    checkPlan: (s: EditScript, o: { understanding: VideoUnderstanding | null; preferences?: UserPreferences | null; brief?: CreativeBrief | null; errors?: string[]; pictureIds?: string[] }) => { findings: string[]; warnings: string[] };
  };
  const pictures = (await import(join(FRONTEND, "src/lib/ai/pictures.ts"))) as {
    settleUserPictures: (s: EditScript, p: { id: string; name: string; info?: PictureInfo }[], u: VideoUnderstanding | null) => { script: EditScript };
  };
  const editor = (await import(join(FRONTEND, "src/lib/editor/ops.ts"))) as { createProject: (name?: string, fixed?: boolean) => Project; appendToMain: (p: Project, a: MediaAsset) => Project };

  const raw = JSON.parse(readFileSync(join(OUT_DIR, `${label}.raw.json`), "utf8")) as { dna: Record<string, StyleDNA>; plans: { case: string; draft: EditScript; final: EditScript }[]; understanding?: VideoUnderstanding; pictureAssets?: MediaAsset[] };
  const then = JSON.parse(readFileSync(join(OUT_DIR, `${label}.json`), "utf8")) as { plans: { case: string; final: { timeline: Record<string, number> }; draft: { timeline: Record<string, number> } }[] };

  const footPath = pathOf(opt("footage", "talk.mp4"));
  const truthPath = footPath.replace(/\.[^.]+$/, ".truth.json");
  const speech = existsSync(truthPath) ? (JSON.parse(readFileSync(truthPath, "utf8")) as SpeechTruth) : null;
  const foot = probe(footPath);
  const asset: MediaAsset = { id: "ast_footage", kind: "video", name: footPath.split("/").pop()!, url: "", duration: foot.duration, width: foot.width, height: foot.height, hasAudio: foot.hasAudio, source: "upload" };
  const project = editor.appendToMain({ ...editor.createProject("eval", true), assets: [asset] }, asset);
  const sources = [{ assetId: asset.id, duration: asset.duration }];

  let understanding = raw.understanding ?? null;
  if (!understanding) {
    const file = opt("analyze", "");
    if (!file) throw new Error("this raw file has no understanding: pass --analyze <file in scripts/eval/.cache>");
    const analysis = (JSON.parse(readFileSync(isAbsolute(file) ? file : join(CACHE_DIR, file), "utf8")) as { data: ChunkAnalysis }).data;
    const wins = merge.chunkWindows(asset.duration);
    if (wins.length !== 1) throw new Error("--analyze covers one-window clips only");
    understanding = [merge.mergeChunks({ assetId: asset.id, assetName: asset.name, duration: asset.duration, signalSilences: compact(speech?.silences ?? []) }, [{ win: wins[0], analysis }])];
  }

  const rows: Record<string, unknown>[] = [];
  for (const plan of raw.plans) {
    const style = REFERENCE[plan.case] ? (raw.dna[REFERENCE[plan.case]] ?? null) : null;
    const pics = plan.case.startsWith("pics-") ? (raw.pictureAssets ?? []) : [];
    const proj: Project = pics.length ? { ...project, assets: [...project.assets, ...pics] } : project;
    const settle = (s: EditScript) => (pics.length ? pictures.settleUserPictures(s, pics.map((a) => ({ id: a.id, name: a.name, info: a.picture })), understanding).script : s);
    const before = then.plans.find((p) => p.case === plan.case);
    for (const which of ["draft", "final"] as const) {
      const script = plan[which];
      const s = scorePlan(settle(script), proj, sources, understanding, style, compiler);
      // text that only appeared under the rule this replaced: an op saying animationIn "none" was taken literally
      const literalNone = (script.ops ?? []).filter((o) => o.tool === "text" && o.animationIn === "none").length;
      // what the renderer cannot draw as written: a colour without "#", a line break typed as \n
      const drawable = (c?: string | null) => !c || /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c) || /^rgba?\(/i.test(c);
      const textOps = (script.ops ?? []).filter((o) => o.tool === "text" || o.tool === "captions");
      const rawBad = textOps.filter((o) => !drawable(o.color) || (o.background !== "none" && !drawable(o.background))).length;
      const rawBreaks = textOps.filter((o) => (o.text ?? "").includes("\\n")).length;
      const drawn = (s.compiled?.clips ?? []).filter((c): c is TextClip => c.type === "text");
      const nowBad = drawn.filter((c) => !drawable(c.style.color) || !drawable(c.style.background)).length;
      const nowBreaks = drawn.filter((c) => c.text.includes("\\n")).length;
      const row: Record<string, unknown> = {
        case: plan.case,
        plan: which,
        textCollisions: `${before?.[which].timeline.textCollisions ?? "?"} → ${s.score.timeline.textCollisions}`,
        staticTexts: `${literalNone} → ${s.score.timeline.staticTexts} of ${s.score.timeline.texts}`,
        undrawableColours: `${rawBad} → ${nowBad}`,
        typedLineBreaks: `${rawBreaks} → ${nowBreaks}`,
        unsafeTexts: `${before?.[which].timeline.unsafeTexts ?? "?"} → ${s.score.timeline.unsafeTexts}`,
        unreadableCaptions: `${before?.[which].timeline.unreadableCaptions ?? "?"} → ${s.score.timeline.unreadableCaptions}`,
        pictureCollisions: `${before?.[which].timeline.pictureCollisions ?? "?"} → ${s.score.timeline.pictureCollisions}`,
        errors: s.score.errors,
      };
      if (style) row.traits = scoreTraits(script, style, s.score.timeline).share;
      if (which === "draft") {
        const preferences = style ? styleToPreferences(style) : undefined;
        row.reviewNeeded = planCheck.checkPlan(script, { understanding, preferences, errors: compiler.validateScript(script, proj).errors, pictureIds: pics.length ? pics.map((a) => a.id) : undefined }).findings;
      }
      rows.push(row);
    }
  }
  console.table(rows.map(({ reviewNeeded: _r, ...r }) => r));
  for (const r of rows) if (r.reviewNeeded) console.log(`${r.case}: review needed by the checks: ${(r.reviewNeeded as string[]).length ? (r.reviewNeeded as string[]).join(" | ") : "no"}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { sql } = await import("../../src/db/sql");
    await sql.end({ timeout: 2 }).catch(() => undefined);
  });

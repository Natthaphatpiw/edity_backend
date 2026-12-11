/**
 * The AI eval: fixed clips in, numbers out. See docs/AI.md for what each number means.
 *
 *   DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/run.ts --label baseline
 *
 *   --label <name>        the report is written to scripts/eval/out/<name>.json (default "run")
 *   --footage <file>      clip to edit, a name inside EVAL_MEDIA or a path (default talk.mp4). When
 *                         <file>.truth.json sits next to it (speech-truth.ts), the real speech and
 *                         pause times are used as the signal pass and to score the cut
 *   --refs a,b,c          template previews to read as style references (default: four of them)
 *   --refs none           skip the style reader
 *   --cases a,b           which edit cases to run (default: all; "none" = only the style reader).
 *                         pics-* cases add the user's own pictures (EVAL_MEDIA/pictures)
 *   --pictures            run the picture reader even when no pics-* case is selected
 *   --pictures-models a,b read the pictures with each of these models (default: the stage's model)
 *   --plan-only           no review calls: the planner's draft is scored on its own
 *   --fresh stage,stage   call these stages again instead of using cached answers
 *   --no-repeat           skip the second run that measures run-to-run agreement
 *   --offline             never call a model (fails when an answer is not cached)
 *
 * To try another model for one stage, set its env var on the command line
 * (GEMINI_MODEL_PLAN=gemini-4-hydrogen …): .env does not override what is already set.
 *
 * Answers are cached in scripts/eval/.cache, keyed on the model, thinking level, system prompt,
 * input and schema of each call, so after a prompt change only the changed stages (and whatever
 * is downstream of their output) are paid for again.
 *
 * The command line sets DATABASE_URL because .env points at production; the eval itself never
 * reads or writes the database.
 */
import "../../src/env";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { STAGES } from "../../src/ai/gemini";
import { KOL_TEMPLATES } from "../../src/db/templates-kol";
import { execFileSync } from "node:child_process";
import type { AssetUnderstanding, ChunkAnalysis, CreativeBrief, EditScript, PictureInfo, UserPreferences, VideoUnderstanding } from "../../src/shared/ai/contracts";
import { styleToPreferences, type StyleDNA } from "../../src/shared/ai/reference";
import type { MediaAsset, Project } from "../../src/shared/editor/types";
import { planAgreement, scoreCut, scorePictureNotes, scorePicturePlan, scorePlan, scoreStyle, scoreTraits, scoreUnderstanding, styleAgreement, truthOf, type CompilerApi, type PictureTruth, type PlanScore, type SpeechTruth } from "./checks";
import { CACHE_DIR, HERE, OUT_DIR, compact, liveCallCount, mean, probe, round, stage, sumCalls, upload, type CallRecord, type RunOptions } from "./lib";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const FRONTEND = resolve(HERE, "../..", process.env.FRONTEND_DIR ?? "../etidy");
// test footage and pictures are made by the two .swift scripts here and are not committed
const MEDIA = resolve(process.env.EVAL_MEDIA ?? join(HERE, "media"));
const label = opt("label", "run");
const run: RunOptions = { fresh: new Set(opt("fresh", "").split(",").filter(Boolean)), offline: flag("offline") };

/** the edits the eval asks for; `reference` is a template id whose preview is the style reference; `pictures` adds the user's own pictures */
const CASES: { id: string; reference: string | null; prompt: string; pictures?: boolean }[] = [
  { id: "ref-perfume", reference: "perfume-notes", prompt: "" },
  { id: "ref-outfit", reference: "outfit-price", prompt: "" },
  { id: "brief-captions", reference: null, prompt: "ตัดเอ่อ อ่า กับช่วงเงียบออก ใส่ซับให้อ่านง่าย" },
  { id: "pics-brief", reference: null, prompt: "ตัดเอ่อ อ่า กับช่วงเงียบออก ใส่ซับให้อ่านง่าย", pictures: true },
  { id: "pics-ref", reference: "outfit-price", prompt: "", pictures: true },
];

/**
 * The user's own pictures (media/pictures), with what a reader must get from each one and the
 * words in talk.mp4 each one illustrates (source seconds, from talk.truth.json).
 */
const PICTURES: PictureTruth[] = [
  { file: "orange.png", kinds: ["food", "product", "other"], text: [], readsSmall: true, says: ["ส้ม"], moment: { start: 26.22, end: 29.24 } },
  { file: "review.png", kinds: ["screenshot"], text: ["รีวิวจากลูกค้า", "ผิวดูใสขึ้นจริง", "เนื้อบางเบา", "ซึมไว", "ไม่เหนียว", "ส่งไว"], readsSmall: false, says: ["รีวิว"], moment: { start: 8.04, end: 12.24 }, alt: { start: 20.44, end: 23.74 } },
  { file: "promo.png", kinds: ["promo"], text: ["1 แถม 1", "290", "เซรั่มวิตามินซี", "สิ้นเดือน"], readsSmall: false, says: ["โปร"], moment: { start: 40.34, end: 42.38 }, alt: { start: 14.02, end: 16.12 } },
  { file: "strawberry.jpeg", kinds: ["food"], text: [], readsSmall: true, says: ["สตรอว์เบอร์รี", "สตรอเบอร์รี", "สตรอเบอรี่", "สตรอว์เบอร์รี่"], moment: null },
];

/** what the reviewer changed in a draft, counted (not judged) */
function reviewDiff(draft: EditScript, final: EditScript) {
  const key = (o: EditScript["ops"][number]) => `${o.tool}|${o.timeRef}|${Math.round(o.start * 10)}|${(o.text ?? o.soundId ?? o.pictureId ?? "").replace(/\s+/g, "")}`;
  const a = new Set((draft.ops ?? []).map(key)),
    b = new Set((final.ops ?? []).map(key));
  const segs = (s: EditScript) => (s.segments ?? []).map((g) => `${g.from.toFixed(1)}-${g.to.toFixed(1)}`).join(",");
  return { segmentsChanged: segs(draft) !== segs(final), opsRemoved: [...a].filter((k) => !b.has(k)).length, opsAdded: [...b].filter((k) => !a.has(k)).length, fixes: final.review?.fixes?.length ?? 0, warnings: final.review?.warnings?.length ?? 0 };
}

/** a picture as the browser sends it: at most 1024 px on its long side, JPEG, base64 */
function encodePicture(path: string): { data: string; mimeType: string; width: number; height: number } {
  const info = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path], { encoding: "utf8" });
  const width = Number(/pixelWidth: (\d+)/.exec(info)?.[1] ?? 0),
    height = Number(/pixelHeight: (\d+)/.exec(info)?.[1] ?? 0);
  const out = join(CACHE_DIR, `pic-${path.split("/").pop()!.replace(/\.[^.]+$/, "")}.jpg`);
  execFileSync("sips", ["-Z", String(Math.min(1024, Math.max(width, height))), "-s", "format", "jpeg", "-s", "formatOptions", "82", path, "--out", out], { stdio: "ignore" });
  return { data: readFileSync(out).toString("base64"), mimeType: "image/jpeg", width, height };
}
const DEFAULT_REFS = ["perfume-notes", "outfit-price", "compare-two", "skincare-7days"];

const pathOf = (name: string) => (isAbsolute(name) ? name : existsSync(join(MEDIA, name)) ? join(MEDIA, name) : resolve(name));

async function main() {
  // the real validator and compiler live in the web app (the browser runs them); use them as they are
  const compiler = (await import(join(FRONTEND, "src/lib/ai/compiler.ts"))) as CompilerApi;
  const merge = (await import(join(FRONTEND, "src/lib/ai/merge.ts"))) as {
    chunkWindows: (d: number) => { start: number; end: number }[];
    mergeChunks: (meta: { assetId: string; assetName: string; duration: number; signalSilences: { start: number; end: number }[] }, parts: { win: { start: number; end: number }; analysis: ChunkAnalysis | null }[]) => AssetUnderstanding;
  };
  const pictures = (await import(join(FRONTEND, "src/lib/ai/pictures.ts"))) as {
    settleUserPictures: (s: EditScript, p: { id: string; name: string; info?: PictureInfo }[], u: VideoUnderstanding | null) => { script: EditScript; added: number; dropped: number };
  };
  const planCheck = (await import(join(FRONTEND, "src/lib/ai/plan-check.ts"))) as {
    checkPlan: (s: EditScript, o: { understanding: VideoUnderstanding | null; preferences?: UserPreferences | null; brief?: CreativeBrief | null; errors?: string[]; pictureIds?: string[] }) => { findings: string[]; warnings: string[] };
  };
  const editor = (await import(join(FRONTEND, "src/lib/editor/ops.ts"))) as { createProject: (name?: string, fixed?: boolean) => Project; appendToMain: (p: Project, a: MediaAsset) => Project };

  const calls: CallRecord[] = [];
  const keep = <T>(r: { result: T; calls: CallRecord[] }) => {
    calls.push(...r.calls);
    return r.result;
  };
  const report: Record<string, unknown> = { label, at: new Date().toISOString(), models: Object.fromEntries(Object.entries(STAGES).map(([k, v]) => [k, `${v.model} (${v.thinking})`])) };

  /* ---------------- 1. the style reader, against the specs the previews were rendered from ---------------- */
  const refIds = opt("refs", DEFAULT_REFS.join(",")).split(",").filter((x) => x && x !== "none");
  const caseIds = opt("cases", CASES.map((c) => c.id).join(",")).split(",");
  const cases = CASES.filter((c) => caseIds.includes(c.id));
  const allRefs = [...new Set([...refIds, ...cases.map((c) => c.reference).filter((x): x is string => !!x)])];
  const dnaOf = new Map<string, StyleDNA>();
  const styleRows: Record<string, unknown>[] = [];
  for (const [i, id] of allRefs.entries()) {
    const tpl = KOL_TEMPLATES.find((t) => t.id === id);
    if (!tpl) throw new Error(`no template "${id}"`);
    const path = join(FRONTEND, "public/brand/tpl", `${id}.mp4`);
    const info = probe(path);
    const file = await upload(path);
    const body = { file: { uri: file.uri, mimeType: file.mimeType }, name: `${id}.mp4`, duration: info.duration };
    const before = calls.length;
    const dna = keep(await stage<{ dna: StyleDNA }>("style-reference", body, run)).dna;
    dnaOf.set(id, dna);
    const truth = truthOf(tpl.spec);
    const row: Record<string, unknown> = { ref: id, seconds: round(info.duration, 1), hasAudio: info.hasAudio, ...scoreStyle(dna, truth, info.hasAudio), ...sumCalls(calls.slice(before)), confidence: dna.confidence };
    if (i === 0 && !flag("no-repeat")) {
      const again = keep(await stage<{ dna: StyleDNA }>("style-reference", body, { ...run, repeat: 1 })).dna;
      row.agreement = styleAgreement(dna, again);
    }
    styleRows.push(row);
    console.log(`style ${id}:`, JSON.stringify(row));
  }
  report.style = styleRows;
  const avg = (k: string) => round(mean(styleRows.map((r) => Number(r[k]))));
  report.styleMean = Object.fromEntries(["textRecall", "textPrecision", "timeErr", "entranceAcc", "entranceKindAcc", "appliedEntranceKindAcc", "roleAcc", "positionAcc", "presetAcc", "shotErr", "sfxBandMiss", "transitionsJaccard", "ms", "usd"].map((k) => [k, avg(k)]));
  (report.styleMean as Record<string, unknown>).musicOk = `${styleRows.filter((r) => r.musicOk).length}/${styleRows.length}`;
  (report.styleMean as Record<string, unknown>).filterOk = `${styleRows.filter((r) => r.filterOk).length}/${styleRows.length}`;
  (report.styleMean as Record<string, unknown>).falseIllustrations = `${styleRows.filter((r) => r.falseIllustrations).length}/${styleRows.length}`;

  /* ---------------- 1.5 the picture reader, against what is drawn in the test pictures ---------------- */
  const picsDir = join(MEDIA, "pictures");
  const pictureAssets: MediaAsset[] = [];
  let notes: (PictureInfo & { id: string; read: boolean })[] = [];
  if ((cases.some((c) => c.pictures) || flag("pictures")) && existsSync(picsDir)) {
    const sent = PICTURES.map((p, i) => ({ id: `ast_pic${i + 1}`, name: p.file, ...encodePicture(join(picsDir, p.file)) }));
    for (const model of opt("pictures-models", STAGES.pictures.model).split(",")) {
      const usual = STAGES.pictures.model;
      (STAGES.pictures as { model: string }).model = model;
      const before = calls.length;
      try {
        const got = keep(await stage<{ pictures: (PictureInfo & { id: string; read: boolean })[] }>("pictures", { pictures: sent, about: "รีวิวเซรั่มวิตามินซี" }, run)).pictures;
        const row = { model, ...scorePictureNotes(got, PICTURES), ...sumCalls(calls.slice(before)), bytes: sent.reduce((n, p) => n + p.data.length, 0) };
        ((report.pictures ??= []) as unknown[]).push(row);
        console.log(`pictures ${model}:`, JSON.stringify(row));
        if (model === usual || !notes.length) notes = got;
      } finally {
        (STAGES.pictures as { model: string }).model = usual;
      }
    }
    for (const [i, p] of sent.entries()) pictureAssets.push({ id: p.id, kind: "image", name: p.name, url: "", duration: 0, width: p.width, height: p.height, source: "upload", picture: (({ id: _i, read: _r, ...n }) => n)(notes[i]) });
    report.pictureNotes = notes.map((n, i) => ({ file: PICTURES[i].file, kind: n.kind, readsSmall: n.readsSmall, description: n.description, text: n.text, focus: [n.focusX, n.focusY] }));
  }

  /* ---------------- 2. the edit: brief → understanding → plan → review ---------------- */
  const planRows: Record<string, unknown>[] = [];
  let understanding: VideoUnderstanding | null = null;
  if (cases.length) {
    const footPath = pathOf(opt("footage", "talk.mp4"));
    const truthPath = footPath.replace(/\.[^.]+$/, ".truth.json");
    const speech = existsSync(truthPath) ? (JSON.parse(readFileSync(truthPath, "utf8")) as SpeechTruth) : null;
    const silences = compact(speech?.silences ?? []);
    const foot = probe(footPath);
    const footFile = await upload(footPath);
    const asset: MediaAsset = { id: "ast_footage", kind: "video", name: footPath.split("/").pop()!, url: "", duration: foot.duration, width: foot.width, height: foot.height, hasAudio: foot.hasAudio, source: "upload" };
    const project = editor.appendToMain({ ...editor.createProject("eval", true), assets: [asset] }, asset);
    const sources = [{ assetId: asset.id, duration: asset.duration }];
    const context = compact({
      aspectRatio: project.aspectRatio,
      currentDuration: asset.duration,
      sourceVideos: [{ assetId: asset.id, name: asset.name, duration: asset.duration, width: asset.width, height: asset.height, hasAudio: asset.hasAudio }],
      currentMainTrack: [{ assetId: asset.id, from: 0, to: asset.duration, timelineStart: 0 }],
      otherClips: [],
    });
    report.footage = { file: asset.name, ...foot };

    for (const [ci, c] of cases.entries()) {
      const before = calls.length;
      const style = c.reference ? dnaOf.get(c.reference)! : null;
      const prompt = c.prompt || (style ? `ตัดคลิปนี้ให้เหมือนสไตล์คลิปตัวอย่างของฉัน: ${style.summary}` : "ตัดคลิปให้กระชับ ใส่ซับ พร้อมลง TikTok");
      const styleReference = style ?? undefined;
      const brief = keep(await stage<{ brief: CreativeBrief }>("refine", { prompt, context, styleReference }, run)).brief;

      if (!understanding) {
        // one understanding for every case (the browser does the same on follow-ups). The silence
        // list stands in for the browser's signal pass; without a truth file there is none.
        const wins = merge.chunkWindows(asset.duration);
        const parts: { win: { start: number; end: number }; analysis: ChunkAnalysis | null }[] = [];
        for (const win of wins) {
          const r = keep(
            await stage<{ analysis: ChunkAnalysis }>(
              "analyze",
              { file: { uri: footFile.uri, mimeType: footFile.mimeType }, assetName: asset.name, start: win.start, end: win.end, duration: asset.duration, silences: silences.filter((x) => x.end > win.start && x.start < win.end), brief, fps: asset.duration <= 150 ? 1.5 : 1 },
              run,
            ),
          );
          parts.push({ win, analysis: r.analysis });
        }
        understanding = [merge.mergeChunks({ assetId: asset.id, assetName: asset.name, duration: asset.duration, signalSilences: silences }, parts)];
        const u = understanding[0];
        report.understanding = {
          lines: u.transcript.length,
          scenes: u.scenes.length,
          highlights: u.highlights.length,
          products: u.products.length,
          spoken: round(u.transcript.reduce((s, l) => s + (l.end - l.start), 0), 1),
          longLines: u.transcript.filter((l) => l.end - l.start > 3.2).length,
          overlappingLines: u.transcript.filter((l, i, a) => i > 0 && l.start < a[i - 1].end - 0.05).length,
          outside: u.transcript.filter((l) => l.start < -0.05 || l.end > asset.duration + 0.3).length,
          ...(speech ? scoreUnderstanding(u, speech) : {}),
        };
        console.log("understanding:", JSON.stringify(report.understanding));
      }
      const u = compact(understanding);
      const preferences: UserPreferences | undefined = style ? styleToPreferences(style, c.prompt || undefined) : undefined;
      const imageOptions = { aiImages: false, provider: "gemini" };
      // the user's pictures are in the media bin (not on the timeline) and the planner gets what was read from each
      const proj: Project = c.pictures ? { ...project, assets: [...project.assets, ...pictureAssets] } : project;
      const userPictures = c.pictures ? pictureAssets.map((a) => (({ focusX: _x, focusY: _y, ...n }) => ({ id: a.id, name: a.name, width: a.width, height: a.height, ...n }))(a.picture!)) : undefined;
      const planBody = { brief, understanding: u, project: context, preferences, styleReference, imageOptions, userPictures };

      const tPlan = calls.length;
      const draft = keep(await stage<{ script: EditScript }>("plan", planBody, run)).script;
      const planCost = sumCalls(calls.slice(tPlan));
      const tReview = calls.length;
      // --plan-only: score the planner's draft on its own (for trying a planner setting without paying for reviews)
      let final = flag("plan-only") ? draft : keep(await stage<{ script: EditScript }>("review", { brief, understanding: u, script: draft, preferences, styleReference, imageOptions, userPictures }, run)).script;
      // the validator-driven repair round, as the browser runs it
      let repairs = 0;
      const v = compiler.validateScript(final, proj);
      if (v.errors.length) {
        repairs = 1;
        const fixed = keep(await stage<{ script: EditScript }>("review", { brief, understanding: u, script: v.script, preferences, errors: v.errors, styleReference, imageOptions, userPictures }, run)).script;
        if (compiler.validateScript(fixed, proj).script.segments.length) final = fixed;
      }
      const reviewCost = sumCalls(calls.slice(tReview));
      // would "review: auto" have called the reviewer for this draft, and for what?
      const check = planCheck.checkPlan(draft, { understanding, preferences, brief, errors: compiler.validateScript(draft, proj).errors, pictureIds: userPictures?.map((x) => x.id) });

      // what the browser does to the plan before it compiles it
      const settle = (sc: EditScript) => (c.pictures ? pictures.settleUserPictures(sc, pictureAssets.map((a) => ({ id: a.id, name: a.name, info: a.picture })), understanding).script : sc);
      const d = scorePlan(settle(draft), proj, sources, understanding, style, compiler);
      const f = scorePlan(settle(final), proj, sources, understanding, style, compiler);
      const row: Record<string, unknown> = { case: c.id, draft: d.score, final: f.score, repairs, reviewNeeded: check.findings, reviewChanged: reviewDiff(draft, final), planCost, reviewCost, cost: sumCalls(calls.slice(before)), finalDetails: f.details.slice(0, 12), draftDetails: d.details.slice(0, 12) };
      if (speech) {
        row.cutDraft = scoreCut(draft, asset.id, speech);
        row.cutFinal = scoreCut(final, asset.id, speech);
      }
      if (c.pictures) {
        // "raw" = what the model planned, before code settled it; "placed" = what ends up in the project
        row.picturesDraft = scorePicturePlan(draft, settle(draft), d.compiled, pictureAssets, PICTURES, understanding);
        row.picturesFinal = scorePicturePlan(final, settle(final), f.compiled, pictureAssets, PICTURES, understanding);
      }
      if (style && c.reference) {
        const truth = truthOf(KOL_TEMPLATES.find((t) => t.id === c.reference)!.spec);
        row.traitsDraft = scoreTraits(draft, style, d.score.timeline);
        row.traitsFinal = scoreTraits(final, style, f.score.timeline);
        // how the cut rhythm compares with the reference's real shot length
        row.rhythm = { reference: round(truth.avgShot), read: round(style.pacing.avgShotSeconds), draft: d.score.timeline.avgShot, final: f.score.timeline.avgShot };
      }
      if (ci === 0 && !flag("no-repeat")) {
        const again = keep(await stage<{ script: EditScript }>("plan", planBody, { ...run, repeat: 1 })).script;
        row.agreement = planAgreement(draft, again);
      }
      row.scripts = { draft, final };
      planRows.push(row);
      const line = (s: PlanScore) => `errors ${s.errors} invalid ${s.invalidValues} outside ${s.timesOutside} midSpeech ${s.midSpeechCuts}/${s.cuts} unsafe ${s.rawUnsafe} | tl: collide ${s.timeline.textCollisions} fastCaps ${s.timeline.unreadableCaptions}/${s.timeline.captions} flash ${s.timeline.flashTexts}/${s.timeline.texts} sfx/min ${s.timeline.sfxPerMin} shot ${s.timeline.avgShot}s dur ${s.finalDuration}s`;
      console.log(`plan ${c.id}\n  draft: ${line(d.score)}\n  final: ${line(f.score)}`);
      if (row.traitsFinal) console.log(`  traits draft ${(row.traitsDraft as { share: number }).share} final ${(row.traitsFinal as { share: number }).share} · rhythm ${JSON.stringify(row.rhythm)}`);
      if (row.cutFinal) console.log(`  cut draft ${JSON.stringify(row.cutDraft)}\n  cut final ${JSON.stringify(row.cutFinal)}`);
      if (row.picturesFinal) console.log(`  pictures draft ${JSON.stringify(row.picturesDraft)}\n  pictures final ${JSON.stringify(row.picturesFinal)}`);
      if (row.agreement) console.log(`  agreement ${JSON.stringify(row.agreement)}`);
      console.log(`  review needed by the checks: ${check.findings.length ? check.findings.join(" | ") : "no"} · what review changed: ${JSON.stringify(row.reviewChanged)}`);
      console.log(`  plan ${JSON.stringify(planCost)} review ${JSON.stringify(reviewCost)}`);
    }
  }
  report.plans = planRows.map(({ scripts: _s, ...r }) => r);

  /* ---------------- 3. cost and latency ---------------- */
  const byStage: Record<string, ReturnType<typeof sumCalls> & { model: string }> = {};
  for (const s of [...new Set(calls.map((c) => c.stage))]) {
    const cs = calls.filter((c) => c.stage === s);
    const t = sumCalls(cs);
    byStage[s] = { ...t, ms: Math.round(t.ms / cs.length), input: Math.round(t.input / cs.length), cached: Math.round(t.cached / cs.length), output: Math.round(t.output / cs.length), usd: round(t.usd / cs.length, 4), model: cs[0].model };
  }
  report.perCall = byStage;
  report.total = sumCalls(calls);
  report.liveCalls = liveCallCount();
  console.log("\nper call (mean):");
  console.table(byStage);
  console.log(`total: ${JSON.stringify(report.total)} · model calls made now: ${liveCallCount()}`);
  console.log("style mean:", JSON.stringify(report.styleMean));

  writeFileSync(join(OUT_DIR, `${label}.json`), JSON.stringify(report, null, 1));
  writeFileSync(join(OUT_DIR, `${label}.raw.json`), JSON.stringify({ dna: Object.fromEntries(dnaOf), plans: planRows.map((r) => ({ case: r.case, ...(r.scripts as object) })), understanding, pictureAssets }, null, 1));
  console.log(`\nwrote ${join(OUT_DIR, `${label}.json`)}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    // routes/memory opens a database pool when imported; close it so the script can exit
    const { sql } = await import("../../src/db/sql");
    await sql.end({ timeout: 2 }).catch(() => undefined);
  });

/**
 * The steps between the AI stages, for the phone apps: checking a plan, turning it into a
 * timeline, patching one, filling a template. The web runs the same functions in the browser
 * (src/shared is a copy of its files), so a cut made here is the cut the web would make.
 *
 * Only metadata goes in and out: ids, lengths, sizes. No AI, no credits, no database. The app
 * leaves thumbnails out and sends `url: ""` for its own files.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { normalizeTier, reviewByTier } from "../ai/models";
import { requireUser, type Env } from "../lib/auth";
import { bad, HttpError, str, toResponse } from "../lib/http";
import type { ChunkAnalysis, CreativeBrief, EditScript, OverlayClipInfo, PictureInfo, RevisePatch, UserPreferences, VideoUnderstanding } from "../shared/ai/contracts";
import { localBrief } from "../shared/ai/local-planner";
import { mergeChunks } from "../shared/ai/merge";
import { applyProductFixes, assembleCut, checkDraft, ensureOnMain, mainSources, productsToConfirm, projectContext, standInBrief, standInPlan, type ConfirmProduct } from "../shared/ai/pipeline-core";
import type { StyleDNA } from "../shared/ai/reference";
import { applyPatches, timelineContext } from "../shared/ai/revise";
import { validateScript } from "../shared/ai/compiler";
import { normalizeTemplateSpec, type TemplateSpec } from "../shared/ai/template-spec";
import { lemon8Project, openingProject, retitled, splitTakes, takeProject, type Line } from "../shared/clips/openings";
import { createProject } from "../shared/editor/ops";
import { DEFAULT_FILTER, DEFAULT_TRANSFORM, textPreset } from "../shared/editor/presets";
import { ASPECT_SIZES, type Clip, type MediaAsset, type Project, type Track } from "../shared/editor/types";
import { compileTemplate, emptySlots, fillSlot } from "../shared/templates/skeleton";

/* ---------------- reading what an app sent ---------------- */

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown, fallback: number) => (isNum(v) ? v : fallback);

/** the objects of a list: holes are skipped, a list no editor would make is refused */
function rows<T = Row>(v: unknown, ok: (x: Row) => boolean = () => true): T[] {
  const out = Array.isArray(v) ? v.filter((x): x is Row => isRow(x) && ok(x)) : [];
  if (out.length > 4000) throw new HttpError(413, "โปรเจกต์นี้มีชิ้นมากเกินไป");
  return out as T[];
}
const spans = (v: unknown) => rows<{ start: number; end: number }>(v, (x) => isNum(x.start) && isNum(x.end));
/** only the texts a cut reads as texts: a number or null there would stop it */
const texts = (x: Row, keys: string[]): Row => ({ ...x, ...Object.fromEntries(keys.filter((k) => x[k] != null && typeof x[k] !== "string").map((k) => [k, String(x[k])])) });

function assetOf(v: unknown, what = "ไฟล์"): MediaAsset {
  if (!isRow(v) || !str(v.id) || !["video", "image", "audio"].includes(v.kind as string) || (v.kind !== "image" && !(num(v.duration, 0) > 0))) throw bad(`ข้อมูล${what}ไม่ครบ ต้องมี id, kind และ duration`);
  return { ...v, name: str(v.name, 300), url: typeof v.url === "string" ? v.url : "", duration: num(v.duration, 0), source: v.source ?? "upload" } as MediaAsset;
}

const SOUNDING = { trimStart: 0, speed: 1, volume: 1, muted: false, fadeIn: 0, fadeOut: 0 };
const PICTURED = { transform: DEFAULT_TRANSFORM, filter: DEFAULT_FILTER, fit: "cover" };
/** what each kind of clip must carry; a project saved by an older app may lack some of it */
const CLIP_DEFAULTS: Record<Clip["type"], () => Row> = {
  video: () => ({ ...SOUNDING, ...PICTURED }),
  image: () => PICTURED,
  audio: () => SOUNDING,
  text: () => ({ text: "", role: "title", style: textPreset("title-tiktok").style, transform: DEFAULT_TRANSFORM }),
  sticker: () => ({ emoji: "", size: 160, transform: DEFAULT_TRANSFORM }),
  effect: () => ({ effect: "flash", intensity: 0.5 }),
};

function projectOf(v: unknown): Project {
  if (!isRow(v)) throw bad("ไม่พบโปรเจกต์ในคำขอ");
  const base = createProject();
  const clips = rows(v.clips);
  let tracks = rows<Track>(v.tracks, (t) => !!str(t.id) && !!str(t.kind));
  if (!tracks.some((t) => t.kind === "video")) {
    if (clips.length) throw bad("โปรเจกต์ไม่มีแทร็กวิดีโอหลัก");
    tracks = base.tracks;
  }
  const on = new Set(tracks.map((t) => t.id));
  return {
    ...base,
    ...v,
    aspectRatio: Object.hasOwn(ASPECT_SIZES, String(v.aspectRatio)) ? (v.aspectRatio as Project["aspectRatio"]) : base.aspectRatio,
    fps: num(v.fps, base.fps),
    tracks,
    assets: rows(v.assets, (a) => !!str(a.id)).map((a) => ({ ...a, name: str(a.name, 300), url: typeof a.url === "string" ? a.url : "", duration: num(a.duration, 0), source: a.source ?? "upload" })),
    clips: clips.map((c, i) => {
      const defaults = Object.hasOwn(CLIP_DEFAULTS, String(c.type)) ? CLIP_DEFAULTS[c.type as Clip["type"]]() : null;
      if (!defaults || !str(c.id) || !on.has(c.trackId as string) || !isNum(c.start) || !isNum(c.duration)) throw bad(`ชิ้นที่ ${i + 1} ในโปรเจกต์ไม่ครบ ต้องมี id, type, trackId, start และ duration`);
      const given = Object.fromEntries(Object.entries(c).filter(([, x]) => x !== null));
      return { ...given, ...Object.fromEntries(Object.entries(defaults).filter(([k]) => !(k in given))) } as unknown as Clip;
    }),
  } as Project;
}

function scriptOf(v: unknown): EditScript {
  if (!isRow(v) || !Array.isArray(v.segments)) throw bad("ไม่พบแผนตัดต่อในคำขอ");
  return {
    ...v,
    segments: rows(v.segments),
    cutTexts: rows(v.cutTexts, (x) => !!str(x.assetId) && isNum(x.start) && isNum(x.end)).map((x) => ({ ...x, text: str(x.text, 200) })),
    ops: rows(v.ops).map((op) => texts(op, ["tool", "timeRef", "assetId", "text", "preset", "color", "background", "imageQuery", "imagePrompt", "pictureId", "overlayId", "soundId", "why"])),
  } as unknown as EditScript;
}

const NOTES = ["transcript", "products", "existingText", "scenes", "silenceReview", "fillers", "retakes", "highlights", "claims"] as const;
const seen = (v: Row): Row => ({ ...v, summary: str(v.summary, 20_000), ...Object.fromEntries(NOTES.map((k) => [k, rows(v[k], (x) => isNum(x.start) && isNum(x.end))])) });

/** null when nothing was read from the footage */
function understandingOf(v: unknown): VideoUnderstanding | null {
  const out = rows(v, (x) => !!str(x.assetId)).map((x) => ({ ...seen(x), chunks: rows(x.chunks), signalSilences: spans(x.signalSilences) }));
  return out.length ? (out as unknown as VideoUnderstanding) : null;
}

/** a brief with every part a cut reads; what the AI did not send is guessed from the words */
const briefOf = (v: unknown, prompt: string): CreativeBrief => ({ ...localBrief(prompt), ...(isRow(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) : {}) });

const named = <T>(v: unknown) => rows<T>(v, (x) => !!str(x.id)).map((x) => ({ name: "", ...x }));

/* ---------------- routes ---------------- */

/** signed in, a JSON object in, JSON out; a problem in the body answers 400 */
const post = (run: (body: Row) => unknown) => async (c: Context<Env>) => {
  try {
    requireUser(c);
    const body: unknown = await c.req.json().catch(() => null);
    if (!isRow(body)) throw bad("อ่านคำขอไม่ได้ ส่งข้อมูลเป็น JSON");
    return c.json(run(body) as object);
  } catch (e) {
    return toResponse(e);
  }
};

export const edit = new Hono<Env>()
  .use("*", bodyLimit({ maxSize: 4_400_000, onError: (c) => c.json({ error: "โปรเจกต์ใหญ่เกินไป ส่งโดยไม่ใส่รูปย่อ" }, 413) }))

  // the analysed windows of each file → one reading of the footage, and the product names to confirm
  .post(
    "/understanding",
    post((b) => {
      const assets = rows(b.assets, (a) => !!str(a.assetId));
      if (!assets.length) throw bad("ไม่พบไฟล์วิดีโอในคำขอ");
      const merged = assets.map((a) =>
        mergeChunks(
          { assetId: str(a.assetId), assetName: str(a.assetName, 300), duration: num(a.duration, 0), signalSilences: spans(a.signalSilences) },
          rows(a.parts, (p) => isRow(p.win) && isNum(p.win.start) && isNum(p.win.end)).map((p) => ({
            win: p.win as { start: number; end: number },
            analysis: isRow(p.analysis) ? (seen(p.analysis) as unknown as ChunkAnalysis) : null,
          })),
        ),
      );
      const fixes = rows(b.productFixes, (f) => !!str(f.key)).map((f) => ({ key: str(f.key), brand: str(f.brand, 60), name: str(f.name, 100), at: num(f.at, 0) }) satisfies ConfirmProduct);
      const understanding = applyProductFixes(merged, fixes)!;
      return { understanding, products: productsToConfirm(understanding) };
    }),
  )

  .post(
    "/check",
    post((b) => {
      const checked = checkDraft(scriptOf(b.script), {
        project: projectOf(b.project),
        understanding: understandingOf(b.understanding),
        preferences: isRow(b.preferences) ? (b.preferences as unknown as UserPreferences) : null,
        brief: isRow(b.brief) ? briefOf(b.brief, "") : null,
        pictures: Array.isArray(b.pictures) ? named<{ id: string; userPrompt?: string }>(b.pictures) : undefined,
        overlays: Array.isArray(b.overlays) ? named<{ id: string; userPrompt?: string }>(b.overlays) : undefined,
      });
      return { ...checked, review: reviewByTier()[normalizeTier(b.tier)] === "always" || checked.findings.length > 0 };
    }),
  )

  .post(
    "/compile",
    post((b) => {
      const project = projectOf(b.project);
      const overlays = named<{ id: string; name: string; duration: number; info?: OverlayClipInfo }>(b.overlays);
      const prompt = str(b.prompt, 8000);
      const wanted = (Array.isArray(b.assetIds) ? b.assetIds : []).flatMap((x) => project.assets.filter((a) => a.id === x && a.kind === "video"));
      const sources = wanted.length ? wanted : mainSources(project, new Set(overlays.map((o) => o.id)));
      // as in the browser: the plan is cleaned when it arrives, and again once the user's media is in it
      const first = validateScript(scriptOf(b.script), project);
      const cut = assembleCut({
        project,
        sources,
        script: first.script,
        understanding: understandingOf(b.understanding),
        brief: briefOf(b.brief, prompt),
        style: isRow(b.style) ? (b.style as unknown as StyleDNA) : null,
        typed: prompt,
        heldCards: b.holdCards === true,
        pictures: named<{ id: string; name: string; info?: PictureInfo }>(b.pictures),
        overlays: overlays.map((o) => ({ ...o, duration: num(o.duration, project.assets.find((a) => a.id === o.id)?.duration ?? 0) })),
      });
      const errors = [...new Set([...first.errors, ...cut.errors])];
      if (!cut.stats) throw bad(`แผนตัดต่อไม่มีช่วงวิดีโอที่ใช้ได้: ${errors.join(", ")}`);
      return { project: cut.project, script: cut.script, stats: cut.stats, errors, warnings: cut.warnings, holdCards: cut.holdCards };
    }),
  )

  // the chat after a cut: what the AI is shown, and what it answered put on the timeline
  .post(
    "/timeline",
    post((b) => ({
      timeline: timelineContext(projectOf(b.project), { selection: (Array.isArray(b.selection) ? b.selection : []).filter((x): x is string => typeof x === "string"), playhead: num(b.playhead, 0) }),
    })),
  )
  .post("/apply", post((b) => applyPatches(projectOf(b.project), rows<RevisePatch>(b.patches, (p) => typeof p.op === "string"))))

  .post(
    "/context",
    post((b) => {
      const project = projectOf(b.project);
      const ids = Array.isArray(b.assetIds) ? b.assetIds : null;
      return { context: projectContext(project, ids ? ids.flatMap((x) => project.assets.filter((a) => a.id === x)) : mainSources(project, new Set())) };
    }),
  )

  // a cut without the AI, for when it is busy or the user has no credits left
  .post(
    "/local",
    post((b) => {
      const project = projectOf(b.project);
      const sources = mainSources(project, new Set());
      if (!sources.length) throw bad("ยังไม่มีวิดีโอในโปรเจกต์");
      const brief = standInBrief(briefOf(b.brief, str(b.prompt, 8000)));
      const signals = Object.fromEntries(Object.entries(isRow(b.signals) ? b.signals : {}).map(([k, s]) => [k, isRow(s) ? { ...s, silences: spans(s.silences) } : undefined]));
      return { brief, script: standInPlan(brief, ensureOnMain(project, sources), signals as Parameters<typeof standInPlan>[2]) };
    }),
  )

  .post(
    "/template",
    post((b) => {
      if (!isRow(b.spec)) throw bad("ไม่พบเทมเพลตในคำขอ");
      const spec = normalizeTemplateSpec({ ...b.spec, ...Object.fromEntries(["slots", "texts", "sfx", "stickers"].map((k) => [k, rows((b.spec as Row)[k])])) } as unknown as TemplateSpec);
      // the app draws the cards that stand in the empty slots; half size, as the web draws them
      const project = compileTemplate(spec, str(b.name, 200) || spec.title, (_i, _n, _label, _hint, aspect) => ({ url: "", width: ASPECT_SIZES[aspect].w / 2, height: ASPECT_SIZES[aspect].h / 2 }));
      return {
        project,
        slots: emptySlots(project).map((clip) => ({ clipId: clip.id, ...project.assets.find((a) => "assetId" in clip && a.id === clip.assetId)!.slot!, duration: clip.duration })),
      };
    }),
  )
  .post(
    "/template/fill",
    post((b) => {
      let project = projectOf(b.project);
      for (const f of rows(b.fills)) {
        const clip = project.clips.find((c) => c.id === f.clipId);
        if (clip?.type !== "image" && clip?.type !== "video") throw bad("ไม่พบช่องที่จะใส่คลิป");
        const asset = assetOf(f.asset, "คลิป");
        if (asset.kind === "audio") throw bad("ใช้ได้เฉพาะวิดีโอหรือรูปภาพ");
        if (asset.kind === "video") project = fillSlot(project, clip.id, asset);
        else project = { ...project, assets: [...project.assets.filter((a) => a.id !== asset.id), asset], clips: project.clips.map((c) => (c.id === clip.id && c.type === "image" ? { ...c, assetId: asset.id, name: asset.name } : c)) };
      }
      return { project };
    }),
  )

  // new openings for a finished clip: its own best line first, or (to <= from) only a new text
  .post(
    "/openings",
    post((b) => {
      const picks = rows(b.picks).slice(0, 10);
      if (!picks.length) throw bad("เลือกช่วงเปิดอย่างน้อย 1 แบบ");
      const project = isRow(b.project) ? projectOf(b.project) : null;
      return {
        projects: picks.map((x) => {
          const o = { headline: str(x.headline, 200), from: num(x.from, 0), to: num(x.to, 0), name: str(x.name, 200) };
          return o.to <= o.from && project ? retitled(project, o.headline, o.name) : openingProject(assetOf(b.clip, "คลิป"), o);
        }),
      };
    }),
  )

  // openings filmed for a clip: found in one file by its pauses, or given as `ranges`
  .post(
    "/takes",
    post((b) => {
      const take = assetOf(b.take, "เทคเปิด");
      const body = assetOf(b.body, "คลิป");
      const bodyFrom = Math.max(0, num(b.bodyFrom, 0));
      if (bodyFrom > body.duration - 2) throw bad("เนื้อคลิปต้องเหลืออย่างน้อย 2 วินาที");
      const given = rows<{ from: number; to: number }>(b.ranges, (r) => isNum(r.from) && isNum(r.to)).slice(0, 10);
      if (given.some((r) => r.to - r.from < 0.5 || r.from < 0 || r.to > take.duration + 0.1)) throw bad("ช่วงของเทคเปิดไม่ถูกต้อง ตรวจเวลาเริ่มและจบอีกครั้ง");
      const ranges = given.length ? given.map((r) => ({ from: r.from, to: r.to })) : splitTakes(take.duration, spans(b.silences));
      const lines = rows<Line>(b.lines, (l) => isNum(l.from) && isNum(l.to) && !!str(l.text));
      const headlines = Array.isArray(b.headlines) ? b.headlines : [];
      const name = str(b.name, 200);
      return { ranges, projects: ranges.map((r, i) => takeProject({ take, ...r, lines, headline: str(headlines[i], 200), body, bodyFrom, name: `${name} เทคเปิด ${i + 1}`.trim() })) };
    }),
  )

  .post("/lemon8", post((b) => ({ project: lemon8Project(isRow(b.project) ? { project: projectOf(b.project) } : { clip: assetOf(b.clip, "คลิป") }, str(b.name, 200)) })));

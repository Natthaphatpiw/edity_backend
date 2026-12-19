/**
 * The steps of an AI cut that only compute: no store, no DOM, no network. The browser runs them
 * from pipeline-client.ts, the API from /v1/edit/* (for the phone apps), so both get the same cut.
 */
import type { CompileStats, ConfirmProduct, CreativeBrief, EditScript, OverlayClipInfo, PictureInfo, UserPreferences, VideoUnderstanding } from "./contracts";
import type { MediaAsset, Project } from "../editor/types";
import { mainTrack, projectDuration } from "../editor/ops";
import { compact } from "./merge";
import { compileScript, validateScript } from "./compiler";
import { surfaceFor } from "./catalog";
import { localPlan } from "./local-planner";
import { checkPlan } from "./plan-check";
import { settleUserOverlays, settleUserPictures } from "./settle";
import { holdWish } from "./cards";
import type { StyleDNA } from "./reference";

/* ---------------- product names ---------------- */

export type { ConfirmProduct };

const productKey = (brand: string, name: string) => `${brand}|${name}`.toLowerCase().replace(/\s+/g, " ").trim();

/** the products the reader named, once each, in the order they come up */
export function productsToConfirm(u: VideoUnderstanding | null): ConfirmProduct[] {
  const out = new Map<string, ConfirmProduct>();
  for (const a of u ?? [])
    for (const p of a.products ?? []) {
      const brand = (p.brand ?? "").trim(),
        name = (p.name ?? "").trim();
      if (!brand && !name) continue;
      const key = productKey(brand, name);
      if (!out.has(key)) out.set(key, { key, brand, name, at: p.start });
    }
  return [...out.values()].slice(0, 12);
}

/** writes the creator's corrections back into what the reader saw, so every later stage uses them */
export function applyProductFixes(u: VideoUnderstanding | null, fixes: ConfirmProduct[] | undefined): VideoUnderstanding | null {
  if (!u || !fixes?.length) return u;
  const byKey = new Map(fixes.map((f) => [f.key, f]));
  return u.map((a) => ({
    ...a,
    products: (a.products ?? []).map((p) => {
      const f = byKey.get(productKey(p.brand ?? "", p.name ?? ""));
      return f ? { ...p, brand: f.brand.trim().slice(0, 60), name: f.name.trim().slice(0, 100) } : p;
    }),
  }));
}

/* ---------------- footage ---------------- */

/** The videos an AI cut works on: those on the main track, in order, else every uploaded one that is not an extra clip. */
export function mainSources(p: Project, extraClips: Set<string>): MediaAsset[] {
  const main = mainTrack(p);
  const onMain = [
    ...new Set(
      p.clips
        .filter((c) => c.trackId === main.id && c.type === "video")
        .sort((a, b) => a.start - b.start)
        .map((c) => (c as { assetId: string }).assetId),
    ),
  ];
  const assets = onMain.map((id) => p.assets.find((a) => a.id === id)).filter((a): a is MediaAsset => !!a && a.kind === "video");
  return assets.length ? assets : p.assets.filter((a) => a.kind === "video" && a.source === "upload" && !extraClips.has(a.id));
}

/** Make sure every source video is on the main track once (the AI rebuilds from sources). */
export function ensureOnMain(p: Project, assets: MediaAsset[]): Project {
  const main = mainTrack(p);
  if (p.clips.some((c) => c.trackId === main.id)) return p;
  let t = 0;
  const clips = assets.map((a) => {
    const c = {
      id: `clp_src_${a.id}`,
      type: "video" as const,
      trackId: main.id,
      assetId: a.id,
      start: t,
      duration: a.duration,
      trimStart: 0,
      speed: 1,
      volume: 1,
      muted: false,
      fadeIn: 0,
      fadeOut: 0,
    };
    t += a.duration;
    return c;
  });
  return {
    ...p,
    clips: [...p.clips, ...(clips as unknown as Project["clips"])],
  };
}

/** the project as the planner reads it */
export function projectContext(p: Project, assets: MediaAsset[]) {
  const main = mainTrack(p);
  return compact({
    aspectRatio: p.aspectRatio,
    currentDuration: projectDuration(p),
    sourceVideos: assets.map((a) => ({
      assetId: a.id,
      name: a.name,
      duration: a.duration,
      width: a.width,
      height: a.height,
      hasAudio: a.hasAudio,
    })),
    currentMainTrack: p.clips
      .filter((c) => c.trackId === main.id && c.type === "video")
      .sort((a, b) => a.start - b.start)
      .map((c) => {
        const v = c as { assetId: string; trimStart: number; speed: number };
        return {
          assetId: v.assetId,
          from: v.trimStart,
          to: v.trimStart + c.duration * v.speed,
          timelineStart: c.start,
        };
      }),
    otherClips: p.clips
      .filter((c) => c.trackId !== main.id && !c.aiNote)
      .map((c) => ({
        type: c.type,
        start: c.start,
        duration: c.duration,
        text: c.type === "text" ? c.text : undefined,
      })),
  });
}

/* ---------------- stand-ins for an AI stage that failed ---------------- */

export function standInBrief(brief: CreativeBrief): CreativeBrief {
  return { ...brief, refinedPrompt: brief.refinedPrompt.replace("(โหมดจำลอง)", "(ระบบสำรอง)") };
}

/** a cut without the AI: silences out, a title, music. `onMain` has the footage on its main track. */
export function standInPlan(brief: CreativeBrief, onMain: Project, signals: Parameters<typeof localPlan>[2]): EditScript {
  const plan = localPlan(brief, onMain, signals);
  return { ...plan, summary: plan.summary.replace("(โหมดจำลอง) ", ""), review: { issues: [], fixes: [], warnings: [] } };
}

/* ---------------- checking a plan ---------------- */

type Given = { id: string; userPrompt?: string };
const ids = (xs: Given[] | undefined) => xs?.map((x) => x.id);
const asked = (xs: Given[] | undefined) => xs?.filter((x) => !!x.userPrompt?.trim()).map((x) => x.id);

/** what the editor cannot run in a plan, and what a reviewer should look at */
export function checkDraft(
  draft: EditScript,
  o: { project: Project; understanding: VideoUnderstanding | null; preferences?: UserPreferences | null; brief?: CreativeBrief | null; pictures?: Given[]; overlays?: Given[] },
) {
  const { script, errors } = validateScript(draft, o.project);
  const { findings, warnings } = checkPlan(draft, {
    understanding: o.understanding,
    preferences: o.preferences,
    brief: o.brief,
    errors,
    pictureIds: ids(o.pictures),
    promptedPictureIds: asked(o.pictures),
    overlayIds: ids(o.overlays),
    promptedOverlayIds: asked(o.overlays),
  });
  return { script, errors, findings, warnings };
}

/* ---------------- plan → timeline ---------------- */

export interface CutInput {
  /** what is in the editor now */
  project: Project;
  /** the footage, put on the main track when that is empty */
  sources: MediaAsset[];
  script: EditScript;
  understanding: VideoUnderstanding | null;
  /** platform and selling surface decide the safe areas */
  brief: CreativeBrief;
  style?: StyleDNA | null;
  /** everything the user typed about this cut, for the few wishes the compiler itself respects */
  typed: string;
  /** the product name stayed up in the cut before this one */
  heldCards?: boolean;
  /** the user's own pictures and extra clips, with what was read from them */
  pictures: { id: string; name: string; info?: PictureInfo }[];
  overlays: { id: string; name: string; duration: number; info?: OverlayClipInfo }[];
}

export interface Cut {
  project: Project;
  /** what was really compiled; with no usable segment `project` is the input */
  script: EditScript;
  stats: CompileStats | null;
  errors: string[];
  warnings: string[];
  holdCards: boolean;
}

export function assembleCut(o: CutInput): Cut {
  // the user's own pictures and extra clips: each one placed cleanly, or explained
  let script = settleUserPictures(o.script, o.pictures, o.understanding).script;
  script = settleUserOverlays(script, o.overlays, o.understanding).script;
  // a picture the user did not give is not placed: those are made in the image studio and attached
  if (script.ops.some((op) => op.tool === "image" && !op.pictureId)) script = { ...script, ops: script.ops.filter((op) => op.tool !== "image" || !!op.pictureId) };

  // what was read from each picture and clip stays on its asset: the next plan reads nothing again
  const pictureInfo = new Map(o.pictures.map((p) => [p.id, p.info]));
  const overlayInfo = new Map(o.overlays.map((p) => [p.id, p.info]));
  const current = ensureOnMain(o.project, o.sources);
  const base: Project = {
    ...current,
    assets: current.assets.map((a) => {
      const picture = a.picture ?? pictureInfo.get(a.id);
      const overlay = a.overlay ?? overlayInfo.get(a.id);
      return { ...a, ...(picture ? { picture } : {}), ...(overlay ? { overlay } : {}) };
    }),
  };

  const v = validateScript(script, base);
  const holdCards = holdWish(o.typed) ?? !!o.heldCards;
  if (!v.script.segments.length) return { project: o.project, script: v.script, stats: null, errors: v.errors, warnings: v.warnings, holdCards };
  const out = compileScript(base, v.script, o.understanding, o.style, { platform: o.brief.platform, surface: surfaceFor(o.brief), holdCards });
  if (out.textsLeft.length)
    v.script.summary = `${v.script.summary ?? ""} ข้อความ ${out.textsLeft.map((t) => `“${t}”`).join(" ")} ที่ติดมากับคลิปยังเห็นอยู่ เพราะตัดออกแล้วจะเสียคำพูดหรือเนื้อคลิปส่วนใหญ่`.trim();
  return { project: out.project, script: v.script, stats: out.stats, errors: v.errors, warnings: [...v.warnings, ...out.warnings], holdCards };
}

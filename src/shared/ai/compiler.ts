/**
 * Deterministic half of the AI system:
 *   validateScript()  — checks/normalizes an EditScript, returns errors for the LLM3 repair loop
 *   compileScript()   — applies it to the project through the same ops the UI uses
 * LLMs decide WHAT to do; this code guarantees it is executable and maps source
 * times onto the final timeline.
 */
import { IMAGE_FRAMES, LOOP_MOTIONS, MOVE_TECHNIQUES, OVERLAY_LAYOUTS, SPEED_CURVE_IDS, VOICE_IDS, type CompileStats, type EditScript, type OverlayLayout, type PictureLayout, type PlanOp, type PlanSegment, type TimedText, type VideoUnderstanding } from "./contracts";
import { FACE_BOX, LAYOUT_RULES, PICTURE_AREA, boxOf, layoutFor, placeCard, placeCenterPop, placePackshot, placePicture, secondsFor, shapeFor, type Busy, type Placement } from "./picture-layout";
import type { AnimationType, AspectRatio, AudioClip, Clip, ClipAnimation, ClipKeys, EffectKind, ImageFrame, LoopMotion, LoopMotionType, MediaAsset, Project, TextClip, TransitionType, VideoClip, VoiceKind } from "../editor/types";
import { ASPECT_SIZES } from "../editor/types";
import { addAsset, addClip, makeAudioClip, makeParallax, makeVideoClip, mainTrack, pruneTracks, uid } from "../editor/ops";
import { curveAverage, speedPreset } from "../editor/speed";
import { applyTechnique, type TechniqueId } from "../editor/techniques";
import { ANIMATION_LABELS, DEFAULT_FILTER, DEFAULT_TRANSFORM, EFFECT_LABELS, FILTER_PRESETS, MOTION_DEFAULTS, TEXT_PRESETS, TRANSITION_LABELS, presetIdOf } from "../editor/presets";
import { roleOfPreset, type StyleDNA } from "./reference";
import { FONT_META } from "../editor/font-meta";
import { findLibraryItem, resolveSfxId } from "../library/catalog";
import { libraryAssetFromItem } from "./library-asset";
import { isProductCard, settleCards } from "./cards";
import { clearCutTexts } from "./cut-text";
import { frameEntries, keepOnScreen, zoomCentre } from "./framing";
import { POSITIONS, SAFE_ZONE, captionYFor, safeAreaFor, safeBox, type SafeArea, type SafeSurface } from "./catalog";

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/**
 * A colour the renderer can draw, or undefined (the preset keeps its own then). Saved plans show
 * why: one review answer returned every colour of a plan as "FFFFFF", which a canvas ignores.
 */
const colourOf = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (/^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return s.startsWith("#") ? s : `#${s}`;
  return /^rgba?\(\s*[\d.]+%?(\s*,\s*[\d.]+%?){2,3}\s*\)$/i.test(s) ? s : undefined;
};
const isMotion = (v: unknown): v is LoopMotionType => typeof v === "string" && (LOOP_MOTIONS as readonly string[]).includes(v) && v !== "none";
const motionOf = (type: LoopMotionType, amount?: number): LoopMotion => ({ type, ...MOTION_DEFAULTS[type], ...(isNum(amount) ? { amount } : {}) });

/**
 * Strips decorative emoji spam from AI-generated video text while keeping the few the reference
 * clips really use: one thematic icon beside an item number ("01 : 💧"), a heart or star, and a
 * reaction such as "สีนู้ด = 💀💀" (the same reaction may repeat once). Accented letters (é, à, ç)
 * are normalised to single code points so they measure and draw as one glyph.
 * Expressive punctuation like !!!, ?!, >,<, .., *note*, #tag is preserved.
 */
const ALLOWED_SEMANTIC_EMOJI = new Set(["❤", "❤️", "♥", "🤍", "🩷", "💗", "⭐", "★", "✦", "🌟", "💧", "🌤", "🌤️", "💎", "✨", "🎄", "🎁", "🎂"]);
const REACTION_EMOJI = new Set(["💀", "😭", "🥹", "😳", "🤭", "😮‍💨", "🫠", "👀", "🔥"]);
const EMOJI_TOKEN_RE = /(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;
export function sanitizeVideoText(text: string): string {
  let kept: string | null = null;
  let count = 0;
  return text
    .normalize("NFC")
    .replace(EMOJI_TOKEN_RE, (m) => {
      const base = m.replace(/\uFE0F/g, "");
      const allowed = ALLOWED_SEMANTIC_EMOJI.has(m) || ALLOWED_SEMANTIC_EMOJI.has(base) || REACTION_EMOJI.has(m) || REACTION_EMOJI.has(base);
      if (!allowed) return "";
      // one icon per text; a reaction may sit twice in a row ("💀💀")
      if (count === 0 || (count === 1 && kept === base && REACTION_EMOJI.has(base))) {
        kept = base;
        count++;
        return m;
      }
      return "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^ +| +$/gm, "")
    .trim();
}

/** Normalized key for detecting duplicate overlapping titles/headers (e.g. same product name emitted twice). */
function normTextKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/^\d+\s*[.)-]?\s*/, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

export interface ValidationResult {
  script: EditScript;
  errors: string[];
  warnings: string[];
}

export function validateScript(input: EditScript, project: Project): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const s: EditScript = JSON.parse(JSON.stringify(input ?? {}));
  s.version = 1;
  if (!s.aspectRatio || !ASPECT_SIZES[s.aspectRatio as AspectRatio]) s.aspectRatio = project.aspectRatio;
  if (!FILTER_PRESETS[s.filterPreset]) {
    if (s.filterPreset) warnings.push(`ไม่รู้จักฟิลเตอร์ "${s.filterPreset}" ใช้ "none" แทน`);
    s.filterPreset = "none";
  }
  s.sourceVolume = isNum(s.sourceVolume) ? clamp(s.sourceVolume, 0, 2) : 1;

  const segs: PlanSegment[] = [];
  (s.segments ?? []).forEach((g, i) => {
    const a = assets.get(g.assetId);
    if (!a || a.kind !== "video") {
      errors.push(`segments[${i}]: assetId "${g.assetId}" ไม่ใช่วิดีโอในโปรเจกต์`);
      return;
    }
    if (!isNum(g.from) || !isNum(g.to)) {
      errors.push(`segments[${i}]: from/to ต้องเป็นตัวเลข`);
      return;
    }
    const from = clamp(g.from, 0, a.duration);
    const to = clamp(g.to, 0, a.duration);
    if (to - from < 0.15) {
      errors.push(`segments[${i}]: ช่วง ${g.from}–${g.to} สั้นเกินไปหรือกลับด้าน (ไฟล์ยาว ${a.duration.toFixed(2)}s)`);
      return;
    }
    if (g.to > a.duration + 0.5) warnings.push(`segments[${i}] เกินความยาวไฟล์ ปรับเป็น ${to.toFixed(2)}s`);
    let transition = g.transition || "none";
    if (!TRANSITION_LABELS[transition]) {
      warnings.push(`ไม่รู้จักทรานสิชัน "${transition}"`);
      transition = "none";
    }
    const seg: PlanSegment = { assetId: g.assetId, from, to, speed: isNum(g.speed) ? clamp(g.speed, 0.5, 3) : 1, transition, why: g.why ?? "" };
    // speed that changes inside the segment: the segment's own speed becomes the average of the curve
    const curve = g.speedCurve && g.speedCurve !== "none" ? speedPreset(g.speedCurve) : undefined;
    if (g.speedCurve && g.speedCurve !== "none" && !(curve && (SPEED_CURVE_IDS as readonly string[]).includes(g.speedCurve))) warnings.push(`segments[${i}]: ไม่รู้จักเส้นโค้งความเร็ว "${g.speedCurve}"`);
    else if (curve && to - from < 1.2) warnings.push(`segments[${i}]: ช่วงสั้นเกินไปสำหรับเส้นโค้งความเร็ว จึงเล่นความเร็วปกติ`);
    else if (curve) {
      seg.speedCurve = curve.id;
      seg.speed = clamp(curveAverage({ points: curve.points }), 0.1, 10);
    }
    if (g.reverse === true) seg.reverse = true;
    if (isNum(g.stabilize) && g.stabilize >= 1) seg.stabilize = clamp(Math.round(g.stabilize), 1, 3);
    segs.push(seg);
  });
  if (segs.length === 0) errors.push("ต้องมี segments อย่างน้อย 1 ช่วง");
  s.segments = segs;
  if (s.voice !== undefined && !(VOICE_IDS as readonly string[]).includes(s.voice)) {
    if (s.voice && s.voice !== "none") warnings.push(`ไม่รู้จักเสียง "${s.voice}" ใช้เสียงจริง`);
    s.voice = undefined;
  }

  const ops: PlanOp[] = [];
  (s.ops ?? []).forEach((op, i) => {
    const where = `ops[${i}] (${op.tool})`;
    if (!["text", "captions", "sfx", "music", "zoom", "sticker", "effect", "image", "overlay", "move"].includes(op.tool)) {
      errors.push(`${where}: ไม่รู้จักเครื่องมือ`);
      return;
    }
    if (!["source", "timeline", "end"].includes(op.timeRef)) op.timeRef = "timeline";
    if (op.timeRef === "source" && !assets.has(op.assetId)) {
      errors.push(`${where}: timeRef=source แต่ assetId "${op.assetId}" ไม่มีในโปรเจกต์`);
      return;
    }
    if (!isNum(op.start)) {
      errors.push(`${where}: start ต้องเป็นตัวเลข`);
      return;
    }
    if (!isNum(op.end)) op.end = op.start + 2;
    if (op.timeRef !== "end" && op.end < op.start) [op.start, op.end] = [op.end, op.start];
    if ((op.tool === "sfx" || op.tool === "music") && !findLibraryItem(op.soundId ?? "")) {
      errors.push(`${where}: ไม่มีเสียง "${op.soundId}" ในคลัง`);
      return;
    }
    if (op.tool === "sfx" && findLibraryItem(op.soundId!)?.kind !== "sfx") {
      errors.push(`${where}: "${op.soundId}" ไม่ใช่ SFX`);
      return;
    }
    if (op.tool === "music" && findLibraryItem(op.soundId!)?.kind !== "music") {
      errors.push(`${where}: "${op.soundId}" ไม่ใช่เพลง`);
      return;
    }
    if (op.tool === "text" && !op.text?.trim()) {
      errors.push(`${where}: ไม่มีข้อความ`);
      return;
    }
    if (op.tool === "text" || op.tool === "captions") {
      // a line break the model typed out as the two characters \n (seen in a saved plan) is a line break
      if (typeof op.text === "string") op.text = op.text.replace(/\\n/g, "\n").replace(/\r/g, "");
      if (op.color !== undefined) op.color = colourOf(op.color);
      if (op.background !== undefined && op.background !== "none") op.background = colourOf(op.background);
    }
    if ((op.tool === "text" || op.tool === "captions") && op.preset && !TEXT_PRESETS[op.preset]) {
      // a retired id (older plans, templates, style reads) maps to the preset that replaced it
      const next = presetIdOf(op.preset);
      if (!next) warnings.push(`${where}: ไม่รู้จักพรีเซ็ต "${op.preset}" ใช้ค่าเริ่มต้นแทน`);
      op.preset = next;
    }
    if (op.font && !(op.font in FONT_META)) op.font = undefined;
    if (op.animationIn && !ANIMATION_LABELS[op.animationIn]) op.animationIn = undefined;
    if (op.animationOut && !ANIMATION_LABELS[op.animationOut]) op.animationOut = undefined;
    if (op.tool === "effect" && !EFFECT_LABELS[op.effect ?? ""]) {
      errors.push(`${where}: ไม่รู้จักเอฟเฟกต์ "${op.effect}"`);
      return;
    }
    if (op.tool === "move" && !(MOVE_TECHNIQUES as readonly string[]).includes(op.technique ?? "")) {
      warnings.push(`${where}: ไม่รู้จักเทคนิค "${op.technique ?? ""}" ข้ามไป`);
      return;
    }
    if (op.tool === "sticker" && !op.emoji) {
      errors.push(`${where}: ไม่มี emoji`);
      return;
    }
    if (op.tool === "image" && op.pictureId) {
      // one of the user's own pictures: it is in the project already, nothing to find or draw
      const own = project.assets.find((a) => a.id === op.pictureId && a.kind === "image");
      if (!own) {
        warnings.push(`${where}: ไม่มีรูป "${op.pictureId}" ในรูปที่ผู้ใช้ให้มา ข้ามไป`);
        return;
      }
      op.imageAssetId = own.id;
      op.layout = layoutFor(op.layout, own.picture);
    }
    if (op.tool === "image" && !op.imageQuery?.trim() && !op.imagePrompt?.trim() && !op.imageAssetId) {
      errors.push(`${where}: ภาพประกอบต้องมี imageQuery หรือ imagePrompt`);
      return;
    }
    if (op.tool === "overlay") {
      const ov = op.overlayId ? project.assets.find((a) => a.id === op.overlayId && a.kind === "video") : undefined;
      if (!ov) {
        warnings.push(`${where}: ไม่มีคลิปรอง "${op.overlayId ?? ""}" ในโปรเจกต์ ข้ามไป`);
        return;
      }
      if (!op.overlayMode || !(OVERLAY_LAYOUTS as readonly string[]).includes(op.overlayMode)) op.overlayMode = "pip";
    }
    if (op.motion && !(LOOP_MOTIONS as readonly string[]).includes(op.motion)) op.motion = undefined;
    if (op.frame && !(IMAGE_FRAMES as readonly string[]).includes(op.frame)) op.frame = undefined;
    ops.push(op);
  });
  s.ops = ops;
  return { script: s, errors, warnings };
}

/* ------------------------------------------------------------------ */

export interface MapEntry {
  assetId: string;
  from: number;
  to: number;
  tlStart: number;
  speed: number;
  clipId: string;
}

function mapper(entries: MapEntry[]) {
  /** all timeline times where source time s of asset appears */
  const all = (assetId: string, s: number) =>
    entries.filter((e) => e.assetId === assetId && s >= e.from - 1e-6 && s < e.to).map((e) => e.tlStart + (s - e.from) / e.speed);

  /** maps a source range to timeline ranges (one per occurrence), clipping cut parts */
  const range = (assetId: string, s: number, e: number) => {
    const out: { start: number; end: number }[] = [];
    for (const m of entries) {
      if (m.assetId !== assetId) continue;
      const a = Math.max(s, m.from),
        b = Math.min(e, m.to);
      if (b - a > 0.05) out.push({ start: m.tlStart + (a - m.from) / m.speed, end: m.tlStart + (b - m.from) / m.speed });
    }
    // merge adjacent pieces (a sentence split by a small cut stays one caption)
    out.sort((x, y) => x.start - y.start);
    const merged: { start: number; end: number }[] = [];
    for (const r of out) {
      const last = merged[merged.length - 1];
      if (last && r.start - last.end < 0.05) last.end = Math.max(last.end, r.end);
      else merged.push({ ...r });
    }
    return merged;
  };
  return { all, range };
}

let seg: Intl.Segmenter | null = null;
/** Splits a Thai sentence into balanced caption chunks of <= maxChars, on word boundaries without tiny orphan tails. */
export function chunkCaption(text: string, maxChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  seg ??= new Intl.Segmenter("th", { granularity: "word" });
  const words = Array.from(seg.segment(clean), (x) => x.segment);
  const groups: string[][] = [];
  let cur: string[] = [];
  let curLen = 0;
  for (const w of words) {
    if (cur.length && curLen + w.length > maxChars) {
      groups.push(cur);
      cur = [w.trimStart()];
      curLen = cur[0].length;
    } else {
      cur.push(w);
      curLen += w.length;
    }
  }
  if (cur.length) groups.push(cur);
  // Prevent tiny 1–4 char orphan tail chunks (e.g. "รัก" split off from "น่ารัก")
  if (groups.length >= 2) {
    const last = groups[groups.length - 1];
    const prev = groups[groups.length - 2];
    const lastStr = last.join("").trim();
    if (lastStr.length <= 4) {
      const merged = [...prev, ...last];
      if (merged.join("").trim().length <= maxChars + 3) {
        groups.splice(groups.length - 2, 2, merged);
      } else {
        const half = Math.ceil(merged.join("").trim().length / 2);
        const a: string[] = [];
        let len = 0;
        let idx = 0;
        while (idx < merged.length && (a.length === 0 || len + merged[idx].length <= half + 2)) {
          a.push(merged[idx]);
          len += merged[idx].length;
          idx++;
        }
        const b = merged.slice(idx);
        if (a.join("").trim() && b.join("").trim().length > lastStr.length) {
          groups.splice(groups.length - 2, 2, a, b);
        }
      }
    }
  }
  return groups.map((g) => g.join("").trim()).filter(Boolean);
}

function placeY(op: PlanOp, fallback: number) {
  if (op.position === "custom" && isNum(op.y)) return clamp(op.y / 100, SAFE_ZONE.yMin, SAFE_ZONE.yMax);
  if (op.position && op.position !== "custom") return POSITIONS[op.position];
  return fallback;
}
function placeX(op: PlanOp) {
  return op.position === "custom" && isNum(op.x) ? clamp(op.x / 100, SAFE_ZONE.xMin, SAFE_ZONE.xMax) : 0.5;
}

export type { CompileStats };

/**
 * Gently snaps segment edges to nearby silence OR transcript sentence boundaries so speech is
 * NEVER sliced mid-syllable or mid-word (even when background music masks signal silences).
 */
function snapSegmentsToSilences(segments: PlanSegment[], understanding: VideoUnderstanding | null): PlanSegment[] {
  if (!understanding?.length) return segments;
  const byAsset = new Map(understanding.map((u) => [u.assetId, u]));
  const PAD = 0.06;
  const SIL_TOL = 0.22;
  const LINE_TOL = 0.42;
  return segments.map((g, idx) => {
    const u = byAsset.get(g.assetId);
    if (!u) return g;
    const sils = u.signalSilences ?? [];
    const lines = u.transcript ?? [];
    let { from, to } = g;
    let snappedFrom = false;
    let snappedTo = false;
    // 1) Snap into detected silence gaps when close
    for (const s of sils) {
      if (Math.abs(from - s.end) <= SIL_TOL && from > s.start) {
        from = Math.max(s.start, s.end - PAD);
        snappedFrom = true;
        break;
      }
    }
    for (const s of sils) {
      if (Math.abs(to - s.start) <= SIL_TOL && to < s.end) {
        to = Math.min(s.end, s.start + PAD);
        snappedTo = true;
        break;
      }
    }
    // 2) Protect spoken sentences: if an edge cuts inside a transcript line, expand slightly to its boundary
    // a neighbour only limits this piece when it comes next in the footage too (a cold open is taken from later on)
    const prev = segments[idx - 1];
    const next = segments[idx + 1];
    const minFrom = prev && prev.assetId === g.assetId && prev.to <= g.from + 0.05 ? Math.max(0, prev.to) : 0;
    const maxTo = next && next.assetId === g.assetId && next.from >= g.to - 0.05 ? Math.min(u.duration, next.from) : u.duration;
    if (!snappedFrom) {
      const hit = lines.find((l) => from > l.start + 0.08 && from < l.end - 0.12 && from - l.start <= LINE_TOL);
      if (hit) from = Math.max(minFrom, hit.start - PAD);
    }
    if (!snappedTo) {
      const hit = lines.find((l) => to > l.start + 0.12 && to < l.end - 0.08 && l.end - to <= LINE_TOL);
      if (hit) to = Math.min(maxTo, hit.end + PAD);
    }
    return to - from >= 0.2 ? { ...g, from, to } : g;
  });
}

export function compileScript(
  base: Project,
  script: EditScript,
  understanding: VideoUnderstanding | null,
  style?: StyleDNA | null,
  where?: {
    platform?: string;
    surface?: SafeSurface;
    /** the user asked for the product name to stay up the whole time */
    holdCards?: boolean;
  },
): { project: Project; stats: CompileStats; warnings: string[]; textsLeft: string[] } {
  const warnings: string[] = [];
  let p: Project = { ...base, aspectRatio: script.aspectRatio };
  const main = mainTrack(p);
  const usedAssets = new Set(script.segments.map((g) => g.assetId));
  const originalDuration = [...usedAssets].reduce((s, id) => s + (p.assets.find((a) => a.id === id)?.duration ?? 0), 0);

  // remove previous AI output + current main track (AI rebuilds the cut)
  p = { ...p, clips: p.clips.filter((c) => !c.aiNote && c.trackId !== main.id) };

  // ---- main track ----
  const filter = { ...DEFAULT_FILTER, preset: script.filterPreset, ...(FILTER_PRESETS[script.filterPreset]?.values ?? {}) };
  const entries: MapEntry[] = [];
  let t = 0;
  const mainClips: VideoClip[] = [];
  const cut = clearCutTexts(script, snapSegmentsToSilences(script.segments, understanding), understanding);
  for (const g of cut.segments) {
    const asset = p.assets.find((a) => a.id === g.assetId)!;
    const c = makeVideoClip(asset, t, g.from, g.to) as VideoClip;
    c.trackId = main.id;
    c.speed = g.speed;
    c.duration = (g.to - g.from) / g.speed;
    c.volume = script.sourceVolume;
    c.filter = { ...filter };
    c.aiNote = g.why || "ช่วงที่ AI เลือกเก็บไว้";
    const curve = g.speedCurve ? speedPreset(g.speedCurve) : undefined;
    if (curve) c.speedCurve = { preset: curve.id, points: curve.points.map((pt) => [pt[0], pt[1]] as [number, number]) };
    const todo = { ...(g.reverse ? { reverse: true } : {}), ...(g.stabilize ? { stabilize: g.stabilize } : {}), ...(script.voice ? { voice: script.voice as VoiceKind } : {}) };
    if (Object.keys(todo).length) c.todo = todo;
    if (g.transition !== "none") c.transition = { type: g.transition as TransitionType, duration: Math.min(TRANSITION_SECONDS[g.transition] ?? 0.35, c.duration / 2) };
    entries.push({ assetId: g.assetId, from: g.from, to: g.to, tlStart: t, speed: g.speed, clipId: c.id });
    mainClips.push(c);
    t += c.duration;
  }
  const total = t;

  // slide the window on footage wider than the frame so what is held out to one side is not cut off
  const size = ASPECT_SIZES[script.aspectRatio];
  const frameAspect = size.w / size.h;
  const aspectOf = (id: string) => {
    const a = p.assets.find((x) => x.id === id);
    return a?.width && a.height ? a.width / a.height : null;
  };
  const framings = frameEntries(entries, aspectOf, frameAspect, understanding);
  framings.forEach((f, i) => {
    if (!f) return;
    mainClips[i].transform = { ...mainClips[i].transform, x: f.x };
    if (f.keys) mainClips[i].keys = { x: f.keys };
  });
  p = { ...p, clips: [...p.clips, ...mainClips] };
  const stats: CompileStats = {
    originalDuration,
    finalDuration: total,
    segments: mainClips.length,
    captions: 0,
    texts: 0,
    sfx: 0,
    music: 0,
    zooms: 0,
    stickers: 0,
    effects: 0,
    images: 0,
    overlays: 0,
  };
  const safe = safeAreaFor(where?.platform, where?.surface, script.aspectRatio);
  const closeups = closeupSpans(entries, total, understanding);
  const map = mapper(entries);
  const ops = settleCards(cut.ops, {
    toTimeline: (op) => opSpans(op, map, total).at(-1) ?? null,
    closeups,
    cuts: entries.map((e) => e.tlStart),
    hold: where?.holdCards,
  });
  const keepAt = (at: number) => keepOnScreen(at, entries, framings, aspectOf, frameAspect, understanding);
  p = applyOps(p, ops, { entries, total, mainId: main.id, understanding, defaultAssetId: script.segments[0]?.assetId ?? "", style, safe, closeups, keepAt }, stats, warnings);
  return { project: pruneTracks(p), stats, warnings, textsLeft: cut.left };
}

/** where an op falls on the timeline: one span per time its moment plays */
function opSpans(op: PlanOp, map: ReturnType<typeof mapper>, total: number): { start: number; end: number }[] {
  if (op.timeRef === "timeline" || op.timeRef === "end") {
    const at = (v: number) => clamp(op.timeRef === "end" ? total - v : v, 0, total);
    const s = at(op.start),
      e = at(op.end);
    return e - s > 0.05 ? [{ start: s, end: e }] : [];
  }
  return map.range(op.assetId, op.start, Math.max(op.end, op.start + 0.1));
}

/**
 * Stretches where the product fills the picture, on the timeline. Footage that is mostly close-up
 * (hands only) counts as none: text has to live over it.
 */
function closeupSpans(entries: MapEntry[], total: number, understanding: VideoUnderstanding | null): { start: number; end: number }[] {
  const map = mapper(entries);
  const out = (understanding ?? [])
    .flatMap((u) => (u.scenes ?? []).filter((sc) => sc.shot === "product-closeup" || sc.shot === "demo").flatMap((sc) => map.range(u.assetId, sc.start, sc.end)))
    .filter((r) => r.end - r.start >= 0.9)
    .sort((a, b) => a.start - b.start);
  return out.reduce((s, r) => s + r.end - r.start, 0) > total * 0.5 ? [] : out;
}

export interface OpContext {
  entries: MapEntry[];
  total: number;
  mainId: string;
  understanding: VideoUnderstanding | null;
  defaultAssetId: string;
  /** the reference clip's style: fills in what an op leaves open (house style) */
  style?: StyleDNA | null;
  /** the platform's own buttons and captions: nothing the AI adds may sit under them */
  safe?: SafeArea;
  /** stretches where the product fills the picture: titles step down from it */
  closeups?: { start: number; end: number }[];
  /** what has to stay visible at a moment, in frame shares (a zoom must not push it out) */
  keepAt?: (t: number) => { a: number; b: number } | null;
}

/** accents for short notes, read off the reference clips (the pink one has a white edge there) */
const NOTE_PINK = { color: "#ff4d88", strokeColor: "#ffffff", strokeWidth: 4, highlightColor: "#ff4d88" };
const NOTE_YELLOW = "#ffe34d";
const STARRED = /^\*[^*]+\*$/;

const MARKS = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g; // Thai marks sit above or below a letter and take no width

/** how much of the frame a clip takes (fractions of width and height), or null when it is meant to fill it */
function footprint(c: Clip, p: Project, fa: number): { w: number; h: number } | null {
  if (c.type === "text") {
    const st = c.style;
    const px = st.size * (c.transform.scale || 1);
    const pad = st.background ? st.backgroundPadding * 2 : 0;
    let lines = 0,
      widest = 0;
    for (const l of c.text.split("\n")) {
      const w = (l.replace(MARKS, "").length * px * 0.56 + pad) / 1080;
      lines += Math.max(1, Math.ceil(w / Math.max(0.2, st.maxWidth)));
      widest = Math.max(widest, Math.min(st.maxWidth, w));
    }
    return { w: widest + 0.02, h: ((lines * px * st.lineHeight + pad) / 1080) * fa + 0.02 };
  }
  if (c.type === "sticker") {
    const w = (c.size * (c.transform.scale || 1)) / 1080;
    return { w, h: w * fa };
  }
  if (c.type === "image") {
    if (c.fit === "cover") return null;
    const a = p.assets.find((x) => x.id === c.assetId);
    const aspect = a?.width && a?.height ? a.width / a.height : 1;
    const w = Math.min(1, aspect / fa) * (c.transform.scale || 1);
    if (w >= 0.9) return null;
    return { w, h: (w * fa) / aspect };
  }
  return null;
}

/**
 * Moves what the AI just added out from under the platform's buttons, names and captions: the
 * top bar, the top-left widget, the right-hand button column and the caption and basket block.
 */
function keepInSafeArea(p: Project, area: SafeArea, added: Set<string>): Project {
  const fr = ASPECT_SIZES[p.aspectRatio];
  const fa = fr.w / fr.h;
  const b = safeBox(area);
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (!added.has(c.id) || !("transform" in c) || c.type === "video") return c;
      if (c.keys?.x?.length || c.keys?.y?.length) return c;
      const f = footprint(c, p, fa);
      if (!f) return c;
      let { x, y } = c.transform;
      if (f.h <= b.yMax - b.yMin) y = clamp(y, b.yMin + f.h / 2, b.yMax - f.h / 2);
      const right = y + f.h / 2 > b.rightFrom ? b.xMax : b.xMaxUpper;
      if (f.w <= right - b.xMin) x = clamp(x, b.xMin + f.w / 2, right - f.w / 2);
      // the floating widget in the top-left corner: drop below it
      if (b.corner && x - f.w / 2 < b.corner.x1 && y - f.h / 2 < b.corner.y1 && b.corner.y1 + 0.01 + f.h <= b.yMax) y = b.corner.y1 + 0.01 + f.h / 2;
      return x === c.transform.x && y === c.transform.y ? c : ({ ...c, transform: { ...c.transform, x, y } } as Clip);
    }),
  };
}

/** how long each transition runs when the plan asks for one: hard ones short, soft ones a little longer */
const TRANSITION_SECONDS: Record<string, number> = { flash: 0.25, shake: 0.3, whip: 0.3, zoom: 0.3, "zoom-out": 0.3, fade: 0.4, blur: 0.4, "dip-white": 0.4, "dip-black": 0.5 };

/** Adds tool ops (text/captions/sfx/music/zoom/sticker/effect) to a project whose main track is described by ctx.entries. */
export function applyOps(project: Project, ops: PlanOp[], ctx: OpContext, stats: CompileStats, warnings: string[]): Project {
  const before = new Set(project.clips.map((c) => c.id));
  const done = applyEachOp(project, ops, ctx, stats, warnings);
  const added = new Set(done.clips.filter((c) => !before.has(c.id)).map((c) => c.id));
  return keepInSafeArea(done, ctx.safe ?? safeAreaFor("tiktok", "shop", done.aspectRatio), added);
}

function applyEachOp(project: Project, ops: PlanOp[], ctx: OpContext, stats: CompileStats, warnings: string[]): Project {
  let p = project;
  const { entries, total, understanding } = ctx;
  const main = { id: ctx.mainId };
  const map = mapper(entries);

  const timeRange = (op: PlanOp) => opSpans(op, map, total);
  /** last (main-flow) occurrence for one-off overlays */
  const primary = (op: PlanOp) => {
    const r = timeRange(op);
    if (r.length === 0 && op.timeRef === "source") {
      // anchor was cut — snap to the nearest kept moment
      const occ = map.all(op.assetId, op.start);
      if (occ.length) return { start: occ[occ.length - 1], end: occ[occ.length - 1] + Math.max(0.5, op.end - op.start) };
      const after = entries.filter((e) => e.assetId === op.assetId && e.from >= op.start).sort((a, b) => a.from - b.from)[0];
      if (after) return { start: after.tlStart, end: after.tlStart + Math.max(0.5, op.end - op.start) };
      return null;
    }
    return r[r.length - 1] ?? null;
  };


  const hasCaptions = ops.some((o) => o.tool === "captions");
  type Box = { clipId?: string; start: number; end: number; x: number; y: number; preset?: string; textKey?: string; fixed?: boolean; fullWidth?: boolean; region?: "top" | "middle" | "bottom" };
  const placed: Box[] = [];
  // seed occupied boxes from any text already burned into the source footage
  for (const u of understanding ?? []) {
    for (const ex of u.existingText ?? []) {
      const y = ex.region === "top" ? POSITIONS.top : ex.region === "bottom" ? POSITIONS.bottom : POSITIONS.center;
      for (const r of map.range(u.assetId, ex.start, ex.end)) placed.push({ start: r.start, end: r.end, x: 0.5, y, fixed: true, fullWidth: true, region: ex.region });
    }
  }

  const overlapsTime = (aS: number, aE: number, bS: number, bE: number) => aS < bE - 0.04 && aE > bS + 0.04;

  const resolvePlacement = (start: number, end: number, wantedX: number, wantedY: number, presetId: string): { y: number; start: number; end: number } => {
    // 1) Never extend an overlay past an upcoming burned-in text box in the same vertical band
    let clampedEnd = end;
    for (const b of placed) {
      if (b.fixed && Math.abs(b.y - wantedY) < 0.115 && b.start > start + 0.3 && b.start < clampedEnd) {
        clampedEnd = Math.max(start + 0.35, b.start - 0.04);
      }
    }
    const isShortPop = presetId === "keyword-pop" || presetId === "verdict-yes" || presetId === "verdict-no";
    // 2) If a sequential kinetic keyword overlaps the tail of a previous kinetic keyword in the same region, trim the previous one cleanly
    if (isShortPop) {
      for (const b of placed) {
        if (!b.fixed && b.clipId && b.preset === presetId && overlapsTime(start, clampedEnd, b.start, b.end) && Math.abs(b.x - wantedX) < 0.34 && start > b.start + 0.25) {
          const cutTo = Math.max(b.start + 0.25, start - 0.03);
          b.end = cutTo;
          p = { ...p, clips: p.clips.map((c) => (c.id === b.clipId ? { ...c, duration: Math.max(0.2, cutTo - c.start) } : c)) };
        }
      }
    }
    // 2b) The same spot handed over with a short overlap: end the earlier one sooner instead of moving the new one away
    for (const b of placed) {
      if (b.fixed || !b.clipId || b.end <= start || b.end - start > 0.4 || start - b.start < 0.9) continue;
      if (Math.abs(b.y - wantedY) >= 0.115 || (!b.fullWidth && Math.abs(b.x - wantedX) >= 0.34)) continue;
      b.end = start - 0.03;
      p = { ...p, clips: p.clips.map((c) => (c.id === b.clipId ? { ...c, duration: Math.max(0.2, b.end - c.start) } : c)) };
    }
    // 3) True 2D collision check (left/right split badges at x=28 & x=70 don't collide with each other)
    // a corner tag is a small label at the frame edge: it stays where it was put and only meets what sits right on it
    const tiny = (id?: string) => id === "corner-tag";
    if (tiny(presetId)) return { y: wantedY, start, end: clampedEnd };
    const hits = (y: number) =>
      placed.some(
        (b) =>
          overlapsTime(start, clampedEnd, b.start, b.end) &&
          (tiny(b.preset)
            ? Math.abs(b.y - y) < 0.05 && Math.abs(b.x - wantedX) < 0.2
            : Math.abs(b.y - y) < 0.115 && (b.fullWidth || Math.abs(b.x - wantedX) < 0.34)),
      );
    if (!hits(wantedY)) return { y: wantedY, start, end: clampedEnd };
    // a note with its spot taken moves up a line first; everything else looks for room at the top
    const nearby = wantedY >= 0.6 && !hasCaptions ? [wantedY - 0.12] : [];
    const candidates = hasCaptions ? [POSITIONS.top, POSITIONS.upper, 0.21, 0.33, 0.57] : [...nearby, POSITIONS.top, POSITIONS.upper, 0.21, POSITIONS.lower];
    for (const cy of candidates) if (!hits(cy)) return { y: cy, start, end: clampedEnd };
    return { y: wantedY, start, end: clampedEnd };
  };

  /** Real Thai KOL editors keep text steady after entrance; never force cheesy float/sway/pulse idle loops by default. */
  const defaultMotion = (): LoopMotionType | null => null;
  /**
   * Entrances measured on the reference clips: most text simply cuts in or fades in a few frames;
   * only short emphasis words land with a small pop. Persistent corner tags just appear.
   */
  const defaultAnimIn = (presetId: string, role: TextClip["role"]): ClipAnimation | undefined => {
    if (presetId === "corner-tag") return undefined;
    if (presetId === "editorial-title" || presetId === "editorial-tag" || presetId === "kol-card") return { type: "fade", duration: 0.22 };
    if (presetId === "kol-note" || presetId === "kol-list") return { type: "fade", duration: 0.16 };
    if (presetId === "kol-aside" || presetId === "kol-hook-yellow" || presetId === "keyword-pop" || presetId === "verdict-yes" || presetId === "verdict-no") return { type: "pop", duration: 0.16 };
    if (presetId === "caption-punchy") return { type: "pop", duration: 0.12 };
    if (role === "caption") return undefined;
    return { type: "fade", duration: 0.2 };
  };

  // when most notes are wrapped in *…* the mark says nothing, and colouring them all is one more monotone
  const noteTexts = ops.filter((o) => o.tool === "text" && presetIdOf(o.preset) === "kol-note" && o.text);
  const starsAreAccents = noteTexts.filter((o) => STARRED.test(o.text!.trim())).length <= Math.max(1, noteTexts.length * 0.34);

  /** how many times each role has been placed (to alternate tilt like the reference) */
  const roleCount = new Map<string, number>();
  const textClip = (op: PlanOp, text: string, start: number, end: number, defPreset: string, defY: number, highlights?: string[]): Omit<TextClip, "trackId"> => {
    const presetId = presetIdOf(op.preset) ?? defPreset;
    const preset = TEXT_PRESETS[presetId];
    const style = { ...preset.style };
    // the reference clip's look for this kind of text, where the plan left it open
    const roleId = roleOfPreset(presetId);
    const rs = ctx.style?.textRoles?.find((r) => r.role === roleId);
    const nth = roleCount.get(roleId) ?? 0;
    roleCount.set(roleId, nth + 1);
    if (rs) {
      if (rs.font in FONT_META) style.font = rs.font;
      // styles saved before the reader's colours were cleaned up may still say "ffffff"
      const [rc, rh, rk, rb] = [colourOf(rs.color), colourOf(rs.highlightColor), colourOf(rs.strokeColor), colourOf(rs.background)];
      if (rc) style.color = rc;
      if (rh) style.highlightColor = rh;
      if (rk) style.strokeColor = rk;
      else if (rs.strokeColor === "none") style.strokeWidth = 0;
      if (rs.background === "none") style.background = null;
      else if (rb) style.background = rb;
      style.size = Math.round(style.size * ({ s: 0.8, m: 1, l: 1.2, xl: 1.45 }[rs.size] ?? 1));
      if (rs.letterSpacing === "wide") style.letterSpacing = Math.max(style.letterSpacing, 8);
      if (rs.letterSpacing === "tight") style.letterSpacing = Math.min(style.letterSpacing, 0);
      if (rs.underline) style.underline = true;
      if (isNum(rs.arc) && Math.abs(rs.arc) >= 3) style.arc = clamp(rs.arc, -120, 120);
    }
    // notes are coloured by how they are written, the way the reference clips do it: #tags pink, *asides* and (asides) yellow
    if (presetId === "kol-note" && !rs && !op.color) {
      if (/^#/.test(text)) Object.assign(style, NOTE_PINK);
      else if (/^\([^)]+\)$/.test(text) || (starsAreAccents && STARRED.test(text))) style.color = NOTE_YELLOW;
    }
    // the category line of a product card reads as its own layer
    const category = presetId === "kol-card" ? text.split("\n").find((l) => /^\*[^*]+\*$/.test(l.trim())) : undefined;
    if (op.font && op.font in FONT_META) style.font = op.font;
    if (isNum(op.size)) style.size = clamp(op.size, 20, 220);
    if (op.color) style.color = op.color;
    if (op.background) style.background = op.background === "none" ? null : op.background;
    if (typeof op.underline === "boolean") style.underline = op.underline;
    if (isNum(op.arc)) style.arc = Math.abs(op.arc) >= 3 ? clamp(op.arc, -120, 120) : undefined;
    // Smart side-edge alignment for 3-zone editorial top headers (e.g. Brand left x<=26, Model right x>=74)
    if (op.position === "custom" && isNum(op.x)) {
      if (op.x <= 26) style.align = "left";
      else if (op.x >= 74) style.align = "right";
    }
    // "none" is what the style reader answers when it could not see the entrance (measured: it says
    // so for most animated text), and the planner copies it. Treat it as "not chosen", so the text
    // gets the reference's entrance for that role, or the preset's own quiet fade.
    const opIn = op.animationIn && op.animationIn !== "none" ? op.animationIn : undefined;
    const animIn = opIn ?? (rs && rs.animationIn !== "none" && ANIMATION_LABELS[rs.animationIn] ? rs.animationIn : undefined);
    const animOut = op.animationOut ?? (rs && rs.animationOut !== "none" && ANIMATION_LABELS[rs.animationOut] ? rs.animationOut : undefined);
    const animInDur =
      animIn === "tracking-in" || animIn === "rise-blur"
        ? 0.34
        : animIn === "letter-pop" || animIn === "word-pop" || animIn === "wave"
          ? 0.3
          : animIn === "typewriter"
            ? clamp(text.length * 0.04, 0.3, 0.95)
            : animIn === "swing" || animIn === "drop" || animIn === "elastic" || animIn === "scale-bounce"
              ? 0.4
              : animIn === "stamp" || animIn === "glitch-in" || animIn === "shake-in"
                ? 0.26
                : animIn === "pop"
                  ? 0.18
                  : presetId === "caption-punchy"
                    ? 0.12
                    : 0.22;
    const refTilt = rs && rs.rotation ? clamp(Math.abs(rs.rotation), 0, 14) * (rs.rotationVaries && nth % 2 ? -1 : 1) : 0;
    // a handwritten aside always leans a little, left and right in turn (plans answer 0 for "not chosen")
    const lean = presetId === "kol-aside" && !op.rotation && !refTilt ? (nth % 2 ? 3 : -3) : 0;
    const rot = lean || (isNum(op.rotation) ? clamp(op.rotation, -20, 20) : refTilt);
    // Steady by default like real CapCut/Premiere Thai KOL edits; idle motion only when explicitly requested or in StyleDNA
    const motionType = isMotion(op.motion) ? op.motion : rs ? (isMotion(rs.motion) ? rs.motion : null) : defaultMotion();
    return {
      id: uid("clp"),
      type: "text",
      role: preset.role,
      name: text.slice(0, 24),
      text,
      start,
      duration: Math.max(0.2, end - start),
      style,
      highlights: category ? [...new Set([...(highlights ?? []), category])] : highlights,
      transform: { ...DEFAULT_TRANSFORM, x: placeX(op), y: placeY(op, defY), rotation: rot },
      animationIn: animIn ? { type: animIn as AnimationType, duration: animInDur } : defaultAnimIn(presetId, preset.role),
      animationOut: animOut ? { type: animOut as AnimationType, duration: 0.18 } : preset.role === "caption" ? undefined : { type: "fade", duration: 0.14 },
      motion: motionType ? motionOf(motionType, presetId === "keyword-pop" && !isMotion(op.motion) ? 0.18 : undefined) : undefined,
      aiNote: op.why || "ข้อความจาก AI",
    };
  };

  const placedSfxTimes: number[] = [];
  const BRIDGE_SFX = new Set(["whoosh-snap", "swoosh-fast", "swoosh-smooth", "zoom-whoosh"]);

  /* ---- the user's own pictures: when each one is on screen (where comes later, once text and captions are placed) ---- */
  const captionSpans: { start: number; end: number; y: number }[] = [];
  const ownAsset = (op: PlanOp) => (op.tool === "image" && op.pictureId ? p.assets.find((a) => a.id === (op.imageAssetId ?? op.pictureId) && a.kind === "image") : undefined);
  type Own = { op: PlanOp; asset: MediaAsset; layout: PictureLayout; start: number; end: number };
  const own: Own[] = [];
  const seenPictures = new Set<string>();
  for (const op of ops) {
    const asset = ownAsset(op);
    if (!asset || seenPictures.has(asset.id)) continue;
    seenPictures.add(asset.id);
    const layout = layoutFor(op.layout, asset.picture);
    const rule = LAYOUT_RULES[layout];
    // a moment that was cut away snaps to the nearest kept one; with nothing left of that file, the picture closes the clip
    const r = primary(op) ?? { start: Math.max(0, total - rule.seconds - 0.4), end: Math.max(0, total - 0.4) };
    const seconds = Math.min(total, secondsFor(layout, r.end - r.start, asset.picture));
    const start = clamp(r.start, 0, Math.max(0, total - seconds));
    own.push({ op, asset, layout, start, end: Math.min(total, start + seconds) });
  }
  own.sort((a, b) => a.start - b.start);
  // two of the user's pictures are never on screen together: end the earlier one sooner, or start the later one after it
  const GAP = 0.15;
  for (let i = 1; i < own.length; i++) {
    const prev = own[i - 1],
      cur = own[i];
    if (cur.start >= prev.end + GAP) continue;
    if (cur.start - GAP - prev.start >= LAYOUT_RULES[prev.layout].minSeconds) prev.end = cur.start - GAP;
    else if (total - (prev.end + GAP) >= LAYOUT_RULES[cur.layout].minSeconds) {
      const len = cur.end - cur.start;
      cur.start = prev.end + GAP;
      cur.end = Math.min(total, cur.start + len);
    } else if (cur.layout === "full") cur.layout = "pip"; // the clip is too short for both in turn: they share the time, in separate spots
  }
  const ownSpans = own.map((o) => ({ start: o.start, end: o.end }));

  // captions after the other on-screen text (they step out of its way), overlays & pictures last (placed around both)
  const ordered = [
    ...ops.filter((o) => o.tool !== "image" && o.tool !== "captions" && o.tool !== "overlay"),
    ...ops.filter((o) => o.tool === "captions"),
    ...ops.filter((o) => o.tool === "image" && !ownAsset(o)),
  ];
  for (const op of ordered) {
    switch (op.tool) {
      case "text": {
        const r = primary(op);
        if (!r) {
          warnings.push(`ข้าม “${op.text}” เพราะช่วงเวลาถูกตัดออก`);
          break;
        }
        const cleanText = sanitizeVideoText(op.text ?? "");
        if (!cleanText) break;
        const tKey = normTextKey(cleanText);
        // Never draw the same title / product name twice simultaneously (fixes duplicate header bug)
        if (tKey.length >= 3 && placed.some((b) => !b.fixed && b.textKey && (b.textKey === tKey || (tKey.length >= 6 && (b.textKey.includes(tKey) || tKey.includes(b.textKey)))) && overlapsTime(r.start, Math.max(r.end, r.start + 0.6), b.start, b.end))) {
          break;
        }
        const presetId = presetIdOf(op.preset) ?? "kol-note";
        const chars = cleanText.replace(/\s+/g, "").length;
        const isKinetic = presetId === "keyword-pop" || presetId === "verdict-yes" || presetId === "verdict-no";
        const rawDur = r.end - r.start;
        // Respect LLM's explicit timing when already reasonable; only enforce a readable minimum when too short
        const floorDur = isKinetic ? clamp(0.48 + chars * 0.035, 0.55, 1.1) : clamp(0.95 + chars * 0.035, 1.0, 2.2);
        const end = Math.min(total, rawDur >= floorDur ? r.end : r.start + floorDur);
        const defY =
          presetId.startsWith("cta")
            ? POSITIONS.bottom
            : presetId === "price-tag"
              ? POSITIONS.lower
              : presetId === "kol-note" || presetId === "kol-aside" || presetId === "kol-list"
                ? POSITIONS.lower
                : presetId === "keyword-pop" || presetId === "kol-hook-yellow" || presetId === "verdict-yes" || presetId === "verdict-no"
                  ? POSITIONS.upper
                  : POSITIONS.top;
        const wantedX = placeX(op);
        const askedY = placeY(op, defY);
        // a title over a close-up would cover the product itself: it goes under it instead
        const covered = askedY < 0.4 && op.position !== "custom" && !isProductCard(op) && (ctx.closeups ?? []).reduce((s, c) => s + Math.max(0, Math.min(end, c.end) - Math.max(r.start, c.start)), 0) > (end - r.start) * 0.5;
        const wantedY = covered ? POSITIONS.lower : askedY;
        const resolved = resolvePlacement(r.start, end, wantedX, wantedY, presetId);
        const clip = textClip(op, cleanText, resolved.start, resolved.end, presetId, resolved.y, op.highlights);
        clip.transform.y = resolved.y;
        p = addClip(p, clip);
        placed.push({ clipId: clip.id, start: clip.start, end: clip.start + clip.duration, x: clip.transform.x, y: clip.transform.y, preset: presetId, textKey: tKey });
        stats.texts++;
        break;
      }
      case "captions": {
        const maxChars = clamp(op.maxCharsPerLine ?? 14, 8, 40);
        const lines: (TimedText & { assetId: string })[] = op.captionLines?.length
          ? op.captionLines.map((l) => ({ ...l, assetId: op.assetId || ctx.defaultAssetId }))
          : (understanding ?? []).flatMap((u) => u.transcript.map((l) => ({ ...l, assetId: u.assetId })));
        if (!lines.length) {
          warnings.push("ไม่มี transcript สำหรับทำซับ");
          break;
        }
        const caps: { start: number; end: number; text: string }[] = [];
        for (const line of lines) {
          const pieces = chunkCaption(line.text, maxChars);
          const totalChars = pieces.reduce((s, x) => s + x.length, 0) || 1;
          let cursor = line.start;
          for (const piece of pieces) {
            const len = ((line.end - line.start) * piece.length) / totalChars;
            for (const r of map.range(line.assetId, cursor, cursor + len)) caps.push({ ...r, text: piece });
            cursor += len;
          }
        }
        caps.sort((a, b) => a.start - b.start);
        for (let i = 0; i < caps.length; i++) {
          const next = caps[i + 1];
          const end = next ? Math.min(caps[i].end, next.start) : caps[i].end;
          if (end - caps[i].start < 0.12) continue;
          const hl = (op.highlights ?? []).filter((h) => h && caps[i].text.includes(h));
          // Nudge the caption up when text occupies its band at this moment: burned-in bottom text, or a
          // planned text (a "tap the basket" button at the bottom is the usual one)
          const taken = (y: number) => placed.some((b) => overlapsTime(caps[i].start, end, b.start, b.end) && (b.fixed ? b.region === "bottom" && y > 0.66 : Math.abs(b.y - y) < 0.105));
          const cleanCap = sanitizeVideoText(caps[i].text);
          if (!cleanCap) continue;
          const clip = textClip({ ...op, why: "" }, cleanCap, caps[i].start, end, "caption-kol-clean", captionYFor(ctx.safe ?? safeAreaFor("tiktok", "shop")), hl);
          const baseY = clip.transform.y;
          clip.transform.y = [baseY, baseY - 0.1, baseY - 0.14, baseY - 0.2].find((y) => y >= 0.5 && !taken(y)) ?? Math.min(baseY, 0.62);
          clip.aiNote = op.why || "ซับจากเสียงพูด";
          p = addClip(p, clip);
          captionSpans.push({ start: caps[i].start, end, y: clip.transform.y });
          stats.captions++;
        }
        break;
      }
      case "sfx": {
        const resolvedId = resolveSfxId(op.soundId ?? "");
        const item = findLibraryItem(resolvedId);
        if (!item) break;
        const r = primary({ ...op, end: op.start + item.duration });
        if (!r) break;
        // Audio bridge: pre-roll transition whooshes by 80ms so they glide smoothly across the visual cut
        const start = BRIDGE_SFX.has(item.id) ? Math.max(0, r.start - 0.08) : r.start;
        // Prevent harsh SFX clashes (< 0.38s apart) while preserving crisp back-to-back contrast pairs (0.5–1.0s)
        if (placedSfxTimes.some((t0) => Math.abs(t0 - start) < 0.38)) break;
        placedSfxTimes.push(start);
        const asset = libraryAssetFromItem(item);
        p = addAsset(p, asset);
        const recVol = Math.min(0.42, (item.meta?.recommendedVolume ?? 0.45) * 0.85);
        const clip = makeAudioClip(asset, start, {
          role: "sfx",
          volume: isNum(op.volume) ? clamp(op.volume, 0, 0.65) : recVol,
          fadeIn: 0.006,
          fadeOut: Math.min(0.05, item.duration * 0.2),
        }) as Omit<AudioClip, "trackId">;
        clip.aiNote = op.why || "เสียงเอฟเฟกต์จาก AI";
        p = addClip(p, clip);
        stats.sfx++;
        break;
      }
      case "music": {
        const item = findLibraryItem(op.soundId!)!;
        const asset = libraryAssetFromItem(item);
        p = addAsset(p, asset);
        const r = timeRange({ ...op, timeRef: op.timeRef === "source" ? "timeline" : op.timeRef })[0] ?? { start: 0, end: total };
        const clip = makeAudioClip(asset, r.start, {
          role: "music",
          duration: Math.max(0.5, r.end - r.start),
          volume: isNum(op.volume) ? clamp(op.volume, 0, 0.4) : 0.12,
          loop: true,
          duck: op.duck ?? true,
          fadeIn: 0.4,
          fadeOut: 1.2,
        }) as Omit<AudioClip, "trackId">;
        clip.aiNote = op.why || "เพลงประกอบจาก AI";
        if (op.beats) clip.todo = { beats: true };
        p = addClip(p, clip);
        stats.music++;
        break;
      }
      case "zoom": {
        const scale = clamp(op.scale ?? 1.2, 1.02, 2);
        const wantX = isNum(op.focusX) ? clamp(op.focusX / 100, 0, 1) : 0.5;
        const fy = isNum(op.focusY) ? clamp(op.focusY / 100, 0, 1) : 0.42;
        for (const r of op.timeRef === "source" ? timeRange(op) : [primary(op)].filter(Boolean) as { start: number; end: number }[]) {
          const fx = zoomCentre(wantX, scale, ctx.keepAt?.((r.start + r.end) / 2) ?? null);
          p = {
            ...p,
            clips: p.clips.map((c) => {
              if (c.type !== "video" || c.trackId !== main.id) return c;
              const a = Math.max(r.start, c.start),
                b = Math.min(r.end, c.start + c.duration);
              if (b - a < 0.2) return c;
              const la = a - c.start,
                lb = b - c.start;
              const ramp = Math.min(0.18, (lb - la) / 3);
              const keys = [...(c.zoom ?? []).filter((k) => k.t < la - 0.01 || k.t > lb + 0.01)];
              keys.push({ t: la, scale: 1, x: fx, y: fy }, { t: la + ramp, scale, x: fx, y: fy }, { t: lb - ramp, scale, x: fx, y: fy }, { t: lb, scale: 1, x: fx, y: fy });
              stats.zooms++;
              return { ...c, zoom: keys.sort((x, y) => x.t - y.t), aiNote: `${c.aiNote ?? ""} · ซูมเน้น: ${op.why}` } as Clip;
            }),
          };
        }
        break;
      }
      case "move": {
        // a camera move on the main clip under this moment: the editor's own techniques, written as ordinary keyframes
        const r = primary(op);
        if (!r) break;
        const target = p.clips.find((c): c is VideoClip => c.type === "video" && c.trackId === main.id && r.start >= c.start - 1e-6 && r.start < c.start + c.duration - 0.1);
        if (!target) break;
        const strength = (isNum(op.strength) ? clamp(Math.round(op.strength), 0, 2) : 1) as 0 | 1 | 2;
        const note = `${target.aiNote ?? ""} · ${op.why || "ขยับภาพ"}`;
        if (op.technique === "parallax") {
          p = makeParallax(p, target.id, strength, op.why || "ชั้นคนของพารัลแลกซ์");
          stats.zooms++;
          break;
        }
        const focus = { x: isNum(op.focusX) ? clamp(op.focusX / 100, 0, 1) : 0.5, y: isNum(op.focusY) ? clamp(op.focusY / 100, 0, 1) : 0.42 };
        const made = applyTechnique(target, op.technique as TechniqueId, r.start - target.start, { strength, dur: clamp(r.end - r.start, 0.2, 1.2), focus, fill: true });
        if (!made) break;
        const blur = isNum(op.motionBlur) ? clamp(op.motionBlur, 0, 1) : 0;
        const next = { ...made.clip, aiNote: note, ...(blur > 0 ? { motionBlur: Math.max(blur, target.motionBlur ?? 0) } : {}) } as VideoClip;
        p = { ...p, clips: p.clips.map((c) => (c.id === target.id ? next : c)) };
        stats.zooms++;
        break;
      }
      case "sticker": {
        const r = primary(op);
        if (!r) break;
        p = addClip(p, {
          id: uid("clp"),
          type: "sticker",
          emoji: op.emoji!,
          start: r.start,
          duration: Math.max(0.5, Math.min(total - r.start, r.end - r.start)),
          size: isNum(op.size) ? clamp(op.size, 60, 400) : 170,
          transform: { ...DEFAULT_TRANSFORM, x: isNum(op.x) ? clamp(op.x / 100, 0.06, 0.86) : 0.76, y: placeY(op, POSITIONS.upper), rotation: isNum(op.rotation) ? clamp(op.rotation, -25, 25) : 0 },
          animationIn: { type: (op.animationIn as AnimationType) ?? "pop", duration: 0.3 },
          motion: motionOf(isMotion(op.motion) ? op.motion : "wiggle", isMotion(op.motion) ? undefined : 0.25),
          aiNote: op.why || "สติกเกอร์จาก AI",
        });
        stats.stickers++;
        break;
      }
      case "image": {
        const asset = op.imageAssetId ? p.assets.find((a) => a.id === op.imageAssetId) : undefined;
        if (!asset) break; // the picture could not be found or made (the image step already warned)
        const r = primary(op);
        if (!r) break;
        // the user's own pictures win the moment over found or drawn ones
        if (ownSpans.some((o) => overlapsTime(r.start, Math.max(r.end, r.start + 0.8), o.start, o.end))) {
          warnings.push("ข้ามภาพประกอบที่ขึ้นพร้อมกับรูปของคุณ 1 ภาพ");
          break;
        }
        const il = ctx.style?.illustrations;
        const start = r.start;
        const hold = clamp(r.end - r.start, 0.8, 8);
        const end = Math.min(total, start + Math.max(hold, il?.holdSeconds && il.holdSeconds > 0.5 ? Math.min(il.holdSeconds, 6) : 0));
        if (end - start < 0.3) break;
        // op.scale = share of the frame width the picture takes (default about a third)
        const want = isNum(op.scale) && op.scale > 0.05 ? clamp(op.scale > 1.5 ? op.scale / 100 : op.scale, 0.12, 0.9) : 0.34;
        const fr = ASPECT_SIZES[p.aspectRatio];
        const iw = asset.width || 1000,
          ih = asset.height || 1000;
        const containW = Math.min(fr.w, (fr.h * iw) / ih) / fr.w;
        const wanted: ImageFrame = op.frame && op.frame !== "none" ? (op.frame as ImageFrame) : il?.used ? il.frame : op.imageLook === "photo-cutout" ? "outline" : "shadow";
        // library photos are full rectangles, not cut-outs: without a frame they look pasted on
        const libraryPhoto = asset.credit?.source === "openverse" || asset.credit?.source === "wikimedia";
        const frame: ImageFrame = libraryPhoto && wanted === "none" ? "outline" : wanted;
        const animIn = op.animationIn ?? (il?.used && ANIMATION_LABELS[il.animationIn] && il.animationIn !== "none" ? il.animationIn : "pop");
        const motion = isMotion(op.motion) ? op.motion : il?.used ? (isMotion(il.motion) ? il.motion : null) : "float";
        p = addClip(p, {
          id: uid("clp"),
          type: "image",
          assetId: asset.id,
          name: asset.name,
          start,
          duration: end - start,
          transform: {
            ...DEFAULT_TRANSFORM,
            x: isNum(op.x) ? clamp(op.x / 100, 0.12, 0.88) : placeX(op),
            y: placeY(op, POSITIONS.upper),
            scale: want / Math.max(0.05, containW),
            rotation: isNum(op.rotation) ? clamp(op.rotation, -20, 20) : 0,
          },
          fit: "contain",
          filter: { ...DEFAULT_FILTER },
          frame,
          motion: motion ? motionOf(motion, 0.22) : undefined,
          animationIn: { type: animIn as AnimationType, duration: animIn === "swing" || animIn === "drop" ? 0.6 : 0.35 },
          animationOut: { type: (op.animationOut as AnimationType) ?? "fade", duration: 0.2 },
          aiNote: op.why || "ภาพประกอบจาก AI",
        });
        stats.images = (stats.images ?? 0) + 1;
        break;
      }
      case "effect": {
        const r = primary(op);
        if (!r) break;
        p = addClip(p, {
          id: uid("clp"),
          type: "effect",
          effect: op.effect as EffectKind,
          intensity: isNum(op.intensity) ? clamp(op.intensity, 0, 1) : 0.7,
          start: r.start,
          duration: Math.max(0.15, r.end - r.start),
          aiNote: op.why || "เอฟเฟกต์จาก AI",
        });
        stats.effects++;
        break;
      }
    }
  }

  /* ---- the user's own pictures: where each one sits ---- */
  if (own.length) {
    const fr = ASPECT_SIZES[p.aspectRatio];
    const fa = fr.w / fr.h;
    const sourceAt = (t: number) => {
      const e = entries.find((x) => t >= x.tlStart - 1e-6 && t < x.tlStart + (x.to - x.from) / x.speed);
      return e ? { assetId: e.assetId, time: e.from + (t - e.tlStart) * e.speed } : null;
    };
    /** where the speaker's face is while a picture is up (from the scene notes of the video understanding) */
    const faces = (start: number, end: number): Busy[] => {
      const regions = new Set<"top" | "middle" | "bottom">();
      for (const t of [start + 0.05, (start + end) / 2, end - 0.05]) {
        const at = sourceAt(t);
        const scene = at ? understanding?.find((u) => u.assetId === at.assetId)?.scenes?.find((sc) => at.time >= sc.start && at.time < sc.end) : undefined;
        if (scene && scene.faceRegion !== "none" && FACE_BOX[scene.faceRegion]) regions.add(scene.faceRegion);
      }
      return [...regions].map((r) => ({ ...FACE_BOX[r], start, end, what: "face" as const }));
    };
    const texts: Busy[] = placed.map((b) => {
      const clip = b.clipId ? p.clips.find((c): c is TextClip => c.id === b.clipId && c.type === "text") : undefined;
      if (!clip) return { x0: 0.04, x1: 0.96, y0: b.y - 0.08, y1: b.y + 0.08, start: b.start, end: b.end, what: "text" as const };
      const lines = clip.text.split("\n");
      const pad = clip.style.background ? clip.style.backgroundPadding * 2 : 0;
      const w = Math.min(clip.style.maxWidth, (Math.max(...lines.map((l) => l.replace(MARKS, "").length)) * clip.style.size * 0.56 + pad) / 1080) + 0.02;
      const h = ((lines.length * clip.style.size * clip.style.lineHeight + pad) / 1080) * fa + 0.02;
      return { x0: b.x - w / 2, x1: b.x + w / 2, y0: b.y - h / 2, y1: b.y + h / 2, start: b.start, end: b.end, what: "text" as const };
    });
    const captions: Busy[] = captionSpans.map((c) => ({ x0: 0.07, x1: 0.93, y0: c.y - 0.065, y1: c.y + 0.065, start: c.start, end: c.end, what: "captions" as const }));
    const pictures: Busy[] = [];

    for (const [i, o] of own.entries()) {
      const { op, asset, layout } = o;
      if (o.end - o.start < 0.3) continue;
      const info = asset.picture;
      const shape = shapeFor(layout, asset.width || 1000, asset.height || 1000, fa, info);
      const wantY = op.position === "custom" && isNum(op.y) ? clamp(op.y / 100, 0.1, PICTURE_AREA.y1) : op.position && op.position !== "custom" ? POSITIONS[op.position] : undefined;
      const captionTop = Math.min(PICTURE_AREA.y1, ...captions.filter((c) => overlapsTime(o.start, o.end, c.start, c.end)).map((c) => c.y0 - 0.02));
      const pack = layout === "packshot" ? placePackshot(shape.aspect, fa, captionTop, op.position === "custom" && isNum(op.x) ? op.x / 100 : undefined) : null;
      if (pack) {
        // parked in the corner it sits beside the product name, never on it: move below whatever text is there
        const parkFrom = o.start + Math.min(1.8, Math.max(0.9, (o.end - o.start) * 0.3));
        const box = () => boxOf(pack.parked);
        const clash = () =>
          texts.filter((t) => overlapsTime(parkFrom, o.end, t.start, t.end) && Math.min(t.x1, box().x1) > Math.max(t.x0, box().x0) && Math.min(t.y1, box().y1) > Math.max(t.y0, box().y0));
        // a small label in the corner (a corner tag): sit just under it
        const labels = clash().filter((t) => t.y1 - t.y0 < 0.07);
        if (labels.length) {
          const top = Math.max(...labels.map((t) => t.y1)) + 0.01;
          pack.parked = { ...pack.parked, y: top + pack.parked.height / 2 };
        }
        // then a little smaller in the gap beside the text (how the reference clips park it)
        if (clash().length) {
          const right = pack.parked.side !== "left";
          const edge = right ? PICTURE_AREA.x1 - 0.03 : PICTURE_AREA.x0 + 0.03;
          const near = right ? Math.max(...clash().map((t) => t.x1)) + 0.01 : Math.min(...clash().map((t) => t.x0)) - 0.01;
          const width = Math.min(pack.parked.width, Math.abs(edge - near));
          if (width >= 0.15) {
            const height = (pack.parked.height * width) / pack.parked.width;
            pack.parked = { ...pack.parked, width, height, x: right ? edge - width / 2 : edge + width / 2, y: pack.parked.y - pack.parked.height / 2 + height / 2 };
          }
        }
        // then below it, while it still clears the button column
        for (let i = 0; i < 3 && clash().length; i++) {
          const below = Math.max(...clash().map((t) => t.y1)) + 0.01 + pack.parked.height / 2;
          if (below + pack.parked.height / 2 > PICTURE_AREA.y1 - 0.12) break;
          pack.parked = { ...pack.parked, y: below };
        }
      }
      const spot: Placement = pack
        ? pack.big
        : layout === "full"
          ? shape.cover
            ? { x: 0.5, y: 0.5, width: 1, height: 1, clear: true, side: "centre" }
            : placeCard(shape.aspect, fa, Math.min(0.86, ...captions.filter((c) => overlapsTime(o.start, o.end, c.start, c.end)).map((c) => c.y0 - 0.01)))
          : layout === "center"
            ? placeCenterPop(
                shape.aspect,
                fa,
                Math.min(PICTURE_AREA.y1, ...captions.filter((c) => overlapsTime(o.start, o.end, c.start, c.end)).map((c) => c.y0 - 0.02)),
                wantY,
              )
            : placePicture({
                layout: layout as "pip" | "side" | "sticker",
                aspect: shape.aspect,
                frameAspect: fa,
                start: o.start,
                end: o.end,
                busy: [...faces(o.start, o.end), ...captions, ...texts, ...pictures],
                nth: i,
                wantX: op.position === "custom" && isNum(op.x) ? clamp(op.x / 100, 0.1, 0.9) : undefined,
                wantY,
                wantWidth: isNum(op.scale) && op.scale > 0.05 ? (op.scale > 1.5 ? op.scale / 100 : op.scale) : undefined,
              });
      // scale 1 = the picture fitted inside the frame
      const fitted = Math.min(1, shape.aspect / fa);
      // a packshot holds big for a beat, glides to its corner, and stays there
      const hold = pack ? Math.min(1.8, Math.max(0.9, (o.end - o.start) * 0.3)) : 0;
      if (pack) {
        pictures.push({ ...boxOf(pack.big), start: o.start, end: o.start + hold + 0.4, what: "picture" });
        pictures.push({ ...boxOf(pack.parked), start: o.start + hold, end: o.end, what: "picture" });
      } else pictures.push({ ...boxOf(spot), start: o.start, end: o.end, what: "picture" });
      const keys: ClipKeys | undefined = pack
        ? {
            x: [
              { t: hold, v: pack.big.x, ease: "in-out" },
              { t: hold + 0.4, v: pack.parked.x },
            ],
            y: [
              { t: hold, v: pack.big.y, ease: "in-out" },
              { t: hold + 0.4, v: pack.parked.y },
            ],
            scale: [
              { t: hold, v: pack.big.width / Math.max(0.05, fitted), ease: "in-out" },
              { t: hold + 0.4, v: pack.parked.width / Math.max(0.05, fitted) },
            ],
          }
        : undefined;
      const framed: ImageFrame = shape.cover
        ? "none"
        : op.frame && op.frame !== "none"
          ? (op.frame as ImageFrame)
          : layout === "packshot"
            ? asset.picture?.kind === "product" ? "none" : "rounded"
            : layout === "side" || layout === "sticker" ? "outline" : "rounded";
      const asked = op.animationIn && op.animationIn !== "none" && ANIMATION_LABELS[op.animationIn] ? op.animationIn : undefined;
      const animIn = asked ?? (layout === "full" || layout === "packshot" ? "fade" : layout === "center" ? "pop" : layout === "side" ? (spot.side === "left" ? "slide-right" : "slide-left") : "pop");
      const tilt = layout === "sticker" ? 4 : 0;
      p = addClip(p, {
        id: uid("clp"),
        type: "image",
        assetId: asset.id,
        name: asset.name,
        start: o.start,
        duration: o.end - o.start,
        transform: {
          ...DEFAULT_TRANSFORM,
          x: spot.x,
          y: spot.y,
          scale: shape.cover ? 1 : spot.width / Math.max(0.05, fitted),
          rotation: isNum(op.rotation) ? clamp(op.rotation, -15, 15) : i % 2 ? -tilt : tilt,
        },
        fit: shape.cover ? "cover" : "contain",
        filter: { ...DEFAULT_FILTER },
        frame: framed,
        crop: shape.crop,
        motion: isMotion(op.motion) && !pack ? motionOf(op.motion, 0.2) : undefined,
        ...(keys ? { keys } : {}),
        animationIn: { type: animIn as AnimationType, duration: animIn === "fade" ? 0.2 : animIn === "pop" ? 0.22 : animIn === "swing" || animIn === "drop" ? 0.45 : 0.26 },
        animationOut: { type: (op.animationOut && ANIMATION_LABELS[op.animationOut] ? op.animationOut : "fade") as AnimationType, duration: 0.2 },
        aiNote: op.why || "รูปของคุณ",
      });
      stats.images = (stats.images ?? 0) + 1;
      stats.ownPictures = (stats.ownPictures ?? 0) + 1;
    }
  }

  /* ---- secondary overlay video clips (PiP / cutaway / split) ---- */
  const overlayOps = ops.filter((o) => o.tool === "overlay" && o.overlayId);
  if (overlayOps.length) {
    const fr = ASPECT_SIZES[p.aspectRatio];
    const fa = fr.w / fr.h;
    const sourceAt = (t: number) => {
      const e = entries.find((x) => t >= x.tlStart - 1e-6 && t < x.tlStart + (x.to - x.from) / x.speed);
      return e ? { assetId: e.assetId, time: e.from + (t - e.tlStart) * e.speed } : null;
    };
    const faces = (start: number, end: number): Busy[] => {
      const regions = new Set<"top" | "middle" | "bottom">();
      for (const t of [start + 0.05, (start + end) / 2, end - 0.05]) {
        const at = sourceAt(t);
        const scene = at ? understanding?.find((u) => u.assetId === at.assetId)?.scenes?.find((sc) => at.time >= sc.start && at.time < sc.end) : undefined;
        if (scene && scene.faceRegion !== "none" && FACE_BOX[scene.faceRegion]) regions.add(scene.faceRegion);
      }
      return [...regions].map((r) => ({ ...FACE_BOX[r], start, end, what: "face" as const }));
    };
    const texts: Busy[] = placed.map((b) => ({ x0: b.x - 0.24, x1: b.x + 0.24, y0: b.y - 0.06, y1: b.y + 0.06, start: b.start, end: b.end, what: "text" as const }));
    const captions: Busy[] = captionSpans.map((c) => ({ x0: 0.07, x1: 0.93, y0: c.y - 0.065, y1: c.y + 0.065, start: c.start, end: c.end, what: "captions" as const }));
    const placedOverlays: Busy[] = [];
    for (const [idx, op] of overlayOps.entries()) {
      const ovAsset = p.assets.find((a) => a.id === op.overlayId && a.kind === "video");
      if (!ovAsset) continue;
      const r = primary(op);
      if (!r) continue;
      const mode: OverlayLayout = op.overlayMode && (OVERLAY_LAYOUTS as readonly string[]).includes(op.overlayMode) ? op.overlayMode : "pip";
      const srcDur = Math.max(0.5, ovAsset.duration || 4);
      const clipFrom = isNum(op.clipFrom) ? clamp(op.clipFrom, 0, Math.max(0, srcDur - 0.4)) : clamp(ovAsset.overlay?.bestStart ?? 0, 0, Math.max(0, srcDur - 0.4));
      const clipTo = isNum(op.clipTo) && op.clipTo > clipFrom + 0.3 ? Math.min(srcDur, op.clipTo) : Math.min(srcDur, clipFrom + Math.max(1.5, r.end - r.start));
      const avail = Math.max(0.4, clipTo - clipFrom);
      const dur = clamp(Math.min(r.end - r.start, avail), 0.5, Math.min(8, total - r.start));
      if (dur < 0.4) continue;
      const mute = op.muteOverlay !== false;
      const clip = makeVideoClip(ovAsset, r.start, clipFrom, clipFrom + dur) as Omit<VideoClip, "trackId">;
      clip.duration = dur;
      clip.muted = mute;
      clip.volume = mute ? 0 : 0.65;
      clip.aiNote = op.why || `คลิปเสริม (${mode})`;
      // people only, the rest see-through: for a clip laid over the picture, not for one that fills the frame
      if (op.cutout && mode !== "cutaway") (clip as VideoClip).cutout = true;
      const ow = ovAsset.width || 1080;
      const oh = ovAsset.height || 1920;
      const oAspect = ow / Math.max(1, oh);
      if (mode === "cutaway") {
        clip.fit = "cover";
        clip.transform = { ...DEFAULT_TRANSFORM, x: 0.5, y: 0.5, scale: 1, rotation: 0 };
        clip.animationIn = { type: (op.animationIn && ANIMATION_LABELS[op.animationIn] ? op.animationIn : "fade") as AnimationType, duration: 0.2 };
        clip.animationOut = { type: (op.animationOut && ANIMATION_LABELS[op.animationOut] ? op.animationOut : "fade") as AnimationType, duration: 0.2 };
      } else if (mode === "split") {
        clip.fit = "contain";
        const fitted = Math.min(1, oAspect / fa);
        const wantW = 0.92;
        clip.transform = { ...DEFAULT_TRANSFORM, x: 0.5, y: 0.28, scale: wantW / Math.max(0.1, fitted), rotation: 0 };
        clip.frame = (op.frame && op.frame !== "none" ? op.frame : "rounded") as ImageFrame;
        clip.animationIn = { type: (op.animationIn && ANIMATION_LABELS[op.animationIn] ? op.animationIn : "slide-down") as AnimationType, duration: 0.3 };
        clip.animationOut = { type: "fade", duration: 0.2 };
      } else {
        // PiP layered in-frame (like usecase.mov): rounded card away from face, captions & texts
        const spot = placePicture({
          layout: "pip",
          aspect: clamp(oAspect, 0.56, 1.6),
          frameAspect: fa,
          start: r.start,
          end: r.start + dur,
          busy: [...faces(r.start, r.start + dur), ...captions, ...texts, ...placedOverlays],
          nth: idx,
          wantX: op.position === "custom" && isNum(op.x) ? clamp(op.x / 100, 0.14, 0.86) : undefined,
          wantY: op.position === "custom" && isNum(op.y) ? clamp(op.y / 100, 0.14, 0.78) : undefined,
          wantWidth: isNum(op.scale) && op.scale > 0.1 ? clamp(op.scale > 1.5 ? op.scale / 100 : op.scale, 0.28, 0.54) : 0.42,
        });
        placedOverlays.push({ ...boxOf(spot), start: r.start, end: r.start + dur, what: "picture" });
        const fitted = Math.min(1, oAspect / fa);
        clip.fit = "contain";
        clip.transform = { ...DEFAULT_TRANSFORM, x: spot.x, y: spot.y, scale: spot.width / Math.max(0.05, fitted), rotation: isNum(op.rotation) ? clamp(op.rotation, -10, 10) : 0 };
        clip.frame = (op.frame && op.frame !== "none" ? op.frame : "rounded") as ImageFrame;
        const animIn = op.animationIn && ANIMATION_LABELS[op.animationIn] && op.animationIn !== "none" ? op.animationIn : spot.side === "left" ? "slide-right" : "slide-left";
        clip.animationIn = { type: animIn as AnimationType, duration: 0.32 };
        clip.animationOut = { type: (op.animationOut && ANIMATION_LABELS[op.animationOut] ? op.animationOut : "fade") as AnimationType, duration: 0.2 };
      }
      // Explicitly target an overlay track (above main video, below text)
      const existingOverlayTrack = p.tracks.find((tr) => tr.kind === "overlay" && !tr.locked);
      p = addClip(p, { ...clip, trackId: existingOverlayTrack?.id ?? "__new_overlay__" });
      // Ensure trackId wasn't left literal if no overlay track existed (addClip handles overlay via trackKindFor when trackId is non-main)
      stats.overlays = (stats.overlays ?? 0) + 1;
    }
  }
  return p;
}

/** Source↔timeline map of the current main track (for edits on an already-cut timeline). */
export function entriesFromMain(p: Project): { entries: MapEntry[]; total: number } {
  const main = mainTrack(p);
  const clips = p.clips.filter((c): c is VideoClip => c.trackId === main.id && c.type === "video").sort((a, b) => a.start - b.start);
  const entries = clips.map((c) => ({ assetId: c.assetId, from: c.trimStart, to: c.trimStart + c.duration * c.speed, tlStart: c.start, speed: c.speed, clipId: c.id }));
  const total = p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  return { entries, total };
}
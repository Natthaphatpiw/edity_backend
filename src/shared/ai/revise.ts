/**
 * Targeted chat edits ("make the text 'น้ำหอมคุณภาพ' smaller and move it to the centre").
 *   timelineContext()  – what the revise LLM sees: every clip with id, time, text, style, position
 *   applyPatches()     – deterministic, validated application of the LLM's patches (one undo step)
 */
import { PATCH_FIELDS, VOICE_IDS, type PatchField, type RevisePatch, type ReviseTargetRole } from "./contracts";
import type { AnimationType, Clip, ClipTodo, EffectKind, ImageFrame, KeyProp, LoopMotionType, Project, TextClip, VideoClip, VoiceKind } from "../editor/types";
import { speedPreset } from "../editor/speed";
import { scaleKeys } from "../editor/keyframes";
import { ASPECT_SIZES } from "../editor/types";
import { clipsOnTrack, compactMain, mainTrack, projectDuration, pruneTracks, removeClips, setSpeedCurve, splitAt } from "../editor/ops";
import { ANIMATION_LABELS, DEFAULT_FILTER, EFFECT_LABELS, FILTER_PRESETS, FRAME_LABELS, MOTION_DEFAULTS, MOTION_LABELS, TEXT_PRESETS, presetIdOf } from "../editor/presets";
import { FONT_META } from "../editor/font-meta";
import { applyOps, entriesFromMain, validateScript, type CompileStats } from "./compiler";
import { compact } from "./merge";

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pct = (v: number) => Math.round(v * 1000) / 10;

export function timelineContext(p: Project, opts: { selection: string[]; playhead: number }) {
  const main = mainTrack(p);
  const kindOf = (c: Clip) => p.tracks.find((t) => t.id === c.trackId)?.kind ?? "?";
  const assetName = (id: string) => p.assets.find((a) => a.id === id)?.name ?? id;
  const clips = [...p.clips]
    .sort((a, b) => a.start - b.start)
    .map((c) => {
      const base = { id: c.id, type: c.type, track: c.trackId === main.id ? "main" : kindOf(c), start: c.start, end: c.start + c.duration };
      switch (c.type) {
        case "text":
          return {
            ...base,
            role: c.role,
            text: c.text,
            font: c.style.font,
            size: c.style.size,
            weight: c.style.weight,
            color: c.style.color,
            background: c.style.background ?? "none",
            stroke: `${c.style.strokeWidth}px ${c.style.strokeColor}`,
            highlights: c.highlights?.length ? c.highlights : undefined,
            x: pct(c.transform.x),
            y: pct(c.transform.y),
            scale: c.transform.scale !== 1 ? c.transform.scale : undefined,
            animationIn: c.animationIn?.type,
            motion: c.motion && c.motion.type !== "none" ? c.motion.type : undefined,
            underline: c.style.underline || undefined,
            arc: c.style.arc || undefined,
          };
        case "video":
          return { ...base, source: assetName(c.assetId), from: c.trimStart, to: c.trimStart + c.duration * c.speed, speed: c.speed, volume: c.volume, filter: c.filter.preset, zooms: c.zoom?.length ? c.zoom.length / 4 : undefined, transition: c.transition?.type, speedCurve: c.speedCurve ? (c.speedCurve.preset ?? "custom") : undefined, stabilize: c.stabilize?.level, motionBlur: c.motionBlur, cutout: c.cutout || undefined };
        case "image":
          return { ...base, source: assetName(c.assetId), x: pct(c.transform.x), y: pct(c.transform.y), scale: c.transform.scale, frame: c.frame, motion: c.motion?.type };
        case "audio":
          return { ...base, sound: assetName(c.assetId), role: c.role, volume: c.volume, muted: c.muted || undefined, loop: c.loop || undefined };
        case "sticker":
          return { ...base, emoji: c.emoji, size: c.size, x: pct(c.transform.x), y: pct(c.transform.y) };
        case "effect":
          return { ...base, effect: c.effect, intensity: c.intensity };
      }
    });
  return compact({
    aspectRatio: p.aspectRatio,
    frame: ASPECT_SIZES[p.aspectRatio],
    duration: projectDuration(p),
    playhead: opts.playhead,
    selectedClipIds: opts.selection,
    clips,
  });
}

function matchesRole(p: Project, c: Clip, role: ReviseTargetRole) {
  const main = mainTrack(p);
  switch (role) {
    case "all-text":
      return c.type === "text";
    case "caption":
    case "title":
    case "cta":
    case "price":
    case "label":
      return c.type === "text" && c.role === role;
    case "sfx":
    case "music":
      return c.type === "audio" && (c.role === role || (role === "music" && !c.role && !!c.loop));
    case "sticker":
    case "effect":
      return c.type === role;
    case "video":
      return c.type === "video" && c.trackId === main.id;
    case "overlay":
      return (c.type === "video" || c.type === "image") && c.trackId !== main.id;
  }
}

/** Removes timeline range [a,b] and closes the gap on every track (overlays are trimmed, not orphaned). */
export function rippleCut(p: Project, a: number, b: number): Project {
  const total = projectDuration(p);
  a = clamp(a, 0, total);
  b = clamp(b, 0, total);
  if (b - a < 0.05) return p;
  const main = mainTrack(p);
  const mainIds = () => clipsOnTrack(next, main.id).map((c) => c.id);
  let next = p;
  next = splitAt(next, a, mainIds());
  next = splitAt(next, b, mainIds());
  const d = b - a;
  const clips: Clip[] = [];
  for (const c of next.clips) {
    const s = c.start;
    const e = c.start + c.duration;
    if (c.trackId === main.id) {
      if (s >= a - 1e-3 && e <= b + 1e-3) continue;
      clips.push(c);
      continue;
    }
    if (e <= a + 1e-3) clips.push(c);
    else if (s >= b - 1e-3) clips.push({ ...c, start: s - d });
    else if (s >= a && e <= b) continue;
    else {
      const overlap = Math.min(e, b) - Math.max(s, a);
      const cutHead = s >= a ? b - s : 0;
      const nc = { ...c, start: Math.min(s, a), duration: Math.max(0.1, c.duration - overlap) } as Clip;
      if (cutHead > 0 && "trimStart" in nc && "speed" in c) (nc as VideoClip).trimStart = (c as VideoClip).trimStart + cutHead * (c as VideoClip).speed;
      clips.push(nc);
    }
  }
  return compactMain({ ...next, clips });
}

export interface PatchOutcome {
  project: Project;
  applied: number;
  warnings: string[];
}

const NUM_FIELDS = new Set<string>(["start", "end", "x", "y", "scale", "rotation", "opacity", "size", "sizeMul", "weight", "strokeWidth", "volume", "volumeMul", "speed", "intensity", "arc", "stabilize", "motionBlur"]);

function parseValue(field: string, raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const v = raw.trim();
  if (NUM_FIELDS.has(field)) {
    const m = v.match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : undefined;
  }
  if (field === "muted") return /^(true|1|yes|on|ปิด)/i.test(v);
  if (field === "underline") return /^(true|1|yes|on|ใส่|มี)/i.test(v);
  if (field === "reverse" || field === "cutout" || field === "beats") return /^(true|1|yes|on|ใส่|มี|เปิด)/i.test(v);
  if (field === "highlights") return v ? v.split(/[|,]/).map((x) => x.trim()).filter(Boolean) : [];
  return v;
}

/**
 * update/global patches carry their changes in `set` → flatten into the patch's fields.
 * Anything else the model put on the patch is dropped, so only what it explicitly changed is applied.
 */
export function normalizePatch(patch: RevisePatch): RevisePatch {
  if (patch.op !== "update" && patch.op !== "global") return patch;
  const out: Record<string, unknown> = { op: patch.op, why: patch.why, clipIds: patch.clipIds, targetRole: patch.targetRole };
  if (Array.isArray(patch.set)) {
    const fields: PatchField[] = [];
    for (const e of patch.set) {
      if (!e || !PATCH_FIELDS.includes(e.field)) continue;
      const v = parseValue(e.field, e.value);
      if (v === undefined || v === "") continue;
      out[e.field] = v;
      fields.push(e.field);
    }
    out.fields = fields;
  } else {
    // legacy flat shape: keep only listed fields when a list exists
    const keep = Array.isArray(patch.fields) ? new Set<string>(patch.fields) : null;
    for (const f of PATCH_FIELDS) if (patch[f] !== undefined && (!keep || keep.has(f))) out[f] = patch[f];
  }
  return out as unknown as RevisePatch;
}

/**
 * The tools that work on a whole clip. What a browser has to make (a backwards file, a measured shake, a voice,
 * the beats) is left on the clip as a wish; the editor makes it once the change is on the timeline.
 */
function wholeClipTools(p: Project, ids: Set<string>, patch: RevisePatch): Project {
  const wish = (c: Clip, more: ClipTodo): Clip => (c.type === "video" || c.type === "audio" ? { ...c, todo: { ...(c.todo ?? {}), ...more } } : c);
  let next = p;
  if (patch.speedCurve !== undefined) {
    const preset = speedPreset(patch.speedCurve);
    if (preset || patch.speedCurve === "none")
      for (const id of ids) {
        const c = next.clips.find((x) => x.id === id);
        if (c?.type === "video" && (preset || c.speedCurve)) next = setSpeedCurve(next, id, preset ? { preset: preset.id, points: preset.points.map((pt) => [pt[0], pt[1]] as [number, number]) } : null);
      }
    next = compactMain(next);
  }
  const voice = (VOICE_IDS as readonly string[]).includes(patch.voice ?? "") ? (patch.voice as VoiceKind) : undefined;
  return {
    ...next,
    clips: next.clips.map((c) => {
      if (!ids.has(c.id)) return c;
      let n = c;
      if ((n.type === "video" || n.type === "image") && isNum(patch.motionBlur)) n = { ...n, motionBlur: patch.motionBlur > 0 ? clamp(patch.motionBlur, 0, 1) : undefined };
      if ((n.type === "video" || n.type === "image") && typeof patch.cutout === "boolean") n = { ...n, cutout: patch.cutout || undefined };
      if (n.type === "video" && typeof patch.reverse === "boolean") {
        const reversed = next.assets.find((a) => a.id === (n as VideoClip).assetId)?.madeFrom?.how === "reverse";
        if (reversed !== patch.reverse) n = wish(n, { reverse: true });
      }
      if (n.type === "video" && isNum(patch.stabilize)) n = patch.stabilize >= 1 ? wish(n, { stabilize: clamp(Math.round(patch.stabilize), 1, 3) }) : { ...n, stabilize: undefined };
      if (voice) n = wish(n, { voice });
      if (n.type === "audio" && typeof patch.beats === "boolean") n = patch.beats ? wish(n, { beats: true }) : { ...n, beats: undefined };
      return n;
    }),
  };
}

export function applyPatches(base: Project, patches: RevisePatch[]): PatchOutcome {
  let p = base;
  let applied = 0;
  const warnings: string[] = [];
  const stats: CompileStats = { originalDuration: 0, finalDuration: 0, segments: 0, captions: 0, texts: 0, sfx: 0, music: 0, zooms: 0, stickers: 0, effects: 0 };

  const targets = (patch: RevisePatch) => {
    const ids = new Set(patch.clipIds ?? []);
    return p.clips.filter((c) => ids.has(c.id) || (patch.targetRole && matchesRole(p, c, patch.targetRole)));
  };

  // cuts last-to-first so earlier timestamps stay valid
  const ordered = patches.map(normalizePatch).sort((x, y) => (x.op === "cut" && y.op === "cut" ? (y.start ?? 0) - (x.start ?? 0) : x.op === "cut" ? 1 : y.op === "cut" ? -1 : 0));

  for (const patch of ordered) {
    switch (patch.op) {
      case "update": {
        const ts = targets(patch);
        if (!ts.length) {
          warnings.push(`หาชิ้นที่จะแก้ไม่เจอ (${patch.why})`);
          break;
        }
        const ids = new Set(ts.map((c) => c.id));
        const main = mainTrack(p);
        p = { ...p, clips: p.clips.map((c) => (ids.has(c.id) ? updateOne(c, patch, c.trackId === main.id) : c)) };
        p = wholeClipTools(p, ids, patch);
        if (ts.some((c) => c.trackId === main.id) && (isNum(patch.speed) || isNum(patch.start) || isNum(patch.end))) p = compactMain(p);
        applied += ts.length;
        break;
      }
      case "delete": {
        const ts = targets(patch);
        if (!ts.length) {
          warnings.push(`หาชิ้นที่จะลบไม่เจอ (${patch.why})`);
          break;
        }
        p = removeClips(p, ts.map((c) => c.id));
        applied += ts.length;
        break;
      }
      case "cut": {
        if (!isNum(patch.start) || !isNum(patch.end) || patch.end - patch.start < 0.05) {
          warnings.push("ช่วงที่จะตัดไม่ถูกต้อง");
          break;
        }
        p = rippleCut(p, patch.start, patch.end);
        applied++;
        break;
      }
      case "add": {
        if (!patch.add) break;
        const op = { ...patch.add, timeRef: patch.add.timeRef === "source" ? patch.add.timeRef : patch.add.timeRef || "timeline", why: patch.add.why || patch.why };
        // reuse the EditScript validator for the op (segments are irrelevant here)
        const firstVideo = p.clips.find((c): c is VideoClip => c.type === "video");
        const v = validateScript({ version: 1, summary: "", aspectRatio: p.aspectRatio, filterPreset: "none", sourceVolume: 1, segments: firstVideo ? [{ assetId: firstVideo.assetId, from: 0, to: 1, speed: 1, transition: "none", why: "" }] : [], ops: [op] }, p);
        if (!v.script.ops.length) {
          warnings.push(...v.errors.filter((e) => e.startsWith("ops")));
          break;
        }
        const { entries, total } = entriesFromMain(p);
        p = applyOps(p, v.script.ops, { entries, total, mainId: mainTrack(p).id, understanding: null, defaultAssetId: firstVideo?.assetId ?? "" }, stats, warnings);
        applied++;
        break;
      }
      case "global": {
        if (patch.aspectRatio && ASPECT_SIZES[patch.aspectRatio]) {
          p = { ...p, aspectRatio: patch.aspectRatio };
          applied++;
        }
        if (patch.filterPreset && FILTER_PRESETS[patch.filterPreset]) {
          const f = { ...DEFAULT_FILTER, preset: patch.filterPreset, ...FILTER_PRESETS[patch.filterPreset].values };
          p = { ...p, clips: p.clips.map((c) => (c.type === "video" || c.type === "image" ? { ...c, filter: { ...f } } : c)) };
          applied++;
        }
        break;
      }
    }
  }
  return { project: pruneTracks(p), applied, warnings };
}

/** a value the AI sets becomes one fixed value: its keyframes would otherwise hide the change */
function dropKeys<T extends Clip>(c: T, props: KeyProp[]): T {
  if (!c.keys || !props.some((k) => c.keys?.[k])) return c;
  const keys = { ...c.keys };
  for (const k of props) delete keys[k];
  return { ...c, keys: Object.keys(keys).length ? keys : undefined };
}

function updateOne(c: Clip, patch: RevisePatch, isMain: boolean): Clip {
  let n: Clip = { ...c };
  // timing (main-track clips are positioned by the magnet, so only overlays move freely)
  if (!isMain) {
    const start = isNum(patch.start) ? Math.max(0, patch.start) : n.start;
    const end = isNum(patch.end) ? patch.end : isNum(patch.start) ? start + n.duration : n.start + n.duration;
    if (end - start > 0.1) n = { ...n, start, duration: end - start };
  }
  if ("transform" in n) {
    const t = { ...n.transform };
    if (isNum(patch.x)) t.x = clamp(patch.x / 100, 0, 1);
    if (isNum(patch.y)) t.y = clamp(patch.y / 100, 0, 1);
    if (isNum(patch.scale)) t.scale = clamp(patch.scale, 0.1, 6);
    if (isNum(patch.rotation)) t.rotation = patch.rotation;
    if (isNum(patch.opacity)) t.opacity = clamp(patch.opacity, 0, 1);
    n = dropKeys({ ...n, transform: t } as Clip, (["x", "y", "scale", "rotation", "opacity"] as const).filter((k) => isNum(patch[k])));
  }
  const animatable = n.type === "text" || n.type === "sticker" || n.type === "video" || n.type === "image";
  if (animatable && patch.animationIn) {
    n = { ...n, animationIn: patch.animationIn === "none" ? undefined : ANIMATION_LABELS[patch.animationIn] ? { type: patch.animationIn as AnimationType, duration: 0.3 } : (n as TextClip).animationIn } as Clip;
  }
  if (animatable && patch.animationOut) {
    n = { ...n, animationOut: patch.animationOut === "none" ? undefined : ANIMATION_LABELS[patch.animationOut] ? { type: patch.animationOut as AnimationType, duration: 0.25 } : (n as TextClip).animationOut } as Clip;
  }
  if ((n.type === "text" || n.type === "sticker" || n.type === "image" || (n.type === "video" && !isMain)) && patch.motion && MOTION_LABELS[patch.motion]) {
    n = { ...n, motion: patch.motion === "none" ? undefined : { type: patch.motion as LoopMotionType, ...MOTION_DEFAULTS[patch.motion] } } as Clip;
  }
  if ((n.type === "image" || (n.type === "video" && !isMain)) && patch.frame && FRAME_LABELS[patch.frame]) n = { ...n, frame: patch.frame as ImageFrame } as Clip;
  switch (n.type) {
    case "text": {
      let style = { ...n.style };
      const pid = presetIdOf(patch.preset);
      if (pid) style = { ...TEXT_PRESETS[pid].style, size: style.size };
      if (isNum(patch.size)) style.size = clamp(patch.size, 16, 260);
      if (isNum(patch.sizeMul)) style.size = Math.round(clamp(style.size * patch.sizeMul, 16, 260));
      if (patch.color) style.color = patch.color;
      if (patch.font && patch.font in FONT_META) style.font = patch.font;
      if (isNum(patch.weight)) style.weight = clamp(Math.round(patch.weight / 100) * 100, 300, 900);
      if (patch.background) style.background = patch.background === "none" ? null : patch.background;
      if (patch.strokeColor) style.strokeColor = patch.strokeColor;
      if (isNum(patch.strokeWidth)) style.strokeWidth = clamp(patch.strokeWidth, 0, 24);
      if (patch.highlightColor) style.highlightColor = patch.highlightColor;
      if (typeof patch.underline === "boolean") style.underline = patch.underline;
      if (isNum(patch.arc)) style.arc = clamp(patch.arc, -300, 300);
      n = { ...n, style, text: patch.text?.trim() ? patch.text : n.text, highlights: patch.highlights ?? n.highlights };
      if (patch.text?.trim()) n.name = patch.text.slice(0, 24);
      break;
    }
    case "sticker":
      if (patch.emoji) n = { ...n, emoji: patch.emoji };
      if (isNum(patch.size)) n = { ...n, size: clamp(patch.size, 40, 600) };
      if (isNum(patch.sizeMul)) n = { ...n, size: Math.round(clamp(n.size * patch.sizeMul, 40, 600)) };
      break;
    case "effect":
      if (patch.effect && EFFECT_LABELS[patch.effect]) n = { ...n, effect: patch.effect as EffectKind };
      if (isNum(patch.intensity)) n = { ...n, intensity: clamp(patch.intensity, 0, 1) };
      break;
    case "audio":
    case "video": {
      if (isNum(patch.volume)) n = dropKeys({ ...n, volume: clamp(patch.volume, 0, 1.5) }, ["volume"]);
      if (isNum(patch.volumeMul)) {
        const mul = patch.volumeMul;
        n = { ...n, volume: clamp(n.volume * mul, 0, 1.5) };
        // "louder" or "softer" keeps the rise and fall the keys draw
        if (n.keys?.volume) n = { ...n, keys: { ...n.keys, volume: n.keys.volume.map((k) => ({ ...k, v: clamp(k.v * mul, 0, 1.5) })) } };
      }
      if (typeof patch.muted === "boolean") n = { ...n, muted: patch.muted };
      if (isNum(patch.speed)) {
        const sp = clamp(patch.speed, 0.25, 4);
        // keys stay on the same moments of the footage, as when the speed is changed by hand
        const f = n.speed / sp;
        n = { ...n, duration: (n.duration * n.speed) / sp, speed: sp, keys: scaleKeys(n.keys, f) };
        if (n.type === "video" && n.zoom?.length) n = { ...n, zoom: n.zoom.map((k) => ({ ...k, t: k.t * f })) };
      }
      break;
    }
  }
  return n;
}

/**
 * Pure timeline operations. Every function takes a Project and returns a NEW Project.
 * The UI and the AI compiler both go through these, so a human edit and an AI edit
 * behave identically.
 */
import type { AudioClip, Clip, ImageClip, Marker, MediaAsset, Project, SpeedCurve, Track, TrackKind, VideoClip } from "./types";
import { clipEnd } from "./types";
import { DEFAULT_FILTER, DEFAULT_TRANSFORM } from "./presets";
import { scaleKeys, shiftKeys, transformAt } from "./keyframes";
import { curveAverage, pieceOf, sourceOffset } from "./speed";

export const uid = (p = "id") => `${p}_${crypto.randomUUID().slice(0, 8)}`;
const EPS = 1e-4;

/** `fixedIds` keeps ids deterministic (no crypto) — used for the SSR-safe initial state. */
export function createProject(name = "โปรเจกต์ใหม่", fixedIds = false): Project {
  return {
    id: fixedIds ? "prj_initial" : uid("prj"),
    name,
    aspectRatio: "9:16",
    fps: 30,
    background: "#000000",
    tracks: [
      { id: fixedIds ? "trk_main" : uid("trk"), kind: "video", name: "วิดีโอหลัก", muted: false, hidden: false, locked: false },
      { id: fixedIds ? "trk_audio" : uid("trk"), kind: "audio", name: "เสียง", muted: false, hidden: false, locked: false },
    ],
    clips: [],
    assets: [],
  };
}

export const projectDuration = (p: Project) => p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);

export const mainTrack = (p: Project) => p.tracks.find((t) => t.kind === "video")!;

export const clipsOnTrack = (p: Project, trackId: string) =>
  p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);

export const getAsset = (p: Project, id: string) => p.assets.find((a) => a.id === id);

export function trackKindFor(clip: Pick<Clip, "type">): TrackKind {
  switch (clip.type) {
    case "video":
    case "image":
      return "overlay";
    case "audio":
      return "audio";
    case "text":
    case "sticker":
      return "text";
    case "effect":
      return "effect";
  }
}

const TRACK_NAMES: Record<TrackKind, string> = { video: "วิดีโอ", overlay: "ซ้อนภาพ", text: "ข้อความ", audio: "เสียง", effect: "เอฟเฟกต์" };

function insertTrack(p: Project, kind: TrackKind, name?: string): { project: Project; track: Track } {
  const same = p.tracks.filter((t) => t.kind === kind).length;
  const track: Track = {
    id: uid("trk"),
    kind,
    // the second overlay row reads "ซ้อนภาพ 2", so rows of one kind can be told apart
    name: name ?? (same ? `${TRACK_NAMES[kind]} ${same + 1}` : TRACK_NAMES[kind]),
    muted: false,
    hidden: false,
    locked: false,
  };
  const tracks = [...p.tracks];
  const mainIdx = tracks.findIndex((t) => t.kind === "video");
  let idx: number;
  if (kind === "audio") idx = tracks.length;
  else if (kind === "overlay") idx = mainIdx; // just above main video
  else if (kind === "effect") idx = 0;
  else {
    // text: above overlays, below effects
    const firstNonEffect = tracks.findIndex((t) => t.kind !== "effect");
    idx = firstNonEffect === -1 ? 0 : firstNonEffect;
  }
  tracks.splice(idx, 0, track);
  return { project: { ...p, tracks }, track };
}

/** Adds an empty track (a row, or layer) of this kind in its usual place; overlays go just above the main video. */
export function addTrack(p: Project, kind: Exclude<TrackKind, "video">) {
  return insertTrack(p, kind);
}

/** Removes a track that holds no clips. The main video track always stays. */
export function removeTrack(p: Project, trackId: string): Project {
  const t = p.tracks.find((x) => x.id === trackId);
  if (!t || t.kind === "video" || p.clips.some((c) => c.trackId === trackId)) return p;
  return { ...p, tracks: p.tracks.filter((x) => x.id !== trackId) };
}

/** True when some clip on the main video track covers time t, so a picture dropped there sits over footage. */
export function mainCoversTime(p: Project, t: number) {
  const main = mainTrack(p);
  return p.clips.some((c) => c.trackId === main.id && c.start <= t + EPS && clipEnd(c) > t + EPS);
}

export function isFree(p: Project, trackId: string, start: number, end: number, ignoreId?: string) {
  return !p.clips.some((c) => c.trackId === trackId && c.id !== ignoreId && c.start < end - EPS && clipEnd(c) > start + EPS);
}

/** Finds (or creates) a track where [start,end) is free. */
export function findTrackFor(p: Project, kind: TrackKind, start: number, end: number, preferTrackId?: string) {
  if (preferTrackId) {
    const t = p.tracks.find((x) => x.id === preferTrackId);
    if (t && isFree(p, t.id, start, end)) return { project: p, trackId: t.id };
  }
  const candidates = p.tracks.filter((t) => t.kind === kind && !t.locked);
  // text/overlay tracks: prefer the one closest to main track (search bottom-up)
  const ordered = kind === "text" || kind === "overlay" || kind === "effect" ? [...candidates].reverse() : candidates;
  for (const t of ordered) if (isFree(p, t.id, start, end)) return { project: p, trackId: t.id };
  const { project, track } = insertTrack(p, kind);
  return { project, trackId: track.id };
}

export function addAsset(p: Project, asset: MediaAsset): Project {
  if (p.assets.some((a) => a.id === asset.id)) return p;
  return { ...p, assets: [...p.assets, asset] };
}

/** Adds a clip. If trackId is missing or occupied, a suitable track is found/created. */
/** Omit that distributes over the Clip union (plain Omit collapses it). */
export type NewClip = Clip extends infer C ? (C extends Clip ? Omit<C, "trackId"> & { trackId?: string } : never) : never;

export function addClip(p: Project, clip: NewClip): Project {
  const kind = clip.type === "video" && (!clip.trackId || p.tracks.find((t) => t.id === clip.trackId)?.kind === "video") ? "video" : trackKindFor(clip);
  const r = findTrackFor(p, kind, clip.start, clip.start + clip.duration, clip.trackId);
  return { ...r.project, clips: [...r.project.clips, { ...clip, trackId: r.trackId } as Clip] };
}

/** Appends a media asset to the end of the main video track (CapCut "add to main track"). */
export function appendToMain(p: Project, asset: MediaAsset, opts: { duration?: number } = {}): Project {
  const main = mainTrack(p);
  const end = clipsOnTrack(p, main.id).reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  if (asset.kind === "audio") {
    return addClip(p, makeAudioClip(asset, end));
  }
  const duration = asset.kind === "image" ? opts.duration ?? 3 : asset.duration;
  const clip = asset.kind === "image" ? makeImageClip(asset, end, duration) : makeVideoClip(asset, end);
  return { ...p, clips: [...p.clips, { ...clip, trackId: main.id }] };
}

export function makeVideoClip(asset: MediaAsset, start: number, from = 0, to = asset.duration): Omit<VideoClip, "trackId"> {
  return {
    id: uid("clp"),
    type: "video",
    assetId: asset.id,
    name: asset.name,
    start,
    duration: Math.max(0.05, to - from),
    trimStart: from,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transform: { ...DEFAULT_TRANSFORM },
    fit: "cover",
    filter: { ...DEFAULT_FILTER },
  };
}

export function makeImageClip(asset: MediaAsset, start: number, duration = 3) {
  return {
    id: uid("clp"),
    type: "image" as const,
    assetId: asset.id,
    name: asset.name,
    start,
    duration,
    transform: { ...DEFAULT_TRANSFORM },
    fit: "cover" as const,
    filter: { ...DEFAULT_FILTER },
  };
}

export function makeAudioClip(asset: MediaAsset, start: number, opts: Partial<AudioClip> = {}): Omit<AudioClip, "trackId"> {
  return {
    id: uid("clp"),
    type: "audio",
    assetId: asset.id,
    name: asset.name,
    start,
    duration: asset.duration,
    trimStart: 0,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    ...opts,
  };
}

export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  return { ...p, clips: p.clips.map((c) => (c.id === id ? ({ ...c, ...patch } as Clip) : c)) };
}

/** Closes gaps on the main video track (CapCut "main track magnet"). */
export function compactMain(p: Project): Project {
  const main = mainTrack(p);
  let t = 0;
  const moved = new Map<string, number>();
  for (const c of clipsOnTrack(p, main.id)) {
    moved.set(c.id, t);
    t += c.duration;
  }
  return { ...p, clips: p.clips.map((c) => (moved.has(c.id) ? { ...c, start: moved.get(c.id)! } : c)) };
}

export function removeClips(p: Project, ids: string[], opts: { ripple?: boolean } = {}): Project {
  const main = mainTrack(p);
  const removed = p.clips.filter((c) => ids.includes(c.id));
  let next: Project = { ...p, clips: p.clips.filter((c) => !ids.includes(c.id)) };
  if (opts.ripple ?? removed.some((c) => c.trackId === main.id)) next = compactMain(next);
  return next;
}

/** Splits a clip at timeline time t. Returns [project, leftId, rightId]. */
export function splitClip(p: Project, id: string, t: number): [Project, string | null, string | null] {
  const c = p.clips.find((x) => x.id === id);
  if (!c || t <= c.start + 0.03 || t >= clipEnd(c) - 0.03) return [p, null, null];
  const leftDur = t - c.start;
  const left = { ...c, duration: leftDur } as Clip;
  const right = { ...c, id: uid("clp"), start: t, duration: c.duration - leftDur } as Clip;
  if ("trimStart" in right && "speed" in c) (right as VideoClip).trimStart = c.trimStart + leftDur * c.speed;
  // a speed curve is cut where the clip is cut: each half keeps its own part and the speed that part averaged
  if (c.type === "video" || c.type === "audio") {
    const l = pieceOf(c, 0, leftDur), r = pieceOf(c, leftDur, c.duration);
    if (l && r) {
      Object.assign(left, { speed: l.speed, speedCurve: l.speedCurve });
      Object.assign(right, r);
    }
  }
  // transitions & in-animations belong to the left part; out-animations to the right part
  if ("transition" in right) delete (right as VideoClip).transition;
  if ("animationIn" in right) delete (right as VideoClip).animationIn;
  if ("animationOut" in left) delete (left as VideoClip).animationOut;
  if ("zoom" in c && c.zoom) {
    (left as VideoClip).zoom = c.zoom.filter((k) => k.t <= leftDur);
    (right as VideoClip).zoom = c.zoom.filter((k) => k.t >= leftDur).map((k) => ({ ...k, t: k.t - leftDur }));
  }
  // keyframes stay whole on both halves (shifted on the right one), so each side keeps moving exactly as it did
  if (c.keys) right.keys = shiftKeys(c.keys, -leftDur);
  if (c.type === "audio" || c.type === "video") {
    (left as AudioClip).fadeOut = 0;
    (right as AudioClip).fadeIn = 0;
  }
  return [{ ...p, clips: p.clips.flatMap((x) => (x.id === id ? [left, right] : [x])) }, left.id, right.id];
}

export function splitAt(p: Project, t: number, ids?: string[]): Project {
  const targets = p.clips.filter((c) => c.start < t && clipEnd(c) > t && (!ids || ids.length === 0 || ids.includes(c.id)));
  let next = p;
  for (const c of targets) next = splitClip(next, c.id, t)[0];
  return next;
}

/** Max source duration available for a media clip from its trimStart (Infinity for looped / non-media). */
export function maxSourceDuration(p: Project, c: Clip) {
  if (c.type !== "video" && c.type !== "audio") return Infinity;
  if (c.type === "audio" && c.loop) return Infinity;
  const a = getAsset(p, c.assetId);
  if (!a || !a.duration) return Infinity;
  return (a.duration - c.trimStart) / c.speed;
}

/** Trims a clip edge to timeline time t. */
export function trimClip(p: Project, id: string, edge: "start" | "end", t: number): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  const MIN = 0.1;
  if (edge === "end") {
    const dur = Math.max(MIN, Math.min(t - c.start, maxSourceDuration(p, c)));
    // a shorter clip keeps the part of its speed curve it still shows; a longer one stretches the curve
    const kept = (c.type === "video" || c.type === "audio") && dur < c.duration ? pieceOf(c, 0, dur) : null;
    return updateClip(p, id, { duration: dur, ...(kept ? { speed: kept.speed, speedCurve: kept.speedCurve } : {}) } as Partial<Clip>);
  }
  const end = clipEnd(c);
  let newStart = Math.min(t, end - MIN);
  newStart = Math.max(0, newStart);
  if (c.type === "video" || c.type === "audio") {
    const delta = newStart - c.start;
    let trimStart = c.trimStart + delta * c.speed;
    if (trimStart < 0) {
      newStart -= trimStart / c.speed;
      trimStart = 0;
    }
    const moved = newStart - c.start;
    const kept = moved > 0 ? pieceOf(c, moved, c.duration) : null;
    if (kept) trimStart = kept.trimStart;
    const zoom = c.type === "video" && c.zoom?.length ? c.zoom.map((k) => ({ ...k, t: k.t - moved })).filter((k) => k.t >= -EPS) : undefined;
    const keys = c.keys ? { keys: shiftKeys(c.keys, -moved) } : {};
    return updateClip(p, id, { start: newStart, duration: end - newStart, trimStart, ...(kept ? { speed: kept.speed, speedCurve: kept.speedCurve } : {}), ...(zoom ? { zoom } : {}), ...keys } as Partial<Clip>);
  }
  // the start edge moved, what is on screen at each moment did not: keys move the other way by the same amount
  return updateClip(p, id, { start: newStart, duration: end - newStart, ...(c.keys ? { keys: shiftKeys(c.keys, c.start - newStart) } : {}) });
}

export function setSpeed(p: Project, id: string, speed: number): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c || (c.type !== "video" && c.type !== "audio")) return p;
  const s = Math.max(0.25, Math.min(4, speed));
  const sourceLen = c.duration * c.speed;
  // keys (and zoom keys) stay on the same moments of the footage
  const f = c.speed / s;
  const timed: Partial<VideoClip> = {};
  if (c.keys) timed.keys = scaleKeys(c.keys, f);
  if (c.type === "video" && c.zoom?.length) timed.zoom = c.zoom.map((k) => ({ ...k, t: k.t * f }));
  return updateClip(p, id, { speed: s, duration: sourceLen / s, ...timed } as Partial<Clip>);
}

/**
 * Puts a speed curve on a clip, or takes it off (null). The numbers on the curve are the speeds themselves, so the
 * clip's average speed becomes the curve's average and its length follows; the stretch of file it shows stays.
 * Taking the curve off leaves the clip at that average speed.
 */
export function setSpeedCurve(p: Project, id: string, curve: SpeedCurve | null): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c || (c.type !== "video" && c.type !== "audio")) return p;
  if (!curve) {
    const { speedCurve: _gone, ...rest } = c;
    void _gone;
    return { ...p, clips: p.clips.map((x) => (x.id === id ? (rest as Clip) : x)) };
  }
  const s = Math.max(0.1, Math.min(10, curveAverage(curve)));
  const sourceLen = c.duration * c.speed;
  const f = c.speed / s;
  const timed: Partial<VideoClip> = {};
  if (c.keys) timed.keys = scaleKeys(c.keys, f);
  if (c.type === "video" && c.zoom?.length) timed.zoom = c.zoom.map((k) => ({ ...k, t: k.t * f }));
  return updateClip(p, id, { speed: s, duration: sourceLen / s, speedCurve: curve, ...timed } as Partial<Clip>);
}

/** Moves every clip on a track that starts at or after `from` later by `by` seconds. */
export function shiftTrack(p: Project, trackId: string, from: number, by: number): Project {
  return { ...p, clips: p.clips.map((c) => (c.trackId === trackId && c.start >= from - EPS ? { ...c, start: c.start + by } : c)) };
}

/**
 * Puts a clip on the main track at `at`, pushing later clips along (the main track never
 * overlaps). When `at` falls inside a clip the new one goes after it.
 */
export function insertOnMain(p: Project, clip: Clip, at: number): Project {
  const main = mainTrack(p);
  const inside = clipsOnTrack(p, main.id).find((c) => c.start < at - EPS && clipEnd(c) > at + EPS);
  const start = Math.max(0, inside ? clipEnd(inside) : at);
  const shifted = shiftTrack(p, main.id, start, clip.duration);
  return { ...shifted, clips: [...shifted.clips, { ...clip, trackId: main.id, start } as Clip] };
}

export function duplicateClip(p: Project, id: string): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  const copy = { ...structuredClone(c), id: uid("clp"), start: clipEnd(c) } as Clip;
  if (c.trackId === mainTrack(p).id) return insertOnMain(p, copy, copy.start);
  return addClip(p, { ...copy, trackId: c.trackId });
}

/**
 * Pastes copies of `clips` so the earliest one starts at `at`, keeping their spacing.
 * Returns the new project and the ids of the pasted clips.
 */
export function pasteClips(p: Project, clips: Clip[], at: number): [Project, string[]] {
  if (!clips.length) return [p, []];
  const first = Math.min(...clips.map((c) => c.start));
  const ids: string[] = [];
  let next = p;
  for (const src of [...clips].sort((a, b) => a.start - b.start)) {
    if ("assetId" in src && !next.assets.some((a) => a.id === src.assetId)) continue; // its media is gone
    const copy = { ...structuredClone(src), id: uid("clp"), start: Math.max(0, at + (src.start - first)) } as Clip;
    const track = next.tracks.find((t) => t.id === src.trackId);
    if (track?.kind === "video" && !track.locked) next = insertOnMain(next, copy, copy.start);
    else next = addClip(next, { ...copy, trackId: track && !track.locked ? track.id : undefined });
    ids.push(copy.id);
  }
  return [next, ids];
}

/**
 * Cuts away the part of each clip before (`side: "left"`) or after (`"right"`) timeline time t.
 * Clips that do not span t are left alone.
 */
export function cutSide(p: Project, ids: string[], t: number, side: "left" | "right"): Project {
  let next = p;
  for (const id of ids) {
    const c = next.clips.find((x) => x.id === id);
    if (!c || t <= c.start + 0.03 || t >= clipEnd(c) - 0.03) continue;
    next = trimClip(next, id, side === "left" ? "start" : "end", t);
  }
  return next;
}

/**
 * Holds one frame: splits the clip at t and puts a still picture of that moment between
 * the two halves, pushing what follows on that track later. `still` is the picture asset
 * made from the frame. Returns the new project and the still clip's id.
 */
export function insertFreeze(p: Project, clipId: string, t: number, still: MediaAsset, duration = 3): [Project, string | null] {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || c.type !== "video") return [p, null];
  const at = Math.max(c.start, Math.min(clipEnd(c), t));
  let next = addAsset(p, still);
  if (at > c.start + 0.03 && at < clipEnd(c) - 0.03) next = splitClip(next, c.id, at)[0];
  next = shiftTrack(next, c.trackId, at, duration);
  const hold: ImageClip = {
    id: uid("clp"),
    trackId: c.trackId,
    type: "image",
    assetId: still.id,
    name: still.name,
    start: at,
    duration,
    // where the picture is at that moment, when its position or size moves
    transform: { ...transformAt(c, at - c.start) },
    fit: c.fit,
    filter: { ...c.filter },
    ...(c.chroma ? { chroma: { ...c.chroma } } : {}),
    ...(c.mask ? { mask: { ...c.mask } } : {}),
    ...(c.flipH ? { flipH: true } : {}),
    ...(c.flipV ? { flipV: true } : {}),
    ...(c.crop ? { crop: { ...c.crop } } : {}),
    ...(c.blend ? { blend: c.blend } : {}),
  };
  return [{ ...next, clips: [...next.clips, hold] }, hold.id];
}

export function addMarker(p: Project, t: number, label?: string): Project {
  const markers = p.markers ?? [];
  if (markers.some((m) => Math.abs(m.t - t) < 0.02)) return p;
  const m: Marker = { id: uid("mrk"), t: Math.max(0, t), ...(label ? { label } : {}) };
  return { ...p, markers: [...markers, m].sort((a, b) => a.t - b.t) };
}

export function updateMarker(p: Project, id: string, patch: Partial<Omit<Marker, "id">>): Project {
  return { ...p, markers: (p.markers ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)).sort((a, b) => a.t - b.t) };
}

export function removeMarker(p: Project, id: string): Project {
  return { ...p, markers: (p.markers ?? []).filter((m) => m.id !== id) };
}

/** Removes tracks that are empty (except the main video track and one audio track). */
export function pruneTracks(p: Project): Project {
  const used = new Set(p.clips.map((c) => c.trackId));
  let keptAudio = false;
  const tracks = p.tracks.filter((t) => {
    if (t.kind === "video") return true;
    if (used.has(t.id)) {
      if (t.kind === "audio") keptAudio = true;
      return true;
    }
    return false;
  });
  if (!keptAudio && !tracks.some((t) => t.kind === "audio")) {
    const audio = p.tracks.find((t) => t.kind === "audio");
    if (audio) tracks.push(audio);
  }
  return { ...p, tracks };
}

/** Source time inside a media clip for timeline time t. */
export function sourceTimeAt(c: { start: number; trimStart: number; speed: number; duration?: number; speedCurve?: SpeedCurve }, t: number) {
  if (c.speedCurve && c.duration) return c.trimStart + sourceOffset({ speed: c.speed, duration: c.duration, speedCurve: c.speedCurve }, t - c.start);
  return c.trimStart + (t - c.start) * c.speed;
}

/** where the beats found in a sound clip fall on the timeline (only the part of the file the clip plays) */
export function beatTimes(c: AudioClip): number[] {
  if (!c.beats?.length || c.speed <= 0) return [];
  const out: number[] = [];
  for (const b of c.beats) {
    const t = c.start + (b - c.trimStart) / c.speed;
    if (t >= c.start - EPS && t <= c.start + c.duration + EPS) out.push(t);
  }
  return out;
}

export function snapPoints(p: Project, exclude: string[] = []) {
  const pts = new Set<number>([0]);
  for (const m of p.markers ?? []) pts.add(m.t);
  for (const c of p.clips) {
    if (exclude.includes(c.id)) continue;
    pts.add(c.start);
    pts.add(clipEnd(c));
    if (c.type === "audio") for (const t of beatTimes(c)) pts.add(t);
  }
  return [...pts];
}

/** how far the two layers of a parallax move apart, per strength (0 light, 1 medium, 2 strong) */
const PARALLAX = [0.06, 0.1, 0.15];

/**
 * Depth from one clip: a copy with its background removed goes on a new row above and grows towards the viewer,
 * while the clip itself eases back. Returns the project unchanged when the clip has no picture.
 */
export function makeParallax(p: Project, clipId: string, strength: number, note?: string): Project {
  const clip = p.clips.find((c) => c.id === clipId);
  if (!clip || (clip.type !== "video" && clip.type !== "image")) return p;
  const a = PARALLAX[Math.max(0, Math.min(2, Math.round(strength)))];
  const move = <C extends VideoClip | ImageClip>(c: C, from: number, to: number): C => ({ ...c, keys: { ...(c.keys ?? {}), scale: [{ t: 0, v: from }, { t: c.duration, v: to }] } });
  const front = { ...clip, id: uid("clp"), cutout: true, transition: undefined, animationIn: undefined, animationOut: undefined, todo: undefined, aiNote: note, name: `${clip.name ?? "คลิป"} (คนด้านหน้า)` } as VideoClip | ImageClip;
  if (front.type === "video") Object.assign(front, { muted: true, stabilize: clip.type === "video" ? clip.stabilize : undefined });
  const r = addTrack(p, "overlay");
  return {
    ...r.project,
    clips: [...r.project.clips.map((c) => (c.id === clipId ? ({ ...move(c as VideoClip | ImageClip, 1 + a, 1 + a * 0.35), cutout: undefined } as Clip) : c)), { ...move(front, 1, 1 + a), trackId: r.track.id } as Clip],
  };
}

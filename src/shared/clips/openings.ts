/**
 * New versions of a finished clip, built as editor projects:
 *   - openings for ads: the clip's own best line first, or a new text on the opening
 *   - one body with several filmed openings (the creator films the openings, the body stays)
 *   - a 3:4 version for Lemon8
 * Each one is an ordinary project, so it can also be opened and changed in the editor.
 *
 * Pure: the browser (variants.ts) and the API (POST /v1/edit/openings, /takes, /lemon8) run this same file.
 */
import { chunkCaption } from "../ai/compiler";
import { libraryAssetFromItem } from "../ai/library-asset";
import { addAsset, addClip, createProject, makeAudioClip, makeVideoClip, uid } from "../editor/ops";
import { DEFAULT_FILTER, DEFAULT_TRANSFORM, textPreset } from "../editor/presets";
import { ASPECT_SIZES, clipEnd, type AspectRatio, type MediaAsset, type Project, type TextClip, type VideoClip } from "../editor/types";
import { findLibraryItem } from "../library/catalog";

/** the frame shape closest to a file's own */
export function nearestAspect(width: number, height: number): AspectRatio {
  if (!width || !height) return "9:16";
  const want = Math.log(width / height);
  const off = ([, s]: [AspectRatio, { w: number; h: number }]) => Math.abs(Math.log(s.w / s.h) - want);
  return (Object.entries(ASPECT_SIZES) as [AspectRatio, { w: number; h: number }][]).sort((a, b) => off(a) - off(b))[0][0];
}

export interface Line {
  from: number;
  to: number;
  text: string;
}

const HEADLINE_SEC = 2.6;

/** words on the clip in one of the editor's text looks */
export function textOn(content: string, preset: string, start: number, end: number, y: number): Omit<TextClip, "trackId"> {
  const p = textPreset(preset);
  return {
    id: uid("clp"),
    type: "text",
    text: content,
    role: p.role,
    style: { ...p.style },
    transform: { ...DEFAULT_TRANSFORM, y },
    start,
    duration: Math.max(0.3, end - start),
    animationIn: { type: p.role === "caption" ? "fade" : "pop", duration: p.role === "caption" ? 0.1 : 0.3 },
    ...(p.role === "caption" ? {} : { animationOut: { type: "fade", duration: 0.2 } }),
  };
}

function sound(p: Project, id: string, at: number): Project {
  const item = findLibraryItem(id);
  if (!item) return p;
  const asset = libraryAssetFromItem(item);
  return addClip(addAsset(p, asset), makeAudioClip(asset, Math.max(0, at), { role: "sfx", volume: (item.meta?.recommendedVolume ?? 0.8) * 0.8 }));
}

const PUNCH: VideoClip["zoom"] = [
  { t: 0, scale: 1, x: 0.5, y: 0.45 },
  { t: 0.22, scale: 1.12, x: 0.5, y: 0.45 },
];

/** what is said, as captions on the timeline; long lines are split where Thai words end */
function captions(p: Project, lines: Line[], offset: number): Project {
  for (const l of lines) {
    const parts = chunkCaption(l.text, 16);
    const chars = parts.reduce((s, x) => s + x.length, 0) || 1;
    let at = l.from;
    for (const part of parts) {
      const len = ((l.to - l.from) * part.length) / chars;
      p = addClip(p, textOn(part, "caption-punchy", at + offset, at + offset + len, 0.72));
      at += len;
    }
  }
  return p;
}

/** the lines shown as captions in a project, as seconds on the finished clip */
export function linesOf(p: Project): Line[] {
  return p.clips
    .filter((c): c is TextClip => c.type === "text" && c.role === "caption")
    .sort((a, b) => a.start - b.start)
    .map((c) => ({ from: +c.start.toFixed(2), to: +clipEnd(c).toFixed(2), text: c.text.replace(/\s+/g, " ").trim() }))
    .filter((l) => l.text);
}

/** caption pieces joined back into sentences: the AI picks whole lines, not three-word pieces */
export function sentences(lines: Line[], max = 6): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last && l.from - last.to < 0.35 && l.to - last.from <= max) {
      last.text += l.text;
      last.to = l.to;
    } else out.push({ ...l });
  }
  return out;
}

/**
 * The clip with a new opening. With a time range, that moment plays first with a small zoom and
 * the whole clip follows; without one only the words on the opening change.
 */
export function openingProject(clip: MediaAsset, o: { headline: string; from: number; to: number; name: string }): Project {
  const teaser = o.to - o.from >= 0.6;
  let p: Project = { ...createProject(o.name), aspectRatio: nearestAspect(clip.width ?? 0, clip.height ?? 0), assets: [clip] };
  let at = 0;
  if (teaser) {
    const c = makeVideoClip(clip, 0, Math.max(0, o.from), Math.min(clip.duration, o.to));
    p = addClip(p, { ...c, zoom: PUNCH });
    at = c.duration;
  }
  const body = makeVideoClip(clip, at);
  p = addClip(p, teaser ? { ...body, transition: { type: "whip", duration: 0.25 } } : { ...body, zoom: PUNCH });
  if (o.headline) {
    p = addClip(p, textOn(o.headline, "title-tiktok", 0, Math.min(HEADLINE_SEC, teaser ? Math.max(1.2, at) : HEADLINE_SEC), 0.2));
    p = sound(p, "pop-clean", 0.05);
  }
  return teaser ? sound(p, "whoosh-snap", at - 0.08) : p;
}

/** the editable project with new words on its opening: the old opening title makes room for them */
export function retitled(p: Project, headline: string, name: string): Project {
  const clips = p.clips.filter((c) => !(c.type === "text" && c.role !== "caption" && c.start < 1.2 && c.duration < 6));
  const next = addClip({ ...p, id: uid("prj"), name, clips }, textOn(headline, "title-tiktok", 0, HEADLINE_SEC, 0.2));
  return sound(next, "pop-clean", 0.05);
}

/** a filmed opening, then the body of the finished clip from `bodyFrom` on */
export function takeProject(o: { take: MediaAsset; from: number; to: number; lines: Line[]; headline: string; body: MediaAsset; bodyFrom: number; name: string }): Project {
  let p: Project = { ...createProject(o.name), aspectRatio: nearestAspect(o.body.width ?? 0, o.body.height ?? 0), assets: [o.take, o.body] };
  const open = makeVideoClip(o.take, 0, Math.max(0, o.from), Math.min(o.take.duration, o.to));
  p = addClip(p, { ...open, zoom: PUNCH });
  p = addClip(p, { ...makeVideoClip(o.body, open.duration, Math.min(o.bodyFrom, Math.max(0, o.body.duration - 1))), transition: { type: "whip", duration: 0.25 } });
  p = captions(
    p,
    o.lines.filter((l) => l.to > o.from && l.from < o.to).map((l) => ({ ...l, from: Math.max(l.from, o.from), to: Math.min(l.to, o.to) })),
    -o.from,
  );
  if (o.headline) {
    p = addClip(p, textOn(o.headline, "title-tiktok", 0, Math.min(HEADLINE_SEC, open.duration), 0.2));
    p = sound(p, "pop-clean", 0.05);
  }
  return sound(p, "whoosh-snap", open.duration - 0.08);
}

/** three openings filmed in one file: the two longest pauses that leave usable pieces are the cuts */
export function splitTakes(duration: number, silences: { start: number; end: number }[], n = 3): { from: number; to: number }[] {
  const minLen = Math.min(1.2, duration / (n * 2));
  const cuts: { start: number; end: number }[] = [];
  for (const s of [...silences].sort((a, b) => b.end - b.start - (a.end - a.start))) {
    if (cuts.length === n - 1) break;
    const next = [...cuts, s].sort((a, b) => a.start - b.start);
    const edges = [{ start: 0, end: 0 }, ...next, { start: duration, end: duration }];
    if (edges.slice(1).every((e, i) => e.start - edges[i].end >= minLen)) cuts.splice(0, cuts.length, ...next);
  }
  // not enough pauses: equal parts, for the creator to adjust
  if (cuts.length < n - 1) return Array.from({ length: n }, (_, i) => ({ from: +((duration * i) / n).toFixed(1), to: +((duration * (i + 1)) / n).toFixed(1) }));
  const edges = [{ start: 0, end: 0 }, ...cuts, { start: duration, end: duration }];
  return edges.slice(1).map((e, i) => ({ from: +Math.max(0, edges[i].end - 0.08).toFixed(1), to: +Math.min(duration, e.start + 0.12).toFixed(1) }));
}

/**
 * 3:4 for Lemon8. From the project, the pictures fill the new frame and the text stays inside it.
 * From a finished clip, the whole clip stays visible over a soft copy of itself, so burned-in
 * captions are never cut off.
 */
export function lemon8Project(src: { project: Project } | { clip: MediaAsset }, name: string): Project {
  if ("project" in src) return { ...src.project, id: uid("prj"), name, aspectRatio: "3:4" };
  const { clip } = src;
  const base: Project = { ...createProject(name), aspectRatio: "3:4", assets: [clip] };
  const back = { ...makeVideoClip(clip, 0), muted: true, filter: { ...DEFAULT_FILTER, blur: 28, brightness: 0.72 }, transform: { ...DEFAULT_TRANSFORM, scale: 1.1 } };
  const withBack = addClip(base, back);
  return addClip({ ...withBack, tracks: [{ id: "trk_over", kind: "overlay", name: "ซ้อนภาพ", muted: false, hidden: false, locked: false }, ...withBack.tracks] }, { ...makeVideoClip(clip, 0), trackId: "trk_over", fit: "contain" });
}

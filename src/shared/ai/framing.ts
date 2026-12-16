/**
 * Where the 9:16 window sits on footage that is wider than the frame.
 *
 * Filling the frame always took the middle of the picture, so a product held out to one side was cut
 * in half (measured on a 904×1262 clip: the tube at the right edge lost up to half its width for 30 s).
 * The analysis says which part of each scene has to stay visible; this slides the window just far
 * enough to hold it, and otherwise leaves the picture where it was.
 *
 * Pure: no project store, no DOM.
 */
import type { PropKey } from "../editor/types";
import type { VideoUnderstanding } from "./contracts";

export interface FramingEntry {
  assetId: string;
  from: number;
  to: number;
  speed: number;
  tlStart: number;
}

export interface Framing {
  /** horizontal centre of the footage in the frame (0.5 = the plain centre crop) */
  x: number;
  /** only when what has to stay visible changes sides inside one uninterrupted shot */
  keys?: PropKey[];
}

/** air kept between the subject and the edge, as a share of the source width */
const AIR = 0.015;
/** scene notes differ by a few percent from one to the next: inside a shot, a miss this small does not move the picture */
const TOLERANCE = 0.03;
/** scene notes shorter than this inside a clip do not move the picture */
const MIN_PIECE = 0.8;
/** how long the picture takes to slide when it has to move inside a shot */
const SLIDE = 0.5;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** the part of a scene that has to stay visible as shares of the source width, or null when the analysis does not say */
export function keepSpan(sc: { keepLeft?: number; keepRight?: number }): { a: number; b: number } | null {
  const { keepLeft: l, keepRight: r } = sc;
  if (typeof l !== "number" || typeof r !== "number" || !Number.isFinite(l) || !Number.isFinite(r)) return null;
  const a = clamp(Math.min(l, r) / 1000, 0, 1),
    b = clamp(Math.max(l, r) / 1000, 0, 1);
  // a sliver is a misread, and "the whole width" asks for nothing
  return b - a < 0.08 || b - a > 0.98 ? null : { a, b };
}

/** where in the frame (0–1) a share of the source width ends up for a given framing */
const onScreen = (share: number, x: number, visible: number) => x + (share - 0.5) / visible;

/**
 * One framing per kept piece, in playing order. `aspectOf` gives width ÷ height of a source file.
 * The window moves as little as possible: it stays put while the next scene is still held whole.
 */
export function frameEntries(entries: FramingEntry[], aspectOf: (assetId: string) => number | null, frameAspect: number, understanding: VideoUnderstanding | null): (Framing | null)[] {
  /** left edge of the window at the end of the previous piece, per file */
  const last = new Map<string, number>();
  return entries.map((e) => {
    const aspect = aspectOf(e.assetId);
    if (!aspect || aspect <= frameAspect * 1.02) return null;
    const scenes = understanding?.find((u) => u.assetId === e.assetId)?.scenes ?? [];
    const visible = frameAspect / aspect;
    const slack = 1 - visible;
    const length = e.to - e.from;
    const pieces = scenes
      .map((sc) => ({ start: Math.max(sc.start, e.from), end: Math.min(sc.end, e.to), span: keepSpan(sc) }))
      .filter((p) => p.span && p.end - p.start >= Math.min(MIN_PIECE, length * 0.5))
      .sort((p, q) => p.start - q.start)
      .map((p) => {
        const lo = p.span!.b + AIR - visible,
          hi = p.span!.a - AIR;
        // wider than the frame: share the loss between both sides
        if (lo > hi) return { ...p, lo: clamp((lo + hi) / 2, 0, slack), hi: clamp((lo + hi) / 2, 0, slack) };
        return { ...p, lo: clamp(lo, 0, slack), hi: clamp(hi, 0, slack) };
      });
    const before = last.get(e.assetId) ?? slack / 2;
    if (!pieces.length) return before === slack / 2 ? null : { x: 0.5 + (0.5 - (before + visible / 2)) / visible };

    // scenes one window can hold together are held together, so the picture rarely has to move inside a shot
    const groups: { start: number; lo: number; hi: number }[] = [];
    for (const p of pieces) {
      const g = groups[groups.length - 1];
      if (g && Math.max(g.lo, p.lo) <= Math.min(g.hi, p.hi)) {
        g.lo = Math.max(g.lo, p.lo);
        g.hi = Math.min(g.hi, p.hi);
      } else groups.push({ start: p.start, lo: p.lo, hi: p.hi });
    }
    let left = before;
    const stops = groups.map((g, i) => {
      // a cut hides the move, so the picture is set exactly there
      const spare = i === 0 ? 0 : TOLERANCE;
      if (left < g.lo - spare || left > g.hi + spare) left = clamp(left, g.lo, g.hi);
      return { at: (g.start - e.from) / e.speed, x: 0.5 + (0.5 - (left + visible / 2)) / visible };
    });
    last.set(e.assetId, left);

    const moves = stops.filter((s, i) => i > 0 && Math.abs(s.x - stops[i - 1].x) > 0.01);
    if (!moves.length) return { x: stops[0].x };
    const duration = length / e.speed;
    const keys: PropKey[] = [];
    let held = stops[0].x;
    for (const m of moves) {
      // arrive as the new scene begins; two moves never overlap
      const t0 = Math.max(keys.length ? keys[keys.length - 1].t + 0.05 : 0, m.at - SLIDE / 2);
      const t1 = Math.min(duration, t0 + SLIDE);
      if (t1 - t0 < 0.1) continue;
      keys.push({ t: t0, v: held, ease: "in-out" }, { t: t1, v: m.x });
      held = m.x;
    }
    return { x: stops[0].x, ...(keys.length ? { keys } : {}) };
  });
}

/**
 * What has to stay visible at one moment of the timeline, in frame shares, so a zoom can be
 * anchored without pushing it out again.
 */
export function keepOnScreen(t: number, entries: FramingEntry[], framings: (Framing | null)[], aspectOf: (assetId: string) => number | null, frameAspect: number, understanding: VideoUnderstanding | null): { a: number; b: number } | null {
  const i = entries.findIndex((e) => t >= e.tlStart - 1e-6 && t < e.tlStart + (e.to - e.from) / e.speed);
  if (i < 0) return null;
  const e = entries[i];
  const aspect = aspectOf(e.assetId);
  if (!aspect) return null;
  const at = e.from + (t - e.tlStart) * e.speed;
  const sc = understanding?.find((u) => u.assetId === e.assetId)?.scenes?.find((s) => at >= s.start && at < s.end);
  const span = sc ? keepSpan(sc) : null;
  if (!span) return null;
  const visible = Math.min(1, frameAspect / aspect);
  const f = framings[i];
  const keys = f?.keys;
  const lt = t - e.tlStart;
  const x = keys?.length ? ([...keys].reverse().find((k) => k.t <= lt) ?? keys[0]).v : (f?.x ?? 0.5);
  return { a: clamp(onScreen(span.a, x, visible), 0, 1), b: clamp(onScreen(span.b, x, visible), 0, 1) };
}

/** zoom centre that keeps a–b inside the frame at this scale, as close to the wanted centre as possible */
export function zoomCentre(want: number, scale: number, keep: { a: number; b: number } | null): number {
  if (!keep || scale <= 1.001) return want;
  const lo = (keep.b * scale - 1) / (scale - 1),
    hi = (keep.a * scale) / (scale - 1);
  return lo > hi ? want : clamp(want, clamp(lo, 0, 1), clamp(hi, 0, 1));
}

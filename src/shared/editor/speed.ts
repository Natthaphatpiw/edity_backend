// Speed that changes along a clip. Shared by the preview, the exporter and the AI compiler.
// The clip's `speed` is its average: length on the timeline and the stretch of the file stay as they are without a curve.
import type { SpeedCurve, SpeedPoint } from "./types";

export const SPEED_CURVE_MIN = 0.1;
export const SPEED_CURVE_MAX = 10;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** points in order, inside their limits, with one at each end */
export function cleanPoints(points: readonly SpeedPoint[] | undefined): SpeedPoint[] {
  const ps = (points ?? [])
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p) => [clamp(p[0], 0, 1), clamp(p[1], SPEED_CURVE_MIN, SPEED_CURVE_MAX)] as SpeedPoint)
    .sort((a, b) => a[0] - b[0]);
  if (ps.length === 0) return [[0, 1], [1, 1]];
  if (ps[0][0] > 0) ps.unshift([0, ps[0][1]]);
  if (ps[ps.length - 1][0] < 1) ps.push([1, ps[ps.length - 1][1]]);
  return ps;
}

/** the curve's height at x (straight lines between points) */
function heightAt(ps: SpeedPoint[], x: number) {
  if (x <= 0) return ps[0][1];
  if (x >= 1) return ps[ps.length - 1][1];
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1], b = ps[i];
    if (x <= b[0]) return b[0] - a[0] < 1e-9 ? b[1] : a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
  }
  return ps[ps.length - 1][1];
}

/** area under the curve from 0 to x */
function areaTo(ps: SpeedPoint[], x: number) {
  let sum = 0;
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1], b = ps[i];
    if (x <= a[0]) break;
    const end = Math.min(x, b[0]);
    sum += ((a[1] + heightAt(ps, end)) / 2) * (end - a[0]);
  }
  return sum;
}

/** the curve's own average speed: what a clip's `speed` becomes when the curve's numbers are meant as they read */
export const curveAverage = (curve: SpeedCurve) => areaTo(cleanPoints(curve.points), 1);

/**
 * How much of the clip's stretch of file has played at x (0..1 along the clip): 0 at its start, 1 at its end.
 * Past either end it goes on at the speed of that end (a clip going out in a transition keeps moving).
 */
export function curveShare(curve: SpeedCurve, x: number) {
  const ps = cleanPoints(curve.points);
  const all = areaTo(ps, 1);
  if (x <= 0) return (x * ps[0][1]) / all;
  if (x >= 1) return 1 + ((x - 1) * ps[ps.length - 1][1]) / all;
  return areaTo(ps, x) / all;
}

type Timed = { speed: number; duration: number; speedCurve?: SpeedCurve };

/** seconds of file played, lt seconds into the clip */
export function sourceOffset(c: Timed, lt: number) {
  if (!c.speedCurve || c.duration <= 0) return lt * c.speed;
  return c.speed * c.duration * curveShare(c.speedCurve, lt / c.duration);
}

/** the speed at that moment of the clip */
export function speedAt(c: Timed, lt: number) {
  if (!c.speedCurve || c.duration <= 0) return c.speed;
  const ps = cleanPoints(c.speedCurve.points);
  return (c.speed * heightAt(ps, clamp(lt / c.duration, 0, 1))) / areaTo(ps, 1);
}

/** the part of a curve between x0 and x1, stretched back over 0..1 */
export function sliceCurve(curve: SpeedCurve, x0: number, x1: number): SpeedCurve {
  const ps = cleanPoints(curve.points);
  const a = clamp(x0, 0, 1), b = clamp(x1, 0, 1);
  if (b - a < 1e-6) return { points: [[0, heightAt(ps, a)], [1, heightAt(ps, a)]] };
  const inner = ps.filter((p) => p[0] > a + 1e-6 && p[0] < b - 1e-6).map((p) => [(p[0] - a) / (b - a), p[1]] as SpeedPoint);
  const round = (p: SpeedPoint) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e3) / 1e3] as SpeedPoint;
  return { points: [[0, heightAt(ps, a)] as SpeedPoint, ...inner, [1, heightAt(ps, b)] as SpeedPoint].map(round) };
}

/**
 * What a piece of a clip (from a to b seconds into it) needs so that it shows exactly what it showed inside the whole clip.
 * Returns null when the clip has no curve: the plain sums are right then.
 */
export function pieceOf(c: Timed & { trimStart: number }, a: number, b: number): { trimStart: number; speed: number; speedCurve: SpeedCurve } | null {
  if (!c.speedCurve || c.duration <= 0 || b - a <= 1e-6) return null;
  const from = sourceOffset(c, a), to = sourceOffset(c, b);
  return { trimStart: c.trimStart + from, speed: (to - from) / (b - a), speedCurve: sliceCurve(c.speedCurve, a / c.duration, b / c.duration) };
}

export interface SpeedPreset {
  id: string;
  label: string;
  points: SpeedPoint[];
}

/** ready-made curves: the numbers are the speed at that point of the clip */
export const SPEED_PRESETS: SpeedPreset[] = [
  { id: "montage", label: "มอนทาจ", points: [[0, 1], [0.25, 3], [0.5, 0.5], [0.75, 3], [1, 1]] },
  { id: "hero", label: "ฮีโร่", points: [[0, 3], [0.3, 3], [0.42, 0.4], [0.58, 0.4], [0.7, 3], [1, 3]] },
  { id: "bullet", label: "บูลเล็ต", points: [[0, 4], [0.36, 4], [0.45, 0.3], [0.55, 0.3], [0.64, 4], [1, 4]] },
  { id: "jump", label: "จัมป์", points: [[0, 0.6], [0.4, 0.6], [0.5, 5], [0.6, 0.6], [1, 0.6]] },
  { id: "flash-in", label: "เร่งตอนเข้า", points: [[0, 4], [0.3, 4], [0.5, 1], [1, 1]] },
  { id: "flash-out", label: "เร่งตอนออก", points: [[0, 1], [0.5, 1], [0.7, 4], [1, 4]] },
];

export const speedPreset = (id: string | undefined) => SPEED_PRESETS.find((p) => p.id === id);

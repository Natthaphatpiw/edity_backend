/**
 * Keyframes: one interpolation for the preview, the exporter and the sound, plus the pure edits
 * the inspector and the timeline make. Key times are seconds from the clip's start.
 */
import type { Clip, ClipKeys, EaseCurve, KeyEase, KeyProp, PropKey, Transform } from "./types";
import { cleanCurve, easeValue } from "./easing";

/** two keys closer than this are the same key (a quarter of a frame at 60 fps, so keys on neighbouring frames stay apart) */
export const KEY_EPS = 0.004;

export const TRANSFORM_PROPS = ["x", "y", "scale", "rotation", "opacity"] as const;
export type TransformProp = (typeof TRANSFORM_PROPS)[number];

const LIMITS: Record<KeyProp, [number, number]> = {
  x: [-2, 3],
  y: [-2, 3],
  scale: [0.01, 10],
  rotation: [-3600, 3600],
  opacity: [0, 1],
  volume: [0, 2],
};

const clamp = (v: number, [lo, hi]: [number, number]) => Math.max(lo, Math.min(hi, v));
const sorted = (ks: PropKey[]) => [...ks].sort((a, b) => a.t - b.t);

/** the value at clip time `lt`; `base` is what the clip holds when the value has no keys */
export function valueAt(keys: PropKey[] | undefined, lt: number, base: number): number {
  if (!keys || keys.length === 0) return base;
  const first = keys[0];
  if (lt <= first.t) return first.v;
  const last = keys[keys.length - 1];
  if (lt >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i],
      b = keys[i + 1];
    if (lt >= a.t && lt <= b.t) {
      const p = easeValue(a.ease, a.curve, (lt - a.t) / Math.max(1e-4, b.t - a.t));
      return a.v + (b.v - a.v) * p;
    }
  }
  return last.v;
}

/** the clip's transform at clip time `lt` (the same object when nothing is keyed) */
export function transformAt(c: { transform: Transform; keys?: ClipKeys }, lt: number): Transform {
  const k = c.keys;
  if (!k || (!k.x && !k.y && !k.scale && !k.rotation && !k.opacity)) return c.transform;
  const tr = c.transform;
  // a graph that overshoots (back, bounce, elastic, a custom curve) must not flip the picture or pass full opacity
  return {
    x: valueAt(k.x, lt, tr.x),
    y: valueAt(k.y, lt, tr.y),
    scale: Math.max(LIMITS.scale[0], valueAt(k.scale, lt, tr.scale)),
    rotation: valueAt(k.rotation, lt, tr.rotation),
    opacity: clamp(valueAt(k.opacity, lt, tr.opacity), LIMITS.opacity),
  };
}

export function volumeAt(c: { volume: number; keys?: ClipKeys }, lt: number): number {
  return c.keys?.volume ? clamp(valueAt(c.keys.volume, lt, c.volume), LIMITS.volume) : c.volume;
}

export const hasKeys = (c: { keys?: ClipKeys }, prop: KeyProp) => !!c.keys?.[prop]?.length;

/** the key of `prop` sitting at clip time `lt`, if there is one */
export function keyAt(keys: ClipKeys | undefined, prop: KeyProp, lt: number): PropKey | undefined {
  return keys?.[prop]?.find((k) => Math.abs(k.t - lt) < KEY_EPS);
}

function put(keys: ClipKeys | undefined, prop: KeyProp, list: PropKey[]): ClipKeys | undefined {
  const next: ClipKeys = { ...(keys ?? {}) };
  if (list.length) next[prop] = sorted(list);
  else delete next[prop];
  return Object.keys(next).length ? next : undefined;
}

/** adds a key at `lt`, or changes the one already there (its easing is kept unless one is given) */
export function withKey(keys: ClipKeys | undefined, prop: KeyProp, lt: number, v: number, ease?: KeyEase): ClipKeys | undefined {
  const list = keys?.[prop] ?? [];
  const at = list.find((k) => Math.abs(k.t - lt) < KEY_EPS);
  const value = clamp(v, LIMITS[prop]);
  const key: PropKey = { t: at ? at.t : Math.max(0, lt), v: value };
  const e = ease ?? at?.ease;
  if (e && e !== "linear") key.ease = e;
  if (key.ease === "custom" && at?.curve) key.curve = at.curve;
  return put(keys, prop, [...list.filter((k) => k !== at), key]);
}

export function withoutKey(keys: ClipKeys | undefined, prop: KeyProp, lt: number): ClipKeys | undefined {
  const list = keys?.[prop];
  if (!list) return keys;
  return put(keys, prop, list.filter((k) => Math.abs(k.t - lt) >= KEY_EPS));
}

/** every key time of the clip that falls on the part still shown, earliest first */
export function keyTimes(c: { duration: number; keys?: ClipKeys }, props?: readonly KeyProp[]): number[] {
  const out: number[] = [];
  for (const [prop, list] of Object.entries(c.keys ?? {}) as [KeyProp, PropKey[]][]) {
    if (props && !props.includes(prop)) continue;
    for (const k of list) {
      if (k.t < -KEY_EPS || k.t > c.duration + KEY_EPS) continue;
      if (!out.some((t) => Math.abs(t - k.t) < KEY_EPS)) out.push(k.t);
    }
  }
  return out.sort((a, b) => a - b);
}

/** keys cut away by a trim or a split: they still shape the part that is left, but no diamond shows them */
export function hiddenKeyCount(c: { duration: number; keys?: ClipKeys }, prop: KeyProp): number {
  return (c.keys?.[prop] ?? []).filter((k) => k.t < -KEY_EPS || k.t > c.duration + KEY_EPS).length;
}

/** moves every key sitting at `from` to `to` (dragging a diamond on the timeline); a key already at `to` gives way */
export function moveKeysAt(keys: ClipKeys | undefined, from: number, to: number, duration: number): ClipKeys | undefined {
  if (!keys) return keys;
  const target = Math.max(0, Math.min(duration, to));
  let next: ClipKeys | undefined = keys;
  for (const [prop, list] of Object.entries(keys) as [KeyProp, PropKey[]][]) {
    const moving = list.find((k) => Math.abs(k.t - from) < KEY_EPS);
    if (!moving) continue;
    const rest = list.filter((k) => k !== moving && Math.abs(k.t - target) >= KEY_EPS);
    next = put(next, prop, [...rest, { ...moving, t: target }]);
  }
  return next;
}

/** removes every key sitting at `lt`; a value that loses its last key keeps that key's value as its resting value */
export function removeKeysAt<C extends Clip>(c: C, lt: number): C {
  let next = c;
  for (const prop of Object.keys(c.keys ?? {}) as KeyProp[]) if (keyAt(c.keys, prop, lt)) next = toggleKey(next, prop, lt);
  return next;
}

/** every key later (or earlier) by `by` seconds: the clip's start moved, the pictures did not */
export function shiftKeys(keys: ClipKeys | undefined, by: number): ClipKeys | undefined {
  if (!keys || Math.abs(by) < 1e-6) return keys;
  const next: ClipKeys = {};
  for (const [prop, list] of Object.entries(keys) as [KeyProp, PropKey[]][]) next[prop] = list.map((k) => ({ ...k, t: k.t + by }));
  return next;
}

/** every key time multiplied by `factor`: the clip got faster or slower, keys stay on the same source moments */
export function scaleKeys(keys: ClipKeys | undefined, factor: number): ClipKeys | undefined {
  if (!keys || Math.abs(factor - 1) < 1e-6) return keys;
  const next: ClipKeys = {};
  for (const [prop, list] of Object.entries(keys) as [KeyProp, PropKey[]][]) next[prop] = list.map((k) => ({ ...k, t: k.t * factor }));
  return next;
}

/** clip time for a timeline time, held inside the clip */
export const clipTime = (c: { start: number; duration: number }, t: number) => Math.max(0, Math.min(c.duration, t - c.start));

function baseOf(c: Clip, prop: KeyProp): number | null {
  if (prop === "volume") return c.type === "video" || c.type === "audio" ? c.volume : null;
  return "transform" in c ? c.transform[prop] : null;
}

function withBase<C extends Clip>(c: C, prop: KeyProp, v: number): C {
  if (prop === "volume") return c.type === "video" || c.type === "audio" ? { ...c, volume: clamp(v, LIMITS.volume) } : c;
  return "transform" in c ? { ...c, transform: { ...c.transform, [prop]: v } } : c;
}

/** the value of `prop` at clip time `lt`, keyed or not (null when the clip has no such value) */
export function propAt(c: Clip, prop: KeyProp, lt: number): number | null {
  const base = baseOf(c, prop);
  return base === null ? null : valueAt(c.keys?.[prop], lt, base);
}

/**
 * Writes values at clip time `lt`. A value that already has keyframes gets a key there (or the key
 * there changes); a value without keys changes the clip's resting value, as it always did.
 */
export function writeValues<C extends Clip>(c: C, lt: number, values: Partial<Record<KeyProp, number>>): C {
  let next = c;
  for (const [prop, v] of Object.entries(values) as [KeyProp, number][]) {
    if (baseOf(next, prop) === null || !Number.isFinite(v)) continue;
    if (hasKeys(next, prop)) next = { ...next, keys: withKey(next.keys, prop, lt, v) };
    else next = withBase(next, prop, v);
  }
  return next;
}

/**
 * The diamond button: a key at `lt` is removed, otherwise one is added holding the value shown there.
 * Removing the last key leaves the value where that key had it, so the picture does not jump.
 */
export function toggleKey<C extends Clip>(c: C, prop: KeyProp, lt: number): C {
  const now = propAt(c, prop, lt);
  if (now === null) return c;
  const at = keyAt(c.keys, prop, lt);
  if (!at) return { ...c, keys: withKey(c.keys, prop, lt, now) };
  const keys = withoutKey(c.keys, prop, lt);
  const next = { ...c, keys };
  if (!keys) delete (next as { keys?: ClipKeys }).keys;
  return keys?.[prop]?.length ? next : withBase(next, prop, at.v);
}

/** the key that starts the stretch the playhead is in (the key at or before `lt`, or the first one) */
function stretchKey(list: PropKey[] | undefined, lt: number): PropKey | undefined {
  if (!list?.length) return undefined;
  return [...list].reverse().find((k) => k.t <= lt + KEY_EPS) ?? list[0];
}

/** sets the graph of the stretch the playhead is in; `curve` is kept only with "custom" */
export function setEaseAt<C extends Clip>(c: C, prop: KeyProp, lt: number, ease: KeyEase, curve?: EaseCurve): C {
  const list = c.keys?.[prop];
  const from = stretchKey(list, lt);
  if (!list || !from) return c;
  const shaped: PropKey = { t: from.t, v: from.v };
  if (ease !== "linear") shaped.ease = ease;
  if (ease === "custom") {
    const cv = cleanCurve(curve ?? from.curve);
    if (cv) shaped.curve = cv;
    else delete shaped.ease;
  }
  return { ...c, keys: put(c.keys, prop, list.map((k) => (k === from ? shaped : k))) };
}

/** the same graph on every keyed value of the clip that is moving at `lt` (so position and size travel together) */
export function setEaseAll<C extends Clip>(c: C, lt: number, ease: KeyEase, curve?: EaseCurve): C {
  let next = c;
  for (const prop of Object.keys(c.keys ?? {}) as KeyProp[]) if (inStretch(c.keys?.[prop], lt)) next = setEaseAt(next, prop, lt, ease, curve);
  return next;
}

/** true when `lt` lies between two keys of the list (there is a move to shape) */
export function inStretch(list: PropKey[] | undefined, lt: number): boolean {
  if (!list || list.length < 2) return false;
  return lt >= list[0].t - KEY_EPS && lt < list[list.length - 1].t - KEY_EPS;
}

/** the graph of the stretch the playhead is in */
export function easeAt(c: { keys?: ClipKeys }, prop: KeyProp, lt: number): KeyEase {
  return stretchKey(c.keys?.[prop], lt)?.ease ?? "linear";
}

/** the custom curve of the stretch the playhead is in, if it has one */
export function curveAt(c: { keys?: ClipKeys }, prop: KeyProp, lt: number): EaseCurve | undefined {
  const k = stretchKey(c.keys?.[prop], lt);
  return k?.ease === "custom" ? k.curve : undefined;
}

/** where the stretch the playhead is in starts and ends, in clip seconds (null when there is no move there) */
export function stretchAt(c: { keys?: ClipKeys }, prop: KeyProp, lt: number): { from: number; to: number } | null {
  const list = c.keys?.[prop];
  if (!inStretch(list, lt)) return null;
  const a = stretchKey(list, lt)!;
  const b = list!.find((k) => k.t > a.t + KEY_EPS);
  return b ? { from: a.t, to: b.t } : null;
}

/** drops every key of `prop`, keeping the value shown at `lt` as the resting value */
export function clearKeys<C extends Clip>(c: C, prop: KeyProp, lt: number): C {
  const now = propAt(c, prop, lt);
  if (now === null || !hasKeys(c, prop)) return c;
  const keys = put(c.keys, prop, []);
  const next = { ...c, keys };
  if (!keys) delete (next as { keys?: ClipKeys }).keys;
  return withBase(next, prop, now);
}

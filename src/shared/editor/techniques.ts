/**
 * Editing techniques as one press: each writes the keyframes and the graph an editor would set by
 * hand (punch-in, punch-out, a slow zoom, a re-frame, a pop on entry). Everything they write is
 * ordinary keyframes, so it can be changed afterwards like any other.
 */
import type { Clip, ClipKeys, KeyEase, KeyProp, PropKey } from "./types";
import { KEY_EPS, propAt } from "./keyframes";

export type TechniqueId = "punch-in" | "punch-out" | "slow-zoom" | "reframe" | "pop-in";

export interface TechniqueOptions {
  /** 0 light, 1 medium, 2 strong */
  strength: 0 | 1 | 2;
  /** seconds the move takes (the slow zoom takes the whole clip instead) */
  dur: number;
  /** the point of the frame the zoom goes to, 0..1 */
  focus: { x: number; y: number };
  /** the clip fills the frame (main row): keep it covering the frame, so no background shows at an edge */
  fill: boolean;
}

export const TECHNIQUE_LABELS: Record<TechniqueId, string> = {
  "punch-in": "ซูมเข้ากระแทก",
  "punch-out": "ซูมออกกลับที่เดิม",
  "slow-zoom": "ซูมช้าทั้งคลิป",
  reframe: "เลื่อนกรอบไปที่จุดนี้",
  "pop-in": "เด้งขึ้นตอนเข้า",
};

/** the sound from the built-in library that suits each one */
export const TECHNIQUE_SOUND: Record<TechniqueId, string | null> = {
  "punch-in": "zoom-whoosh",
  "punch-out": "swoosh-smooth",
  "slow-zoom": null,
  reframe: "swoosh-fast",
  "pop-in": "pop-clean",
};

const PUNCH = [0.15, 0.25, 0.35];
const SLOW = [0.06, 0.12, 0.2];
const REFRAME = [1.2, 1.35, 1.5];

/** one move of one value from (t0, v0) to (t1, v1); keys lying between the two give way */
function travel(keys: ClipKeys | undefined, prop: KeyProp, t0: number, v0: number, t1: number, v1: number, ease: KeyEase): ClipKeys {
  const list = keys?.[prop] ?? [];
  const rest = list.filter((k) => k.t < t0 - KEY_EPS || k.t > t1 + KEY_EPS);
  const a: PropKey = { t: t0, v: v0 };
  if (ease !== "linear") a.ease = ease;
  const was = list.find((k) => Math.abs(k.t - t1) < KEY_EPS);
  const b: PropKey = { t: t1, v: v1 };
  if (was?.ease) b.ease = was.ease;
  if (was?.curve) b.curve = was.curve;
  return { ...(keys ?? {}), [prop]: [...rest, a, b].sort((x, y) => x.t - y.t) };
}

const near = (a: number, b: number, eps = 0.002) => Math.abs(a - b) < eps;

/** keeps a clip that fills the frame at `scale` covering it */
const cover = (v: number, scale: number, fill: boolean) => (fill ? Math.max(0.5 - Math.max(0, scale - 1) / 2, Math.min(0.5 + Math.max(0, scale - 1) / 2, v)) : v);

/**
 * Writes a technique on a clip at clip time `lt`. Returns the changed clip and where the move lies
 * (clip seconds), or null when the clip cannot take it (no picture, or nothing to return from).
 */
export function applyTechnique<C extends Clip>(c: C, id: TechniqueId, lt: number, o: TechniqueOptions): { clip: C; from: number; to: number } | null {
  if (!("transform" in c)) return null;
  const s0at = (t: number) => propAt(c, "scale", t) ?? 1;
  const dur = Math.max(0.1, Math.min(o.dur, c.duration));
  const t0 = id === "slow-zoom" || id === "pop-in" ? 0 : Math.max(0, Math.min(lt, c.duration - dur));
  const t1 = id === "slow-zoom" ? c.duration : t0 + dur;
  const s0 = s0at(t0);
  const x0 = propAt(c, "x", t0) ?? 0.5;
  const y0 = propAt(c, "y", t0) ?? 0.5;
  let keys = c.keys;
  const move = (s1: number, x1: number, y1: number, ease: KeyEase) => {
    keys = travel(keys, "scale", t0, s0, t1, s1, ease);
    // position only gets keys when it really moves (or already has some): a plain zoom stays one value
    if (!near(x0, x1) || keys.x?.length) keys = travel(keys, "x", t0, x0, t1, x1, ease);
    if (!near(y0, y1) || keys.y?.length) keys = travel(keys, "y", t0, y0, t1, y1, ease);
  };

  switch (id) {
    case "punch-in":
    case "slow-zoom": {
      const s1 = Math.min(10, s0 * (1 + (id === "punch-in" ? PUNCH : SLOW)[o.strength]));
      // the chosen point of the frame stays where it is while everything grows around it
      const x1 = cover(o.focus.x + (x0 - o.focus.x) * (s1 / s0), s1, o.fill);
      const y1 = cover(o.focus.y + (y0 - o.focus.y) * (s1 / s0), s1, o.fill);
      move(s1, x1, y1, id === "punch-in" ? "out" : "linear");
      break;
    }
    case "punch-out": {
      const { scale, x, y } = c.transform;
      if (near(s0, scale, 0.005) && near(x0, x) && near(y0, y)) return null;
      move(scale, x, y, "out");
      break;
    }
    case "reframe": {
      const s1 = Math.max(s0, o.fill ? REFRAME[o.strength] : s0);
      // the chosen point of the frame travels to the centre
      const x1 = cover(0.5 - (o.focus.x - x0) * (s1 / s0), s1, o.fill);
      const y1 = cover(0.5 - (o.focus.y - y0) * (s1 / s0), s1, o.fill);
      if (near(s0, s1, 0.005) && near(x0, x1) && near(y0, y1)) return null;
      move(s1, x1, y1, "in-out");
      break;
    }
    case "pop-in": {
      const rest = s0at(t1);
      keys = travel(keys, "scale", t0, 0.01, t1, rest, "back-out");
      break;
    }
  }
  return { clip: { ...c, keys }, from: t0, to: t1 };
}

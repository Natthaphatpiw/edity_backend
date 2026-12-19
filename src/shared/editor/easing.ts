/**
 * The curves a keyframed value can follow between two keys (the "graph"), and the same curves for
 * anything else that moves. Every function takes progress 0..1 and gives eased progress; 0 gives 0
 * and 1 gives 1, and the back, bounce and elastic ones leave the 0..1 range on the way.
 */
import type { EaseCurve, KeyEase } from "./types";

const B1 = 1.70158;
const B2 = B1 * 1.525;
const B3 = B1 + 1;

function bounceOut(p: number) {
  const n = 7.5625,
    d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
}

export const EASE: Record<Exclude<KeyEase, "custom">, (p: number) => number> = {
  linear: (p) => p,
  in: (p) => p * p * p,
  out: (p) => 1 - Math.pow(1 - p, 3),
  "in-out": (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  "sine-in": (p) => 1 - Math.cos((p * Math.PI) / 2),
  "sine-out": (p) => Math.sin((p * Math.PI) / 2),
  "sine-in-out": (p) => -(Math.cos(Math.PI * p) - 1) / 2,
  "quad-in": (p) => p * p,
  "quad-out": (p) => 1 - (1 - p) * (1 - p),
  "quad-in-out": (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2),
  "expo-in": (p) => (p <= 0 ? 0 : Math.pow(2, 10 * p - 10)),
  "expo-out": (p) => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p)),
  "expo-in-out": (p) => (p <= 0 ? 0 : p >= 1 ? 1 : p < 0.5 ? Math.pow(2, 20 * p - 10) / 2 : (2 - Math.pow(2, -20 * p + 10)) / 2),
  "back-in": (p) => B3 * p * p * p - B1 * p * p,
  "back-out": (p) => 1 + B3 * Math.pow(p - 1, 3) + B1 * Math.pow(p - 1, 2),
  "back-in-out": (p) =>
    p < 0.5 ? (Math.pow(2 * p, 2) * ((B2 + 1) * 2 * p - B2)) / 2 : (Math.pow(2 * p - 2, 2) * ((B2 + 1) * (p * 2 - 2) + B2) + 2) / 2,
  "bounce-out": bounceOut,
  "elastic-out": (p) => (p <= 0 ? 0 : p >= 1 ? 1 : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};

/** y of a CSS-style cubic bezier at x (both ends fixed at 0,0 and 1,1) */
export function bezierAt(c: EaseCurve, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const x1 = Math.max(0, Math.min(1, c[0])),
    x2 = Math.max(0, Math.min(1, c[2]));
  const at = (a: number, b: number, t: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  // x(t) never goes backwards while x1 and x2 stay inside 0..1, so halving always finds the one t
  let lo = 0,
    hi = 1,
    t = x;
  for (let i = 0; i < 24; i++) {
    const v = at(x1, x2, t);
    if (Math.abs(v - x) < 1e-6) break;
    if (v < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return at(c[1], c[3], t);
}

/** a curve that is safe to store: four finite numbers, x inside 0..1, y inside -1..2 */
export function cleanCurve(c: unknown): EaseCurve | undefined {
  if (!Array.isArray(c) || c.length !== 4 || !c.every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return [r(Math.max(0, Math.min(1, c[0]))), r(Math.max(-1, Math.min(2, c[1]))), r(Math.max(0, Math.min(1, c[2]))), r(Math.max(-1, Math.min(2, c[3])))];
}

/** eased progress for a key's `ease` and `curve`; a name this version does not know is a straight line */
export function easeValue(ease: KeyEase | undefined, curve: EaseCurve | undefined, p: number): number {
  if (!ease || ease === "linear") return p;
  if (ease === "custom") return curve ? bezierAt(curve, p) : p;
  const fn = EASE[ease];
  return fn ? fn(p) : p;
}

export interface EaseInfo {
  id: KeyEase;
  /** what it does, in plain Thai */
  label: string;
  /** the name editors know it by */
  name: string;
}

/** the graph picker, in the order it is shown */
export const EASE_GROUPS: { label: string; items: EaseInfo[] }[] = [
  {
    label: "พื้นฐาน",
    items: [
      { id: "linear", label: "สม่ำเสมอ", name: "Linear" },
      { id: "sine-in-out", label: "นุ่มทั้งต้นและปลาย", name: "Sine In-Out" },
      { id: "quad-in-out", label: "ช้า เร็ว ช้า", name: "Quad In-Out" },
      { id: "in-out", label: "ช้า เร็วมาก ช้า", name: "Cubic In-Out" },
      { id: "expo-in-out", label: "นิ่ง พุ่ง นิ่ง", name: "Expo In-Out" },
    ],
  },
  {
    label: "พุ่งแล้วค่อยหยุด",
    items: [
      { id: "sine-out", label: "ชะลอเบา ๆ", name: "Sine Out" },
      { id: "quad-out", label: "ชะลอ", name: "Quad Out" },
      { id: "out", label: "พุ่งแล้วชะลอ", name: "Cubic Out" },
      { id: "expo-out", label: "พุ่งแรงแล้วชะลอ", name: "Expo Out" },
    ],
  },
  {
    label: "ออกตัวช้าแล้วเร่ง",
    items: [
      { id: "sine-in", label: "เร่งเบา ๆ", name: "Sine In" },
      { id: "quad-in", label: "เร่ง", name: "Quad In" },
      { id: "in", label: "เร่งแรง", name: "Cubic In" },
      { id: "expo-in", label: "นิ่งแล้วพุ่ง", name: "Expo In" },
    ],
  },
  {
    label: "เด้ง",
    items: [
      { id: "back-out", label: "เลยเป้าแล้วเด้งกลับ", name: "Back Out" },
      { id: "back-in", label: "ถอยก่อนแล้วพุ่ง", name: "Back In" },
      { id: "back-in-out", label: "ถอย พุ่ง เด้งกลับ", name: "Back In-Out" },
      { id: "bounce-out", label: "กระดอนตอนถึง", name: "Bounce" },
      { id: "elastic-out", label: "สปริง", name: "Elastic" },
    ],
  },
];

export const easeInfo = (id: KeyEase): EaseInfo | undefined => {
  for (const g of EASE_GROUPS) for (const it of g.items) if (it.id === id) return it;
  return id === "custom" ? { id, label: "กำหนดเอง", name: "Custom" } : undefined;
};

/** the curve every new custom graph starts from (a gentle ease in and out) */
export const DEFAULT_CURVE: EaseCurve = [0.42, 0, 0.58, 1];

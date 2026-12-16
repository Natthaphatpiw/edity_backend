/**
 * Where one of the user's own pictures sits in the frame. The plan says which picture, when,
 * and how it should sit (`layout`); the functions here turn that into a size, a crop and a
 * spot that stays inside the frame and off the speaker's face, the captions, other on-screen
 * text and other pictures. Pure geometry: no project, no DOM, so the eval can run it too.
 *
 * Boxes are shares of the frame, y pointing down: { x0: 0, y0: 0, x1: 1, y1: 1 } is the frame.
 */
import { PICTURE_LAYOUTS, type PictureInfo, type PictureKind, type PictureLayout } from "./contracts";
import type { CropRect } from "../editor/types";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** something a picture should not cover while both are on screen */
export interface Busy extends Box {
  start: number;
  end: number;
  what: "face" | "captions" | "text" | "picture";
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** width = share of the frame width; seconds = how long the picture stays */
export const LAYOUT_RULES: Record<PictureLayout, { width: number; minWidth: number; minSeconds: number; maxSeconds: number; seconds: number }> = {
  full: { width: 1, minWidth: 1, minSeconds: 1.5, maxSeconds: 4, seconds: 2.6 },
  center: { width: 0.56, minWidth: 0.44, minSeconds: 1.4, maxSeconds: 3.5, seconds: 2.0 },
  // big in the middle for a beat, then parked small in a top corner while the product is talked about
  packshot: { width: 0.6, minWidth: 0.24, minSeconds: 3, maxSeconds: 14, seconds: 6 },
  pip: { width: 0.42, minWidth: 0.3, minSeconds: 2, maxSeconds: 6, seconds: 3 },
  side: { width: 0.34, minWidth: 0.26, minSeconds: 2, maxSeconds: 6, seconds: 3 },
  sticker: { width: 0.22, minWidth: 0.16, minSeconds: 1.2, maxSeconds: 5, seconds: 2.5 },
};

/** pictures whose point is their small print: they need the whole screen to be read */
const TEXT_HEAVY: PictureKind[] = ["screenshot", "chart", "document", "promo", "before-after"];
export const isTextHeavy = (info?: Pick<PictureInfo, "kind" | "text"> | null) => !!info && TEXT_HEAVY.includes(info.kind);

/**
 * The layout a creator's own note asks for, in their words ("ป๊อปกลางจอ", "มุมจอ", "เต็มจอ",
 * "ใหญ่แล้วย่อไปมุม"). Undefined when the note says nothing about how the picture sits.
 */
export function layoutFromWords(note?: string): PictureLayout | undefined {
  const t = (note ?? "").toLowerCase();
  if (!t.trim()) return undefined;
  if (/ย่อ.{0,12}(มุม|เกาะ|ค้าง)|แพ็คช็อต|packshot|ใหญ่.{0,10}แล้ว.{0,6}(ย่อ|เล็ก)/.test(t)) return "packshot";
  if (/เต็มจอ|full ?screen|ทั้งจอ/.test(t)) return "full";
  if (/สติ(ก|๊ก)เกอร์|sticker|โลโก้เล็ก/.test(t)) return "sticker";
  if (/ข้างจอ|ด้านข้าง|ซ้ายจอ|ขวาจอ|side/.test(t)) return "side";
  if (/มุมจอ|มุมบน|มุมล่าง|จอเล็ก|pip|กรอบเล็ก/.test(t)) return "pip";
  if (/กลางจอ|ป๊อป|pop|center|ตรงกลาง/.test(t)) return "center";
  return undefined;
}

export const isLayout = (v: unknown): v is PictureLayout => typeof v === "string" && (PICTURE_LAYOUTS as readonly string[]).includes(v);

/**
 * The layout a picture really gets. The plan's wish stands unless the picture could not be read
 * that way: a screenshot is never a sticker, and a sticker must work at a fifth of the width.
 */
export function layoutFor(want: unknown, info?: PictureInfo | null): PictureLayout {
  const asked = (isLayout(want) ? want : undefined) ?? layoutFromWords(info?.userPrompt);
  if (!info) return asked ?? "pip";
  const heavy = isTextHeavy(info);
  if (!asked) return heavy ? "full" : info.kind === "logo" && info.readsSmall ? "sticker" : info.kind === "person" ? "center" : info.kind === "product" ? "packshot" : "pip";
  if (asked === "packshot" && heavy) return "full";
  if (heavy && asked !== "full" && asked !== "center" && (asked !== "pip" || info.text.replace(/\s/g, "").length > 24)) return "full";
  if (asked === "sticker" && !info.readsSmall) return "pip";
  return asked;
}

/** how long it stays: the plan's wish inside the layout's limits, and long enough to read its text */
export function secondsFor(layout: PictureLayout, wanted: number | undefined, info?: PictureInfo | null): number {
  const r = LAYOUT_RULES[layout];
  const chars = (info?.text ?? "").replace(/\s/g, "").length;
  const toRead = chars >= 8 ? 1.2 + chars * 0.045 : 0;
  const base = typeof wanted === "number" && Number.isFinite(wanted) && wanted > 0.2 ? wanted : r.seconds;
  return clamp(Math.max(base, toRead), r.minSeconds, r.maxSeconds);
}

/** widest and narrowest picture shape (width / height) each layout shows without cropping */
const SHAPES: Record<Exclude<PictureLayout, "full" | "center" | "packshot">, [number, number]> = {
  pip: [0.75, 1.6],
  side: [0.66, 1.34],
  sticker: [0.75, 1.34],
};

/** cuts a picture of shape `a` down to shape `target`, keeping the focus point in view */
export function cropTo(a: number, target: number, focusX: number, focusY: number): CropRect {
  const fx = clamp(focusX / 100, 0, 1),
    fy = clamp(focusY / 100, 0, 1);
  if (a > target) {
    // too wide: keep a share of the width
    const keep = clamp(target / a, 0.1, 1);
    const left = clamp(fx - keep / 2, 0, 1 - keep);
    return { left, right: Math.max(0, 1 - keep - left), top: 0, bottom: 0 };
  }
  const keep = clamp(a / target, 0.1, 1);
  const top = clamp(fy - keep / 2, 0, 1 - keep);
  return { left: 0, right: 0, top, bottom: Math.max(0, 1 - keep - top) };
}

export interface PictureShape {
  /** width / height of what is shown, after the crop */
  aspect: number;
  crop?: CropRect;
  /** fills the whole frame (only `full`, and only when little of the picture is lost) */
  cover: boolean;
}

/**
 * Crop and shape for a layout.
 *   full    fills the frame when at least 70% of the picture survives (a picture of text: only
 *           when it is as tall as the frame or taller, and 78% survives); otherwise it is shown
 *           whole, as a card across the screen
 *   others  shown whole unless far taller or wider than the layout's slot; then cropped round
 *           the focus point (never a picture whose point is its text)
 */
export function shapeFor(layout: PictureLayout, width: number, height: number, frameAspect: number, info?: PictureInfo | null): PictureShape {
  const a = width > 0 && height > 0 ? width / height : 1;
  const fx = info?.focusX ?? 50,
    fy = info?.focusY ?? 50;
  // a picture nobody read (the reader failed) is never cropped blind: it could be all text
  if (!info) {
    if (layout === "full" && Math.min(a / frameAspect, frameAspect / a) >= 0.92) return { aspect: frameAspect, crop: cropTo(a, frameAspect, 50, 50), cover: true };
    return { aspect: a, cover: false };
  }
  if (layout === "full") {
    const kept = Math.min(a / frameAspect, frameAspect / a);
    // a picture of text may lose a strip above and below (a phone screenshot's status bar), never its sides: lines would be cut
    const fills = isTextHeavy(info) ? a <= frameAspect * 1.02 && kept >= 0.78 : kept >= 0.7;
    if (fills) return { aspect: frameAspect, crop: kept > 0.985 ? undefined : cropTo(a, frameAspect, fx, isTextHeavy(info) ? 50 : fy), cover: true };
    return { aspect: a, cover: false };
  }
  if (layout === "center" || layout === "packshot") {
    // Center pop-up card (like @brinkkty reference portrait / @12thstm before-after): crisp near-square/4:5 framing
    if (isTextHeavy(info) || (a >= 0.72 && a <= 1.4)) return { aspect: a, cover: false };
    const target = a < 0.72 ? 0.75 : 1.35;
    return { aspect: target, crop: cropTo(a, target, fx, fy), cover: false };
  }
  const [lo, hi] = SHAPES[layout];
  if (isTextHeavy(info) || (a >= lo && a <= hi)) return { aspect: a, cover: false };
  const target = a < lo ? lo : hi;
  return { aspect: target, crop: cropTo(a, target, fx, fy), cover: false };
}

/** where the speaker's face is, for each value the video understanding reports */
export const FACE_BOX: Record<"top" | "middle" | "bottom", Box> = {
  top: { x0: 0.25, x1: 0.75, y0: 0.1, y1: 0.44 },
  middle: { x0: 0.25, x1: 0.75, y0: 0.28, y1: 0.62 },
  bottom: { x0: 0.25, x1: 0.75, y0: 0.5, y1: 0.84 },
};

/** where a picture may sit on a TikTok Shop clip: clear of the top bar, the button column and the basket block */
export const PICTURE_AREA = { x0: 0.08, x1: 0.95, y0: 0.09, y1: 0.74, lowerX1: 0.855 };

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const together = (start: number, end: number, b: Busy) => start < b.end - 0.04 && end > b.start + 0.04;
const WEIGHT = { face: 1, captions: 0.9, text: 0.8 } as const;
/** where each layout likes to sit (centre y), before anything is in the way */
const HOME_Y: Record<Exclude<PictureLayout, "full" | "center" | "packshot">, number> = { pip: 0.3, side: 0.42, sticker: 0.24 };

export interface Placement {
  /** centre, shares of the frame */
  x: number;
  y: number;
  /** share of the frame width / height the picture takes */
  width: number;
  height: number;
  /** covers nothing it should not */
  clear: boolean;
  side: "left" | "right" | "centre";
}

/**
 * Finds the spot for a picture-in-picture, side card or sticker: the largest size (down to the
 * layout's minimum) that covers no face, caption, text or other picture, nearest to where that
 * layout usually sits. When nothing is free it takes the spot that covers least. Two pictures
 * never share a spot.
 */
export function placePicture(o: {
  layout: Exclude<PictureLayout, "full" | "center" | "packshot">;
  aspect: number;
  /** frame width / height */
  frameAspect: number;
  start: number;
  end: number;
  busy: Busy[];
  /** how many pictures came before (alternates the side) */
  nth: number;
  wantX?: number;
  wantY?: number;
  wantWidth?: number;
}): Placement {
  const rule = LAYOUT_RULES[o.layout];
  const busy = o.busy.filter((b) => together(o.start, o.end, b));
  const first = clamp(o.wantWidth ?? rule.width, rule.minWidth, Math.min(0.6, rule.width * 1.25));
  const widths = [...new Set([first, first * 0.86, first * 0.72, rule.minWidth].map((w) => Math.round(Math.max(rule.minWidth, w) * 1000) / 1000))];
  const homeY = o.wantY ?? HOME_Y[o.layout];
  const rightFirst = o.wantX !== undefined ? o.wantX >= 0.5 : o.nth % 2 === 0;
  let best: (Placement & { cost: number }) | null = null;

  for (const w0 of widths) {
    // never taller than half the frame
    const heightOf = (w: number) => (w * o.frameAspect) / o.aspect;
    const w = heightOf(w0) > 0.5 ? (0.5 * o.aspect) / o.frameAspect : w0;
    const h = heightOf(w);
    let bestHere: (Placement & { cost: number }) | null = null;
    for (let y = PICTURE_AREA.y0 + h / 2; y <= PICTURE_AREA.y1 - h / 2 + 1e-6; y += 0.02) {
      const x1Limit = y + h / 2 > 0.5 ? PICTURE_AREA.lowerX1 : PICTURE_AREA.x1;
      const spots: [number, Placement["side"]][] = [
        [x1Limit - w / 2, "right"],
        [PICTURE_AREA.x0 + w / 2, "left"],
      ];
      if (o.wantX !== undefined) spots.unshift([clamp(o.wantX, PICTURE_AREA.x0 + w / 2, x1Limit - w / 2), o.wantX > 0.6 ? "right" : o.wantX < 0.4 ? "left" : "centre"]);
      for (const [x, side] of spots) {
        const box: Box = { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 };
        if (busy.some((b) => b.what === "picture" && overlap(box, b) > 0)) continue;
        const covered = busy.reduce((s, b) => (b.what === "picture" ? s : s + (overlap(box, b) / (w * h)) * WEIGHT[b.what]), 0);
        const cost = covered * 10 + Math.abs(y - homeY) * 0.5 + (o.wantX !== undefined ? Math.abs(x - o.wantX) * 0.5 : (side === "right") === rightFirst ? 0 : 0.03);
        if (!bestHere || cost < bestHere.cost) bestHere = { x, y, width: w, height: h, clear: covered < 1e-6, side, cost };
      }
    }
    if (bestHere && (!best || bestHere.cost < best.cost)) best = bestHere;
    // the largest size with a free spot wins; smaller sizes are only tried when something is covered
    if (bestHere?.clear) return bestHere;
  }
  if (best) return best;
  // every spot is taken by another picture: stack it in the usual corner anyway
  const w = rule.minWidth,
    h = (w * o.frameAspect) / o.aspect;
  return { x: PICTURE_AREA.x1 - w / 2, y: clamp(homeY, PICTURE_AREA.y0 + h / 2, PICTURE_AREA.y1 - h / 2), width: w, height: h, clear: false, side: "right" };
}

/**
 * A `full` picture that is shown whole: a card across the screen, a little above the middle.
 * While captions are on, the card ends above them (`bottom` = where the captions begin).
 */
export function placeCard(aspect: number, frameAspect: number, bottom = 0.86): Placement {
  const top = 0.075;
  const width = Math.min(0.92, ((bottom - top) * aspect) / frameAspect);
  const height = (width * frameAspect) / aspect;
  return { x: 0.5, y: clamp(0.45, top + height / 2, bottom - height / 2), width, height, clear: true, side: "centre" };
}

/**
 * A `center` pop-up card (like real Thai KOL celebrity/mood/before-after photo pop-ups):
 * crisp centered card (~56% width) placed slightly below center or center, clear of top headers and captions.
 */
export function placeCenterPop(aspect: number, frameAspect: number, bottom = PICTURE_AREA.y1, wantY?: number): Placement {
  const top = 0.22;
  const maxW = 0.58;
  const maxH = Math.min(0.42, Math.max(0.22, bottom - top));
  const width = Math.min(maxW, (maxH * aspect) / frameAspect);
  const height = (width * frameAspect) / aspect;
  const targetY = wantY ?? 0.54;
  return { x: 0.5, y: clamp(targetY, top + height / 2, Math.max(top + height / 2, bottom - height / 2)), width, height, clear: true, side: "centre" };
}

/**
 * A product packshot as the reference clips use it: shown big in the middle while the product is
 * introduced, then parked small in a top corner for as long as it is talked about. The corner is
 * the top right unless asked otherwise (TikTok keeps a floating button at the top left).
 */
export function placePackshot(aspect: number, frameAspect: number, bottom = PICTURE_AREA.y1, wantX?: number, area = PICTURE_AREA): { big: Placement; parked: Placement } {
  const big = placeCenterPop(aspect, frameAspect, bottom, 0.46);
  const width = clamp(0.24 * Math.sqrt(Math.max(0.5, Math.min(1.6, aspect))), 0.2, 0.3);
  const height = (width * frameAspect) / aspect;
  const left = wantX !== undefined && wantX < 0.5;
  const x = left ? area.x0 + 0.03 + width / 2 : area.x1 - 0.03 - width / 2;
  const y = area.y0 + 0.02 + height / 2;
  return { big, parked: { x, y, width, height, clear: true, side: left ? "left" : "right" } };
}

/** the box a placement takes, for the next picture to keep away from */
export const boxOf = (p: Pick<Placement, "x" | "y" | "width" | "height">): Box => ({ x0: p.x - p.width / 2, x1: p.x + p.width / 2, y0: p.y - p.height / 2, y1: p.y + p.height / 2 });

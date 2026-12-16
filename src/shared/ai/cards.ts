/**
 * When the product card is on screen.
 *
 * The plan used to pin one card over the whole review: on a single-product clip it stayed up for 80 s,
 * sat on the product in every close-up, and counted "01" with no 02. Here a card introduces the product,
 * leaves the picture clear, and comes back for the recap.
 *
 * Pure: works on timeline seconds only.
 */
import type { PlanOp } from "./contracts";
import { PRODUCT_PRESET_IDS, presetIdOf } from "../editor/presets";

export interface Span {
  start: number;
  end: number;
}

/** a product talked about for this long or less keeps its card throughout, like the reference clips (longer when there are several to tell apart) */
const KEEP_WHOLE = 15;
const KEEP_WHOLE_MANY = 25;
const INTRO = 8;
const RECAP = 4.5;
/** three short lines need about this long to be read */
const MIN_READ = 2;

const PRODUCT = new Set<string>(PRODUCT_PRESET_IDS);
export const isProductCard = (o: Pick<PlanOp, "tool" | "preset">) => o.tool === "text" && PRODUCT.has(presetIdOf(o.preset) ?? "");

/** "ให้ชื่อสินค้าค้างไว้ตลอดคลิป" */
const HOLD = /(?:ชื่อ(?:สินค้า|แบรนด์|รุ่น)|การ์ดสินค้า|ป้ายสินค้า)[^\n]{0,24}?(?:ค้าง|ตลอด(?:ทั้ง)?(?:คลิป|เวลา|ช่วง)|ทั้งคลิป)|(?:ค้าง|ตลอดคลิป|ตลอดทั้งคลิป)[^\n]{0,10}?(?:ชื่อ(?:สินค้า|แบรนด์|รุ่น)|การ์ดสินค้า|ป้ายสินค้า)/g;
/** whether the user asked for the product name to stay up, in their own words: "ไม่ต้องค้าง" is a no, null = not mentioned */
export function holdWish(typed: string): boolean | null {
  const asked = [...typed.matchAll(HOLD)].map((m) => !/ไม่|อย่า|ห้าม|เลิก/.test(typed.slice(Math.max(0, m.index - 14), m.index).split("\n").pop()! + m[0]));
  return asked.at(-1) ?? null;
}

const INDEX = /^\s*(0\d(?!\d)|\d{1,2}[.)](?!\d))\s*(?=\S)/;
/** "01 MILLE" → "MILLE"; "3CE", "24 Hours" and "1.5 Serum" are names and stay */
export const withoutIndex = (text: string) => text.replace(INDEX, "");
const cardKey = (text: string) => withoutIndex(text).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

/** what is left of a span once the busy parts are taken out */
export function freeParts(s: Span, busy: Span[]): Span[] {
  let parts = [s];
  for (const b of busy)
    parts = parts.flatMap((p) => {
      if (b.end <= p.start || b.start >= p.end) return [p];
      return [
        { start: p.start, end: Math.min(p.end, b.start) },
        { start: Math.max(p.start, b.end), end: p.end },
      ].filter((x) => x.end - x.start > 0.01);
    });
  return parts;
}

/** the moments a card shows within the stretch its product is talked about */
export function cardMoments(talk: Span, closeups: Span[], cuts: number[] = [], keepWhole = KEEP_WHOLE): Span[] {
  const free = freeParts(talk, closeups).filter((p) => p.end - p.start >= MIN_READ);
  // hands-only footage is close-up from end to end: there the card has nowhere else to be
  if (!free.length) return talk.end - talk.start <= keepWhole ? [talk] : [{ start: talk.start, end: talk.start + INTRO }];
  if (talk.end - talk.start <= keepWhole) return free;

  const out: Span[] = [];
  let left = INTRO;
  for (const p of free) {
    if (left < MIN_READ) break;
    const end = Math.min(p.end, p.start + left);
    // do not leave a blink of a tail before a close-up
    out.push({ start: p.start, end: p.end - end < 1 ? p.end : end });
    left -= end - p.start;
  }
  const introEnd = out[out.length - 1].end;
  const tail = free[free.length - 1];
  const recap = { start: Math.max(tail.start, tail.end - RECAP), end: tail.end };
  const hasRecap = recap.start - introEnd >= 10;
  // a long review: once more around the middle, on a cut, for people who scrolled in late
  if (hasRecap && recap.start - introEnd > 40) {
    const mid = (introEnd + recap.start) / 2;
    const cut = cuts.filter((c) => Math.abs(c - mid) < 6).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0] ?? mid;
    const home = free.find((p) => cut >= p.start - 0.05 && p.end - cut >= MIN_READ) ?? free.find((p) => p.start > introEnd + 8 && p.start < recap.start - 12);
    if (home) {
      const start = Math.max(home.start, home.start > cut ? home.start : cut);
      out.push({ start, end: Math.min(home.end, start + RECAP) });
    }
  }
  if (hasRecap) out.push(recap);
  return out;
}

/**
 * Rewrites the product cards of a plan: no index when there is only one product, and each card cut
 * into the moments it should show. `toTimeline` places an op on the timeline (null = its moment was cut).
 * `hold` leaves the times alone (the user asked for the name to stay up).
 */
export function settleCards(ops: PlanOp[], o: { toTimeline: (op: PlanOp) => Span | null; closeups: Span[]; cuts: number[]; hold?: boolean }): PlanOp[] {
  const cards = ops.filter((op) => isProductCard(op) && op.text?.trim());
  if (!cards.length) return ops;
  const names = new Set(cards.map((c) => cardKey(c.text!)));
  const single = names.size <= 1;
  const clean = (op: PlanOp): PlanOp => {
    if (!single || !INDEX.test(op.text!)) return op;
    const index = op.text!.match(INDEX)![1];
    return { ...op, text: withoutIndex(op.text!), highlights: op.highlights?.filter((h) => h.trim() !== index.trim() && h.trim() !== index.replace(/[.)]/, "")) };
  };

  const out: PlanOp[] = [];
  const done = new Set<string>();
  for (const op of ops) {
    if (!isProductCard(op) || !op.text?.trim()) {
      out.push(op);
      continue;
    }
    // a name split over two tags (brand left, model right) is a layout of its own: only its index changes
    if (o.hold || op.position === "custom") {
      out.push(clean(op));
      continue;
    }
    const key = cardKey(op.text);
    if (done.has(key)) continue;
    done.add(key);
    const spans = cards
      .filter((c) => cardKey(c.text!) === key && c.position !== "custom")
      .map(o.toTimeline)
      .filter((s): s is Span => !!s && s.end > s.start)
      .sort((a, b) => a.start - b.start);
    if (!spans.length) {
      out.push(clean(op)); // its moment was cut away: the compiler says so to the user
      continue;
    }
    // the plan may already pause the card; pauses longer than a few seconds are its own choice and stay
    const talks: Span[] = [];
    for (const s of spans) {
      const t = talks[talks.length - 1];
      if (t && s.start - t.end < 6) t.end = Math.max(t.end, s.end);
      else talks.push({ ...s });
    }
    for (const t of talks)
      for (const m of cardMoments(t, o.closeups, o.cuts, single ? KEEP_WHOLE : KEEP_WHOLE_MANY)) out.push({ ...clean(op), timeRef: "timeline", assetId: "", start: m.start, end: m.end });
  }
  return out;
}

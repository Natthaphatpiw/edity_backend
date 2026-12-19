/**
 * A text burned into the footage that a plan cuts out has to go whole. The clip reader gives the times of
 * a text to a third of a second or so (measured, docs/AI.md), so a cut placed right at the time it gave can
 * leave the text on screen for a few frames. Runs on the final edges, after they were moved off the words.
 */
import type { PlanOp, PlanSegment, VideoUnderstanding } from "./contracts";

/** how long past the time it was given a text can still be on screen */
const MARGIN = 0.5;
/** shown no longer than this in the whole cut, nobody can read it: the plan meant to cut it out */
const FLASH = 0.6;
/** a shot left shorter than this is only a blink */
const SHORTEST = 0.5;
/** room left before and after a spoken line */
const BREATH = 0.08;

type Span = { start: number; end: number };
const shared = (a: Span, b: Span) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const middle = (s: Span) => (s.start + s.end) / 2;

/** Takes what is left of the texts a plan cut out from its segments. Words and texts the plan keeps are never cut into. */
export function clearCutTexts(segments: PlanSegment[], ops: PlanOp[], understanding: VideoUnderstanding | null): { segments: PlanSegment[]; ops: PlanOp[] } {
  const gone = new Map<string, Span[]>();
  for (const u of understanding ?? []) {
    const mine = segments.filter((g) => g.assetId === u.assetId).map((g) => ({ start: g.from, end: g.to }));
    const kept = (s: Span) => mine.reduce((t, g) => t + shared(g, s), 0);
    const texts = (u.existingText ?? []).filter((x) => x.end > x.start);
    const isCut = (x: Span) => kept(x) <= Math.min(FLASH, (x.end - x.start) / 2);
    const said = (u.transcript ?? []).filter((l) => kept(l) > (l.end - l.start) * 0.6);
    const spans = texts.filter(isCut).map((x) => {
      let start = x.start - MARGIN,
        end = x.end + MARGIN;
      for (const t of texts) {
        if (isCut(t)) continue;
        if (t.start >= x.end - 0.1) end = Math.min(end, Math.max(x.end, t.start));
        if (t.end <= x.start + 0.1) start = Math.max(start, Math.min(x.start, t.end));
      }
      for (const l of said) {
        if (!shared(l, { start: start - BREATH, end: end + BREATH })) continue;
        if (middle(l) >= middle(x)) end = Math.min(end, l.start - BREATH);
        else start = Math.max(start, l.end + BREATH);
      }
      return { start, end };
    });
    gone.set(u.assetId, spans.filter((s) => s.end > s.start));
  }

  const out: PlanSegment[] = [];
  /** what left the timeline: when it began, and how long it was */
  const holes: { at: number; length: number }[] = [];
  let at = 0;
  segments.forEach((g, i) => {
    const speed = g.speed || 1;
    let left: Span[] = [{ start: g.from, end: g.to }];
    for (const s of gone.get(g.assetId) ?? [])
      left = left.flatMap((p) => (shared(p, s) ? [{ start: p.start, end: s.start }, { start: s.end, end: p.end }].filter((x) => x.end - x.start > 0.01) : [p]));
    const whole = left.length === 1 && left[0].start === g.from && left[0].end === g.to;
    if (!whole) {
      const said = understanding?.find((u) => u.assetId === g.assetId)?.transcript ?? [];
      const before = segments[i - 1],
        after = segments[i + 1];
      // a short rest stays when it carries words, or runs on into the shot beside it
      const runsOn = (p: Span) =>
        (p.start === g.from && before?.assetId === g.assetId && Math.abs(before.to - p.start) < 0.02) || (p.end === g.to && after?.assetId === g.assetId && Math.abs(after.from - p.end) < 0.02);
      left = left.filter((p) => p.end - p.start >= SHORTEST || (p.end - p.start >= 0.2 && (runsOn(p) || said.some((l) => shared(l, p) > (l.end - l.start) * 0.6))));
    }
    let cursor = g.from;
    for (const p of [...left, { start: g.to, end: g.to }]) {
      if (p.start > cursor) holes.push({ at: at + (cursor - g.from) / speed, length: (p.start - cursor) / speed });
      cursor = p.end;
    }
    left.forEach((p, n) => out.push({ ...g, from: p.start, to: p.end, transition: n ? "none" : g.transition }));
    at += (g.to - g.from) / speed;
  });
  if (!holes.length || !out.length) return { segments, ops };
  // what is placed by the clock of the cut moves with the pictures
  const moved = (t: number) => t - holes.reduce((s, h) => s + Math.min(h.length, Math.max(0, t - h.at)), 0);
  return { segments: out, ops: ops.map((o) => (o.timeRef === "timeline" ? { ...o, start: moved(o.start), end: moved(o.end) } : o)) };
}

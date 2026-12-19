/**
 * A text burned into the footage is part of the picture: the only way to take it out is to cut out the time it
 * is on screen. The clip reader gives that time to a third of a second or so (measured, docs/AI.md), so a cut
 * placed right at the time it gave can leave the text there for a few frames. This takes out, whole, the texts
 * the plan names in `cutTexts` and those it left only a flash of. It runs on the final edges, after they were
 * moved off the words. Words and texts the plan keeps are never cut into.
 */
import type { EditScript, PlanOp, PlanSegment, VideoUnderstanding } from "./contracts";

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
const seconds = (segments: PlanSegment[]) => segments.reduce((t, g) => t + (g.to - g.from) / (g.speed || 1), 0);

export interface ClearedCut {
  segments: PlanSegment[];
  ops: PlanOp[];
  /** texts the plan wanted out that are still seen: words are spoken over them, or little would be left of the clip */
  left: string[];
}

export function clearCutTexts(script: Pick<EditScript, "ops" | "cutTexts">, segments: PlanSegment[], understanding: VideoUnderstanding | null): ClearedCut {
  const named = (script.cutTexts ?? []).filter((x) => x.end > x.start);
  const seen = (gs: PlanSegment[], assetId: string, s: Span) => gs.reduce((t, g) => t + (g.assetId === assetId ? shared({ start: g.from, end: g.to }, s) : 0), 0);

  /** per file: the spans to take out, and the spoken lines the plan keeps */
  const gone = new Map<string, Span[]>(),
    said = new Map<string, Span[]>();
  for (const assetId of new Set(segments.map((g) => g.assetId))) {
    const u = understanding?.find((x) => x.assetId === assetId);
    const kept = (s: Span) => seen(segments, assetId, s);
    const mine = named.filter((x) => x.assetId === assetId);
    const texts = (u?.existingText ?? []).filter((x) => x.end > x.start);
    const isOut = (x: Span) => kept(x) <= Math.min(FLASH, (x.end - x.start) / 2) || mine.some((n) => shared(n, x) > (x.end - x.start) / 2);
    const lines = (u?.transcript ?? []).filter((l) => kept(l) > (l.end - l.start) * 0.6);
    said.set(assetId, lines);
    gone.set(
      assetId,
      [...texts.filter(isOut), ...mine].flatMap((x) => {
        // spoken over: cutting around the words would only make it blink
        if (lines.reduce((t, l) => t + shared(l, x), 0) > FLASH) return [];
        let start = x.start - MARGIN,
          end = x.end + MARGIN;
        for (const t of texts) {
          if (isOut(t)) continue;
          if (t.start >= x.end - 0.1) end = Math.min(end, Math.max(x.end, t.start));
          if (t.end <= x.start + 0.1) start = Math.max(start, Math.min(x.start, t.end));
        }
        for (const l of lines) {
          if (!shared(l, { start: start - BREATH, end: end + BREATH })) continue;
          if (middle(l) >= middle(x)) end = Math.min(end, l.start - BREATH);
          else start = Math.max(start, l.end + BREATH);
        }
        return end > start ? [{ start, end }] : [];
      }),
    );
  }

  const out: PlanSegment[] = [];
  /** what left the timeline: when it began, and how long it was */
  const holes: { at: number; length: number }[] = [];
  let at = 0;
  segments.forEach((g, i) => {
    const speed = g.speed || 1;
    let left: Span[] = [{ start: g.from, end: g.to }];
    for (const s of gone.get(g.assetId)!)
      left = left.flatMap((p) => (shared(p, s) ? [{ start: p.start, end: s.start }, { start: s.end, end: p.end }].filter((x) => x.end - x.start > 0.01) : [p]));
    if (left.length !== 1 || left[0].start !== g.from || left[0].end !== g.to) {
      const before = segments[i - 1],
        after = segments[i + 1];
      const words = said.get(g.assetId)!;
      // a short rest stays when it carries words that are kept, or runs on into the shot beside it
      const runsOn = (p: Span) =>
        (p.start === g.from && before?.assetId === g.assetId && Math.abs(before.to - p.start) < 0.02) || (p.end === g.to && after?.assetId === g.assetId && Math.abs(after.from - p.end) < 0.02);
      left = left.filter((p) => p.end - p.start >= SHORTEST || (p.end - p.start >= 0.2 && runsOn(p)) || words.some((l) => shared(l, p) > 0.02));
    }
    let cursor = g.from;
    for (const p of [...left, { start: g.to, end: g.to }]) {
      if (p.start > cursor) holes.push({ at: at + (cursor - g.from) / speed, length: (p.start - cursor) / speed });
      cursor = p.end;
    }
    left.forEach((p, n) => out.push({ ...g, from: p.start, to: p.end, transition: n ? "none" : g.transition }));
    at += (g.to - g.from) / speed;
  });

  const enough = seconds(out) >= seconds(segments) / 2;
  const final = enough ? out : segments;
  const left = [...new Set(named.filter((x) => seen(final, x.assetId, x) > 0.15).map((x) => x.text.replace(/\s+/g, " ").trim()))];
  if (!enough || !holes.length) return { segments: final, ops: script.ops, left };
  // what is placed by the clock of the cut moves with the pictures
  const moved = (t: number) => t - holes.reduce((s, h) => s + Math.min(h.length, Math.max(0, t - h.at)), 0);
  const follow = (o: PlanOp) => {
    const start = moved(o.start);
    // what sat on a picture that is gone still gets a second, so a headline can be read
    return { ...o, start, end: Math.max(moved(o.end), start + Math.min(1, o.end - o.start)) };
  };
  return { segments: final, ops: script.ops.map((o) => (o.timeRef === "timeline" ? follow(o) : o)), left };
}

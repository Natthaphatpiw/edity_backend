import type { AssetUnderstanding, ChunkAnalysis } from "./contracts";

export const CHUNK_SECONDS = 120;
export const CHUNK_OVERLAP = 1.5;

/** Chunk windows for an asset, e.g. 10 min → 5 windows of 2 min (+1.5s overlap). */
export function chunkWindows(duration: number, size = CHUNK_SECONDS) {
  const out: { start: number; end: number }[] = [];
  for (let s = 0; s < duration - 0.05; s += size) out.push({ start: s, end: Math.min(duration, s + size + CHUNK_OVERLAP) });
  return out;
}

type Timed = { start: number; end: number };

/**
 * The model is told to use absolute source seconds, but some answers come back
 * relative to the chunk. Detect that and shift; then clamp into the window.
 */
export function normalizeChunk(a: ChunkAnalysis, win: { start: number; end: number }): ChunkAnalysis {
  const all: Timed[] = [
    ...(a.transcript ?? []),
    ...(a.products ?? []),
    ...(a.existingText ?? []),
    ...(a.scenes ?? []),
    ...(a.silenceReview ?? []),
    ...(a.fillers ?? []),
    ...(a.retakes ?? []),
    ...(a.highlights ?? []),
    ...(a.claims ?? []),
  ];
  const len = win.end - win.start;
  const looksRelative = win.start > 1 && all.length > 0 && all.every((x) => x.end <= len + 1) && all.some((x) => x.start < win.start - 1);
  const shift = looksRelative ? win.start : 0;
  const fix = <T extends Timed>(xs: T[]) =>
    xs
      .map((x) => ({ ...x, start: Math.max(win.start, Math.min(win.end, x.start + shift)), end: Math.max(win.start, Math.min(win.end, x.end + shift)) }))
      .filter((x) => x.end > x.start);
  return {
    summary: a.summary,
    hasExistingMusic: a.hasExistingMusic,
    transcript: fix(a.transcript ?? []),
    products: fix(a.products ?? []),
    existingText: fix(a.existingText ?? []),
    scenes: fix(a.scenes ?? []),
    silenceReview: fix(a.silenceReview ?? []),
    fillers: fix(a.fillers ?? []),
    retakes: fix(a.retakes ?? []),
    highlights: fix(a.highlights ?? []),
    claims: fix(a.claims ?? []),
  };
}

function dedupe<T extends Timed & { text?: string }>(xs: T[]): T[] {
  const sorted = [...xs].sort((a, b) => a.start - b.start);
  const out: T[] = [];
  for (const x of sorted) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.start - x.start) < 0.4 && (prev.text ?? "") === (x.text ?? "")) continue;
    if (prev && x.text && prev.text === x.text && x.start < prev.end) continue; // same line seen by two overlapping chunks
    out.push(x);
  }
  return out;
}

/** Merge per-chunk analyses into one understanding of the whole asset. */
export function mergeChunks(
  meta: { assetId: string; assetName: string; duration: number; signalSilences: Timed[] },
  parts: { win: { start: number; end: number }; analysis: ChunkAnalysis | null }[],
): AssetUnderstanding {
  const ok = parts.filter((p) => p.analysis).map((p) => normalizeChunk(p.analysis!, p.win));
  const cat = <K extends keyof ChunkAnalysis>(k: K) => ok.flatMap((a) => a[k] as unknown as Timed[]);
  return {
    ...meta,
    chunks: parts.map((p) => ({ ...p.win, ok: !!p.analysis })),
    summary: ok.map((a, i) => `[ช่วง ${i + 1}] ${a.summary}`).join("\n"),
    hasExistingMusic: ok.some((a) => !!a.hasExistingMusic),
    transcript: dedupe(cat("transcript") as ChunkAnalysis["transcript"]),
    products: dedupe(cat("products") as ChunkAnalysis["products"]).map((p, i) => ({ ...p, index: p.index || i + 1 })),
    existingText: dedupe(cat("existingText") as ChunkAnalysis["existingText"]),
    scenes: dedupe(cat("scenes") as ChunkAnalysis["scenes"]),
    silenceReview: dedupe(cat("silenceReview") as ChunkAnalysis["silenceReview"]),
    fillers: dedupe(cat("fillers") as ChunkAnalysis["fillers"]),
    retakes: dedupe(cat("retakes") as ChunkAnalysis["retakes"]),
    highlights: dedupe(cat("highlights") as ChunkAnalysis["highlights"]),
    claims: dedupe(cat("claims") as ChunkAnalysis["claims"]),
  };
}

/** Rounds numbers so the planner prompt stays compact. */
export function compact<T>(x: T): T {
  return JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)));
}

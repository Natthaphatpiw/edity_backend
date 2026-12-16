/**
 * The user's own pictures and extra clips inside the plan. Pure: the browser and the API
 * (POST /v1/edit/compile) run this same file.
 *
 *   forPlanner(), forPlannerOverlays()  what the planner is told about them
 *   settleUserPictures()                makes the plan use every picture exactly once, or say why not
 *   settleUserOverlays()                the same for extra video clips
 *
 * Where they sit in the frame is decided later, by the compiler (picture-layout.ts).
 */
import { OVERLAY_LAYOUTS, type EditScript, type OverlayClipInfo, type OverlayLayout, type PictureInfo, type PlanOp, type UserOverlay, type UserPicture, type VideoUnderstanding } from "./contracts";
import { LAYOUT_RULES, layoutFor } from "./picture-layout";
import type { MediaAsset } from "../editor/types";

/** the pictures as the planner sees them (the crop focus stays with the compiler) */
export function forPlanner(assets: MediaAsset[], notes: Map<string, PictureInfo>): (Omit<UserPicture, "focusX" | "focusY">)[] {
  return assets.flatMap((a) => {
    const n = notes.get(a.id) ?? a.picture;
    const up = a.userPrompt?.trim() || n?.userPrompt?.trim() || undefined;
    if (!n) return [];
    return [
      {
        id: a.id,
        name: a.name,
        width: a.width ?? 0,
        height: a.height ?? 0,
        description: n.description,
        shows: n.shows,
        text: n.text,
        kind: n.kind,
        orientation: n.orientation,
        readsSmall: n.readsSmall,
        ...(up ? { userPrompt: up } : {}),
      },
    ];
  });
}

/** Thai has no spaces between words: compare by pairs of letters */
function alike(a: string, b: string): number {
  const grams = (s: string) => {
    const t = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const set = new Set<string>();
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const A = grams(a),
    B = grams(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const g of A) if (B.has(g)) both++;
  // how much of the spoken line is found in the picture's notes
  return both / B.size;
}

const isOwn = (o: PlanOp) => o.tool === "image" && !!o.pictureId;
const spanOf = (o: PlanOp) => ({ start: Math.min(o.start, o.end ?? o.start), end: Math.max(o.end ?? o.start + 2, o.start + 0.5) });

/**
 * Makes the plan keep its promise about the user's pictures. After this:
 *   - every picture is in exactly one image op, or in `skippedPictures` with a reason
 *     (a picture the plan forgot is put where its notes best match what is being said,
 *      or, with no match, in a kept stretch away from the other pictures)
 *   - an op that names a picture that does not exist is gone
 *   - a found or drawn picture planned for the same moment as one of the user's is gone
 *   - each reason for leaving a picture out is in the summary the user reads
 */
export function settleUserPictures(input: EditScript, pictures: { id: string; name: string; info?: PictureInfo }[], understanding: VideoUnderstanding | null): { script: EditScript; added: number; dropped: number } {
  if (!pictures.length) return { script: input, added: 0, dropped: 0 };
  const byId = new Map(pictures.map((p) => [p.id, p]));
  const seen = new Set<string>();
  let dropped = 0;
  let ops: PlanOp[] = [];
  for (const op of input.ops ?? []) {
    if (!isOwn(op)) {
      ops.push(op);
      continue;
    }
    const pic = byId.get(op.pictureId!);
    if (!pic || seen.has(pic.id)) {
      dropped++;
      continue;
    }
    seen.add(pic.id);
    ops.push({ ...op, imageAssetId: pic.id, layout: layoutFor(op.layout, pic.info), imageQuery: undefined, imagePrompt: undefined });
  }

  const reasons = new Map<string, string>();
  for (const s of input.skippedPictures ?? []) {
    const reason = (s?.reason ?? "").trim();
    // a picture the creator wrote a note for was asked for: the plan may not leave it out
    if (s && byId.has(s.pictureId) && !seen.has(s.pictureId) && reason && !byId.get(s.pictureId)!.info?.userPrompt?.trim()) reasons.set(s.pictureId, reason);
  }

  // pictures the plan neither placed nor explained: place them here
  let added = 0;
  let spread = 0;
  const kept = (input.segments ?? []).filter((g) => g.to > g.from);
  const unmatched = pictures.filter((p) => !seen.has(p.id) && !reasons.has(p.id)).length;
  for (const pic of pictures) {
    if (seen.has(pic.id) || reasons.has(pic.id) || !kept.length) continue;
    const layout = layoutFor(undefined, pic.info);
    const seconds = LAYOUT_RULES[layout].seconds;
    const taken = ops.filter(isOwn).map((o) => ({ assetId: o.assetId, ...spanOf(o) }));
    const free = (assetId: string, start: number) => !taken.some((t) => t.assetId === assetId && start < t.end + 0.3 && start + seconds > t.start - 0.3);
    const inKept = (assetId: string, t: number) => kept.some((g) => g.assetId === assetId && t >= g.from - 0.05 && t <= g.to - 0.4);
    // 1) the spoken line the creator's note matches best, then the line the picture's own notes match best
    const asked = pic.info?.userPrompt?.trim() ?? "";
    const notes = pic.info ? `${pic.info.text} ${pic.info.description} ${pic.info.shows}` : "";
    let best: { assetId: string; start: number; score: number } | null = null;
    for (const [words, floor] of [
      [asked, 0.22],
      [notes, 0.34],
    ] as const) {
      if (best || !words.trim()) continue;
      for (const u of understanding ?? [])
        for (const line of u.transcript ?? []) {
          const score = alike(words, line.text);
          if (score >= floor && (!best || score > best.score) && inKept(u.assetId, line.start) && free(u.assetId, line.start)) best = { assetId: u.assetId, start: line.start, score };
        }
    }
    // 2) otherwise spread them over the clip: the n-th unmatched picture near n/(count+1) of the kept time,
    //    at the start of a kept stretch (a cut is where a picture comes in most naturally), never on the opening hook
    if (!best) {
      spread++;
      const total = kept.reduce((s, g) => s + (g.to - g.from), 0);
      const target = (total * spread) / (unmatched + 1);
      let near = Infinity,
        at = 0;
      for (const g of kept) {
        const start = g.from + Math.min(0.4, (g.to - g.from) / 4);
        const d = Math.abs(at - target) + (at < Math.min(2.5, total / 4) ? 1000 : 0);
        at += g.to - g.from;
        if (!free(g.assetId, start) || d >= near) continue;
        near = d;
        best = { assetId: g.assetId, start, score: 0 };
      }
    }
    if (!best) {
      reasons.set(pic.id, "คลิปสั้นเกินกว่าจะใส่รูปนี้เพิ่มได้");
      continue;
    }
    seen.add(pic.id);
    added++;
    ops.push({ tool: "image", why: `รูปของคุณ: ${pic.info?.description ?? pic.name}`, timeRef: "source", assetId: best.assetId, start: best.start, end: best.start + seconds, pictureId: pic.id, imageAssetId: pic.id, layout });
  }

  // the user's pictures win the moment over found or drawn ones
  const mine = ops.filter(isOwn).map((o) => ({ ref: o.timeRef, assetId: o.assetId, ...spanOf(o) }));
  ops = ops.filter((o) => {
    if (o.tool !== "image" || isOwn(o)) return true;
    const s = spanOf(o);
    const clash = mine.some((m) => m.ref === o.timeRef && m.assetId === o.assetId && s.start < m.end && s.end > m.start);
    if (clash) dropped++;
    return !clash;
  });

  const skippedPictures = [...reasons].map(([pictureId, reason]) => ({ pictureId, reason }));
  const said = skippedPictures.map((s) => `ไม่ได้ใส่รูป “${byId.get(s.pictureId)!.info?.description || byId.get(s.pictureId)!.name}” เพราะ${s.reason.replace(/^เพราะ/, "")}`);
  const summary = said.length ? `${(input.summary ?? "").trim()} ${said.join(" ")}`.trim() : input.summary;
  return { script: { ...input, ops, summary, skippedPictures }, added, dropped };
}

/* ---------------- extra clips ---------------- */
const isOverlayLayout = (v: unknown): v is OverlayLayout => typeof v === "string" && (OVERLAY_LAYOUTS as readonly string[]).includes(v);

export function forPlannerOverlays(assets: MediaAsset[], notes: Map<string, OverlayClipInfo>): UserOverlay[] {
  return assets.flatMap((a) => {
    const n = notes.get(a.id) ?? a.overlay;
    const up = a.userPrompt?.trim() || n?.userPrompt?.trim() || undefined;
    if (!n) {
      return [
        {
          id: a.id,
          name: a.name,
          duration: a.duration,
          width: a.width ?? 0,
          height: a.height ?? 0,
          description: a.name.replace(/\.[^.]+$/, "").slice(0, 60),
          shows: "",
          bestStart: 0,
          bestEnd: Math.min(a.duration || 4, 4),
          orientation: (a.width ?? 0) > (a.height ?? 0) * 1.15 ? "landscape" : (a.height ?? 0) > (a.width ?? 0) * 1.15 ? "portrait" : "square",
          suggestedPlacement: "pip",
          suggestedMoment: "",
          ...(up ? { userPrompt: up } : {}),
        },
      ];
    }
    return [{ id: a.id, name: a.name, duration: a.duration, width: a.width ?? 0, height: a.height ?? 0, ...n, ...(up ? { userPrompt: up } : {}) }];
  });
}

const isUserOverlayOp = (o: PlanOp) => o.tool === "overlay" && !!o.overlayId;
const overlaySpan = (o: PlanOp) => ({ start: Math.min(o.start, o.end ?? o.start), end: Math.max(o.end ?? o.start + 3, o.start + 0.8) });

/** the placement a creator's note asks for: "เต็มจอ" cutaway, "แบ่งครึ่ง" split, "มุมจอ" pip */
function overlayModeFromWords(note?: string): OverlayLayout | undefined {
  const t = (note ?? "").toLowerCase();
  if (/แบ่งครึ่ง|บน.?ล่าง|split/.test(t)) return "split";
  if (/เต็มจอ|สลับ|cutaway|b-?roll/.test(t)) return "cutaway";
  if (/มุมจอ|จอเล็ก|ซ้อน|pip|กรอบเล็ก/.test(t)) return "pip";
  return undefined;
}

/**
 * Ensures every handed secondary video clip is placed (with valid clipFrom..clipTo) or explained in skippedOverlays.
 */
export function settleUserOverlays(
  input: EditScript,
  overlays: { id: string; name: string; duration: number; info?: OverlayClipInfo }[],
  understanding: VideoUnderstanding | null,
): { script: EditScript; added: number; dropped: number } {
  if (!overlays.length) return { script: input, added: 0, dropped: 0 };
  const byId = new Map(overlays.map((o) => [o.id, o]));
  const placed = new Set<string>();
  let dropped = 0;
  const ops: PlanOp[] = [];
  for (const op of input.ops ?? []) {
    if (!isUserOverlayOp(op)) {
      ops.push(op);
      continue;
    }
    const ov = byId.get(op.overlayId!);
    if (!ov) {
      dropped++;
      continue;
    }
    placed.add(ov.id);
    const mode: OverlayLayout = isOverlayLayout(op.overlayMode) ? op.overlayMode : (ov.info?.suggestedPlacement ?? "pip");
    const maxD = Math.max(0.5, ov.duration || 4);
    const from = typeof op.clipFrom === "number" && Number.isFinite(op.clipFrom) ? Math.max(0, Math.min(maxD - 0.5, op.clipFrom)) : Math.max(0, Math.min(maxD - 0.5, ov.info?.bestStart ?? 0));
    const defaultTo = Math.min(maxD, Math.max(from + 2, ov.info?.bestEnd ?? from + 4));
    const to = typeof op.clipTo === "number" && Number.isFinite(op.clipTo) && op.clipTo > from + 0.4 ? Math.min(maxD, op.clipTo) : defaultTo;
    ops.push({ ...op, overlayMode: mode, clipFrom: from, clipTo: to, muteOverlay: op.muteOverlay !== false });
  }

  const reasons = new Map<string, string>();
  for (const s of input.skippedOverlays ?? []) {
    const reason = (s?.reason ?? "").trim();
    // a clip the creator wrote a note for was asked for: the plan may not leave it out
    if (s && byId.has(s.overlayId) && !placed.has(s.overlayId) && reason && !byId.get(s.overlayId)!.info?.userPrompt?.trim()) reasons.set(s.overlayId, reason);
  }

  let added = 0;
  let spread = 0;
  const kept = (input.segments ?? []).filter((g) => g.to > g.from);
  const unmatched = overlays.filter((o) => !placed.has(o.id) && !reasons.has(o.id)).length;
  for (const ov of overlays) {
    if (placed.has(ov.id) || reasons.has(ov.id) || !kept.length) continue;
    const mode: OverlayLayout = overlayModeFromWords(ov.info?.userPrompt) ?? ov.info?.suggestedPlacement ?? "pip";
    const maxD = Math.max(1, ov.duration || 4);
    const clipFrom = Math.max(0, Math.min(maxD - 0.8, ov.info?.bestStart ?? 0));
    const clipTo = Math.min(maxD, Math.max(clipFrom + 2.5, ov.info?.bestEnd ?? clipFrom + 4));
    const seconds = Math.min(5, Math.max(2, clipTo - clipFrom));
    const taken = ops.filter(isUserOverlayOp).map((o) => ({ assetId: o.assetId, ...overlaySpan(o) }));
    const free = (assetId: string, start: number) => !taken.some((t) => t.assetId === assetId && start < t.end + 0.4 && start + seconds > t.start - 0.4);
    const inKept = (assetId: string, t: number) => kept.some((g) => g.assetId === assetId && t >= g.from - 0.05 && t <= g.to - 0.5);
    // the spoken line the creator's note matches best, then the line the clip's own notes match best
    const asked = ov.info?.userPrompt?.trim() ?? "";
    const notes = ov.info ? `${ov.info.description} ${ov.info.shows} ${ov.info.suggestedMoment}` : "";
    let best: { assetId: string; start: number; score: number } | null = null;
    for (const [words, floor] of [
      [asked, 0.22],
      [notes, 0.3],
    ] as const) {
      if (best || !words.trim()) continue;
      for (const u of understanding ?? []) {
        for (const line of u.transcript ?? []) {
          const score = alike(words, line.text);
          if (score >= floor && (!best || score > best.score) && inKept(u.assetId, line.start) && free(u.assetId, line.start)) {
            best = { assetId: u.assetId, start: line.start, score };
          }
        }
      }
    }
    if (!best) {
      spread++;
      const total = kept.reduce((s, g) => s + (g.to - g.from), 0);
      const target = (total * spread) / (unmatched + 1);
      let near = Infinity,
        at = 0;
      for (const g of kept) {
        const start = g.from + Math.min(0.4, (g.to - g.from) / 4);
        const d = Math.abs(at - target) + (at < Math.min(2.5, total / 4) ? 1000 : 0);
        at += g.to - g.from;
        if (!free(g.assetId, start) || d >= near) continue;
        near = d;
        best = { assetId: g.assetId, start, score: 0 };
      }
    }
    if (!best) {
      reasons.set(ov.id, "คลิปสั้นเกินกว่าจะใส่คลิปรองนี้เพิ่มได้");
      continue;
    }
    placed.add(ov.id);
    added++;
    ops.push({
      tool: "overlay",
      why: `คลิปเสริมของคุณ: ${ov.info?.description ?? ov.name}`,
      timeRef: "source",
      assetId: best.assetId,
      start: best.start,
      end: best.start + seconds,
      overlayId: ov.id,
      overlayMode: mode,
      clipFrom,
      clipTo,
      muteOverlay: true,
    });
  }

  const skippedOverlays = [...reasons].map(([overlayId, reason]) => ({ overlayId, reason }));
  const said = skippedOverlays.map((s) => `ไม่ได้ใส่คลิปรอง “${byId.get(s.overlayId)!.info?.description || byId.get(s.overlayId)!.name}” เพราะ${s.reason.replace(/^เพราะ/, "")}`);
  const summary = said.length ? `${(input.summary ?? "").trim()} ${said.join(" ")}`.trim() : input.summary;
  return { script: { ...input, ops, summary, skippedOverlays }, added, dropped };
}

/**
 * TemplateSpec → editable Project. Each slot becomes a placeholder image on the main
 * track (what to film + a hint), so the template is usable before any footage exists.
 * Texts, SFX, stickers and music land at their slot-relative times.
 *
 * Pure: the browser (compile.ts) and the API (POST /v1/edit/template) run this same file. Who
 * calls it says how a placeholder is drawn.
 */
import { addAsset, addClip, createProject, mainTrack, makeAudioClip, makeImageClip, makeVideoClip, uid } from "../editor/ops";
import { DEFAULT_TRANSFORM, FILTER_PRESETS, ANIMATION_LABELS, TRANSITION_LABELS, textPreset } from "../editor/presets";
import { type AnimationType, type ImageClip, type MediaAsset, type Project, type TransitionType, type VideoClip, type ZoomKey } from "../editor/types";
import { MUSIC_LIBRARY, SFX_LIBRARY, resolveSfxId } from "../library/catalog";
import { libraryAssetFromItem } from "../ai/library-asset";
import type { SlotMotion, StickerCorner, TemplateSpec, TextPosition } from "../ai/template-spec";

const Y: Record<TextPosition, number> = { top: 0.165, upper: 0.27, middle: 0.5, lower: 0.66, bottom: 0.76 };
const CORNER: Record<StickerCorner, { x: number; y: number }> = {
  "top-left": { x: 0.2, y: 0.2 },
  "top-right": { x: 0.8, y: 0.2 },
  "bottom-left": { x: 0.2, y: 0.7 },
  "bottom-right": { x: 0.8, y: 0.7 },
  center: { x: 0.5, y: 0.5 },
};

export function motionKeys(motion: SlotMotion, d: number): ZoomKey[] | undefined {
  if (motion === "punch-in") return [{ t: 0, scale: 1, x: 0.5, y: 0.5 }, { t: Math.min(0.22, d / 3), scale: 1.16, x: 0.5, y: 0.45 }];
  if (motion === "slow-push") return [{ t: 0, scale: 1, x: 0.5, y: 0.5 }, { t: d, scale: 1.12, x: 0.5, y: 0.5 }];
  return undefined;
}

/** the picture standing in an empty slot; `url` may stay empty when the caller draws it later */
export type DrawSlot = (index: number, total: number, label: string, hint: string, aspect: Project["aspectRatio"]) => { url: string; width: number; height: number };

export function compileTemplate(spec: TemplateSpec, name: string, draw: DrawSlot): Project {
  let p: Project = { ...createProject(name || "เทมเพลตใหม่"), aspectRatio: spec.aspectRatio };
  const main = mainTrack(p);
  const filter = FILTER_PRESETS[spec.filterPreset] ? { preset: spec.filterPreset, ...FILTER_PRESETS[spec.filterPreset].values } : undefined;

  // slots → placeholders on the main track
  const starts: number[] = [];
  let t = 0;
  spec.slots.forEach((slot, i) => {
    starts.push(t);
    const img = draw(i, spec.slots.length, slot.label, slot.hint, spec.aspectRatio);
    const asset: MediaAsset = {
      id: uid("ast"),
      kind: "image",
      name: `ช่อง ${i + 1}: ${slot.label}`,
      url: img.url,
      duration: 0,
      width: img.width,
      height: img.height,
      thumbnail: img.url,
      source: "placeholder",
      slot: { index: i, label: slot.label, hint: slot.hint },
    };
    p = addAsset(p, asset);
    const clip: ImageClip = { ...makeImageClip(asset, t, slot.duration), trackId: main.id, name: asset.name };
    if (filter) clip.filter = { ...filter };
    if (i > 0 && slot.transition !== "none" && TRANSITION_LABELS[slot.transition]) clip.transition = { type: slot.transition as TransitionType, duration: 0.35 };
    const zoom = motionKeys(slot.motion, slot.duration);
    if (zoom) clip.zoom = zoom;
    p = { ...p, clips: [...p.clips, clip] };
    t += slot.duration;
  });
  const total = t;
  const at = (slot: number, offset: number) => Math.min(Math.max(0, (starts[slot] ?? 0) + Math.max(0, offset)), Math.max(0, total - 0.3));

  for (const tx of spec.texts) {
    const preset = textPreset(tx.preset);
    const start = at(tx.slot, tx.offset);
    const anim = (ANIMATION_LABELS[tx.animationIn] ? tx.animationIn : "pop") as AnimationType;
    p = addClip(p, {
      id: uid("clp"),
      type: "text",
      name: tx.text.slice(0, 24),
      text: tx.text,
      role: preset.role,
      start,
      duration: Math.max(0.4, Math.min(tx.duration, total - start)),
      style: { ...preset.style },
      transform: { ...DEFAULT_TRANSFORM, y: Y[tx.position] ?? 0.2 },
      highlights: tx.highlights?.length ? tx.highlights : undefined,
      animationIn: { type: anim, duration: 0.35 },
    });
  }

  for (const s of spec.sfx) {
    const item = SFX_LIBRARY.find((x) => x.id === resolveSfxId(s.id));
    if (!item) continue;
    const asset = libraryAssetFromItem(item);
    p = addAsset(p, asset);
    p = addClip(p, makeAudioClip(asset, at(s.slot, s.offset), { role: "sfx", volume: item.meta?.recommendedVolume ?? 0.48 }));
  }

  for (const st of spec.stickers) {
    const start = at(st.slot, st.offset);
    p = addClip(p, {
      id: uid("clp"),
      type: "sticker",
      emoji: st.emoji,
      start,
      duration: Math.max(0.5, Math.min(st.duration, total - start)),
      size: 170,
      transform: { ...DEFAULT_TRANSFORM, ...CORNER[st.corner] },
      animationIn: { type: "pop", duration: 0.3 },
    });
  }

  const song = spec.music !== "none" ? MUSIC_LIBRARY.find((m) => m.id === spec.music) : undefined;
  if (song && total > 0) {
    const asset = libraryAssetFromItem(song);
    p = addAsset(p, asset);
    p = addClip(p, makeAudioClip(asset, 0, { role: "music", duration: total, volume: 0.32, loop: true, duck: true, fadeOut: 0.8 }));
  }
  return p;
}

/** Swap a placeholder slot for real footage, keeping the slot's length, look and motion. */
export function fillSlot(p: Project, clipId: string, asset: MediaAsset): Project {
  const old = p.clips.find((c) => c.id === clipId);
  if (!old || (old.type !== "image" && old.type !== "video")) return p;
  const slotLen = old.duration;
  // a short clip is slowed down (to half speed at most) so text timing still lines up
  const speed = asset.duration >= slotLen ? 1 : Math.max(0.5, asset.duration / slotLen);
  const base = makeVideoClip(asset, old.start, 0, Math.min(asset.duration, slotLen * speed));
  const clip: VideoClip = {
    ...base,
    trackId: old.trackId,
    speed,
    duration: Math.min(slotLen, asset.duration / speed),
    filter: old.filter,
    transition: old.transition,
    zoom: old.zoom,
    fit: "cover",
    name: asset.name,
  };
  const oldAsset = old.type === "image" ? old.assetId : null;
  let next: Project = { ...addAsset(p, asset), clips: p.clips.map((c) => (c.id === clipId ? clip : c)) };
  if (oldAsset && !next.clips.some((c) => "assetId" in c && c.assetId === oldAsset)) next = { ...next, assets: next.assets.filter((a) => a.id !== oldAsset) };
  return next;
}

/** placeholder clips on the main track, in order */
export function emptySlots(p: Project) {
  const ids = new Set(p.assets.filter((a) => a.source === "placeholder").map((a) => a.id));
  return p.clips.filter((c) => c.type === "image" && ids.has(c.assetId)).sort((a, b) => a.start - b.start);
}

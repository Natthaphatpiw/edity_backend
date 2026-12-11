/**
 * A template is a timeline skeleton: footage slots + text + sound, no footage of its own.
 *
 *   prompt ─▶ /v1/ai/template ─▶ TemplateSpec ─▶ compileTemplate() (frontend) ─▶ Project with placeholder slots
 *
 * Times inside texts/sfx/stickers are relative to the start of the slot they belong to,
 * so the template stays valid when slot lengths are edited.
 * Shared by the frontend and the backend (backend keeps a synced copy in src/shared/ai).
 */
import { ANIMATION_LABELS, FILTER_PRESETS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { MUSIC_LIBRARY, SFX_LIBRARY } from "../library/catalog";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const num = (description?: string) => ({ type: "number", ...(description ? { description } : {}) });
const en = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const arr = (items: object, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, object>, required: string[] = Object.keys(properties)) => ({ type: "object", properties, required });

/**
 * What the clip sells first (creators look for "a perfume template"), then the general formats.
 * The order is the order of the chips in the store. Keys are stored on every template row.
 */
export const TEMPLATE_CATEGORIES = {
  perfume: "น้ำหอม",
  skincare: "สกินแคร์",
  beauty: "เมคอัพ",
  supplement: "อาหารเสริม",
  food: "อาหาร/เครื่องดื่ม",
  fashion: "แฟชั่น",
  home: "ของใช้ในบ้าน",
  gadget: "แกดเจ็ต",
  shop: "โปร/ลดราคา",
  review: "รีวิวทั่วไป",
  tutorial: "สอน/ทีละขั้น",
  vlog: "วล็อก",
  travel: "ท่องเที่ยว",
  meme: "มีม/ตลก",
} as const;
export type TemplateCategory = keyof typeof TEMPLATE_CATEGORIES;

export type SlotMotion = "none" | "punch-in" | "slow-push" | "shake";
export type TextPosition = "top" | "upper" | "middle" | "lower" | "bottom";
export type StickerCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";

export interface TemplateSlot {
  /** what to film for this slot, shown on the placeholder */
  label: string;
  hint: string;
  duration: number;
  transition: string;
  motion: SlotMotion;
}
export interface TemplateText {
  slot: number;
  offset: number;
  duration: number;
  text: string;
  preset: string;
  position: TextPosition;
  animationIn: string;
  highlights: string[];
}
export interface TemplateSfx {
  slot: number;
  offset: number;
  id: string;
}
export interface TemplateSticker {
  slot: number;
  offset: number;
  duration: number;
  emoji: string;
  corner: StickerCorner;
}

export interface TemplateSpec {
  title: string;
  description: string;
  category: TemplateCategory;
  tags: string[];
  aspectRatio: "9:16" | "3:4" | "1:1" | "4:5" | "16:9";
  mood: string;
  music: string;
  filterPreset: string;
  slots: TemplateSlot[];
  texts: TemplateText[];
  sfx: TemplateSfx[];
  stickers: TemplateSticker[];
}

export const TEMPLATE_SPEC_SCHEMA = obj({
  title: str("ชื่อเทมเพลตสั้น จำง่าย ไม่เกิน 32 ตัวอักษร ห้ามอีโมจิ"),
  description: str("อธิบาย 1 ประโยคว่าเหมาะกับคลิปแบบไหน ห้ามอีโมจิ"),
  category: en(Object.keys(TEMPLATE_CATEGORIES)),
  tags: arr(str(), "แฮชแท็ก 3-6 คำ ไม่ต้องมี #"),
  aspectRatio: en(["9:16", "3:4", "1:1", "4:5", "16:9"]),
  mood: str("อารมณ์ของเทมเพลต"),
  music: en(["none", ...MUSIC_LIBRARY.map((m) => m.id)], "เพลงประกอบจากคลัง หรือ none"),
  filterPreset: en(Object.keys(FILTER_PRESETS)),
  slots: arr(
    obj({
      label: str("ช็อตที่ผู้ใช้ต้องถ่าย สั้นมาก เช่น 'หน้าตรง พูดฮุก' 'ซูมฉลากขวด'"),
      hint: str("คำแนะนำการถ่าย 1 ประโยค"),
      duration: num("วินาที 0.6-6"),
      transition: en(Object.keys(TRANSITION_LABELS), "ทรานสิชันตอนเข้าช็อตนี้ (ช็อตแรกใช้ none)"),
      motion: en(["none", "punch-in", "slow-push", "shake"]),
    }),
    "3-12 ช็อต รวมกันไม่เกิน 60 วินาที",
  ),
  texts: arr(
    obj({
      slot: num("ลำดับช็อต (เริ่ม 0) ที่ข้อความนี้ขึ้น"),
      offset: num("วินาทีนับจากต้นช็อตนั้น"),
      duration: num("วินาที"),
      text: str("ข้อความจริงที่จะขึ้นจอ ใช้คำกลาง ๆ ที่ผู้ใช้แก้ต่อได้ง่าย เช่น 'ชื่อสินค้า' หรือคำฮุกที่ใช้ได้ทั่วไป"),
      preset: en(Object.keys(TEXT_PRESETS)),
      position: en(["top", "upper", "middle", "lower", "bottom"]),
      animationIn: en(Object.keys(ANIMATION_LABELS)),
      highlights: arr(str(), "คำในข้อความที่จะเน้นสี"),
    }),
  ),
  sfx: arr(obj({ slot: num(), offset: num(), id: en(SFX_LIBRARY.map((s) => s.id)) }), "เสียงเอฟเฟกต์ตรงจังหวะข้อความหรือรอยตัด"),
  stickers: arr(
    obj({
      slot: num(),
      offset: num(),
      duration: num(),
      emoji: str("อีโมจิ 1 ตัว"),
      corner: en(["top-left", "top-right", "bottom-left", "bottom-right", "center"]),
    }),
    "ใส่เฉพาะถ้าสไตล์ต้องการ ไม่ต้องใส่ก็ได้",
  ),
});

export function templateDuration(spec: Pick<TemplateSpec, "slots">) {
  return spec.slots.reduce((s, x) => s + x.duration, 0);
}

/** Clamps whatever the model returned into something the compiler can always build. */
export function normalizeTemplateSpec(raw: TemplateSpec): TemplateSpec {
  const slots = (raw.slots ?? [])
    .filter((s) => s && s.label)
    .slice(0, 12)
    .map((s, i) => ({
      label: s.label.slice(0, 40),
      hint: (s.hint ?? "").slice(0, 120),
      duration: Math.max(0.6, Math.min(6, Number(s.duration) || 2)),
      transition: i === 0 ? "none" : TRANSITION_LABELS[s.transition] ? s.transition : "none",
      motion: (["none", "punch-in", "slow-push", "shake"] as const).includes(s.motion) ? s.motion : "none",
    }));
  if (!slots.length) slots.push({ label: "ช็อตหลัก", hint: "", duration: 3, transition: "none", motion: "none" });
  const inSlot = <T extends { slot: number; offset: number }>(x: T) => {
    const slot = Math.max(0, Math.min(slots.length - 1, Math.round(Number(x.slot) || 0)));
    const offset = Math.max(0, Math.min(slots[slot].duration - 0.2, Number(x.offset) || 0));
    return { ...x, slot, offset };
  };
  const sfxIds = new Set(SFX_LIBRARY.map((s) => s.id));
  return {
    title: (raw.title || "เทมเพลตใหม่").slice(0, 40),
    description: (raw.description ?? "").slice(0, 160),
    category: raw.category in TEMPLATE_CATEGORIES ? raw.category : "review",
    tags: (raw.tags ?? []).map((t) => t.replace(/^#/, "").trim()).filter(Boolean).slice(0, 6),
    aspectRatio: raw.aspectRatio ?? "9:16",
    mood: raw.mood ?? "",
    music: raw.music === "none" || MUSIC_LIBRARY.some((m) => m.id === raw.music) ? raw.music : "none",
    filterPreset: FILTER_PRESETS[raw.filterPreset] ? raw.filterPreset : "none",
    slots,
    texts: (raw.texts ?? [])
      .filter((t) => t && t.text)
      .slice(0, 24)
      .map(inSlot)
      .map((t) => ({
        ...t,
        duration: Math.max(0.4, Math.min(8, Number(t.duration) || 1.5)),
        text: t.text.slice(0, 80),
        preset: TEXT_PRESETS[t.preset] ? t.preset : "caption-punchy",
        position: (["top", "upper", "middle", "lower", "bottom"] as const).includes(t.position) ? t.position : "middle",
        animationIn: ANIMATION_LABELS[t.animationIn] ? t.animationIn : "pop",
        highlights: (t.highlights ?? []).filter((h) => h && t.text.includes(h)).slice(0, 4),
      })),
    sfx: (raw.sfx ?? []).filter((s) => s && sfxIds.has(s.id)).slice(0, 30).map(inSlot),
    stickers: (raw.stickers ?? [])
      .filter((s) => s && s.emoji)
      .slice(0, 8)
      .map(inSlot)
      .map((s) => ({ ...s, duration: Math.max(0.4, Math.min(6, Number(s.duration) || 1.2)), emoji: [...s.emoji][0] ?? "✨" })),
  };
}

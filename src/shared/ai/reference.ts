/**
 * Style reference: a clip the creator already edited and liked.
 *
 *   reference video ─▶ /v1/ai/style-reference ─▶ StyleDNA
 *   StyleDNA ─▶ styleToPreferences() ─▶ UserPreferences (same contract the Q&A produces)
 *
 * Shared by the frontend and the backend (backend keeps a synced copy in src/shared/ai).
 */
import { FONT_META } from "../editor/font-meta";
import { ANIMATION_LABELS, FILTER_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { STYLE_PRESETS, type CreativeBrief, type StylePreset, type UserPreferences } from "./contracts";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const num = (description?: string) => ({ type: "number", ...(description ? { description } : {}) });
const bool = (description?: string) => ({ type: "boolean", ...(description ? { description } : {}) });
const en = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const arr = (items: object, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, object>, required: string[] = Object.keys(properties)) => ({ type: "object", properties, required });

export interface StyleDNA {
  /** what the creator will read back, plain Thai, no emoji */
  summary: string;
  tone: string;
  contentFormat: string;
  stylePreset: StylePreset;
  aspectRatio: CreativeBrief["aspectRatio"];
  pacing: { avgShotSeconds: number; cutStyle: "jump-tight" | "natural" | "montage"; keepsPauses: boolean };
  captions: {
    mode: UserPreferences["captionMode"];
    position: "top" | "middle" | "bottom";
    maxWordsPerLine: number;
    emphasisStyle: string;
  };
  text: {
    font: string;
    primaryColor: string;
    highlightColor: string;
    strokeColor: string;
    backgroundBox: boolean;
    animationIn: string;
    headerStyle: string;
    emojiUse: "none" | "light" | "heavy";
  };
  overlays: { productHeaders: boolean; keywordPops: boolean; badges: boolean; priceTags: boolean; stickers: boolean };
  audio: {
    musicMode: UserPreferences["musicMode"];
    musicMood: string;
    sfxIntensityPct: number;
    sfxTypes: string[];
    voiceFirst: boolean;
  };
  visual: { zoomPunchIns: "none" | "some" | "frequent"; transitions: string[]; filterPreset: string; colorLook: string };
  hook: string;
  cta: string;
  structure: string[];
  avoid: string[];
  plannerDirectives: string[];
  /** 0..1 — how sure the model is; low when the reference is short or unedited */
  confidence: number;
}

export const STYLE_DNA_SCHEMA = obj({
  summary: str("สรุปสไตล์ของคลิปนี้ให้เจ้าของคลิปอ่าน 1-2 ประโยค ภาษาไทยธรรมดา ห้ามอีโมจิ ห้ามพูดถึง AI หรือขั้นตอนหลังบ้าน"),
  tone: str("โทนและบุคลิกการเล่า เช่น 'เพื่อนเล่าให้ฟัง ขำ ๆ ไม่ขายจ๋า'"),
  contentFormat: str("รูปแบบเนื้อหา เช่น 'รีวิวเปรียบเทียบทีละตัว' 'ก่อน-หลังใช้' 'ป้ายยาตัวเดียวจบ'"),
  stylePreset: en(Object.keys(STYLE_PRESETS), "พรีเซ็ตที่ใกล้ที่สุด"),
  aspectRatio: en(["9:16", "3:4", "1:1", "4:5", "16:9"]),
  pacing: obj({
    avgShotSeconds: num("ความยาวเฉลี่ยของแต่ละช็อต (วินาที) ประมาณจากการนับรอยตัด"),
    cutStyle: en(["jump-tight", "natural", "montage"], "jump-tight = ตัดเงียบเข้ม ต่อคำพูดชิด, natural = เก็บจังหวะหายใจ, montage = ร้อยภาพตามเพลง"),
    keepsPauses: bool("เก็บช่วงหยุดคิด/มุกพูดผิดไว้ไหม"),
  }),
  captions: obj({
    mode: en(["selective-focus", "full-punchy", "full-clean", "none"], "selective-focus = ขึ้นเฉพาะคำสำคัญ, full-punchy = ซับทุกประโยคสั้นเร็ว, full-clean = ซับเต็มเรียบ"),
    position: en(["top", "middle", "bottom"]),
    maxWordsPerLine: num("คำต่อบรรทัดโดยประมาณ"),
    emphasisStyle: str("วิธีเน้นคำ เช่น 'เปลี่ยนสีคำสำคัญเป็นเหลือง' 'คำใหญ่เอียงมุม'"),
  }),
  text: obj({
    font: en(Object.keys(FONT_META), "ฟอนต์ในคลังที่ใกล้เคียงที่สุด"),
    primaryColor: str("สีตัวอักษรหลัก #RRGGBB"),
    highlightColor: str("สีคำเน้น #RRGGBB"),
    strokeColor: str("สีขอบตัวอักษร #RRGGBB"),
    backgroundBox: bool("มีกล่องพื้นหลังหลังข้อความไหม"),
    animationIn: en(Object.keys(ANIMATION_LABELS), "แอนิเมชันข้อความตอนเข้าที่เห็นบ่อยสุด"),
    headerStyle: str("หน้าตาหัวข้อ/ชื่อสินค้า ถ้ามี"),
    emojiUse: en(["none", "light", "heavy"]),
  }),
  overlays: obj({
    productHeaders: bool("มีหัวข้อชื่อสินค้า/ลำดับ"),
    keywordPops: bool("มีคำเน้นเด้งขึ้นจอ"),
    badges: bool("มีป้ายโน้ต/ป้ายแซว"),
    priceTags: bool("มีป้ายราคา/โปร"),
    stickers: bool("มีสติกเกอร์/อีโมจิลอย"),
  }),
  audio: obj({
    musicMode: en(["none", "subtle-bed", "upbeat"]),
    musicMood: str("อารมณ์เพลง ถ้ามี"),
    sfxIntensityPct: num("ความถี่เสียงเอฟเฟกต์ 0-100 (0 = ไม่มี, 45 = พอดีสาย KOL, 90 = แทบทุกข้อความ)"),
    sfxTypes: arr(str(), "ชนิดเสียงที่ได้ยิน เช่น pop, whoosh, ding"),
    voiceFirst: bool("เสียงพูดนำ เพลงเบาอยู่ข้างหลัง"),
  }),
  visual: obj({
    zoomPunchIns: en(["none", "some", "frequent"]),
    transitions: arr(en(Object.keys(TRANSITION_LABELS)), "ทรานสิชันที่ใช้"),
    filterPreset: en(Object.keys(FILTER_PRESETS), "โทนสีที่ใกล้ที่สุด"),
    colorLook: str("บรรยายโทนภาพสั้น ๆ"),
  }),
  hook: str("ฮุก 3 วินาทีแรกทำแบบไหน"),
  cta: str("ปิดคลิปแบบไหน ถ้าไม่มีให้ตอบว่าไม่มี"),
  structure: arr(str(), "ลำดับจังหวะของคลิป 3-6 ข้อ"),
  avoid: arr(str(), "สิ่งที่เจ้าของคลิปไม่ทำ/เลี่ยง เช่น ไม่ใส่เพลง ไม่ซูม"),
  plannerDirectives: arr(str(), "คำสั่งชัด ๆ 5-10 ข้อให้มือตัดต่อทำตามเพื่อให้คลิปใหม่ออกมาสไตล์เดียวกัน"),
  confidence: num("0-1 ความมั่นใจ ต่ำถ้าคลิปสั้นหรือแทบไม่ได้ตัดต่อ"),
});

/** Turns a style reference into the same preference contract the Q&A produces. */
export function styleToPreferences(dna: StyleDNA, note?: string): UserPreferences {
  const pct = Math.max(0, Math.min(100, Math.round(dna.audio.sfxIntensityPct)));
  const sfxStyle: UserPreferences["sfxStyle"] =
    pct <= 0 ? "none" : pct <= 25 ? "subtle-smooth" : pct <= 55 ? "balanced-kol" : pct <= 80 ? "fun-energetic" : "extreme-viral";
  const textSfxSync: UserPreferences["textSfxSync"] = pct <= 0 ? "none" : pct <= 25 ? "key-headers" : pct <= 60 ? "important-texts" : "almost-all-texts";
  const pacingStyle: UserPreferences["pacingStyle"] =
    dna.pacing.cutStyle === "jump-tight" ? (dna.pacing.avgShotSeconds < 1.6 ? "ultra-fast" : "tight-kol") : "natural";
  const directives = [
    `เลียนแบบสไตล์คลิปตัวอย่างของผู้ใช้: ${dna.summary}`,
    `ฟอนต์ ${dna.text.font} สีหลัก ${dna.text.primaryColor} สีเน้น ${dna.text.highlightColor} ขอบ ${dna.text.strokeColor}${dna.text.backgroundBox ? " มีกล่องพื้นหลัง" : ""} แอนิเมชันเข้า ${dna.text.animationIn}`,
    `ซับวางตำแหน่ง ${dna.captions.position} ไม่เกิน ${dna.captions.maxWordsPerLine} คำต่อบรรทัด เน้นคำแบบ: ${dna.captions.emphasisStyle}`,
    `โทนภาพ ${dna.visual.filterPreset} · ซูม ${dna.visual.zoomPunchIns} · ทรานสิชัน ${dna.visual.transitions.join(", ") || "ตัดตรง"}`,
    `ฮุก: ${dna.hook}`,
    ...dna.plannerDirectives,
    ...dna.avoid.map((a) => `ห้าม: ${a}`),
    ...(note ? [`ผู้ใช้สั่งเพิ่ม: ${note}`] : []),
  ];
  return {
    summaryForUser: dna.summary,
    summaryForPlanner: directives.join(" | "),
    captionMode: dna.captions.mode,
    sfxIntensityPct: pct,
    sfxStyle,
    textSfxSync,
    musicMode: dna.audio.musicMode,
    pacingStyle,
    keepFunnyMoments: dna.pacing.keepsPauses,
    directives,
  };
}

/** Short line for UI chips: what the AI picked up from the reference. */
export function styleHighlights(dna: StyleDNA): string[] {
  const captions: Record<string, string> = {
    "selective-focus": "ขึ้นเฉพาะคำสำคัญ",
    "full-punchy": "ซับทุกประโยค จังหวะเร็ว",
    "full-clean": "ซับเต็ม เรียบ",
    none: "ไม่มีซับ",
  };
  const music: Record<string, string> = { none: "ไม่ใส่เพลง", "subtle-bed": "เพลงเบา ๆ หลังเสียงพูด", upbeat: "เพลงจังหวะสนุก" };
  return [
    `ช็อตละ ~${dna.pacing.avgShotSeconds.toFixed(1)} วิ`,
    captions[dna.captions.mode] ?? dna.captions.mode,
    `เสียงเอฟเฟกต์ ${Math.round(dna.audio.sfxIntensityPct)}%`,
    music[dna.audio.musicMode] ?? dna.audio.musicMode,
    FONT_META[dna.text.font as keyof typeof FONT_META]?.label ? `ฟอนต์ ${FONT_META[dna.text.font as keyof typeof FONT_META].label}` : "",
    FILTER_PRESETS[dna.visual.filterPreset]?.label ? `โทน${FILTER_PRESETS[dna.visual.filterPreset].label}` : "",
  ].filter(Boolean);
}

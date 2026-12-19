import type { FilterSettings, TextStyle, Transform } from "./types";

export const DEFAULT_TRANSFORM: Transform = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };

export const DEFAULT_FILTER: FilterSettings = {
  preset: "none",
  brightness: 1,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  blur: 0,
  vignette: 0,
};

/** Filter presets — also exposed to the AI planner. */
export const FILTER_PRESETS: Record<string, { label: string; desc: string; values: Omit<FilterSettings, "preset"> }> = {
  none: { label: "ปกติ", desc: "ไม่ปรับสี", values: { brightness: 1, contrast: 1, saturation: 1, temperature: 0, blur: 0, vignette: 0 } },
  bright: { label: "สว่างใส", desc: "สว่าง ใส ผิวดูดี เหมาะบิวตี้/สกินแคร์", values: { brightness: 1.1, contrast: 1.02, saturation: 1.08, temperature: 0.05, blur: 0, vignette: 0 } },
  warm: { label: "อุ่น", desc: "โทนอุ่น ละมุน อาหาร คาเฟ่ น้ำหอม", values: { brightness: 1.04, contrast: 1.05, saturation: 1.1, temperature: 0.35, blur: 0, vignette: 0.15 } },
  cool: { label: "เย็น", desc: "โทนเย็น เทค แกดเจ็ต สดชื่น", values: { brightness: 1.02, contrast: 1.08, saturation: 0.95, temperature: -0.35, blur: 0, vignette: 0.1 } },
  vivid: { label: "สีสด", desc: "สีจัด ป๊อป วัยรุ่น ขายของ", values: { brightness: 1.03, contrast: 1.12, saturation: 1.35, temperature: 0.05, blur: 0, vignette: 0 } },
  pastel: { label: "พาสเทล", desc: "นุ่ม จาง Lemon8 มินิมอล", values: { brightness: 1.1, contrast: 0.9, saturation: 0.85, temperature: 0.1, blur: 0, vignette: 0 } },
  vintage: { label: "วินเทจ", desc: "ฟิล์มเก่า อบอุ่น", values: { brightness: 1.0, contrast: 0.92, saturation: 0.75, temperature: 0.3, blur: 0, vignette: 0.35 } },
  mono: { label: "ขาวดำ", desc: "ขาวดำ ดราม่า", values: { brightness: 1.02, contrast: 1.15, saturation: 0, temperature: 0, blur: 0, vignette: 0.25 } },
  cinematic: { label: "ซีเนมาติก", desc: "คอนทราสต์ลึก หรูหรา พรีเมียม", values: { brightness: 0.97, contrast: 1.18, saturation: 0.9, temperature: 0.12, blur: 0, vignette: 0.4 } },
};

export const BASE_TEXT: TextStyle = {
  font: "prompt",
  size: 56,
  weight: 600,
  color: "#ffffff",
  strokeColor: "rgba(0,0,0,0.78)",
  strokeWidth: 4,
  background: null,
  backgroundPadding: 14,
  backgroundRadius: 16,
  shadow: true,
  align: "center",
  lineHeight: 1.24,
  maxWidth: 0.84,
  highlightColor: "#ffe34d",
  italic: false,
  letterSpacing: 0,
};

/**
 * Text style presets, modelled on the Thai beauty KOL clips in the reference set: clean white type
 * with a thin outline or a soft shadow, no boxes, steady on screen. Sizes are px on a 1080-wide frame.
 * Retired ids still resolve through LEGACY_PRESETS, so older templates and saved plans keep working.
 */
export const TEXT_PRESETS: Record<string, { label: string; role: "title" | "caption" | "cta" | "price" | "label"; desc: string; style: TextStyle }> = {
  /* ---- captions ---- */
  "caption-kol-clean": {
    label: "ซับขาวขอบบาง",
    role: "caption",
    desc: "ซับขาวขอบบาง มีเงานุ่ม อ่านง่าย ไม่รกจอ แบบมือตัดต่อ KOL ไทย",
    style: { ...BASE_TEXT, font: "prompt", size: 46, weight: 500, strokeColor: "rgba(0,0,0,0.72)", strokeWidth: 3, shadow: true, maxWidth: 0.72 },
  },
  "caption-minimal": {
    label: "ซับมินิมอลไร้ขอบ",
    role: "caption",
    desc: "ตัวขาวบาง ไม่มีขอบ มีแค่เงานุ่ม เหมาะคลิปบิวตี้คลีนและ Lemon8",
    style: { ...BASE_TEXT, font: "prompt", size: 42, weight: 400, strokeWidth: 0, shadow: true, maxWidth: 0.72 },
  },
  "caption-punchy": {
    label: "ซับสั้นจังหวะเร็ว",
    role: "caption",
    desc: "ซับคำสั้น ตัวหนาขอบคม เน้นคำสำคัญสีเหลือง เหมาะคลิปสนุกและขายของ",
    style: { ...BASE_TEXT, font: "kanit", size: 54, weight: 700, strokeColor: "rgba(0,0,0,0.85)", strokeWidth: 4.5, shadow: true, maxWidth: 0.72 },
  },
  "caption-box": {
    label: "ซับบนแถบโปร่ง",
    role: "caption",
    desc: "ตัวขาวบนแถบดำโปร่ง ใช้เมื่อฉากหลังสว่างหรือลายตาจนอ่านยาก",
    style: { ...BASE_TEXT, font: "prompt", size: 42, weight: 500, strokeWidth: 0, shadow: false, background: "rgba(15,15,18,0.56)", backgroundPadding: 12, backgroundRadius: 12, maxWidth: 0.72 },
  },

  /* ---- titles and hooks ---- */
  "title-tiktok": {
    label: "หัวข้อขาวหนา",
    role: "title",
    desc: "ตัวขาวหนาขอบเข้มบาง ไม่มีกล่อง อ่านทันทีใน 3 วิแรก เช่น 'เปิดกรุคุชชั่น'",
    style: { ...BASE_TEXT, font: "kanit", size: 72, weight: 700, strokeColor: "rgba(0,0,0,0.85)", strokeWidth: 5, shadow: true, lineHeight: 1.16, maxWidth: 0.74 },
  },
  "editorial-title": {
    label: "หัวข้อมีเชิงคลีน",
    role: "title",
    desc: "ฟอนต์มีเชิงสีขาว เงานุ่ม ไม่มีกล่องและขอบ เหมาะบิวตี้ น้ำหอม และงานดูแพง เช่น 'Lip combo'",
    style: { ...BASE_TEXT, font: "pridi", size: 68, weight: 600, strokeWidth: 0, shadow: true, letterSpacing: 1, lineHeight: 1.18, secondLineScale: 0.6, maxWidth: 0.74 },
  },
  "kol-hook-yellow": {
    label: "คำเน้นสีเหลือง",
    role: "title",
    desc: "ตัวเหลืองอุ่นขอบดำบาง ใช้กับคำเน้นหรือมุกสั้น 1 ถึง 3 คำ เช่น 'นะคะ' 'โคตรแพง'",
    style: { ...BASE_TEXT, font: "kanit", size: 66, weight: 700, color: "#ffe34d", strokeColor: "rgba(0,0,0,0.88)", strokeWidth: 4.5, shadow: true, highlightColor: "#ffffff", lineHeight: 1.16, maxWidth: 0.72 },
  },
  "title-handwrite": {
    label: "ลายมือนุ่มนวล",
    role: "title",
    desc: "ฟอนต์ลายมือสีครีม เงานุ่ม ไม่มีกล่อง เหมาะโน้ตน่ารักและ Lemon8",
    style: { ...BASE_TEXT, font: "itim", size: 62, weight: 400, color: "#fffdf5", strokeColor: "rgba(0,0,0,0.55)", strokeWidth: 2, shadow: true, maxWidth: 0.72 },
  },

  /* ---- product names, tags, notes and lists ---- */
  "kol-card": {
    label: "ป้ายชื่อสินค้า 3 ชั้น",
    role: "label",
    desc: "ขึ้นด้านบนตอนเปิดตัวสินค้าแต่ละชิ้น: แบรนด์ / *หมวด* สีเหลือง / ชื่อรุ่นและเบอร์สี เช่น 'ชื่อแบรนด์\\n*บลัชออน*\\nชื่อรุ่น #เบอร์สี' ใส่เลขลำดับหน้าแบรนด์เฉพาะคลิปที่มีหลายชิ้น",
    style: { ...BASE_TEXT, font: "prompt", size: 56, weight: 700, color: "#ffd9e6", strokeColor: "rgba(0,0,0,0.7)", strokeWidth: 3, shadow: true, lineHeight: 1.18, secondLineScale: 0.66, thirdLineScale: 0.5, maxWidth: 0.74 },
  },
  "editorial-tag": {
    label: "ป้ายชื่อสินค้ามินิมอล",
    role: "label",
    desc: "ชื่อแบรนด์และรุ่นตัวขาวบาง เงานุ่ม ไม่มีขอบและกล่อง วางมุมบนซ้ายหรือขวา หรือข้างสินค้า",
    style: { ...BASE_TEXT, font: "prompt", size: 40, weight: 500, strokeWidth: 0, shadow: true, letterSpacing: 0.3, lineHeight: 1.24, secondLineScale: 0.82, maxWidth: 0.6 },
  },
  "kol-note": {
    label: "โน้ตสั้นล่างจอ",
    role: "label",
    desc: "คำสรุปสั้น 2 ถึง 6 คำ ไม่มีกล่อง สีตามรูปคำ: ปกติขาว '#ไม่กวนเมคอัพ' ชมพู '*ควรมี*' '(จะหมดละ)' เหลือง",
    style: { ...BASE_TEXT, font: "prompt", size: 44, weight: 600, strokeColor: "rgba(0,0,0,0.7)", strokeWidth: 3, shadow: true, highlightColor: "#ff8ab8", lineHeight: 1.22, maxWidth: 0.7 },
  },
  "kol-aside": {
    label: "โน้ตแซวลายมือ",
    role: "label",
    desc: "ลายมือเหลืองเอียงนิด ๆ เหมือนเจ้าของคลิปเขียนแซวเอง ใช้กับมุกหรือคำบ่นสั้น เช่น 'หมดเกลี้ยงจ้าา' '(ตุนไว้แล้วด้วย)'",
    style: { ...BASE_TEXT, font: "sriracha", size: 58, weight: 400, color: "#ffe34d", strokeColor: "rgba(0,0,0,0.86)", strokeWidth: 3.5, shadow: true, highlightColor: "#ff9cc4", lineHeight: 1.24, maxWidth: 0.7 },
  },
  "kol-list": {
    label: "ลิสต์รันข้อสะสม",
    role: "label",
    desc: "รายการเลขข้อเรียงลงมา เพิ่มทีละข้อเมื่อพูดถึงชิ้นใหม่ เช่น '1.ดินสอลบขอบปาก\\n2.คอลเลคเตอร์สีสว่าง'",
    style: { ...BASE_TEXT, font: "kanit", size: 44, weight: 500, strokeColor: "rgba(0,0,0,0.78)", strokeWidth: 3.5, shadow: true, align: "left", lineHeight: 1.28, maxWidth: 0.7 },
  },
  "corner-tag": {
    label: "ป้ายเล็กค้างทั้งคลิป",
    role: "label",
    desc: "ข้อความเล็กค้างตลอดคลิป เช่น '#No sponsor' '[fav] [no sponsor]' หรือชื่อผู้พูดสองคน",
    style: { ...BASE_TEXT, font: "prompt", size: 32, weight: 400, color: "rgba(255,255,255,0.94)", strokeWidth: 0, shadow: true, italic: true, maxWidth: 0.6 },
  },
  "keyword-pop": {
    label: "คำเน้นสั้นขาว",
    role: "label",
    desc: "คำสั้น 1 ถึง 3 คำเน้นจังหวะ เช่น 'เริ่ด!!!' 'หอมสะอาด' ตัวขาวขอบบางคม ไม่มีกล่อง",
    style: { ...BASE_TEXT, font: "kanit", size: 66, weight: 700, strokeColor: "rgba(0,0,0,0.84)", strokeWidth: 4.5, shadow: true, maxWidth: 0.7 },
  },
  "verdict-yes": {
    label: "คำตัดสิน: ซ้ำ/ผ่าน",
    role: "label",
    desc: "คำตัดสินสั้นชัดโทนชมพู เช่น 'ซ้ำแน่นอน' 'ผ่าน!'",
    style: { ...BASE_TEXT, font: "kanit", size: 72, weight: 700, color: "#fff5f9", strokeColor: "#b81d58", strokeWidth: 5, shadow: true, maxWidth: 0.7 },
  },
  "verdict-no": {
    label: "คำตัดสิน: ไม่ซ้ำ/เตือน",
    role: "label",
    desc: "คำตัดสินสั้นชัดสีเหลืองครีม เช่น 'ไม่ซ้ำ' 'ข้ามก่อน'",
    style: { ...BASE_TEXT, font: "kanit", size: 72, weight: 700, color: "#fff3b8", strokeColor: "rgba(24,24,28,0.9)", strokeWidth: 5, shadow: true, maxWidth: 0.7 },
  },
  "label-chip": {
    label: "ป้ายเล็กสีขาว",
    role: "label",
    desc: "ป้ายเล็กพื้นขาว เช่น 'ก่อนใช้' 'หลังใช้'",
    style: { ...BASE_TEXT, font: "prompt", size: 38, weight: 600, color: "#18181b", strokeWidth: 0, shadow: true, background: "rgba(255,255,255,0.92)", backgroundPadding: 11, backgroundRadius: 14 },
  },
  "price-tag": {
    label: "ป้ายราคา",
    role: "price",
    desc: "ป้ายราคาแดง อ่านง่าย สำหรับคลิปขายของ TikTok Shop",
    style: { ...BASE_TEXT, font: "kanit", size: 62, weight: 700, strokeWidth: 0, shadow: true, background: "#e63956", backgroundPadding: 16, backgroundRadius: 16 },
  },
  "cta-basket": {
    label: "ปุ่มกดตะกร้า",
    role: "cta",
    desc: "ปุ่มโทนเหลืองอุ่น ชวนกดตะกร้าท้ายคลิปขายของ",
    style: { ...BASE_TEXT, font: "kanit", size: 50, weight: 700, color: "#18181b", strokeWidth: 0, shadow: true, background: "#ffd147", backgroundPadding: 14, backgroundRadius: 32 },
  },
};

/**
 * Preset ids that were retired when the set was rebuilt on the reference clips, and the preset that
 * replaced each. Templates in the database, saved plans and style reads may still name them.
 */
export const LEGACY_PRESETS: Record<string, string> = {
  "caption-classic": "caption-kol-clean",
  "caption-bold-yellow": "caption-punchy",
  "title-luxury": "editorial-title",
  "title-pastel": "title-tiktok",
  "title-lime": "kol-hook-yellow",
  "product-header": "kol-card",
  "product-luxury": "editorial-tag",
  "badge-note": "kol-note",
};

/** the current id for a preset id, following a retired id to its replacement; undefined when unknown */
export const presetIdOf = (id: string | null | undefined): string | undefined => {
  if (!id) return undefined;
  if (TEXT_PRESETS[id]) return id;
  const next = LEGACY_PRESETS[id];
  return next && TEXT_PRESETS[next] ? next : undefined;
};

/** the preset for an id (retired ids included), or the fallback preset */
export const textPreset = (id: string | null | undefined, fallback = "title-tiktok") => TEXT_PRESETS[presetIdOf(id) ?? fallback] ?? TEXT_PRESETS["title-tiktok"];

/** preset ids that name a product: the 3-tier card and the minimal tag */
export const PRODUCT_PRESET_IDS = ["kol-card", "editorial-tag"] as const;

export const STICKER_SET = ["🔥", "✨", "💖", "😍", "😱", "👍", "👀", "💯", "🛒", "⭐", "🌸", "💸", "⚡", "🎉", "✅", "❌", "👉", "💬", "🧴", "🌿"];

export const ANIMATION_LABELS: Record<string, string> = {
  none: "ไม่มี",
  fade: "เฟด",
  pop: "ป๊อป",
  elastic: "ยืดหยุ่นเด้ง",
  "scale-bounce": "ขยายเด้งใหญ่",
  bounce: "เด้งสปริง",
  stamp: "ปั๊มกระแทก",
  "letter-pop": "เด้งทีละตัว",
  "word-pop": "เด้งทีละคำ",
  wave: "คลื่นทีละตัว",
  typewriter: "พิมพ์ทีละตัว",
  "tracking-in": "บีบช่องไฟหรู",
  "rise-blur": "ลอยชัดขึ้น",
  "blur-in": "ชัดขึ้นจากเบลอ",
  "slide-up": "สไลด์ขึ้น",
  "slide-down": "สไลด์ลง",
  "slide-left": "สไลด์ซ้าย",
  "slide-right": "สไลด์ขวา",
  "zoom-in": "ซูมเข้า",
  "zoom-out": "ซูมออก",
  wipe: "ปาดเข้า",
  "split-in": "แยกกลางเข้า",
  "flip-in": "พลิกขึ้น",
  swing: "แกว่งเข้า",
  drop: "ตกลงมา",
  "glitch-in": "กลิตช์เข้า",
  "shake-in": "สั่นกระตุกเข้า",
};

/** Grouped animation categories for the Editor Inspector UI */
export const ANIMATION_GROUPS: { id: string; label: string; items: string[] }[] = [
  { id: "basic", label: "เรียบง่าย", items: ["none", "fade", "rise-blur", "blur-in", "tracking-in"] },
  { id: "kinetic", label: "ทีละตัว / ทีละคำ", items: ["letter-pop", "word-pop", "wave", "typewriter"] },
  { id: "bouncy", label: "เด้งสนุก / ป้ายยา", items: ["pop", "elastic", "scale-bounce", "bounce", "swing", "drop"] },
  { id: "slide", label: "สไลด์ / เปิดม่าน", items: ["slide-up", "slide-down", "slide-left", "slide-right", "wipe", "split-in", "flip-in"] },
  { id: "impact", label: "แรง / กระแทก", items: ["stamp", "zoom-in", "zoom-out", "glitch-in", "shake-in"] },
];

/** movement that keeps going while a text / sticker / picture is on screen */
export const MOTION_LABELS: Record<string, string> = {
  none: "นิ่ง",
  float: "ลอยขึ้นลง",
  sway: "โยกซ้ายขวา",
  pulse: "ตุ้บ ๆ",
  heartbeat: "เต้นเป็นจังหวะ",
  wiggle: "ดุ๊กดิ๊ก",
  jitter: "สั่นมือวาด",
  spin: "หมุนช้า ๆ",
};

/** default strength and speed per motion (amount 0..1, cycles per second) */
export const MOTION_DEFAULTS: Record<string, { amount: number; speed: number }> = {
  none: { amount: 0, speed: 0 },
  float: { amount: 0.35, speed: 0.55 },
  sway: { amount: 0.35, speed: 0.6 },
  pulse: { amount: 0.3, speed: 1.1 },
  heartbeat: { amount: 0.35, speed: 1.0 },
  wiggle: { amount: 0.4, speed: 2.2 },
  jitter: { amount: 0.35, speed: 6.0 },
  spin: { amount: 0.3, speed: 0.12 },
};

export const FRAME_LABELS: Record<string, string> = {
  none: "ไม่มีกรอบ",
  rounded: "มุมโค้งมน (PiP)",
  outline: "ขอบขาวไดคัท",
  shadow: "เงานุ่ม",
  torn: "กระดาษฉีก",
  circle: "วงกลม",
  polaroid: "โพลารอยด์",
};

export const TRANSITION_LABELS: Record<string, string> = {
  none: "ตัดตรง",
  fade: "ละลาย",
  flash: "แฟลชขาว",
  zoom: "ซูมเข้า",
  "slide-left": "ดันไปซ้าย",
  "slide-up": "ดันขึ้น",
  whip: "วิปแพน",
  blur: "เบลอ",
  "dip-black": "จางดำ",
  "dip-white": "จางขาว",
  "slide-right": "ดันไปขวา",
  "slide-down": "ดันลง",
  "zoom-out": "ซูมออก",
  spin: "หมุน",
  "wipe-left": "ปาดไปซ้าย",
  "wipe-right": "ปาดไปขวา",
  "wipe-up": "ปาดขึ้น",
  "wipe-down": "ปาดลง",
  circle: "วงกลมเปิด",
  shake: "สั่นกระแทก",
};

/** the transition shelf, in the order it is shown */
export const TRANSITION_GROUPS: { label: string; items: string[] }[] = [
  { label: "นุ่ม", items: ["fade", "blur", "dip-black", "dip-white"] },
  { label: "เลื่อน", items: ["slide-left", "slide-right", "slide-up", "slide-down", "whip"] },
  { label: "ซูมและหมุน", items: ["zoom", "zoom-out", "spin"] },
  { label: "ปาดเปิด", items: ["wipe-left", "wipe-right", "wipe-up", "wipe-down", "circle"] },
  { label: "แรง", items: ["flash", "shake"] },
];

export const EFFECT_LABELS: Record<string, string> = {
  flash: "แฟลช",
  shake: "สั่น",
  "zoom-pulse": "ซูมเต้น",
  vignette: "ขอบมืด",
  blur: "เบลอ",
  "black-white": "ขาวดำ",
  glow: "เรืองแสงนุ่ม",
};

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

/** Text style presets — modeled directly on real Thai KOL / TikTok / Lemon8 editing styles. */
export const TEXT_PRESETS: Record<string, { label: string; role: "title" | "caption" | "cta" | "price" | "label"; desc: string; style: TextStyle }> = {
  /* ---- Captions ---- */
  "caption-kol-clean": {
    label: "ซับคลีนสไตล์ KOL ไทย",
    role: "caption",
    desc: "ซับขาวขอบบางนุ่ม อ่านง่าย ไม่รกจอ สไตล์มือตัดต่อไทย",
    style: { ...BASE_TEXT, font: "prompt", size: 48, weight: 500, strokeColor: "rgba(0,0,0,0.72)", strokeWidth: 3.5, shadow: true, highlightColor: "#ffe34d", maxWidth: 0.82 },
  },
  "caption-classic": {
    label: "ซับขาวขอบดำ",
    role: "caption",
    desc: "ซับมาตรฐาน ชัดทุกพื้นหลัง",
    style: { ...BASE_TEXT, font: "kanit", size: 52, weight: 600, strokeColor: "rgba(0,0,0,0.85)", strokeWidth: 4.5, shadow: true },
  },
  "caption-punchy": {
    label: "ซับสั้นจังหวะเร็ว",
    role: "caption",
    desc: "ซับคำสั้นจังหวะไว ตัวขาวขอบคม มีเงานุ่ม สไตล์ TikTok ป้ายยา",
    style: { ...BASE_TEXT, font: "kanit", size: 56, weight: 700, strokeColor: "rgba(0,0,0,0.85)", strokeWidth: 4.5, shadow: true, highlightColor: "#ffe34d", maxWidth: 0.8 },
  },
  "caption-bold-yellow": {
    label: "ซับตัวหนา เน้นเหลือง",
    role: "caption",
    desc: "ซับตัวชัด เน้นคำสำคัญสีเหลืองอุ่น",
    style: { ...BASE_TEXT, font: "kanit", size: 60, weight: 700, strokeColor: "rgba(0,0,0,0.88)", strokeWidth: 5.5, shadow: true, highlightColor: "#ffe34d" },
  },
  "caption-box": {
    label: "ซับกล่องดำโปร่ง",
    role: "caption",
    desc: "ตัวขาวบนแถบดำโปร่งบาง อ่านง่ายบนฉากรก",
    style: { ...BASE_TEXT, font: "prompt", size: 46, weight: 500, strokeWidth: 0, shadow: false, background: "rgba(15,15,18,0.56)", backgroundPadding: 12, backgroundRadius: 12 },
  },
  "caption-minimal": {
    label: "ซับมินิมอลไร้ขอบ",
    role: "caption",
    desc: "ตัวขาวบางสะอาด ไม่มีขอบ มีเงาอ่อน สไตล์ Editorial / Lemon8",
    style: { ...BASE_TEXT, font: "prompt", size: 44, weight: 400, strokeWidth: 0, shadow: true },
  },

  /* ---- Titles & Hooks ---- */
  "editorial-title": {
    label: "หัวข้อ Editorial คลีน",
    role: "title",
    desc: "ฟอนต์สะอาดสีขาว เงานุ่ม ไร้กล่อง ไร้ขอบหนา สไตล์คลิปรีวิวบิวตี้/ไลฟ์สไตล์หรูคลีน",
    style: { ...BASE_TEXT, font: "pridi", size: 64, weight: 600, color: "#ffffff", strokeWidth: 0, shadow: true, letterSpacing: 1, lineHeight: 1.22, secondLineScale: 0.72 },
  },
  "kol-hook-yellow": {
    label: "ฮุกเหลืองอุ่น (KOL โปร)",
    role: "title",
    desc: "ตัวเหลืองอุ่น #FFE34D ขอบดำบางคม ไร้กล่อง สไตล์ฮุกเปิดคลิปและคำเน้นแบบมือตัดต่อไทย",
    style: { ...BASE_TEXT, font: "kanit", size: 68, weight: 700, color: "#ffe34d", strokeColor: "rgba(0,0,0,0.88)", strokeWidth: 4.5, shadow: true, highlightColor: "#ffffff", lineHeight: 1.18 },
  },
  "title-tiktok": {
    label: "เฮดไลน์ขาวขอบคม",
    role: "title",
    desc: "ตัวขาวหนาขอบเข้มบางคม ไร้กล่อง อ่านชัดทันทีใน 3 วิแรก",
    style: { ...BASE_TEXT, font: "kanit", size: 72, weight: 700, color: "#ffffff", strokeColor: "rgba(0,0,0,0.86)", strokeWidth: 5.5, shadow: true, highlightColor: "#ffe34d", lineHeight: 1.18 },
  },
  "title-handwrite": {
    label: "ลายมือนุ่มนวล",
    role: "title",
    desc: "ฟอนต์ลายมือ ขาวครีมนุ่ม เงานุ่ม ไร้กล่อง สไตล์บิวตี้/Lemon8",
    style: { ...BASE_TEXT, font: "itim", size: 64, weight: 400, color: "#fffdf5", strokeColor: "rgba(0,0,0,0.55)", strokeWidth: 2, shadow: true },
  },
  "title-luxury": {
    label: "หรูหรา Editorial ทองอ่อน",
    role: "title",
    desc: "ฟอนต์มีเชิงสีแชมเปญอ่อน ไร้ขอบ เงานุ่ม เหมาะน้ำหอม/สกินแคร์หรู",
    style: { ...BASE_TEXT, font: "pridi", size: 64, weight: 600, color: "#f6ead0", strokeWidth: 0, shadow: true, letterSpacing: 1.5, lineHeight: 1.2 },
  },
  "title-pastel": {
    label: "ป้ายพาสเทลชมพู",
    role: "title",
    desc: "ป้ายพาสเทลชมพูอ่อน ตัวเข้มสะอาด (ใช้เฉพาะงานน่ารัก/โปรโมชัน)",
    style: { ...BASE_TEXT, font: "kanit", size: 64, weight: 700, color: "#1c1c1e", strokeWidth: 0, shadow: false, background: "#ffdbe9", backgroundPadding: 16, backgroundRadius: 20 },
  },
  "title-lime": {
    label: "ป้ายไลม์สะดุดตา",
    role: "title",
    desc: "ป้ายเขียวมะนาว ตัวเข้ม (ใช้เฉพาะฮุกสายขายของ/โปร)",
    style: { ...BASE_TEXT, font: "kanit", size: 64, weight: 700, color: "#111111", strokeWidth: 0, shadow: false, background: "#d4f57a", backgroundPadding: 16, backgroundRadius: 20, highlightColor: "#c81e5a" },
  },

  /* ---- Product Headers, Editorial Tags, Running Lists & Notes ---- */
  "kol-card": {
    label: "การ์ดชื่อสินค้า 3 ชั้น (KOL โปร)",
    role: "label",
    desc: "ขึ้นค้างบนจอบอกสินค้าทีละตัว เช่น '01 Flower Knows\\n*พาเลตตา*\\nSweetheart Bear #03' ไร้กล่อง สะอาดตาแบบมือตัดต่ออาชีพ",
    style: { ...BASE_TEXT, font: "prompt", size: 54, weight: 700, color: "#ffffff", strokeColor: "rgba(0,0,0,0.72)", strokeWidth: 3.2, shadow: true, highlightColor: "#ffe34d", lineHeight: 1.2, secondLineScale: 0.68, thirdLineScale: 0.56 },
  },
  "editorial-tag": {
    label: "ป้ายชื่อสินค้ามินิมอล",
    role: "label",
    desc: "ชื่อแบรนด์+สี/รุ่น ขาวบางสะอาด เงานุ่ม ไร้ขอบ ไร้กล่อง (วางบนซ้าย/ขวาหรือกลางล่างแบบคลิปบิวตี้คลีน)",
    style: { ...BASE_TEXT, font: "prompt", size: 42, weight: 500, color: "#ffffff", strokeWidth: 0, shadow: true, letterSpacing: 0.4, lineHeight: 1.26, secondLineScale: 0.84 },
  },
  "kol-note": {
    label: "โน้ตขยายความล่างจอ (ไร้กล่อง)",
    role: "label",
    desc: "คำสรุปสั้น 2–5 คำล่างจอ เช่น '*เนื้อบางเบา*' '#ไม่กวนเมคอัพ' 'สีคือถูกต้อง' ตัวขาวหรือชมพูพาสเทล ไร้กล่องดำ ไม่รกหน้า",
    style: { ...BASE_TEXT, font: "prompt", size: 44, weight: 600, color: "#ffffff", strokeColor: "rgba(0,0,0,0.7)", strokeWidth: 3, shadow: true, highlightColor: "#ff8ab8", lineHeight: 1.22 },
  },
  "kol-list": {
    label: "ลิสต์รันข้อสะสม",
    role: "label",
    desc: "รายการเลขข้อเรียงลงมาสะอาดๆ ไร้กล่อง เช่น '1. ดินสอลบขอบปาก\\n2. แป้งคุมมัน' เพิ่มทีละข้อ",
    style: { ...BASE_TEXT, font: "kanit", size: 44, weight: 600, color: "#ffffff", strokeColor: "rgba(0,0,0,0.78)", strokeWidth: 3.5, shadow: true, align: "left", highlightColor: "#ffe34d", lineHeight: 1.32, maxWidth: 0.78 },
  },
  "product-header": {
    label: "หัวข้อสินค้า (เลข+ชื่อรุ่น)",
    role: "label",
    desc: "ชื่อแบรนด์บรรทัดบน + ชื่อรุ่น/สีบรรทัดล่าง ตัวขาวขอบบางคม ไร้กล่อง เช่น '1 Dior\\nAddict Rosy Glow'",
    style: { ...BASE_TEXT, font: "kanit", size: 60, weight: 700, color: "#ffffff", strokeColor: "rgba(0,0,0,0.75)", strokeWidth: 3.8, shadow: true, highlightColor: "#ff6b9d", lineHeight: 1.18, secondLineScale: 0.66, thirdLineScale: 0.56 },
  },
  "product-luxury": {
    label: "ชื่อแบรนด์หรู (Serif)",
    role: "label",
    desc: "ฟอนต์มีเชิงสีขาวสะอาด ไร้ขอบ เงานุ่ม เหมาะขึ้นชื่อน้ำหอม/แบรนด์หรูคู่ tracking-in หรือ fade",
    style: { ...BASE_TEXT, font: "pridi", size: 56, weight: 600, color: "#ffffff", strokeWidth: 0, shadow: true, letterSpacing: 1.4, lineHeight: 1.22, secondLineScale: 0.76, thirdLineScale: 0.64 },
  },
  "keyword-pop": {
    label: "คำเน้นสั้น (KOL Emphasis)",
    role: "label",
    desc: "คำสั้น 1–3 คำเน้นจังหวะ เช่น 'เริ่ด!!!' 'หอมสะอาด' 'จึ้งนะแม่' ตัวขาว/เหลืองขอบบางคม ไร้กล่อง",
    style: { ...BASE_TEXT, font: "kanit", size: 68, weight: 700, color: "#ffffff", strokeColor: "rgba(0,0,0,0.84)", strokeWidth: 4.8, shadow: true, highlightColor: "#ffe34d" },
  },
  "verdict-yes": {
    label: "คำตัดสิน: ซ้ำ/ผ่าน",
    role: "label",
    desc: "คำตัดสินสั้นชัด โทนชมพูโรส-ขาวขอบคม เช่น 'ซ้ำแน่นอน' 'เริ่ด!!!' 'ผ่าน!'",
    style: { ...BASE_TEXT, font: "kanit", size: 74, weight: 700, color: "#fff5f9", strokeColor: "#b81d58", strokeWidth: 5, shadow: true, highlightColor: "#ffe34d" },
  },
  "verdict-no": {
    label: "คำตัดสิน: ไม่ซ้ำ/เตือน",
    role: "label",
    desc: "คำตัดสินสั้นชัดสีเหลืองครีมขอบเข้ม เช่น 'ไม่ซ้ำ' 'ข้ามก่อน'",
    style: { ...BASE_TEXT, font: "kanit", size: 74, weight: 700, color: "#fff3b8", strokeColor: "rgba(24,24,28,0.9)", strokeWidth: 5, shadow: true },
  },
  "badge-note": {
    label: "ป้ายโน้ตบางโปร่ง",
    role: "label",
    desc: "ป้ายโปร่งบางขนาดกะทัดรัด ใช้เฉพาะเมื่อฉากหลังสว่างจัดหรือเป็นป้ายหมวด เช่น 'โน้ตกลิ่น: กุหลาบ · มัสก์'",
    style: { ...BASE_TEXT, font: "prompt", size: 38, weight: 500, color: "#ffffff", strokeWidth: 0, background: "rgba(18,18,22,0.52)", backgroundPadding: 11, backgroundRadius: 18, shadow: false },
  },
  "price-tag": {
    label: "ป้ายราคา",
    role: "price",
    desc: "ป้ายราคาชัด อ่านง่ายสำหรับคลิปขายของ TikTok Shop",
    style: { ...BASE_TEXT, font: "kanit", size: 64, weight: 700, color: "#ffffff", strokeWidth: 0, shadow: true, background: "#e63956", backgroundPadding: 16, backgroundRadius: 16 },
  },
  "cta-basket": {
    label: "CTA กดตะกร้า",
    role: "cta",
    desc: "ปุ่ม CTA โทนเหลืองอุ่น ชวนกดตะกร้าท้ายคลิปขายของ",
    style: { ...BASE_TEXT, font: "kanit", size: 50, weight: 700, color: "#18181b", strokeWidth: 0, shadow: true, background: "#ffd147", backgroundPadding: 14, backgroundRadius: 32 },
  },
  "label-chip": {
    label: "ป้ายเล็กสีขาว",
    role: "label",
    desc: "ป้ายเล็กสะอาด เช่น 'ก่อนใช้' 'หลังใช้'",
    style: { ...BASE_TEXT, font: "prompt", size: 38, weight: 600, color: "#18181b", strokeWidth: 0, shadow: true, background: "rgba(255,255,255,0.92)", backgroundPadding: 11, backgroundRadius: 14 },
  },
};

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
  fade: "เฟด",
  flash: "แฟลชขาว",
  zoom: "ซูมพุ่ง",
  "slide-left": "สไลด์",
  "slide-up": "ปัดขึ้น",
  whip: "วิป (เบลอเร็ว)",
  blur: "เบลอ",
  "dip-black": "ดำ",
};

export const EFFECT_LABELS: Record<string, string> = {
  flash: "แฟลช",
  shake: "สั่น",
  "zoom-pulse": "ซูมเต้น",
  vignette: "ขอบมืด",
  blur: "เบลอ",
  "black-white": "ขาวดำ",
  glow: "เรืองแสงนุ่ม",
};

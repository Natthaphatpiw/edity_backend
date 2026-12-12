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
  font: "kanit",
  size: 72,
  weight: 800,
  color: "#ffffff",
  strokeColor: "#000000",
  strokeWidth: 8,
  background: null,
  backgroundPadding: 18,
  backgroundRadius: 18,
  shadow: false,
  align: "center",
  lineHeight: 1.25,
  maxWidth: 0.86,
  highlightColor: "#ffe14d",
  italic: false,
  letterSpacing: 0,
};

/** Text style presets — the AI planner picks one of these ids and may override fields. */
export const TEXT_PRESETS: Record<string, { label: string; role: "title" | "caption" | "cta" | "price" | "label"; desc: string; style: TextStyle }> = {
  "caption-classic": {
    label: "ซับขาวขอบดำ",
    role: "caption",
    desc: "ซับมาตรฐาน อ่านง่ายทุกพื้นหลัง",
    style: { ...BASE_TEXT, font: "kanit", size: 62, weight: 600, strokeWidth: 9 },
  },
  "caption-punchy": {
    label: "ซับสั้นสไตล์ KOL",
    role: "caption",
    desc: "ซับคำสั้นจังหวะเร็ว ตัวขาวขอบเข้ม มีเงานุ่ม สไตล์ TikTok บิวตี้/รีวิว",
    style: { ...BASE_TEXT, font: "kanit", size: 66, weight: 700, strokeWidth: 7, shadow: true, highlightColor: "#ffe14d", maxWidth: 0.82 },
  },
  "caption-bold-yellow": {
    label: "ซับตัวหนา เน้นเหลือง",
    role: "caption",
    desc: "ซับตัวใหญ่ วัยรุ่น เน้นคำสำคัญสีเหลือง",
    style: { ...BASE_TEXT, font: "kanit", size: 74, weight: 800, strokeWidth: 11, highlightColor: "#ffe14d" },
  },
  "caption-box": {
    label: "ซับกล่องดำ",
    role: "caption",
    desc: "ตัวขาวบนกล่องดำโปร่ง เรียบ อ่านง่าย",
    style: { ...BASE_TEXT, font: "prompt", size: 54, weight: 600, strokeWidth: 0, background: "rgba(0,0,0,0.62)", backgroundPadding: 16, backgroundRadius: 14 },
  },
  "caption-minimal": {
    label: "ซับมินิมอล",
    role: "caption",
    desc: "ตัวบาง ไม่มีขอบ มีเงาอ่อน Lemon8",
    style: { ...BASE_TEXT, font: "prompt", size: 50, weight: 400, strokeWidth: 0, shadow: true },
  },
  "title-pastel": {
    label: "เฮดไลน์พาสเทล",
    role: "title",
    desc: "ป้ายพาสเทลชมพู ตัวดำหนา ฮุกต้นคลิป",
    style: { ...BASE_TEXT, font: "kanit", size: 84, weight: 800, color: "#1a1a1a", strokeWidth: 0, background: "#ffd6e7", backgroundPadding: 22, backgroundRadius: 26 },
  },
  "title-lime": {
    label: "เฮดไลน์ไลม์",
    role: "title",
    desc: "ป้ายเขียวมะนาว สดใส วัยรุ่น",
    style: { ...BASE_TEXT, font: "kanit", size: 84, weight: 800, color: "#111111", strokeWidth: 0, background: "#c9f26b", backgroundPadding: 22, backgroundRadius: 26, highlightColor: "#d6125a" },
  },
  "title-tiktok": {
    label: "TikTok คลาสสิก",
    role: "title",
    desc: "ตัวขาวขอบดำหนามาก ใหญ่ ปัง",
    style: { ...BASE_TEXT, font: "kanit", size: 96, weight: 800, strokeWidth: 14, highlightColor: "#ff4d8d" },
  },
  "title-handwrite": {
    label: "ลายมือน่ารัก",
    role: "title",
    desc: "ฟอนต์ลายมือ ขาว เงานุ่ม Lemon8",
    style: { ...BASE_TEXT, font: "itim", size: 80, weight: 400, strokeWidth: 0, shadow: true, color: "#ffffff" },
  },
  "title-luxury": {
    label: "หรูหรา",
    role: "title",
    desc: "ฟอนต์มีเชิง สีทอง ดูพรีเมียม น้ำหอม/แบรนด์",
    style: { ...BASE_TEXT, font: "pridi", size: 78, weight: 600, color: "#f5e6b8", strokeWidth: 0, shadow: true, letterSpacing: 2 },
  },
  "product-header": {
    label: "หัวข้อสินค้า (มีเลข+ชื่อรุ่น)",
    role: "label",
    desc: "ขึ้นชื่อแบรนด์บรรทัดบน + ชื่อรุ่นตัวเล็กลงบรรทัดล่าง เน้นเลขลำดับสีชมพู เช่น '1 Dior\\nAddict Rosy Glow'",
    style: { ...BASE_TEXT, font: "kanit", size: 78, weight: 800, color: "#ffffff", strokeColor: "rgba(0,0,0,0.75)", strokeWidth: 5, shadow: true, highlightColor: "#ff5c93", lineHeight: 1.15, secondLineScale: 0.62 },
  },
  "product-luxury": {
    label: "ชื่อแบรนด์หรู (Serif)",
    role: "label",
    desc: "ฟอนต์มีหัวสีขาวสะอาด เรียบหรู เหมาะขึ้นชื่อน้ำหอม/แบรนด์คู่แอนิเมชัน tracking-in",
    style: { ...BASE_TEXT, font: "pridi", size: 68, weight: 600, color: "#ffffff", strokeWidth: 0, shadow: true, letterSpacing: 1.5, lineHeight: 1.2, secondLineScale: 0.78 },
  },
  "keyword-pop": {
    label: "คำเน้นเด้ง (Kinetic)",
    role: "label",
    desc: "คำสั้นๆ ตัวหนาขอบดำ เด้งทีละตัว/เอียงมุมได้ เน้นจุดเด่นหรืออารมณ์กลิ่น เช่น แพง หอม สะอาด ลูกคุณ",
    style: { ...BASE_TEXT, font: "kanit", size: 88, weight: 800, color: "#ffffff", strokeColor: "#000000", strokeWidth: 10, shadow: true, highlightColor: "#ffe14d" },
  },
  "verdict-yes": {
    label: "ป้ายตัดสิน: ซ้ำ/ปัง",
    role: "label",
    desc: "คำตัดสินตัวใหญ่โทนชมพู-ขาวขอบเข้ม เช่น 'ซ้ำ!' 'ผ่าน!' 'จึ้ง!'",
    style: { ...BASE_TEXT, font: "kanit", size: 96, weight: 800, color: "#fff0f6", strokeColor: "#c81e5a", strokeWidth: 11, shadow: true, highlightColor: "#ffe14d" },
  },
  "verdict-no": {
    label: "ป้ายตัดสิน: ไม่ซ้ำ/เตือน",
    role: "label",
    desc: "คำตัดสินตัวใหญ่สีครีมเหลืองขอบเข้ม เช่น 'ไม่ซ้ำ' 'ข้ามก่อน'",
    style: { ...BASE_TEXT, font: "kanit", size: 96, weight: 800, color: "#fff3b0", strokeColor: "#222222", strokeWidth: 11, shadow: true },
  },
  "badge-note": {
    label: "ป้ายโน้ต / แท็กเอียง",
    role: "label",
    desc: "ป้ายแคปซูลเล็ก ใช้ขึ้นโน้ตกลิ่น ('กุหลาบ · ราสป์เบอร์รี') หรือแท็กแซว ('แบบโนสปอน!!', 'พูดผิดๆ >,<')",
    style: { ...BASE_TEXT, font: "prompt", size: 42, weight: 600, color: "#ffffff", strokeWidth: 0, background: "rgba(20,20,24,0.72)", backgroundPadding: 14, backgroundRadius: 24, shadow: true },
  },
  "price-tag": {
    label: "ป้ายราคา",
    role: "price",
    desc: "ป้ายราคาแดง ตัวขาว ดึงสายตา",
    style: { ...BASE_TEXT, font: "kanit", size: 80, weight: 800, color: "#ffffff", strokeWidth: 0, background: "#ff3b5c", backgroundPadding: 20, backgroundRadius: 20 },
  },
  "cta-basket": {
    label: "CTA กดตะกร้า",
    role: "cta",
    desc: "ปุ่ม CTA ส้มเหลือง ชวนกดตะกร้า",
    style: { ...BASE_TEXT, font: "kanit", size: 60, weight: 800, color: "#1a1a1a", strokeWidth: 0, background: "#ffc83d", backgroundPadding: 18, backgroundRadius: 40 },
  },
  "label-chip": {
    label: "ป้ายเล็ก",
    role: "label",
    desc: "ป้ายข้อความเล็ก เช่น ‘กลิ่นท็อป’ ‘ก่อน/หลัง’",
    style: { ...BASE_TEXT, font: "prompt", size: 46, weight: 600, color: "#111111", strokeWidth: 0, background: "#ffffff", backgroundPadding: 14, backgroundRadius: 16 },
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

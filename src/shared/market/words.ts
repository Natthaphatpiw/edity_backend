/**
 * Words for values the API sends whose labels were written inside web components. The phone apps
 * read them from GET /v1/app/catalog.
 *
 * The components named on each line still hold their own copy. Change a word in both places until
 * the component imports it from here.
 */
import type { BlendMode, ClipType, KeyEase } from "../editor/types";
import { EASE_GROUPS } from "../editor/easing";
import type { ImageStudioAspect, StylePreset } from "../ai/contracts";
import type { MediaInquiry, MemoryEventKind, Payout, ReviewAccessMode, TemplateSort } from "../api/types";

/** CreditEntry.what (account/Credits.tsx); a grant shows its own note when it has one */
export const CREDIT_WHAT: Record<string, string> = {
  clip: "ให้ AI ตัดคลิป",
  template: "ให้ AI วางเทมเพลต",
  revise: "ขอแก้คลิป",
  image: "รูปประกอบ",
  style: "อ่านสไตล์จากคลิปตัวอย่าง",
  match: "ให้ AI หาครีเอเตอร์",
  script: "เขียนบทและช่วงเปิดคลิป",
  hooks: "ทำช่วงเปิด 3 แบบ",
  lemon8: "แปลงเป็นโพสต์ Lemon8",
  writing: "ช่วยร่างข้อความ",
  grant: "ได้รับเครดิต",
  other: "งาน AI",
};

/** account/Account.tsx */
export const MEMORY_EVENT: Record<MemoryEventKind, string> = { clarify: "ตอบคำถาม", revise: "ขอแก้", style: "บันทึกสไตล์", template: "เทมเพลต" };

/** studio/StyleDesk.tsx; nothing picked reads "ให้ Edity เลือกเอง" */
export const STYLE_NAMES: Record<Exclude<StylePreset, "custom">, string> = {
  "kol-review": "รีวิว KOL มือโปร",
  "beauty-glam": "บิวตี้คลีน Editorial",
  "teen-fast": "วัยรุ่นจังหวะสนุก",
  "tiktok-shop": "ขายของ TikTok Shop",
  "honest-review": "รีวิวจริงใจ / ลิสต์ข้อ",
  "lemon8-minimal": "Lemon8 มินิมอล",
};

/** studio/AIImageStudio.tsx */
export const IMAGE_ASPECT: Record<ImageStudioAspect, { label: string; hint: string }> = {
  "1:1": { label: "1:1 จัตุรัส", hint: "วางกลางจอหรือมุมจอ" },
  "3:4": { label: "3:4 แนวตั้ง", hint: "การ์ดแนวตั้ง Lemon8" },
  "9:16": { label: "9:16 เต็มจอ", hint: "เต็มจอ TikTok และ Reels" },
  "4:3": { label: "4:3 แนวนอน", hint: "ฉากกว้าง บรรยากาศ" },
};

/** templates/TemplatesFeed.tsx */
export const TEMPLATE_SORTS: Record<TemplateSort, string> = { recommended: "แนะนำ", popular: "ใช้เยอะสุด", new: "ใหม่ล่าสุด", free: "ฟรี", paid: "พรีเมียม" };
/** market/HireBrowse.tsx */
export const SERVICE_SORTS = { recommended: "แนะนำ", rating: "คะแนนสูงสุด", orders: "จ้างบ่อยสุด", price_asc: "ราคาต่ำไปสูง", price_desc: "ราคาสูงไปต่ำ" };
export const SERVICE_MIN_FOLLOWERS: Record<number, string> = { 0: "ทุกขนาด", 10000: "1 หมื่นขึ้นไป", 50000: "5 หมื่นขึ้นไป", 100000: "1 แสนขึ้นไป" };
export const SERVICE_MAX_PRICE: Record<number, string> = { 0: "ทุกงบ", 1500: "ไม่เกิน ฿1,500", 3000: "ไม่เกิน ฿3,000", 6000: "ไม่เกิน ฿6,000" };
/** employer/controls.tsx */
export const CREATOR_MIN_FOLLOWERS: Record<number, string> = { 1000: "1 พันขึ้นไป", 10000: "1 หมื่นขึ้นไป", 50000: "5 หมื่นขึ้นไป", 100000: "1 แสนขึ้นไป" };
/** employer/Find.tsx */
export const CREATOR_MAX_PRICE: Record<number, string> = { 1000: "ไม่เกิน ฿1,000", 3000: "ไม่เกิน ฿3,000", 5000: "ไม่เกิน ฿5,000", 10000: "ไม่เกิน ฿10,000" };
export const CREATOR_SORTS = { recommended: "เรียงตามแนะนำ", followers: "ผู้ติดตามมากสุด", rating: "คะแนนรีวิวสูงสุด", price_asc: "ราคาเริ่มต้นต่ำสุด", new: "เปิดโปรไฟล์ล่าสุด" };

/** days a brand may run the clip as an ad (deals/shared.tsx) */
export const AD_RIGHTS: Record<number, string> = { 0: "ไม่ยิงแอด", 30: "30 วัน", 90: "90 วัน", 365: "1 ปี" };
/** the same as a sentence */
export const AD_RIGHTS_LONG: Record<number, string> = { 0: "ไม่รวมสิทธิ์ยิงแอด", 30: "ยิงแอดได้ 30 วัน", 90: "ยิงแอดได้ 90 วัน", 365: "ยิงแอดได้ 1 ปี" };
export const ORDER_EXTRAS = {
  evergreen: { label: "คลิปใช้ได้นาน", hint: "ไม่พูดวันที่หรือโปรที่มีวันหมด คลิปจะไม่ตกรุ่น" },
  threeHooks: { label: "ขอช่วงเปิดคลิป 3 แบบ", hint: "เนื้อคลิปเดียวกัน เปิดต่างกัน 3 แบบ เอาไปลองยิงแอดดูว่าแบบไหนคนดูต่อ" },
};
/** deals/OrderSteps.tsx */
export const REVIEW_SCORES = { response: "ตอบไว", service: "บริการ", skill: "ฝีมือ", value: "คุ้มราคา" };
/** clips/ReviewForm.tsx */
export const REVIEW_ACCESS: Record<ReviewAccessMode, string> = { public: "ทุกคนที่มีลิงก์", password: "ต้องใส่รหัส", emails: "เฉพาะอีเมลที่เลือก" };
/** mediakit/KitRadar.tsx */
export const INQUIRY_STATUS: Record<MediaInquiry["status"], string> = { new: "ใหม่", replied: "ตอบแล้ว", converted: "ได้งานแล้ว" };
/** hub/finance/YearTables.tsx */
export const PAYOUT_STATUS: Record<Payout["status"], string> = { pending: "รอ Edity โอน", paid: "โอนแล้ว", void: "ยกเลิก" };

/** editor/Inspector.tsx */
export const CLIP_TYPES: Record<ClipType, string> = { video: "วิดีโอ", image: "รูปภาพ", text: "ข้อความ", audio: "เสียง", sticker: "สติกเกอร์", effect: "เอฟเฟกต์" };
export const BLEND_MODES: Record<BlendMode, string> = {
  normal: "ปกติ",
  screen: "สกรีน (สว่างขึ้น)",
  lighten: "เอาส่วนสว่าง",
  multiply: "คูณ (มืดลง)",
  darken: "เอาส่วนมืด",
  overlay: "โอเวอร์เลย์",
  "soft-light": "แสงนุ่ม",
  "hard-light": "แสงจัด",
  difference: "ส่วนต่างสี",
};
export const TEXT_WEIGHTS: Record<number, string> = { 400: "ปกติ", 500: "กลาง", 600: "หนา", 700: "หนามาก", 800: "หนาสุด" };
/** editor/KeyframeControls.tsx */
export const KEY_EASES = Object.fromEntries([...EASE_GROUPS.flatMap((g) => g.items.map((it) => [it.id, it.label])), ["custom", "กำหนดเอง"]]) as Record<KeyEase, string>;

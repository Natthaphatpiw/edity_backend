/**
 * Edity's own templates for people who sell on camera: one or two per product line
 * (perfume, skincare, make-up, supplements, ...) plus the promo and comparison formats.
 *
 * Written from scratch for Edity. The words on screen are placeholders a creator swaps for
 * their own product, price and claims. Supplement templates only carry what a label can back
 * up (ingredient, how to take it, the อย. number): no health promises.
 *
 * Cuts between slots use zoom, blur, flash or a dip to black: the renderer draws only the
 * incoming clip during a transition, so a slide would show black behind it.
 *
 * Each id has a cover and a preview in the web app: /brand/tpl/<id>.jpg and .mp4.
 */
import type { TemplateSlot, TemplateSpec, TemplateText } from "../shared/ai/template-spec";

export const slot = (label: string, duration: number, hint = "", transition = "none", motion: TemplateSlot["motion"] = "none"): TemplateSlot => ({
  label,
  hint,
  duration,
  transition,
  motion,
});
export const tx = (
  s: number,
  offset: number,
  duration: number,
  text: string,
  preset: string,
  position: TemplateText["position"],
  animationIn = "pop",
  highlights: string[] = [],
): TemplateText => ({ slot: s, offset, duration, text, preset, position, animationIn, highlights });
export const fx = (s: number, offset: number, id: string) => ({ slot: s, offset, id });

export interface KolTemplate {
  id: string;
  spec: Omit<TemplateSpec, "stickers">;
}

/** a numbered step: a chip on top, one line of how-to at the bottom */
const step = (s: number, chip: string, line: string, highlights: string[] = []): TemplateText[] => [
  tx(s, 0.1, 1.9, chip, "label-chip", "top", "slide-down"),
  tx(s, 0.45, 1.6, line, "caption-punchy", "bottom", "pop", highlights),
];

export const KOL_TEMPLATES: KolTemplate[] = [
  /* ------------------------------ perfume ------------------------------ */
  {
    id: "perfume-notes",
    spec: {
      title: "น้ำหอม 3 โน้ต",
      description: "เปิดด้วยขวด ไล่โน้ตบน กลาง ท้าย ปิดด้วยความติดทนและชวนกดตะกร้า",
      category: "perfume",
      tags: ["น้ำหอม", "โน้ตกลิ่น", "ป้ายยา", "tiktokshop"],
      aspectRatio: "9:16",
      mood: "หรู นุ่ม ช้า",
      music: "luxury-ambient",
      filterPreset: "warm",
      slots: [
        slot("ถือขวดใกล้กล้อง", 2.2, "ให้แสงผ่านขวด เห็นสีน้ำหอม", "none", "slow-push"),
        slot("ฉีดให้เห็นละออง", 2, "ถ่ายย้อนแสงจะเห็นละอองชัด", "blur"),
        slot("โน้ตบน", 2.2, "วางขวดคู่กับของที่สื่อกลิ่น เช่น ผลส้ม", "blur", "slow-push"),
        slot("โน้ตกลาง", 2.2, "เช่น ดอกไม้สด", "blur", "slow-push"),
        slot("โน้ตท้าย", 2.2, "เช่น ไม้ วานิลลา", "blur", "slow-push"),
        slot("ขวดเต็มตัว ปิดคลิป", 2.6, "", "dip-black", "slow-push"),
      ],
      texts: [
        tx(0, 0.2, 1.9, "ชื่อแบรนด์\nชื่อกลิ่น", "product-luxury", "top", "tracking-in"),
        tx(1, 0.2, 1.6, "กลิ่นที่ใครได้กลิ่นก็ถาม", "title-luxury", "middle", "blur-in", ["ถาม"]),
        tx(2, 0.2, 1.9, "โน้ตบน · ส้มเบอร์กามอต", "badge-note", "lower", "slide-up"),
        tx(3, 0.2, 1.9, "โน้ตกลาง · มะลิ", "badge-note", "lower", "slide-up"),
        tx(4, 0.2, 1.9, "โน้ตท้าย · ไม้จันทน์", "badge-note", "lower", "slide-up"),
        tx(5, 0.2, 1.1, "ติดทน 6–8 ชม.", "keyword-pop", "upper", "pop", ["6–8 ชม."]),
        tx(5, 1.3, 1.2, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.2, "tiktok-sparkle-chime"), fx(1, 0.1, "swoosh-smooth"), fx(2, 0.2, "pop-cute-2"), fx(3, 0.2, "pop-cute-2"), fx(4, 0.2, "pop-cute-2"), fx(5, 1.3, "ding-crisp")],
    },
  },
  {
    id: "perfume-moments",
    spec: {
      title: "กลิ่นนี้ใช้ตอนไหน",
      description: "จับคู่กลิ่นกับโอกาส ไปทำงาน ไปเดต วันสบาย ๆ ให้คนดูเลือกได้เร็ว",
      category: "perfume",
      tags: ["น้ำหอม", "รีวิวหลายกลิ่น", "เลือกกลิ่น"],
      aspectRatio: "9:16",
      mood: "ละมุน เป็นกันเอง",
      music: "chill-lofi",
      filterPreset: "pastel",
      slots: [
        slot("เรียงขวดทั้งหมด", 2, "เรียงจากซ้ายไปขวาตามลำดับที่จะพูด", "none", "slow-push"),
        slot("ขวดที่ 1", 2.4, "ถือขวดเดียว พื้นหลังเรียบ", "zoom"),
        slot("ขวดที่ 2", 2.4, "", "zoom"),
        slot("ขวดที่ 3", 2.4, "", "zoom"),
        slot("ถือขวดที่ชอบที่สุด", 2.4, "", "zoom", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.8, "3 กลิ่น 3 โอกาส", "title-pastel", "upper", "pop"),
        tx(1, 0.1, 2.1, "ไปทำงาน", "label-chip", "top", "slide-down"),
        tx(1, 0.5, 1.8, "สะอาด ไม่ฉุน", "caption-punchy", "bottom", "pop", ["ไม่ฉุน"]),
        tx(2, 0.1, 2.1, "ไปเดต", "label-chip", "top", "slide-down"),
        tx(2, 0.5, 1.8, "หวานติดเสื้อ", "caption-punchy", "bottom", "pop", ["ติดเสื้อ"]),
        tx(3, 0.1, 2.1, "วันสบาย ๆ", "label-chip", "top", "slide-down"),
        tx(3, 0.5, 1.8, "สดชื่นเหมือนเพิ่งอาบน้ำ", "caption-punchy", "bottom", "pop", ["สดชื่น"]),
        tx(4, 0.2, 2, "ตัวไหนใช่ คอมเมนต์บอกหน่อย", "caption-bold-yellow", "middle", "pop", ["คอมเมนต์"]),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0, "whoosh-snap"), fx(2, 0, "whoosh-snap"), fx(3, 0, "whoosh-snap"), fx(4, 0.2, "ding-crisp")],
    },
  },

  /* ------------------------------ skincare ------------------------------ */
  {
    id: "skincare-routine",
    spec: {
      title: "รูทีนเช้า 4 ขั้น",
      description: "ไล่ทีละขั้นพร้อมเลขกำกับ คนดูทำตามได้ทันที ปิดด้วยผิวหลังทาครบ",
      category: "skincare",
      tags: ["สกินแคร์", "รูทีนเช้า", "ทีละขั้น"],
      aspectRatio: "9:16",
      mood: "สะอาด สดชื่น",
      music: "chill-lofi",
      filterPreset: "bright",
      slots: [
        slot("ของทั้งหมดเรียงบนโต๊ะ", 2, "เรียงตามลำดับที่ใช้", "none", "slow-push"),
        slot("ขั้นที่ 1 ล้างหน้า", 2.2, "", "zoom"),
        slot("ขั้นที่ 2 เซรั่ม", 2.2, "หยดลงมือให้เห็นเนื้อ", "zoom"),
        slot("ขั้นที่ 3 ครีม", 2.2, "", "zoom"),
        slot("ขั้นที่ 4 กันแดด", 2.2, "", "zoom"),
        slot("ผิวหลังทาครบ", 2.4, "ถ่ายใกล้ แสงธรรมชาติ", "flash", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.8, "รูทีนเช้า 4 ขั้น\nจบใน 5 นาที", "title-lime", "upper", "pop", ["4 ขั้น"]),
        ...step(1, "1 · ล้างหน้า", "โฟมอ่อน ๆ ไม่ตึงผิว", ["ไม่ตึงผิว"]),
        ...step(2, "2 · เซรั่ม", "2 หยด ตบเบา ๆ", ["2 หยด"]),
        ...step(3, "3 · ครีม", "ล็อกความชุ่มชื้น"),
        ...step(4, "4 · กันแดด", "สองข้อนิ้ว ทุกเช้า", ["ทุกเช้า"]),
        tx(5, 0.2, 2, "ผิวพร้อมออกจากบ้าน", "caption-bold-yellow", "lower", "pop", ["พร้อม"]),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0.1, "click-soft"), fx(2, 0.1, "click-soft"), fx(3, 0.1, "click-soft"), fx(4, 0.1, "click-soft"), fx(5, 0, "camera-flash")],
    },
  },
  {
    id: "skincare-7days",
    spec: {
      title: "บันทึกใช้จริง 7 วัน",
      description: "เล่าเป็นไดอารี วันแรก วันที่ 3 วันที่ 7 ปิดด้วยก่อน-หลังและคำตัดสิน",
      category: "skincare",
      tags: ["สกินแคร์", "ใช้จริง", "ก่อนหลัง", "รีวิว"],
      aspectRatio: "9:16",
      mood: "จริงใจ ตรงไปตรงมา",
      music: "upbeat-pop",
      filterPreset: "none",
      slots: [
        slot("ถือสินค้า พูดเปิด", 2.4, "บอกปัญหาผิวก่อนเริ่มใช้", "none", "punch-in"),
        slot("วันแรก ทาให้ดู", 2.6, "", "zoom"),
        slot("วันที่ 3 หน้าสด", 2.6, "ถ่ายมุมและแสงเดิมทุกวัน", "zoom"),
        slot("วันที่ 7 หน้าสด", 2.6, "", "zoom"),
        slot("ก่อน / หลัง", 2.4, "วางภาพวันแรกคู่กับวันที่ 7", "flash"),
        slot("สรุป ชี้ตะกร้า", 2.4, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 2.1, "ใช้จริง 7 วัน\nไม่ใช่แค่ทาโชว์", "title-tiktok", "upper", "pop", ["7 วัน"]),
        tx(1, 0.1, 2.3, "วันที่ 1", "label-chip", "top", "slide-down"),
        tx(1, 0.5, 2, "เนื้อบาง ซึมไว", "caption-punchy", "bottom", "pop", ["ซึมไว"]),
        tx(2, 0.1, 2.3, "วันที่ 3", "label-chip", "top", "slide-down"),
        tx(2, 0.5, 2, "ผิวเริ่มนุ่มขึ้น", "caption-punchy", "bottom", "pop", ["นุ่มขึ้น"]),
        tx(3, 0.1, 2.3, "วันที่ 7", "label-chip", "top", "slide-down"),
        tx(3, 0.5, 2, "เล่าผลที่เห็นจริง", "caption-punchy", "bottom", "pop"),
        tx(4, 0.1, 2.1, "ก่อน / หลัง", "label-chip", "top", "slide-down"),
        tx(5, 0.1, 1.1, "ซื้อซ้ำ", "verdict-yes", "middle", "pop"),
        tx(5, 1.2, 1.1, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.1, "tiktok-boom-bling"), fx(1, 0, "swoosh-fast"), fx(2, 0, "swoosh-fast"), fx(3, 0, "swoosh-fast"), fx(4, 0, "camera-flash"), fx(5, 0.1, "tiktok-pop-chime")],
    },
  },

  /* ------------------------------ make-up ------------------------------ */
  {
    id: "lip-swatch",
    spec: {
      title: "สวอชลิป 3 เฉด",
      description: "โชว์ทีละเฉดพร้อมชื่อสี ปิดด้วยเฉดที่ชอบที่สุดและราคา",
      category: "beauty",
      tags: ["ลิป", "สวอช", "เมคอัพ", "ป้ายยา"],
      aspectRatio: "9:16",
      mood: "สดใส สีชัด",
      music: "upbeat-pop",
      filterPreset: "vivid",
      slots: [
        slot("ถือลิปทั้ง 3 แท่ง", 1.8, "", "none", "punch-in"),
        slot("เฉดที่ 1 สวอชบนแขน", 2.2, "ถ่ายแสงธรรมชาติ สีจะตรง", "zoom"),
        slot("เฉดที่ 2", 2.2, "", "zoom"),
        slot("เฉดที่ 3", 2.2, "", "zoom"),
        slot("ทาปากเฉดที่ชอบที่สุด", 2.6, "", "zoom", "slow-push"),
        slot("ถือแท่งที่เลือก", 2, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.6, "3 เฉด เฉดไหนปัง", "title-pastel", "upper", "pop"),
        tx(1, 0.2, 1.9, "01\nชื่อเฉด", "product-header", "top", "tracking-in"),
        tx(1, 0.5, 1.6, "นู้ดอมชมพู", "keyword-pop", "lower", "letter-pop"),
        tx(2, 0.2, 1.9, "02\nชื่อเฉด", "product-header", "top", "tracking-in"),
        tx(2, 0.5, 1.6, "ส้มอิฐ", "keyword-pop", "lower", "letter-pop"),
        tx(3, 0.2, 1.9, "03\nชื่อเฉด", "product-header", "top", "tracking-in"),
        tx(3, 0.5, 1.6, "แดงเชอร์รี", "keyword-pop", "lower", "letter-pop"),
        tx(4, 0.2, 2.2, "เฉดนี้คือที่สุด", "caption-bold-yellow", "bottom", "pop", ["ที่สุด"]),
        tx(5, 0.1, 1.8, "แท่งละ 199.-", "price-tag", "middle", "pop"),
      ],
      sfx: [fx(0, 0.1, "pop-cute-1"), fx(1, 0, "whoosh-snap"), fx(2, 0, "whoosh-snap"), fx(3, 0, "whoosh-snap"), fx(4, 0.2, "tiktok-sparkle-chime"), fx(5, 0.1, "bell-clear")],
    },
  },
  {
    id: "makeup-5min",
    spec: {
      title: "แต่งหน้า 5 นาที",
      description: "แต่งหน้าไปเรียนไปทำงานแบบเร่งด่วน นับเวลาเป็นนาที จบด้วยลุคเสร็จ",
      category: "beauty",
      tags: ["แต่งหน้า", "grwm", "เมคอัพ", "5นาที"],
      aspectRatio: "9:16",
      mood: "เร็ว กระฉับกระเฉง",
      music: "upbeat-pop",
      filterPreset: "bright",
      slots: [
        slot("หน้าสด มองกล้อง", 1.8, "", "none", "punch-in"),
        slot("ลงผิว", 2.2, "รองพื้นหรือคุชชัน", "zoom"),
        slot("เขียนคิ้ว", 2, "", "zoom"),
        slot("ปัดแก้ม", 2, "", "zoom"),
        slot("ทาปาก", 2, "", "zoom"),
        slot("ลุคเสร็จ หันซ้ายขวา", 2.6, "", "flash", "slow-push"),
      ],
      texts: [
        tx(0, 0.1, 1.6, "แต่งหน้า 5 นาที\nทันเข้างาน", "title-tiktok", "upper", "pop", ["5 นาที"]),
        tx(1, 0.1, 1.9, "นาทีที่ 1 · ผิว", "label-chip", "top", "slide-down"),
        tx(2, 0.1, 1.7, "นาทีที่ 2 · คิ้ว", "label-chip", "top", "slide-down"),
        tx(3, 0.1, 1.7, "นาทีที่ 3 · แก้ม", "label-chip", "top", "slide-down"),
        tx(4, 0.1, 1.7, "นาทีที่ 4 · ปาก", "label-chip", "top", "slide-down"),
        tx(5, 0.2, 2.2, "เสร็จ พร้อมออก", "caption-bold-yellow", "lower", "pop", ["เสร็จ"]),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0, "zoom-whoosh"), fx(2, 0.1, "click-ui"), fx(3, 0.1, "click-ui"), fx(4, 0.1, "click-ui"), fx(5, 0, "camera-flash")],
    },
  },

  /* ------------------------------ supplements ------------------------------ */
  {
    id: "supplement-3facts",
    spec: {
      title: "อาหารเสริม 3 ข้อที่ควรรู้",
      description: "บอกส่วนผสมหลัก วิธีกิน และเลข อย. ให้ครบก่อนชวนซื้อ ไม่อวดอ้างสรรพคุณ",
      category: "supplement",
      tags: ["อาหารเสริม", "วิตามิน", "อย", "รีวิว"],
      aspectRatio: "9:16",
      mood: "น่าเชื่อถือ เรียบ",
      music: "chill-lofi",
      filterPreset: "bright",
      slots: [
        slot("ถือกระปุก หันฉลาก", 2.2, "", "none", "punch-in"),
        slot("ซูมฉลากส่วนผสม", 2.6, "ถ่ายให้อ่านตัวหนังสือบนฉลากได้", "zoom", "slow-push"),
        slot("เทเม็ดใส่มือ", 2.4, "", "zoom"),
        slot("กินพร้อมน้ำ", 2.4, "", "blur"),
        slot("ซูมเลข อย.", 2.2, "", "zoom"),
        slot("ปิด ชี้ตะกร้า", 2.2, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 2, "ก่อนกินต้องรู้ 3 ข้อ", "title-lime", "upper", "pop", ["3 ข้อ"]),
        tx(1, 0.1, 2.3, "1 · ส่วนผสมหลัก", "label-chip", "top", "slide-down"),
        tx(1, 0.5, 2, "ชื่อส่วนผสม ปริมาณต่อเม็ด", "caption-box", "bottom", "fade"),
        tx(2, 0.1, 2.1, "2 · กินอย่างไร", "label-chip", "top", "slide-down"),
        tx(2, 0.5, 1.8, "วันละ 1 เม็ด หลังอาหาร", "caption-box", "bottom", "fade"),
        tx(3, 0.2, 2, "กินตามที่ฉลากระบุ", "caption-punchy", "lower", "pop"),
        tx(4, 0.1, 1.9, "3 · มีเลข อย.", "label-chip", "top", "slide-down"),
        tx(4, 0.5, 1.6, "อย. 00-0-00000-0-0000", "caption-box", "bottom", "fade"),
        tx(5, 0.1, 2, "รายละเอียดอยู่ในตะกร้า", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0.1, "click-soft"), fx(2, 0.1, "click-soft"), fx(4, 0.1, "click-soft"), fx(5, 0.1, "ding-crisp")],
    },
  },
  {
    id: "supplement-morning",
    spec: {
      title: "กิจวัตรเช้ากับของที่กินทุกวัน",
      description: "เล่าเป็นกิจวัตรเช้า หยิบ ชง ดื่ม สั้นและดูจริง เหมาะกับวิตามินและคอลลาเจนแบบซอง",
      category: "supplement",
      tags: ["อาหารเสริม", "คอลลาเจน", "กิจวัตรเช้า"],
      aspectRatio: "9:16",
      mood: "อบอุ่น เช้า ๆ",
      music: "chill-lofi",
      filterPreset: "warm",
      slots: [
        slot("โต๊ะเช้า มีแก้วน้ำ", 2, "", "none", "slow-push"),
        slot("หยิบกระปุกหรือซอง", 1.8, "", "zoom"),
        slot("เทหรือฉีกซองใส่แก้ว", 2.4, "", "zoom"),
        slot("คนแล้วดื่ม", 2.4, "", "blur"),
        slot("ถือสินค้า ยิ้ม", 2.4, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.8, "เช้านี้กินอะไร", "title-handwrite", "upper", "fade"),
        tx(1, 0.1, 1.5, "ชื่อสินค้า\nรสชาติ / สูตร", "product-header", "top", "tracking-in"),
        tx(2, 0.2, 2, "วันละ 1 ซอง", "keyword-pop", "middle", "letter-pop", ["1 ซอง"]),
        tx(3, 0.2, 2, "ละลายง่าย ไม่คาว", "caption-punchy", "bottom", "pop", ["ไม่คาว"]),
        tx(4, 0.1, 1.1, "ซองละ 25.-", "price-tag", "upper", "pop"),
        tx(4, 1.2, 1.1, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(1, 0, "swoosh-smooth"), fx(2, 0.2, "pop-cute-2"), fx(4, 0.1, "bell-clear")],
    },
  },

  /* ------------------------------ food, fashion, home, gadget ------------------------------ */
  {
    id: "snack-quick",
    spec: {
      title: "ของอร่อยต้องบอกต่อ",
      description: "รีวิวขนมหรือเครื่องดื่มแบบไว เปิด ชิม ให้คะแนน แล้วบอกราคา",
      category: "food",
      tags: ["ขนม", "ของกิน", "รีวิวของกิน"],
      aspectRatio: "9:16",
      mood: "สนุก น่ากิน",
      music: "upbeat-pop",
      filterPreset: "warm",
      slots: [
        slot("ถือสินค้าใกล้กล้อง", 1.6, "", "none", "punch-in"),
        slot("เปิดซองหรือเปิดฝา", 1.8, "", "zoom"),
        slot("ซูมเนื้อสัมผัส", 2.2, "", "zoom", "slow-push"),
        slot("ชิมคำแรก", 2.4, "", "none", "punch-in"),
        slot("ให้คะแนน", 2, "", "flash"),
        slot("ถือสินค้า บอกราคา", 2, ""),
      ],
      texts: [
        tx(0, 0.1, 1.4, "เจอของอร่อยอีกแล้ว", "title-tiktok", "upper", "pop", ["ของอร่อย"]),
        tx(1, 0.1, 1.5, "ชื่อสินค้า\nรสชาติ", "product-header", "top", "tracking-in"),
        tx(2, 0.2, 1.8, "กรอบ หอมเนย", "keyword-pop", "middle", "letter-pop", ["หอมเนย"]),
        tx(3, 0.3, 1.9, "คำแรกคือใช่เลย", "caption-bold-yellow", "bottom", "pop", ["ใช่เลย"]),
        tx(4, 0.1, 1.8, "ให้ 9/10", "verdict-yes", "middle", "pop"),
        tx(5, 0.1, 1.8, "ซองละ 35.-", "price-tag", "middle", "pop"),
      ],
      sfx: [fx(0, 0.1, "tiktok-boom-bling"), fx(1, 0, "whoosh-snap"), fx(2, 0.2, "pop-clean"), fx(4, 0.1, "tiktok-pop-chime"), fx(5, 0.1, "bell-clear")],
    },
  },
  {
    id: "outfit-price",
    spec: {
      title: "ลุคนี้ทั้งตัวเท่าไหร่",
      description: "แจกราคาทีละชิ้น เสื้อ กางเกง รองเท้า กระเป๋า ปิดด้วยราคารวมทั้งลุค",
      category: "fashion",
      tags: ["แฟชั่น", "ootd", "แจกพิกัด", "ราคา"],
      aspectRatio: "9:16",
      mood: "มั่นใจ จังหวะเร็ว",
      music: "hype-trap",
      filterPreset: "vivid",
      slots: [
        slot("เต็มตัว หมุนโชว์ลุค", 2.2, "", "none", "slow-push"),
        slot("เสื้อ", 1.8, "ถ่ายใกล้ให้เห็นเนื้อผ้า", "zoom"),
        slot("กางเกงหรือกระโปรง", 1.8, "", "zoom"),
        slot("รองเท้า", 1.8, "", "zoom"),
        slot("กระเป๋า", 1.8, "", "zoom"),
        slot("เต็มตัวอีกครั้ง", 2.4, "", "flash", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 2, "ลุคนี้ทั้งตัวเท่าไหร่", "title-tiktok", "upper", "pop", ["เท่าไหร่"]),
        tx(1, 0.1, 1.6, "เสื้อ", "label-chip", "top", "slide-down"),
        tx(1, 0.3, 1.4, "290.-", "price-tag", "lower", "pop"),
        tx(2, 0.1, 1.6, "กางเกง", "label-chip", "top", "slide-down"),
        tx(2, 0.3, 1.4, "390.-", "price-tag", "lower", "pop"),
        tx(3, 0.1, 1.6, "รองเท้า", "label-chip", "top", "slide-down"),
        tx(3, 0.3, 1.4, "590.-", "price-tag", "lower", "pop"),
        tx(4, 0.1, 1.6, "กระเป๋า", "label-chip", "top", "slide-down"),
        tx(4, 0.3, 1.4, "250.-", "price-tag", "lower", "pop"),
        tx(5, 0.2, 2, "รวมทั้งลุค 1,520.-", "caption-bold-yellow", "lower", "pop", ["1,520.-"]),
      ],
      sfx: [fx(0, 0.1, "bass-drop"), fx(1, 0, "whoosh-snap"), fx(2, 0, "whoosh-snap"), fx(3, 0, "whoosh-snap"), fx(4, 0, "whoosh-snap"), fx(5, 0.2, "tiktok-boom-bling")],
    },
  },
  {
    id: "home-rebuy",
    spec: {
      title: "ของใช้ในบ้านที่ซื้อซ้ำ",
      description: "ปัญหาในบ้าน ตัวช่วย วิธีใช้ ผลลัพธ์ เล่าตรง ๆ แบบคนใช้จริง",
      category: "home",
      tags: ["ของใช้ในบ้าน", "แม่บ้าน", "ป้ายยา"],
      aspectRatio: "9:16",
      mood: "เป็นกันเอง ใช้จริง",
      music: "upbeat-pop",
      filterPreset: "bright",
      slots: [
        slot("ปัญหา เช่น คราบหรือของรก", 2.2, "ถ่ายให้เห็นปัญหาชัด ๆ", "none", "punch-in"),
        slot("หยิบสินค้าออกมา", 1.8, "", "zoom"),
        slot("ใช้งานจริง", 3, "ถ่ายต่อเนื่อง ไม่ตัด", "zoom"),
        slot("ผลลัพธ์หลังใช้", 2.4, "มุมเดียวกับช็อตแรก", "flash", "slow-push"),
        slot("ถือสินค้า ชี้ตะกร้า", 2.2, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 2, "บ้านใครเป็นแบบนี้บ้าง", "caption-bold-yellow", "middle", "pop", ["แบบนี้"]),
        tx(1, 0.1, 1.5, "ชื่อสินค้า\nขนาด / รุ่น", "product-header", "top", "tracking-in"),
        tx(2, 0.3, 2.4, "ฉีด ทิ้งไว้ แล้วเช็ด", "caption-punchy", "bottom", "pop"),
        tx(3, 0.2, 2, "สะอาดในรอบเดียว", "keyword-pop", "middle", "letter-pop", ["รอบเดียว"]),
        tx(4, 0.1, 1, "ซื้อซ้ำรอบที่ 3", "badge-note", "upper", "slide-up"),
        tx(4, 1.1, 1, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0, "whoosh-snap"), fx(3, 0, "camera-flash"), fx(3, 0.2, "tiktok-sparkle-chime"), fx(4, 1.1, "ding-crisp")],
    },
  },
  {
    id: "unbox-15",
    spec: {
      title: "แกะกล่อง 15 วิ",
      description: "แกะกล่อง ของในกล่อง จุดเด่น 3 ข้อ ปิดด้วยราคา จังหวะเร็ว",
      category: "gadget",
      tags: ["แกะกล่อง", "แกดเจ็ต", "unboxing", "ไอที"],
      aspectRatio: "9:16",
      mood: "คม เร็ว",
      music: "hype-trap",
      filterPreset: "cool",
      slots: [
        slot("กล่องวางบนโต๊ะ", 1.6, "", "none", "punch-in"),
        slot("เปิดกล่อง", 2, "ถ่ายจากด้านบน", "zoom"),
        slot("ของในกล่องเรียงกัน", 2.2, "", "zoom"),
        slot("จุดเด่นที่ 1", 2, "", "zoom"),
        slot("จุดเด่นที่ 2", 2, "", "zoom"),
        slot("จุดเด่นที่ 3", 2, "", "zoom"),
        slot("ถือของ บอกราคา", 2.4, "", "flash", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.4, "แกะกล่อง", "title-tiktok", "upper", "pop"),
        tx(1, 0.1, 1.7, "ชื่อรุ่น\nสี / ความจุ", "product-header", "top", "tracking-in"),
        tx(2, 0.2, 1.8, "ในกล่องมีอะไรบ้าง", "caption-punchy", "bottom", "pop"),
        tx(3, 0.1, 1.7, "แบตอยู่ได้ทั้งวัน", "keyword-pop", "middle", "letter-pop", ["ทั้งวัน"]),
        tx(4, 0.1, 1.7, "ชาร์จไว 30 นาที", "keyword-pop", "middle", "letter-pop", ["30 นาที"]),
        tx(5, 0.1, 1.7, "เบา พกง่าย", "keyword-pop", "middle", "letter-pop", ["เบา"]),
        tx(6, 0.1, 1.1, "990.-", "price-tag", "upper", "pop"),
        tx(6, 1.2, 1.1, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.1, "bass-drop"), fx(1, 0, "whoosh-snap"), fx(3, 0, "swoosh-fast"), fx(4, 0, "swoosh-fast"), fx(5, 0, "swoosh-fast"), fx(6, 0.1, "tiktok-boom-bling")],
    },
  },

  /* ------------------------------ promo and comparison ------------------------------ */
  {
    id: "promo-today",
    spec: {
      title: "โปรวันนี้ ช็อตเดียวจบ",
      description: "ถือของพูดช็อตเดียว ขึ้นโปร ราคาเดิม ราคาใหม่ และเวลาหมดเขต เหมาะกับคลิปด่วน",
      category: "shop",
      tags: ["โปรโมชัน", "ลดราคา", "ขายของ", "tiktokshop"],
      aspectRatio: "9:16",
      mood: "เร่ง ชัด",
      music: "hype-trap",
      filterPreset: "vivid",
      slots: [
        slot("ถือสินค้า พูดโปร", 6, "พูดโปรให้จบในช็อตเดียว", "none", "punch-in"),
        slot("โชว์ของแถม", 3, "", "flash"),
        slot("ชี้ตะกร้า", 2.4, "", "none", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 5.6, "โปรวันนี้เท่านั้น", "title-tiktok", "top", "pop", ["วันนี้"]),
        tx(0, 1, 4.8, "ซื้อ 2 แถม 1", "keyword-pop", "upper", "letter-pop", ["แถม 1"]),
        tx(0, 2.6, 3.2, "จาก 590 เหลือ 390.-", "price-tag", "lower", "pop"),
        tx(1, 0.1, 2.7, "ของแถมมูลค่า 199.-", "badge-note", "upper", "slide-up"),
        tx(2, 0.1, 1.1, "หมดเขตคืนนี้", "caption-bold-yellow", "middle", "pop", ["คืนนี้"]),
        tx(2, 1.2, 1.1, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
      ],
      sfx: [fx(0, 0.1, "tiktok-boom-bling"), fx(0, 1, "pop-clean"), fx(0, 2.6, "bell-clear"), fx(1, 0, "camera-flash"), fx(2, 1.2, "ding-crisp")],
    },
  },
  {
    id: "compare-two",
    spec: {
      title: "สองตัวนี้ ตัวไหนคุ้มกว่า",
      description: "เทียบสองตัวทีละด้าน ราคาและปริมาณ แล้วลองคู่กันให้ดู ปิดด้วยตัวที่เลือก",
      category: "review",
      tags: ["เปรียบเทียบ", "รีวิว", "คุ้มไหม"],
      aspectRatio: "9:16",
      mood: "ตรงไปตรงมา",
      music: "upbeat-pop",
      filterPreset: "none",
      slots: [
        slot("ถือสองตัวคู่กัน", 2, "", "none", "punch-in"),
        slot("ตัว A", 2.2, "", "zoom"),
        slot("ตัว B", 2.2, "", "zoom"),
        slot("ลองใช้คู่กัน", 2.8, "เช่น ทาคนละข้างของหลังมือ", "zoom"),
        slot("ชูตัวที่เลือก", 2.4, "", "flash", "punch-in"),
      ],
      texts: [
        tx(0, 0.1, 1.8, "ตัวไหนคุ้มกว่า", "title-lime", "upper", "pop", ["คุ้มกว่า"]),
        tx(1, 0.1, 1.9, "ตัว A", "label-chip", "top", "slide-down"),
        tx(1, 0.4, 1.7, "390.- / 30 มล.", "price-tag", "lower", "pop"),
        tx(2, 0.1, 1.9, "ตัว B", "label-chip", "top", "slide-down"),
        tx(2, 0.4, 1.7, "590.- / 50 มล.", "price-tag", "lower", "pop"),
        tx(3, 0.3, 2.2, "ลองคู่กันให้ดูชัด ๆ", "caption-punchy", "bottom", "pop"),
        tx(4, 0.1, 1.2, "เลือกตัวนี้", "verdict-yes", "middle", "pop"),
        tx(4, 1.3, 1, "เหตุผลอยู่ในคอมเมนต์", "caption-box", "lower", "fade"),
      ],
      sfx: [fx(0, 0.1, "pop-clean"), fx(1, 0, "swoosh-fast"), fx(2, 0, "swoosh-fast"), fx(4, 0, "camera-flash"), fx(4, 0.1, "tiktok-pop-chime")],
    },
  },
];

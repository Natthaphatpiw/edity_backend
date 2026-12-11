/**
 * Seed data shown before real users exist. Every creator here is marked `demo: true`
 * and the frontend labels them as sample profiles. Image paths are served by the frontend
 * (public/brand/...), which carries the Edity v14 brand assets.
 */
import type {
  ContentStyle,
  DealType,
  CreatorProfile,
  JobPost,
  MarketCategory,
  Platform,
  Proposal,
  Review,
  Service,
  ServicePackage,
  Template,
  TemplateAuthor,
  User,
} from "../shared/api/types";
import type { TemplateSpec, TemplateSlot, TemplateText } from "../shared/ai/template-spec";
import { normalizeTemplateSpec, templateDuration } from "../shared/ai/template-spec";
import { KOL_TEMPLATES } from "./templates-kol";
import { CREATOR_TEMPLATES } from "./templates-creator";

const day = 86_400_000;
const T0 = Date.parse("2026-12-01T09:00:00+07:00");
const ago = (days: number) => new Date(T0 - days * day).toISOString();
const ahead = (days: number) => new Date(T0 + days * day).toISOString().slice(0, 10);

/* ---------------- templates ---------------- */
const slot = (label: string, duration: number, hint = "", transition = "none", motion: TemplateSlot["motion"] = "none"): TemplateSlot => ({
  label,
  hint,
  duration,
  transition,
  motion,
});
const tx = (
  s: number,
  offset: number,
  duration: number,
  text: string,
  preset: string,
  position: TemplateText["position"],
  animationIn = "pop",
  highlights: string[] = [],
): TemplateText => ({ slot: s, offset, duration, text, preset, position, animationIn, highlights });
const fx = (s: number, offset: number, id: string) => ({ slot: s, offset, id });

const EDITY: TemplateAuthor = { id: "usr_edity", name: "ทีม Edity", handle: "edity" };

function tpl(
  id: string,
  spec: Omit<TemplateSpec, "stickers"> & { stickers?: TemplateSpec["stickers"] },
  meta: { author?: TemplateAuthor; price?: number; uses: number; saves: number; source?: Template["source"]; days: number; video?: boolean },
): Template {
  const clean = normalizeTemplateSpec({ stickers: [], ...spec } as TemplateSpec);
  return {
    id: `tpl_${id}`,
    title: clean.title,
    description: clean.description,
    category: clean.category,
    tags: clean.tags,
    aspectRatio: clean.aspectRatio,
    duration: Math.round(templateDuration(clean) * 10) / 10,
    slotCount: clean.slots.length,
    spec: clean,
    cover: `/brand/tpl/${id}.jpg`,
    previewVideo: meta.video === false ? undefined : `/brand/tpl/${id}.mp4`,
    author: meta.author ?? EDITY,
    price: meta.price ?? 0,
    uses: meta.uses,
    saves: meta.saves,
    source: meta.source ?? (meta.author ? "community" : "edity"),
    status: "published",
    createdAt: ago(meta.days),
  };
}

function templates(): Template[] {
  return [
    // Edity's own product-line templates: real rows, so they start with no uses
    ...KOL_TEMPLATES.map(({ id, spec }) => tpl(id, spec, { uses: 0, saves: 0, days: 0 })),
    // and the creator formats (GRWM, reply to a comment, ...): a cover only until each is shown on real footage
    ...CREATOR_TEMPLATES.map(({ id, spec }) => tpl(id, spec, { uses: 0, saves: 0, days: 0, video: false })),
    tpl(
      "full",
      {
        title: "ป้ายยาครบสูตร",
        description: "ฮุก โชว์ของ ใช้จริง ก่อน-หลัง ปิดด้วยชวนกดตะกร้า ครบในคลิปเดียว",
        category: "review",
        tags: ["ป้ายยา", "รีวิว", "tiktokshop"],
        aspectRatio: "9:16",
        mood: "สนุก กระฉับกระเฉง",
        music: "upbeat-pop",
        filterPreset: "bright",
        slots: [
          slot("ฮุก ถือของใกล้กล้อง", 1.6, "พูดประโยคเปิดที่ทำให้คนหยุดดู", "none", "punch-in"),
          slot("หมุนโชว์สินค้า", 2.4, "", "whip", "slow-push"),
          slot("ใช้จริง ทาจริง", 3, "", "zoom"),
          slot("เล่าจุดเด่นหน้ากล้อง", 3.2, "", "none", "punch-in"),
          slot("ก่อน / หลัง", 2.2, "", "flash"),
          slot("ปิด ชี้ตะกร้า", 2, "", "slide-up"),
        ],
        texts: [
          tx(0, 0.1, 1.5, "ของมันต้องมี", "title-tiktok", "upper", "pop", ["ต้องมี"]),
          tx(1, 0.2, 2, "ชื่อสินค้า\nรุ่น / สี", "product-header", "top", "tracking-in"),
          tx(2, 0.4, 2.2, "เนื้อบางเบา ซึมไว", "keyword-pop", "middle", "letter-pop", ["ซึมไว"]),
          tx(3, 0.3, 2.6, "ใช้มา 7 วัน เห็นผลจริง", "caption-punchy", "bottom", "pop", ["7 วัน"]),
          tx(4, 0.2, 1.8, "ก่อน / หลัง", "label-chip", "top", "slide-down"),
          tx(5, 0.1, 1.9, "กดตะกร้าเลย", "cta-basket", "lower", "bounce"),
        ],
        sfx: [fx(0, 0.1, "tiktok-boom-bling"), fx(1, 0, "whoosh-snap"), fx(2, 0.4, "pop-clean"), fx(4, 0, "camera-flash"), fx(5, 0.1, "ding-crisp")],
      },
      { uses: 18420, saves: 2310, days: 60 },
    ),
    tpl(
      "capcut",
      {
        title: "ซับคำใหญ่ เน้นคำเหลือง",
        description: "คลิปพูดหน้ากล้อง ซับตัวใหญ่กลางจอ คำสำคัญเป็นสีเหลือง อ่านง่ายแม้ปิดเสียง",
        category: "review",
        tags: ["ซับใหญ่", "พูดหน้ากล้อง", "เล่าเรื่อง"],
        aspectRatio: "9:16",
        mood: "ตรงไปตรงมา อ่านง่าย",
        music: "none",
        filterPreset: "none",
        slots: [
          slot("พูดหน้ากล้อง ช่วงเปิด", 3, "เปิดด้วยปัญหาที่คนดูเจอ", "none", "punch-in"),
          slot("พูดต่อ อธิบายปัญหา", 3),
          slot("บอกวิธีแก้", 3, "", "none", "punch-in"),
          slot("ผลลัพธ์", 3),
          slot("ปิดคลิป", 2.5, "", "none", "punch-in"),
        ],
        texts: [
          tx(0, 0, 2.9, "หน้าพังเพราะทำแบบนี้", "caption-bold-yellow", "middle", "pop", ["หน้าพัง"]),
          tx(1, 0, 2.9, "หลายคนไม่รู้ว่าผิดตรงไหน", "caption-bold-yellow", "middle", "pop", ["ผิดตรงไหน"]),
          tx(2, 0, 2.9, "ลองเปลี่ยนเป็นแบบนี้", "caption-bold-yellow", "middle", "pop", ["เปลี่ยน"]),
          tx(3, 0, 2.9, "ผ่านไปสองสัปดาห์ ดีขึ้นชัด", "caption-bold-yellow", "middle", "pop", ["ดีขึ้นชัด"]),
          tx(4, 0, 2.4, "กดติดตามไว้ ตอนหน้ามีต่อ", "caption-bold-yellow", "middle", "pop", ["กดติดตาม"]),
        ],
        sfx: [fx(0, 0, "pop-clean"), fx(2, 0, "pop-clean"), fx(4, 0, "ding-crisp")],
      },
      { uses: 25110, saves: 3020, days: 90 },
    ),
    tpl(
      "punch",
      {
        title: "กระแทกทุกคำเด็ด",
        description: "ซูมกระแทกตรงคำสำคัญ หัวข้อเด้ง จังหวะเร็ว เหมาะขายของโปรแรง",
        category: "shop",
        tags: ["โปรแรง", "ขายของ", "จังหวะเร็ว"],
        aspectRatio: "9:16",
        mood: "ดุดัน เร็ว",
        music: "hype-trap",
        filterPreset: "vivid",
        slots: [
          slot("ฮุก ราคา/โปร", 1.2, "พูดราคาหรือโปรทันที", "none", "punch-in"),
          slot("โชว์ของเร็ว ๆ", 1.4, "", "whip", "shake"),
          slot("จุดเด่นที่ 1", 2, "", "none", "punch-in"),
          slot("จุดเด่นที่ 2", 2, "", "flash", "punch-in"),
          slot("เทียบกับของแพง", 2.2, "", "whip"),
          slot("ปิด กดตะกร้า", 1.8, "", "zoom", "punch-in"),
        ],
        texts: [
          tx(0, 0, 1.2, "ลด 50% วันนี้วันเดียว", "keyword-pop", "upper", "letter-pop", ["50%"]),
          tx(2, 0.2, 1.6, "จุดเด่นที่ 1", "keyword-pop", "middle", "pop"),
          tx(3, 0.2, 1.6, "จุดเด่นที่ 2", "keyword-pop", "middle", "pop"),
          tx(4, 0.2, 1.8, "ถูกกว่าครึ่ง", "verdict-yes", "upper", "bounce"),
          tx(5, 0.1, 1.6, "฿199", "price-tag", "middle", "pop"),
        ],
        sfx: [fx(0, 0, "punch-hit"), fx(1, 0, "whoosh-snap"), fx(2, 0.2, "punch-hit"), fx(3, 0, "camera-flash"), fx(3, 0.2, "punch-hit"), fx(5, 0.1, "bass-drop")],
      },
      { uses: 9840, saves: 1180, days: 40 },
    ),
    tpl(
      "podcast",
      {
        title: "พอดแคสต์ตัดแน่น",
        description: "คลิปพูดยาวตัดให้กระชับ สลับซูมใกล้-ไกล คำสำคัญขึ้นสองบรรทัด",
        category: "tutorial",
        tags: ["พอดแคสต์", "talk", "ความรู้"],
        aspectRatio: "9:16",
        mood: "จริงจัง ฟังสบาย",
        music: "none",
        filterPreset: "cinematic",
        slots: [
          slot("ประโยคเด็ดที่สุดของคลิป", 3, "ยกช่วงพีคมาเปิด", "none", "punch-in"),
          slot("เริ่มเล่า มุมกว้าง", 4),
          slot("ขยายความ มุมใกล้", 4, "", "none", "punch-in"),
          slot("ตัวอย่าง", 4),
          slot("สรุป", 3, "", "none", "punch-in"),
        ],
        texts: [
          tx(0, 0.1, 2.8, "เงินเดือนเท่าไหร่\nก็ไม่พอ ถ้าไม่ทำแบบนี้", "keyword-pop", "lower", "letter-pop", ["ไม่พอ"]),
          tx(2, 0.3, 3, "กฎข้อแรก", "label-chip", "top", "slide-down"),
          tx(4, 0.2, 2.6, "สรุปสั้น ๆ", "label-chip", "top", "slide-down"),
        ],
        sfx: [fx(2, 0.3, "click-soft"), fx(4, 0.2, "click-soft")],
      },
      { uses: 7350, saves: 990, days: 35 },
    ),
    tpl(
      "tutor",
      {
        title: "สอนทีละขั้น",
        description: "หัวข้อขั้นที่ 1-2-3 ชัดเจน คำสำคัญในกล่องเหลือง เหมาะคลิปสอนและฮาวทู",
        category: "tutorial",
        tags: ["ฮาวทู", "สอน", "ทีละขั้น"],
        aspectRatio: "9:16",
        mood: "เข้าใจง่าย",
        music: "chill-lofi",
        filterPreset: "bright",
        slots: [
          slot("บอกว่าวันนี้สอนอะไร", 2.4, "", "none", "punch-in"),
          slot("ขั้นที่ 1", 3, "", "slide-left"),
          slot("ขั้นที่ 2", 3, "", "slide-left"),
          slot("ขั้นที่ 3", 3, "", "slide-left"),
          slot("ผลลัพธ์", 2.6, "", "zoom", "slow-push"),
        ],
        texts: [
          tx(0, 0.1, 2.2, "3 ขั้นง่าย ๆ ที่ทำได้เลย", "title-lime", "upper", "pop", ["3 ขั้น"]),
          tx(1, 0, 2.9, "ขั้นที่ 1", "label-chip", "top", "slide-down"),
          tx(1, 0.5, 2.3, "เตรียมของให้พร้อม", "caption-box", "bottom"),
          tx(2, 0, 2.9, "ขั้นที่ 2", "label-chip", "top", "slide-down"),
          tx(2, 0.5, 2.3, "ทำตามนี้ทีละนิด", "caption-box", "bottom"),
          tx(3, 0, 2.9, "ขั้นที่ 3", "label-chip", "top", "slide-down"),
          tx(3, 0.5, 2.3, "เก็บรายละเอียด", "caption-box", "bottom"),
          tx(4, 0.2, 2.2, "เสร็จแล้ว ลองทำดูนะ", "title-pastel", "upper"),
        ],
        sfx: [fx(1, 0, "ding-crisp"), fx(2, 0, "ding-crisp"), fx(3, 0, "ding-crisp"), fx(4, 0.2, "tiktok-sparkle-chime")],
      },
      { uses: 11200, saves: 1640, days: 75 },
    ),
    tpl(
      "minimal",
      {
        title: "มินิมอล ซับเรียบ",
        description: "ช็อตยาว ซับตัวบาง เพลงชิล เหมาะ Lemon8 และวล็อกชีวิตประจำวัน",
        category: "vlog",
        tags: ["มินิมอล", "lemon8", "วล็อก"],
        aspectRatio: "3:4",
        mood: "ชิล นุ่ม",
        music: "chill-lofi",
        filterPreset: "pastel",
        slots: [
          slot("บรรยากาศเปิด", 3, "", "none", "slow-push"),
          slot("รายละเอียดใกล้ ๆ", 3, "", "fade"),
          slot("ระหว่างใช้", 3.5, "", "fade", "slow-push"),
          slot("ช็อตปิด", 3, "", "fade"),
        ],
        texts: [
          tx(0, 0.4, 2.4, "วันธรรมดาที่ดี", "title-handwrite", "upper", "fade"),
          tx(2, 0.3, 3, "ของเล็ก ๆ ที่ทำให้วันดีขึ้น", "caption-minimal", "bottom", "fade"),
        ],
        sfx: [],
      },
      { uses: 6120, saves: 1430, days: 50 },
    ),
    tpl(
      "scrapbook",
      {
        title: "สมุดภาพสนุกจัดเต็ม",
        description: "ป้ายโน้ตแบบกระดาษแปะ สติกเกอร์ การ์ดสินค้า เหมาะบิวตี้สายน่ารัก",
        category: "beauty",
        tags: ["น่ารัก", "บิวตี้", "สมุดภาพ"],
        aspectRatio: "9:16",
        mood: "สดใส น่ารัก",
        music: "upbeat-pop",
        filterPreset: "pastel",
        slots: [
          slot("ฮุก ยิ้มถือของ", 1.8, "", "none", "punch-in"),
          slot("การ์ดสินค้า", 2.4, "", "slide-up"),
          slot("สวอชสี/เนื้อ", 2.6, "", "zoom", "slow-push"),
          slot("ใช้จริง", 3),
          slot("โพสท่าปิด", 2.2, "", "flash"),
        ],
        texts: [
          tx(0, 0.1, 1.6, "ของดีบอกต่อ", "title-pastel", "upper", "bounce"),
          tx(1, 0.2, 2.1, "ชื่อสินค้า\nเฉดสี", "product-header", "top", "tracking-in"),
          tx(2, 0.3, 2.2, "เนื้อแมตต์ ไม่ดรอป", "badge-note", "lower", "pop", ["ไม่ดรอป"]),
          tx(4, 0.2, 1.9, "ใครชอบ กดหัวใจ", "title-pastel", "lower", "bounce"),
        ],
        sfx: [fx(0, 0.1, "pop-cute-1"), fx(1, 0.2, "pop-cute-2"), fx(2, 0.3, "tiktok-sparkle-chime"), fx(4, 0.2, "pop-cute-1")],
        stickers: [
          { slot: 0, offset: 0.3, duration: 1.4, emoji: "🌸", corner: "top-right" },
          { slot: 2, offset: 0.5, duration: 1.8, emoji: "✨", corner: "top-left" },
        ],
      },
      { author: { id: "cr_mint", name: "น้องมิ้นท์", handle: "mint.reviewdaily" }, price: 39, uses: 3280, saves: 860, days: 20 },
    ),
    tpl(
      "cinema",
      {
        title: "เที่ยวโทนหนัง",
        description: "ช็อตกว้าง เคลื่อนช้า โทนอุ่น ตัวอักษรหรู เหมาะคลิปเที่ยวและที่พัก",
        category: "travel",
        tags: ["เที่ยว", "cinematic", "ที่พัก"],
        aspectRatio: "9:16",
        mood: "นิ่ง หรู อบอุ่น",
        music: "luxury-ambient",
        filterPreset: "cinematic",
        slots: [
          slot("วิวกว้างเปิดเรื่อง", 3, "", "none", "slow-push"),
          slot("เดินเข้าที่พัก", 2.6, "", "fade", "slow-push"),
          slot("รายละเอียดห้อง", 2.4, "", "fade"),
          slot("บรรยากาศตอนเย็น", 3, "", "dip-black", "slow-push"),
          slot("ช็อตปิด", 2.6, "", "fade"),
        ],
        texts: [
          tx(0, 0.6, 2.2, "ชื่อสถานที่", "title-luxury", "middle", "tracking-in"),
          tx(3, 0.4, 2.4, "คืนละ ... บาท", "caption-minimal", "bottom", "fade"),
        ],
        sfx: [fx(1, 0, "swoosh-smooth"), fx(3, 0, "swoosh-smooth")],
      },
      { author: { id: "cr_beam", name: "บีม เที่ยวไหนดี", handle: "beam.travels" }, price: 29, uses: 2140, saves: 720, days: 28 },
    ),
    tpl(
      "paper",
      {
        title: "หัวข้อกระดาษ ชวนกดตะกร้า",
        description: "หัวข้อแปะกระดาษ ป้ายราคา และปุ่มตะกร้าตอนท้าย เหมาะร้าน TikTok Shop",
        category: "shop",
        tags: ["tiktokshop", "ป้ายราคา", "ขายของ"],
        aspectRatio: "9:16",
        mood: "เป็นกันเอง ขายตรง",
        music: "upbeat-pop",
        filterPreset: "bright",
        slots: [
          slot("ฮุก ถือสินค้า", 1.8, "", "none", "punch-in"),
          slot("ปัญหาที่สินค้าช่วยได้", 2.8, "", "slide-left"),
          slot("สาธิต", 3, "", "slide-left", "slow-push"),
          slot("ราคา/โปร", 2.2, "", "zoom", "punch-in"),
          slot("ปิด ชี้ตะกร้า", 2, "", "slide-up"),
        ],
        texts: [
          tx(0, 0.1, 1.6, "ของมันต้องมีติดบ้าน", "title-pastel", "upper", "slide-down"),
          tx(1, 0.3, 2.3, "เบื่อไหม ... ทุกวัน", "caption-punchy", "bottom"),
          tx(3, 0.1, 2, "เหลือ ฿159", "price-tag", "middle", "bounce"),
          tx(4, 0.1, 1.8, "กดตะกร้าสีเหลือง", "cta-basket", "lower", "bounce"),
        ],
        sfx: [fx(0, 0.1, "swoosh-fast"), fx(3, 0.1, "bell-clear"), fx(4, 0.1, "ding-crisp")],
      },
      { author: { id: "cr_ton", name: "พี่ต้น ไลฟ์ขายของ", handle: "ton.live" }, price: 49, uses: 4510, saves: 1010, days: 15 },
    ),
    tpl(
      "meme",
      {
        title: "มีม POV",
        description: "แบนเนอร์ POV ค้างบนจอตลอดคลิป เล่าเรื่องขำ ๆ ที่คนดูอินตาม",
        category: "meme",
        tags: ["pov", "มีม", "ตลก"],
        aspectRatio: "9:16",
        mood: "ขำ กวน",
        music: "none",
        filterPreset: "vivid",
        slots: [
          slot("หน้านิ่ง ๆ ก่อนเกิดเรื่อง", 2),
          slot("เหตุการณ์", 2.6, "", "none", "punch-in"),
          slot("รีแอกชัน", 1.8, "", "flash", "shake"),
          slot("ตบมุก", 2.2, "", "none", "punch-in"),
        ],
        texts: [
          tx(0, 0, 8, "POV: เมื่อคุณ...", "title-tiktok", "top", "slide-down", ["POV"]),
          tx(2, 0.1, 1.6, "...", "keyword-pop", "middle", "letter-pop"),
        ],
        sfx: [fx(1, 0, "zoom-whoosh"), fx(2, 0, "shock-sting"), fx(3, 0.1, "bass-drop")],
      },
      { author: { id: "cr_ham", name: "หมูแฮม ทาสแมว", handle: "hamham.cat" }, uses: 8930, saves: 1520, days: 12 },
    ),
    tpl(
      "glitch",
      {
        title: "กลิตช์ เทค-เกมมิ่ง",
        description: "ทรานสิชันกระตุก แฟลช โทนเย็น เหมาะแกดเจ็ตและเกม",
        category: "review",
        tags: ["แกดเจ็ต", "เกม", "เทค"],
        aspectRatio: "9:16",
        mood: "ล้ำ เร็ว",
        music: "hype-trap",
        filterPreset: "cool",
        slots: [
          slot("ฮุก ยกของขึ้นมา", 1.4, "", "none", "shake"),
          slot("แกะกล่อง", 2.4, "", "whip"),
          slot("โชว์ฟีเจอร์", 2.8, "", "flash", "punch-in"),
          slot("ทดสอบจริง", 3, "", "whip"),
          slot("คำตัดสิน", 2.2, "", "flash", "punch-in"),
        ],
        texts: [
          tx(0, 0.1, 1.3, "ตัวนี้แรงจริงไหม", "title-tiktok", "upper", "pop", ["แรงจริง"]),
          tx(2, 0.3, 2.2, "ฟีเจอร์เด่น", "keyword-pop", "middle", "letter-pop"),
          tx(4, 0.2, 1.9, "คุ้ม", "verdict-yes", "middle", "bounce"),
        ],
        sfx: [fx(0, 0, "glitch-digital"), fx(1, 0, "whoosh-snap"), fx(2, 0, "glitch-digital"), fx(4, 0.2, "bass-drop")],
      },
      { author: { id: "cr_oat", name: "โอ๊ต รีวิวแกดเจ็ต", handle: "oat.techtalk" }, uses: 3970, saves: 540, days: 22 },
    ),
  ];
}

/* ---------------- creators & services ---------------- */
type Pk = [name: string, description: string, price: number, days: number, revisions: number, deliverables: string[], usage: string];
const pk = (tier: ServicePackage["tier"], p: Pk): ServicePackage => ({
  tier,
  name: p[0],
  description: p[1],
  price: p[2],
  days: p[3],
  revisions: p[4],
  deliverables: p[5],
  usageRights: p[6],
});

interface Seed {
  c: Omit<CreatorProfile, "demo" | "joinedAt" | "portfolio" | "status" | "avatar" | "tagline" | "styles" | "dealTypes" | "rateFrom" | "availability" | "audience"> & {
    joinedDays: number;
    portfolio: [string, Platform, number, string][];
  };
  s: { title: string; category: MarketCategory; platforms: Platform[]; cover: string; description: string; packages: [Pk, Pk, Pk?]; faq: [string, string][] }[];
}

const P = (platform: Platform, followers: number, avgViews: number) => ({ platform, followers, avgViews });

/** what Creator Hub adds to a profile, for the sample creators: [tagline, content styles, deal types] */
const HUB: Record<string, [string, ContentStyle[], DealType[]]> = {
  cr_mint: ["รีวิวสกินแคร์ที่ใช้จริงทุกวัน ผิวผสมเป็นสิวง่าย", ["honest", "beforeafter", "howto"], ["paid", "affiliate"]],
  cr_noi: ["ป้ายยาของใช้ในบ้านกับเครื่องสำอางราคาไม่แรง", ["funny", "honest", "live"], ["paid", "affiliate", "barter"]],
  cr_guy: ["พากินร้านเด็ดทั่วไทย รีวิวตรง จ่ายเองก็บอก", ["honest", "story", "daily"], ["paid", "barter"]],
  cr_faii: ["แต่งบ้านกับแต่งตัวโทนมินิมอล ภาพสวย ข้อความน้อย", ["aesthetic", "daily"], ["paid", "barter"]],
  cr_oat: ["ทดสอบแกดเจ็ตจริงจัง มีตัวเลขวัดผล", ["honest", "howto", "unbox"], ["paid", "affiliate"]],
  cr_puk: ["แม่ลูกสอง รีวิวของใช้เด็กที่ใช้จริงในบ้าน", ["daily", "honest", "story"], ["paid", "affiliate", "barter"]],
  cr_ham: ["แมวสามตัวในคอนโด คลิปตลกกับของใช้แมว", ["funny", "daily", "unbox"], ["paid", "affiliate", "barter"]],
  cr_beam: ["เที่ยวเหนือแบบไม่แพง ที่พัก คาเฟ่ วิวสวย", ["aesthetic", "story"], ["paid", "barter"]],
  cr_toey: ["ถ่ายคลิป UGC สำหรับยิงแอด ส่งไฟล์ต้นฉบับครบ", ["voiceover", "howto", "unbox"], ["paid", "retainer"]],
  cr_ton: ["ไลฟ์ขายของ TikTok และ Shopee มีทีมแอดมินตอบแชต", ["live", "funny"], ["paid", "affiliate", "retainer"]],
  cr_plai: ["ผิวแพ้ง่าย รีวิวช้า ๆ ใช้นาน บอกส่วนผสมที่ควรระวัง", ["honest", "howto", "beforeafter"], ["paid", "affiliate"]],
};

const SEEDS: Seed[] = [
  {
    c: {
      id: "cr_mint", handle: "mint.reviewdaily", name: "น้องมิ้นท์", city: "กรุงเทพฯ", categories: ["beauty"],
      bio: "รีวิวสกินแคร์กับเครื่องสำอางที่ใช้จริงทุกวัน ผิวผสมเป็นสิวง่าย เน้นเล่าตรง ๆ ว่าตัวไหนเหมาะกับใคร",
      platforms: [P("tiktok", 182000, 64000), P("lemon8", 41000, 9000)], rating: 4.9, reviewCount: 127, completedOrders: 214, repeatClients: 38,
      responseHours: 1, onTimePct: 98, verified: true, level: "pro", joinedDays: 420,
      portfolio: [["เซรั่มวิตซี 7 วัน", "tiktok", 412000, "/brand/tpl/full.jpg"], ["คุชชั่นกันน้ำ", "tiktok", 186000, "/brand/tpl/scrapbook.jpg"], ["ครีมกันแดดหน้าฉ่ำ", "lemon8", 22000, "/brand/home/after.jpg"]],
    },
    s: [
      {
        title: "รีวิวสกินแคร์ใช้จริง 7 วัน ลง TikTok พร้อมปักตะกร้า", category: "beauty", platforms: ["tiktok"], cover: "/brand/tpl/full.jpg",
        description: "ใช้สินค้าจริงอย่างน้อย 7 วันก่อนถ่าย เล่าผลตามจริงในสไตล์ช่อง ถ่ายและตัดต่อเอง ส่งร่างให้แบรนด์ตรวจก่อนลงทุกครั้ง",
        packages: [
          ["คลิปรีวิว 1 คลิป", "คลิป 30–60 วิ ลงช่อง TikTok", 3500, 7, 1, ["คลิป TikTok 1 คลิป", "แคปชันและแฮชแท็กแบรนด์", "ส่งร่างให้ตรวจก่อนลง"], "ไม่รวม"],
          ["คลิป + ปักตะกร้า", "เพิ่มตะกร้า TikTok Shop และสรุปผล 7 วัน", 5200, 7, 2, ["คลิป TikTok 1 คลิป", "ปักตะกร้า TikTok Shop", "สรุปยอดวิวและคลิกหลัง 7 วัน"], "30 วัน"],
          ["แคมเปญ 3 มุม", "3 คลิปคนละมุม ให้แบรนด์เลือกยิงแอด", 12900, 14, 3, ["คลิป 3 คลิป ต่างฮุก", "ไฟล์ไม่มีซับสำหรับยิงแอด", "สรุปผลรายคลิป"], "90 วัน"],
        ],
        faq: [["ต้องส่งของให้ก่อนไหม", "ต้องส่งของมาก่อนอย่างน้อย 7 วัน เพราะใช้จริงก่อนรีวิวทุกครั้ง"], ["แก้สคริปต์ได้ไหม", "ส่งร่างให้ตรวจก่อนลงเสมอ แก้ได้ตามจำนวนครั้งในแพ็กเกจ"]],
      },
    ],
  },
  {
    c: {
      id: "cr_noi", handle: "noi.paiyaa", name: "เจ๊หน่อย ป้ายยา", city: "นนทบุรี", categories: ["beauty", "home"],
      bio: "ป้ายยาของใช้ในบ้านกับเครื่องสำอางราคาไม่แรง พูดเร็ว ขำ ๆ ปิดการขายเก่ง",
      platforms: [P("tiktok", 96000, 38000), P("facebook", 30000, 6000)], rating: 4.8, reviewCount: 64, completedOrders: 102, repeatClients: 21,
      responseHours: 3, onTimePct: 95, verified: true, level: "rising", joinedDays: 260,
      portfolio: [["ไม้ถูพื้นหมุนได้", "tiktok", 251000, "/brand/tpl/paper.jpg"], ["ลิปทินท์ 3 เฉด", "tiktok", 98000, "/brand/tpl/punch.jpg"]],
    },
    s: [
      {
        title: "ป้ายยาของใช้ในบ้านสไตล์ขำ ๆ ปิดการขาย TikTok Shop", category: "home", platforms: ["tiktok", "facebook"], cover: "/brand/tpl/paper.jpg",
        description: "สคริปต์ปิดการขายแบบเป็นกันเอง ฮุกปัญหาใน 3 วิแรก ใส่ราคาและโปรชัด ๆ",
        packages: [
          ["คลิปเดียวจบ", "คลิปป้ายยา 30 วิ", 1800, 5, 1, ["คลิป TikTok 1 คลิป", "ปักตะกร้า"], "ไม่รวม"],
          ["คลิป + โพสต์เฟซบุ๊ก", "ลงทั้ง TikTok และเพจ", 2900, 5, 2, ["คลิป TikTok 1 คลิป", "โพสต์เพจ Facebook", "ปักตะกร้า"], "14 วัน"],
        ],
        faq: [["รับสินค้าหมวดไหนบ้าง", "ของใช้ในบ้าน ความสะอาด เครื่องสำอางทั่วไป ไม่รับอาหารเสริม"]],
      },
    ],
  },
  {
    c: {
      id: "cr_guy", handle: "guy.kin", name: "กาย กินทั่วไทย", city: "เชียงใหม่", categories: ["food", "travel"],
      bio: "พาไปกินร้านเด็ดทั่วไทย รีวิวตรง จ่ายเองก็บอก ได้ของฟรีก็บอก",
      platforms: [P("tiktok", 410000, 120000), P("youtube", 88000, 21000)], rating: 4.9, reviewCount: 203, completedOrders: 356, repeatClients: 71,
      responseHours: 2, onTimePct: 97, verified: true, level: "pro", joinedDays: 610,
      portfolio: [["ข้าวซอยร้านลับ", "tiktok", 1200000, "/brand/tpl/cinema.jpg"], ["ชาบูเปิดใหม่", "youtube", 64000, "/brand/tpl/minimal.jpg"]],
    },
    s: [
      {
        title: "รีวิวร้านอาหาร คาเฟ่ ถ่ายหน้าร้าน ลง TikTok และ YouTube Shorts", category: "food", platforms: ["tiktok", "youtube"], cover: "/brand/tpl/cinema.jpg",
        description: "ไปถ่ายที่ร้านจริง ช่วงเวลาที่ร้านสะดวก เล่าเมนูเด่น ราคา และบรรยากาศ ตัดต่อจังหวะกิน",
        packages: [
          ["คลิปรีวิวร้าน", "1 คลิป ลง TikTok", 8500, 7, 1, ["คลิป TikTok 45–75 วิ", "ปักหมุดสถานที่"], "ไม่รวม"],
          ["TikTok + Shorts", "ลงสองแพลตฟอร์ม", 12500, 7, 1, ["คลิป TikTok", "YouTube Shorts", "ปักหมุดสถานที่"], "30 วัน"],
          ["แพ็กเปิดร้านใหม่", "2 คลิป ก่อนเปิดและวันเปิด", 21000, 14, 2, ["คลิป 2 คลิป", "สตอรี่วันเปิดร้าน", "สรุปผล"], "60 วัน"],
        ],
        faq: [["ต่างจังหวัดได้ไหม", "ได้ คิดค่าเดินทางเพิ่มตามระยะ คุยกันก่อนสั่งได้"]],
      },
    ],
  },
  {
    c: {
      id: "cr_faii", handle: "faii.minimal", name: "ฝ้าย มินิมอล", city: "กรุงเทพฯ", categories: ["fashion", "home"],
      bio: "แต่งบ้านกับแต่งตัวโทนมินิมอล ภาพสวย ข้อความน้อย เน้น Lemon8 กับ IG",
      platforms: [P("lemon8", 58000, 12000), P("instagram", 22000, 5000)], rating: 4.8, reviewCount: 41, completedOrders: 67, repeatClients: 12,
      responseHours: 5, onTimePct: 96, verified: true, level: "rising", joinedDays: 190,
      portfolio: [["มุมทำงานในห้องเล็ก", "lemon8", 34000, "/brand/tpl/minimal.jpg"], ["ลุคไปคาเฟ่", "instagram", 18000, "/brand/clipfx/fl-warm.jpg"]],
    },
    s: [
      {
        title: "โพสต์ Lemon8 ภาพสวยโทนมินิมอล พร้อมคลิปสั้น 3:4", category: "fashion", platforms: ["lemon8", "instagram"], cover: "/brand/tpl/minimal.jpg",
        description: "ถ่ายภาพนิ่ง 6–8 ภาพ จัดคอลลาจ เขียนแคปชันเล่าเรื่อง และคลิปสั้น 3:4 หนึ่งคลิป",
        packages: [
          ["โพสต์ภาพ", "6 ภาพ + แคปชัน", 2200, 6, 1, ["โพสต์ Lemon8 6 ภาพ", "แคปชันและแท็ก"], "ไม่รวม"],
          ["ภาพ + คลิป", "เพิ่มคลิปสั้น 3:4", 3600, 7, 2, ["โพสต์ Lemon8 6 ภาพ", "คลิปสั้น 3:4", "ลง IG Story"], "30 วัน"],
        ],
        faq: [],
      },
    ],
  },
  {
    c: {
      id: "cr_oat", handle: "oat.techtalk", name: "โอ๊ต รีวิวแกดเจ็ต", city: "ขอนแก่น", categories: ["tech"],
      bio: "ทดสอบแกดเจ็ตจริงจัง มีตัวเลขวัดผล ไม่อวยถ้าไม่ดี",
      platforms: [P("youtube", 230000, 45000), P("tiktok", 150000, 52000)], rating: 4.7, reviewCount: 88, completedOrders: 131, repeatClients: 26,
      responseHours: 6, onTimePct: 93, verified: true, level: "pro", joinedDays: 540,
      portfolio: [["หูฟังตัดเสียง 5 รุ่น", "youtube", 310000, "/brand/tpl/glitch.jpg"], ["พาวเวอร์แบงก์จิ๋ว", "tiktok", 140000, "/brand/clipfx/fl-cool.jpg"]],
    },
    s: [
      {
        title: "รีวิวแกดเจ็ตพร้อมทดสอบจริง TikTok หรือ YouTube", category: "tech", platforms: ["youtube", "tiktok"], cover: "/brand/tpl/glitch.jpg",
        description: "ทดสอบตามการใช้งานจริง มีผลวัดที่ตรวจสอบได้ แบรนด์ตรวจข้อมูลสเปกก่อนลง",
        packages: [
          ["TikTok สั้น", "คลิป 60 วิ", 6500, 7, 1, ["คลิป TikTok 1 คลิป"], "ไม่รวม"],
          ["YouTube รีวิวเต็ม", "คลิป 8–12 นาที", 18000, 14, 2, ["คลิป YouTube", "ลิงก์ในคำอธิบาย", "ปักคอมเมนต์"], "30 วัน"],
          ["ครบชุด", "YouTube + TikTok 2 คลิป", 26000, 14, 2, ["คลิป YouTube", "TikTok 2 คลิป", "สรุปผล"], "60 วัน"],
        ],
        faq: [["คืนของไหม", "ส่งคืนได้หลังลงคลิป หรือให้ไว้ทำคอนเทนต์ต่อเนื่องตามตกลง"]],
      },
    ],
  },
  {
    c: {
      id: "cr_puk", handle: "mae.puk", name: "แม่ปุ๊ก ลูกสอง", city: "ชลบุรี", categories: ["mom", "home"],
      bio: "แม่ลูกสอง รีวิวของใช้เด็กที่ใช้จริงในบ้าน กลุ่มคนดูเป็นคุณแม่ 25–40",
      platforms: [P("facebook", 120000, 25000), P("tiktok", 64000, 21000)], rating: 4.9, reviewCount: 72, completedOrders: 118, repeatClients: 33,
      responseHours: 4, onTimePct: 99, verified: true, level: "pro", joinedDays: 480,
      portfolio: [["ผ้าอ้อมแบบกางเกง", "facebook", 88000, "/brand/home/before.jpg"], ["ขวดนมกันโคลิก", "tiktok", 61000, "/brand/clipfx/fl-none.jpg"]],
    },
    s: [
      {
        title: "รีวิวของใช้เด็กโดยคุณแม่ตัวจริง ลงเพจและ TikTok", category: "mom", platforms: ["facebook", "tiktok"], cover: "/brand/home/before.jpg",
        description: "ใช้กับลูกจริงก่อนรีวิว เล่าข้อดีข้อสังเกตแบบแม่คุยกับแม่",
        packages: [
          ["โพสต์เพจ", "โพสต์ภาพ + คลิปสั้น", 3000, 7, 1, ["โพสต์ Facebook", "คลิปสั้น 1 คลิป"], "ไม่รวม"],
          ["เพจ + TikTok", "ลงสองช่องทาง", 4800, 7, 2, ["โพสต์ Facebook", "คลิป TikTok", "ปักตะกร้า"], "30 วัน"],
        ],
        faq: [],
      },
    ],
  },
  {
    c: {
      id: "cr_ham", handle: "hamham.cat", name: "หมูแฮม ทาสแมว", city: "กรุงเทพฯ", categories: ["pet"],
      bio: "แมวสามตัวในคอนโด ทำคลิปตลกกับรีวิวของใช้แมว",
      platforms: [P("tiktok", 305000, 96000)], rating: 4.8, reviewCount: 95, completedOrders: 160, repeatClients: 40,
      responseHours: 2, onTimePct: 96, verified: true, level: "pro", joinedDays: 360,
      portfolio: [["ทรายแมวเต้าหู้", "tiktok", 520000, "/brand/tpl/meme.jpg"], ["ของเล่นขนนก", "tiktok", 230000, "/brand/clipfx/fl-pop.jpg"]],
    },
    s: [
      {
        title: "คลิปตลกกับแมว สอดแทรกสินค้าแบบไม่ขายจ๋า", category: "pet", platforms: ["tiktok"], cover: "/brand/tpl/meme.jpg",
        description: "เขียนมุกให้สินค้าเป็นส่วนหนึ่งของเรื่อง คนดูจำแบรนด์ได้โดยไม่รู้สึกว่าโดนขาย",
        packages: [
          ["คลิปมุก 1 คลิป", "คลิป 20–40 วิ", 5500, 7, 1, ["คลิป TikTok 1 คลิป", "แท็กแบรนด์"], "ไม่รวม"],
          ["มุก + รีวิว", "คลิปมุก + คลิปรีวิวตรง", 9000, 10, 2, ["คลิปมุก", "คลิปรีวิว", "ปักตะกร้า"], "30 วัน"],
        ],
        faq: [],
      },
    ],
  },
  {
    c: {
      id: "cr_beam", handle: "beam.travels", name: "บีม เที่ยวไหนดี", city: "เชียงราย", categories: ["travel", "food"],
      bio: "เที่ยวเหนือแบบไม่แพง ที่พัก คาเฟ่ วิวสวย ถ่ายโทนหนัง",
      platforms: [P("tiktok", 88000, 30000), P("youtube", 35000, 9000)], rating: 4.8, reviewCount: 39, completedOrders: 58, repeatClients: 9,
      responseHours: 8, onTimePct: 94, verified: false, level: "rising", joinedDays: 150,
      portfolio: [["โฮมสเตย์กลางดอย", "tiktok", 190000, "/brand/tpl/cinema.jpg"], ["คาเฟ่ริมน้ำ", "youtube", 22000, "/brand/clipfx/fl-vintage.jpg"]],
    },
    s: [
      {
        title: "รีวิวที่พักและคาเฟ่ภาคเหนือ โทนภาพยนตร์", category: "travel", platforms: ["tiktok", "youtube"], cover: "/brand/clipfx/fl-vintage.jpg",
        description: "พักจริง 1 คืน ถ่ายทั้งกลางวันและกลางคืน ตัดโทนหนัง",
        packages: [
          ["คลิปเดียว", "TikTok 60 วิ", 4500, 7, 1, ["คลิป TikTok 1 คลิป"], "ไม่รวม"],
          ["คลิป + ภาพนิ่ง", "เพิ่มภาพนิ่ง 10 ภาพ", 7500, 10, 2, ["คลิป TikTok", "ภาพนิ่ง 10 ภาพ ใช้ในเพจได้"], "90 วัน"],
        ],
        faq: [],
      },
    ],
  },
  {
    c: {
      id: "cr_toey", handle: "baitoey.ugc", name: "ใบเตย UGC", city: "กรุงเทพฯ", categories: ["ugc", "beauty"],
      bio: "ถ่ายคลิป UGC สำหรับยิงแอด ไม่ลงช่องตัวเอง ส่งไฟล์ต้นฉบับครบ",
      platforms: [P("tiktok", 9800, 4200)], rating: 5, reviewCount: 12, completedOrders: 19, repeatClients: 6,
      responseHours: 1, onTimePct: 100, verified: true, level: "new", joinedDays: 70,
      portfolio: [["UGC ครีมกันแดด", "tiktok", 0, "/brand/clipfx/bg-cut-room.jpg"], ["UGC เซรั่ม", "tiktok", 0, "/brand/home/after.jpg"]],
    },
    s: [
      {
        title: "คลิป UGC สำหรับยิงแอด ไม่ลงช่อง ส่งไฟล์ต้นฉบับ", category: "ugc", platforms: ["tiktok", "instagram"], cover: "/brand/clipfx/bg-cut-room.jpg",
        description: "ถ่ายแนวตั้ง 9:16 แสงธรรมชาติ ส่งไฟล์ดิบและไฟล์ตัดต่อพร้อมซับ ใช้ยิงแอดได้",
        packages: [
          ["3 คลิป", "3 ฮุกต่างกัน", 2400, 5, 1, ["คลิป 3 คลิป 15–30 วิ", "ไฟล์ดิบ", "ไฟล์มีซับ"], "6 เดือน"],
          ["6 คลิป", "6 ฮุก ทดสอบแอด", 4200, 7, 2, ["คลิป 6 คลิป", "ไฟล์ดิบ", "ไฟล์มีซับ"], "6 เดือน"],
          ["10 คลิป", "ชุดใหญ่", 6500, 10, 2, ["คลิป 10 คลิป", "ไฟล์ดิบ", "ไฟล์มีซับ"], "12 เดือน"],
        ],
        faq: [["ต้องเห็นหน้าไหม", "มีทั้งแบบเห็นหน้าและแบบมือถือสินค้า เลือกได้"]],
      },
    ],
  },
  {
    c: {
      id: "cr_ton", handle: "ton.live", name: "พี่ต้น ไลฟ์ขายของ", city: "กรุงเทพฯ", categories: ["live", "home"],
      bio: "ไลฟ์ขายของ TikTok และ Shopee มีทีมแอดมินตอบแชต",
      platforms: [P("tiktok", 220000, 40000), P("shopee", 40000, 8000)], rating: 4.6, reviewCount: 57, completedOrders: 94, repeatClients: 30,
      responseHours: 2, onTimePct: 92, verified: true, level: "pro", joinedDays: 300,
      portfolio: [["ไลฟ์หม้อทอดไร้น้ำมัน", "tiktok", 54000, "/brand/tpl/paper.jpg"]],
    },
    s: [
      {
        title: "ไลฟ์ขายของ TikTok หรือ Shopee พร้อมแอดมินตอบแชต", category: "live", platforms: ["tiktok", "shopee"], cover: "/brand/tpl/paper.jpg",
        description: "ไลฟ์ตามสคริปต์ที่ตกลงกัน มีแอดมินตอบแชตและปักตะกร้าระหว่างไลฟ์",
        packages: [
          ["ไลฟ์ 1 ชั่วโมง", "ไลฟ์ 1 รอบ", 5000, 3, 0, ["ไลฟ์ 60 นาที", "แอดมิน 1 คน"], "ไม่รวม"],
          ["ไลฟ์ 2 ชั่วโมง", "ไลฟ์ยาว ช่วงพีค", 9000, 3, 0, ["ไลฟ์ 120 นาที", "แอดมิน 2 คน", "สรุปยอดขาย"], "ไม่รวม"],
        ],
        faq: [["คิดค่าคอมไหม", "คิดค่าไลฟ์คงที่ ค่าคอมแยกตามที่ตกลงในตะกร้า"]],
      },
    ],
  },
  {
    c: {
      id: "cr_plai", handle: "plai.skin", name: "ปลาย สกินแคร์จริงใจ", city: "สงขลา", categories: ["beauty", "health"],
      bio: "ผิวแพ้ง่าย รีวิวช้า ๆ ใช้นาน บอกส่วนผสมที่ควรระวัง",
      platforms: [P("tiktok", 33000, 11000), P("lemon8", 18000, 4000)], rating: 4.9, reviewCount: 18, completedOrders: 24, repeatClients: 5,
      responseHours: 3, onTimePct: 100, verified: false, level: "new", joinedDays: 95,
      portfolio: [["โทนเนอร์ผิวแพ้ง่าย", "tiktok", 47000, "/brand/clipfx/fl-none.jpg"]],
    },
    s: [
      {
        title: "รีวิวสกินแคร์ผิวแพ้ง่าย ใช้ 14 วัน", category: "beauty", platforms: ["tiktok", "lemon8"], cover: "/brand/clipfx/fl-none.jpg",
        description: "ใช้ต่อเนื่อง 14 วัน บันทึกผลทุกสัปดาห์ เหมาะแบรนด์ที่อยากสื่อสารเรื่องความอ่อนโยน",
        packages: [
          ["TikTok 1 คลิป", "สรุปผล 14 วัน", 1500, 16, 1, ["คลิป TikTok 1 คลิป"], "ไม่รวม"],
          ["TikTok + Lemon8", "คลิปและโพสต์ภาพ", 2400, 16, 2, ["คลิป TikTok", "โพสต์ Lemon8"], "30 วัน"],
        ],
        faq: [],
      },
    ],
  },
];

const REVIEW_TEXTS = [
  "ส่งร่างตรงเวลา แก้ตามคอมเมนต์ครบ คลิปได้ยอดเกินที่คาด",
  "เล่าสินค้าเป็นธรรมชาติมาก คอมเมนต์ถามซื้อเยอะ",
  "ตอบแชตไว ทำงานง่าย จะจ้างอีกแน่นอน",
  "ภาพสวย เสียงชัด ใช้ไฟล์ต่อยิงแอดได้เลย",
  "ปรับสคริปต์ให้เข้ากับช่องตัวเองได้ดี ไม่ดูเป็นโฆษณา",
];
const BUYERS = ["Glow Lab", "บ้านสะอาด", "แบรนด์สกินแคร์ (ไม่ระบุชื่อ)", "ร้าน Mellow Cafe", "Kiddo Shop"];

/* ---------------- jobs ---------------- */
function jobs(): JobPost[] {
  const j = (
    id: string,
    brandName: string,
    title: string,
    body: string,
    category: MarketCategory,
    platforms: Platform[],
    budgetMin: number,
    budgetMax: number,
    deliverables: string[],
    followerMin: number,
    dueIn: number,
    postedDays: number,
  ): JobPost => ({
    id: `job_${id}`,
    ownerId: `usr_brand_${id}`,
    brandName,
    title,
    body,
    category,
    platforms,
    budgetMin,
    budgetMax,
    deliverables,
    followerMin,
    due: ahead(dueIn),
    dealType: "paid",
    creatorsWanted: 1,
    usageRights: "",
    sendsProduct: true,
    status: "open",
    proposalCount: 0,
    createdAt: ago(postedDays),
  });
  return [
    j("serum", "Glow Lab", "ฉันหาครีเอเตอร์รีวิวเซรั่มวิตามินซี ลง TikTok 5 คน",
      "เซรั่มวิตซีเนื้อบางเบา กลุ่มเป้าหมายผู้หญิง 20–30 ผิวหมองคล้ำ ใช้จริง 7 วันขึ้นไป ห้ามเคลมว่ารักษาฝ้า ส่งของให้ภายใน 2 วันหลังตกลง",
      "beauty", ["tiktok"], 2000, 4000, ["คลิป 30–60 วิ", "ปักตะกร้า TikTok Shop", "ส่งร่างให้ตรวจก่อนลง"], 10000, 20, 1),
    j("shabu", "ชาบูอิ่มดี", "ฉันหาสายกินรีวิวร้านชาบูเปิดใหม่ย่านอารีย์",
      "ร้านเปิดใหม่ เน้นน้ำซุปสูตรเฉพาะ อยากได้คลิปบรรยากาศช่วงเย็น ทานฟรี 2 ท่าน", "food", ["tiktok", "instagram"], 3500, 6000,
      ["คลิป TikTok 1 คลิป", "IG Story 1 ชุด", "ปักหมุดร้าน"], 30000, 14, 2),
    j("diaper", "Kiddo Shop", "ฉันหาคุณแม่รีวิวผ้าอ้อมแบบกางเกงไซซ์ L",
      "ต้องมีลูกอายุ 1–2 ปี ใช้จริงอย่างน้อย 5 วัน เล่าเรื่องการซึมซับและการใส่ตอนกลางคืน", "mom", ["facebook", "tiktok"], 1500, 3000,
      ["โพสต์ Facebook หรือคลิป TikTok 1 ชิ้น"], 5000, 25, 3),
    j("ugc", "Sunny Skin", "ฉันหา UGC ถ่ายคลิปกันแดด 10 คลิป ไม่ต้องลงช่อง",
      "ใช้ยิงแอด TikTok ต้องการ 10 ฮุกต่างกัน ถ่ายกลางแจ้ง แสงธรรมชาติ ส่งไฟล์ดิบด้วย", "ugc", ["tiktok"], 6000, 9000,
      ["คลิป 10 คลิป 15–30 วิ", "ไฟล์ดิบ", "สิทธิ์ใช้ยิงแอด 6 เดือน"], 0, 18, 1),
    j("live", "Lumi Cosmetics", "ฉันหาคนไลฟ์ขายเครื่องสำอาง 2 ชั่วโมง วันเงินเดือนออก",
      "ไลฟ์วันที่ 25 ช่วง 19.00–21.00 มีสคริปต์และโปรให้ ต้องมีประสบการณ์ไลฟ์ขายของ", "live", ["tiktok"], 5000, 9000,
      ["ไลฟ์ 2 ชั่วโมง", "ปักตะกร้าระหว่างไลฟ์"], 50000, 16, 4),
    j("homecafe", "Slow Bar", "ฉันหาสาย Lemon8 รีวิวโฮมคาเฟ่ภาพสวย",
      "อุปกรณ์ดริปกาแฟชุดเริ่มต้น อยากได้ภาพมุมบ้านที่ดูอบอุ่น โทนสีอุ่น", "home", ["lemon8"], 1500, 2500,
      ["โพสต์ Lemon8 6–8 ภาพ"], 5000, 21, 5),
    j("earbuds", "Pulse Audio", "ฉันหาเทครีวิวหูฟังไร้สาย งบ 6,000",
      "หูฟังตัดเสียงรบกวนรุ่นใหม่ อยากได้การทดสอบจริงในรถไฟฟ้า เทียบกับรุ่นก่อน", "tech", ["youtube", "tiktok"], 6000, 6000,
      ["คลิป 1 คลิป", "ลิงก์สินค้าในคำอธิบาย"], 20000, 30, 6),
    j("catlitter", "Paws Club", "ฉันหาทาสแมวรีวิวทรายแมวเต้าหู้",
      "ทรายเต้าหู้ ฝุ่นน้อย จับตัวไว ขอคลิปที่มีแมวจริงใช้จริง", "pet", ["tiktok"], 2000, 3500,
      ["คลิป TikTok 1 คลิป", "ปักตะกร้า"], 10000, 19, 2),
  ];
}

export function seed() {
  const creators: CreatorProfile[] = [];
  const services: Service[] = [];
  const reviews: Review[] = [];
  SEEDS.forEach(({ c, s }, ci) => {
    const { joinedDays, portfolio, ...rest } = c;
    const [tagline, styles, dealTypes] = HUB[c.id] ?? ["", [], ["paid"]];
    creators.push({
      ...rest,
      joinedAt: ago(joinedDays),
      portfolio: portfolio.map(([title, platform, views, thumb]) => ({ title, platform, views, thumb })),
      demo: true,
      status: "published",
      tagline,
      styles,
      dealTypes,
      rateFrom: Math.min(...s.flatMap((sv) => sv.packages.filter((p): p is Pk => !!p).map((p) => p[2]))),
      availability: "open",
      audience: {},
    });
    s.forEach((sv, si) => {
      const id = `svc_${c.id.slice(3)}_${si + 1}`;
      const tiers: ServicePackage["tier"][] = ["basic", "standard", "premium"];
      services.push({
        id,
        creatorId: c.id,
        title: sv.title,
        category: sv.category,
        platforms: sv.platforms,
        cover: sv.cover,
        description: sv.description,
        packages: sv.packages.filter((p): p is Pk => !!p).map((p, i) => pk(tiers[i], p)),
        faq: sv.faq.map(([q, a]) => ({ q, a })),
        rating: c.rating,
        reviewCount: Math.min(c.reviewCount, 3),
        orders: Math.round(c.completedOrders * 0.8),
        createdAt: ago(Math.max(10, joinedDays - 20)),
        status: "published",
      });
      for (let r = 0; r < 3; r++) {
        const k = (ci + r) % REVIEW_TEXTS.length;
        const rating = r === 2 && c.rating < 4.8 ? 4 : 5;
        reviews.push({
          id: `rev_${c.id.slice(3)}_${r}`,
          orderId: `ord_seed_${c.id.slice(3)}_${r}`,
          serviceId: id,
          creatorId: c.id,
          buyerName: BUYERS[(ci + r * 2) % BUYERS.length],
          rating,
          scores: { response: 5, service: rating, skill: 5, value: rating === 5 ? 5 : 4 },
          text: REVIEW_TEXTS[k],
          at: ago(4 + r * 9 + ci),
        });
      }
    });
  });

  const jobList = jobs();
  const proposals: Proposal[] = [
    { id: "prp_seed_1", jobId: "job_serum", creatorId: "cr_plai", message: "ผิวแพ้ง่ายใช้วิตซีได้ไหม เป็นมุมที่คนดูช่องถามบ่อย ขอใช้ 14 วันแล้วเล่าผลตรง ๆ ค่ะ", price: 2400, days: 16, status: "sent", createdAt: ago(0.5) },
    { id: "prp_seed_2", jobId: "job_serum", creatorId: "cr_mint", message: "มีกลุ่มคนดูผิวหมองตรงกลุ่มเป้าหมาย ทำคลิปก่อน-หลังพร้อมปักตะกร้าได้ค่ะ", price: 4000, days: 7, status: "sent", createdAt: ago(0.3) },
    { id: "prp_seed_3", jobId: "job_shabu", creatorId: "cr_guy", message: "ไปถ่ายช่วงหกโมงเย็นได้ครับ เน้นน้ำซุปกับจังหวะคีบ", price: 6000, days: 7, status: "sent", createdAt: ago(1) },
  ];
  for (const p of proposals) {
    const job = jobList.find((x) => x.id === p.jobId);
    if (job) job.proposalCount++;
  }

  const users: User[] = [
    { id: "usr_edity", name: "ทีม Edity", email: "team@edity.local", role: "brand", createdAt: ago(700), demo: true, emailVerified: false, status: "standard", credits: 0, plan: "free" },
  ];

  return {
    users,
    sessions: [],
    memory: {},
    templates: templates(),
    savedTemplates: [],
    purchases: [],
    creators,
    services,
    reviews,
    jobs: jobList,
    proposals,
    orders: [],
  };
}

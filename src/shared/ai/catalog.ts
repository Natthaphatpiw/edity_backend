/**
 * The "toolbox manual" the planner (LLM2) and reviewer (LLM3) read.
 * Generated from the same presets/library the editor uses, so the AI can only
 * pick things that actually exist.
 */
import { ANIMATION_LABELS, EFFECT_LABELS, FILTER_PRESETS, FRAME_LABELS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { OVERLAY_LAYOUTS } from "./contracts";
import { FONT_META } from "../editor/font-meta";
import { SPEED_PRESETS } from "../editor/speed";
import { VOICES } from "../editor/voices";
import { MUSIC_LIBRARY, sfxCatalogPromptJson } from "../library/catalog";

/**
 * Named positions → y (fraction of the frame height), set for the strictest common case: a TikTok Shop
 * clip with the basket pinned. "top" sits below the status bar and the top-left floating widget, "lower"
 * lands on the chest (at 62% notes sat on the neck and whatever was worn around it), and "bottom" is the
 * last line above the basket and caption block.
 */
export const POSITIONS = {
  top: 0.17,
  upper: 0.26,
  center: 0.5,
  lower: 0.67,
  bottom: 0.7,
} as const;

/** where spoken captions sit (55–68% down the frame) */
export const CAPTION_Y = 0.64;

/** caption height for a safe area: 64% down (55–64% is where every platform leaves room), higher when the bottom is covered more */
export const captionYFor = (a: { bottom: number }) => Math.min(CAPTION_Y, 1 - a.bottom - 0.06);

/** what a vertical clip is shown with: a plain post, a post with a product basket pinned, or an ad */
export type SafeSurface = "organic" | "shop" | "ads";

/**
 * The parts of a full-screen 9:16 frame the app draws its own buttons, names and captions over,
 * as fractions of the frame (1080×1920). Nothing that has to be read goes there.
 */
export interface SafeArea {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** the right-hand button column starts this far down; above it the right edge is free */
  rightFrom: number;
  /** a floating widget on the left edge near the top (free gift, LIVE) */
  corner?: { x1: number; y1: number };
}

/*
 * Sources (checked 2026-12-15, fractions of 1080×1920):
 * - TikTok organic: no official number; measured on a TikTok Seller University phone screenshot
 *   (top ~110–150 px, bottom ~290–420 px incl. the "Search" bar, right column ~144 px). A floating
 *   widget (free gift, LIVE) sits on the left edge, x 12–65, y 234–459.
 * - TikTok in-feed ad template: top 240, bottom 660, left 120, right 120 (180 below y 840).
 * - TikTok Shop anchor on organic posts: the anchor sits above the name and caption, about 450–520 px.
 * - Instagram / Facebook Reels ads (Meta ads guide): top 14%, bottom 35%, sides 6%.
 * - YouTube Shorts ads (Google overlay): top 288, bottom 672, left 48, right 192.
 * Organic Reels and Shorts have no official numbers; they follow the same layout with less at the bottom.
 */
const TIKTOK = { top: 0.073, left: 0.06, right: 0.133, rightFrom: 0.36, corner: { x1: 0.09, y1: 0.24 } };
const REELS = { top: 0.11, left: 0.06, right: 0.13, rightFrom: 0.45 };
const META_ADS = { top: 0.14, bottom: 0.35, left: 0.06, right: 0.06, rightFrom: 0 };
const SHORTS = { top: 0.1, left: 0.045, right: 0.178, rightFrom: 0.4 };

/** measured margins per platform and surface; platforms that show the clip in a feed card need only a small edge */
export const SAFE_AREAS: Record<CreativePlatform, Record<SafeSurface, SafeArea>> = {
  tiktok: {
    organic: { ...TIKTOK, bottom: 0.2 },
    shop: { ...TIKTOK, bottom: 0.27 },
    ads: { top: 0.125, bottom: 0.344, left: 0.111, right: 0.167, rightFrom: 0.4375 },
  },
  reels: {
    organic: { ...REELS, bottom: 0.24 },
    shop: { ...REELS, bottom: 0.28 },
    ads: META_ADS,
  },
  facebook: {
    organic: { ...REELS, bottom: 0.25 },
    shop: { ...REELS, bottom: 0.28 },
    ads: META_ADS,
  },
  shorts: {
    organic: { ...SHORTS, bottom: 0.25 },
    shop: { ...SHORTS, bottom: 0.29 },
    ads: { ...SHORTS, top: 0.15, bottom: 0.35, rightFrom: 0 },
  },
  shopee: {
    organic: { ...TIKTOK, bottom: 0.25 },
    shop: { ...TIKTOK, bottom: 0.29 },
    ads: { ...TIKTOK, bottom: 0.34 },
  },
  lemon8: {
    organic: { top: 0.05, left: 0.05, right: 0.05, rightFrom: 0, bottom: 0.06 },
    shop: { top: 0.05, left: 0.05, right: 0.05, rightFrom: 0, bottom: 0.06 },
    ads: { top: 0.05, left: 0.05, right: 0.05, rightFrom: 0, bottom: 0.06 },
  },
};

/** a frame that is not full-screen vertical is shown inside a feed card, where only the edge needs room */
const CARD: SafeArea = { top: 0.05, bottom: 0.05, left: 0.05, right: 0.05, rightFrom: 0 };

export type CreativePlatform = "tiktok" | "lemon8" | "reels" | "shorts" | "facebook" | "shopee";

/** the area to keep clear for this platform, surface and frame shape */
export function safeAreaFor(platform?: string, surface: SafeSurface = "shop", aspect = "9:16"): SafeArea {
  if (aspect !== "9:16") return CARD;
  const table = SAFE_AREAS[(platform as CreativePlatform) in SAFE_AREAS ? (platform as CreativePlatform) : "tiktok"];
  return table[surface] ?? table.shop;
}

/** the surface a brief implies: TikTok Shop affiliates almost always pin the basket */
export function surfaceFor(b?: { platform?: string; contentType?: string; overlays?: { showPrice?: boolean; cta?: string }; compliance?: { disclosure?: boolean } } | null): SafeSurface {
  if (!b) return "shop";
  const cta = b.overlays?.cta ?? "";
  if (b.contentType === "vlog" || b.contentType === "tutorial") return b.overlays?.showPrice || /ตะกร้า|basket|ลิงก์/.test(cta) ? "shop" : "organic";
  return "shop";
}

/** the box text and pictures may use, in frame fractions, with a little air inside the margins */
export function safeBox(a: SafeArea, air = 0.015) {
  return {
    xMin: a.left + air,
    xMax: 1 - a.right - air,
    /** the right limit above the button column */
    xMaxUpper: 1 - Math.min(a.right, 0.05) - air,
    rightFrom: a.rightFrom,
    yMin: a.top + air,
    yMax: 1 - a.bottom - air,
    corner: a.corner,
  };
}

/** the old single box, kept for callers that place without a platform (TikTok Shop) */
export const SAFE_ZONE = (() => {
  const b = safeBox(safeAreaFor("tiktok", "shop"));
  return { yMin: b.yMin, yMax: b.yMax, xMin: b.xMin, xMax: b.xMax };
})();

/** the safe-zone rule as the planner and reviewer read it */
export function safeZonePrompt(platform?: string, surface: SafeSurface = "shop", aspect = "9:16"): string {
  const a = safeAreaFor(platform, surface, aspect);
  const pct = (n: number) => Math.round(n * 100);
  if (aspect !== "9:16") return `เฟรม ${aspect} แสดงในการ์ดฟีด เว้นขอบทุกด้าน ${pct(a.top)}% ก็พอ`;
  return [
    `เซฟโซน ${platform ?? "tiktok"} (${surface === "shop" ? "มีตะกร้าสินค้า" : surface === "ads" ? "โฆษณา" : "โพสต์ปกติ"}) บนเฟรม 9:16:`,
    `ห้ามวางข้อความหรือรูปที่ต้องอ่านใน ${pct(a.top)}% บนสุด, ${pct(a.bottom)}% ล่างสุด (y ต้องไม่เกิน ${100 - pct(a.bottom) - 2}), ${pct(a.left)}% ซ้าย`,
    a.rightFrom ? `และ ${pct(a.right)}% ขวาตั้งแต่ y ${pct(a.rightFrom)} ลงไป (แถบปุ่มหัวใจ คอมเมนต์ แชร์)` : `และ ${pct(a.right)}% ขวา`,
    a.corner ? `ขอบซ้ายบนถึง y ${pct(a.corner.y1)} มีปุ่มลอยของแอป (ของแถม LIVE) อย่าวางป้ายชิดซ้ายบน ใช้มุมขวาบนแทน` : "",
    `ซับวางที่ y ${pct(captionYFor(a))} (ช่วง 55–68% ที่คนอ่าน ถ้าล่างโดนบังมากให้สูงขึ้น) ข้อความกว้างไม่เกิน 65–72% ของจอ 1–2 บรรทัด`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function toolCatalog(): string {
  const lines: string[] = [];
  lines.push(`# ชุดเครื่องมือตัดต่อระดับมืออาชีพ (ใช้ได้เฉพาะค่าที่มีในรายการนี้)

## 1) segments — ตัดต่อจังหวะคลิปบนแทร็กหลัก (Voice-First, ห้ามตัดจนหุ่นยนต์!)
- ระบุช่วงที่ "เก็บไว้" เป็นวินาทีของไฟล์ต้นฉบับ {assetId, from, to} เรียงตามลำดับที่จะเล่น
- เปิดด้วยช็อตเด่นได้: ใส่ช่วงสั้น 1.2–3 วิจากตรงกลางหรือท้ายคลิปเป็น segment แรก แล้วตามด้วยเนื้อเรื่องปกติที่ยังมีช่วงเดิมอยู่ครบ (ช่วงเดียวกันเล่นได้สองครั้งเฉพาะกรณีนี้)
- ช่วงที่ไม่ได้ระบุ = ถูกตัดออก (ตัดเฉพาะเดดแอร์ยาว คำเติม เอ่อ/อ่า หรือเทคพูดผิด ตาม pacingTightnessPct)
- **กฎเหล็กห้ามฝ่าฝืน:**
  * ห้ามตัดกลางประโยคหรือตัดหางคำขาดเด็ดขาด! ขอบ from/to ต้องอยู่นอกขอบประโยคใน transcript เผื่อลมหายใจ 0.07–0.14 วิ
  * ถ้า targetDurationSec = 0 **ห้ามตัดประโยคเนื้อหาสำคัญทิ้ง** และ**เก็บเสียงหัวเราะ เสียงเปิดฝา/ฉีดสเปรย์/ASMR และจังหวะโชว์ของไว้เสมอ**
  * ถ้า pacingTightnessPct ≤ 10 (ปล่อยไหลธรรมชาติ): เก็บต่อเนื่อง 1 ช่วงยาว ไม่ตัดช่วงเงียบกลางคลิป!
- speed: 1.00 เป็นมาตรฐานของ KOL ไทย (ใช้ 1.03–1.05 เฉพาะเมื่อ pacingTightnessPct ≥ 75; ห้ามเกิน 1.06)
- transition (ต้นช่วง ภาพท้ายช่วงก่อนหน้าจะผสมกับต้นช่วงนี้ ความยาวคลิปไม่เปลี่ยน): ${Object.entries(TRANSITION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")}
  * 95% ของรอยตัดในคลิป KOL ไทยใช้ "none" ตัดตรงคม ๆ ใส่ทรานสิชันเฉพาะรอยต่อที่มีเหตุผล ห้ามใส่ติดกันสองรอยต่อ ห้ามใส่กลางประโยคเดียวกัน และทั้งคลิปใช้ไม่เกิน 2 แบบ
  * เลือกตามเหตุผลของรอยต่อ: เปลี่ยนหมวด เวลา หรือสถานที่ → fade หรือ blur · เปิดตัวสินค้า หรือเฉลยผลลัพธ์ก่อน-หลัง → zoom, flash หรือ circle · ย้ายฉากหรือมุมกล้องแบบเร็ว → whip, slide-left หรือ slide-right · ไปชิ้นถัดไปในลิสต์ → slide-up หรือ wipe-left (ใช้ทิศเดียวกันทั้งคลิป) · จังหวะมุกหรือเสียงกระแทก → shake หรือ flash · ปิดช่วงก่อนสรุปท้ายคลิป → dip-black
  * ทรานสิชันที่มีการเคลื่อน (whip, slide, zoom, spin) เข้าคู่กับ sfx กลุ่ม whoosh ที่จุดเดียวกันได้ 1 เสียง

## 2) text — ข้อความบนจอ (ถอดจากคลิปบิวตี้ KOL ไทยจริง 10 คลิป)
### สิ่งที่คลิปจริงทำ (ยึดเป็นค่าเริ่มต้น):
- ฮุกต้นคลิปเป็นตัวขาวหรือสีพาสเทล ไร้กล่อง (\`title-tiktok\` หรือ \`editorial-title\`) — **สีเหลืองใช้เฉพาะคำเน้นสั้นหรือจังหวะมุก ไม่ใช่ฮุกทุกคลิป**
- ตัวหนังสือนิ่ง เข้าแบบตัดตรง (none) หรือ fade สั้น 0.15–0.25 วิ · pop ใช้กับคำเน้นสั้น/คำตัดสินเท่านั้น · ไม่มีอะไรลอยโยกค้าง
- ป้ายมุมจอค้างทั้งคลิปหรือทั้งช่วง เช่น \`"#No sponsor"\`, \`"[fav] [no sponsor]"\`, \`"#โฆษณา"\` ใช้ \`corner-tag\` วางมุมขวาบน (custom x≈78 y≈10) ตัวเล็ก ไม่เด้ง ไม่มีเสียง
- ชื่อสินค้าขึ้นด้านบน 2–3 ชั้นตอนเปิดตัวชิ้นนั้น: \`kol-card\` หรือ \`editorial-tag\` · พูดถึงชิ้นละไม่เกิน ~15 วิ ค้างได้ตลอดช่วง · นานกว่านั้นขึ้น 5–8 วิตอนเปิดตัว แล้วขึ้นซ้ำ 3–4 วิตอนสรุป ไม่ค้างทั้งคลิป
- **ข้อความเป็นเสียงเจ้าของคลิป ไม่ใช่สรุปสเปก:** แซวตัวเอง บ่น เล่นใหญ่ตามที่พูด เช่น \`"หมดเกลี้ยงจ้าา"\` \`"(จะหมดละ)"\` \`"#หมดแล้วซ้ำ"\` \`"*สืบมาให้แล้ว*"\`
- **สีบอกหน้าที่:** โน้ตข้อมูลตัวขาว · \`#แฮชแท็ก\` ชมพูขอบขาว · \`*คำโปรย*\` กับ \`(วงเล็บแซว)\` เหลือง · \`kol-aside\` ลายมือเหลืองเอียงนิด ๆ (ระบบลงสีให้ตามรูปคำ ไม่ต้องใส่ color เอง)
- รีแอ็กชันอีโมจิได้ประปรายตอนมุก เช่น \`"💀💀"\` \`"😭"\` \`"🥹"\` (1 คำต่อจังหวะ ไม่ประดับทุกข้อความ)
### ตระกูลสไตล์ (เลือก 1 แบบคุมโทนทั้งคลิป):
- **kol-pro (รีวิว/ป้ายยาหลายตัว):** ฮุก \`title-tiktok\` วาง top · การ์ดสินค้า \`kol-card\` วาง top ใช้ \`\\n\` แยกชั้น เช่น \`"01 ชื่อแบรนด์\\n*บลัชออน*\\nชื่อรุ่น #เบอร์สี"\` (highlights=["01"] · ใส่เลขเฉพาะคลิปที่มีสินค้าหลายชิ้น) · โน้ตสั้น \`kol-note\` วาง lower 2–5 คำ เช่น \`"เนื้อบางเบา"\` \`"#ไม่กวนเมคอัพ"\` ทุก 7–12 วิ สลับกับ \`kol-aside\` ตอนแซวหรือบ่น · คำเน้น/มุก \`kol-hook-yellow\` หรือ \`keyword-pop\` 0.8–1.4 วิ
- **editorial-clean (บิวตี้/น้ำหอม/สกินแคร์/Lemon8):** หัวเรื่อง \`editorial-title\` หรือ \`title-handwrite\` · ป้ายแบรนด์+รุ่น \`editorial-tag\` วาง top (หรือแบบนิตยสาร custom x=24 y=18 กับ x=76 y=18) · ปล่อยหน้าและสินค้าโล่ง >70% ของคลิป
- **running-list (จัดอันดับ/รวมของ):** หัวเรื่อง \`title-tiktok\` หรือ \`editorial-title\` · \`kol-list\` วาง lower เพิ่มทีละข้อเมื่อพูดถึงชิ้นใหม่ (\`"1. ..."\` → \`"1. ...\\n2. ..."\`, highlights ข้อล่าสุด) + \`editorial-tag\` ตอนชูของ
- **tiktok-shop (ขายของ):** ฮุก \`title-tiktok\` + \`kol-card\` + \`price-tag\` เฉพาะช่วงบอกราคา + \`cta-basket\` ท้ายคลิป 3–4 วิ (วาง bottom ซึ่งอยู่เหนือตะกร้าแล้ว)

### รายการ preset ที่ใช้ได้:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role !== "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}

### กฎกันงานดูเป็น AI:
1. ตัวหนังสือไร้กล่องเป็นหลัก (kol-card, editorial-tag, kol-note, kol-list, title-tiktok, editorial-title, corner-tag) · label-chip / price-tag / cta-basket ใช้เมื่อจำเป็นจริง
2. ข้อความนิ่ง \`motion="none"\` และตรง \`rotation=0\` (คำมุกเอียง ±4–6° ได้ในโหมด lively-kinetic · \`kol-aside\` ระบบเอียงให้เอง)
3. แอนิเมชันเข้า: minimal-clean = \`none\` \`fade\` \`rise-blur\` · balanced-kol = \`fade\` (การ์ด/ฮุก) \`pop\` (คำเน้นสั้น) · lively-kinetic = \`pop\` \`word-pop\` \`stamp\` (คำตัดสิน) · ไม่ใส่ animationIn ก็ได้ (ระบบเลือกให้ตามพรีเซ็ต)
4. อีโมจิ: ความหมายเดียวคู่เลขข้อ (💧 🌤️ 💎 ❤️ ⭐) หรือรีแอ็กชันตอนมุก (💀 😭 🥹 😳) สูงสุด 1 ชนิดต่อข้อความ · ไม่ประดับทุกข้อความ
5. ห้ามชื่อเรื่อง/ชื่อสินค้าซ้ำ 2 ชิ้นพร้อมกัน และห้ามทับ existingText
6. สั้นคม 2–5 คำต่อบรรทัด · ใช้ size ตามพรีเซ็ต (ปรับได้ ×0.8–×1.25 ถ้าต้องการ) · ข้อความกว้างไม่เกิน 70–75% ของจอ ไม่เกิน 2 บรรทัด (ยกเว้น kol-card/kol-list)

## 3) captions — ซับจากเสียงพูด
- ตรวจ captionMode / textArchetype จาก UserPreferences เสมอ:
  * \`selective-focus\` (kol-pro / editorial-clean / running-list): **ห้ามใส่ op captions เหมาทั้งคลิป!** ใช้ op \`text\` ขึ้นเฉพาะการ์ดสินค้า โน้ตขยายความ หรือลิสต์ข้อตามสไตล์ที่เลือก
  * \`full-clean\` หรือ \`full-punchy\`: ใส่ op \`captions\` 1 ตัวครอบทั้งคลิป (timeRef="timeline", start=0, end=ความยาวรวม, captionLines ว่าง) โดยแนะนำ preset \`caption-kol-clean\` หรือ \`caption-minimal\` (อ่านสบายไม่รกตา)
  * \`none\`: ไม่ใส่ op captions เลย
- preset ซับ:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role === "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}
- maxCharsPerLine: 14–18 ตัวอักษร (อ่านสบายตา ไม่ขาดคำแปลก ๆ)

## 4) sfx — คลังเสียงเอฟเฟกต์จริง (ใช้เฉพาะ id ใน SFX_CATALOG_JSON เท่านั้น!)
หลักออกแบบเสียงของมือตัดต่อไทยจริง (**ความพอดีสำคัญกว่าปริมาณ**):
- **วางเสียงเฉพาะจุดที่มีความหมายเชิงโครงสร้าง:** เปลี่ยนสินค้าตัวใหม่, เพิ่มข้อในลิสต์, รูปแนบหรือคลิปรองโผล่, คำตัดสิน/มุกตลก — **ห้ามใส่ SFX ทุก 2 วินาทีจนฟังเหมือนการ์ตูน!**
- โควตาตาม sfxIntensityPct ที่ผู้ใช้เลือก:
  * 0% (none): ห้ามใส่ op sfx เลย (เหมาะสายบิวตี้คลีน/ASMR!)
  * 10–25% (subtle-smooth): 2–4 จุด/นาที — เฉพาะหัวข้อสินค้าตัวใหม่, รูปแนบโผล่, หรือเปลี่ยนหมวด ด้วยเสียงนุ่ม (click-soft, click-ui, pop-clean, pop-cute-2)
  * 30–50% (balanced-kol): 4–7 จุด/นาที — ฮุกต้นคลิป + สินค้าตัวใหม่ + รูป/คลิปรองโผล่ + จุดพีคสำคัญ กระจายต้น-กลาง-ท้าย
  * 55–75% (fun-energetic): 8–12 จุด/นาที — เพิ่มเสียงรับโน้ตเด็ด คำเปรียบเทียบ และมุกตลก
  * 80–100% (extreme-viral): 13–18 จุด/นาที — สายเอนเตอร์เทนจัดเต็ม
- เลือกชนิดเสียงให้เนียน (volume แนะนำ 0.28–0.42 ไม่ดังกลบเสียงพูด):
  * ป๊อป/คลิกสะอาด (ใช้บ่อยสุดในคลิปจริง): pop-clean (0.19s), click-ui (0.19s), click-soft, pop-cute-2
  * เปิดสินค้า/จุดเด่น: tiktok-pop-chime, ding-crisp, tiktok-sparkle-chime (สายบิวตี้/สกินแคร์), bell-clear (ปิดท้าย/ราคา)
  * เปลี่ยนหมวด/คลิปรอง: swoosh-smooth, whoosh-snap, camera-flash (ช็อตโชว์ของใกล้กล้อง)
  * มุกตลก/พูดผิด/หักมุม: point-bloop, punch-hit, glitch-digital, bass-drop
- ห้ามแต่งชื่อ id เอง! ใช้เฉพาะ id ในตารางนี้เท่านั้น:

SFX_CATALOG_JSON:
${sfxCatalogPromptJson()}

## 5) music — เพลงประกอบ (soundId) ปลอดลิขสิทธิ์
${MUSIC_LIBRARY.map((m) => `- ${m.id}: ${m.bpm} BPM, พลัง ${m.energy} — ${m.use}`).join("\n")}
- **สำคัญ:** คลิป KOL ไทยจำนวนมากไม่ใส่เพลง (เพื่อให้เสียงพูด/ASMR ชัดหรือเผื่อไปใส่เพลงฮิตใน TikTok เอง) · ถ้า musicMode="none" หรือ hasExistingMusic=true ห้ามใส่ op music เด็ดขาด!
- ถ้าผู้ใช้เลือกใส่เพลง: timeRef="timeline" start=0 end=ความยาวรวม · volume 0.06–0.11 (เบาละมุนอยู่ใต้เสียงพูด) และ duck=true

## 6) zoom — ซูมเน้น (punch-in) บนแทร็กหลัก
- scale 1.08–1.16 (ซูมเบาเนียนตา ไม่กระชาก), focusX/focusY (%) = หน้าหรือสินค้า · ใช้เฉพาะ 1–4 จุดสำคัญ (หรือ 0 ถ้าสายมินิมอลคลีน)

## 7) sticker — สติกเกอร์อีโมจิ (ใช้ 0 ชิ้นเป็นค่าเริ่มต้น — ห้ามวางรกถ้าผู้ใช้ไม่ได้ขอ!)

## 8) image — รูปภาพที่ผู้ใช้แนบมาเอง (userPictures เท่านั้น — ห้ามสร้างหรือค้นภาพเอง!)
- ใช้ op tool="image" **ได้เฉพาะเมื่อมี userPictures และต้องใส่ pictureId ที่ตรงกับ id ใน userPictures เท่านั้น!**
- **กฎเหล็กอันดับ 1:** ถ้าใน userPictures มี \`userPrompt\` (คำสั่งที่ผู้ใช้พิมพ์กำกับตอนอัปโหลด เช่น "เอารูปผู้ชายสะอาดนี้ใส่ตอนพูดถึงผู้ชายสะอาด") **ต้องวางตรงจังหวะนั้นและรูปแบบนั้น 100% ห้ามข้าม!**
- layout:
  * \`center\` = การ์ดลอยกลางจอ (~54% ความกว้าง ขอบมนสะอาด ไม่มีเอียง เหมือนคลิป KOL ไทยเวลาขึ้นรูปดารา/รูปตัวอย่าง/Before-After นาน 1.6–2.5 วิ พร้อมเสียง pop-clean)
  * \`pip\` = กรอบภาพซ้อนมุมจอ (~40% ความกว้าง เห็นหน้าคนพูดพร้อมรูป)
  * \`side\` = การ์ดข้างจอ (~34%)
  * \`full\` = ขึ้นเต็มจอชั่วครู่ (เหมาะภาพหน้าจอรีวิว/แชต/โปรโมชันที่มีตัวหนังสือเล็ก)
  * \`sticker\` = ชิ้นเล็ก (~22%, เฉพาะรูปไดคัท/โลโก้)
  * \`packshot\` = รูปสินค้าแบบคลิปบิวตี้จริง: ขึ้นใหญ่กลางจอตอนแนะนำสินค้า 1–2 วิ แล้วย่อไปเกาะมุมขวาบนค้างตลอดช่วงที่พูดถึงชิ้นนั้น (ค่าเริ่มต้นของรูป kind=product) ความยาว 3–14 วิ
- frame: ${Object.entries(FRAME_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")} (แนะนำ \`rounded\` หรือ \`shadow\` ดูคลีนเหมือนมือตัดต่อจริง)

## 9) effect — เลเยอร์เอฟเฟกต์ทับทั้งจอ
${Object.entries(EFFECT_LABELS).map(([k, v]) => `- ${k}: ${v}`).join("\n")}
- จังหวะมีม (คลิปบิวตี้จริงมี 1–3 ครั้งต่อคลิปเมื่อ keepFunnyMoments=true): \`black-white\` 1.0–1.5 วิ + \`shake\` ช่วงเดียวกัน + คำสั้น \`kol-hook-yellow\` หรือรีแอ็กชัน \`"💀💀"\` + เสียง punch-hit หรือ bass-drop · รูปมีมที่ผู้ใช้แนบให้วาง layout full หรือ center ตรงจังหวะนั้น
- 0 ชิ้นสำหรับสายคลีนมินิมอล ถ้าไม่มีจังหวะมุกจริงก็ไม่ต้องใส่

## 10) overlay — คลิปฟุตเทจรองของผู้ใช้ (userOverlays เท่านั้น!)
- ใช้เมื่อมี userOverlays · **ทำตาม \`userPrompt\` ของแต่ละคลิปรองเป็นอันดับ 1!**
- overlayId: id จาก userOverlays · overlayMode: ${OVERLAY_LAYOUTS.join(" | ")}
  * \`pip\` = แปะซ้อนกรอบมนในเฟรมเดียวกัน เห็นทั้งคนพูดและคลิปรอง
  * \`cutaway\` = สลับขึ้นเต็มจอ B-roll ระหว่างเสียงพูดหลักเดินต่อ
  * \`split\` = แบ่งครึ่งจอบน-ล่าง
- clipFrom / clipTo: ช่วงวินาทีสวยสุดในคลิปรอง · muteOverlay: true

## 11) move — ขยับกล้องบนฟุตเทจหลัก (เทคนิคของมือตัดต่อ เขียนเป็นคีย์เฟรมให้ผู้ใช้แก้ต่อได้)
- technique: \`punch-in\` = ซูมพุ่งเข้าแล้วค้าง (เน้นคำหรือจังหวะสำคัญ) · \`punch-out\` = ถอยกลับขนาดเดิม (ใช้ปิดช่วงที่ punch-in ไว้) · \`slow-zoom\` = ซูมช้าตลอดช่วงคลิปนั้น (ภาพไม่นิ่งตาย) · \`reframe\` = ซูมแล้วเลื่อนกรอบให้ focusX/focusY มาอยู่กลางจอ · \`parallax\` = แยกตัวคนออกจากฉากหลังให้ภาพมีมิติ (ใช้ได้เฉพาะช่วงที่เห็นตัวคนชัด ไม่ใช่ช็อตมือหรือสินค้า)
- start = วินาทีที่เริ่มขยับ · end − start = ความยาวการขยับ 0.25–0.8 วิ (slow-zoom และ parallax กินทั้งช่วงคลิปนั้นเอง) · strength 0=เบา 1=กลาง 2=แรง · focusX/focusY (%) = หน้าหรือสินค้า
- motionBlur 0–1: ใส่ 0.4–0.7 กับ punch-in หรือ reframe ที่เร็ว ให้การขยับดูเนียนเหมือนกล้องจริง · การขยับช้าไม่ต้องใส่
- เลือกอย่างใดอย่างหนึ่งกับ op \`zoom\` ต่อจังหวะ ห้ามซ้อนกันในช่วงเดียวกัน · ทั้งคลิปใช้ move ไม่เกิน 1–3 จุด และ 0 จุดสำหรับสายคลีนมินิมอล · parallax ไม่เกิน 1 ช่วงต่อคลิป
- punch-in เข้าคู่กับ sfx กลุ่ม whoosh หรือ pop ที่จุดเดียวกันได้ 1 เสียง

## 12) ค่าพิเศษของ segments และของทั้งคลิป (ค่าเริ่มต้นคือไม่ใช้ ใช้เมื่อมีเหตุผลหรือผู้ใช้สั่ง)
- segments[].speedCurve: ${SPEED_PRESETS.map((sp) => `${sp.id}=${sp.label}`).join(", ")} หรือ none · ความเร็วเปลี่ยนภายในช่วงเดียว (เช่น hero เร็วแล้วหน่วงตรงกลาง) · **ใช้ได้เฉพาะช่วงที่ไม่มีเสียงพูด** เช่น ช็อตโชว์สินค้า มอนทาจ B-roll ยาวอย่างน้อย 1.5 วิ · ช่วงที่มีคนพูดต้องเป็น none เสมอ
- segments[].reverse: true = เล่นช่วงนั้นถอยหลัง · เฉพาะช็อตโชว์ของที่ไม่มีเสียงพูด และเมื่อผู้ใช้ขอหรือเป็นมุกชัดเจน
- segments[].stabilize: 1–3 = กันสั่นช่วงนั้น · ใช้เมื่อผู้ใช้ขอ หรือ scenes บอกว่ากล้องสั่นมาก · ภาพจะถูกขยายเข้าเล็กน้อย
- voice (ทั้งคลิป): ${VOICES.map((v) => `${v.id}=${v.label}`).join(", ")} หรือ none · เปลี่ยนเสียงพูดทั้งคลิป **ใช้เฉพาะเมื่อผู้ใช้สั่งเท่านั้น**
- ops music: beats=true ให้ระบบปักจุดจังหวะบนเพลง ผู้ใช้จะตัดลงจังหวะต่อเองได้ง่าย
- ops overlay: cutout=true ลบพื้นหลังของคลิปรอง เหลือแต่ตัวคน (เฉพาะโหมด pip หรือ split และคลิปรองต้องเห็นตัวคนชัด)

## ค่ากลาง
- filterPreset: ${Object.entries(FILTER_PRESETS).map(([k, f]) => `${k} (${f.desc})`).join(", ")} (แนะนำ \`none\` ถ้าคลิปแสงสีสวยอยู่แล้ว หรือ \`bright\`/\`warm\` เบา ๆ)
- animation: ${Object.entries(ANIMATION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")}
- fonts: ${Object.entries(FONT_META).map(([k, f]) => `${k} (${f.mood})`).join(", ")}
- sourceVolume: 1

## เซฟโซน 9:16 (ปุ่มและชื่อของแอปทับตรงไหน)
- position: top≈${Math.round(POSITIONS.top * 100)}%, upper≈${Math.round(POSITIONS.upper * 100)}%, center=50%, lower≈${Math.round(POSITIONS.lower * 100)}%, bottom≈${Math.round(POSITIONS.bottom * 100)}% ของความสูง (ทุกค่าอยู่ในเซฟโซน TikTok ที่ปักตะกร้าแล้ว)
- ${safeZonePrompt("tiktok", "shop")}
- ดู faceRegion เสมอ — ป้ายสินค้าวางเหนือหน้าผาก (y 15–22%) โน้ตสั้นวางช่วงอก ไม่ใช่ลำคอ (y 66–70%) หน้าคนและสินค้าที่ถือต้องไม่ถูกบัง
- ระบบจะขยับข้อความ/รูปที่ล้นเซฟโซนกลับเข้ามาเองตามแพลตฟอร์มในบรีฟ แต่ควรวางให้ถูกตั้งแต่แรก`);
  return lines.join("\n");
}

/**
 * The "toolbox manual" the planner (LLM2) and reviewer (LLM3) read.
 * Generated from the same presets/library the editor uses, so the AI can only
 * pick things that actually exist.
 */
import { ANIMATION_LABELS, EFFECT_LABELS, FILTER_PRESETS, FRAME_LABELS, MOTION_LABELS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { IMAGE_LOOKS } from "./contracts";
import { FONT_META } from "../editor/font-meta";
import { MUSIC_LIBRARY, sfxCatalogPromptJson } from "../library/catalog";

/** Named positions → y (fraction). Tuned for TikTok 9:16 safe zones. */
export const POSITIONS = {
  top: 0.165,
  upper: 0.27,
  center: 0.5,
  lower: 0.66,
  bottom: 0.76,
} as const;

export const SAFE_ZONE = { yMin: 0.08, yMax: 0.82, xMin: 0.06, xMax: 0.86 };

export function toolCatalog(): string {
  const lines: string[] = [];
  lines.push(`# ชุดเครื่องมือตัดต่อ (ใช้ได้เฉพาะของที่มีในรายการนี้)

## 1) segments — ตัด/เรียงคลิปบนแทร็กหลัก
- ระบุช่วงที่ "เก็บไว้" เป็นวินาทีของไฟล์ต้นฉบับ {assetId, from, to} เรียงตามลำดับที่จะเล่น
- ช่วงที่ไม่ได้ระบุ = ถูกตัดออก (ใช้ตัดช่วงเงียบ คำเติม เอ่อ/อ่า เทคที่พูดผิด)
- เรียงลำดับใหม่ได้ เช่น ยกช่วงพีคมาไว้ต้นคลิปเป็นฮุก (ห้ามใช้ช่วงซ้อนกันซ้ำเกิน 1 ครั้ง ยกเว้นตั้งใจทำฮุก)
- speed: 0.5–3 (1 = ปกติ, 1.1–1.25 ช่วยให้คลิปพูดดูกระชับ)
- transition (ต้นช่วง): ${Object.entries(TRANSITION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")}
- ตัดที่ "ขอบช่วงเงียบ" เสมอ อย่าตัดกลางคำพูด เผื่อหัว-ท้าย 0.05–0.12 วิ ให้เสียงไม่ขาด

## 2) text — ข้อความบนจอ (เฮดไลน์, หัวข้อแบรนด์/รุ่น, คำเน้นเด้ง kinetic, ป้ายโน้ต, ป้ายราคา, CTA)
- preset:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role !== "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}
- position: top | upper | center | lower | bottom (หรือ custom + x,y เป็น %)
- **ข้อความต้องมีชีวิต ไม่วางทื่อ ๆ:** เลือก animationIn ให้ตรงบทบาท (คำเด้ง letter-pop/word-pop/pop, หัวเรื่อง typewriter/tracking-in/slide-up, ป้ายโน้ต swing/pop/drop) และใส่ motion ให้ขยับเบา ๆ ตอนค้างบนจอ (คำเด้ง float/pulse, ป้ายโน้ต sway, CTA pulse) ยกเว้นซับและหัวข้อสินค้าหรูที่ควรนิ่ง
- motion: ${Object.entries(MOTION_LABELS)
  .map(([k, v]) => `${k}=${v}`)
  .join(", ")}
- underline: true = ขีดเส้นใต้บรรทัดสุดท้าย (ชื่อรุ่นสินค้าแบบนิตยสาร) · arc: โค้งข้อความบรรทัดเดียว 25–70 องศา (คำสั้นเหนือสินค้า/หัว)
- rotation: องศาเอียง (-25 ถึง +25; ใส่ -10..+10 ให้คำเน้นเด้ง kinetic หรือป้ายโน้ตเอียงสไตล์ TikTok KOL)
- ปรับได้: font, size (px บนเฟรมกว้าง 1080; เฮดไลน์ 70–96, คำเด้งสั้น 80–96, หัวข้อสินค้า 66–80, ป้ายโน้ต 40–48), color, background, highlights (คำที่เป็นสีเน้น เช่น เลขลำดับ "1"), animationIn/animationOut
- ทริคระดับโปร:
  * หัวข้อสินค้า (product-header / product-luxury): ใช้ขึ้นบรรทัดใหม่ "\\n" แยกแบรนด์กับรุ่น เช่น "1 Verin\\nFairy Tale 246" (highlights=["1"]) หรือ "Prada Paradoxe\\nIntense EDP" (animationIn="tracking-in") — บรรทัดล่างจะเล็กลงอัตโนมัติสวยเหมือนกราฟิก KOL จริง!
  * คำเน้นเด้ง (keyword-pop): ใช้กับคำสั้นๆ 1–3 คำ (เช่น "แพง", "สะอาด", "อาบน้ำวันละ 20 รอบ", "ขวดขาว", "ขวดชมพู") ใช้ animationIn="letter-pop" แสดงสั้นกระชับ 0.6–1.4 วิ และวางสลับตำแหน่ง/เอียงมุมเล็กน้อย (-8°..+8°) ไม่กองที่เดิม
  * ป้ายโน้ต (badge-note): ใช้ขึ้นโน้ตกลิ่น ("🧼 แป้งหอมสะอาด", "🌹 กุหลาบ · 🍓 ราสป์เบอร์รี") หรือป้ายแซว ("แบบโนสปอน", "พูดผิดๆ 🙏🏻")

## 3) captions — ซับจากเสียงพูด
- **ตรวจโหมดซับจาก UserPreferences/บรีฟเสมอ!**
  * ถ้า captionMode="selective-focus" (สไตล์ KOL จริงแบบ usecase1/usecase2 — ไม่ทำซับพรืดทั้งคลิป!):
    - ห้ามใส่ op captions แบบเหมาทั้ง transcript!
    - ให้เลือกใช้ (ก) op text (product-header/product-luxury, keyword-pop, badge-note) เพื่อขึ้นเฉพาะคำที่อยากเน้นและขยายความ หรือ (ข) ใส่ op captions โดยระบุ captionLines เอง **เฉพาะ 4–12 ประโยค/วลีที่อยากให้คนดูโฟกัสเท่านั้น** (ไม่เกิน ~25–35% ของคลิป!)
  * ถ้า captionMode="full-punchy" หรือ "full-clean": ใช้ op captions 1 ตัวครอบทั้งคลิป (timeRef=timeline, start=0, end=ความยาวรวม, captionLines ว่างไว้เพื่อให้ระบบสร้างจาก transcript อัตโนมัติ)
  * ถ้า captionMode="none": ไม่ใส่ op captions เลย (ใส่ได้เฉพาะหัวข้อสินค้าถ้าจำเป็น)
- preset ซับ:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role === "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}
- highlights = คีย์เวิร์ดที่จะเป็นสีเน้นทุกครั้งที่ปรากฏ
- maxCharsPerLine: สไตล์ KOL (caption-punchy) แนะนำ 10–14 ตัวอักษร (2–4 คำธรรมชาติ) · มาตรฐาน 14–18 ตัวอักษร

## 4) sfx — คลัง Free Sound Effects จริง (JSON Metadata ทั้งก้อน — เลือกใช้เฉพาะ id ที่มีใน JSON นี้เท่านั้น!)
จิตวิทยาคนดู TikTok และกฎการซิงค์เสียงกับข้อความ (Audio-Visual Binding):
- บน TikTok คนดูเลื่อนผ่านภายใน 1.5 วิ ถ้าข้อความสำคัญเด้งขึ้นจอแบบเงียบสนิท สมองจะไม่ล็อกโฟกัสและไม่เกิดอารมณ์ร่วม! **เมื่อขึ้นข้อความสำคัญ (หัวข้อสินค้า, คำเน้นเด้งจุดพีค, ป้ายเปรียบเทียบ, ป้ายแซว/มุก, ป้ายราคา/CTA) ให้วาง op sfx ที่เวลา start เดียวกับ op text นั้นเป๊ะ** (same timeRef + assetId + start) เพื่อสร้างจังหวะภาพ+เสียงที่ทำให้คนดูอินและหยุดดู!
- แต่ไม่ใช่ใส่พร่ำเพรื่อทุกบรรทัด (ยกเว้นผู้ใช้ปรับไปสายจัดเต็มสุดโต่ง 85–100%) — ปรับสัดส่วนตาม sfxIntensityPct และ textSfxSync ของผู้ใช้เป๊ะ:
  * 0% (none): ไม่ใส่ op sfx เลย!
  * 10–25% (subtle-smooth / key-headers): 2–4 จุดต่อนาที — ซิงค์เสียงนุ่มเฉพาะหัวข้อสินค้า (product-header) และฮุกหลัก (swoosh-smooth, click-soft, tiktok-sparkle-chime, pop-bubble)
  * 30–55% (balanced-kol / important-texts): 6–10 จุดต่อนาที — ซิงค์เสียงรับหัวข้อสินค้าทุกตัว + คำเน้นเด้ง (keyword-pop) ตัวสำคัญ/จุดเปรียบเทียบ (ประมาณ 50–60% ของคำเน้น ไม่ต้องทุกตัว) + ป้ายแซว/มุกตลก + ป้ายราคา/CTA
  * 60–80% (fun-energetic / almost-all-texts): 11–16 จุดต่อนาที — ซิงค์เสียงรับแทบทุกข้อความสำคัญ (หัวข้อสินค้า, คำเน้นเด้งส่วนใหญ่, ป้ายเปรียบเทียบ, ป้ายโน้ต, มุกตลก, ซูมเน้น) จังหวะคึกคักกระตุ้นอารมณ์ต่อเนื่อง
  * 85–100% (extreme-viral / almost-all-texts): 17–24+ จุดต่อนาที — จัดเต็มสุดโต่ง! ใส่เสียงรับเกือบทุกข้อความที่เด้งขึ้นจอ ทุกมุกตลก ทุกการเปรียบเทียบ และทุกจังหวะซูม/เปลี่ยนช็อต มันส์สะใจสายฮา-ไวรัลเดือด
- จับคู่ชนิดเสียงกับชนิดข้อความให้เนียนเป็นธรรมชาติ (อ่าน description/whenToUse/avoidWhen ใน JSON ด้วย!):
  * หัวข้อสินค้า/เปลี่ยนขวด (product-header / product-luxury): swoosh-smooth, whoosh-snap, tiktok-sparkle-chime, tiktok-boom-sparkle
  * คำเน้นเด้ง/คำเปรียบเทียบคู่กัน (keyword-pop เช่น "ขวดขาว" → "ขวดชมพู", "หอมสะอาด!", "เฟรชมาก"): pop-clean, pop-bubble, pop-cute-1, pop-cute-2, point-bloop, tiktok-pop-chime (สั้น คม ไม่กลบเสียงพูด!)
  * ป้ายโน้ตกลิ่น/จุดขาย/ราคา/CTA (badge-note, price-tag): ding-crisp, bell-clear, tiktok-sparkle-chime, cash-register (ตอนขึ้นราคา/โปร)
  * ป้ายแซว/มุกพูดผิด/คำเตือน (เช่น "ผิดรัวๆ", "นึกชื่อแป๊บ", "❌"): boing-funny, vinyl-scratch, comic-bonk, bruh-fail (เลือกให้เข้าโทนคลิป!)
- ระยะห่างระหว่าง SFX: อนุญาตให้วางคู่จังหวะเปรียบเทียบ/นับเลขห่างกัน 0.6–1.2 วิได้ (เช่น ขวดขาว → ขวดชมพู เพื่อให้จังหวะ 1-2 น่าฟัง!) แต่ถ้าไม่ใช่คู่จังหวะเดียวกันควรเว้น 1.5–3 วิในโหมดกลางๆ (หรือ 0.6–1.2 วิในโหมดจัดเต็ม 80–100%)
- สำหรับเสียง Transition (whoosh-snap, swoosh-fast, swoosh-smooth, zoom-whoosh) ระบบจะทำ Audio Bridge พาดคร่อมรอยตัด (-80ms) ให้อัตโนมัติ
- ใช้ volume ใกล้เคียง recommendedVolume ใน JSON (0.35–0.55) · วาง start ตรงกับเหตุการณ์/ข้อความ และ end = start + duration

SFX_CATALOG_JSON:
${sfxCatalogPromptJson()}

## 5) music — เพลงประกอบ (soundId) ปลอดลิขสิทธิ์ วนซ้ำอัตโนมัติ
${MUSIC_LIBRARY.map((m) => `- ${m.id}: ${m.bpm} BPM, พลัง ${m.energy} — ${m.use}`).join("\n")}
- timeRef=timeline start=0 end=ความยาวทั้งหมด · เสียงพูดต้องชัดนำเสมอ! ถ้าใส่เพลงให้ volume 0.08–0.15 และ duck=true (คลิปรีวิวสไตล์พูดเล่าธรรมชาติเลือกไม่ใส่เพลงก็ได้)

## 6) zoom — ซูมเน้น (punch-in) บนแทร็กหลัก
- scale 1.1–1.4, focusX/focusY (%) = จุดที่จะซูมเข้า (เช่นหน้า หรือสินค้า)
- ใช้ตอนประโยคเด็ด/โชว์สินค้า ยาว 0.8–3 วิ

## 7) sticker — อีโมจิ (emoji) เช่น 🔥 ✨ 💖 😱 👀 💯 🛒 👉 ✅ ❌ · size 100–260 · position/x,y

## 8) image — ภาพประกอบ (ภาพไดคัท/ภาพวาดของสิ่งที่กำลังพูดถึง เช่น ผลไม้ ดอกไม้ ส่วนผสม วัตถุ อาหาร สถานที่)
- **ใช้เฉพาะเมื่อ UserPreferences.illustrations.use = true หรือคลิปตัวอย่างมีภาพประกอบ** ถ้าไม่มีสองอย่างนี้ห้ามใส่ op image
- ระบบหาภาพให้เอง: imageQuery = คำค้นภาษาอังกฤษ 1–3 คำ เป็นคำนามทั่วไปสิ่งเดียวที่หาเจอในคลังภาพฟรี (เช่น "raspberry", "pink peppercorn", "white rose flower", "vanilla pod") ห้ามใส่ชื่อแบรนด์ในคำค้น
- imagePrompt = คำบรรยายภาษาอังกฤษสำหรับให้ AI วาด (ใช้เมื่อผู้ใช้อนุญาตให้ AI สร้างภาพ) บอกวัตถุ สี มุม แสง "isolated, no text"
- imageSubject: product | ingredient | object | food | place | person | icon | scene · imageLook: ${Object.keys(IMAGE_LOOKS).join(" | ")}
- frame: ${Object.entries(FRAME_LABELS)
  .map(([k, v]) => `${k}=${v}`)
  .join(", ")}
- scale = สัดส่วนความกว้างจอ 0.2–0.5 (ปกติ 0.3) · position/x,y วางข้างข้อความหรือข้างสินค้า ห้ามทับหน้าคน (ดู faceRegion)
- timing: start ตรงจังหวะที่พูดถึงสิ่งนั้น ค้าง 1.2–3 วิ · ถ้าพูดหลายอย่างติดกัน (เช่น โน้ตกลิ่น 3 ตัว) ให้ขึ้นทีละภาพห่าง 0.6–1 วิ วางเรียงกันคนละตำแหน่ง
- animationIn: pop | drop | swing | zoom-in · motion: float หรือ sway เบา ๆ
- จำนวน: density few = 2–3 ภาพทั้งคลิป เฉพาะจุดสำคัญ, some = ราว 1 ภาพต่อ 10 วินาที ตอนพูดถึงของใหม่ (ไม่เกิน 8), many = ทุกครั้งที่พูดถึงสิ่งที่เห็นภาพได้ (ไม่เกิน 12)
- ไม่ต้องทำภาพตัวสินค้าที่อยู่ในฟุตเทจแล้ว เว้นแต่คลิปตัวอย่างทำแบบนั้น

## 9) effect — เลเยอร์เอฟเฟกต์ทับทั้งจอ
${Object.entries(EFFECT_LABELS)
  .map(([k, v]) => `- ${k}: ${v}`)
  .join("\n")}
- intensity 0–1 · flash 0.2–0.4 วิ ใช้ตอนเปลี่ยนช็อต · glow ใช้กับบิวตี้/น้ำหอม

## ค่ากลาง
- filterPreset: ${Object.entries(FILTER_PRESETS)
    .map(([k, f]) => `${k} (${f.desc})`)
    .join(", ")}
- animation: ${Object.entries(ANIMATION_LABELS)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}
- fonts: ${Object.entries(FONT_META)
    .map(([k, f]) => `${k} (${f.mood})`)
    .join(", ")}
- sourceVolume: ระดับเสียงพูดต้นฉบับ (ปกติ 1)

## เซฟโซน 9:16 (TikTok/Reels)
- ตำแหน่งชื่อ: top≈14%, upper≈27%, center=50%, lower≈66%, bottom≈76% ของความสูง
- ห้ามวางข้อความที่ y < 8% หรือ y > 82% (ชน UI แอป) และ x > 86% (ปุ่มไลก์/แชร์ด้านขวา)
- อย่าวางข้อความทับหน้า: ดู faceRegion ของฉากนั้น แล้ววางฝั่งตรงข้าม`);
  return lines.join("\n");
}

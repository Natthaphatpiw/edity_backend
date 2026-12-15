/**
 * The "toolbox manual" the planner (LLM2) and reviewer (LLM3) read.
 * Generated from the same presets/library the editor uses, so the AI can only
 * pick things that actually exist.
 */
import { ANIMATION_LABELS, EFFECT_LABELS, FILTER_PRESETS, FRAME_LABELS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { OVERLAY_LAYOUTS } from "./contracts";
import { FONT_META } from "../editor/font-meta";
import { MUSIC_LIBRARY, sfxCatalogPromptJson } from "../library/catalog";

/** Named positions → y (fraction). Tuned for TikTok 9:16 safe zones. */
export const POSITIONS = {
  top: 0.145,
  upper: 0.235,
  center: 0.5,
  lower: 0.69,
  bottom: 0.77,
} as const;

export const SAFE_ZONE = { yMin: 0.08, yMax: 0.82, xMin: 0.06, xMax: 0.86 };

export function toolCatalog(): string {
  const lines: string[] = [];
  lines.push(`# ชุดเครื่องมือตัดต่อระดับมืออาชีพ (ใช้ได้เฉพาะค่าที่มีในรายการนี้)

## 1) segments — ตัดต่อจังหวะคลิปบนแทร็กหลัก (Voice-First, ห้ามตัดจนหุ่นยนต์!)
- ระบุช่วงที่ "เก็บไว้" เป็นวินาทีของไฟล์ต้นฉบับ {assetId, from, to} เรียงตามลำดับที่จะเล่น
- ช่วงที่ไม่ได้ระบุ = ถูกตัดออก (ตัดเฉพาะเดดแอร์ยาว คำเติม เอ่อ/อ่า หรือเทคพูดผิด ตาม pacingTightnessPct)
- **กฎเหล็กห้ามฝ่าฝืน:**
  * ห้ามตัดกลางประโยคหรือตัดหางคำขาดเด็ดขาด! ขอบ from/to ต้องอยู่นอกขอบประโยคใน transcript เผื่อลมหายใจ 0.07–0.14 วิ
  * ถ้า targetDurationSec = 0 **ห้ามตัดประโยคเนื้อหาสำคัญทิ้ง** และ**เก็บเสียงหัวเราะ เสียงเปิดฝา/ฉีดสเปรย์/ASMR และจังหวะโชว์ของไว้เสมอ**
  * ถ้า pacingTightnessPct ≤ 10 (ปล่อยไหลธรรมชาติ): เก็บต่อเนื่อง 1 ช่วงยาว ไม่ตัดช่วงเงียบกลางคลิป!
- speed: 1.00 เป็นมาตรฐานของ KOL ไทย (ใช้ 1.03–1.05 เฉพาะเมื่อ pacingTightnessPct ≥ 75; ห้ามเกิน 1.06)
- transition (ต้นช่วง): ${Object.entries(TRANSITION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")} (95% ของคลิป KOL ไทยใช้ "none" ตัดตรงคม ๆ — ใช้ fade/blur เฉพาะเปลี่ยนหมวดใหญ่เท่านั้น)

## 2) text — ข้อความบนจอ (ออกแบบให้เหมือนคนตัดต่อไทยจริง ไม่ดูเป็น AI!)
### หลักการเลือกตระกูลสไตล์ 1 แบบให้คุมโทนทั้งคลิป (ห้ามมั่วผสมหลายสไตล์ในคลิปเดียว!):
- **สไตล์ A — KOL มือโปร (kol-pro, เหมาะคลิปรีวิว/ป้ายยาหลายตัว):**
  * ฮุกต้นคลิป 0–2.5 วิ: \`kol-hook-yellow\` (สีเหลืองอุ่นขอบบาง ไร้กล่อง วาง top/upper)
  * การ์ดสินค้าขึ้นค้างด้านบนตลอดช่วงที่พูดถึงสินค้านั้น: \`kol-card\` วาง position="top" (y≈14–16%) ใช้ \`\\n\` แยก 2–3 ชั้น เช่น \`"01 Flower Knows\\n*พาเลตตา*\\nSweetheart Bear #03"\` (highlights=["01"])
  * โน้ตสั้นขยายความล่างจอ: \`kol-note\` วาง position="lower" (y≈70–74%) คำสั้น 2–5 คำ ไร้กล่องดำ เช่น \`"*เนื้อบางเบา*"\`, \`"#ไม่กวนเมคอัพ"\`, \`"สีคือถูกต้อง"\`, \`"*กดใน Taobao*"\` (ขึ้นเฉพาะจุดเด่น 1 ครั้งทุก 7–12 วิ ไม่ขึ้นพรืดตลอดเวลา!)
  * คำเน้น/มุกสั้น 1–2 คำ: \`kol-hook-yellow\` หรือ \`keyword-pop\` สั้น ๆ 0.8–1.4 วิ (เช่น \`"เริ่ด!!!"\`, \`"หมดจริงๆ"\`)
- **สไตล์ B — มินิมอลคลีน Editorial (editorial-clean, เหมาะบิวตี้/น้ำหอม/สกินแคร์/Lemon8):**
  * หัวเรื่องเปิดคลิป 0–3 วิ: \`editorial-title\` หรือ \`title-handwrite\` วาง top (เงานุ่ม ไร้กล่อง ไร้ขอบหนา)
  * ป้ายชื่อแบรนด์+รุ่น: \`editorial-tag\` หรือ \`product-luxury\` วาง top (หรือวางซ้าย/ขวาด้านบน custom x=18 y=16 และ x=82 y=16 แบบนิตยสาร ไม่บังหน้า!)
  * ปล่อยหน้าและสินค้าโล่งสะอาด >70% ของคลิป! ไม่ต้องใส่คำเด้งรกจอ ไม่ต้องใส่กล่องพื้นหลัง
- **สไตล์ C — ลิสต์รันข้อสะสม (running-list, เหมาะคลิป "5 อย่างที่น่าจะใช้ตั้งนานแล้ว" / จัดอันดับ):**
  * หัวเรื่องเปิดคลิป 0–3 วิ: \`title-tiktok\` หรือ \`editorial-title\`
  * รายการสะสมด้านล่าง: \`kol-list\` วาง position="lower" (custom x=50 y=73) เพิ่มทีละข้อเมื่อเริ่มพูดถึงชิ้นใหม่ เช่น ช่วงที่ 1 \`"1. ดินสอลบขอบปาก"\` → ช่วงที่ 2 \`"1. ดินสอลบขอบปาก\\n2. แป้งคุมมัน"\` (highlights ข้อล่าสุด!) + ป้ายแบรนด์เล็ก \`editorial-tag\` ตอนชูของ
- **สไตล์ D — ขายของ TikTok Shop:**
  * ฮุกชัด \`title-tiktok\` / \`kol-hook-yellow\` + \`kol-card\` ชื่อสินค้า + \`price-tag\` เฉพาะช่วงบอกราคา + \`cta-basket\` ท้ายคลิป 3–4 วิ

### รายการ preset ที่ใช้ได้:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role !== "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}

### กฎเหล็กกันงานดูเป็น AI (สำคัญมาก!):
1. **ห้ามใส่กล่องพื้นหลังมั่ว ๆ:** คลิป KOL ไทยจริง >90% ใช้ตัวหนังสือไร้กล่อง (kol-card, editorial-tag, kol-note, kol-hook-yellow, kol-list, editorial-title) — ใช้ badge-note / title-pastel / price-tag / cta-basket เฉพาะเมื่อจำเป็นจริง ๆ
2. **ห้ามใส่ motion โยก/ลอย/สั่นพร่ำเพรื่อ:** ข้อความ 95% บนคลิปจริง **นิ่งสนิท (` + "`motion=\"none\"`" + `) และตรง (` + "`rotation=0`" + `)** หลังเข้าเฟรม! ห้ามใส่ float/sway/wiggle/arc บนหัวข้อสินค้าหรือโน้ตปกติ (อนุญาตเอียง ±4–6° หรือ motion เบา ๆ เฉพาะคำมุก/คำแซวในโหมด lively-kinetic เท่านั้น)
3. **แอนิเมชันเข้าต้องคมและสะอาด:**
   - minimal-clean: \`fade\`, \`rise-blur\`, \`tracking-in\`, \`none\`
   - balanced-kol: \`fade\` (การ์ดสินค้า), \`pop\` (โน้ต/คำเน้นสั้น), \`slide-up\` / \`word-pop\` (ฮุก)
   - lively-kinetic: \`pop\`, \`word-pop\`, \`letter-pop\`, \`stamp\` (คำตัดสิน), \`glitch-in\` (มุก/หักมุมเท่านั้น)
4. **ห้ามใส่อีโมจิประดับรกจอ:** ใช้ \`!!!\`, \`?!\`, \`>,<\`, \`..\`, \`*\...*\`, \`#...\` แทน (อนุญาตอีโมจิความหมายจริงเช่น 💧 🌤️ 💎 ❤️ ⭐ สูงสุด 1 ตัวเฉพาะคู่เลขลำดับหัวข้อ เช่น \`"01 : 💧"\`)
5. **ห้ามขึ้นข้อความชื่อเรื่อง/ชื่อสินค้าซ้ำซ้อนกัน 2 ชิ้นในเวลาเดียวกัน** และห้ามวางทับ existingText เดิมในฟุตเทจ!
6. **คุมความยาวข้อความให้สั้นคม:** หัวข้อ/โน้ตไม่เกิน 2–5 คำต่อบรรทัด · ใช้ size ตามพรีเซ็ตเป็นหลัก (40–68 px; อย่าตั้งใหญ่เกิน 78 px จนเต็มหน้า!)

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
- frame: ${Object.entries(FRAME_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")} (แนะนำ \`rounded\` หรือ \`shadow\` ดูคลีนเหมือนมือตัดต่อจริง)

## 9) effect — เลเยอร์เอฟเฟกต์ทับทั้งจอ
${Object.entries(EFFECT_LABELS).map(([k, v]) => `- ${k}: ${v}`).join("\n")}
- ใช้เท่าที่จำเป็นจริง ๆ เช่น \`black-white\` สั้น 1.0–1.5 วิ เฉพาะจังหวะมุกตลก/แซวตัวเองในโหมดสนุก (lively-kinetic) · 0 ชิ้นสำหรับสายคลีนมินิมอล

## 10) overlay — คลิปฟุตเทจรองของผู้ใช้ (userOverlays เท่านั้น!)
- ใช้เมื่อมี userOverlays · **ทำตาม \`userPrompt\` ของแต่ละคลิปรองเป็นอันดับ 1!**
- overlayId: id จาก userOverlays · overlayMode: ${OVERLAY_LAYOUTS.join(" | ")}
  * \`pip\` = แปะซ้อนกรอบมนในเฟรมเดียวกัน เห็นทั้งคนพูดและคลิปรอง
  * \`cutaway\` = สลับขึ้นเต็มจอ B-roll ระหว่างเสียงพูดหลักเดินต่อ
  * \`split\` = แบ่งครึ่งจอบน-ล่าง
- clipFrom / clipTo: ช่วงวินาทีสวยสุดในคลิปรอง · muteOverlay: true

## ค่ากลาง
- filterPreset: ${Object.entries(FILTER_PRESETS).map(([k, f]) => `${k} (${f.desc})`).join(", ")} (แนะนำ \`none\` ถ้าคลิปแสงสีสวยอยู่แล้ว หรือ \`bright\`/\`warm\` เบา ๆ)
- animation: ${Object.entries(ANIMATION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")}
- fonts: ${Object.entries(FONT_META).map(([k, f]) => `${k} (${f.mood})`).join(", ")}
- sourceVolume: 1

## เซฟโซน 9:16 (TikTok / Reels)
- top≈14.5%, upper≈23.5%, center=50%, lower≈69%, bottom≈77% ของความสูง
- ห้ามวางข้อความที่ y < 9% หรือ y > 81% (ชน UI TikTok) และ x > 86% (ชนปุ่มไลก์/แชร์ด้านขวา)
- ดู faceRegion เสมอ — วางหัวข้อสินค้าด้านบนเหนือหน้าผาก (y 11–18%) และวางโน้ตสั้นด้านล่างใต้คาง/อก (y 69–76%) เพื่อให้หน้าคนและสินค้าที่ถือสะอาดไม่ถูกบัง!`);
  return lines.join("\n");
}

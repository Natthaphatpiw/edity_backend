/**
 * The "toolbox manual" the planner (LLM2) and reviewer (LLM3) read.
 * Generated from the same presets/library the editor uses, so the AI can only
 * pick things that actually exist.
 */
import { ANIMATION_LABELS, EFFECT_LABELS, FILTER_PRESETS, FRAME_LABELS, MOTION_LABELS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { IMAGE_LOOKS, OVERLAY_LAYOUTS } from "./contracts";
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
- ช่วงที่ไม่ได้ระบุ = ถูกตัดออก (ใช้ตัดเฉพาะช่วงเงียบเปล่า คำเติม เอ่อ/อ่า หรือเทคที่พูดผิด ตามระดับ pacingTightnessPct ที่ผู้ใช้เลือก!)
- **กฎเหล็กห้ามฝ่าฝืน:**
  * ห้ามตัดกลางประโยคหรือกลางคำพูดเด็ดขาด! ขอบ from/to ต้องอยู่ตรงช่องว่างระหว่างประโยค เผื่อหัว-ท้าย ~0.06–0.12 วิ ให้หางคำไม่ขาด
  * ถ้าผู้ใช้ไม่ได้ระบุความยาวเป้าหมาย (targetDurationSec=0) **ห้ามตัดประโยคเนื้อหาสำคัญทิ้งจนคลิปกระชับเกินจนฟังไม่รู้เรื่อง**
  * ถ้า pacingTightnessPct ≤ 10 (ปล่อยไหลธรรมชาติ): เก็บต่อเนื่อง 1 ช่วงยาว ไม่ตัดช่วงเงียบกลางคลิป!
- speed: 0.5–3 (1.00 = ธรรมชาติ/เล่าเรื่อง, 1.03–1.05 = กระชับแบบ KOL, ห้ามเกิน 1.08)
- transition (ต้นช่วง): ${Object.entries(TRANSITION_LABELS).map(([k, v]) => `${k}=${v}`).join(", ")} (ใช้เฉพาะจุดเปลี่ยนหัวข้อ/สินค้าใหญ่ ไม่ใส่ทุก jump cut)

## 2) text — ข้อความบนจอ (เฮดไลน์, หัวข้อแบรนด์/รุ่น, คำเน้นเด้ง kinetic, ป้ายโน้ต, ป้ายตัดสิน, ป้ายราคา, CTA)
- preset:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role !== "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}
- position: top | upper | center | lower | bottom (หรือ custom + x,y เป็น %)
- **กฎเหล็กเรื่องอีโมจิในข้อความวิดีโอ:**
  * **หลีกเลี่ยงการใส่อีโมจิประดับในข้อความ!** คลิปที่ตัดต่อมืออาชีพจริงแทบไม่ใส่อีโมจิรกจอ
  * ถ้าต้องการเน้นอารมณ์ให้ใช้เครื่องหมายแทน เช่น "!!!", "?!", ">,<", "..", "~" (เช่น "หอมมาก!!!", "พูดผิด >,<", "คนทักเยอะมาก..")
  * อนุญาตอีโมจิได้เฉพาะตัวที่สื่อความหมายตรงตัวและจำเป็นจริง ๆ เท่านั้น (เช่น ❤️ ⭐ 🎄) สูงสุดไม่เกิน 1 ตัว และไม่เกิน 1–2 จุดทั้งคลิป
- **แอนิเมชันข้อความ (Text Animation — เลือกให้ตรงอารมณ์และ textEnergy ที่ผู้ใช้เลือก!):**
  * แนวเรียบหรูคลีน (minimal-clean): tracking-in, rise-blur, fade, blur-in, split-in, typewriter (หรือ none ถ้าอยากให้ขึ้นนิ่งเรียบ) · motion ส่วนใหญ่ none
  * แนว KOL กำลังดี (balanced-kol): หัวข้อสินค้า tracking-in/slide-up, คำเน้นเด้ง letter-pop/pop/elastic/wave, ป้ายโน้ต swing/drop/flip-in, คำตัดสิน stamp · motion เบา ๆ (float/sway)
  * แนวจัดเต็มสนุกเด้ง (lively-kinetic): letter-pop, word-pop, wave, elastic, scale-bounce, stamp, shake-in, glitch-in (ตอนมุก/หักมุม) + motion (float, sway, pulse, heartbeat, jitter)
- motion: ${Object.entries(MOTION_LABELS)
  .map(([k, v]) => `${k}=${v}`)
  .join(", ")}
- underline: true = ขีดเส้นใต้บรรทัดสุดท้าย (ชื่อรุ่นสินค้าแบบนิตยสาร) · arc: โค้งข้อความบรรทัดเดียว 25–70 องศา (คำสั้นเหนือสินค้า/หัว เช่น "ตุนไว้เยอะ")
- rotation: องศาเอียง (-25 ถึง +25; ใส่ -8..+8 ให้คำเน้นเด้ง kinetic หรือป้ายโน้ตเอียงสลับซ้ายขวา)
- ปรับได้: font, size (px บนเฟรมกว้าง 1080; เฮดไลน์ 70–96, คำเด้งสั้น 80–96, หัวข้อสินค้า 66–80, ป้ายโน้ต 40–48), color, background, highlights (คำที่เป็นสีเน้น), animationIn/animationOut
- **ห้ามขึ้นข้อความชื่อเรื่อง/ชื่อสินค้าซ้ำซ้อนกัน 2 ชิ้นในเวลาเดียวกัน!** (เช่น อย่าใส่ทั้ง title และ product-header ที่มีข้อความเดียวกันพร้อมกันตอน 0:00)
- ทริคระดับโปร:
  * หัวข้อสินค้า (product-header / product-luxury): ใช้ "\\n" แยกแบรนด์กับรุ่น เช่น "1 Dior\\nAddict Rosy Glow" (highlights=["1"]) หรือ "Creed\\nMillésime Impérial" (animationIn="tracking-in")
  * คำเน้นเด้ง (keyword-pop / verdict-yes / verdict-no): 1–3 คำสั้นชัด ("แพง!", "หอมสะอาด", "ซ้ำ!!!", "ไม่ซ้ำ", "หนุ่มเสื้อลินิน", "หาดู๊ปยาก") แสดง 0.7–1.6 วิ สลับตำแหน่ง/เอียงมุม (-8°..+8°) และ**กระจายให้ทั่วทั้งคลิป (ต้น-กลาง-ท้าย)** อย่ากระจุกแค่ 10 วินาทีแรก!
  * ป้ายโน้ต (badge-note): โน้ตกลิ่นหรือขยายความสั้น ๆ แบบไม่มีอีโมจิรก ("แป้งหอมสะอาด · สดชื่น", "แบบโนสปอน!!", "Cedarwood · Musk · Ambergris")

## 3) captions — ซับจากเสียงพูด
- **ตรวจโหมดซับจาก UserPreferences/บรีฟเสมอ!**
  * ถ้า captionMode="selective-focus" (สไตล์ KOL มือโปร — ไม่ทำซับพรืดทั้งคลิป):
    - ห้ามใส่ op captions แบบเหมาทั้ง transcript!
    - ใช้ op text (product-header/product-luxury, keyword-pop, badge-note, verdict-yes/no) ขึ้นเฉพาะจุดที่อยากเน้นหรือขยายความกระจายทั่วทั้งคลิป (ราว 1 ชิ้นทุก 4–8 วิ) และอาจเสริม captionLines เฉพาะ 3–6 ประโยคเด็ดมาก ๆ (ไม่เกิน 25% ของคลิป)
  * ถ้า captionMode="full-punchy" หรือ "full-clean": ใส่ op captions 1 ตัวครอบทั้งคลิป (timeRef=timeline, start=0, end=ความยาวรวม, captionLines ว่างไว้เพื่อให้ระบบสร้างจาก transcript อัตโนมัติ)
  * ถ้า captionMode="none": ไม่ใส่ op captions เลย (ใส่ได้เฉพาะหัวข้อสินค้าถ้าจำเป็น)
- preset ซับ:
${Object.entries(TEXT_PRESETS)
  .filter(([, p]) => p.role === "caption")
  .map(([k, p]) => `  - ${k}: ${p.label} — ${p.desc}`)
  .join("\n")}
- highlights = คีย์เวิร์ดที่จะเป็นสีเน้นทุกครั้งที่ปรากฏ
- maxCharsPerLine: สไตล์ KOL (caption-punchy) แนะนำ 10–14 ตัวอักษร · มาตรฐาน 14–18 ตัวอักษร

## 4) sfx — คลัง Free Sound Effects จริง (JSON Metadata ทั้งก้อน — ใช้ได้เฉพาะ id ใน SFX_CATALOG_JSON เท่านั้น!)
หลักออกแบบเสียงระดับมือตัดต่อ TikTok (4 ชั้นเสียง + Audio-Visual Sync):
- **กฎซิงค์ภาพ-เสียง:** เมื่อ sfxIntensityPct > 0 วาง op sfx ที่เวลา start เดียวกับ op text สำคัญ / การขึ้นภาพประกอบ / การขึ้นคลิปรอง / จังหวะซูม เพื่อให้เสียงกับภาพล็อกสายตาคนดูพร้อมกัน และ**กระจายเสียงให้สม่ำเสมอทั้งคลิป (ต้น-กลาง-ท้าย)** ห้ามใส่แค่ 10 วิแรกแล้วเงียบยาว!
- สัดส่วนตาม sfxIntensityPct ที่ผู้ใช้เลือก:
  * 0% (none): ห้ามใส่ op sfx เลย
  * 10–25% (subtle-smooth / key-headers): 2–4 จุด/นาที — เฉพาะหัวข้อแบรนด์/ฮุกหลัก และภาพประกอบสำคัญ ด้วยเสียงนุ่ม (tiktok-sparkle-chime, swoosh-smooth, click-soft, pop-cute-2)
  * 30–55% (balanced-kol / important-texts): 6–10 จุด/นาที — หัวข้อสินค้า + คำเน้นเด้งสำคัญ ~50–60% + ภาพประกอบ/คลิปรอง + ป้ายสรุป/CTA
  * 60–80% (fun-energetic / almost-all-texts): 11–16 จุด/นาที — แทบทุกข้อความสำคัญ คำเด้ง เปรียบเทียบ โน้ตกลิ่น ภาพประกอบ คลิปรอง มุก และซูม กระจายครบตลอดความยาวคลิป
  * 85–100% (extreme-viral): 17–24+ จุด/นาที — จัดเต็มสุดโต่งเกือบทุกข้อความที่ขึ้นจอ ทุกมุก และทุกจังหวะเปลี่ยนช็อต
- จับคู่ชนิดเสียง (ใช้เฉพาะ id จริงด้านล่าง ห้ามคิดชื่อ id เอง!):
  * ชั้น 1 (คำเน้นเด้ง / ป้ายโน้ต / ภาพประกอบโผล่): pop-clean (สั้นคม 0.19s ใช้บ่อยสุด!), click-ui (0.19s เนียนมาก), pop-cute-1, pop-cute-2 (นุ่มหรู/มินิมอล), point-bloop (น่ารัก/ชี้จุด)
  * ชั้น 2 (หัวข้อสินค้า / คำชม / จุดพีค / CTA): tiktok-sparkle-chime (หรู/น้ำหอม/บิวตี้), tiktok-pop-chime (เปิดตัวสินค้า/ข้อใหม่), ding-crisp (จุดเด่น/ข้อดี/ตัวเลข), bell-clear (ราคา/CTA ท้ายคลิป), tiktok-boom-bling (เฉลยตัวโปรด/ฮุกใหญ่ ใช้ 1–2 ครั้งต่อคลิป)
  * ชั้น 3 (เปลี่ยนฉาก / เปลี่ยนสินค้า / คลิปรองโผล่): swoosh-smooth (ละมุน/หรู), whoosh-snap (คมทันสมัย), swoosh-fast (เร็วสนุก), zoom-whoosh (ซูมเข้าลึก), camera-flash (ชูขวด/Packshot)
  * ชั้น 4 (มุกตลก / ข้อติ / หักมุม / "ไม่ซ้ำ"): punch-hit (กระแทกมุก), glitch-digital (พูดผิด/สะดุด/หักมุม), bass-drop (คำตัดสินจริงจัง/"ไม่ซ้ำ"), shock-sting (คำเตือน/พลิกล็อก)
- ระยะห่าง: วางคู่จังหวะเปรียบเทียบ/ลิสต์ติดกันห่าง 0.5–1.2 วิได้ (เช่น กุหลาบ → ราสป์เบอร์รี → พริกไทย) · สำหรับเสียง whoosh/swoosh ระบบทำ Audio Bridge (-80ms) คร่อมรอยตัดให้เอง · ใช้ volume ใกล้เคียง recommendedVolume (0.35–0.52) ไม่กลบเสียงพูด

SFX_CATALOG_JSON:
${sfxCatalogPromptJson()}

## 5) music — เพลงประกอบ (soundId) ปลอดลิขสิทธิ์ วนซ้ำอัตโนมัติ
${MUSIC_LIBRARY.map((m) => `- ${m.id}: ${m.bpm} BPM, พลัง ${m.energy} — ${m.use}`).join("\n")}
- timeRef=timeline start=0 end=ความยาวทั้งหมด · volume 0.08–0.14 และ duck=true
- **สำคัญ:** ถ้าฟุตเทจต้นฉบับมีเพลงคลออยู่แล้ว (hasExistingMusic=true) ห้ามวาง op music ซ้อนทับ เว้นแต่ผู้ใช้สั่งให้ใส่เพลงใหม่ชัด ๆ

## 6) zoom — ซูมเน้น (punch-in) บนแทร็กหลัก
- scale 1.10–1.25, focusX/focusY (%) = จุดที่จะซูมเข้า (หน้า หรือ สินค้า) · ยาว 0.8–2.8 วิ

## 7) sticker — สติกเกอร์อีโมจิ (ใช้เท่าที่จำเป็นจริง ๆ 0–2 ชิ้น เช่น ❤️ ⭐ 🎄 ตามโทนคลิป อย่าวางรก)

## 8) image — ภาพประกอบ (ค้นจากคลังภาพฟรี หรือ AI วาดตามที่ผู้ใช้เปิด)
- ใช้เมื่อ UserPreferences.illustrations.use = true หรือคลิปตัวอย่างมีภาพประกอบ (หรือวางรูปของผู้ใช้ด้วย pictureId)
- **คิดให้ครบทั้ง 2 แบบของภาพประกอบ:**
  1. วัตถุ/ส่วนผสม/โน้ตกลิ่น/สินค้า/สถานที่ (เช่น ผลราสป์เบอร์รี, กุหลาบ, ไม้ซีดาร์, ทะเล)
  2. **ภาพจินตนาการ/บุคลิกคน/ฉากที่ผู้พูดบรรยายชัด ๆ** (เช่น พูดว่า "ภาพที่ลอยนึกขึ้นมาเลยคือ หนุ่มใส่เสื้อลินินสีขาว" → imageSubject="person", imageQuery="man white linen shirt", imagePrompt="refined man wearing a crisp white linen shirt by the ocean, soft sunlit portrait, editorial style, no text" หรือ "เหมือนนั่งบนขอนไม้ริมทะเล" → imageSubject="scene", imageQuery="beach driftwood ocean"!)
- imageQuery = คำค้นภาษาอังกฤษสั้นชัด 2–3 คำ ไม่มีชื่อแบรนด์ · imagePrompt = คำบรรยายภาษาอังกฤษละเอียด (ใส่เสมอเมื่ออนุญาตให้ AI วาดภาพ)
- imageSubject: product | ingredient | object | food | place | person | icon | scene · imageLook: ${Object.keys(IMAGE_LOOKS).join(" | ")}
- frame: ${Object.entries(FRAME_LABELS)
  .map(([k, v]) => `${k}=${v}`)
  .join(", ")}
- scale = 0.24–0.44 · วางข้างข้อความ/มุมว่าง หลบหน้าคน · ค้าง 1.5–3.5 วิ · ซิงค์กับเสียง pop-clean / pop-cute-2 ตอนโผล่ถ้า sfxIntensityPct ≥ 25%

## 9) effect — เลเยอร์เอฟเฟกต์ทับทั้งจอ
${Object.entries(EFFECT_LABELS)
  .map(([k, v]) => `- ${k}: ${v}`)
  .join("\n")}
- intensity 0–1 · flash 0.2–0.35 วิ ตอนเปลี่ยนช็อต · glow อ่อน ๆ กับบิวตี้/น้ำหอม

## 10) overlay — คลิปฟุตเทจรองของผู้ใช้ (B-roll / ซ้อนในเฟรม PiP / แบ่งครึ่งจอ — ใช้เมื่อมี userOverlays เท่านั้น!)
- overlayId: id จาก userOverlays · overlayMode: ${OVERLAY_LAYOUTS.join(" | ")}
  * pip = แปะซ้อนในเฟรมเดียวกันคนละเลเยอร์ (กรอบมุมโค้งมน เงานุ่ม เห็นทั้งคนพูดหลักและคลิปรองพร้อมกัน)
  * cutaway = สลับขึ้นเต็มจอแยกเฟรม (เสียงคนพูดหลักยังเดินต่อเนียน ๆ เหมาะกับ B-roll ฉากสาธิต/อาบน้ำ/เทชา)
  * split = แบ่งครึ่งจอบน-ล่าง (คลิปรองครึ่งบน คนพูดหลักครึ่งล่าง)
- clipFrom / clipTo: ช่วงวินาทีในคลิปรองที่จะดึงมาเล่น · muteOverlay: true (ปิดเสียงคลิปรองเพื่อให้เสียงคนพูดหลักชัด)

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
- ตำแหน่งชื่อ: top≈16%, upper≈27%, center=50%, lower≈66%, bottom≈76% ของความสูง
- ห้ามวางข้อความที่ y < 8% หรือ y > 82% (ชน UI แอป) และ x > 86% (ปุ่มไลก์/แชร์ด้านขวา)
- อย่าวางข้อความทับหน้า: ดู faceRegion ของฉากนั้น แล้ววางฝั่งตรงข้าม`);
  return lines.join("\n");
}

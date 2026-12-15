/**
 * Style reference: a clip the creator already edited and liked.
 *
 *   reference video ─▶ /v1/ai/style-reference ─▶ StyleDNA
 *   StyleDNA ─▶ styleToPreferences() ─▶ UserPreferences (same contract the Q&A produces)
 *
 * Shared by the frontend and the backend (backend keeps a synced copy in src/shared/ai).
 */
import { FONT_META } from "../editor/font-meta";
import { ANIMATION_LABELS, FILTER_PRESETS, MOTION_LABELS, TEXT_PRESETS, TRANSITION_LABELS } from "../editor/presets";
import { IMAGE_FRAMES, IMAGE_LOOKS, LOOP_MOTIONS, STYLE_PRESETS, type CreativeBrief, type IllustrationPrefs, type ImageLook, type StylePreset, type UserPreferences } from "./contracts";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const num = (description?: string) => ({ type: "number", ...(description ? { description } : {}) });
const bool = (description?: string) => ({ type: "boolean", ...(description ? { description } : {}) });
const en = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const arr = (items: object, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, object>, required: string[] = Object.keys(properties)) => ({ type: "object", properties, required });

export const TEXT_ROLES = ["headline", "keyword", "product-header", "caption", "badge", "price", "cta"] as const;
export type TextRole = (typeof TEXT_ROLES)[number];
const PLACES = ["top", "upper", "center", "lower", "bottom", "near-subject", "left", "right", "varied"] as const;

/** one thing that appeared on screen in the reference (the evidence the rest is read from) */
export interface StyleObservation {
  at: number;
  kind: "text" | "picture" | "sticker";
  content: string;
  role: TextRole | "illustration";
  position: (typeof PLACES)[number];
  entrance: string;
  idle: string;
  rotation: number;
  curved: boolean;
  underline: boolean;
  look: string;
}

/** how one kind of on-screen text looks and moves in the reference */
export interface TextRoleStyle {
  role: TextRole;
  /** closest editor preset */
  preset: string;
  font: string;
  color: string;
  highlightColor: string;
  strokeColor: string;
  /** "none" or #RRGGBB */
  background: string;
  size: "s" | "m" | "l" | "xl";
  position: (typeof PLACES)[number];
  /** typical tilt in degrees (absolute) */
  rotation: number;
  /** tilt changes from one appearance to the next (left / right) */
  rotationVaries: boolean;
  animationIn: string;
  animationOut: string;
  motion: string;
  underline: boolean;
  arc: number;
  letterSpacing: "tight" | "normal" | "wide";
  example: string;
}

export interface StyleIllustrations {
  used: boolean;
  look: ImageLook;
  frame: (typeof IMAGE_FRAMES)[number];
  subjects: string[];
  placement: "top" | "beside-text" | "near-subject" | "corners" | "varied";
  /** when pictures show up, e.g. "every time a scent note is named" */
  trigger: string;
  perMinute: number;
  animationIn: string;
  motion: string;
  holdSeconds: number;
}

export interface StyleDNA {
  /** every on-screen text / picture the reader saw, in time order (optional on styles saved before this existed) */
  observations?: StyleObservation[];
  textRoles?: TextRoleStyle[];
  illustrations?: StyleIllustrations;
  /** what the creator will read back, plain Thai, no emoji */
  summary: string;
  tone: string;
  contentFormat: string;
  stylePreset: StylePreset;
  aspectRatio: CreativeBrief["aspectRatio"];
  pacing: { avgShotSeconds: number; cutStyle: "jump-tight" | "natural" | "montage"; keepsPauses: boolean };
  captions: {
    mode: UserPreferences["captionMode"];
    position: "top" | "middle" | "bottom";
    maxWordsPerLine: number;
    emphasisStyle: string;
  };
  text: {
    font: string;
    primaryColor: string;
    highlightColor: string;
    strokeColor: string;
    backgroundBox: boolean;
    animationIn: string;
    headerStyle: string;
    emojiUse: "none" | "light" | "heavy";
  };
  overlays: { productHeaders: boolean; keywordPops: boolean; badges: boolean; priceTags: boolean; stickers: boolean };
  audio: {
    musicMode: UserPreferences["musicMode"];
    musicMood: string;
    sfxIntensityPct: number;
    sfxTypes: string[];
    voiceFirst: boolean;
  };
  visual: { zoomPunchIns: "none" | "some" | "frequent"; transitions: string[]; filterPreset: string; colorLook: string };
  hook: string;
  cta: string;
  structure: string[];
  avoid: string[];
  plannerDirectives: string[];
  /** 0..1 — how sure the model is; low when the reference is short or unedited */
  confidence: number;
}

const ANIMS = Object.keys(ANIMATION_LABELS);
export const STYLE_DNA_SCHEMA = obj({
  observations: arr(
    obj({
      at: num("วินาทีที่ขึ้นจอ"),
      kind: en(["text", "picture", "sticker"]),
      content: str("ข้อความที่เห็น (ตามจริง) หรือสิ่งที่อยู่ในภาพ เช่น 'ขวดน้ำหอมไดคัท' 'ผลราสป์เบอร์รี'"),
      role: en([...TEXT_ROLES, "illustration"], "headline=หัวเรื่อง, keyword=คำเน้นเด้ง, product-header=ชื่อสินค้า/ลำดับ, caption=ซับ, badge=ป้ายโน้ต, price=ราคา, cta=ชวนกด, illustration=ภาพประกอบ"),
      position: en(PLACES),
      entrance: en(ANIMS, "ขึ้นจอยังไง ดูหลายเฟรมติดกัน: typewriter=ขึ้นทีละตัว, letter-pop=เด้งทีละตัว, word-pop=เด้งทีละคำ, wave=คลื่นทีละตัว, pop/elastic/scale-bounce=เด้งทั้งก้อน, stamp=ปั๊มกระแทก, tracking-in=ช่องไฟบีบเข้า, rise-blur/blur-in=ลอยชัดจากเบลอ, swing=แกว่งเข้า, drop=ตกลงมา, split-in/wipe=เปิดม่าน/ปาด, flip-in=พลิกขึ้น, glitch-in/shake-in=กลิตช์/สั่น, slide-*=สไลด์, none=โผล่เฉย ๆ"),
      idle: en(LOOP_MOTIONS, "ระหว่างอยู่บนจอขยับไหม: none=นิ่งสนิท, float=ลอยขึ้นลง, sway=โยก, pulse=ตุ้บ ๆ, heartbeat=เต้นเป็นจังหวะ, wiggle=ดุ๊กดิ๊ก, jitter=สั่นมือวาด, spin=หมุน"),
      rotation: num("องศาเอียง (- ซ้าย, + ขวา, 0 = ตรง)"),
      curved: bool("ตัวหนังสือโค้งเป็นวงไหม"),
      underline: bool("มีเส้นใต้ไหม"),
      look: str("หน้าตาสั้น ๆ: ฟอนต์หนา/บาง/มีหัว/ลายมือ สีตัว สีขอบ กล่องพื้นหลัง ขนาด"),
    }),
    "ทุกข้อความ ภาพ และสติกเกอร์ที่ขึ้นจอ เรียงตามเวลา (สูงสุด 40 รายการ) ดูให้ครบก่อนสรุปข้ออื่น",
  ),
  textRoles: arr(
    obj({
      role: en(TEXT_ROLES),
      preset: en(Object.keys(TEXT_PRESETS), "พรีเซ็ตข้อความในคลังที่ใกล้ที่สุด"),
      font: en(Object.keys(FONT_META), "ฟอนต์ในคลังที่ใกล้ที่สุด"),
      color: str("#RRGGBB"),
      highlightColor: str("#RRGGBB"),
      strokeColor: str("#RRGGBB หรือ none"),
      background: str("none หรือ #RRGGBB ของกล่องพื้นหลัง"),
      size: en(["s", "m", "l", "xl"]),
      position: en(PLACES),
      rotation: num("องศาเอียงที่ใช้บ่อย (ค่าบวก)"),
      rotationVaries: bool("แต่ละครั้งเอียงไม่เหมือนกัน สลับซ้ายขวา"),
      animationIn: en(ANIMS),
      animationOut: en(ANIMS),
      motion: en(LOOP_MOTIONS),
      underline: bool(),
      arc: num("องศาความโค้ง 0 = ตรง, + โค้งขึ้น"),
      letterSpacing: en(["tight", "normal", "wide"]),
      example: str("ตัวอย่างข้อความจริงจากคลิป"),
    }),
    "สรุปแต่ละประเภทข้อความที่มีจริงในคลิป (ใส่เฉพาะประเภทที่เห็น)",
  ),
  illustrations: obj({
    used: bool("มีภาพประกอบ/ภาพไดคัทของสิ่งที่พูดถึงไหม (ไม่นับอีโมจิ)"),
    look: en(Object.keys(IMAGE_LOOKS)),
    frame: en(IMAGE_FRAMES, "outline=ขอบขาวไดคัท, shadow=เงา, torn=กระดาษฉีก, circle=วงกลม, polaroid=โพลารอยด์, none=ไม่มีกรอบ"),
    subjects: arr(str(), "เป็นภาพของอะไร เช่น product, ingredient, food, person"),
    placement: en(["top", "beside-text", "near-subject", "corners", "varied"]),
    trigger: str("ขึ้นตอนไหน เช่น 'ทุกครั้งที่พูดชื่อโน้ตกลิ่น ขึ้นทีละภาพ'"),
    perMinute: num("จำนวนภาพต่อนาทีโดยประมาณ"),
    animationIn: en(ANIMS),
    motion: en(LOOP_MOTIONS),
    holdSeconds: num("ค้างบนจอกี่วินาที"),
  }),
  summary: str("สรุปสไตล์ของคลิปนี้ให้เจ้าของคลิปอ่าน 1-2 ประโยค ภาษาไทยธรรมดา ห้ามอีโมจิ ห้ามพูดถึง AI หรือขั้นตอนหลังบ้าน"),
  tone: str("โทนและบุคลิกการเล่า เช่น 'เพื่อนเล่าให้ฟัง ขำ ๆ ไม่ขายจ๋า'"),
  contentFormat: str("รูปแบบเนื้อหา เช่น 'รีวิวเปรียบเทียบทีละตัว' 'ก่อน-หลังใช้' 'ป้ายยาตัวเดียวจบ'"),
  stylePreset: en(Object.keys(STYLE_PRESETS), "พรีเซ็ตที่ใกล้ที่สุด"),
  aspectRatio: en(["9:16", "3:4", "1:1", "4:5", "16:9"]),
  pacing: obj({
    avgShotSeconds: num("ความยาวเฉลี่ยของแต่ละช็อต (วินาที) ประมาณจากการนับรอยตัด"),
    cutStyle: en(["jump-tight", "natural", "montage"], "jump-tight = ตัดเงียบเข้ม ต่อคำพูดชิด, natural = เก็บจังหวะหายใจ, montage = ร้อยภาพตามเพลง"),
    keepsPauses: bool("เก็บช่วงหยุดคิด/มุกพูดผิดไว้ไหม"),
  }),
  captions: obj({
    mode: en(["selective-focus", "full-punchy", "full-clean", "none"], "selective-focus = ขึ้นเฉพาะคำสำคัญ, full-punchy = ซับทุกประโยคสั้นเร็ว, full-clean = ซับเต็มเรียบ"),
    position: en(["top", "middle", "bottom"]),
    maxWordsPerLine: num("คำต่อบรรทัดโดยประมาณ"),
    emphasisStyle: str("วิธีเน้นคำ เช่น 'เปลี่ยนสีคำสำคัญเป็นเหลือง' 'คำใหญ่เอียงมุม'"),
  }),
  text: obj({
    font: en(Object.keys(FONT_META), "ฟอนต์ในคลังที่ใกล้เคียงที่สุด"),
    primaryColor: str("สีตัวอักษรหลัก #RRGGBB"),
    highlightColor: str("สีคำเน้น #RRGGBB"),
    strokeColor: str("สีขอบตัวอักษร #RRGGBB"),
    backgroundBox: bool("มีกล่องพื้นหลังหลังข้อความไหม"),
    animationIn: en(Object.keys(ANIMATION_LABELS), "แอนิเมชันข้อความตอนเข้าที่เห็นบ่อยสุด"),
    headerStyle: str("หน้าตาหัวข้อ/ชื่อสินค้า ถ้ามี"),
    emojiUse: en(["none", "light", "heavy"]),
  }),
  overlays: obj({
    productHeaders: bool("มีหัวข้อชื่อสินค้า/ลำดับ"),
    keywordPops: bool("มีคำเน้นเด้งขึ้นจอ"),
    badges: bool("มีป้ายโน้ต/ป้ายแซว"),
    priceTags: bool("มีป้ายราคา/โปร"),
    stickers: bool("มีสติกเกอร์/อีโมจิลอย"),
  }),
  audio: obj({
    musicMode: en(["none", "subtle-bed", "upbeat"]),
    musicMood: str("อารมณ์เพลง ถ้ามี"),
    sfxIntensityPct: num("ความถี่เสียงเอฟเฟกต์ 0-100 (0 = ไม่มี, 45 = พอดีสาย KOL, 90 = แทบทุกข้อความ)"),
    sfxTypes: arr(str(), "ชนิดเสียงที่ได้ยิน เช่น pop, whoosh, ding"),
    voiceFirst: bool("เสียงพูดนำ เพลงเบาอยู่ข้างหลัง"),
  }),
  visual: obj({
    zoomPunchIns: en(["none", "some", "frequent"]),
    transitions: arr(en(Object.keys(TRANSITION_LABELS)), "ทรานสิชันที่ใช้"),
    filterPreset: en(Object.keys(FILTER_PRESETS), "โทนสีที่ใกล้ที่สุด"),
    colorLook: str("บรรยายโทนภาพสั้น ๆ"),
  }),
  hook: str("ฮุก 3 วินาทีแรกทำแบบไหน"),
  cta: str("ปิดคลิปแบบไหน ถ้าไม่มีให้ตอบว่าไม่มี"),
  structure: arr(str(), "ลำดับจังหวะของคลิป 3-6 ข้อ"),
  avoid: arr(str(), "สิ่งที่เจ้าของคลิปไม่ทำ/เลี่ยง เช่น ไม่ใส่เพลง ไม่ซูม"),
  plannerDirectives: arr(str(), "คำสั่งชัด ๆ 5-10 ข้อให้มือตัดต่อทำตามเพื่อให้คลิปใหม่ออกมาสไตล์เดียวกัน"),
  confidence: num("0-1 ความมั่นใจ ต่ำถ้าคลิปสั้นหรือแทบไม่ได้ตัดต่อ"),
});

/** Turns a style reference into the same preference contract the Q&A produces. */
export function styleToPreferences(dna: StyleDNA, note?: string): UserPreferences {
  const pct = Math.max(0, Math.min(100, Math.round(dna.audio.sfxIntensityPct)));
  const sfxStyle: UserPreferences["sfxStyle"] =
    pct <= 0 ? "none" : pct <= 25 ? "subtle-smooth" : pct <= 55 ? "balanced-kol" : pct <= 80 ? "fun-energetic" : "extreme-viral";
  const textSfxSync: UserPreferences["textSfxSync"] = pct <= 0 ? "none" : pct <= 25 ? "key-headers" : pct <= 60 ? "important-texts" : "almost-all-texts";
  const pacingStyle: UserPreferences["pacingStyle"] =
    dna.pacing.cutStyle === "jump-tight" ? (dna.pacing.avgShotSeconds < 1.6 ? "ultra-fast" : "tight-kol") : "natural";
  const pacingTightnessPct =
    dna.pacing.cutStyle === "natural" ? (dna.pacing.keepsPauses ? 15 : 30) : dna.pacing.avgShotSeconds < 1.6 ? 80 : 55;
  const livelyAnims = new Set(["letter-pop", "word-pop", "wave", "elastic", "scale-bounce", "stamp", "bounce", "swing", "drop", "glitch-in", "shake-in"]);
  const hasLively = livelyAnims.has(dna.text.animationIn) || (dna.textRoles ?? []).some((r) => livelyAnims.has(r.animationIn));
  const textEnergy: UserPreferences["textEnergy"] =
    !hasLively && dna.audio.sfxIntensityPct <= 35 ? "minimal-clean" : hasLively && dna.audio.sfxIntensityPct >= 55 ? "lively-kinetic" : "balanced-kol";
  const directives = [
    `เลียนแบบสไตล์คลิปตัวอย่างของผู้ใช้: ${dna.summary}`,
    `ฟอนต์ ${dna.text.font} สีหลัก ${dna.text.primaryColor} สีเน้น ${dna.text.highlightColor} ขอบ ${dna.text.strokeColor}${dna.text.backgroundBox ? " มีกล่องพื้นหลัง" : ""} แอนิเมชันเข้า ${dna.text.animationIn}`,
    `ซับวางตำแหน่ง ${dna.captions.position} ไม่เกิน ${dna.captions.maxWordsPerLine} คำต่อบรรทัด เน้นคำแบบ: ${dna.captions.emphasisStyle}`,
    `โทนภาพ ${dna.visual.filterPreset} · ซูม ${dna.visual.zoomPunchIns} · ทรานสิชัน ${dna.visual.transitions.join(", ") || "ตัดตรง"}`,
    `ฮุก: ${dna.hook}`,
    ...roleDirectives(dna),
    ...illustrationDirectives(dna),
    ...dna.plannerDirectives,
    ...dna.avoid.map((a) => `ห้าม: ${a}`),
    ...(note ? [`ผู้ใช้สั่งเพิ่ม: ${note}`] : []),
  ];
  return {
    summaryForUser: dna.summary,
    summaryForPlanner: directives.join(" | "),
    captionMode: dna.captions.mode,
    textEnergy,
    sfxIntensityPct: pct,
    sfxStyle,
    textSfxSync,
    musicMode: dna.audio.musicMode,
    pacingTightnessPct,
    pacingStyle,
    keepFunnyMoments: dna.pacing.keepsPauses,
    directives,
    illustrations: styleIllustrationPrefs(dna),
  };
}

const ROLE_TH: Record<TextRole, string> = {
  headline: "หัวเรื่อง",
  keyword: "คำเน้นเด้ง",
  "product-header": "ชื่อสินค้า",
  caption: "ซับ",
  badge: "ป้ายโน้ต",
  price: "ป้ายราคา",
  cta: "ชวนกด",
};

function roleDirectives(dna: StyleDNA): string[] {
  return (dna.textRoles ?? []).map((r) => {
    const bits = [
      `preset ${r.preset}`,
      `animationIn ${r.animationIn}`,
      r.motion !== "none" ? `motion ${r.motion} (ขยับตลอดตอนอยู่บนจอ)` : "",
      r.rotation ? `เอียง ${r.rotationVaries ? "สลับ ±" : ""}${Math.round(r.rotation)}°` : "",
      r.underline ? "ขีดเส้นใต้" : "",
      r.arc ? `โค้ง ${Math.round(r.arc)}°` : "",
      `ตำแหน่ง ${r.position}`,
    ].filter(Boolean);
    return `${ROLE_TH[r.role] ?? r.role}: ${bits.join(" · ")} เช่น "${r.example}"`;
  });
}

function illustrationDirectives(dna: StyleDNA): string[] {
  const il = dna.illustrations;
  if (!il?.used) return [];
  return [
    `ใส่ภาพประกอบด้วย op image แบบ ${il.look} กรอบ ${il.frame} ${il.trigger} (~${Math.round(il.perMinute)} ภาพ/นาที ค้าง ${il.holdSeconds.toFixed(1)} วิ วาง ${il.placement} เข้าแบบ ${il.animationIn}${il.motion !== "none" ? ` แล้ว ${il.motion}` : ""})`,
  ];
}

/** what the reference says about illustrations, in the questions-step shape */
export function styleIllustrationPrefs(dna: StyleDNA): IllustrationPrefs | undefined {
  const il = dna.illustrations;
  if (!il) return undefined;
  return {
    use: il.used,
    look: il.look in IMAGE_LOOKS ? il.look : "photo-cutout",
    frame: (IMAGE_FRAMES as readonly string[]).includes(il.frame) ? il.frame : "outline",
    density: il.perMinute >= 6 ? "many" : il.perMinute >= 2 ? "some" : "few",
    subjects: il.subjects,
  };
}

/** which reference role an editor text preset plays */
export function roleOfPreset(preset: string): TextRole {
  if (preset.startsWith("caption")) return "caption";
  if (preset === "keyword-pop" || preset.startsWith("verdict")) return "keyword";
  if (preset.startsWith("product") || preset === "kol-card" || preset === "editorial-tag") return "product-header";
  if (preset === "badge-note" || preset === "label-chip" || preset === "kol-note" || preset === "kol-list") return "badge";
  if (preset === "price-tag") return "price";
  if (preset.startsWith("cta")) return "cta";
  return "headline";
}

export const motionLabel = (m: string) => MOTION_LABELS[m] ?? m;

/** Short line for UI chips: what the AI picked up from the reference. */
export function styleHighlights(dna: StyleDNA): string[] {
  const captions: Record<string, string> = {
    "selective-focus": "ขึ้นเฉพาะคำสำคัญ",
    "full-punchy": "ซับทุกประโยค จังหวะเร็ว",
    "full-clean": "ซับเต็ม เรียบ",
    none: "ไม่มีซับ",
  };
  const music: Record<string, string> = { none: "ไม่ใส่เพลง", "subtle-bed": "เพลงเบา ๆ หลังเสียงพูด", upbeat: "เพลงจังหวะสนุก" };
  return [
    `ช็อตละ ~${dna.pacing.avgShotSeconds.toFixed(1)} วิ`,
    captions[dna.captions.mode] ?? dna.captions.mode,
    `เสียงเอฟเฟกต์ ${Math.round(dna.audio.sfxIntensityPct)}%`,
    music[dna.audio.musicMode] ?? dna.audio.musicMode,
    FONT_META[dna.text.font as keyof typeof FONT_META]?.label ? `ฟอนต์ ${FONT_META[dna.text.font as keyof typeof FONT_META].label}` : "",
    FILTER_PRESETS[dna.visual.filterPreset]?.label ? `โทน${FILTER_PRESETS[dna.visual.filterPreset].label}` : "",
    ...movingText(dna),
    dna.illustrations?.used ? `มีภาพประกอบแบบ${IMAGE_LOOK_SHORT[dna.illustrations.look] ?? "ภาพ"}` : "",
  ].filter(Boolean);
}

const IMAGE_LOOK_SHORT: Record<string, string> = {
  "photo-cutout": "ภาพไดคัท",
  realistic: "ภาพจริง",
  cartoon: "การ์ตูน",
  painting: "ภาพวาด",
  "3d": "3D",
  "flat-icon": "ไอคอน",
};

function movingText(dna: StyleDNA): string[] {
  const roles = dna.textRoles ?? [];
  const anim = roles.find((r) => r.animationIn && r.animationIn !== "none" && r.animationIn !== "fade");
  const moving = roles.find((r) => r.motion && r.motion !== "none");
  return [
    anim ? `${ROLE_TH[anim.role]}ขึ้นแบบ${ANIMATION_LABELS[anim.animationIn] ?? anim.animationIn}` : "",
    moving ? `${ROLE_TH[moving.role]}${MOTION_LABELS[moving.motion] ?? ""}ตลอด` : "",
  ];
}

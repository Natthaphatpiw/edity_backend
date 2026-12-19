/**
 * Contracts between the pipeline stages. Shared by client and server.
 *
 *   user prompt ─▶ LLM1 refine ─▶ CreativeBrief
 *   video chunks ─▶ LLM1.5 analyze (parallel, per 2-min chunk) ─▶ ChunkAnalysis[] ─▶ merge ─▶ VideoUnderstanding
 *   brief + understanding + tool catalog ─▶ LLM2 plan ─▶ EditScript (draft, with "why" per step)
 *   draft + brief + understanding ─▶ LLM3 review/compile ─▶ EditScript (final) ─▶ validator ─▶ compiler ─▶ timeline
 *
 * All times inside analyses and plans are SOURCE seconds of a given asset unless
 * timeRef says otherwise. The deterministic compiler maps them onto the timeline.
 */

export const AI_TIERS = ["pro", "balanced"] as const;
export type AITier = (typeof AI_TIERS)[number];
export const DEFAULT_AI_TIER: AITier = "pro";

export const STYLE_PRESETS = {
  "kol-review": "รีวิว/ป้ายยาสไตล์ KOL มือโปร — การ์ดชื่อสินค้า 3 ชั้นด้านบน (เลข+แบรนด์+รุ่น), โน้ตสั้นไร้กล่องด้านล่าง (*เนื้อบางเบา* / #ซ้ำแน่นอน), ฮุกเหลืองอุ่น, เสียงพูดชัดนำ เอฟเฟกต์คมเฉพาะจังหวะสำคัญ",
  "beauty-glam": "บิวตี้/น้ำหอมคลีน Editorial — ตัวหนังสือขาวบางสะอาด เงานุ่ม ไร้กล่อง ไร้ขอบหนา แค่หัวเรื่องและป้ายชื่อแบรนด์/สีแบบไม่บังหน้า เสียงจริงคมชัด ลื่นหู",
  "teen-fast": "วัยรุ่นจังหวะสนุก — ตัดช่วงเงียบกระชับกำลังดี ฮุกเหลืองคม คำเน้นสั้นเด้งจังหวะมุก ซูมเน้นช็อตเด็ด เอฟเฟกต์พอสนุก",
  "tiktok-shop": "ขายของ TikTok Shop — ฮุกชัดใน 3 วิแรก หัวข้อสินค้า ป้ายราคา ปุ่ม CTA กดตะกร้า ตรวจคำเคลม อย./TikTok Shop",
  "honest-review": "รีวิวจริงใจ/ลิสต์รันข้อ — ตัดเฉพาะเดดแอร์ยาว เก็บจังหวะเล่าเรื่องธรรมชาติ ลิสต์รันข้อหรือโน้ตสะอาด ฟังสบายไม่ยัดเอฟเฟกต์",
  "lemon8-minimal": "มินิมอล Lemon8 — 3:4 ฟอนต์สะอาดบางหรือลายมือ เงานุ่มไร้กล่อง ไม่มีเสียงเอฟเฟกต์รก โทนภาพนุ่มนวล",
  custom: "กำหนดเองตามคำสั่ง",
} as const;
export type StylePreset = keyof typeof STYLE_PRESETS;

export interface CreativeBrief {
  refinedPrompt: string;
  contentType: "product-review" | "tiktok-shop" | "tutorial" | "vlog" | "unboxing" | "before-after" | "talking-head" | "other";
  product: { name: string; category: string; keyBenefits: string[]; price: string; promo: string };
  audience: string;
  platform: "tiktok" | "lemon8" | "reels" | "shorts" | "facebook" | "shopee";
  aspectRatio: "9:16" | "3:4" | "1:1" | "4:5" | "16:9";
  tone: string;
  stylePreset: StylePreset;
  pacing: {
    targetDurationSec: number; // 0 = keep natural length
    cutAggressiveness: "low" | "medium" | "high";
    minSilenceToCutSec: number;
    removeFillers: boolean;
    retakes: "keep-last" | "keep-best" | "keep-all";
  };
  hook: { strategy: string; titleIdeas: string[] };
  captions: { enabled: boolean; mode: "selective-focus" | "full-punchy" | "full-clean" | "none"; preset: string; highlightKeywords: string[]; maxCharsPerLine: number };
  overlays: { titlePreset: string; productHeaderPreset: string; showPrice: boolean; cta: string };
  audio: { music: string; musicVolume: number; sfxDensity: "none" | "low" | "medium" | "high" };
  visual: { filterPreset: string; zoomFrequency: "none" | "low" | "medium" | "high"; transitions: "none" | "subtle" | "energetic" };
  compliance: { disclosure: boolean; riskyClaimsToAvoid: string[] };
  assumptions: string[];
}

export interface TimedText {
  start: number;
  end: number;
  text: string;
}

export interface ChunkProduct {
  start: number;
  end: number;
  index: number;
  brand: string;
  name: string;
  notes: string[];
  verdict: string;
  note: string;
}

export interface ExistingTextRegion {
  start: number;
  end: number;
  text: string;
  region: "top" | "middle" | "bottom";
}

export interface ChunkAnalysis {
  summary: string;
  /** true when the raw footage already has background music playing under the speech */
  hasExistingMusic?: boolean;
  transcript: TimedText[];
  products: ChunkProduct[];
  existingText: ExistingTextRegion[];
  scenes: {
    start: number;
    end: number;
    description: string;
    shot: "talking-head" | "product-closeup" | "demo" | "b-roll" | "screen" | "other";
    productVisible: boolean;
    faceRegion: "top" | "middle" | "bottom" | "none";
    /**
     * left and right edge of what has to stay on screen (face + the thing being held up), 0–1000 from the
     * left of the picture. 0 and 0 = nothing in particular. Missing on analyses made before this was asked.
     */
    keepLeft?: number;
    keepRight?: number;
  }[];
  silenceReview: { start: number; end: number; verdict: "cut" | "keep" | "shorten"; reason: string }[];
  fillers: TimedText[];
  retakes: { start: number; end: number; reason: string }[];
  highlights: { start: number; end: number; why: string; score: number; hook: boolean }[];
  claims: { start: number; end: number; text: string; risk: "low" | "medium" | "high"; note: string }[];
}

export interface AssetUnderstanding extends ChunkAnalysis {
  assetId: string;
  assetName: string;
  duration: number;
  chunks: { start: number; end: number; ok: boolean }[];
  /** deterministic signal pass */
  signalSilences: { start: number; end: number }[];
}

export type VideoUnderstanding = AssetUnderstanding[];

export type OpTool = "text" | "captions" | "sfx" | "music" | "zoom" | "sticker" | "effect" | "image" | "overlay" | "move";

/** camera moves the "move" tool can write on the main footage (the editor's one-press techniques, plus parallax) */
export const MOVE_TECHNIQUES = ["punch-in", "punch-out", "slow-zoom", "reframe", "parallax"] as const;
export type MoveTechnique = (typeof MOVE_TECHNIQUES)[number];
/** speed that changes inside one segment (ids of SPEED_PRESETS in editor/speed.ts) */
export const SPEED_CURVE_IDS = ["montage", "hero", "bullet", "jump", "flash-in", "flash-out"] as const;
/** voices the editor can put on the speech (VOICES in editor/bake.ts) */
export const VOICE_IDS = ["high", "low", "robot", "phone", "echo"] as const;

/* ---------------- illustrations: the image tool ---------------- */
export type ImageProvider = "gemini" | "openai";
/** how an illustration should look (also what the user picks in the questions step) */
export const IMAGE_LOOKS = {
  "photo-cutout": "ภาพถ่ายจริงแบบไดคัท พื้นหลังโปร่ง เหมือนสติกเกอร์ตัดขอบ",
  realistic: "ภาพสมจริงเต็มกรอบ",
  cartoon: "การ์ตูนลายเส้นสดใส",
  painting: "ภาพวาดสีน้ำ / สีไม้",
  "3d": "3D น่ารัก แบบของเล่น",
  "flat-icon": "ไอคอนแบนเรียบง่าย",
} as const;
export type ImageLook = keyof typeof IMAGE_LOOKS;
export const IMAGE_FRAMES = ["none", "rounded", "outline", "shadow", "torn", "circle", "polaroid"] as const;
export const LOOP_MOTIONS = ["none", "float", "sway", "pulse", "heartbeat", "wiggle", "jitter", "spin"] as const;
export const IMAGE_SUBJECTS = ["product", "ingredient", "object", "food", "place", "person", "icon", "scene"] as const;

/** what the user chose about illustrations (questions step) or what the reference clip shows */
/** where illustrations come from: the free library, or drawn by one of the AI providers */
export type ImageSource = "library" | ImageProvider;

/** Creator-tuned style presets for the standalone AI Image Studio */
export const IMAGE_STUDIO_STYLES = {
  "editorial-photo": {
    label: "ภาพถ่าย Editorial คลีน",
    desc: "ภาพถ่ายสมจริง แสงธรรมชาติ โทนมินิมอลเหมือนภาพ Pinterest / นิตยสาร",
    look: "realistic" as ImageLook,
    transparent: false,
  },
  "mood-scene": {
    label: "ภาพบุคคล / ฟีลลิ่ง / ฉาก",
    desc: "ภาพคน ฉาก หรือบรรยากาศตามที่เล่าในคลิป เช่น หนุ่มเสื้อลินินริมทะเล",
    look: "realistic" as ImageLook,
    transparent: false,
  },
  "product-cutout": {
    label: "ไดคัทพื้นหลังโปร่ง",
    desc: "วัตถุ ส่วนผสม หรือโน้ตกลิ่นถ่ายสตูดิโอชัด พื้นหลังโปร่งพร้อมแปะบนคลิป",
    look: "photo-cutout" as ImageLook,
    transparent: true,
  },
  "cute-sticker": {
    label: "ภาพวาดน่ารัก (ไดคัท)",
    desc: "ลายเส้นสะอาดน่ารัก สไตล์สติกเกอร์ครีเอเตอร์ พื้นหลังโปร่ง",
    look: "cartoon" as ImageLook,
    transparent: true,
  },
  "3d-clean": {
    label: "3D คลีน (ไดคัท)",
    desc: "โมเดล 3D เงาสวยสไตล์มินิมอล พื้นหลังโปร่ง",
    look: "3d" as ImageLook,
    transparent: true,
  },
  watercolor: {
    label: "สีน้ำละมุน",
    desc: "ภาพวาดสีน้ำโทนอุ่นนุ่มนวล เหมาะคลิปรีวิวบิวตี้/Lemon8",
    look: "painting" as ImageLook,
    transparent: false,
  },
} as const;
export type ImageStudioStyle = keyof typeof IMAGE_STUDIO_STYLES;

export const IMAGE_STUDIO_ASPECTS = ["1:1", "3:4", "9:16", "4:3"] as const;
export type ImageStudioAspect = (typeof IMAGE_STUDIO_ASPECTS)[number];

/** short Thai names for the looks (labels on cards and chips) */
export const LOOK_NAMES: Record<ImageLook, string> = {
  "photo-cutout": "ภาพจริงไดคัท",
  realistic: "ภาพถ่ายเต็มกรอบ",
  cartoon: "การ์ตูน",
  painting: "ภาพวาดสีน้ำ",
  "3d": "3D น่ารัก",
  "flat-icon": "ไอคอนแบน",
};

/** looks the free library can actually serve (it has photos and drawings, not 3D or watercolour on demand) */
export const LIBRARY_LOOKS: ImageLook[] = ["realistic", "cartoon"];

/**
 * A small sample of each look, the same strawberry everywhere so the looks compare at a glance
 * (files in the web app's public/illustrations/). AI samples were drawn by each provider through
 * POST /v1/ai/image; library samples are CC0 (Suzy Hazelwood "Strawberry Food", rawpixel
 * "Strawberry collage element vector"), so they need no credit.
 */
export function lookSample(source: ImageSource, look: ImageLook): string | undefined {
  if (source === "library") {
    if (look === "realistic" || look === "photo-cutout") return "/illustrations/library-realistic.webp";
    if (look === "cartoon" || look === "flat-icon") return "/illustrations/library-cartoon.webp";
    return undefined;
  }
  return `/illustrations/${source}-${look}.webp`;
}

export interface IllustrationPrefs {
  use: boolean;
  look: ImageLook;
  frame: (typeof IMAGE_FRAMES)[number];
  /** how often: few = 1-3 per clip, some = when a new thing is named, many = most talking points */
  density: "few" | "some" | "many";
  /** kinds of things to illustrate, e.g. ingredient, product */
  subjects: string[];
}

/* ---------------- the user's own pictures ---------------- */
/** pictures a creator may hand over with one clip */
export const MAX_USER_PICTURES = 6;
export const PICTURE_KINDS = ["product", "screenshot", "chart", "promo", "person", "before-after", "logo", "scenery", "food", "document", "other"] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];
/**
 * How a picture sits in the frame:
 *   full    = takes the screen for a moment (a portrait picture fills it; a wide one spans the width)
 *   center  = crisp floating card right in center/lower-center (~54% width, like KOL reference/meme/before-after pop-ups)
 *   pip     = picture-in-picture, about 40% of the width, clear of the face and the captions
 *   side    = a card at the side, about a third of the width
 *   sticker = small, about a fifth of the width
 */
export const PICTURE_LAYOUTS = ["full", "center", "packshot", "pip", "side", "sticker"] as const;
export type PictureLayout = (typeof PICTURE_LAYOUTS)[number];

/** what Edity read from one picture (kept on the asset, so planning again reads nothing again) */
export interface PictureInfo {
  /** one line a creator can read: what this picture is */
  description: string;
  /** what is in it, concretely */
  shows: string;
  /** words readable in the picture, "" when there are none */
  text: string;
  kind: PictureKind;
  /** from the pixel size, not from the model */
  orientation: "portrait" | "landscape" | "square";
  /** still clear at a fifth of the screen width (one plain subject, no small print) */
  readsSmall: boolean;
  /** where the subject is inside the picture, 0-100 from the left / from the top (crops keep it in view) */
  focusX: number;
  focusY: number;
  /** optional placement/usage instruction typed by the user on upload (highest priority!) */
  userPrompt?: string;
}

/** one picture as the planner sees it */
export interface UserPicture extends PictureInfo {
  id: string;
  name: string;
  width: number;
  height: number;
}

/* ---------------- the user's own secondary overlay videos (B-roll / PiP) ---------------- */
export const MAX_USER_OVERLAYS = 4;
/**
 * How a secondary video clip is placed with the main footage:
 *   pip     = layered in-frame (picture-in-picture card with rounded frame, speaker stays visible)
 *   cutaway = full-screen B-roll clip on the overlay track while the main speaker's voice keeps playing
 *   split   = upper half frame showing the overlay clip, speaker stays visible in the lower half
 */
export const OVERLAY_LAYOUTS = ["pip", "cutaway", "split"] as const;
export type OverlayLayout = (typeof OVERLAY_LAYOUTS)[number];

/** what Edity read from one secondary overlay video clip (kept on the asset across re-plans) */
export interface OverlayClipInfo {
  /** one line a creator can read: what this clip shows (< 60 chars, no emoji) */
  description: string;
  /** concrete action/scenes visible in the clip (1-2 sentences) */
  shows: string;
  /** best highlight start inside the overlay clip (seconds) */
  bestStart: number;
  /** best highlight end inside the overlay clip (seconds) */
  bestEnd: number;
  orientation: "portrait" | "landscape" | "square";
  suggestedPlacement: OverlayLayout;
  /** short Thai cue of when it could fit */
  suggestedMoment: string;
  /** optional placement/usage instruction typed by the user on upload (highest priority!) */
  userPrompt?: string;
}

/** one secondary video clip as the planner & clarify stages see it */
export interface UserOverlay extends OverlayClipInfo {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
}

export interface PlanOp {
  tool: OpTool;
  why: string;
  timeRef: "source" | "timeline" | "end";
  assetId: string;
  start: number;
  end: number;
  text?: string;
  preset?: string;
  position?: "top" | "upper" | "center" | "lower" | "bottom" | "custom";
  x?: number;
  y?: number;
  rotation?: number;
  font?: string;
  size?: number;
  color?: string;
  background?: string;
  highlights?: string[];
  animationIn?: string;
  animationOut?: string;
  captionLines?: TimedText[];
  maxCharsPerLine?: number;
  soundId?: string;
  volume?: number;
  duck?: boolean;
  scale?: number;
  focusX?: number;
  focusY?: number;
  emoji?: string;
  effect?: string;
  intensity?: number;
  /** text / sticker / image: movement that keeps going while it is on screen */
  motion?: string;
  /** text: a thin line under the last line */
  underline?: boolean;
  /** text: bend a single line along an arc, degrees (+ arches up) */
  arc?: number;
  // ---- image tool ----
  /** short English search terms for a free-to-use photo, e.g. "raspberry fruit isolated" */
  imageQuery?: string;
  /** English description to draw when AI pictures are allowed */
  imagePrompt?: string;
  imageSubject?: string;
  imageLook?: string;
  frame?: string;
  /** filled by the client after it found or made the picture (not by the model) */
  imageAssetId?: string;
  // ---- the user's own picture ----
  /** id from userPictures: place that picture (no imageQuery / imagePrompt needed) */
  pictureId?: string;
  /** how it sits in the frame (PICTURE_LAYOUTS) */
  layout?: string;
  // ---- secondary overlay video clip (B-roll / PiP) ----
  /** id from userOverlays: place that video clip on an overlay track */
  overlayId?: string;
  /** pip = in-frame layer, cutaway = full-screen B-roll over speaker voice, split = upper split screen */
  overlayMode?: OverlayLayout;
  /** source in-point inside the overlay video clip (seconds) */
  clipFrom?: number;
  /** source out-point inside the overlay video clip (seconds) */
  clipTo?: number;
  /** mute the overlay clip audio so the main speaker's voice stays clear (default true) */
  muteOverlay?: boolean;
  // ---- move tool (camera moves on the main footage) ----
  /** which move (MOVE_TECHNIQUES) */
  technique?: string;
  /** 0 light, 1 medium, 2 strong */
  strength?: number;
  /** move: blur along the move, 0..1 */
  motionBlur?: number;
  /** overlay: keep only the people of the overlay clip (background removed) */
  cutout?: boolean;
  /** music: mark the beats on the music clip so cuts can be snapped to them */
  beats?: boolean;
}

export interface PlanSegment {
  assetId: string;
  from: number;
  to: number;
  speed: number;
  transition: string;
  why: string;
  /** speed that changes inside the segment (SPEED_CURVE_IDS); replaces `speed` */
  speedCurve?: string;
  /** play this segment backwards */
  reverse?: boolean;
  /** take out camera shake: 0 off, 1 light, 2 medium, 3 strong */
  stabilize?: number;
}

export interface EditScript {
  version: 1;
  summary: string;
  aspectRatio: CreativeBrief["aspectRatio"];
  filterPreset: string;
  sourceVolume: number;
  /** a voice put on all the speech of the cut (VOICE_IDS); absent = the real voice */
  voice?: string;
  segments: PlanSegment[];
  ops: PlanOp[];
  /** texts burned into the footage that may not be in the cut; the compiler takes their time out (cut-text.ts) */
  cutTexts?: { assetId: string; start: number; end: number; text: string }[];
  review?: { issues: string[]; fixes: string[]; warnings: string[] };
  /** the user's pictures the plan leaves out, each with a reason the creator will read */
  skippedPictures?: { pictureId: string; reason: string }[];
  /** secondary overlay video clips the plan leaves out, each with a reason */
  skippedOverlays?: { overlayId: string; reason: string }[];
}

/* ------------------------------------------------------------------ */
/* JSON Schemas for Gemini structured output (subset of JSON Schema)   */
/* ------------------------------------------------------------------ */

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const num = (description?: string) => ({ type: "number", ...(description ? { description } : {}) });
const bool = (description?: string) => ({ type: "boolean", ...(description ? { description } : {}) });
const en = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const arr = (items: object, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, object>, required: string[] = Object.keys(properties)) => ({ type: "object", properties, required });

const timed = obj({ start: num("seconds"), end: num("seconds"), text: str() });

export const BRIEF_SCHEMA = obj({
  refinedPrompt: str("คำสั่งตัดต่อฉบับละเอียด ภาษาไทย 3-6 ประโยค"),
  contentType: en(["product-review", "tiktok-shop", "tutorial", "vlog", "unboxing", "before-after", "talking-head", "other"]),
  product: obj({ name: str(), category: str(), keyBenefits: arr(str()), price: str(), promo: str() }),
  audience: str(),
  platform: en(["tiktok", "lemon8", "reels", "shorts", "facebook", "shopee"]),
  aspectRatio: en(["9:16", "3:4", "1:1", "4:5", "16:9"]),
  tone: str(),
  stylePreset: en(Object.keys(STYLE_PRESETS)),
  pacing: obj({
    targetDurationSec: num("0 = keep natural length"),
    cutAggressiveness: en(["low", "medium", "high"]),
    minSilenceToCutSec: num(),
    removeFillers: bool(),
    retakes: en(["keep-last", "keep-best", "keep-all"]),
  }),
  hook: obj({ strategy: str(), titleIdeas: arr(str()) }),
  captions: obj({
    enabled: bool(),
    mode: en(
      ["selective-focus", "full-punchy", "full-clean", "none"],
      "selective-focus = ขึ้นข้อความเฉพาะคำเน้น/หัวข้อสินค้า/ป้ายขยายความสไตล์ KOL (ไม่รกทั้งคลิป), full-punchy = ซับสั้น 2-4 คำตลอดคลิป, full-clean = ซับเรียบอ่านสบายตลอดคลิป, none = ไม่ใส่ซับ",
    ),
    preset: str(),
    highlightKeywords: arr(str()),
    maxCharsPerLine: num(),
  }),
  overlays: obj({ titlePreset: str(), productHeaderPreset: str("kol-card | editorial-tag"), showPrice: bool(), cta: str() }),
  audio: obj({ music: str("music id or 'none'"), musicVolume: num("0-1"), sfxDensity: en(["none", "low", "medium", "high"]) }),
  visual: obj({ filterPreset: str(), zoomFrequency: en(["none", "low", "medium", "high"]), transitions: en(["none", "subtle", "energetic"]) }),
  compliance: obj({ disclosure: bool(), riskyClaimsToAvoid: arr(str()) }),
  assumptions: arr(str()),
});

export const CHUNK_SCHEMA = obj({
  summary: str(),
  hasExistingMusic: bool("true ถ้าคลิปต้นฉบับมีเสียงเพลงคลอ/BGM เล่นอยู่แล้วใต้เสียงพูด"),
  transcript: arr(timed, "ทุกประโยคที่พูด แบ่งเป็นท่อนสั้นธรรมชาติ 1–2.8 วิตามจังหวะหายใจ เวลาเป็นวินาทีของไฟล์ต้นฉบับ"),
  products: arr(
    obj({
      start: num(),
      end: num(),
      index: num("ลำดับสินค้า 1, 2, 3..."),
      brand: str("ชื่อแบรนด์ที่อ่านได้จากฉลากขวดและเสียงพูด (แก้คำออกเสียงผิดให้ถูกตามฉลากถ้าเห็น)"),
      name: str("ชื่อรุ่น/ชื่อกลิ่น เช่น Fairy Tale 246, Bonnie Bo, Paradoxe Intense EDP"),
      notes: arr(str(), "โน้ตกลิ่น/จุดเด่นสั้นๆ เช่น กลิ่นแป้งสะอาด, กุหลาบ, ราสป์เบอร์รี, ติดทน"),
      verdict: str("คำตัดสินสั้นๆ เช่น ซ้ำ / ไม่ซ้ำ / น่ารัก / หอมสะอาด หรือว่าง"),
      note: str("รายละเอียดสำคัญ เช่น พูดชื่อผิดแล้วขอโทษ, ชูขวดใกล้กล้อง, ดมกลิ่น"),
    }),
    "สินค้าหรือหัวข้อย่อยแต่ละตัวที่รีวิวในช่วงนี้",
  ),
  existingText: arr(
    obj({
      start: num(),
      end: num(),
      text: str(),
      region: en(["top", "middle", "bottom"]),
    }),
    "ข้อความ/ชื่อเรื่องที่ฝังอยู่ในฟุตเทจต้นฉบับอยู่แล้ว (เพื่อไม่ให้วางข้อความใหม่ทับซ้อน)",
  ),
  scenes: arr(
    obj({
      start: num(),
      end: num(),
      description: str(),
      shot: en(["talking-head", "product-closeup", "demo", "b-roll", "screen", "other"]),
      productVisible: bool(),
      faceRegion: en(["top", "middle", "bottom", "none"]),
      keepLeft: num("ขอบซ้ายสุดของสิ่งที่ต้องเห็นครบ (หน้า + ของที่ถือ) 0-1000 จากขอบซ้ายของภาพ"),
      keepRight: num("ขอบขวาสุดของสิ่งที่ต้องเห็นครบ 0-1000 จากขอบซ้ายของภาพ (0 = ไม่มีอะไรต้องเห็นเป็นพิเศษ)"),
    }),
  ),
  silenceReview: arr(obj({ start: num(), end: num(), verdict: en(["cut", "keep", "shorten"]), reason: str() })),
  fillers: arr(timed),
  retakes: arr(obj({ start: num(), end: num(), reason: str() })),
  highlights: arr(obj({ start: num(), end: num(), why: str(), score: num("0-1"), hook: bool() })),
  claims: arr(obj({ start: num(), end: num(), text: str(), risk: en(["low", "medium", "high"]), note: str() })),
});

/** `pictures` / `overlays`: offer own-picture / secondary-video fields only when the user attached them */
const opSchema = (opts: { pictures: boolean; overlays: boolean }) =>
  obj(
  {
    tool: en([
      "text",
      "captions",
      "sfx",
      "music",
      "zoom",
      "sticker",
      "effect",
      "move",
      ...(opts.pictures ? (["image"] as const) : []),
      ...(opts.overlays ? (["overlay"] as const) : []),
    ]),
    why: str("เหตุผลสั้น ๆ ภาษาไทย"),
    timeRef: en(["source", "timeline", "end"], "source = วินาทีในไฟล์ต้นฉบับ (ต้องใส่ assetId), timeline = วินาทีของคลิปที่ตัดเสร็จ, end = นับถอยหลังจากท้ายคลิป"),
    assetId: str(),
    start: num(),
    end: num(),
    text: str(),
    preset: str(),
    position: en(["top", "upper", "center", "lower", "bottom", "custom"]),
    x: num("0-100 % ของความกว้าง"),
    y: num("0-100 % ของความสูง"),
    rotation: num("องศาเอียง -25 ถึง +25 (ปกติ 0, ใช้ -10..+10 กับคำเด้งสนุกๆ หรือป้ายโน้ตเอียง)"),
    font: str(),
    size: num("px บนเฟรมกว้าง 1080"),
    color: str(),
    background: str(),
    highlights: arr(str()),
    animationIn: str(),
    animationOut: str(),
    captionLines: arr(timed, "ใส่เฉพาะเมื่ออยากเขียนซับเอง ถ้าว่างระบบใช้ transcript"),
    maxCharsPerLine: num(),
    soundId: str(),
    volume: num(),
    duck: bool(),
    scale: num(),
    focusX: num("0-100"),
    focusY: num("0-100"),
    emoji: str(),
    effect: str(),
    intensity: num(),
    motion: en(LOOP_MOTIONS, "text/sticker/image: การขยับต่อเนื่องระหว่างอยู่บนจอ none=นิ่ง float=ลอยขึ้นลง sway=โยก pulse=ตุ้บ ๆ heartbeat=เต้นเป็นจังหวะ wiggle=ดุ๊กดิ๊ก jitter=สั่นมือวาด spin=หมุนช้า"),
    underline: bool("text: ขีดเส้นใต้บรรทัดสุดท้าย"),
    arc: num("text: โค้งข้อความบรรทัดเดียวเป็นองศา +โค้งขึ้น -โค้งลง (0 = ตรง, ใช้ 25-70)"),
    imageQuery: str("image: คำค้นภาษาอังกฤษ 1-3 คำ สิ่งเดียว สำหรับหาภาพที่ใช้ซ้ำได้ฟรี เช่น 'raspberry fruit', 'man white linen shirt'"),
    imagePrompt: str("image: คำบรรยายภาพเป็นภาษาอังกฤษสำหรับให้ AI วาด (ใช้เมื่ออนุญาตให้ AI สร้างภาพ) บอกวัตถุ/คน มุม แสง ไม่มีตัวหนังสือในภาพ"),
    imageSubject: en(IMAGE_SUBJECTS, "image: สิ่งที่อยู่ในภาพ"),
    imageLook: en(Object.keys(IMAGE_LOOKS), "image: แนวภาพ"),
    technique: en(MOVE_TECHNIQUES, "move: punch-in=ซูมพุ่งเข้าแล้วค้าง punch-out=ถอยกลับขนาดเดิม slow-zoom=ซูมช้าตลอดช่วงคลิปนั้น reframe=ซูมแล้วเลื่อนกรอบไปที่ focusX/focusY parallax=แยกคนออกจากฉากหลังให้ภาพมีมิติ (ต้องเห็นตัวคนชัด)"),
    strength: num("move: 0=เบา 1=กลาง 2=แรง"),
    motionBlur: num("move: เบลอตามการเคลื่อน 0-1 (ปกติ 0, ใช้ 0.4-0.7 กับ punch-in/reframe ที่เร็ว)"),
    beats: bool("music: true = ให้ระบบปักจุดจังหวะบนเพลงไว้ให้ผู้ใช้ตัดลงจังหวะต่อเอง"),
    frame: en(IMAGE_FRAMES, "image/overlay: กรอบ rounded=มุมโค้งมน(PiP) outline=ขอบขาวไดคัท shadow=เงา torn=กระดาษฉีก circle=วงกลม polaroid=โพลารอยด์"),
    ...(opts.pictures
      ? {
          pictureId: str("image: id ของรูปที่ผู้ใช้อัปโหลด (จาก userPictures เท่านั้น)"),
          layout: en(PICTURE_LAYOUTS, "image ที่มี pictureId: packshot=รูปสินค้าขึ้นใหญ่แล้วย่อเกาะมุมขวาบนค้างทั้งช่วง full=ขึ้นเต็มจอชั่วครู่ center=การ์ดลอยกลางจอ ~54% (เหมาะรูปคน/มีม/Before-After/ตัวอย่าง) pip=กรอบมุมจอ ~40% side=การ์ดข้างจอ ~1/3 sticker=ชิ้นเล็ก ~1/5"),
        }
      : {}),
    ...(opts.overlays
      ? {
          overlayId: str("overlay: id ของคลิปฟุตเทจรอง (จาก userOverlays เท่านั้น)"),
          overlayMode: en(OVERLAY_LAYOUTS, "overlay: pip=แปะซ้อนในเฟรมเดียวกันคนละเลเยอร์ cutaway=สลับเต็มจอแยกเฟรม(เสียงคนพูดหลักเดินต่อ) split=แบ่งครึ่งจอบน-ล่าง"),
          clipFrom: num("overlay: วินาทีเริ่มในคลิปฟุตเทจรอง (ค่าเริ่มต้นใช้ bestStart)"),
          clipTo: num("overlay: วินาทีจบในคลิปฟุตเทจรอง (ค่าเริ่มต้นใช้ bestEnd)"),
          muteOverlay: bool("overlay: true เพื่อปิดเสียงคลิปรองให้เสียงคนพูดหลักชัดเจน (ค่าเริ่มต้น true)"),
          cutout: bool("overlay: true = ลบพื้นหลังของคลิปรอง เหลือแต่ตัวคน (ใช้เมื่อคลิปรองเห็นตัวคนชัดและอยากให้คนลอยอยู่บนภาพหลัก)"),
        }
      : {}),
  },
  ["tool", "why", "timeRef", "assetId", "start", "end"],
);
export const OP_SCHEMA = opSchema({ pictures: false, overlays: false });

export const editScriptSchemaFor = (opts: { pictures: boolean; overlays: boolean }) =>
  obj(
  {
    version: num(),
    summary: str("สรุปสิ่งที่ตัดต่อ ภาษาไทย ให้ผู้ใช้อ่าน 2-4 ประโยค"),
    aspectRatio: en(["9:16", "3:4", "1:1", "4:5", "16:9"]),
    filterPreset: str(),
    sourceVolume: num(),
    voice: en(["none", ...VOICE_IDS], "เปลี่ยนเสียงพูดทั้งคลิป: none=เสียงจริง (ค่าเริ่มต้น ใช้ค่าอื่นเฉพาะเมื่อผู้ใช้สั่ง) high=เสียงสูง low=เสียงทุ้ม robot=หุ่นยนต์ phone=โทรศัพท์ echo=ก้อง"),
    segments: arr(
      obj({
        assetId: str(),
        from: num("source seconds"),
        to: num("source seconds"),
        speed: num(),
        transition: str(),
        why: str(),
        speedCurve: en(["none", ...SPEED_CURVE_IDS], "ความเร็วที่เปลี่ยนในช่วงนี้ (ปกติ none): montage=เร็วสลับช้า hero=เร็วแล้วหน่วงตรงกลาง bullet=ช้าตรงกลางสั้น ๆ jump=เร่งตรงกลาง flash-in=เร่งตอนเข้า flash-out=เร่งตอนออก ใช้กับช่วงที่ไม่มีเสียงพูดเท่านั้น"),
        reverse: bool("true = เล่นช่วงนี้ถอยหลัง (ปกติ false ใช้กับช็อตโชว์ของที่ไม่มีเสียงพูดเท่านั้น)"),
        stabilize: num("กันสั่นของช่วงนี้: 0=ปิด (ค่าเริ่มต้น) 1=เบา 2=กลาง 3=แรง ใช้เมื่อกล้องถือมือสั่นจนรำคาญตา"),
      }),
      "ลำดับช่วงที่เก็บไว้บนแทร็กหลัก (ช่วงที่ไม่อยู่ในนี้ = ถูกตัดออก)",
    ),
    ops: arr(opSchema(opts)),
    cutTexts: arr(
      obj({ assetId: str(), start: num("source seconds ตาม existingText"), end: num("source seconds ตาม existingText"), text: str("ตาม existingText") }),
      "ข้อความที่ฝังมากับฟุตเทจและต้องไม่เหลือในคลิป: ข้อความตัวอย่างที่ลืมแก้ หรือที่ผู้ใช้สั่งเอาออก ระบบจะตัดช่วงเวลานั้นทิ้งทั้งช่วง (ปกติว่าง)",
    ),
    review: obj({ issues: arr(str()), fixes: arr(str()), warnings: arr(str()) }),
    ...(opts.pictures
      ? {
          skippedPictures: arr(
            obj({ pictureId: str("id จาก userPictures"), reason: str("เหตุผลสั้น ๆ ภาษาไทยให้เจ้าของรูปอ่าน ห้ามอีโมจิ") }),
            "รูปของผู้ใช้ที่ตัดสินใจไม่ใส่ (ปกติว่าง: ต้องใช้ทุกรูป)",
          ),
        }
      : {}),
    ...(opts.overlays
      ? {
          skippedOverlays: arr(
            obj({ overlayId: str("id จาก userOverlays"), reason: str("เหตุผลสั้น ๆ ภาษาไทยให้เจ้าของคลิปอ่าน ห้ามอีโมจิ") }),
            "คลิปฟุตเทจรองที่ตัดสินใจไม่ใส่ (ปกติว่าง: ต้องใช้ทุกคลิปตามที่ผู้ใช้เลือก)",
          ),
        }
      : {}),
  },
  ["version", "summary", "aspectRatio", "filterPreset", "sourceVolume", "segments", "ops", "cutTexts"],
);
export const EDIT_SCRIPT_SCHEMA = editScriptSchemaFor({ pictures: false, overlays: false });
/** the same script, for an edit that comes with the user's own pictures */
export const EDIT_SCRIPT_SCHEMA_PICTURES = editScriptSchemaFor({ pictures: true, overlays: false });

/** POST /v1/ai/overlays: analysis of one secondary overlay video clip */
export const OVERLAY_SCHEMA = obj({
  description: str("บอกว่าคลิปเสริมนี้คือคลิปอะไร 1 บรรทัด ภาษาไทยธรรมดา ไม่เกิน 60 ตัวอักษร ห้ามอีโมจิ เช่น 'คลิปอาบน้ำฟองสบู่' 'คลิปเทน้ำชาร้อนลงแก้ว'"),
  shows: str("สิ่งที่เห็นจริง ๆ ในคลิป (การกระทำ วัตถุ คน บรรยากาศ) 1-2 ประโยค ห้ามเดาสิ่งที่ไม่เห็น"),
  bestStart: num("วินาทีเริ่มต้นของช่วงภาพที่สวยและชัดเจนที่สุดในคลิปเสริมนี้"),
  bestEnd: num("วินาทีจบของช่วงภาพที่สวยที่สุด (ยาวประมาณ 2-6 วินาที)"),
  suggestedPlacement: en(OVERLAY_LAYOUTS, "pip=เหมาะแปะเป็นฟุตเทตรองในเฟรมเดียวกัน cutaway=เหมาะสลับเต็มจอแยกเฟรม split=เหมาะแบ่งครึ่งจอบน-ล่าง"),
  suggestedMoment: str("แนะนำสั้น ๆ ว่าน่าจะวางตอนคลิปหลักพูดถึงเรื่องอะไร ภาษาไทยธรรมดา ห้ามอีโมจิ"),
});

/** POST /v1/ai/pictures: one entry per picture, in the order they were sent */
export const PICTURES_SCHEMA = obj({
  pictures: arr(
    obj({
      index: num("ลำดับภาพตามที่ส่งมา เริ่มที่ 1"),
      description: str("บอกว่านี่คือภาพอะไร 1 บรรทัด ภาษาไทยธรรมดา ไม่เกิน 60 ตัวอักษร ห้ามอีโมจิ"),
      shows: str("สิ่งที่เห็นในภาพจริง ๆ: วัตถุ คน ฉาก สี จุดเด่น 1-2 ประโยค"),
      text: str("ข้อความที่อ่านได้ในภาพ ตามตัวอักษร (ตัวเลข ราคา ชื่อแบรนด์ หัวข้อ) ถ้าไม่มีให้เป็นสตริงว่าง"),
      kind: en(PICTURE_KINDS, "product=ภาพสินค้า screenshot=ภาพหน้าจอ/แชต/รีวิว chart=กราฟ/ตาราง promo=ป้ายโปรโมชัน/ป้ายราคา/โปสเตอร์ที่มีตัวหนังสือเป็นหลัก person=ภาพคน before-after=ภาพเทียบก่อนหลัง logo=โลโก้ scenery=วิว/สถานที่ food=อาหาร document=เอกสาร/ใบรับรอง other=อื่น ๆ"),
      readsSmall: bool("true ถ้าย่อเหลือราว 1/5 ของความกว้างจอมือถือแล้วยังดูออกว่าเป็นอะไร (วัตถุเดียวชัด ๆ ไม่มีตัวหนังสือเล็ก)"),
      focusX: num("จุดกึ่งกลางของสิ่งสำคัญในภาพ 0-100 จากซ้าย"),
      focusY: num("จุดกึ่งกลางของสิ่งสำคัญในภาพ 0-100 จากบน"),
    }),
    "หนึ่งรายการต่อหนึ่งภาพ ครบทุกภาพ เรียงตามลำดับที่ส่งมา",
  ),
});

/* ------------------------------------------------------------------ */
/* LLM2 ↔ LLM_tool: Interactive Clarification before Final Planning   */
/*   1) LLM2 Assess      → PlannerAssessment (what LLM2 needs to ask) */
/*   2) LLM_tool #1 Ask  → ClarifyPayload (2-5 tap-to-choose cards)   */
/*   3) LLM_tool #2 Synth→ UserPreferences (precise directives→LLM2)  */
/* ------------------------------------------------------------------ */

export interface PlannerAssessment {
  videoInsightSummary: string;
  needs: {
    topic: string;
    reason: string;
    plannerQuestionGoal: string;
    suggestedDefault: string;
  }[];
}

export type ClarifyInputType = "choice" | "slider" | "toggle" | "multi";

export interface ClarifyOption {
  id: string;
  label: string;
  desc: string;
  recommended: boolean;
  /** a small picture of what this option looks like */
  preview?: string;
  /** pictures per answer of another question (see ClarifyQuestion.previewFrom) */
  previews?: Record<string, string>;
  /** only offered while this holds */
  showWhen?: ClarifyCondition;
}

/** shows a question or an option only while another question's answer is (not) one of these */
export interface ClarifyCondition {
  question: string;
  in?: string[];
  notIn?: string[];
}

export interface ClarifySliderZone {
  min: number;
  max: number;
  label: string;
  desc: string;
  recommended: boolean;
}

export interface ClarifySliderConfig {
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  zones: ClarifySliderZone[];
}

export interface ClarifyQuestion {
  id: string;
  topic: string;
  question: string;
  hint: string;
  inputType: ClarifyInputType;
  /** Used for inputType "choice" | "toggle" | "multi" */
  options?: ClarifyOption[];
  /** Used for inputType "slider" */
  slider?: ClarifySliderConfig;
  /** only asked while this holds (e.g. how often, only when pictures are wanted at all) */
  showWhen?: ClarifyCondition;
  /** option pictures follow this question's answer (option.previews[answer]) */
  previewFrom?: string;
}

export interface ClarifyPayload {
  intro: string;
  questions: ClarifyQuestion[];
}

export type ClarifyAnswers = Record<string, string[] | number>;

export interface UserPreferences {
  summaryForUser: string;
  summaryForPlanner: string;
  captionMode: "selective-focus" | "full-punchy" | "full-clean" | "none";
  /** Thai KOL visual text archetype chosen by user */
  textArchetype?: "kol-pro" | "editorial-clean" | "running-list" | "full-captions" | "none";
  /** text animation energy: minimal-clean, balanced-kol, or lively-kinetic */
  textEnergy?: "minimal-clean" | "balanced-kol" | "lively-kinetic";
  sfxIntensityPct: number;
  sfxStyle: "none" | "subtle-smooth" | "balanced-kol" | "fun-energetic" | "extreme-viral";
  textSfxSync: "none" | "key-headers" | "important-texts" | "almost-all-texts";
  musicMode: "none" | "subtle-bed" | "upbeat";
  /** 0 = ปล่อยไหลธรรมชาติไม่ตัดเงียบ, 25 = ตัดเฉพาะเดดแอร์ยาว, 55 = กระชับกำลังดี, 85-100 = กระชับไวมาก (ห้ามตัดกลางประโยค) */
  pacingTightnessPct?: number;
  pacingStyle: "natural" | "tight-kol" | "ultra-fast";
  keepFunnyMoments: boolean;
  directives: string[];
  /** illustrations: only when the user said yes (questions step) or the reference clip uses them */
  illustrations?: IllustrationPrefs;
}

export const ILLUSTRATION_SCHEMA = obj({
  use: bool("ใส่ภาพประกอบไหม (false ถ้าผู้ใช้ไม่ได้เลือกให้ใส่)"),
  look: en(Object.keys(IMAGE_LOOKS)),
  frame: en(IMAGE_FRAMES),
  density: en(["few", "some", "many"], "few = 1-3 ภาพทั้งคลิป, some = ทุกครั้งที่พูดถึงสิ่งใหม่ที่เห็นภาพได้, many = เกือบทุกประเด็น"),
  subjects: arr(str(), "สิ่งที่จะทำภาพประกอบ เช่น ingredient, product, food, place"),
});

export const ASSESS_SCHEMA = obj({
  videoInsightSummary: str("สรุปสั้นๆ 1-2 ประโยคภาษาไทยว่าเนื้อหาหลักในคลิปนี้คืออะไร (สินค้า โทน จุดเด่น) ห้ามใส่อีโมจิและห้ามพูดถึงขั้นตอนหลังบ้าน"),
  needs: arr(
    obj({
      topic: str("หมวด เช่น captions, sfx, music, pacing, highlights"),
      reason: str("ทำไมต้องรู้เรื่องนี้ก่อนวางแผนตัดคลิปนี้"),
      plannerQuestionGoal: str("สิ่งที่อยากให้ llm_tool ไปถามผู้ใช้ให้ชัดเจน"),
      suggestedInputType: en(
        ["slider", "choice", "toggle", "multi"],
        "ประเภท UX ที่เหมาะสุด: slider = ปรับระดับ/เปอร์เซ็นต์ต่อเนื่อง (เช่น SFX 0-100%), choice = เลือกสไตล์ 1 แบบ, toggle = ตัดสินใจ 2 ทาง ใช่/ไม่ใช่ หรือ เก็บ/ตัด, multi = เลือกหลายจุดที่อยากเน้น",
      ),
      suggestedDefault: str("ค่าเริ่มต้นที่มือโปรแนะนำสำหรับคลิปนี้"),
    }),
    "3-4 ประเด็นสำคัญที่สุดที่ส่งผลต่อผลลัพธ์ของคลิป (ต้องมีเรื่องรูปแบบข้อความ/ซับ และระดับเสียง SFX 0-100% แบบ slider เสมอถ้าผู้ใช้ยังไม่ได้ระบุชัด)",
  ),
});

export const CLARIFY_SCHEMA = obj({
  intro: str("ข้อความสั้นๆ 1 ประโยคชวนผู้ใช้ปรับแต่งสไตล์ (ห้ามใส่อีโมจิ)"),
  questions: arr(
    obj(
      {
        id: str("id สั้นๆ เช่น q_captions, q_sfx, q_music, q_keep_funny, q_focus"),
        topic: str("captions | sfx | music | pacing | focus"),
        question: str("คำถามภาษาไทยสั้น กระชับ อ่าน 2 วินาทีเข้าใจ (ห้ามใส่อีโมจิ)"),
        hint: str("คำอธิบายสั้นๆ 1 บรรทัดว่าตัวเลือกนี้มีผลกับคลิปยังไง (ห้ามใส่อีโมจิ)"),
        inputType: en(
          ["choice", "slider", "toggle", "multi"],
          "เลือกประเภทควบคุมให้เหมาะกับคำถาม: slider สำหรับระดับความเข้ม/% (ต้องใช้กับคำถาม SFX 0-100%!), toggle สำหรับ 2 ตัวเลือกเก็บ/ตัด หรือ ใส่/ไม่ใส่, multi สำหรับเลือกหลายจุดที่อยากเน้น, choice สำหรับเลือกสไตล์ 3-4 แบบ",
        ),
        options: arr(
          obj({
            id: str("id สั้นๆ ของตัวเลือก"),
            label: str("ชื่อตัวเลือกสั้น กระชับ (ห้ามใส่อีโมจิ)"),
            desc: str("คำอธิบายสั้นๆ เห็นภาพผลลัพธ์จริงทันที (ห้ามใส่อีโมจิ)"),
            recommended: bool("true สำหรับตัวเลือกที่แนะนำ (choice/toggle แค่ 1 ข้อ, multi ได้ 1-2 ข้อ)"),
          }),
          "ใช้เมื่อ inputType เป็น choice (3-4 ข้อ ควรมีทั้งแนวน้อย แนะนำ และแบบจัดเต็ม), toggle (2 ข้อเท่านั้น), หรือ multi (3-5 ข้อ)",
        ),
        slider: obj({
          min: num("ค่าต่ำสุด เช่น 0"),
          max: num("ค่าสูงสุด เช่น 100"),
          step: num("ช่วงก้าว เช่น 5"),
          defaultValue: num("ค่าแนะนำเริ่มต้น เช่น 45"),
          unit: str("หน่วย เช่น %"),
          zones: arr(
            obj({
              min: num("จุดเริ่มช่วง เช่น 0, 10, 30, 60, 85"),
              max: num("จุดจบช่วง เช่น 5, 25, 55, 80, 100"),
              label: str("ชื่อระดับสั้นๆ เช่น ไม่ใส่เลย, น้อย ลื่นหู, กลางๆ กำลังดี, สนุก คึกคัก, จัดเต็มสุดโต่ง (ห้ามใส่อีโมจิ)"),
              desc: str("คำอธิบายชัดเจนว่าที่ระดับนี้คลิปจะได้เสียง/การตัดแบบไหน เช่น ที่ 70% จะใส่เสียงตอนข้อความสำคัญขึ้นแทบทุกจุด (ห้ามใส่อีโมจิ)"),
              recommended: bool("true แค่ 1 ช่วงที่แนะนำที่สุด"),
            }),
            "4-5 ช่วงเรียงจากน้อยไปมาก ครอบคลุมตั้งแต่ min ถึง max รวมระดับจัดเต็มสุดโต่งด้วย",
          ),
        }),
      },
      ["id", "topic", "question", "hint", "inputType"],
    ),
    "3-4 คำถามที่หลากหลายรูปแบบการตอบ (slider + choice + toggle/multi) ให้เหมาะกับคำถามแต่ละข้อ",
  ),
});

export const SYNTHESIZE_SCHEMA = obj({
  summaryForUser: str("สรุปคำตอบที่ผู้ใช้เลือก 1-2 ประโยคภาษาไทยที่เป็นธรรมชาติและสุภาพ (ห้ามใส่อีโมจิ)"),
  summaryForPlanner: str("คำสั่งตัดต่อฉบับเข้มข้นสำหรับ LLM2 ที่รวมทุกคำตอบ ค่าเปอร์เซ็นต์ และคำสั่งเฉพาะของแต่ละรูป/คลิปรองเป็นข้อปฏิบัติชัดเจน"),
  captionMode: en(["selective-focus", "full-punchy", "full-clean", "none"]),
  textArchetype: en(
    ["kol-pro", "editorial-clean", "running-list", "full-captions", "none"],
    "สไตล์ตัวหนังสือ KOL ไทย: kol-pro=การ์ดสินค้า 3 ชั้น+โน้ตสั้นไร้กล่องล่างจอ, editorial-clean=มินิมอลขาวบางเฉพาะชื่อแบรนด์/รุ่น, running-list=ลิสต์รันข้อสะสม 1,2,3, full-captions=ซับอ่านง่ายตลอดคลิป, none=ไม่ใส่ข้อความเพิ่ม",
  ),
  textEnergy: en(["minimal-clean", "balanced-kol", "lively-kinetic"], "ระดับลูกเล่น/แอนิเมชันข้อความ: minimal-clean=เรียบคลีนนุ่มนวล, balanced-kol=คมชัดพอดีมือโปร, lively-kinetic=สนุกเด้งมีจังหวะมุก"),
  sfxIntensityPct: num("ตัวเลข 0 ถึง 100 ตรงตามที่ผู้ใช้เลือกจาก slider หรือตัวเลือก"),
  sfxStyle: en(["none", "subtle-smooth", "balanced-kol", "fun-energetic", "extreme-viral"]),
  textSfxSync: en(
    ["none", "key-headers", "important-texts", "almost-all-texts"],
    "ระดับการซิงค์เสียงเอฟเฟกต์ตอนข้อความสำคัญขึ้นจอ: none (0%), key-headers (10-25%), important-texts (30-65%), almost-all-texts (70-100%)",
  ),
  musicMode: en(["none", "subtle-bed", "upbeat"]),
  pacingTightnessPct: num("ความกระชับการตัดช่วงเงียบ 0 ถึง 100 (0=ปล่อยไหลไม่ตัดเงียบ, 25=ตัดเฉพาะเดดแอร์ยาว >1.2 วิ, 55=กระชับกำลังดี, 85-100=กระชับไวสไตล์ TikTok แต่ไม่ตัดกลางประโยค)"),
  pacingStyle: en(["natural", "tight-kol", "ultra-fast"]),
  keepFunnyMoments: bool(),
  directives: arr(str("ข้อกำหนดเฉพาะที่ LLM2 และ LLM3 ต้องทำตาม 100% ห้ามฝ่าฝืน (รวมทุกคำตอบที่ผู้ใช้พิมพ์เองและตำแหน่ง/รูปแบบรูปและคลิปรอง)")),
  illustrations: ILLUSTRATION_SCHEMA,
});

/* ------------------------------------------------------------------ */
/* Revise: fast, targeted edits on the current timeline (chat follow-ups) */
/* ------------------------------------------------------------------ */

export type ReviseTargetRole = "caption" | "title" | "cta" | "price" | "label" | "all-text" | "sfx" | "music" | "sticker" | "effect" | "video" | "overlay";

/** fields an update/global patch may change — the model must list the ones it changes in `fields` */
export const PATCH_FIELDS = [
  "text", "start", "end", "x", "y", "scale", "rotation", "opacity", "size", "sizeMul", "color", "font", "weight", "background",
  "strokeColor", "strokeWidth", "highlightColor", "highlights", "preset", "animationIn", "animationOut", "volume", "volumeMul",
  "muted", "speed", "emoji", "effect", "intensity", "aspectRatio", "filterPreset", "motion", "underline", "arc", "frame",
  "speedCurve", "reverse", "stabilize", "motionBlur", "cutout", "voice", "beats",
] as const;
export type PatchField = (typeof PATCH_FIELDS)[number];

export interface RevisePatch {
  op: "update" | "delete" | "add" | "cut" | "global";
  why: string;
  /**
   * What the model sends for update/global: one entry per changed field, values as text.
   * (A flat object with ~30 optional keys made the model fill defaults everywhere, and with
   * schema-ordered decoding it could not go back to `x`/`y` after writing `size`.)
   * `normalizePatch` turns this into the flat fields below.
   */
  set?: { field: PatchField; value: string }[];
  /** filled by normalizePatch: the only fields an update/global may change */
  fields?: PatchField[];
  /** update/delete: explicit clip ids from the timeline */
  clipIds?: string[];
  /** update/delete: every clip of this kind (e.g. all captions) */
  targetRole?: ReviseTargetRole;
  // ---- update fields (timeline seconds, positions in % of frame) ----
  text?: string;
  start?: number;
  end?: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
  size?: number;
  sizeMul?: number;
  color?: string;
  font?: string;
  weight?: number;
  background?: string;
  strokeColor?: string;
  strokeWidth?: number;
  highlightColor?: string;
  highlights?: string[];
  preset?: string;
  animationIn?: string;
  animationOut?: string;
  volume?: number;
  volumeMul?: number;
  muted?: boolean;
  speed?: number;
  emoji?: string;
  effect?: string;
  intensity?: number;
  motion?: string;
  underline?: boolean;
  arc?: number;
  frame?: string;
  // ---- whole-clip tools on video, picture and sound clips ----
  /** video: a SPEED_CURVE_IDS id, or "none" to go back to one even speed */
  speedCurve?: string;
  /** video: true = play it backwards, false = the right way round again */
  reverse?: boolean;
  /** video: camera shake taken out, 0 off, 1 light, 2 medium, 3 strong */
  stabilize?: number;
  /** video/picture: blur along its own movement, 0..1 */
  motionBlur?: number;
  /** video/picture: keep only the people */
  cutout?: boolean;
  /** video/sound: a VOICE_IDS id */
  voice?: string;
  /** sound: true = mark the beats, false = clear them */
  beats?: boolean;
  // ---- add: a tool op placed on the current timeline ----
  add?: PlanOp;
  // ---- global ----
  aspectRatio?: CreativeBrief["aspectRatio"];
  filterPreset?: string;
}

export interface ReviseResult {
  action: "patch" | "replan";
  reply: string;
  patches: RevisePatch[];
}

export const REVISE_SCHEMA = obj(
  {
    action: en(["patch", "replan"], "patch = แก้เฉพาะจุดบนไทม์ไลน์เดิม, replan = ต้องวางแผนตัดใหม่ทั้งคลิป"),
    reply: str("ตอบผู้ใช้สั้น ๆ ภาษาไทยว่าแก้อะไรไป (หรือจะทำอะไรถ้า replan)"),
    patches: arr(
      obj(
        {
          op: en(["update", "delete", "add", "cut", "global"]),
          why: str(),
          clipIds: arr(str(), "update/delete: id ของคลิปจากไทม์ไลน์"),
          targetRole: en(["caption", "title", "cta", "price", "label", "all-text", "sfx", "music", "sticker", "effect", "video", "overlay"], "update/delete: ทุกชิ้นประเภทนี้"),
          set: arr(
            obj({
              field: en(PATCH_FIELDS),
              value: str("ค่าใหม่เป็นข้อความ: ตัวเลขเขียนตัวเลขล้วน (x=50, size=64, sizeMul=0.8), สี #ffffff, true/false, highlights คั่นด้วย | · เครื่องมือทั้งคลิป (คลิปวิดีโอ/รูป/เสียง): speedCurve=none|montage|hero|bullet|jump|flash-in|flash-out, reverse=true|false (เล่นถอยหลัง), stabilize=0-3 (กันสั่น), motionBlur=0-1, cutout=true|false (ลบพื้นหลังเหลือแต่คน), voice=high|low|robot|phone|echo (เปลี่ยนเสียง), beats=true|false (ปักจุดจังหวะบนคลิปเพลง)"),
            }),
            "update/global: ใส่เฉพาะสิ่งที่เปลี่ยน ทีละฟิลด์ (ลำดับไหนก็ได้) · add/delete/cut ใส่ []",
          ),
          start: num("op cut เท่านั้น: วินาทีเริ่มบนไทม์ไลน์"),
          end: num("op cut เท่านั้น: วินาทีจบบนไทม์ไลน์"),
          add: OP_SCHEMA,
        },
        ["op", "why", "set"],
      ),
    ),
  },
  ["action", "reply", "patches"],
);

/* ---------------- between the stages ---------------- */

/** a product the video reader named, shown to the creator to confirm or correct before the cut */
export interface ConfirmProduct {
  key: string;
  brand: string;
  name: string;
  /** seconds into the source where it is first talked about */
  at: number;
}

/** what the compiler put on the timeline */
export interface CompileStats {
  originalDuration: number;
  finalDuration: number;
  segments: number;
  captions: number;
  texts: number;
  sfx: number;
  music: number;
  zooms: number;
  stickers: number;
  effects: number;
  images?: number;
  /** how many of those are the user's own pictures */
  ownPictures?: number;
  /** secondary overlay video clips placed (PiP / cutaway / split) */
  overlays?: number;
}

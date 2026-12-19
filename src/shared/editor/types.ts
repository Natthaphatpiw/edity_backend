/**
 * Project / timeline data model.
 *
 * Time is in SECONDS (float) everywhere in the model; export converts to frames.
 * Positions are NORMALIZED to the output frame: x,y = centre of the element, 0..1.
 * Text sizes are in px of a 1080px-wide reference frame and scale with the canvas.
 */

export type AspectRatio = "9:16" | "3:4" | "1:1" | "4:5" | "16:9";

export type MediaKind = "video" | "audio" | "image";

export interface MediaAsset {
  id: string;
  kind: MediaKind;
  name: string;
  /** object URL (uploads) or /public path (library) */
  url: string;
  /** seconds; 0 for images */
  duration: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  /** "placeholder" = an empty template slot waiting for the user's footage */
  source: "upload" | "library" | "placeholder";
  /** template slot this placeholder stands for */
  slot?: { index: number; label: string; hint: string };
  /** library id for SFX / music, so plans can refer to it */
  libraryId?: string;
  /** small JPEG data URL used in the media bin */
  thumbnail?: string;
  /** set when the file has been uploaded to Gemini for analysis */
  gemini?: { uri: string; mimeType: string; name: string; uploadedAt: number };
  /** pictures found by the image tool: where they came from and how to credit them */
  credit?: ImageCredit;
  /** a picture the user gave Edity to place: what was read from it (kept, so planning again reads nothing again) */
  picture?: import("../ai/contracts").PictureInfo;
  /** a secondary overlay video clip the user gave Edity to place: what was read from it */
  overlay?: import("../ai/contracts").OverlayClipInfo;
  /** optional placement/usage instruction typed by the user when uploading this picture or overlay video */
  userPrompt?: string;
  /** a file the editor made from another one: that file played backwards (`from`..`to` of it, seconds), or its sound with a voice put on */
  madeFrom?: { assetId: string; how: "reverse" | "voice"; from?: number; to?: number; voice?: VoiceKind };
}

/** a voice put on a clip's sound (the sound is written to a new file, see `MediaAsset.madeFrom`) */
export type VoiceKind = "high" | "low" | "robot" | "phone" | "echo";

/** one point of a speed curve: how far along the clip on the timeline (0..1), and the speed there against the clip's average */
export type SpeedPoint = [number, number];

/**
 * How the speed changes along a clip. The clip's `speed` stays its average, so its length and the stretch of
 * the file it shows are worked out exactly as without a curve; only which moment shows when is different.
 */
export interface SpeedCurve {
  /** the ready-made curve it came from (SPEED_PRESETS), absent once changed by hand */
  preset?: string;
  points: SpeedPoint[];
}

/** camera shake taken out of a video clip: where each frame is taken from, measured once from the file */
/**
 * Work the browser still has to do on a clip the AI placed: making a file that plays backwards, measuring camera
 * shake, making a voice, finding the beats. Each wish is taken off the clip as its work starts.
 */
export interface ClipTodo {
  reverse?: boolean;
  /** 1 light, 2 medium, 3 strong */
  stabilize?: number;
  voice?: VoiceKind;
  beats?: boolean;
}

export interface Stabilize {
  /** 1 light, 2 medium, 3 strong */
  level: number;
  /** samples a second in `path` */
  rate: number;
  /** source second of the first sample */
  from: number;
  /** x,y pairs, as a share of the picture: how far the window on the file moves off centre at that moment */
  path: number[];
  /** how much the picture is enlarged so its edges never show (1.04 to 1.2) */
  zoom: number;
}

export interface ImageCredit {
  source: "openverse" | "wikimedia" | "gemini" | "openai";
  title: string;
  creator: string;
  /** e.g. "CC BY 4.0", "CC0", or "AI-generated" */
  license: string;
  licenseUrl?: string;
  pageUrl?: string;
  /** what the AI was asked to draw, or what was searched for */
  query?: string;
  /** the look it was made in (photo-cutout, cartoon…) */
  look?: string;
}

export interface Transform {
  x: number; // 0..1 centre
  y: number; // 0..1 centre
  scale: number; // 1 = fit (media) / 1x (text)
  rotation: number; // degrees
  opacity: number; // 0..1
}

export interface FilterSettings {
  preset: string; // "none" | preset id
  brightness: number; // 1 = unchanged
  contrast: number;
  saturation: number;
  temperature: number; // -1..1 (cool..warm)
  blur: number; // px at 1080 ref
  vignette: number; // 0..1
  /** colour wheel turn in degrees, -180..180 (0 = unchanged) */
  hue?: number;
  /** -1..1 (green..magenta), 0 = unchanged */
  tint?: number;
  /** 0..1, lifts the darkest tones for a washed film look */
  fade?: number;
  // ---- the fields below need the per-pixel stage (stage.ts); without WebGL they are left out of the picture
  /** -1..1: darkens or lifts the bright tones (0 = unchanged) */
  highlights?: number;
  /** -1..1: darkens or lifts the dark tones (0 = unchanged) */
  shadows?: number;
  /** 0..1 */
  sharpen?: number;
  /** 0..1 film grain */
  grain?: number;
  /** master tone curve from (0,0) to (1,1), x ascending; absent = a straight line */
  curve?: CurvePoint[];
  /** shifts for one colour family at a time */
  hsl?: Partial<Record<HueRange, HueShift>>;
}

export interface CurvePoint {
  x: number; // 0..1 input level
  y: number; // 0..1 output level
}

/** the six colour families the HSL controls work on, 60 degrees apart */
export type HueRange = "red" | "yellow" | "green" | "cyan" | "blue" | "magenta";
export const HUE_RANGES: HueRange[] = ["red", "yellow", "green", "cyan", "blue", "magenta"];

export interface HueShift {
  /** -1..1, turns the colour toward its neighbours (1 = 30 degrees) */
  hue: number;
  /** -1..1 */
  sat: number;
  /** -1..1 */
  lum: number;
}

/** green screen: pixels near `color` become see-through */
export interface ChromaKey {
  color: string; // #rrggbb
  /** 0..1, how far from the key colour still counts as background */
  tolerance: number;
  /** 0..1, width of the soft edge */
  softness: number;
  /** 0..1, how much of the key colour's cast is taken out of what stays */
  spill: number;
}

/** shows only part of a clip's picture; position and size are shares of that picture (after crop) */
export interface ClipMask {
  shape: "rect" | "ellipse";
  x: number; // centre 0..1
  y: number;
  w: number; // full width and height, 0..1 (may go past 1)
  h: number;
  /** 0..1 soft edge */
  feather: number;
  /** show everything except the shape */
  invert?: boolean;
}

/** how a clip's picture mixes with what is under it (canvas composite operations) */
export type BlendMode = "normal" | "screen" | "multiply" | "overlay" | "soft-light" | "hard-light" | "lighten" | "darken" | "difference";

/** share of the source picture cut away from each side, 0..0.9 */
export interface CropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** a named point on the timeline */
export interface Marker {
  id: string;
  /** seconds */
  t: number;
  label?: string;
}

export type AnimationType =
  | "none"
  | "fade"
  | "pop"
  | "letter-pop"
  | "word-pop"
  | "wave"
  | "elastic"
  | "stamp"
  | "scale-bounce"
  | "tracking-in"
  | "rise-blur"
  | "blur-in"
  | "typewriter"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "zoom-in"
  | "zoom-out"
  | "bounce"
  | "wipe"
  | "split-in"
  | "flip-in"
  | "swing"
  | "drop"
  | "glitch-in"
  | "shake-in";

/** a small movement that keeps going while the clip is on screen, so overlays never sit dead still */
export type LoopMotionType = "none" | "float" | "sway" | "pulse" | "heartbeat" | "wiggle" | "jitter" | "spin";

export interface LoopMotion {
  type: LoopMotionType;
  /** 0..1, how far it moves */
  amount: number;
  /** cycles per second */
  speed: number;
}

/** how a picture or overlay video is framed */
export type ImageFrame = "none" | "rounded" | "outline" | "shadow" | "torn" | "circle" | "polaroid";

export interface ClipAnimation {
  type: AnimationType;
  duration: number; // seconds
}

export type TransitionType =
  | "none"
  | "fade"
  | "flash"
  | "zoom"
  | "slide-left"
  | "slide-up"
  | "whip"
  | "blur"
  | "dip-black"
  // added with the two-clip transitions; an app that does not know one of these shows a straight cut
  | "dip-white"
  | "slide-right"
  | "slide-down"
  | "zoom-out"
  | "spin"
  | "wipe-left"
  | "wipe-right"
  | "wipe-up"
  | "wipe-down"
  | "circle"
  | "shake";

/**
 * Belongs to the clip that comes IN and runs over its first `duration` seconds. When another picture
 * clip ends exactly where this one starts (same row), that clip stays on screen for those seconds and
 * the two are mixed; otherwise the clip comes in over the background. The timeline never gets shorter.
 */
export interface Transition {
  type: TransitionType;
  duration: number; // seconds
}

/** A keyframed zoom ("punch-in") on a media clip, times relative to clip start. */
export interface ZoomKey {
  t: number; // seconds from clip start
  scale: number;
  x: number; // focus point 0..1
  y: number;
}

/**
 * How a value travels from one keyframe to the next (the "graph"). `in`, `out` and `in-out` are the
 * cubic ones and keep their old names; `custom` reads the key's `curve`. An app that does not know
 * a name moves in a straight line.
 */
export type KeyEase =
  | "linear"
  | "in"
  | "out"
  | "in-out"
  | "sine-in"
  | "sine-out"
  | "sine-in-out"
  | "quad-in"
  | "quad-out"
  | "quad-in-out"
  | "expo-in"
  | "expo-out"
  | "expo-in-out"
  | "back-in"
  | "back-out"
  | "back-in-out"
  | "bounce-out"
  | "elastic-out"
  | "custom";

/** control points of a cubic bezier from (0,0) to (1,1): [x1, y1, x2, y2], x within 0..1 (y may overshoot) */
export type EaseCurve = [number, number, number, number];

/** one keyframe of one value: `t` is seconds from the clip's start, `ease` shapes the way to the next key */
export interface PropKey {
  t: number;
  v: number;
  ease?: KeyEase;
  /** only with `ease: "custom"` */
  curve?: EaseCurve;
}

/** the values of a clip that can change over time */
export type KeyProp = "x" | "y" | "scale" | "rotation" | "opacity" | "volume";

/**
 * Keyframes per value. A value with keys follows them (holding the first before it and the last after it)
 * and the clip's own field is ignored; a value without keys reads the clip's field as before. Keys may lie
 * outside 0..duration after a trim or a split: they still shape the part that is left.
 */
export type ClipKeys = Partial<Record<KeyProp, PropKey[]>>;

export interface TextStyle {
  font: string; // VideoFontKey
  size: number; // px at 1080 ref width
  weight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number; // px at 1080 ref
  background: string | null; // box color or null
  backgroundPadding: number;
  backgroundRadius: number;
  shadow: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  maxWidth: number; // fraction of frame width
  highlightColor: string; // color for highlighted words
  italic: boolean;
  letterSpacing: number;
  /** optional scale multiplier for line 1 (e.g. 0.68 for Brand\n*Category*\nModel product header cards) */
  secondLineScale?: number;
  /** optional scale multiplier for line 2+ (e.g. 0.54 for 3-tier Thai KOL product cards: Brand / Category / Shade) */
  thirdLineScale?: number;
  /** a line under the last line, drawn in as the text arrives */
  underline?: boolean;
  /** bend single-line text along an arc: degrees of arc, + arches up, - dips down (0 = straight) */
  arc?: number;
}

export type ClipType = "video" | "image" | "audio" | "text" | "sticker" | "effect";

interface ClipBase {
  id: string;
  trackId: string;
  type: ClipType;
  /** timeline start (s) */
  start: number;
  /** timeline duration (s) */
  duration: number;
  name?: string;
  /** set by the AI so the user can see why it was added */
  aiNote?: string;
  /** keyframes (optional: clips saved before keyframes have none) */
  keys?: ClipKeys;
}

export interface MediaClipFields {
  assetId: string;
  /** source in-point (s) */
  trimStart: number;
  speed: number;
  volume: number; // 0..2
  muted: boolean;
  fadeIn: number; // s (audio)
  fadeOut: number; // s (audio)
  /** speed that changes along the clip (optional: without it the clip runs at `speed` throughout) */
  speedCurve?: SpeedCurve;
}

export interface VideoClip extends ClipBase, MediaClipFields {
  type: "video";
  transform: Transform;
  fit: "cover" | "contain";
  filter: FilterSettings;
  transition?: Transition;
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  zoom?: ZoomKey[];
  /** mirror left-right / top-bottom */
  flipH?: boolean;
  flipV?: boolean;
  crop?: CropRect;
  /** default "normal" */
  blend?: BlendMode;
  /** optional card/border frame when placed on an overlay track (e.g. PiP) */
  frame?: ImageFrame;
  motion?: LoopMotion;
  chroma?: ChromaKey;
  mask?: ClipMask;
  /** 0..1: smear the picture along its own movement (keyframes, zoom, animations) */
  motionBlur?: number;
  stabilize?: Stabilize;
  /** keep the people in the picture and drop what is behind them */
  cutout?: boolean;
  /** what the browser still has to make for this clip (set by the AI plan) */
  todo?: ClipTodo;
}

export interface ImageClip extends ClipBase {
  type: "image";
  assetId: string;
  transform: Transform;
  fit: "cover" | "contain";
  filter: FilterSettings;
  transition?: Transition;
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  zoom?: ZoomKey[];
  /** overlay pictures only (not the main track) */
  frame?: ImageFrame;
  motion?: LoopMotion;
  /** mirror left-right / top-bottom */
  flipH?: boolean;
  flipV?: boolean;
  crop?: CropRect;
  /** default "normal" */
  blend?: BlendMode;
  chroma?: ChromaKey;
  mask?: ClipMask;
  /** 0..1: smear the picture along its own movement (keyframes, zoom, animations) */
  motionBlur?: number;
  /** keep the people in the picture and drop what is behind them */
  cutout?: boolean;
}

export interface AudioClip extends ClipBase, MediaClipFields {
  type: "audio";
  role?: "music" | "sfx" | "voice";
  /** lower this clip while any video clip has speech audio */
  duck?: boolean;
  /** repeat the source when the clip is longer than the file (music beds) */
  loop?: boolean;
  /** the beats found in the file, in source seconds: drawn on the clip, and things snap to them */
  beats?: number[];
  /** what the browser still has to make for this clip (set by the AI plan) */
  todo?: ClipTodo;
}

export interface TextClip extends ClipBase {
  type: "text";
  text: string;
  /** "title" = headline / label, "caption" = subtitle line */
  role: "title" | "caption" | "cta" | "price" | "label";
  style: TextStyle;
  transform: Transform;
  /** words (substrings) drawn in style.highlightColor */
  highlights?: string[];
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  motion?: LoopMotion;
}

export interface StickerClip extends ClipBase {
  type: "sticker";
  emoji: string;
  transform: Transform;
  size: number; // px at 1080 ref
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  motion?: LoopMotion;
}

export type EffectKind = "flash" | "shake" | "zoom-pulse" | "vignette" | "blur" | "black-white" | "glow";

/** An adjustment-layer style effect applied to everything below it while active. */
export interface EffectClip extends ClipBase {
  type: "effect";
  effect: EffectKind;
  intensity: number; // 0..1
}

export type Clip = VideoClip | ImageClip | AudioClip | TextClip | StickerClip | EffectClip;
export type VisualClip = VideoClip | ImageClip | TextClip | StickerClip;

export type TrackKind = "video" | "overlay" | "text" | "audio" | "effect";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface Project {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  fps: number;
  background: string;
  /** Tracks in display order: index 0 is the TOP track (drawn last / on top). */
  tracks: Track[];
  clips: Clip[];
  assets: MediaAsset[];
  /** named points on the ruler (optional: older saved projects have none) */
  markers?: Marker[];
  /** the template this project was started from: an export of it counts for the template's maker */
  templateId?: string;
}

export const ASPECT_SIZES: Record<AspectRatio, { w: number; h: number; label: string }> = {
  "9:16": { w: 1080, h: 1920, label: "9:16 TikTok / Reels / Shorts" },
  "3:4": { w: 1080, h: 1440, label: "3:4 Lemon8" },
  "1:1": { w: 1080, h: 1080, label: "1:1 โพสต์สี่เหลี่ยม" },
  "4:5": { w: 1080, h: 1350, label: "4:5 IG Feed" },
  "16:9": { w: 1920, h: 1080, label: "16:9 YouTube" },
};

export function isMediaClip(c: Clip): c is VideoClip | AudioClip {
  return c.type === "video" || c.type === "audio";
}
export function isVisualClip(c: Clip): c is VisualClip {
  return c.type === "video" || c.type === "image" || c.type === "text" || c.type === "sticker";
}
export function clipEnd(c: Clip) {
  return c.start + c.duration;
}

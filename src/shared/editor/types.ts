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
  | "tracking-in"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "zoom-in"
  | "zoom-out"
  | "typewriter"
  | "bounce"
  | "wipe"
  | "word-pop"
  | "swing"
  | "drop"
  | "blur-in";

/** a small movement that keeps going while the clip is on screen, so overlays never sit dead still */
export type LoopMotionType = "none" | "float" | "sway" | "pulse" | "wiggle" | "spin";

export interface LoopMotion {
  type: LoopMotionType;
  /** 0..1, how far it moves */
  amount: number;
  /** cycles per second */
  speed: number;
}

/** how a picture overlay is framed */
export type ImageFrame = "none" | "outline" | "shadow" | "torn" | "circle" | "polaroid";

export interface ClipAnimation {
  type: AnimationType;
  duration: number; // seconds
}

export type TransitionType = "none" | "fade" | "flash" | "zoom" | "slide-left" | "slide-up" | "whip" | "blur" | "dip-black";

export interface Transition {
  type: TransitionType;
  duration: number; // seconds, applied at the START of the clip it is attached to
}

/** A keyframed zoom ("punch-in") on a media clip, times relative to clip start. */
export interface ZoomKey {
  t: number; // seconds from clip start
  scale: number;
  x: number; // focus point 0..1
  y: number;
}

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
  /** optional scale multiplier for lines after line 0 (e.g. 0.62 for Brand\nModel product header cards) */
  secondLineScale?: number;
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
  motion?: LoopMotion;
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
}

export interface AudioClip extends ClipBase, MediaClipFields {
  type: "audio";
  role?: "music" | "sfx" | "voice";
  /** lower this clip while any video clip has speech audio */
  duck?: boolean;
  /** repeat the source when the clip is longer than the file (music beds) */
  loop?: boolean;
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

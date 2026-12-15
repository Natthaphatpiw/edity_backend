/**
 * The image tool behind POST /v1/ai/image: pictures for the planner's `image` ops.
 *
 * - search:   free-to-use pictures (Openverse first, Wikimedia Commons as fallback). Only licences
 *             that allow commercial use and changes (CC0, public domain, CC BY), so a creator can
 *             post the clip from a TikTok Shop account. The credit travels with the picture.
 * - generate: an AI-drawn picture, Gemini (default) or OpenAI. Costs money per picture, so the
 *             browser only asks when the creator switched AI pictures on.
 *
 * Pictures come back inline as base64 (≈1–2 MB); the browser keeps them like an uploaded file.
 */
import { createHash } from "node:crypto";
import { AIError, STAGES } from "./gemini";
import { openaiDirectImagePrompt, openaiKey, openaiTranslateQuery } from "./openai";
import { IMAGE_LOOKS, IMAGE_STUDIO_STYLES, type ImageLook, type ImageProvider, type ImageStudioStyle } from "../shared/ai/contracts";
import type { ImageCredit } from "../shared/editor/types";

export interface ImageResult {
  data: string;
  mimeType: string;
  width?: number;
  height?: number;
  /** true when the background is already transparent (cut-out) */
  transparent: boolean;
  /** the picture sits on plain white; the browser may cut it out */
  whiteBackground?: boolean;
  credit: ImageCredit;
  model?: string;
  /** art-directed prompt actually sent to the image model (shown for easy iteration) */
  enhancedPrompt?: string;
}

const UA = "Edity/1.0 (+https://edity-five.vercel.app)";
const MAX_DOWNLOAD = 8 * 1024 * 1024;

/** looks whose subject should stand alone on a transparent background */
export const CUTOUT_LOOKS: ImageLook[] = ["photo-cutout", "cartoon", "3d", "flat-icon"];

const LOOK_STYLE: Record<ImageLook, string> = {
  "photo-cutout": "crisp studio commercial product photography of the single subject alone, clean sharp edges, soft diffused natural daylight, zero clutter, no ground shadow",
  realistic: "editorial lifestyle photography, authentic natural daylight, 50mm lens shallow depth of field, refined true-to-life skin and material textures, tasteful Korean/Thai magazine aesthetic, not glossy or AI-plastic",
  cartoon: "clean modern cute hand-drawn creator sticker illustration, gentle pastel palette, neat crisp linework, charming minimal detail, single centered subject",
  painting: "delicate soft watercolour illustration on warm textured cold-press paper, airy gentle pastel tones, understated artisanal feel",
  "3d": "clean minimalist matte-ceramic 3D render, soft studio rim light, tasteful subtle pastel colours, single centered subject",
  "flat-icon": "clean minimal flat vector graphic with 2–3 harmonious colours, crisp geometry, single centered subject",
};

const STUDIO_STYLE_GUIDE: Record<ImageStudioStyle, string> = {
  "editorial-photo":
    "Tasteful minimalist editorial photograph (like Pinterest / Korean-Thai beauty & lifestyle magazine), soft natural window daylight, authentic textures, clean uncluttered framing, subtle warm-neutral grading, zero AI-plastic sheen.",
  "mood-scene":
    "Candid cinematic lifestyle portrait or atmospheric scene matching a Thai/East-Asian social creator's aesthetic, natural daylight, authentic clothing & environment, effortless real-camera 50mm photography feel, crisp focal subject that reads clearly even as a phone overlay card.",
  "product-cutout":
    "Single isolated hero object/ingredient/product shot in crisp soft studio lighting, clean silhouette with sharp focus, isolated on a transparent background, ready to float cleanly over a vertical video.",
  "cute-sticker":
    "Charming minimal hand-drawn creator sticker illustration with clean soft outlines, warm tasteful colours, isolated single subject on a transparent background, zero background clutter.",
  "3d-clean":
    "Clean modern minimalist 3D miniature object with soft matte-satin texture and gentle studio lighting, isolated single subject on a transparent background.",
  watercolor:
    "Delicate airy watercolour painting on fine textured paper, gentle soft tones, tasteful beauty/lifestyle editorial illustration.",
};

const CREATOR_ART_DIRECTOR_SYSTEM = `You are a senior visual art director for Thai TikTok, Reels, and Lemon8 creators.
Your job: rewrite a creator's short Thai or English image idea into ONE concise, vivid, high-taste English image-generation prompt (35–70 words) that looks authentic, tasteful, and ready to place inside a vertical social video.

Rules:
- Respect the user's exact subject, vibe, clothing, gender, mood, or object — never invent unrelated extra props.
- For people/lifestyle scenes described in Thai (e.g. "ผู้ชายสะอาดใส่เสื้อลินินสีขาว", "สาวผิวโกลว์"), default to natural authentic East/Southeast Asian aesthetic with realistic candid 50mm natural-light photography (avoid over-airbrushed plastic AI skin or cheesy fantasy neon).
- Apply the requested style guide faithfully (if cutout/transparent is requested, explicitly specify single centered isolated subject on a transparent background with clean edges).
- Always end with: "no text, no letters, no logos, no watermark, no border".
- Output ONLY the final English prompt as plain text, with no quotes or preamble.`;

export const providersReady = () => ({ search: true, gemini: !!process.env.GEMINI_API_KEY, openai: !!process.env.OPENAI_API_KEY });

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * The words sent with a picture to change: the creator's instruction, plus a plain rule to keep
 * everything they did not mention, so a "make the background pink" does not redraw the product.
 */
export function editPrompt(instruction: string, transparent: boolean) {
  return [
    `Edit the attached image. Change only this: ${instruction}.`,
    "Keep everything else exactly as it is: the same subject, shape, colours, labels, text, framing and lighting.",
    "Do not add text, logos or watermarks.",
    transparent ? "Keep the background transparent." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function buildPrompt(subject: string, look: ImageLook, transparent: boolean, style?: ImageStudioStyle) {
  return [
    subject,
    style && style in STUDIO_STYLE_GUIDE ? STUDIO_STYLE_GUIDE[style] : (LOOK_STYLE[look] ?? LOOK_STYLE.realistic),
    transparent ? "isolated on a transparent background" : "",
    "no text, no letters, no logos, no watermark, no frame",
  ]
    .filter(Boolean)
    .join(". ");
}

async function directCreatorPrompt(
  subject: string,
  look: ImageLook,
  transparent: boolean,
  style: ImageStudioStyle | undefined,
  aspect: string,
  onUse?: OnUse,
): Promise<string> {
  const styleDesc = style && style in STUDIO_STYLE_GUIDE ? STUDIO_STYLE_GUIDE[style] : (LOOK_STYLE[look] ?? LOOK_STYLE.realistic);
  const input = `Creator's idea: ${subject}
Style direction: ${styleDesc}
Aspect ratio: ${aspect}
Transparent cutout required: ${transparent ? "YES (must include 'isolated on a transparent background')" : "NO"}`;

  const override = process.env.AI_MODEL_TRANSLATE?.split("#")[0].trim();
  const tryOpenAI = openaiKey() && (!override || /^openai:|^(gpt-|o1|o3|o4)/i.test(override));
  if (tryOpenAI) {
    const model = override ? override.replace(/^openai:/i, "").split(":")[0] : "gpt-6-luna";
    const oa = await openaiDirectImagePrompt(CREATOR_ART_DIRECTOR_SYSTEM, input, model);
    if (oa) {
      onUse?.({ provider: "openai", model: oa.model, usage: oa.usage });
      const p = oa.prompt;
      return transparent && !/transparent background/i.test(p) ? `${p}, isolated on a transparent background` : p;
    }
  }
  const key = process.env.GEMINI_API_KEY?.trim();
  if (key) {
    const model =
      process.env.GEMINI_MODEL_TRANSLATE?.split("#")[0].trim() ||
      (override && !/^openai:|^(gpt-|o1|o3|o4)/i.test(override) ? override.replace(/^gemini:/i, "").split(":")[0] : "") ||
      STAGES.pictures.model;
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${CREATOR_ART_DIRECTOR_SYSTEM}\n\n${input}` }] }],
          generationConfig: { maxOutputTokens: 280, temperature: 0.3, thinkingConfig: { thinkingLevel: "low" } },
        }),
        signal: AbortSignal.timeout(12_000),
      });
      const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; usageMetadata?: ContentUsage };
      if (r.ok) onUse?.({ provider: "gemini", model, usage: j.usageMetadata });
      const text = j.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
      const out = text.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 750);
      if (out.length >= 12) {
        return transparent && !/transparent background/i.test(out) ? `${out}, isolated on a transparent background` : out;
      }
    } catch {
      /* fall through to deterministic buildPrompt */
    }
  }
  return buildPrompt(subject, look, transparent, style);
}

/* ------------------------------- generate ------------------------------- */

const GEMINI_ASPECTS = new Set(["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9"]);

/** models that honour imageConfig.background (others get a white background instead) */
const TRANSPARENT_GEMINI = new Set(["gemini-nano-banana-3"]);

/** a picture the creator already has, sent along to be changed rather than drawn again */
export interface SourceImage {
  data: string;
  mimeType: string;
}

async function geminiImage(prompt: string, aspect: string, transparent: boolean, source?: SourceImage): Promise<Omit<ImageResult, "credit">> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
  const models = [process.env.GEMINI_IMAGE_MODEL?.split("#")[0].trim() || "gemini-nano-banana-3", "gemini-3.1-flash-lite-image"].filter(
    (m, i, a) => m && a.indexOf(m) === i,
  );
  let last: unknown;
  for (const model of models) {
    const cutout = transparent && TRANSPARENT_GEMINI.has(model);
    const text = transparent && !cutout ? prompt.replace("isolated on a transparent background", "isolated on a plain pure white background") : prompt;
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: source ? [{ inlineData: { mimeType: source.mimeType, data: source.data } }, { text }] : [{ text }] }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: { aspectRatio: GEMINI_ASPECTS.has(aspect) ? aspect : "1:1", imageSize: "1K", ...(cutout ? { background: "TRANSPARENT" } : {}) },
          },
        }),
        signal: AbortSignal.timeout(110_000),
      });
      const j = (await r.json().catch(() => ({}))) as {
        error?: { message?: string; status?: string };
        promptFeedback?: { blockReason?: string };
        candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { mimeType: string; data: string } }[] } }[];
      };
      if (r.status === 429) throw new AIError("AI วาดภาพไม่ว่างตอนนี้ ลองใหม่อีกครั้ง", 429);
      if (r.status === 401 || r.status === 403) throw new AIError("คีย์ Gemini ใช้สร้างภาพไม่ได้", 503);
      if (!r.ok) throw new AIError(`Gemini สร้างภาพไม่สำเร็จ (${j.error?.status ?? r.status})`, r.status === 400 ? 422 : 502);
      if (j.promptFeedback?.blockReason) throw new AIError("ภาพนี้สร้างไม่ได้ ลองเปลี่ยนคำอธิบาย", 422);
      const cand = j.candidates?.[0];
      const img = cand?.content?.parts?.find((p) => p.inlineData)?.inlineData;
      if (!img) throw new AIError(/SAFETY|PROHIBITED|RECITATION/.test(cand?.finishReason ?? "") ? "ภาพนี้สร้างไม่ได้ ลองเปลี่ยนคำอธิบาย" : "AI ไม่ได้ส่งภาพกลับมา", 422);
      return { data: img.data, mimeType: img.mimeType, transparent: cutout, whiteBackground: transparent && !cutout, model };
    } catch (e) {
      last = e;
      // a blocked prompt is blocked on every model; anything else may work on the next one
      if (e instanceof AIError && e.status === 422 && /เปลี่ยนคำอธิบาย/.test(e.message)) throw e;
    }
  }
  throw last instanceof AIError ? last : new AIError("Gemini สร้างภาพไม่สำเร็จ", 502);
}

const OPENAI_SIZES: Record<string, string> = { "1:1": "1024x1024", "2:3": "1024x1536", "3:4": "1024x1536", "4:5": "1024x1536", "9:16": "1024x1536", "3:2": "1536x1024", "4:3": "1536x1024", "16:9": "1536x1024" };

async function openaiImage(prompt: string, aspect: string, transparent: boolean, userId?: string, source?: SourceImage): Promise<Omit<ImageResult, "credit">> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new AIError("ยังไม่ได้ตั้งค่า OPENAI_API_KEY บนเซิร์ฟเวอร์", 503);
  const model = process.env.OPENAI_IMAGE_MODEL?.split("#")[0].trim() || "gpt-image-2.6-flare";
  const fields: Record<string, string> = {
    model,
    prompt,
    size: OPENAI_SIZES[aspect] ?? "1024x1024",
    quality: process.env.OPENAI_IMAGE_QUALITY?.split("#")[0].trim() || "medium",
    background: transparent ? "transparent" : "auto",
    output_format: "webp",
    output_compression: "88",
    moderation: "auto",
    n: "1",
    ...(userId ? { safety_identifier: createHash("sha256").update(`edity:${userId}`).digest("hex").slice(0, 40) } : {}),
  };
  let r: Response;
  if (source) {
    // changing a picture goes through the edits endpoint, which takes the picture as a file
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const ext = source.mimeType.split("/")[1] || "png";
    form.append("image[]", new Blob([Buffer.from(source.data, "base64")], { type: source.mimeType }), `source.${ext}`);
    r = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(150_000),
    });
  } else {
    r = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ ...fields, output_compression: 88, n: 1 }),
      signal: AbortSignal.timeout(150_000),
    });
  }
  const j = (await r.json().catch(() => ({}))) as { data?: { b64_json?: string }[]; error?: { code?: string; message?: string } };
  if (j.error?.code === "moderation_blocked") throw new AIError("ภาพนี้สร้างไม่ได้ ลองเปลี่ยนคำอธิบาย", 422);
  if (r.status === 401 || r.status === 403) throw new AIError("คีย์ OpenAI ใช้สร้างภาพไม่ได้", 503);
  if (r.status === 429) throw new AIError("AI วาดภาพไม่ว่างตอนนี้ ลองใหม่อีกครั้ง", 429);
  const b64 = j.data?.[0]?.b64_json;
  if (!r.ok || !b64) throw new AIError(`OpenAI สร้างภาพไม่สำเร็จ (${j.error?.code ?? r.status})`, r.status === 400 ? 422 : 502);
  return { data: b64, mimeType: "image/webp", transparent, model };
}

export async function generateImage(o: {
  provider: ImageProvider;
  subject: string;
  look: ImageLook;
  style?: ImageStudioStyle;
  aspect: string;
  enhance?: boolean;
  /** change this picture instead of drawing a new one */
  source?: SourceImage;
  userId?: string;
  onUse?: OnUse;
}): Promise<ImageResult> {
  const subject = clean(o.subject, 600);
  if (!subject) throw new AIError(o.source ? "บอกก่อนว่าอยากแก้ภาพตรงไหน" : "บอกก่อนว่าอยากได้ภาพอะไร", 400);
  const studioStyle = o.style && o.style in IMAGE_STUDIO_STYLES ? o.style : undefined;
  const look: ImageLook = studioStyle ? IMAGE_STUDIO_STYLES[studioStyle].look : o.look in IMAGE_LOOKS ? o.look : "realistic";
  const transparent = studioStyle ? IMAGE_STUDIO_STYLES[studioStyle].transparent : CUTOUT_LOOKS.includes(look);
  const prompt = o.source
    ? editPrompt(subject, transparent)
    : o.enhance === true
      ? await directCreatorPrompt(subject, look, transparent, studioStyle, o.aspect, o.onUse)
      : buildPrompt(subject, look, transparent, studioStyle);
  const out = o.provider === "openai" ? await openaiImage(prompt, o.aspect, transparent, o.userId, o.source) : await geminiImage(prompt, o.aspect, transparent, o.source);
  return {
    ...out,
    enhancedPrompt: prompt,
    credit: { source: o.provider === "openai" ? "openai" : "gemini", title: subject.slice(0, 120), creator: o.provider === "openai" ? "OpenAI" : "Google Gemini", license: "AI-generated", query: subject, look },
  };
}

/* ------------------------------- search ------------------------------- */

/** only public https hosts (the URLs come from Openverse / Wikimedia, never from the client) */
function safeUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    const h = u.hostname;
    if (h === "localhost" || /^[\d.]+$/.test(h) || h.includes(":") || h.endsWith(".local") || h.endsWith(".internal")) return null;
    return u;
  } catch {
    return null;
  }
}

async function download(url: string): Promise<{ data: string; mimeType: string }> {
  const u = safeUrl(url);
  if (!u) throw new Error("bad url");
  const r = await fetch(u, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`download ${r.status}`);
  const type = (r.headers.get("content-type") || "").split(";")[0].trim();
  if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) throw new Error(`not an image: ${type}`);
  const len = Number(r.headers.get("content-length") || 0);
  if (len > MAX_DOWNLOAD) throw new Error("too big");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_DOWNLOAD) throw new Error("too big");
  return { data: buf.toString("base64"), mimeType: type };
}

const LICENSE_LABEL: Record<string, string> = { cc0: "CC0", pdm: "Public Domain", by: "CC BY" };

/** words that say how, not what — they should not decide relevance */
const STOP = new Set(["isolated", "photo", "image", "picture", "closeup", "close", "up", "on", "white", "background", "the", "a", "an", "of", "and", "with", "fresh", "single", "cutout", "cut", "out"]);
const tokens = (q: string) =>
  q
    .toLowerCase()
    .split(/[^a-z0-9\u0E00-\u0E7F]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
/** share of the query's words found in the text (0..1); plural "s" ignored */
function relevance(query: string, text: string) {
  const want = tokens(query);
  if (!want.length) return 1;
  const have = new Set(tokens(text).map((w) => w.replace(/s$/, "")));
  return want.filter((w) => have.has(w.replace(/s$/, ""))).length / want.length;
}

const stem = (w: string) => w.replace(/(es|s)$/, "");
/**
 * Is the title *about* the query? Its main noun is the last word before "of/in/with…"
 * ("Fresh Lychees" yes; "Lychee Martini", "Rose garden" no: a drink and a garden).
 */
function headMatch(query: string, title: string) {
  const main = title.toLowerCase().split(/\s(?:of|in|on|with|at|from|by|and|for)\s|[-,(|:–]/)[0];
  const words = tokens(main).filter((w) => !/^\d+$/.test(w));
  if (!words.length) return 0;
  const head = stem(words[words.length - 1]);
  const want = tokens(query).map(stem);
  if (want.includes(head)) return 0.06;
  return words.length > 1 ? -0.07 : 0;
}

/** small penalty for titles about something more than the query (a jam, a microscope slide, a map) */
const ODD = /microscop|diagram|map|logo|chart|poster|label|packag|recipe|menu|screenshot/i;
function offTopic(query: string, title: string) {
  const extra = tokens(title).filter((w) => !tokens(query).includes(w)).length;
  return Math.min(0.08, extra * 0.01) + (ODD.test(title) && !ODD.test(query) ? 0.3 : 0);
}

type OpenverseHit = {
  title?: string;
  url: string;
  width?: number;
  height?: number;
  license: string;
  license_version?: string;
  license_url?: string;
  creator?: string;
  foreign_landing_url?: string;
  filetype?: string;
  tags?: { name: string }[];
};

/** best Openverse matches, scored by how many query words the title and tags contain */
async function openverseHits(query: string, look: ImageLook): Promise<{ hit: OpenverseHit; score: number; about: boolean }[]> {
  // public-domain stock (StockSnap, rawpixel…) and CC BY (mostly Flickr) are asked for apart: in one
  // 20-result page, Flickr's "Strawberry Fair" and "Strawberry Moon" crowd out actual strawberries
  const page = async (license: string) => {
    const qs = new URLSearchParams({ q: query, license, page_size: "20", mature: "false" });
    if (look === "cartoon" || look === "flat-icon") qs.set("category", "illustration");
    else if (look === "realistic" || look === "photo-cutout") qs.set("category", "photograph");
    const r = await fetch(`https://api.openverse.org/v1/images/?${qs}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(12_000) });
    if (!r.ok) return [];
    return ((await r.json()) as { results?: OpenverseHit[] }).results ?? [];
  };
  const [free, by] = await Promise.all([page("cc0,pdm").catch(() => []), page("by").catch(() => [])]);
  const seen = new Set<string>();
  return [free, by]
    .flatMap((list, l) => list.map((hit, i) => ({ hit, rank: i + l * 0.5 })))
    .filter(({ hit: x }) => (x.width ?? 0) >= 400 && (x.height ?? 0) >= 400 && !/svg|tif/i.test(x.filetype ?? "") && !seen.has(x.url) && !!seen.add(x.url))
    .map(({ hit, rank }) => {
      const head = headMatch(query, hit.title ?? "");
      const tagged = relevance(query, (hit.tags ?? []).map((t) => t.name).join(" ")) >= 0.99;
      return {
        hit,
        score: relevance(query, `${hit.title ?? ""} ${(hit.tags ?? []).map((t) => t.name).join(" ")}`) - rank * 0.002 - offTopic(query, hit.title ?? "") + head,
        // the picture is of the thing (title's main noun, or tagged with it), not merely named after it
        // (a tag alone is not enough when the title names something else: "Strawberry Moon" is tagged "strawberry moon")
        about: head > 0 || (tagged && head === 0),
      };
    })
    .sort((a, b) => b.score - a.score);
}

async function openverseTake(query: string, hits: { hit: OpenverseHit }[]): Promise<ImageResult | null> {
  for (const { hit: x } of hits.slice(0, 3)) {
    try {
      const img = await download(x.url);
      return {
        ...img,
        width: x.width,
        height: x.height,
        transparent: false,
        credit: {
          source: "openverse",
          title: clean(x.title, 140) || query,
          creator: clean(x.creator, 80) || "ไม่ระบุชื่อ",
          license: `${LICENSE_LABEL[x.license] ?? x.license.toUpperCase()}${x.license_version && x.license !== "pdm" && x.license !== "cc0" ? ` ${x.license_version}` : ""}`,
          licenseUrl: x.license_url,
          pageUrl: x.foreign_landing_url,
          query,
        },
      };
    } catch {
      /* try the next result */
    }
  }
  return null;
}

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** Commons is full of paintings and engravings; a photo look should not get one */
const WIKIMEDIA_EXCLUDE: Partial<Record<ImageLook, string>> = {
  realistic: ' -painting -drawing -illustration -engraving -lithograph -poster -"oil on canvas"',
  "photo-cutout": ' -painting -drawing -illustration -engraving -lithograph -poster -"oil on canvas"',
};

async function wikimedia(query: string, look: ImageLook): Promise<ImageResult | null> {
  const qs = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap${WIKIMEDIA_EXCLUDE[look] ?? ""}`,
    gsrnamespace: "6",
    gsrlimit: "10",
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: "1024",
    iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ObjectName",
  });
  const r = await fetch(`https://commons.wikimedia.org/w/api.php?${qs}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) return null;
  const j = (await r.json()) as {
    query?: {
      pages?: {
        title: string;
        index?: number;
        imageinfo?: { thumburl?: string; thumbwidth?: number; thumbheight?: number; descriptionurl?: string; mime?: string; extmetadata?: Record<string, { value: string }> }[];
      }[];
    };
  };
  const pages = [...(j.query?.pages ?? [])]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .filter((pg) => relevance(query, `${pg.title} ${pg.imageinfo?.[0]?.extmetadata?.ObjectName?.value ?? ""}`) >= 0.5)
    .sort((a, b) => offTopic(query, a.title) - headMatch(query, a.title.replace(/^File:|\.[a-z]+$/gi, "")) - (offTopic(query, b.title) - headMatch(query, b.title.replace(/^File:|\.[a-z]+$/gi, ""))));
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    const lic = ii?.extmetadata?.LicenseShortName?.value ?? "";
    // commercial use + changes allowed, no share-alike
    if (!ii?.thumburl || !/^(CC0|Public domain|PD|CC BY \d)/i.test(lic) || /SA/i.test(lic)) continue;
    if (!/jpeg|png|webp/.test(ii.mime ?? "")) continue;
    try {
      const img = await download(ii.thumburl);
      return {
        ...img,
        width: ii.thumbwidth,
        height: ii.thumbheight,
        transparent: false,
        credit: {
          source: "wikimedia",
          title: stripHtml(ii.extmetadata?.ObjectName?.value ?? "") || pg.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, ""),
          creator: stripHtml(ii.extmetadata?.Artist?.value ?? "").slice(0, 80) || "ไม่ระบุชื่อ",
          license: lic,
          licenseUrl: ii.extmetadata?.LicenseUrl?.value,
          pageUrl: ii.descriptionurl,
          query,
        },
      };
    } catch {
      /* next */
    }
  }
  return null;
}

/** the free libraries are searched in English: a Thai query ("ราสป์เบอร์รีสด") becomes "fresh raspberry" */
type ContentUsage = { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
type TranslateUsage =
  | { provider: "gemini"; model: string; usage: ContentUsage | undefined }
  | { provider: "openai"; model: string; usage: unknown };
type OnUse = (u: TranslateUsage) => void;

/** the model that turns a Thai picture query into English, as configured now (for the admin console) */
export function translateModel(): string {
  const override = process.env.AI_MODEL_TRANSLATE?.split("#")[0].trim();
  const forOpenAI = !override || /^openai:|^(gpt-|o1|o3|o4)/i.test(override);
  if (openaiKey() && forOpenAI) return override ? override.replace(/^openai:/i, "").split(":")[0] : "gpt-6-luna";
  return process.env.GEMINI_MODEL_TRANSLATE?.split("#")[0].trim() || (override && !forOpenAI ? override.replace(/^gemini:/i, "").split(":")[0] : "") || STAGES.pictures.model;
}

async function englishQuery(q: string, onUse?: OnUse): Promise<string> {
  if (!/[\u0E00-\u0E7F]/.test(q)) return q;
  // Prefer ultra-cheap OpenAI gpt-6-luna ($0.10/$0.50 per 1M) when OPENAI_API_KEY is available
  const override = process.env.AI_MODEL_TRANSLATE?.split("#")[0].trim();
  const tryOpenAI = openaiKey() && (!override || /^openai:|^(gpt-|o1|o3|o4)/i.test(override));
  if (tryOpenAI) {
    const model = override ? override.replace(/^openai:/i, "").split(":")[0] : "gpt-6-luna";
    const oa = await openaiTranslateQuery(q, model);
    if (oa) {
      onUse?.({ provider: "openai", model: oa.model, usage: oa.usage });
      return oa.query;
    }
  }
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return q;
  const model =
    process.env.GEMINI_MODEL_TRANSLATE?.split("#")[0].trim() ||
    (override && !/^openai:|^(gpt-|o1|o3|o4)/i.test(override) ? override.replace(/^gemini:/i, "").split(":")[0] : "") ||
    STAGES.pictures.model;
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Turn this Thai description of a picture into an English stock-photo search query of 1 to 3 common nouns (no brand names, no adjectives about style). Answer with the query only.\n\n${q}`,
              },
            ],
          },
        ],
        // thinking would eat a small token cap and leave no answer
        generationConfig: { maxOutputTokens: 200, temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; usageMetadata?: ContentUsage };
    if (r.ok) onUse?.({ provider: "gemini", model, usage: j.usageMetadata });
    const text = j.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
    const out = text.replace(/["'`.\n]/g, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
    return /^[a-z0-9 -]{2,}$/.test(out) ? out : q;
  } catch {
    return q;
  }
}

export async function searchImage(o: { query: string; look: ImageLook; onUse?: OnUse }): Promise<ImageResult> {
  const asked = clean(o.query, 120);
  const query = asked ? await englishQuery(asked, o.onUse) : "";
  if (!query) throw new AIError("บอกก่อนว่าจะหาภาพอะไร", 400);
  const look: ImageLook = o.look in IMAGE_LOOKS ? o.look : "realistic";
  // Descriptive multi-word queries (e.g. "man white linen shirt") can miss strict matches: try progressive simplifications
  const words = tokens(query);
  const tries = [
    query,
    words.slice(0, 3).join(" "),
    words.length >= 2 ? `${words[0]} ${words[words.length - 1]}` : "",
    words.slice(0, 2).join(" "),
    words.slice(-2).join(" "),
    words[words.length - 1],
    words[0],
  ].filter((q, i, a) => q && a.indexOf(q) === i);
  for (const q of tries.slice(0, 5)) {
    const found = await searchOnce(q, look);
    if (found) return { ...found, credit: { ...found.credit, query: asked, look } };
  }
  throw new AIError(`หาภาพ "${asked}" ที่ใช้ได้ฟรีไม่เจอ`, 404);
}

async function searchOnce(query: string, look: ImageLook): Promise<ImageResult | null> {
  const hits = await openverseHits(query, look).catch(() => []);
  // every word matched on Openverse → take it; otherwise Wikimedia's title search is usually closer
  const full = hits.filter((h) => h.score >= 0.9);
  return (
    (full.length ? await openverseTake(query, full) : null) ??
    (await wikimedia(query, look).catch(() => null)) ??
    // prefer results whose title/tags are clearly about the subject, then clean partial matches (never diagrams/maps)
    (await openverseTake(query, hits.filter((h) => h.score >= 0.45 && h.about))) ??
    (await openverseTake(query, hits.filter((h) => h.score >= 0.4 && !ODD.test(h.hit.title ?? ""))))
  );
}

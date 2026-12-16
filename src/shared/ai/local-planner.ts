/**
 * Offline fallback ("โหมดจำลอง") — runs when no GEMINI_API_KEY is configured.
 * Produces the same CreativeBrief + EditScript contracts from keyword rules and
 * the deterministic signal pass, so the whole apply/undo path works without an LLM.
 */
import type { CreativeBrief, EditScript, PlanOp, PlanSegment, StylePreset } from "./contracts";
import type { Project, VideoClip } from "../editor/types";
import { mainTrack } from "../editor/ops";

interface SignalLite {
  silences: { start: number; end: number }[];
}

const has = (s: string, re: RegExp) => re.test(s);

const CATEGORIES: [RegExp, string, string][] = [
  [/น้ำหอม|perfume|กลิ่น/i, "น้ำหอม", "beauty"],
  [/ลิป|ลิปสติก|แป้ง|รองพื้น|เมคอัพ|แต่งหน้า|มาสคาร่า/i, "เครื่องสำอาง", "beauty"],
  [/สกินแคร์|เซรั่ม|ครีม|กันแดด|โฟมล้างหน้า|skincare/i, "สกินแคร์", "beauty"],
  [/อาหาร|ขนม|ร้าน|คาเฟ่|กาแฟ|ชา|อร่อย/i, "อาหาร/คาเฟ่", "food"],
  [/มือถือ|หูฟัง|โน้ตบุ๊ก|แกดเจ็ต|กล้อง|ไอที/i, "แกดเจ็ต", "tech"],
  [/เสื้อ|กางเกง|รองเท้า|กระเป๋า|แฟชั่น|ชุด/i, "แฟชั่น", "fashion"],
];

export function localBrief(prompt: string): CreativeBrief {
  const p = prompt.trim();
  const cat = CATEGORIES.find(([re]) => re.test(p));
  const product = cat?.[1] ?? "สินค้า";
  const shop = has(p, /ขาย|ตะกร้า|ราคา|โปร|ลด|tiktok ?shop|ช้อป|สั่งซื้อ/i);
  const lemon8 = has(p, /lemon8|เลมอน|มินิมอล|minimal|ละมุน|คาเฟ่/i);
  const teen = has(p, /วัยรุ่น|gen ?z|เจนซี|เด็ก|มัน|ปัง|ไว|เร็ว|สนุก|ไวรัล/i);
  const honest = has(p, /จริงใจ|ตรงๆ|ตรง ๆ|ไม่อวย|ข้อเสีย/i);
  const luxury = has(p, /หรู|พรีเมียม|luxury|แพง/i);

  let style: StylePreset = "kol-review";
  if (lemon8) style = "lemon8-minimal";
  else if (shop) style = "tiktok-shop";
  else if (honest) style = "honest-review";
  else if (luxury) style = "beauty-glam";
  else if (teen && cat?.[2] !== "beauty") style = "teen-fast";

  const platform: CreativeBrief["platform"] = lemon8 ? "lemon8" : has(p, /reels|ไอจี|instagram/i) ? "reels" : has(p, /shorts|youtube/i) ? "shorts" : "tiktok";
  const aspect: CreativeBrief["aspectRatio"] = platform === "lemon8" ? "3:4" : "9:16";
  const aggressive = style === "teen-fast" || style === "tiktok-shop" ? "high" : style === "honest-review" ? "low" : "medium";
  const music =
    style === "lemon8-minimal" ? "chill-lofi" : luxury || cat?.[2] === "beauty" ? (teen ? "upbeat-pop" : "luxury-ambient") : style === "tiktok-shop" ? "upbeat-pop" : teen ? "hype-trap" : "upbeat-pop";
  const secMatch = p.match(/(\d+)\s*(วิ|วินาที|s\b)/);
  const minMatch = p.match(/(\d+)\s*นาที/);
  const target = secMatch ? +secMatch[1] : minMatch ? +minMatch[1] * 60 : 0;

  const titleByStyle: Record<StylePreset, string[]> = {
    "kol-review": [`${product}ที่ต้องลอง!`, `รีวิว${product}แบบโนสปอน`],
    "teen-fast": [`${product}ตัวนี้ ดีจริงหรือแค่กระแส?`, `ใครยังไม่มี${product}ตัวนี้ ฟังก่อน!`],
    "tiktok-shop": [`${product}ราคานี้ คุ้มไหม?`, `ของมันต้องมี! ${product}ตัวดัง`],
    "honest-review": [`รีวิว${product}แบบจริงใจ`, `ใช้จริง 7 วัน เป็นยังไง`],
    "lemon8-minimal": [`${product}ที่ใช้ทุกวัน`, `my daily ${product}`],
    "beauty-glam": [`${product}กลิ่นนี้ ใครได้กลิ่นต้องถาม`, `ของดีบอกต่อ ✨`],
    custom: [`รีวิว${product}`],
  };

  return {
    refinedPrompt: `${p}\n\n(โหมดจำลอง) ตีความเป็น: คลิป${product} สไตล์ ${style} สำหรับ ${platform} อัตราส่วน ${aspect} ตัดช่วงเงียบ${aggressive === "high" ? "แบบเข้ม" : aggressive === "low" ? "เฉพาะช่วงยาว" : "ปานกลาง"} ใส่ฮุก 3 วิแรก เพลงประกอบ และ CTA ท้ายคลิป`,
    contentType: shop ? "tiktok-shop" : "product-review",
    product: { name: product, category: cat?.[1] ?? "ทั่วไป", keyBenefits: [], price: "", promo: "" },
    audience: teen ? "วัยรุ่น 16–24 ปี ชอบคลิปเร็ว มีมุก" : "ผู้ชมทั่วไปที่สนใจ" + product,
    platform,
    aspectRatio: aspect,
    tone: teen ? "สนุก เร็ว เป็นกันเอง" : style === "beauty-glam" ? "หรู ละมุน น่าหลงใหล" : "จริงใจ อ่านง่าย",
    stylePreset: style,
    pacing: {
      targetDurationSec: target,
      cutAggressiveness: aggressive,
      minSilenceToCutSec: aggressive === "high" ? 0.35 : aggressive === "medium" ? 0.6 : 1.0,
      removeFillers: aggressive !== "low",
      retakes: "keep-last",
    },
    hook: { strategy: "ตั้งคำถาม/ความอยากรู้ใน 3 วิแรก", titleIdeas: titleByStyle[style] },
    captions: {
      enabled: true,
      mode: style === "kol-review" || style === "beauty-glam" ? "selective-focus" : "full-punchy",
      preset: style === "teen-fast" ? "caption-punchy" : style === "lemon8-minimal" ? "caption-minimal" : "caption-kol-clean",
      highlightKeywords: [product],
      maxCharsPerLine: 13,
    },
    overlays: {
      // the reference hooks are white (or a pastel highlight); yellow is kept for short emphasis words
      titlePreset: style === "lemon8-minimal" || style === "beauty-glam" ? "editorial-title" : "title-tiktok",
      productHeaderPreset: style === "beauty-glam" ? "editorial-tag" : "kol-card",
      showPrice: shop,
      cta: shop ? "กดตะกร้าได้เลย" : "ตัวไหนน่าลอง เม้นต์บอกหน่อย",
    },
    audio: { music, musicVolume: 0.1, sfxDensity: style === "lemon8-minimal" ? "none" : style === "honest-review" ? "low" : teen ? "medium" : "low" },
    visual: {
      filterPreset: style === "lemon8-minimal" ? "pastel" : style === "beauty-glam" || cat?.[1] === "น้ำหอม" ? "warm" : teen ? "vivid" : "bright",
      zoomFrequency: teen || shop ? "high" : style === "lemon8-minimal" ? "none" : "medium",
      transitions: teen ? "energetic" : "subtle",
    },
    compliance: { disclosure: has(p, /สปอนเซอร์|โฆษณา|sponsored|ได้รับการสนับสนุน|ad\b/i), riskyClaimsToAvoid: ["หายขาด", "100%", "ถาวร", "ดีที่สุดในโลก"] },
    assumptions: [
      `เดาว่าเป็นคลิป${product}จากคำในคำสั่ง`,
      "โหมดจำลองไม่ได้ดูภาพ/ฟังเสียงจริง ใช้การตรวจจับเสียงเงียบอย่างเดียว",
      "ยังทำซับอัตโนมัติไม่ได้ (ต้องเชื่อม Gemini เพื่อถอดเสียง)",
    ],
  };
}

/** speech ranges = source range minus silences, with breathing room */
function keepRanges(from: number, to: number, silences: { start: number; end: number }[], minSilence: number) {
  const pad = 0.12;
  const out: { from: number; to: number }[] = [];
  let cur = from;
  for (const s of silences) {
    if (s.end <= from || s.start >= to) continue;
    if (s.end - s.start < minSilence) continue;
    const cutA = Math.max(from, s.start + pad);
    const cutB = Math.min(to, s.end - pad);
    if (cutB - cutA < 0.2) continue;
    if (cutA - cur > 0.25) out.push({ from: cur, to: cutA });
    cur = cutB;
  }
  if (to - cur > 0.25) out.push({ from: cur, to });
  return out;
}

export function localPlan(brief: CreativeBrief, project: Project, signals: Record<string, SignalLite | undefined>): EditScript {
  const main = mainTrack(project);
  const clips = project.clips.filter((c): c is VideoClip => c.trackId === main.id && c.type === "video").sort((a, b) => a.start - b.start);
  const segments: PlanSegment[] = [];
  const energetic = brief.visual.transitions === "energetic";
  for (const c of clips) {
    const from = c.trimStart;
    const to = c.trimStart + c.duration * c.speed;
    const sil = signals[c.assetId]?.silences ?? [];
    const ranges = keepRanges(from, to, sil, brief.pacing.minSilenceToCutSec);
    for (const r of ranges.length ? ranges : [{ from, to }]) {
      segments.push({
        assetId: c.assetId,
        from: r.from,
        to: r.to,
        speed: brief.stylePreset === "teen-fast" ? 1.1 : 1,
        transition: "none",
        why: ranges.length > 1 ? "เก็บช่วงที่มีเสียงพูด ตัดช่วงเงียบออก" : "เก็บทั้งช่วง",
      });
    }
  }
  // trim to target length (keep the beginning, which usually has the hook)
  if (brief.pacing.targetDurationSec > 0) {
    let acc = 0;
    for (let i = 0; i < segments.length; i++) {
      const d = (segments[i].to - segments[i].from) / segments[i].speed;
      if (acc + d > brief.pacing.targetDurationSec) {
        const remain = brief.pacing.targetDurationSec - acc;
        if (remain > 0.8) segments[i].to = segments[i].from + remain * segments[i].speed;
        segments.splice(remain > 0.8 ? i + 1 : i);
        break;
      }
      acc += d;
    }
  }
  if (energetic) segments.forEach((s, i) => i > 0 && i % 3 === 0 && (s.transition = "zoom"));

  const total = segments.reduce((s, g) => s + (g.to - g.from) / g.speed, 0);
  const ops: PlanOp[] = [];
  const base = { assetId: "", timeRef: "timeline" as const };

  ops.push({
    ...base,
    tool: "text",
    why: "ฮุก 3 วิแรก หยุดนิ้วคนเลื่อน",
    start: 0,
    end: Math.min(3, total),
    text: brief.hook.titleIdeas[0],
    preset: brief.overlays.titlePreset,
    position: "top",
    animationIn: brief.stylePreset === "teen-fast" ? "pop" : "fade",
    highlights: [brief.product.name],
  });
  if (brief.compliance.disclosure) {
    ops.push({ ...base, tool: "text", why: "เปิดเผยว่าเป็นโฆษณา (กฎ สคบ./แพลตฟอร์ม)", start: 0, end: Math.min(4, total), text: "#โฆษณา", preset: "corner-tag", position: "custom", x: 78, y: 10 });
  }
  if (brief.audio.music && brief.audio.music !== "none") ops.push({ ...base, tool: "music", why: "เพลงประกอบตามอารมณ์คลิป ลดเสียงอัตโนมัติตอนพูด", start: 0, end: total, soundId: brief.audio.music, volume: brief.audio.musicVolume, duck: true });
  if (brief.audio.sfxDensity !== "none") {
    ops.push({ ...base, tool: "sfx", why: "เสียงเปิดตัวเฮดไลน์", start: 0.05, end: 0.6, soundId: brief.stylePreset === "beauty-glam" ? "tiktok-sparkle-chime" : "tiktok-pop-chime", volume: 0.48 });
    const every = brief.audio.sfxDensity === "high" ? 2 : brief.audio.sfxDensity === "medium" ? 3 : 5;
    let t = 0;
    segments.forEach((g, i) => {
      if (i > 0 && i % every === 0 && t > 3) ops.push({ ...base, tool: "sfx", why: "เน้นจังหวะตัด", start: t, end: t + 0.4, soundId: "swoosh-smooth", volume: 0.45 });
      t += (g.to - g.from) / g.speed;
    });
  }
  const zoomGap = brief.visual.zoomFrequency === "high" ? 7 : brief.visual.zoomFrequency === "medium" ? 12 : brief.visual.zoomFrequency === "low" ? 18 : 0;
  if (zoomGap) for (let z = 4; z < total - 3; z += zoomGap) ops.push({ ...base, tool: "zoom", why: "ซูมเน้นเพิ่มจังหวะ ไม่ให้ภาพนิ่งนาน", start: z, end: z + 1.8, scale: 1.12, focusX: 50, focusY: 42 });
  ops.push({
    ...base,
    tool: "text",
    timeRef: "end",
    why: "ปิดท้ายด้วย CTA ชัด ๆ",
    start: Math.min(3, total),
    end: 0,
    text: brief.overlays.cta,
    preset: "cta-basket",
    position: "bottom",
    animationIn: "slide-up",
  });
  if (brief.audio.sfxDensity !== "none") ops.push({ ...base, tool: "sfx", timeRef: "end", why: "เสียงย้ำ CTA", start: Math.min(3, total), end: Math.min(2.6, total), soundId: brief.overlays.showPrice ? "bell-clear" : "ding-crisp", volume: 0.45 });

  return {
    version: 1,
    // the creator reads this line on the result page: plain words, no ids or shorthand
    summary: `(โหมดจำลอง) ตัดช่วงเงียบออก ${segments.length} ช่วง เหลือราว ${Math.round(total)} วินาที ใส่ข้อความเปิดคลิป เพลง เสียงเอฟเฟกต์ และคำชวนท้ายคลิป`,
    aspectRatio: brief.aspectRatio,
    filterPreset: brief.visual.filterPreset,
    sourceVolume: 1,
    segments,
    ops,
    review: { issues: [], fixes: [], warnings: ["นี่คือผลจากโหมดจำลอง (ไม่มี GEMINI_API_KEY) — ใส่คีย์ใน .env ของ backend เพื่อให้ AI ดูวิดีโอ ถอดเสียง และวางแผนจริง"] },
  };
}

/**
 * Machine-verifiable QA checks run on the planner's draft BEFORE LLM3 review (and to gate review in auto mode).
 * Catches real failure modes directly: over-cutting, mid-sentence cuts, duplicate titles,
 * sparse text/SFX deserts, missing illustrations, emoji spam, double BGM, and missing user media.
 *
 * Pure: no project, no DOM.
 */
import type { CreativeBrief, EditScript, PlanOp, UserPreferences, VideoUnderstanding } from "./contracts";
import { PRODUCT_PRESET_IDS, presetIdOf } from "../editor/presets";
import { safeAreaFor, safeBox, surfaceFor } from "./catalog";

export interface PlanCheck {
  /** what a reviewer has to fix (Thai, written for the review model) */
  findings: string[];
  /** what the creator should know: the reviewer's `warnings`, when no reviewer runs */
  warnings: string[];
}

const span = (o: PlanOp) => ({ start: o.start, end: Math.max(o.end ?? o.start + 2, o.start + 0.3) });
const f1 = (n: number) => n.toFixed(1);
const normKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/^\d+\s*[.)-]?\s*/, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
const ALLOWED_EMOJI = new Set(["❤", "❤️", "♥", "⭐", "★", "✦", "💧", "🌤", "🌤️", "💎", "✨", "🎄", "🎁", "🎂"]);
const EMOJI_RE = /(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;

/** words that say the speaker is not sure of a fact (opinions like "รู้สึกว่าติดทน" are theirs to state) */
const HEDGE = /ไม่แน่ใจ|ไม่ชัวร์|ไม่มั่นใจ|น่าจะ|เหมือนจะ|เห็นผ่าน|ถ้าจำไม่ผิด|จำไม่ได้ว่า|ได้ยินมาว่า|มั้ง|(?:รู้สึก|คิด)ว่า(?:เขา|มัน|แบรนด์|ทางร้าน)?จะมี/;
/** how a short text can carry that doubt */
const HEDGED_TEXT = /น่าจะ|เหมือนจะ|มั้ง|ไม่ชัวร์|ไม่แน่ใจ|เห็นผ่าน|ถ้าจำไม่ผิด|รึเปล่า|หรือเปล่า|ไหมนะ|\?/;

let segmenter: Intl.Segmenter | null = null;
const wordsOf = (s: string) => {
  segmenter ??= new Intl.Segmenter("th", { granularity: "word" });
  return [...segmenter.segment(s.toLowerCase())].filter((w) => w.isWordLike && w.segment.length > 1).map((w) => w.segment);
};

export function checkPlan(
  script: EditScript,
  o: {
    understanding: VideoUnderstanding | null;
    preferences?: UserPreferences | null;
    brief?: CreativeBrief | null;
    /** what the validator could not run in this draft */
    errors?: string[];
    /** the user's own pictures: every one must be placed once, or skipped with a reason */
    pictureIds?: string[];
    /** subset of pictureIds that carry an explicit userPrompt — must NEVER be skipped */
    promptedPictureIds?: string[];
    /** the user's own secondary overlay video clips */
    overlayIds?: string[];
    /** subset of overlayIds that carry an explicit userPrompt — must NEVER be skipped */
    promptedOverlayIds?: string[];
  },
): PlanCheck {
  const findings: string[] = [...(o.errors ?? [])];
  const warnings: string[] = [];
  const segs = (script.segments ?? []).filter((g) => g.to > g.from);
  const ops = script.ops ?? [];
  const kept = (assetId: string, t: number) => segs.some((g) => g.assetId === assetId && t >= g.from - 0.05 && t <= g.to + 0.05);
  const keptSeconds = segs.reduce((s, g) => s + (g.to - g.from) / (g.speed || 1), 0);
  const origSeconds = (o.understanding ?? []).reduce((s, u) => s + (u.duration || 0), 0);
  if (keptSeconds < 2) findings.push(`คลิปที่เหลือยาวแค่ ${f1(keptSeconds)} วินาที`);

  const p = o.preferences;
  const tightness = p?.pacingTightnessPct ?? (p?.pacingStyle === "natural" ? 20 : p?.pacingStyle === "ultra-fast" ? 85 : 55);
  const targetSec = o.brief?.pacing.targetDurationSec ?? 0;

  // Map a source/timeline/end op to approximate timeline start for distribution checks
  const tlStartOf = (op: PlanOp): number | null => {
    if (op.timeRef === "timeline") return Math.max(0, Math.min(keptSeconds, op.start));
    if (op.timeRef === "end") return Math.max(0, keptSeconds - op.start);
    return sourceToTimeline(op.assetId, op.start, 0.2).at(-1) ?? null;
  };
  /** every time a source moment plays (twice when it also opens the clip) */
  function sourceToTimeline(assetId: string, t: number, tol = 0): number[] {
    const out: number[] = [];
    let cursor = 0;
    for (const g of segs) {
      if (g.assetId === assetId && t >= g.from - tol && t <= g.to + tol) out.push(cursor + Math.max(0, (t - g.from) / (g.speed || 1)));
      cursor += (g.to - g.from) / (g.speed || 1);
    }
    return out;
  }

  // 1. Pacing & Over-cutting protection
  if (origSeconds >= 10 && targetSec === 0) {
    if (tightness <= 10 && keptSeconds < origSeconds * 0.85) {
      findings.push(`ผู้ใช้เลือกปล่อยไหลธรรมชาติ (${tightness}%) แต่แผนตัดคลิปหายไปถึง ${Math.round((1 - keptSeconds / origSeconds) * 100)}% — ให้เก็บต่อเนื่องแทบทั้งคลิป ห้ามตัดช่วงเงียบกลางคลิป`);
    }
    const allLines = (o.understanding ?? []).flatMap((u) => (u.transcript ?? []).map((l) => ({ assetId: u.assetId, ...l })));
    if (allLines.length >= 6 && tightness < 75) {
      const keptLines = allLines.filter((l) => kept(l.assetId, (l.start + l.end) / 2)).length;
      const keepRatio = keptLines / allLines.length;
      if (keepRatio < 0.6) {
        findings.push(
          `แผนตัดประโยคพูดหายไปมากเกินไป (เหลือแค่ ${Math.round(keepRatio * 100)}% ของคำพูด) ทั้งที่ผู้ใช้ไม่ได้สั่งให้ย่อความยาว — ห้ามตัดเนื้อหาสำคัญทิ้ง ให้ตัดเฉพาะช่วงเงียบเปล่า คำเติม เอ่อ/อ่า และเทคซ้ำเท่านั้น`,
        );
      }
    }
  }

  // 2. Cuts: never inside a spoken line, never through a pause the understanding said to keep
  let midSentenceCount = 0;
  for (const u of o.understanding ?? []) {
    const mine = segs.filter((g) => g.assetId === u.assetId);
    const edges = mine.flatMap((g, i) => {
      const prev = mine[i - 1],
        next = mine[i + 1];
      return [
        ...(g.from > 0.05 && !(prev && Math.abs(prev.to - g.from) < 0.02) ? [g.from] : []),
        ...(g.to < u.duration - 0.05 && !(next && Math.abs(next.from - g.to) < 0.02) ? [g.to] : []),
      ];
    });
    for (const t of edges) {
      const line = (u.transcript ?? []).find((l) => t > l.start + 0.15 && t < l.end - 0.15);
      if (line && midSentenceCount < 4) {
        midSentenceCount++;
        findings.push(`รอยตัดที่ ${f1(t)}s อยู่กลางประโยค "${line.text.slice(0, 30)}" (${f1(line.start)}–${f1(line.end)}s)`);
      }
    }
    const out = (script.cutTexts ?? []).filter((x) => x.assetId === u.assetId);
    for (const s of u.silenceReview ?? []) {
      if (s.verdict !== "keep" || s.end - s.start < 0.4) continue;
      const mid = (s.start + s.end) / 2;
      // cut on purpose: a burned-in text that must go is on screen
      if (out.some((x) => mid > x.start && mid < x.end)) continue;
      if (!kept(u.assetId, mid) && mine.some((g) => g.to <= s.start + 0.3) && mine.some((g) => g.from >= s.end - 0.3)) {
        findings.push(`ช่วง ${f1(s.start)}–${f1(s.end)}s ควรเก็บไว้ (${s.reason.slice(0, 40)}) แต่ถูกตัดออก`);
      }
    }
    for (const c of [...(u.claims ?? [])].sort((a, b) => Number(b.risk === "high") - Number(a.risk === "high")))
      if (c.risk !== "low" && kept(u.assetId, (c.start + c.end) / 2)) warnings.push(`คำพูดที่อาจเป็นคำเคลมเสี่ยง: "${c.text.slice(0, 60)}"${c.note ? ` (${c.note.slice(0, 80)})` : ""}`);
  }

  // 3. User preferences compliance
  const captions = ops.filter((x) => x.tool === "captions");
  const mode = p?.captionMode ?? (o.brief?.captions.enabled ? o.brief.captions.mode : undefined);
  if (mode === "none" && captions.length) findings.push("ผู้ใช้ไม่ต้องการซับ แต่แผนมี op captions");
  if ((mode === "full-punchy" || mode === "full-clean") && !captions.length) findings.push(`ผู้ใช้เลือกซับแบบ ${mode} แต่แผนไม่มี op captions`);
  if (mode === "selective-focus" && captions.some((c) => !c.captionLines?.length)) findings.push("ผู้ใช้เลือกซับเฉพาะจุด (selective-focus) แต่แผนใส่ซับทั้งคลิป");
  if (p?.musicMode === "none" && ops.some((x) => x.tool === "music")) findings.push("ผู้ใช้ไม่ต้องการเพลง แต่แผนมี op music");
  const hasExistingMusic = (o.understanding ?? []).some((u) => u.hasExistingMusic);
  if (hasExistingMusic && p?.musicMode !== "upbeat" && ops.some((x) => x.tool === "music")) {
    findings.push("ฟุตเทจต้นฉบับมีเพลงคลออยู่แล้ว (hasExistingMusic=true) ให้ลบ op music ออกเพื่อไม่ให้เพลงตีกัน");
  }
  if (p && (p.sfxStyle === "none" || p.sfxIntensityPct <= 0) && ops.some((x) => x.tool === "sfx")) findings.push("ผู้ใช้ไม่ต้องการเสียงเอฟเฟกต์ แต่แผนมี op sfx");

  // 4. Reject autonomous non-user AI/stock image ops (only userPictures with pictureId are placed in auto-editing)
  const nonUserImages = ops.filter((x) => x.tool === "image" && !x.pictureId);
  if (nonUserImages.length > 0) {
    findings.push(`พบ op image ที่ไม่ได้มาจากรูปของผู้ใช้ ${nonUserImages.length} ชิ้น — ห้ามสร้างหรือค้นภาพอัตโนมัติ ให้ลบ op image ที่ไม่มี pictureId ออกทั้งหมด`);
  }

  // 5. Text coverage, taste/restraint (anti-AI-slop), deduplication & emoji restraint
  const texts = ops.filter((x) => x.tool === "text" && x.text);
  const products = (o.understanding ?? []).flatMap((u) => u.products ?? []);
  const PRODUCT_PRESETS = new Set<string>(PRODUCT_PRESET_IDS);
  if (products.length && mode !== "none" && !texts.some((t) => PRODUCT_PRESETS.has(t.preset ?? ""))) {
    findings.push(`คลิปมีสินค้า ${products.length} ชิ้น แต่ไม่มีหัวข้อสินค้า (kol-card / editorial-tag)`);
  }
  if (o.brief?.compliance.disclosure && !texts.some((t) => /โฆษณา|สนับสนุน|sponsored|#ad\b/i.test(t.text!))) {
    findings.push("บรีฟให้เปิดเผยโฆษณา แต่ไม่มีข้อความ #โฆษณา / ได้รับการสนับสนุน");
  }
  // Anti-AI-slop: too many wobbly idle-motion texts or overcrowded text spam
  const wobblyTexts = texts.filter((t) => t.motion && t.motion !== "none");
  if (texts.length >= 3 && wobblyTexts.length / texts.length > 0.35 && p?.textEnergy !== "lively-kinetic") {
    findings.push(`ข้อความ ${wobblyTexts.length}/${texts.length} ชิ้นใส่ motion โยก/ลอย ทำให้ดูเหมือนเทมเพลต AI — ให้ตั้ง motion="none" กับหัวข้อสินค้าและโน้ตปกติทั้งหมด`);
  }
  if (mode === "selective-focus" && keptSeconds >= 15 && texts.length > Math.ceil((keptSeconds / 60) * 26) + 4) {
    findings.push(`มี op text ถี่เกินไป (${texts.length} ชิ้นใน ${f1(keptSeconds)} วิ) จนดูรกเหมือน AI — ให้คัดเหลือเฉพาะหัวข้อสินค้าและโน้ตสำคัญจริง ๆ`);
  }
  // Duplicate overlapping identical texts (e.g. same product name drawn twice at 0:00)
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    const ka = normKey(a.text!);
    if (ka.length < 3) continue;
    for (let j = i + 1; j < texts.length; j++) {
      const b = texts[j];
      if (a.timeRef !== b.timeRef) continue;
      if (span(b).start < span(a).end - 0.1 && span(b).end > span(a).start + 0.1) {
        const kb = normKey(b.text!);
        if (kb === ka || (ka.length >= 6 && (kb.includes(ka) || ka.includes(kb)))) {
          findings.push(`มีข้อความซ้ำกันขึ้นพร้อมกันช่วง ${f1(a.start)}s ("${a.text!.slice(0, 28)}") — ให้เหลือเพียงชิ้นเดียว`);
          break;
        }
      }
    }
  }
  // Three or more texts stacked at the same spot
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    const same = texts.filter((b, j) => j !== i && b.timeRef === a.timeRef && (b.position ?? "top") === (a.position ?? "top") && span(b).start < span(a).end - 0.3 && span(b).end > span(a).start + 0.3);
    if (same.length >= 2) {
      findings.push(`ข้อความ ${same.length + 1} ชิ้นซ้อนกันที่ตำแหน่ง ${a.position ?? "top"} ช่วง ${f1(a.start)}s`);
      break;
    }
  }
  // Selective-focus full-clip coverage (respect editorial-clean restraint — never force spam on minimal beauty clips!)
  if (mode === "selective-focus" && keptSeconds >= 25) {
    const isMinimal = p?.textArchetype === "editorial-clean" || p?.textEnergy === "minimal-clean";
    const minTexts = isMinimal ? Math.max(2, Math.min(products.length + 1, 5)) : Math.max(4, Math.floor(keptSeconds / 13));
    if (texts.length < minTexts) {
      findings.push(`คลิปยาว ${f1(keptSeconds)} วิ แต่มี op text แค่ ${texts.length} ชิ้น — ให้ใส่หัวข้อสินค้าและโน้ตสำคัญที่เหมาะกับสไตล์คลิปอย่างน้อย ${minTexts} ชิ้น`);
    } else if (!isMinimal) {
      const lateTexts = texts.filter((t) => {
        const ts = tlStartOf(t);
        return ts !== null && ts > keptSeconds * 0.45;
      });
      if (lateTexts.length === 0) {
        findings.push(`ข้อความทั้งหมดกระจุกอยู่แค่ช่วงต้นคลิป ครึ่งหลังไม่มีข้อความเลย — ให้กระจายหัวข้อสินค้า/โน้ตสั้นให้ครบช่วงกลางและท้ายคลิป`);
      }
    }
  }
  // Emoji restraint check on video text
  const badEmojiTexts = texts.filter((t) => {
    const matches = t.text!.match(EMOJI_RE) ?? [];
    return matches.some((m) => !ALLOWED_EMOJI.has(m) && !ALLOWED_EMOJI.has(m.replace(/\uFE0F/g, ""))) || matches.length > 1;
  });
  if (badEmojiTexts.length >= 2) {
    findings.push(`มีข้อความใส่อีโมจิประดับ ${badEmojiTexts.length} ชิ้น (เช่น "${badEmojiTexts[0].text!.slice(0, 24)}") — ให้เอาอีโมจิออกแล้วใช้ !!!, ?!, >,< หรือ *คำเน้น* แทน`);
  }

  // 5.1 Every note written and drawn the same way reads as subtitles, not as a person teasing along
  const isMinimalText = p?.textArchetype === "editorial-clean" || p?.textEnergy === "minimal-clean";
  const notes = texts.filter((t) => ["kol-note", "kol-aside"].includes(presetIdOf(t.preset) ?? ""));
  if (notes.length >= 6 && !isMinimalText) {
    const asides = notes.filter((t) => presetIdOf(t.preset) === "kol-aside" || /^[#(]/.test(t.text!.trim()) || (!!t.color && !/^#(?:f{3}|f{6})$/i.test(t.color)));
    const want = Math.ceil(notes.length * (p?.textEnergy === "lively-kinetic" ? 0.35 : 0.2));
    if (asides.length < want) {
      findings.push(
        `โน้ต ${notes.length} ชิ้นหน้าตาและน้ำเสียงเหมือนกันเกือบหมด อ่านแล้วเหมือนซับสรุปสเปก — คงจำนวนและเวลาเดิมไว้ แต่เขียนใหม่อย่างน้อย ${want} ชิ้นให้เป็นเสียงเพื่อนแซว (kol-aside ลายมือเหลือง, "#แฮชแท็ก" ชมพู หรือ "(วงเล็บแซว)") จากสิ่งที่พูดหรือเห็นจริงช่วงนั้น`,
      );
    }
  }

  // 5.2 On-screen facts the speaker was not sure of
  for (const t of texts) {
    if (t.timeRef !== "source" || HEDGED_TEXT.test(t.text!) || isProductText(t)) continue;
    const lines = (o.understanding ?? []).find((u) => u.assetId === t.assetId)?.transcript ?? [];
    const { start, end } = span(t);
    const near = lines.filter((l) => l.end > start + 0.3 && l.start < end - 0.3);
    const doubt = near.find((l) => HEDGE.test(l.text));
    if (!doubt) continue;
    // the doubt covers its own sentence and the one it runs into
    const i = lines.indexOf(doubt);
    const said = new Set(wordsOf([doubt, lines[i + 1]].filter((l) => l && Math.abs(l.start - doubt.start) < 4).map((l) => l!.text).join(" ")));
    const mine = wordsOf(t.text!);
    const shared = mine.filter((w) => said.has(w) || [...said].some((s) => s.includes(w) || w.includes(s))).length;
    if (shared < Math.max(1, mine.length * 0.34)) continue;
    findings.push(`"${t.text!.replace(/\n/g, " ").slice(0, 40)}" ขึ้นจอเป็นข้อเท็จจริง แต่ผู้พูดยังไม่แน่ใจ ("${doubt.text.slice(0, 50)}" ที่ ${f1(doubt.start)}s) — ใส่คำเผื่อไว้ เช่น "น่าจะมี…" "(ไม่ชัวร์นะ)" หรือลบออก`);
    warnings.unshift(`ผู้พูดไม่แน่ใจเรื่องนี้ในคลิป: "${doubt.text.slice(0, 60)}" เช็กให้ชัวร์ก่อนโพสต์`);
  }
  function isProductText(t: PlanOp) {
    return PRODUCT_PRESETS.has(presetIdOf(t.preset) ?? "");
  }

  // 5.3 Slow opening while a strong moment sits further in
  const inOrder = segs.every((g, i) => i === 0 || g.assetId !== segs[i - 1].assetId || g.from >= segs[i - 1].from);
  if (inOrder && keptSeconds >= 20 && tightness > 10) {
    const firstSeen = (o.understanding ?? []).flatMap((u) => [
      ...(u.scenes ?? []).filter((s) => s.productVisible).map((s) => ({ assetId: u.assetId, t: s.start })),
      ...(u.highlights ?? []).filter((h) => h.score >= 0.75).map((h) => ({ assetId: u.assetId, t: h.start })),
    ]);
    const firstStrong = Math.min(...firstSeen.flatMap((x) => sourceToTimeline(x.assetId, x.t, 0.6)), Infinity);
    const hooks = (o.understanding ?? [])
      .flatMap((u) => (u.highlights ?? []).filter((h) => h.hook && h.score >= 0.8).map((h) => ({ ...h, assetId: u.assetId, lines: u.transcript ?? [] })))
      .filter((h) => (sourceToTimeline(h.assetId, (h.start + h.end) / 2)[0] ?? 0) > 5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map((h) => {
        // whole sentences only, so the opening does not start or stop mid-word
        const said = h.lines.filter((l) => (l.start + l.end) / 2 > h.start - 0.2 && (l.start + l.end) / 2 < h.end + 0.2);
        const from = said.length ? said[0].start - 0.08 : h.start;
        const to = Math.max(said.length ? said[said.length - 1].end + 0.1 : h.end, from + 1);
        // a long moment opens with its last words, where the point is
        const last = said.filter((l) => to - l.start <= 3.2)[0];
        return { from: to - from > 3.4 && last ? last.start - 0.08 : from, to: Math.min(to, (to - from > 3.4 && last ? last.start - 0.08 : from) + 3.4), why: h.why };
      });
    if (firstStrong > 4 && hooks.length) {
      findings.push(
        `เปิดคลิปช้า: กว่าจะเห็นของหรือจังหวะเด่นต้องรอถึงวินาทีที่ ${f1(firstStrong)} — ให้เพิ่ม segment สั้น 1 ช่วงไว้หน้าสุดเป็นช็อตเปิด แล้วเล่นทุกอย่างตามลำดับเดิมต่อ (ช่วงเดิมยังอยู่ครบ) เลือกจาก ${hooks
          .map((h) => `${h.from.toFixed(2)}–${h.to.toFixed(2)}s (${h.why.slice(0, 50)})`)
          .join(" หรือ ")}`,
      );
    }
  }

  // 6. SFX coverage across the full clip (recalibrated to real Thai KOL restraint)
  const sfxOps = ops.filter((x) => x.tool === "sfx");
  const sfxPct = p?.sfxIntensityPct ?? 0;
  if (sfxPct >= 35 && keptSeconds >= 20) {
    const perMin = sfxPct >= 80 ? 10 : sfxPct >= 60 ? 6 : 3.5;
    const minSfx = Math.max(2, Math.floor((keptSeconds / 60) * perMin));
    if (sfxOps.length < minSfx) {
      findings.push(`ผู้ใช้เลือกเสียงเอฟเฟกต์ ${sfxPct}% บนคลิปยาว ${f1(keptSeconds)} วิ แต่มี op sfx แค่ ${sfxOps.length} จุด — ให้ใส่เสียงป๊อป/คลิกสะอาดตรงหัวข้อสินค้า รูปแนบ หรือโน้ตสำคัญอย่างน้อย ${minSfx} จุดกระจายตลอดคลิป`);
    } else if (keptSeconds >= 35) {
      const lateSfx = sfxOps.filter((x) => {
        const ts = tlStartOf(x);
        return ts !== null && ts > keptSeconds * 0.45;
      });
      if (lateSfx.length === 0) {
        findings.push(`เสียงเอฟเฟกต์ทั้งหมดกระจุกอยู่แค่ต้นคลิป ครึ่งหลังเงียบสนิท — ให้กระจาย SFX ตรงจังหวะสำคัญช่วงกลางและท้ายคลิปด้วย`);
      }
    }
  }

  // 7. User's own pictures
  if (o.pictureIds?.length) {
    const own = ops.filter((x) => x.tool === "image" && x.pictureId);
    const placed = new Set(own.map((x) => x.pictureId!));
    const skipped = new Set((script.skippedPictures ?? []).filter((s) => s.reason?.trim()).map((s) => s.pictureId));
    const forgotten = o.pictureIds.filter((id) => !placed.has(id) && !skipped.has(id));
    if (forgotten.length) findings.push(`รูปของผู้ใช้ยังไม่ได้วางและไม่ได้บอกเหตุผล: ${forgotten.join(", ")}`);
    const skippedPrompted = (o.promptedPictureIds ?? []).filter((id) => !placed.has(id));
    if (skippedPrompted.length) {
      findings.push(`รูปที่ผู้ใช้เขียนคำสั่งกำกับไว้เอง (${skippedPrompted.join(", ")}) ห้ามข้าม! ต้องวางลงคลิปตามคำสั่ง userPrompt ของรูปนั้น`);
    }
    if (own.some((x) => !o.pictureIds!.includes(x.pictureId!))) findings.push("มี op image ที่อ้าง pictureId ซึ่งไม่อยู่ใน userPictures");
    if (own.length > placed.size) findings.push("รูปของผู้ใช้บางรูปถูกวางมากกว่าหนึ่งครั้ง");
    for (let i = 0; i < own.length; i++)
      for (let j = i + 1; j < own.length; j++)
        if (own[i].timeRef === own[j].timeRef && span(own[i]).start < span(own[j]).end && span(own[j]).start < span(own[i]).end)
          findings.push(`รูปของผู้ใช้สองรูปซ้อนเวลากันช่วง ${f1(Math.max(own[i].start, own[j].start))}s`);
    for (const x of own) if (x.timeRef === "source" && !kept(x.assetId, x.start)) findings.push(`รูป ${x.pictureId} วางที่ ${f1(x.start)}s ซึ่งถูกตัดออกจากคลิป`);
  }

  // 8. User's own secondary overlay videos
  if (o.overlayIds?.length) {
    const ovs = ops.filter((x) => x.tool === "overlay" && x.overlayId);
    const placed = new Set(ovs.map((x) => x.overlayId!));
    const skipped = new Set((script.skippedOverlays ?? []).filter((s) => s.reason?.trim()).map((s) => s.overlayId));
    const forgotten = o.overlayIds.filter((id) => !placed.has(id) && !skipped.has(id));
    if (forgotten.length) findings.push(`คลิปฟุตเทจรองยังไม่ได้วางและไม่ได้บอกเหตุผล: ${forgotten.join(", ")}`);
    const skippedPromptedOv = (o.promptedOverlayIds ?? []).filter((id) => !placed.has(id));
    if (skippedPromptedOv.length) {
      findings.push(`คลิปรองที่ผู้ใช้เขียนคำสั่งกำกับไว้เอง (${skippedPromptedOv.join(", ")}) ห้ามข้าม! ต้องวางลงคลิปตามคำสั่ง userPrompt ของคลิปนั้น`);
    }
    if (ovs.some((x) => !o.overlayIds!.includes(x.overlayId!))) findings.push("มี op overlay ที่อ้าง overlayId ซึ่งไม่อยู่ใน userOverlays");
    for (const x of ovs) if (x.timeRef === "source" && !kept(x.assetId, x.start)) findings.push(`คลิปรอง ${x.overlayId} วางที่ ${f1(x.start)}s ซึ่งถูกตัดออกจากคลิป`);
  }

  // safe zone: text and stickers the plan pins by hand must not sit under the platform's own buttons
  const area = safeBox(safeAreaFor(o.brief?.platform, surfaceFor(o.brief), script.aspectRatio));
  const under = ops.filter(
    (x) =>
      (x.tool === "text" || x.tool === "sticker") &&
      x.position === "custom" &&
      ((typeof x.y === "number" && (x.y / 100 > area.yMax || x.y / 100 < area.yMin)) ||
        (typeof x.x === "number" && typeof x.y === "number" && x.y / 100 > area.rightFrom && x.x / 100 > area.xMax) ||
        (area.corner && typeof x.x === "number" && typeof x.y === "number" && x.x / 100 < area.corner.x1 && x.y / 100 < area.corner.y1)),
  );
  if (under.length)
    findings.push(
      `ข้อความ/สติกเกอร์ ${under.length} ชิ้นวางทับปุ่มของแอป (${under
        .slice(0, 3)
        .map((x) => `"${(x.text ?? x.emoji ?? "").slice(0, 16)}" x${x.x} y${x.y}`)
        .join(", ")}) ให้ y อยู่ระหว่าง ${Math.round(area.yMin * 100)}–${Math.round(area.yMax * 100)} และไม่ชิดขวาล่างหรือซ้ายบน`,
    );

  return { findings: [...new Set(findings)], warnings: [...new Set(warnings)].slice(0, 4) };
}

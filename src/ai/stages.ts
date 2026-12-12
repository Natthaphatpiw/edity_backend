/**
 * The AI stages, independent of how they are run. Each handler takes the request body and
 * returns the response JSON. Gemini calls go through `deps.run`:
 * - directly (`runJson`), when the API answers the request itself
 * - as Upstash Workflow `context.call` steps, when the stage runs as a queued job (no function
 *   waits on Gemini; see ai/queue.ts)
 * Stage logic must stay deterministic around `deps.run` (no clocks or random values deciding
 * which calls happen), because a workflow replays it on every step.
 */
import type { Interactions } from "@google/genai";
import { AIError, type JsonCall } from "./gemini";
import { normalizeTier } from "./models";
import {
  ANALYZE_SYSTEM,
  ASSESS_SYSTEM,
  CLARIFY_SYSTEM,
  OVERLAY_ANALYZE_SYSTEM,
  PICTURES_SYSTEM,
  PLAN_SYSTEM,
  REFINE_SYSTEM,
  REVIEW_SYSTEM,
  REVISE_SYSTEM,
  STYLE_REF_SYSTEM,
  SYNTHESIZE_SYSTEM,
  TEMPLATE_SYSTEM,
  analyzeInput,
  assessInput,
  clarifyInput,
  overlayAnalyzeInput,
  pictureLabel,
  picturesInput,
  planInput,
  refineInput,
  reviewInput,
  reviseInput,
  styleRefInput,
  synthesizeInput,
  templateInput,
  type PersonalContext,
} from "./prompts";
import { patchProblems } from "./patch-check";
import {
  ASSESS_SCHEMA,
  BRIEF_SCHEMA,
  CHUNK_SCHEMA,
  CLARIFY_SCHEMA,
  LIBRARY_LOOKS,
  LOOK_NAMES,
  MAX_USER_PICTURES,
  OVERLAY_LAYOUTS,
  OVERLAY_SCHEMA,
  PICTURES_SCHEMA,
  PICTURE_KINDS,
  REVISE_SCHEMA,
  SYNTHESIZE_SCHEMA,
  editScriptSchemaFor,
  lookSample,
  type ChunkAnalysis,
  type ClarifyAnswers,
  type ClarifyOption,
  type ClarifyPayload,
  type ClarifyQuestion,
  type ClarifySliderConfig,
  type CreativeBrief,
  type EditScript,
  type ImageLook,
  type ImageSource,
  type OverlayClipInfo,
  type OverlayLayout,
  type PictureInfo,
  type PictureKind,
  type PlannerAssessment,
  type ReviseResult,
  type UserPreferences,
} from "../shared/ai/contracts";
import { providersReady } from "./images";
import { STYLE_DNA_SCHEMA, type StyleDNA } from "../shared/ai/reference";
import { TEMPLATE_SPEC_SCHEMA, normalizeTemplateSpec, type TemplateSpec } from "../shared/ai/template-spec";
import { compactMemory } from "../routes/memory";

export type { JsonCall };
export type Runner = <T>(call: JsonCall) => Promise<{ data: T; model: string }>;
export type StageDeps = {
  run: Runner;
  /** the creator's memory etc. for prompts that personalize */
  personal: (body: { styleReference?: unknown }) => Promise<PersonalContext>;
  /** revise: whether there is time for one repair round */
  canRepair: () => boolean;
};

/** styleReference comes from the request; creatorMemory is looked up for the signed-in user */
export async function personalFor(userId: string | null | undefined, body: { styleReference?: unknown }): Promise<PersonalContext> {
  return { styleReference: body.styleReference || undefined, creatorMemory: await compactMemory(userId ?? undefined) };
}

/* -------- clarify helpers (unchanged from the Next.js route) -------- */
function normalizeSlider(s?: ClarifySliderConfig): ClarifySliderConfig | null {
  if (!s || !Number.isFinite(s.min) || !Number.isFinite(s.max) || s.max <= s.min) return null;
  const step = Number.isFinite(s.step) && s.step > 0 ? s.step : 5;
  const zones = (s.zones ?? []).filter((z) => z && Number.isFinite(z.min) && Number.isFinite(z.max) && z.label).sort((a, b) => a.min - b.min);
  if (zones.length < 2) return null;
  const clamped = Math.max(s.min, Math.min(s.max, Number.isFinite(s.defaultValue) ? s.defaultValue : Math.round((s.min + s.max) / 2)));
  const snapped = Math.round((clamped - s.min) / step) * step + s.min;
  const hasRec = zones.some((z) => z.recommended);
  return {
    min: s.min,
    max: s.max,
    step,
    defaultValue: Math.max(s.min, Math.min(s.max, snapped)),
    unit: s.unit || "%",
    zones: hasRec ? zones : zones.map((z) => ({ ...z, recommended: snapped >= z.min && snapped <= z.max })),
  };
}

function normalizeQuestion(q: ClarifyQuestion): ClarifyQuestion | null {
  if (!q || !q.question) return null;
  if (q.inputType === "slider") {
    const slider = normalizeSlider(q.slider);
    if (slider) return { id: q.id, topic: q.topic, question: q.question, hint: q.hint ?? "", inputType: "slider", slider };
  }
  const opts = (q.options ?? []).filter((o) => o && o.id && o.label);
  if (opts.length < 2) return null;
  if (q.inputType === "toggle" && opts.length === 2) {
    const fixed = opts.some((o) => o.recommended) ? opts : opts.map((o, i) => ({ ...o, recommended: i === 0 }));
    return { id: q.id, topic: q.topic, question: q.question, hint: q.hint ?? "", inputType: "toggle", options: fixed };
  }
  if (q.inputType === "multi") return { id: q.id, topic: q.topic, question: q.question, hint: q.hint ?? "", inputType: "multi", options: opts };
  const fixed = opts.some((o) => o.recommended) ? opts : opts.map((o, i) => ({ ...o, recommended: i === 0 }));
  return { id: q.id, topic: q.topic, question: q.question, hint: q.hint ?? "", inputType: "choice", options: fixed };
}

const videoPart = (
  file: { uri: string; mimeType: string },
  opts: { start?: number; end?: number; fps?: number; resolution?: "low" | "medium" | "high" },
): Interactions.VideoContent => ({
  type: "video",
  uri: file.uri,
  mime_type: file.mimeType as Interactions.VideoContent["mime_type"],
  resolution: opts.resolution ?? "medium",
  processing: {
    type: "static",
    ...(opts.start !== undefined && opts.end !== undefined ? { start_offset: `${opts.start.toFixed(2)}s`, end_offset: `${opts.end.toFixed(2)}s` } : {}),
    fps: Math.min(24, Math.max(0.5, opts.fps ?? 1.5)),
  },
});

/**
 * The fixed questions about illustrations (brief mode), each look shown as a small sample picture:
 *   q_illustrations        which look, or "none"            (option ids: ImageLook | "none")
 *   q_illustration_source  who makes them: library/gemini/openai (only when AI pictures are allowed)
 *   q_illustration_density how often: few / some / many
 * The look samples follow the source answer, so Gemini and OpenAI show their own drawings.
 */
function illustrationQuestions(prompt: string, aiImages: boolean, provider: string): ClarifyQuestion[] {
  const wants = /ภาพประกอบ|รูปประกอบ|ใส่ภาพ|ใส่รูป|มีภาพ|มีรูป/.test(prompt || "");
  const ready = providersReady();
  const sources: ImageSource[] = aiImages ? [...(ready.gemini ? ["gemini" as const] : []), ...(ready.openai ? ["openai" as const] : []), "library"] : ["library"];
  const preferred: ImageSource = sources.includes(provider as ImageSource) && provider !== "library" ? (provider as ImageSource) : sources[0];
  const withSource = sources.length > 1;

  const LOOK_DESC: Record<ImageLook, string> = {
    "photo-cutout": "ภาพจริงตัดขอบ ลอยข้างข้อความเหมือนสติกเกอร์",
    realistic: "ภาพถ่ายเต็มกรอบ ใส่กรอบโพลารอยด์",
    cartoon: "ลายเส้นสดใส น่ารัก เป็นกันเอง",
    painting: "สีน้ำนุ่ม ๆ ดูมีงานคราฟต์",
    "3d": "เหมือนของเล่น เงาวาว สะดุดตา",
    "flat-icon": "เรียบ ๆ สีไม่กี่สี อ่านง่าย",
  };
  const looks: ImageLook[] = withSource ? ["photo-cutout", "realistic", "cartoon", "painting", "3d", "flat-icon"] : LIBRARY_LOOKS;
  const recLook: ImageLook = withSource ? "photo-cutout" : "realistic";
  const lookOptions: ClarifyOption[] = [
    { id: "none", label: "ไม่ใส่", desc: "เน้นฟุตเทจล้วน คลิปดูสะอาด", recommended: !wants },
    ...looks.map((look) => {
      const previews = Object.fromEntries(sources.map((src) => [src, lookSample(src, look)]).filter(([, url]) => !!url)) as Record<string, string>;
      return {
        id: look,
        label: LOOK_NAMES[look],
        desc: LOOK_DESC[look],
        recommended: wants && look === recLook,
        preview: lookSample(preferred, look),
        previews,
        // the free library only has photos and drawings
        ...(withSource && !LIBRARY_LOOKS.includes(look) ? { showWhen: { question: "q_illustration_source", notIn: ["library"] } } : {}),
      };
    }),
  ];
  const out: ClarifyQuestion[] = [
    {
      id: "q_illustrations",
      topic: "illustrations",
      question: "ใส่ภาพประกอบของสิ่งที่พูดถึงไหม แนวไหนดี",
      hint: withSource
        ? "เช่น พูดถึงสตรอว์เบอร์รี ก็ขึ้นภาพสตรอว์เบอร์รีข้างข้อความ ภาพตัวอย่างเปลี่ยนตามคนวาดที่เลือกในข้อถัดไป"
        : "เช่น พูดถึงสตรอว์เบอร์รี ก็ขึ้นภาพสตรอว์เบอร์รีข้างข้อความ ภาพมาจากคลังภาพที่ใช้ได้ฟรี อยากได้แนวอื่น เปิดให้ AI วาดภาพได้ตอนเริ่มตัด",
      inputType: "choice",
      options: lookOptions,
      ...(withSource ? { previewFrom: "q_illustration_source" } : {}),
    },
  ];
  const visible = { question: "q_illustrations", notIn: ["none"] };
  if (withSource) {
    const NAMES: Record<ImageSource, [string, string]> = {
      gemini: ["Gemini วาดให้", "วาดตามแนวที่เลือก ใช้โควตา AI ทุกภาพ"],
      openai: ["OpenAI วาดให้", "วาดตามแนวที่เลือก ใช้โควตา AI ทุกภาพ"],
      library: ["คลังภาพฟรี", "ภาพถ่ายและภาพวาดที่มีอยู่แล้ว ไม่ใช้โควตา ต้องใส่เครดิต"],
    };
    out.push({
      id: "q_illustration_source",
      topic: "illustrations",
      question: "ให้ใครหาภาพ",
      hint: "ภาพตัวอย่างคือสตรอว์เบอร์รีลูกเดียวกัน วาดโดยแต่ละแบบ",
      inputType: "choice",
      showWhen: visible,
      options: sources.map((src) => ({
        id: src,
        label: NAMES[src][0],
        desc: NAMES[src][1],
        recommended: src === preferred,
        preview: lookSample(src, src === "library" ? "realistic" : "photo-cutout"),
      })),
    });
  }
  out.push({
    id: "q_illustration_density",
    topic: "illustrations",
    question: "ใส่ภาพบ่อยแค่ไหน",
    hint: "เหมือนเสียงเอฟเฟกต์ บางคนชอบแปะเยอะ บางคนชอบนาน ๆ ที",
    inputType: "choice",
    showWhen: visible,
    options: [
      { id: "few", label: "นาน ๆ ที", desc: "2–3 ภาพต่อคลิป เฉพาะจุดสำคัญ เช่น ตัวสินค้า", recommended: false },
      { id: "some", label: "พอดี ๆ", desc: "ราว 1 ภาพทุก 10 วินาที ตอนพูดถึงของใหม่", recommended: true },
      { id: "many", label: "ทุกครั้งที่พูดถึง", desc: "ขึ้นภาพทุกครั้งที่พูดถึงสิ่งที่เห็นภาพได้ เช่น โน้ตกลิ่นทีละตัว", recommended: false },
    ],
  });
  return out;
}

/** Guaranteed pacing tightness slider (0-100%) when LLM clarify didn't include one in brief mode. */
function defaultPacingQuestion(understanding: unknown): ClarifyQuestion {
  const hasMusic = Array.isArray(understanding) && understanding.some((u) => !!(u as { hasExistingMusic?: boolean })?.hasExistingMusic);
  const def = hasMusic ? 25 : 50;
  return {
    id: "q_pacing",
    topic: "pacing",
    question: "อยากให้ตัดช่วงเงียบกระชับแค่ไหน",
    hint: hasMusic
      ? "คลิปนี้มีเพลงคลออยู่แล้ว แนะนำตัดเบา ๆ หรือปล่อยไหลเพื่อให้เสียงเล่าเรื่องและเพลงต่อเนื่อง"
      : "เลื่อนปรับได้ตั้งแต่ปล่อยไหลธรรมชาติไม่ตัดเงียบ ไปจนถึงกระชับไวสไตล์ TikTok",
    inputType: "slider",
    slider: {
      min: 0,
      max: 100,
      step: 5,
      defaultValue: def,
      unit: "%",
      zones: [
        { min: 0, max: 10, label: "ปล่อยไหลธรรมชาติ", desc: "ไม่ตัดช่วงเงียบกลางคลิป เก็บจังหวะเล่าเรื่องและอารมณ์เต็มร้อย", recommended: false },
        { min: 15, max: 35, label: "ตัดเฉพาะเดดแอร์ยาว", desc: "ตัดเฉพาะช่วงเงียบยาวเกิน 1.2 วิ หรือเทคพูดผิด คงความนุ่มนวล", recommended: hasMusic },
        { min: 40, max: 65, label: "กระชับกำลังดี", desc: "ตัดช่วงเงียบและคำเติม เอ่อ อ่า โดยคงทุกประโยคสำคัญครบถ้วน", recommended: !hasMusic },
        { min: 70, max: 85, label: "กระชับไวสไตล์ TikTok", desc: "ตัดช่วงเงียบชิด เดินเรื่องเร็วแต่ไม่ตัดกลางประโยค", recommended: false },
        { min: 90, max: 100, label: "เร็วสุดโต่ง", desc: "ตัดชิดที่สุดและเร่งจังหวะเบา ๆ สายป้ายยาไวรัลเร็วมาก", recommended: false },
      ],
    },
  };
}

/** the script schema offers picture / overlay fields only when the user attached them */
const scriptSchema = (body: { userPictures?: unknown[]; userOverlays?: unknown[] }) =>
  editScriptSchemaFor({
    pictures: Array.isArray(body.userPictures) && body.userPictures.length > 0,
    overlays: Array.isArray(body.userOverlays) && body.userOverlays.length > 0,
  });

/** one picture as the browser sends it: already scaled down, base64 without the data: prefix */
type PictureIn = { id: string; name?: string; width?: number; height?: number; data: string; mimeType: string };
type PictureRead = Partial<Omit<PictureInfo, "orientation">> & { index?: number };
const PICTURE_MIME = /^image\/(jpeg|png|webp)$/;
/** base64 for the whole batch (the browser sends about 0.2 MB a picture and stays under 3.6 MB) */
const MAX_PICTURE_CHARS = 4_200_000; // Vercel refuses request bodies over 4.5 MB
/** "#rrggbb" from what a model wrote for a colour ("FFFFFF", " #fff", "#FFFFFF"), or undefined when it is not one */
const hex = (v: unknown): string | undefined => {
  const m = typeof v === "string" ? /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(v.trim()) : null;
  if (!m) return undefined;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return `#${h.toLowerCase()}`;
};
const NO_EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const oneLine = (v: unknown, max: number) => String(v ?? "").replace(NO_EMOJI, "").replace(/\s+/g, " ").trim().slice(0, max);
const share = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 50);

/* ---------------- stages ---------------- */

type Body = Record<string, unknown>;
type Handler = (body: Body, deps: StageDeps) => Promise<unknown>;

const stages = {
  /** LLM1 — prompt → CreativeBrief */
  refine: async (b, { run, personal }) => {
    const body = b as { prompt: string; context: unknown; styleReference?: unknown; tier?: unknown };
    const { data, model } = await run<CreativeBrief>({
      stage: "refine",
      tier: normalizeTier(body.tier),
      system: REFINE_SYSTEM,
      input: refineInput(body.prompt, body.context, await personal(body)),
      schema: BRIEF_SCHEMA,
      tools: process.env.AI_DISABLE_SEARCH ? undefined : [{ type: "google_search" }],
    });
    return { brief: data, model };
  },

  /** LLM1.5 — watches one chunk of an uploaded video */
  analyze: async (body, { run }) => {
    const b = body as {
      file: { uri: string; mimeType: string };
      assetName: string;
      start: number;
      end: number;
      duration: number;
      silences: { start: number; end: number }[];
      brief: unknown;
      fps?: number;
      tier?: unknown;
    };
    const { data, model } = await run<ChunkAnalysis>({
      stage: "analyze",
      tier: normalizeTier(b.tier),
      durationSec: Number.isFinite(b.duration) ? b.duration : undefined,
      system: ANALYZE_SYSTEM,
      // v1 Interactions: a multi-part prompt is ONE user_input step
      input: [{ type: "user_input", content: [videoPart(b.file, b), { type: "text", text: analyzeInput(b) }] }],
      schema: CHUNK_SCHEMA,
    });
    return { analysis: data, model };
  },

  /** LLM2 assess + LLM_tool question designer */
  clarify: async (b, { run, personal }) => {
    const body = b as {
      prompt: string;
      brief: unknown;
      understanding: unknown;
      styleReference?: unknown;
      askIllustrations?: boolean;
      aiImages?: boolean;
      imageProvider?: string;
      userPictures?: unknown[];
      userOverlays?: unknown[];
      tier?: unknown;
    };
    const tier = normalizeTier(body.tier);
    const ctx = await personal(body);
    const assessed = await run<PlannerAssessment>({ stage: "assess", tier, system: ASSESS_SYSTEM, input: assessInput({ ...body, ...ctx }), schema: ASSESS_SCHEMA });
    // brief mode: always ask about illustrations (a reference clip answers this itself)
    const extra = body.askIllustrations && !body.styleReference ? illustrationQuestions(body.prompt, !!body.aiImages, body.imageProvider ?? "gemini") : [];
    const hasMedia = (Array.isArray(body.userPictures) && body.userPictures.length > 0) || (Array.isArray(body.userOverlays) && body.userOverlays.length > 0);
    if (!assessed.data.needs?.length) {
      const qs = !body.styleReference && extra.length ? [defaultPacingQuestion(body.understanding), ...extra] : extra;
      return {
        assessment: assessed.data,
        clarify: { intro: qs.length ? "ปรับแต่งเพิ่มเติมอีกนิดก่อนเริ่มตัดได้เลย" : "", questions: qs },
        models: { assess: assessed.model },
      };
    }
    const designed = await run<ClarifyPayload>({
      stage: "clarify",
      tier,
      system: CLARIFY_SYSTEM,
      input: clarifyInput({
        prompt: body.prompt,
        assessment: assessed.data,
        brief: body.brief,
        userPictures: body.userPictures,
        userOverlays: body.userOverlays,
        ...ctx,
      }),
      schema: CLARIFY_SCHEMA,
    });
    const maxDesigned = hasMedia ? 6 : extra.length ? 4 : 5;
    let questions = (designed.data.questions ?? [])
      .map(normalizeQuestion)
      .filter((q): q is ClarifyQuestion => !!q && q.topic !== "illustrations")
      .slice(0, maxDesigned);
    // Always guarantee a pacing tightness slider in brief mode so users can choose natural flow vs tight cuts
    if (!body.styleReference && !questions.some((q) => q.topic === "pacing" || q.id === "q_pacing")) {
      questions = [defaultPacingQuestion(body.understanding), ...questions];
    }
    return {
      assessment: assessed.data,
      clarify: { intro: designed.data.intro, questions: [...questions, ...extra] },
      models: { assess: assessed.model, clarify: designed.model },
    };
  },

  /** LLM_tool #2 — answers → UserPreferences */
  synthesize: async (b, { run }) => {
    const body = b as {
      prompt: string;
      clarify: unknown;
      answers: ClarifyAnswers;
      customAnswers?: Record<string, string>;
      extraNote?: string;
      videoSummary?: string;
      userPictures?: unknown[];
      userOverlays?: unknown[];
      tier?: unknown;
    };
    const { data, model } = await run<UserPreferences>({ stage: "synthesize", tier: normalizeTier(body.tier), system: SYNTHESIZE_SYSTEM, input: synthesizeInput(body), schema: SYNTHESIZE_SCHEMA });
    return { preferences: data, model };
  },

  /** LLM2 — EditScript draft */
  plan: async (b, { run, personal }) => {
    const body = b as {
      brief: unknown;
      understanding: unknown;
      project: unknown;
      preferences?: unknown;
      request?: string;
      styleReference?: unknown;
      imageOptions?: { aiImages?: boolean };
      userPictures?: unknown[];
      userOverlays?: unknown[];
      tier?: unknown;
    };
    const { data, model } = await run<EditScript>({ stage: "plan", tier: normalizeTier(body.tier), system: PLAN_SYSTEM, input: planInput({ ...body, ...(await personal(body)) }), schema: scriptSchema(body) });
    return { script: data, model };
  },

  /** LLM3 — QA'd EditScript */
  review: async (b, { run, personal }) => {
    const body = b as {
      brief: unknown;
      understanding: unknown;
      script: unknown;
      preferences?: unknown;
      errors?: string[];
      styleReference?: unknown;
      imageOptions?: { aiImages?: boolean };
      userPictures?: unknown[];
      userOverlays?: unknown[];
      tier?: unknown;
    };
    const { data, model } = await run<EditScript>({ stage: "review", tier: normalizeTier(body.tier), system: REVIEW_SYSTEM, input: reviewInput({ ...body, ...(await personal(body)) }), schema: scriptSchema(body) });
    return { script: data, model };
  },

  /** chat follow-up: targeted patch or replan (+1 repair round when the patch doesn't match the reply) */
  revise: async (b, { run, canRepair }) => {
    const body = b as { request: string; timeline: unknown; brief?: unknown; tier?: unknown };
    const tier = normalizeTier(body.tier);
    const first = await run<ReviseResult>({ stage: "revise", tier, system: REVISE_SYSTEM, input: reviseInput(body), schema: REVISE_SCHEMA });
    const problems = patchProblems(body.request, first.data);
    if (!problems.length || !canRepair()) return { result: first.data, model: first.model };
    try {
      const fixed = await run<ReviseResult>({
        stage: "revise",
        tier,
        system: REVISE_SYSTEM,
        input: `${reviseInput(body)}

คำตอบรอบก่อนของคุณ:
${JSON.stringify(first.data)}

ปัญหาที่ระบบตรวจเจอ (แก้ให้ครบ แล้วตอบ JSON ใหม่ทั้งชุด):
${problems.map((p) => `- ${p}`).join("\n")}`,
        schema: REVISE_SCHEMA,
      });
      const left = patchProblems(body.request, fixed.data);
      const better = left.length < problems.length;
      console.info(`[ai:revise] repair: ${problems.length} → ${left.length} problems`);
      return { result: better ? fixed.data : first.data, model: better ? fixed.model : first.model };
    } catch (e) {
      if (isWorkflowSignal(e)) throw e;
      return { result: first.data, model: first.model };
    }
  },

  /** reads the creator's own edited clip and returns its StyleDNA */
  "style-reference": async (body, { run }) => {
    const b = body as { file: { uri: string; mimeType: string }; name: string; duration: number; note?: string; tier?: unknown };
    if (!b.file?.uri) throw new AIError("ไม่พบไฟล์คลิปตัวอย่าง", 400);
    // long references: look at the first 3 minutes only (style is consistent; cost stays bounded)
    const end = b.duration > 180 ? 180 : undefined;
    // text motion only shows between frames: watch short references densely and sharp
    const fps = b.duration <= 75 ? 4 : b.duration <= 120 ? 3 : 1.5;
    const { data, model } = await run<StyleDNA>({
      stage: "style",
      tier: normalizeTier(b.tier),
      system: STYLE_REF_SYSTEM,
      input: [
        {
          type: "user_input",
          content: [
            videoPart(b.file, { start: end ? 0 : undefined, end, fps, resolution: b.duration <= 75 ? "high" : "medium" }),
            { type: "text", text: styleRefInput({ name: b.name, duration: b.duration, note: b.note, start: end ? 0 : undefined, end }) },
          ],
        },
      ],
      schema: STYLE_DNA_SCHEMA,
    });
    const dna: StyleDNA = {
      ...data,
      audio: { ...data.audio, sfxIntensityPct: Math.max(0, Math.min(100, Math.round(data.audio.sfxIntensityPct))) },
      pacing: { ...data.pacing, avgShotSeconds: Math.max(0.4, Math.min(30, data.pacing.avgShotSeconds || 2)) },
      confidence: Math.max(0, Math.min(1, data.confidence ?? 0.5)),
      observations: (data.observations ?? []).slice(0, 40),
      // colours as "#rrggbb", whatever the model wrote (measured: 15 of 57 came back as "ffffff" or
      // " #ffffff"; the planner copied them into the plan and the renderer cannot draw them)
      textRoles: (data.textRoles ?? [])
        .filter((r, i, a) => r?.role && a.findIndex((x) => x.role === r.role) === i)
        .map((r) => ({ ...r, color: hex(r.color) ?? "#ffffff", highlightColor: hex(r.highlightColor) ?? hex(r.color) ?? "#ffffff", strokeColor: hex(r.strokeColor) ?? "none", background: hex(r.background) ?? "none" })),
      text: data.text ? { ...data.text, primaryColor: hex(data.text.primaryColor) ?? "#ffffff", highlightColor: hex(data.text.highlightColor) ?? "#ffffff", strokeColor: hex(data.text.strokeColor) ?? "#000000" } : data.text,
      illustrations: data.illustrations
        ? {
            ...data.illustrations,
            perMinute: Math.max(0, Math.min(30, data.illustrations.perMinute || 0)),
            holdSeconds: Math.max(0.5, Math.min(8, data.illustrations.holdSeconds || 1.5)),
          }
        : undefined,
    };
    return { dna, model };
  },

  /**
   * Reads the user's own pictures in one call: what each shows, its text, kind, and whether it
   * works small. The answer is kept on the asset by the browser, so it is paid for once.
   */
  pictures: async (body, { run }) => {
    const b = body as { pictures?: PictureIn[]; about?: string; tier?: unknown };
    const list = (b.pictures ?? []).filter((p) => p && typeof p.id === "string" && typeof p.data === "string" && p.data.length > 0 && PICTURE_MIME.test(p.mimeType)).slice(0, MAX_USER_PICTURES);
    if (!list.length) throw new AIError("ไม่พบรูปที่อ่านได้ รองรับ JPG, PNG และ WebP", 400);
    if (list.reduce((n, p) => n + p.data.length, 0) > MAX_PICTURE_CHARS) throw new AIError("รูปใหญ่เกินไป ลองลดขนาดรูปแล้วส่งใหม่", 413);
    const { data, model } = await run<{ pictures?: PictureRead[] }>({
      stage: "pictures",
      tier: normalizeTier(b.tier),
      system: PICTURES_SYSTEM,
      input: [
        {
          type: "user_input",
          content: [
            // a label before each picture, so "index" in the answer has something to point at
            ...list.flatMap((p, i): Interactions.Content[] => [
              { type: "text", text: pictureLabel(i, p) },
              { type: "image", data: p.data, mime_type: p.mimeType as Interactions.ImageContent["mime_type"], resolution: "high" },
            ]),
            { type: "text", text: picturesInput({ count: list.length, about: b.about }) },
          ],
        },
      ],
      schema: PICTURES_SCHEMA,
    });
    const read = data.pictures ?? [];
    const pictures = list.map((p, i) => {
      const r = read.find((x) => x?.index === i + 1) ?? (read.length === list.length ? read[i] : undefined);
      const w = p.width && p.width > 0 ? p.width : 1,
        h = p.height && p.height > 0 ? p.height : 1;
      const kind: PictureKind = (PICTURE_KINDS as readonly string[]).includes(r?.kind ?? "") ? (r!.kind as PictureKind) : "other";
      const info: PictureInfo = {
        // a picture the model skipped still gets a row: its file name, and nothing claimed about it
        description: oneLine(r?.description, 60) || oneLine(p.name, 60) || `รูปที่ ${i + 1}`,
        shows: oneLine(r?.shows, 300),
        text: oneLine(r?.text, 200),
        kind,
        // from the pixels, not from the model
        orientation: w / h > 1.15 ? "landscape" : h / w > 1.15 ? "portrait" : "square",
        readsSmall: r ? !!r.readsSmall && !["screenshot", "chart", "document", "promo", "before-after"].includes(kind) : false,
        focusX: share(r?.focusX),
        focusY: share(r?.focusY),
      };
      return { id: p.id, read: !!r, ...info };
    });
    return { pictures, model };
  },

  /**
   * Watches one secondary overlay video clip (B-roll / PiP, capped at first 60s at 1 fps low res)
   * and returns what it shows, its best visual span, and how/when it could be placed.
   */
  overlays: async (body, { run }) => {
    const b = body as { file: { uri: string; mimeType: string }; name: string; duration: number; width?: number; height?: number; about?: string; tier?: unknown };
    if (!b.file?.uri) throw new AIError("ไม่พบไฟล์คลิปฟุตเทจรอง", 400);
    const dur = Math.max(0.5, Number.isFinite(b.duration) ? b.duration : 10);
    const end = dur > 60 ? 60 : undefined;
    const { data, model } = await run<Partial<Omit<OverlayClipInfo, "orientation">>>({
      stage: "overlays",
      tier: normalizeTier(b.tier),
      system: OVERLAY_ANALYZE_SYSTEM,
      input: [
        {
          type: "user_input",
          content: [
            videoPart(b.file, { start: end ? 0 : undefined, end, fps: 1, resolution: "low" }),
            { type: "text", text: overlayAnalyzeInput({ name: b.name || "clip", duration: dur, width: b.width, height: b.height, about: b.about }) },
          ],
        },
      ],
      schema: OVERLAY_SCHEMA,
    });
    const w = b.width && b.width > 0 ? b.width : 1,
      h = b.height && b.height > 0 ? b.height : 1;
    const bestStart = typeof data.bestStart === "number" && Number.isFinite(data.bestStart) ? Math.max(0, Math.min(dur - 0.5, data.bestStart)) : 0;
    const rawEnd = typeof data.bestEnd === "number" && Number.isFinite(data.bestEnd) ? data.bestEnd : bestStart + 4;
    const bestEnd = Math.max(bestStart + 0.5, Math.min(dur, rawEnd));
    const suggestedPlacement: OverlayLayout = (OVERLAY_LAYOUTS as readonly string[]).includes(data.suggestedPlacement ?? "")
      ? (data.suggestedPlacement as OverlayLayout)
      : "pip";
    const overlay: OverlayClipInfo = {
      description: oneLine(data.description, 60) || oneLine(b.name, 60) || "คลิปเสริม",
      shows: oneLine(data.shows, 300),
      bestStart: Math.round(bestStart * 10) / 10,
      bestEnd: Math.round(bestEnd * 10) / 10,
      orientation: w / h > 1.15 ? "landscape" : h / w > 1.15 ? "portrait" : "square",
      suggestedPlacement,
      suggestedMoment: oneLine(data.suggestedMoment, 120),
    };
    return { overlay, model };
  },

  /** prompt → template skeleton (no footage needed) */
  template: async (body, { run }) => {
    const b = body as { prompt: string; aspectRatio?: string; seconds?: number; base?: TemplateSpec; tier?: unknown };
    if (!b.prompt?.trim()) throw new AIError("พิมพ์ไอเดียเทมเพลตก่อน", 400);
    const { data, model } = await run<TemplateSpec>({ stage: "template", tier: normalizeTier(b.tier), system: TEMPLATE_SYSTEM, input: templateInput(b), schema: TEMPLATE_SPEC_SCHEMA });
    return { spec: normalizeTemplateSpec(data), model };
  },
} satisfies Record<string, Handler>;

export type StageName = keyof typeof stages;
export const STAGE_NAMES = Object.keys(stages) as StageName[];
export const isStageName = (s: string): s is StageName => Object.hasOwn(stages, s);
export const runStage = (name: StageName, body: Body, deps: StageDeps) => (stages[name] as Handler)(body, deps);

/**
 * In a workflow: a step itself failed (database down, QStash unreachable). QStash retries the
 * delivery, so this must reach the workflow's top level, like Upstash's own signals.
 */
export class StepFailure extends Error {
  constructor(public original: unknown) {
    super(original instanceof Error ? original.message : String(original));
    this.name = "StepFailure";
  }
}

/** errors stage code must never swallow: Upstash ends a request by throwing from a step, and step failures must be retried */
export const isWorkflowSignal = (e: unknown) => e instanceof StepFailure || (e instanceof Error && /^(Workflow|QStashWorkflow)/.test(e.name));

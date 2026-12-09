/**
 * AI editing pipeline (Gemini Interactions API). Same contracts as the old Next.js
 * /api/ai/* route handlers; the browser still orchestrates the stages.
 *
 * When the request carries a session token, the creator's memory is added to the
 * prompts server-side (the client never sends it).
 */
import { Hono } from "hono";
import type { Interactions } from "@google/genai";
import { AIError, STAGES, gemini, runJson } from "../ai/gemini";
import {
  ANALYZE_SYSTEM,
  ASSESS_SYSTEM,
  CLARIFY_SYSTEM,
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
  planInput,
  refineInput,
  reviewInput,
  reviseInput,
  styleRefInput,
  synthesizeInput,
  templateInput,
  type PersonalContext,
} from "../ai/prompts";
import { patchProblems } from "../ai/patch-check";
import {
  ASSESS_SCHEMA,
  BRIEF_SCHEMA,
  CHUNK_SCHEMA,
  CLARIFY_SCHEMA,
  EDIT_SCRIPT_SCHEMA,
  REVISE_SCHEMA,
  SYNTHESIZE_SCHEMA,
  type ChunkAnalysis,
  type ClarifyAnswers,
  type ClarifyPayload,
  type ClarifyQuestion,
  type ClarifySliderConfig,
  type CreativeBrief,
  type EditScript,
  type PlannerAssessment,
  type ReviseResult,
  type UserPreferences,
} from "../shared/ai/contracts";
import { STYLE_DNA_SCHEMA, type StyleDNA } from "../shared/ai/reference";
import { TEMPLATE_SPEC_SCHEMA, normalizeTemplateSpec, type TemplateSpec } from "../shared/ai/template-spec";
import type { Env } from "../lib/auth";
import { str, toResponse } from "../lib/http";
import { blobPath, deleteBlob, openStagedClip } from "../lib/blob";
import { settle, streamToGemini, type GeminiFile } from "../ai/files";
import { compactMemory } from "./memory";

/** styleReference comes from the request; creatorMemory is looked up from the session */
async function personal(c: { get: (k: "user") => { id: string } | null }, body: { styleReference?: unknown }): Promise<PersonalContext> {
  return { styleReference: body.styleReference || undefined, creatorMemory: await compactMemory(c.get("user")?.id) };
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

/** a usable video MIME type: what the browser said, else guessed from the file name */
function videoMime(name: string, given?: string | null): string {
  if (given && given !== "application/octet-stream") return given;
  return /\.mov$/i.test(name) ? "video/quicktime" : /\.webm$/i.test(name) ? "video/webm" : "video/mp4";
}

const videoPart = (file: { uri: string; mimeType: string }, opts: { start?: number; end?: number; fps?: number }): Interactions.VideoContent => ({
  type: "video",
  uri: file.uri,
  mime_type: file.mimeType as Interactions.VideoContent["mime_type"],
  resolution: "medium",
  processing: {
    type: "static",
    ...(opts.start !== undefined && opts.end !== undefined ? { start_offset: `${opts.start.toFixed(2)}s`, end_offset: `${opts.end.toFixed(2)}s` } : {}),
    fps: Math.min(24, Math.max(0.5, opts.fps ?? 1.5)),
  },
});

export const ai = new Hono<Env>()
  .get("/status", (c) =>
    c.json({
      configured: !!process.env.GEMINI_API_KEY,
      models: Object.fromEntries(Object.entries(STAGES).map(([k, v]) => [k, v.model])),
    }),
  )

  /**
   * Hands a video to the Gemini Files API once (kept 48h); later stages reference it by URI.
   * - JSON `{ blobUrl, name, mimeType }`: a clip the browser staged in Vercel Blob (any size up
   *   to the upload limit). Streamed to Gemini, then deleted from Blob.
   * - multipart `file`: small clips (Vercel refuses request bodies over 4.5 MB).
   * Answers once Gemini has the bytes; if it is still processing, `state` says so and the
   * browser polls GET /files/:id.
   */
  .post("/upload", async (c) => {
    try {
      if (!gemini()) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
      let file: GeminiFile;
      if ((c.req.header("content-type") || "").includes("application/json")) {
        const body = (await c.req.json()) as { blobUrl?: string; name?: string; mimeType?: string };
        const clip = await openStagedClip(String(body.blobUrl || ""));
        try {
          const name = str(body.name, 120) || "clip";
          file = await streamToGemini(clip.body, clip.size, videoMime(name, body.mimeType || clip.contentType), name);
        } finally {
          await deleteBlob(clip.url, blobPath("ai"));
        }
      } else {
        const form = await c.req.formData();
        const blob = form.get("file");
        if (!(blob instanceof Blob)) throw new AIError("ไม่พบไฟล์", 400);
        const name = (form.get("name") as string) || "clip";
        const mimeType = videoMime(name, (form.get("mimeType") as string) || blob.type);
        const f = await gemini()!.files.upload({ file: blob, config: { mimeType, displayName: name.slice(0, 120) } });
        file = { name: f.name!, uri: f.uri!, mimeType: f.mimeType ?? mimeType, state: f.state ?? "PROCESSING" };
      }
      const f = await settle(file, 45_000);
      return c.json({ name: f.name, uri: f.uri, mimeType: f.mimeType, state: f.state });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** processing state of an uploaded video (`files/<id>` on Gemini) */
  .get("/files/:id", async (c) => {
    try {
      const client = gemini();
      if (!client) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
      const id = c.req.param("id");
      if (!/^[a-z0-9-]{1,64}$/i.test(id)) throw new AIError("รหัสไฟล์ไม่ถูกต้อง", 400);
      const f = await client.files.get({ name: `files/${id}` }).catch(() => null);
      if (!f?.uri) throw new AIError("ไม่พบไฟล์บน Gemini (ไฟล์อยู่ได้ 48 ชั่วโมง)", 404);
      if (f.state === "FAILED") throw new AIError("Gemini ประมวลผลคลิปนี้ไม่ได้ ลองไฟล์ MP4 หรือ MOV", 422);
      return c.json({ name: f.name, uri: f.uri, mimeType: f.mimeType, state: f.state });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM1 — prompt → CreativeBrief */
  .post("/refine", async (c) => {
    try {
      const body = (await c.req.json()) as { prompt: string; context: unknown; styleReference?: unknown };
      const { data, model } = await runJson<CreativeBrief>({
        stage: "refine",
        system: REFINE_SYSTEM,
        input: refineInput(body.prompt, body.context, await personal(c, body)),
        schema: BRIEF_SCHEMA,
        tools: process.env.AI_DISABLE_SEARCH ? undefined : [{ type: "google_search" }],
      });
      return c.json({ brief: data, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM1.5 — watches one chunk of an uploaded video */
  .post("/analyze", async (c) => {
    try {
      const b = (await c.req.json()) as {
        file: { uri: string; mimeType: string };
        assetName: string;
        start: number;
        end: number;
        duration: number;
        silences: { start: number; end: number }[];
        brief: unknown;
        fps?: number;
      };
      const { data, model } = await runJson<ChunkAnalysis>({
        stage: "analyze",
        system: ANALYZE_SYSTEM,
        // v1 Interactions: a multi-part prompt is ONE user_input step
        input: [{ type: "user_input", content: [videoPart(b.file, b), { type: "text", text: analyzeInput(b) }] }],
        schema: CHUNK_SCHEMA,
      });
      return c.json({ analysis: data, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM2 assess + LLM_tool question designer */
  .post("/clarify", async (c) => {
    try {
      const body = (await c.req.json()) as { prompt: string; brief: unknown; understanding: unknown; styleReference?: unknown };
      const ctx = await personal(c, body);
      const assessed = await runJson<PlannerAssessment>({ stage: "assess", system: ASSESS_SYSTEM, input: assessInput({ ...body, ...ctx }), schema: ASSESS_SCHEMA });
      if (!assessed.data.needs?.length) {
        return c.json({ assessment: assessed.data, clarify: { intro: "", questions: [] }, models: { assess: assessed.model } });
      }
      const designed = await runJson<ClarifyPayload>({
        stage: "clarify",
        system: CLARIFY_SYSTEM,
        input: clarifyInput({ prompt: body.prompt, assessment: assessed.data, brief: body.brief, ...ctx }),
        schema: CLARIFY_SCHEMA,
      });
      const questions = (designed.data.questions ?? [])
        .map(normalizeQuestion)
        .filter((q): q is ClarifyQuestion => !!q)
        .slice(0, 5);
      return c.json({ assessment: assessed.data, clarify: { intro: designed.data.intro, questions }, models: { assess: assessed.model, clarify: designed.model } });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM_tool #2 — answers → UserPreferences */
  .post("/synthesize", async (c) => {
    try {
      const body = (await c.req.json()) as { prompt: string; clarify: unknown; answers: ClarifyAnswers; extraNote?: string; videoSummary?: string };
      const { data, model } = await runJson<UserPreferences>({ stage: "synthesize", system: SYNTHESIZE_SYSTEM, input: synthesizeInput(body), schema: SYNTHESIZE_SCHEMA });
      return c.json({ preferences: data, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM2 — EditScript draft */
  .post("/plan", async (c) => {
    try {
      const body = (await c.req.json()) as { brief: unknown; understanding: unknown; project: unknown; preferences?: unknown; request?: string; styleReference?: unknown };
      const { data, model } = await runJson<EditScript>({ stage: "plan", system: PLAN_SYSTEM, input: planInput({ ...body, ...(await personal(c, body)) }), schema: EDIT_SCRIPT_SCHEMA });
      return c.json({ script: data, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** LLM3 — QA'd EditScript */
  .post("/review", async (c) => {
    try {
      const body = (await c.req.json()) as { brief: unknown; understanding: unknown; script: unknown; preferences?: unknown; errors?: string[]; styleReference?: unknown };
      const { data, model } = await runJson<EditScript>({ stage: "review", system: REVIEW_SYSTEM, input: reviewInput({ ...body, ...(await personal(c, body)) }), schema: EDIT_SCRIPT_SCHEMA });
      return c.json({ script: data, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** chat follow-up: targeted patch or replan (+1 repair round when the patch doesn't match the reply) */
  .post("/revise", async (c) => {
    try {
      const body = (await c.req.json()) as { request: string; timeline: unknown; brief?: unknown };
      const t0 = Date.now();
      const first = await runJson<ReviseResult>({ stage: "revise", system: REVISE_SYSTEM, input: reviseInput(body), schema: REVISE_SCHEMA });
      const problems = patchProblems(body.request, first.data);
      if (!problems.length || Date.now() - t0 > 45_000) return c.json({ result: first.data, model: first.model });
      try {
        const fixed = await runJson<ReviseResult>({
          stage: "revise",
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
        return c.json({ result: better ? fixed.data : first.data, model: better ? fixed.model : first.model });
      } catch {
        return c.json({ result: first.data, model: first.model });
      }
    } catch (e) {
      return toResponse(e);
    }
  })

  /** NEW — reads the creator's own edited clip and returns its StyleDNA */
  .post("/style-reference", async (c) => {
    try {
      const b = (await c.req.json()) as { file: { uri: string; mimeType: string }; name: string; duration: number; note?: string };
      if (!b.file?.uri) throw new AIError("ไม่พบไฟล์คลิปตัวอย่าง", 400);
      // long references: look at the first 3 minutes only (style is consistent; cost stays bounded)
      const end = b.duration > 180 ? 180 : undefined;
      const { data, model } = await runJson<StyleDNA>({
        stage: "style",
        system: STYLE_REF_SYSTEM,
        input: [
          {
            type: "user_input",
            content: [
              videoPart(b.file, { start: end ? 0 : undefined, end, fps: b.duration <= 90 ? 2 : 1 }),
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
      };
      return c.json({ dna, model });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** NEW — prompt → template skeleton (no footage needed) */
  .post("/template", async (c) => {
    try {
      const b = (await c.req.json()) as { prompt: string; aspectRatio?: string; seconds?: number; base?: TemplateSpec };
      if (!b.prompt?.trim()) throw new AIError("พิมพ์ไอเดียเทมเพลตก่อน", 400);
      const { data, model } = await runJson<TemplateSpec>({
        stage: "template",
        system: TEMPLATE_SYSTEM,
        input: templateInput(b),
        schema: TEMPLATE_SPEC_SCHEMA,
      });
      return c.json({ spec: normalizeTemplateSpec(data), model });
    } catch (e) {
      return toResponse(e);
    }
  });

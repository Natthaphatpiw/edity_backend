/**
 * AI editing pipeline (Gemini Interactions API). The browser orchestrates the stages.
 *
 * Each stage can run two ways (same logic, see ai/stages.ts):
 * - directly: POST /v1/ai/<stage> waits for Gemini and answers with the result
 * - queued:   POST /v1/ai/jobs hands the stage to Upstash Workflow and answers at once;
 *             the browser polls GET /v1/ai/jobs/:id (see ai/queue.ts)
 * GET /status says whether the queue is on.
 *
 * When the request carries a session token, the creator's memory is added to the
 * prompts server-side (the client never sends it).
 */
import { Hono, type Context } from "hono";
import { AIError, STAGES, gemini, runJson } from "../ai/gemini";
import type { Env } from "../lib/auth";
import { notFound, toResponse } from "../lib/http";
import { handoffStagedClip, settle, videoMime, type GeminiFile } from "../ai/files";
import { STAGE_NAMES, isStageName, personalFor, runStage, type StageName } from "../ai/stages";
import { cancelJob, enqueue, getJob, queueMaxBytes, queueReady, type JobKind } from "../ai/queue";
import { generateImage, providersReady, searchImage } from "../ai/images";
import type { ImageLook, ImageProvider } from "../shared/ai/contracts";

/** runs one stage in this request */
const direct = (name: StageName) => async (c: Context<Env>) => {
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const t0 = Date.now();
    const userId = c.get("user")?.id;
    const result = await runStage(name, body, {
      run: runJson,
      personal: (b) => personalFor(userId, b),
      // one repair round for revise, if the first answer came back quickly enough
      canRepair: () => Date.now() - t0 <= 45_000,
    });
    return c.json(result as object);
  } catch (e) {
    return toResponse(e);
  }
};

/** a job is visible to whoever started it (guests: whoever has the id) */
async function ownJob(c: Context<Env>) {
  const job = await getJob(c.req.param("id") ?? "");
  if (!job || (job.userId && job.userId !== c.get("user")?.id)) throw notFound("งานนี้");
  return job;
}

const routes = new Hono<Env>()
  .get("/status", (c) =>
    c.json({
      configured: !!process.env.GEMINI_API_KEY,
      models: Object.fromEntries(Object.entries(STAGES).map(([k, v]) => [k, v.model])),
      // true: send stages to POST /jobs. Inputs over queueMaxBytes still go direct.
      queue: queueReady(),
      queueMaxBytes: queueMaxBytes(),
      // what the image tool can do here: free search always, AI pictures per provider key
      images: providersReady(),
    }),
  )

  /**
   * The image tool: one picture for one plan op.
   * `{ mode: "search", query, look }` → a free-to-use picture with its credit
   * `{ mode: "generate", provider: "gemini"|"openai", prompt, look, aspect }` → an AI picture
   * Answers `{ image: { data (base64), mimeType, width?, height?, transparent, whiteBackground?, credit } }`.
   */
  .post("/image", async (c) => {
    try {
      const b = (await c.req.json()) as { mode?: string; query?: string; prompt?: string; provider?: string; look?: string; aspect?: string };
      const look = (b.look ?? "realistic") as ImageLook;
      if (b.mode === "generate") {
        const provider: ImageProvider = b.provider === "openai" ? "openai" : "gemini";
        const image = await generateImage({ provider, subject: b.prompt ?? b.query ?? "", look, aspect: b.aspect ?? "1:1", userId: c.get("user")?.id });
        return c.json({ image });
      }
      if (b.mode !== "search") throw new AIError("mode ต้องเป็น search หรือ generate", 400);
      return c.json({ image: await searchImage({ query: b.query ?? "", look }) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * Queues a stage (`kind` = a stage name) or the hand-off of a staged clip to Gemini
   * (`kind: "upload"`, body `{ blobUrl, name, mimeType }`). Answers 202 `{ id }`.
   */
  .post("/jobs", async (c) => {
    try {
      if (!queueReady()) throw new AIError("คิวงาน AI ยังไม่เปิด", 503);
      const raw = await c.req.text();
      if (Buffer.byteLength(raw) > queueMaxBytes()) throw new AIError("งานนี้ใหญ่เกินคิว ส่งตรงแทน", 413);
      let parsed: { kind?: unknown; body?: unknown };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        throw new AIError("ข้อมูลงานไม่ถูกต้อง", 400);
      }
      const kind = typeof parsed.kind === "string" ? parsed.kind : "";
      if (kind !== "upload" && !isStageName(kind)) throw new AIError("ไม่รู้จักงานนี้", 400);
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) throw new AIError("ข้อมูลงานไม่ถูกต้อง", 400);
      const id = await enqueue(kind as JobKind, parsed.body as Record<string, unknown>, c.get("user")?.id ?? null);
      return c.json({ id, status: "queued" }, 202);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** `{ id, kind, status: queued|running|done|failed, result?, error?, errorStatus? }` */
  .get("/jobs/:id", async (c) => {
    try {
      const { userId: _owner, ...job } = await ownJob(c);
      c.header("cache-control", "no-store");
      return c.json(job);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** the browser gave up on a job: stop it so it stops spending Gemini tokens */
  .delete("/jobs/:id", async (c) => {
    try {
      const job = await ownJob(c);
      if (job.status === "queued" || job.status === "running") await cancelJob(job.id);
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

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
        file = await handoffStagedClip((await c.req.json()) as { blobUrl?: string; name?: string; mimeType?: string });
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
  });

/** POST /refine, /analyze, /clarify, /synthesize, /plan, /review, /revise, /style-reference, /template */
for (const name of STAGE_NAMES) routes.post(`/${name}`, direct(name));

export const ai = routes;

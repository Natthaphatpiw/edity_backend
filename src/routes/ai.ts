/**
 * AI editing pipeline (Gemini Interactions API). The browser orchestrates the stages.
 *
 * Each stage can run two ways (same logic, see ai/stages.ts):
 * - directly: POST /v1/ai/<stage> waits for Gemini and answers with the result
 * - queued:   POST /v1/ai/jobs hands the stage to Upstash Workflow and answers at once;
 *             the browser polls GET /v1/ai/jobs/:id (see ai/queue.ts)
 * GET /status says whether the queue is on.
 *
 * A call that also names its step in the edit (X-Edity-Step, or `step` of POST /jobs) is kept for seven
 * days and is never done or charged twice: asking again gives the same answer (see ai/jobs.ts). That is how
 * an app goes on with an edit after it was closed; GET /jobs lists what there is.
 *
 * Every route except GET /status needs a signed-in user (401, code "signin") with credits left
 * (402, code "credits"). A call that succeeds is priced from the tokens it used and taken from
 * the account (lib/credits.ts); a failed call costs nothing. The web app sends X-Edity-Run so
 * the calls of one edit are booked together. The creator's memory is added to the prompts
 * server-side (the client never sends it).
 */
import { Hono, type Context } from "hono";
import { AIError, STAGES, gemini, plainRefusal, runJson } from "../ai/gemini";
import { configuredProviders, normalizeTier, reviewByTier } from "../ai/models";
import { requireUser, type Env } from "../lib/auth";
import { HttpError, notFound, toResponse } from "../lib/http";
import { Meter, allow, charge, nextPreviewAt, runOf, startPreview, tierFor } from "../lib/credits";
import { PRICING_STAGE, PRO_PLAN_DISCOUNT_PCT, SIGNUP_BONUS, imageCostUsd, typicalCredits } from "../lib/pricing";
import { handoffStagedClip, settle, videoMime, type GeminiFile } from "../ai/files";
import { STAGE_NAMES, isStageName, personalFor, runStage, type StageName } from "../ai/stages";
import { claim, finish, getJob, jobOfStep, listJobs, placeOf, resumable } from "../ai/jobs";
import { cancelJob, enqueue, queueMaxBytes, queueReady, type JobKind } from "../ai/queue";
import { generateImage, providersReady, searchImage, type SourceImage } from "../ai/images";
import { overlaysTypical, picturesTypical } from "../ai/pictures-cost";
import { DEFAULT_AI_TIER, MAX_USER_OVERLAYS, MAX_USER_PICTURES, type ImageLook, type ImageProvider, type ImageStudioStyle } from "../shared/ai/contracts";

/** the step of the edit this request is for, as an app names it */
const stepOf = (c: Context<Env>, step: unknown = c.req.header("x-edity-step"), project: unknown = c.req.header("x-edity-project")) => placeOf(runOf(c), step, project);

/** runs one stage in this request */
const direct = (name: StageName) => async (c: Context<Env>) => {
  let jobId: string | undefined;
  try {
    const user = requireUser(c);
    const runId = runOf(c);
    const place = stepOf(c);
    const known = await jobOfStep(name, user.id, place);
    // the app gave up on the queue and runs it here: the queued one must not run as well
    if (known?.status === "queued") await cancelJob(known.id);
    else if (known) return await answerOf(c, known.id);
    await allow(user, runId);
    const body = (await c.req.json()) as Record<string, unknown>;
    const tier = await tierFor(user.id, runId, normalizeTier(body.tier));
    body.tier = tier;
    if (place.step && (await resumable())) {
      const job = await claim(name, user.id, place, { direct: true });
      if (!job.fresh) return await answerOf(c, job.id);
      jobId = job.id;
    }
    const t0 = Date.now();
    const meter = new Meter();
    const result = await runStage(name, body, {
      run: async (call) => {
        const r = await runJson(call);
        meter.addProvider(r.provider, r.model, r.usage);
        return r as never;
      },
      personal: (b) => personalFor(user.id, b),
      // one repair round for revise, if the first answer came back quickly enough
      canRepair: () => Date.now() - t0 <= 45_000,
    });
    // `ref` ties the charge to the job. One that was given up on meanwhile is not charged
    if (!jobId || (await finish(jobId, { result }))) await charge(user.id, { kind: name, meter, runId, tier, ...(jobId ? { ref: `job:${jobId}` } : {}) });
    return c.json(result as object);
  } catch (e) {
    if (jobId) {
      const known = e instanceof AIError || e instanceof HttpError;
      await finish(jobId, known ? { error: e.message, status: e.status } : { error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง", status: 500 }).catch(() => undefined);
    }
    return toResponse(e);
  }
};

/** what a step that was asked for before has to say: its result, or 409 with the job to wait for */
async function answerOf(c: Context<Env>, id: string) {
  const job = await getJob(id);
  if (job?.status === "done") return c.json(job.result as object);
  if (job?.status === "failed") throw new AIError(job.error ?? "งาน AI ไม่สำเร็จ", job.errorStatus ?? 502);
  return c.json({ error: "ขั้นนี้กำลังทำอยู่แล้ว", code: "running", id }, 409);
}

/** a job is visible to whoever started it (jobs from before sign-in was required: whoever has the id) */
async function ownJob(c: Context<Env>) {
  const job = await getJob(c.req.param("id") ?? "");
  if (!job || (job.userId && job.userId !== c.get("user")?.id)) throw notFound("งานนี้");
  return job;
}

/** AI costs money per call: only signed-in users, and GET /status (what's switched on) for anyone */
/** a picture sent to be changed: a png, jpeg or webp of at most about 4 MB */
const SOURCE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
function sourceOf(raw: { data?: unknown; mimeType?: unknown } | undefined): SourceImage | undefined {
  if (!raw) return undefined;
  const { data, mimeType } = raw;
  if (typeof data !== "string" || typeof mimeType !== "string" || !SOURCE_MIME.has(mimeType)) throw new AIError("ภาพที่จะแก้ต้องเป็น PNG JPEG หรือ WebP", 400);
  if (data.length > 4_000_000 || !/^[A-Za-z0-9+/=]+$/.test(data.slice(0, 200))) throw new AIError("ภาพที่จะแก้ใหญ่เกินไป", 413);
  return { data, mimeType };
}

const signedIn = async (c: Context<Env>, next: () => Promise<void>) => {
  if (c.req.method === "OPTIONS" || (c.req.method === "GET" && c.req.path.endsWith("/status"))) return next();
  if (!c.get("user")) return toResponse(new HttpError(401, "เข้าสู่ระบบก่อนใช้ AI", "signin"));
  return next();
};

const routes = new Hono<Env>()
  .use("*", signedIn)
  .get("/status", async (c) => {
    const providers = configuredProviders();
    const reviewPolicies = reviewByTier();
    return c.json({
      configured: providers.gemini,
      providers,
      defaultTier: DEFAULT_AI_TIER,
      models: Object.fromEntries(Object.entries(STAGES).map(([k, v]) => [k, v.model])),
      // true: send stages to POST /jobs. Inputs over queueMaxBytes still go direct.
      queue: queueReady(),
      queueMaxBytes: queueMaxBytes(),
      // true: name each call's step, and an edit can go on after the app was closed
      resume: await resumable(),
      // what the image tool can do here: free search always, AI pictures per provider key
      images: providersReady(),
      // Backward-compatible flat review policy (reflects default tier) + per-tier policy
      review: reviewPolicies[DEFAULT_AI_TIER],
      reviewByTier: reviewPolicies,
      // for "about N credits" hints and the sign-up offer (no account needed to read them)
      // typical.pictures / typical.overlays: what user pictures / secondary video clips add (credits = base + each × count)
      credits: {
        signupBonus: SIGNUP_BONUS,
        pricingStage: PRICING_STAGE,
        proDiscountPct: PRO_PLAN_DISCOUNT_PCT,
        typical: {
          ...typicalCredits(),
          pictures: picturesTypical(MAX_USER_PICTURES),
          overlays: overlaysTypical(MAX_USER_OVERLAYS),
        },
      },
    });
  })

  /** may this account cut 15 seconds for free now? `{ available, nextAt }` */
  .get("/preview", async (c) => {
    try {
      const u = requireUser(c);
      const nextAt = await nextPreviewAt(u);
      c.header("cache-control", "no-store");
      return c.json({ available: !nextAt && u.credits <= 0 && u.status === "standard" && u.emailVerified, nextAt });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** opens the free preview for the run in X-Edity-Run */
  .post("/preview", async (c) => {
    try {
      await startPreview(requireUser(c), runOf(c));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * The image tool: one picture for one plan op.
   * `{ mode: "search", query, look }` → a free-to-use picture with its credit
   * `{ mode: "generate", provider: "gemini"|"openai", prompt, look, aspect }` → an AI picture
   * Answers `{ image: { data (base64), mimeType, width?, height?, transparent, whiteBackground?, credit } }`.
   */
  .post("/image", async (c) => {
    try {
      const b = (await c.req.json()) as {
        mode?: string;
        query?: string;
        prompt?: string;
        provider?: string;
        look?: string;
        style?: string;
        aspect?: string;
        enhance?: boolean;
        source?: { data?: unknown; mimeType?: unknown };
      };
      const look = (b.look ?? "realistic") as ImageLook;
      const user = requireUser(c);
      const runId = runOf(c);
      const meter = new Meter();
      if (b.mode === "generate") {
        await allow(user, runId);
        const provider: ImageProvider = b.provider === "openai" ? "openai" : "gemini";
        const image = await generateImage({
          provider,
          subject: b.prompt ?? b.query ?? "",
          look,
          style: b.style as ImageStudioStyle | undefined,
          aspect: b.aspect ?? "1:1",
          enhance: b.enhance === true,
          source: sourceOf(b.source),
          userId: user.id,
          onUse: (u) => (u.provider === "openai" ? meter.addOpenAI(u.model, u.usage) : meter.addContent(u.model, u.usage)),
        });
        meter.addUsd(imageCostUsd(image.model, provider === "openai" ? process.env.OPENAI_IMAGE_QUALITY?.split("#")[0].trim() || "medium" : undefined), image.model);
        await charge(user.id, { kind: "image", meter, runId });
        return c.json({ image });
      }
      if (b.mode !== "search") throw new AIError("mode ต้องเป็น search หรือ generate", 400);
      // free-library pictures stay usable at 0 credits: the only cost is a few tokens to turn
      // a Thai query into English, booked like any other use (a small fraction of a credit)
      const image = await searchImage({
        query: b.query ?? "",
        look,
        onUse: (u) => (u.provider === "openai" ? meter.addOpenAI(u.model, u.usage) : meter.addContent(u.model, u.usage)),
      });
      await charge(user.id, { kind: "search", meter, runId });
      return c.json({ image });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** my jobs, newest first: `?run=` one edit, `?project=` one editor project, `?before=` the next page, `?limit=` up to 100 */
  .get("/jobs", async (c) => {
    try {
      const q = c.req.query();
      c.header("cache-control", "no-store");
      return c.json(await listJobs(requireUser(c).id, { runId: q.run, projectId: q.project, before: q.before, limit: Number(q.limit) || undefined }));
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * Queues a stage (`kind` = a stage name) or the hand-off of a staged clip to Gemini
   * (`kind: "upload"`, body `{ blobUrl, name, mimeType }`). Answers 202 `{ id }`.
   * With `step` (and X-Edity-Run), a job that already does this step is answered instead: 200 `{ id, status }`.
   */
  .post("/jobs", async (c) => {
    try {
      const raw = await c.req.text();
      let parsed: { kind?: unknown; body?: unknown; step?: unknown; projectId?: unknown };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        throw new AIError("ข้อมูลงานไม่ถูกต้อง", 400);
      }
      const kind = typeof parsed.kind === "string" ? parsed.kind : "";
      if (kind !== "upload" && !isStageName(kind)) throw new AIError("ไม่รู้จักงานนี้", 400);
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) throw new AIError("ข้อมูลงานไม่ถูกต้อง", 400);
      const user = requireUser(c);
      const runId = runOf(c);
      const place = stepOf(c, parsed.step, parsed.projectId);
      // already paid for or under way: neither the credits nor the queue matter
      const known = await jobOfStep(kind, user.id, place);
      if (known) return c.json(known, 200);
      if (!queueReady()) throw new AIError("คิวงาน AI ยังไม่เปิด", 503);
      if (Buffer.byteLength(raw) > queueMaxBytes()) throw new AIError("งานนี้ใหญ่เกินคิว ส่งตรงแทน", 413);
      await allow(user, runId);
      const body = parsed.body as Record<string, unknown>;
      if (kind !== "upload") body.tier = await tierFor(user.id, runId, normalizeTier(body.tier));
      const job = await enqueue(kind as JobKind, body, user.id, place);
      return c.json({ id: job.id, status: job.status }, job.status === "queued" ? 202 : 200);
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
      // moving a clip to Gemini costs nothing itself, but only makes sense for an account that can use it
      await allow(requireUser(c), runOf(c));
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
      return toResponse(plainRefusal(e, "upload"));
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

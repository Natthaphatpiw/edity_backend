/**
 * AI jobs on Upstash Workflow (QStash).
 *
 * Without the queue, every AI stage is one request that waits on Gemini for up to a few
 * minutes while the browser holds the connection open. With QStash configured:
 * - POST /v1/ai/jobs saves the job and hands it to QStash, then answers at once with its id
 * - QStash calls POST /v1/workflows/ai step by step. Every Gemini request is a `context.call`:
 *   QStash itself waits for Gemini and calls back with the answer, so no function runs (or is
 *   billed) while Gemini thinks, and no request runs into Vercel's time limit
 * - flow control caps how many Gemini calls run at once; the rest wait in QStash
 * - the browser polls GET /v1/ai/jobs/:id
 * Without the QStash env vars (or with AI_QUEUE=off) the browser calls the stages directly.
 *
 * Workflow code runs again from the top on every step, so everything outside `context.run` /
 * `context.call` must make the same decisions each time (no clocks, random values or reads).
 *
 * Retries: QStash retries a delivery that fails. That helps only when a step failed (database
 * down, QStash unreachable), so step calls go through `step()`, which marks those failures.
 * An error from the stage code itself would fail the same way on every replay; it ends the job
 * at once instead of after QStash's retries.
 */
import { randomBytes } from "node:crypto";
import { Client, type WorkflowContext } from "@upstash/workflow";
import { serve } from "@upstash/workflow/hono";
import { sql } from "../db/sql";
import { ENV } from "../env";
import { HttpError } from "../lib/http";
import { AIError, interactionParams, modelChain, outputText, parseJson, type JsonCall } from "./gemini";
import { handoffStagedClip } from "./files";
import { StepFailure, isStageName, isWorkflowSignal, personalFor, runStage, type StageDeps, type StageName } from "./stages";
import { Meter, charge } from "../lib/credits";

export const QUEUE_PATH = "/v1/workflows/ai";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1/interactions";

export type JobKind = StageName | "upload";
type JobPayload = { jobId: string; kind: JobKind; body: Record<string, unknown>; userId: string | null; runId?: string | null };
export type JobView = { id: string; kind: string; status: "queued" | "running" | "done" | "failed"; result?: unknown; error?: string; errorStatus?: number };

const flag = (v: string | undefined) => /^(1|true|on|yes)$/i.test((v ?? "").trim());
const intEnv = (v: string | undefined, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Inputs bigger than this run directly instead. Every step QStash delivers carries the job's
 * input, and the Free plan caps a message at 1 MB (Pay as you go: 10 MB).
 */
export const queueMaxBytes = () => intEnv(process.env.AI_QUEUE_MAX_BYTES, 600_000);
/** how many Gemini calls may run at once across all jobs; the rest wait in QStash */
const parallelism = () => intEnv(process.env.AI_QUEUE_PARALLELISM, 8);

/** set when the ai_jobs table is missing (schema.sql not run again yet): run directly until restart */
let noJobsTable = false;

/** the queue runs only with a database, a Gemini key and QStash (signing keys included, or the local dev server) */
export function queueReady(): boolean {
  if (noJobsTable || /^(0|off|false|no)$/i.test((process.env.AI_QUEUE ?? "").trim())) return false;
  if (!ENV.databaseUrl || !process.env.GEMINI_API_KEY) return false;
  if (flag(process.env.QSTASH_DEV)) return true;
  return !!(process.env.QSTASH_TOKEN && process.env.QSTASH_CURRENT_SIGNING_KEY && process.env.QSTASH_NEXT_SIGNING_KEY);
}

let client: Client | null = null;
const qstash = () =>
  (client ??= new Client({ token: process.env.QSTASH_TOKEN ?? "", ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}) }));
const runId = (jobId: string) => `wfr_${jobId}`;

/* ---------------------------------------------------------------- the job table */

type JobRow = { id: string; user_id: string | null; kind: string; status: JobView["status"]; result: unknown; error: string | null; error_status: number | null };

export async function getJob(id: string): Promise<(JobView & { userId: string | null }) | null> {
  if (!/^job_[A-Za-z0-9_-]{16,40}$/.test(id)) return null;
  const [r] = await sql<JobRow[]>`select id, user_id, kind, status, result, error, error_status from ai_jobs where id = ${id}`;
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    userId: r.user_id,
    ...(r.status === "done" ? { result: r.result } : {}),
    ...(r.status === "failed" ? { error: r.error ?? "งาน AI ไม่สำเร็จ", errorStatus: r.error_status ?? 502 } : {}),
  };
}

async function setRunning(id: string) {
  await sql`update ai_jobs set status = 'running', updated_at = now() where id = ${id} and status = 'queued'`;
}

/** the first outcome wins: a job that is already done or failed stays that way */
async function finish(id: string, out: { result: unknown } | { error: string; status: number }): Promise<boolean> {
  const rows =
    "result" in out
      ? await sql`update ai_jobs set status = 'done', result = ${sql.json(out.result as never)}, updated_at = now()
                  where id = ${id} and status in ('queued', 'running') returning id`
      : await sql`update ai_jobs set status = 'failed', error = ${out.error.slice(0, 500)}, error_status = ${out.status}, updated_at = now()
                  where id = ${id} and status in ('queued', 'running') returning id`;
  return rows.length > 0;
}

/* ---------------------------------------------------------------- submit / cancel */

/** saves the job and hands it to QStash; returns the id the browser polls */
export async function enqueue(kind: JobKind, body: Record<string, unknown>, userId: string | null, editRunId?: string): Promise<string> {
  const jobId = `job_${randomBytes(18).toString("base64url")}`;
  try {
    await sql`insert into ai_jobs (id, user_id, kind) values (${jobId}, ${userId}, ${kind})`;
  } catch (e) {
    // 503 makes the browser run the stage directly instead
    if ((e as { code?: string }).code === "42P01") {
      noJobsTable = true;
      console.error("[queue] table ai_jobs is missing: run supabase/schema.sql. AI stages run directly until then.");
    } else console.error("[queue] could not save the job:", e instanceof Error ? e.message : e);
    throw new AIError("คิวงาน AI ใช้ไม่ได้ชั่วคราว", 503);
  }
  // housekeeping: the browser stops polling long before a day is up
  void sql`delete from ai_jobs where created_at < now() - interval '1 day'`.catch(() => undefined);
  try {
    await qstash().trigger({
      url: ENV.publicUrl + QUEUE_PATH,
      workflowRunId: jobId,
      body: { jobId, kind, body, userId, runId: editRunId ?? null } satisfies JobPayload,
      // deliveries to our endpoint that fail (500, timeout) are retried; then failureFunction runs
      retries: 3,
      label: kind,
      // prompts can carry the creator's memory: keep them out of the Upstash console
      redact: { body: true, header: ["x-goog-api-key"] },
    });
  } catch (e) {
    console.error("[queue] trigger failed:", e instanceof Error ? e.message : e);
    await finish(jobId, { error: "ส่งงานเข้าคิวไม่สำเร็จ", status: 503 });
    throw new AIError("ส่งงานเข้าคิวไม่สำเร็จ ลองใหม่อีกครั้ง", 503);
  }
  return jobId;
}

/** stops a job the browser no longer waits for (so it stops spending Gemini tokens) */
export async function cancelJob(id: string) {
  await finish(id, { error: "ยกเลิกแล้ว", status: 499 });
  await qstash()
    .cancel(runId(id))
    .catch(() => undefined); // already finished
}

/**
 * Awaits a step (context.run / call / sleep). Upstash's own signals pass through; anything else
 * the step raised becomes a StepFailure, which the workflow hands back to QStash to retry.
 */
async function step<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (isWorkflowSignal(e)) throw e;
    throw new StepFailure(e);
  }
}

/* ---------------------------------------------------------------- Gemini through context.call */

type RawStep = { type?: string; content?: { type?: string; text?: string }[] };
type RawInteraction = { status?: string; continuation_token?: string; steps?: RawStep[]; error?: { message?: string }; usage?: unknown };
type Attempt = { ok: true; text: string; usage: unknown } | { ok: false; status: number; message: string };

const errorText = (body: unknown) => {
  if (body && typeof body === "object") {
    const e = (body as { error?: { message?: string } | string }).error;
    if (typeof e === "string") return e;
    if (e?.message) return e.message;
  }
  return typeof body === "string" ? body.slice(0, 300) : "";
};

/**
 * One Interactions request made by QStash. Follows `requires_continuation` the way the SDK
 * does: same request plus the token, later hops' steps appended without their user_input.
 */
async function interact(context: WorkflowContext<JobPayload>, name: string, params: object, key: string): Promise<Attempt> {
  const steps: RawStep[] = [];
  let token: string | undefined;
  for (let hop = 0; hop < 4; hop++) {
    const res = await step(context.call<RawInteraction | string>(hop ? `${name}-more${hop}` : name, {
      url: INTERACTIONS_URL,
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(token ? { ...params, continuation_token: token } : params),
      timeout: "10m",
      flowControl: { key: "edity-gemini", parallelism: parallelism() },
    }));
    if (res.status < 200 || res.status >= 300) return { ok: false, status: res.status, message: errorText(res.body) };
    const it: RawInteraction = res.body && typeof res.body === "object" ? res.body : {};
    let hopSteps = it.steps ?? [];
    if (hop > 0) {
      const first = hopSteps.findIndex((s) => s.type !== "user_input");
      hopSteps = first < 0 ? [] : hopSteps.slice(first);
    }
    steps.push(...hopSteps);
    if (it.status === "requires_continuation" && it.continuation_token && it.continuation_token !== token) {
      token = it.continuation_token;
      continue;
    }
    if (it.status !== "completed") return { ok: false, status: 502, message: `จบด้วยสถานะ ${it.status ?? "ไม่ทราบ"}` };
    // the last hop's usage: a continuation reports the interaction's running totals
    return { ok: true, text: outputText({ steps }), usage: it.usage };
  }
  return { ok: false, status: 502, message: "คำตอบยาวเกินกำหนด" };
}

const busy = (a: { status: number; message: string }) =>
  a.status === 429 || a.status === 503 || a.status === 408 || a.status === 504 || /high demand|overloaded|RESOURCE_EXHAUSTED|UNAVAILABLE/i.test(a.message);

/**
 * `runJson` for workflows. Same fallbacks: a busy model hands over to the next one, a failure
 * with tools retries without them, a bad answer is asked again. Waiting is free here, so when
 * every model is busy it pauses (a QStash sleep, no function running) and tries the chain again.
 */
function geminiRunner(context: WorkflowContext<JobPayload>, meter: Meter): StageDeps["run"] {
  let n = 0;
  return async <T>(call: JsonCall) => {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
    const id = `${call.stage}-${++n}`;
    const chain = modelChain(call.stage);
    let last: { status: number; message: string } = { status: 503, message: "" };
    for (let round = 0; round < 3; round++) {
      if (round > 0) {
        if (!busy(last)) break;
        await step(context.sleep(`${id}-pause${round}`, round === 1 ? 20 : 60));
      }
      for (const model of chain) {
        let tools = call.tools;
        for (let attempt = 0; attempt < 3; attempt++) {
          const a = await interact(context, `${id}-r${round}-${model}-${attempt}`, interactionParams(call, model, tools), key);
          if (a.ok) {
            try {
              const data = parseJson<T>(a.text);
              // every replay of the workflow walks the same steps, so by the last one the meter
              // holds each answer exactly once
              meter.add(model, a.usage);
              return { data, model };
            } catch {
              last = { status: 502, message: `Gemini (${call.stage}) ตอบ JSON ไม่ถูกต้อง` };
              continue;
            }
          }
          last = a;
          if (busy(a)) break; // next model
          if (tools?.length && a.status === 400) {
            tools = undefined;
            continue;
          }
          if (a.status >= 500) continue; // transient or an unfinished answer: same model again
          // the request itself is wrong (bad key, bad input): another model won't help
          throw new AIError(`Gemini (${call.stage}) ไม่รับคำขอนี้ (HTTP ${a.status}) ${a.message}`.trim(), a.status === 403 ? 503 : 502);
        }
      }
    }
    if (busy(last)) throw new AIError("ตอนนี้ Gemini มีคนใช้หนาแน่นชั่วคราว ลองใหม่อีกครั้งในอีกสักครู่นะครับ", 503);
    throw new AIError(last.message || `Gemini (${call.stage}) ไม่ตอบ`, 502);
  };
}

/* ---------------------------------------------------------------- the workflow endpoint */

/** errors that are the job's outcome (shown to the user) rather than a reason for QStash to retry */
const isOutcome = (e: unknown): e is AIError | HttpError => e instanceof AIError || e instanceof HttpError;

export const workflow = serve<JobPayload>(
  async (context) => {
    const p = context.requestPayload;
    await context.run("start", () => setRunning(p.jobId));

    let personalCalls = 0;
    const meter = new Meter();
    const deps: StageDeps = {
      run: geminiRunner(context, meter),
      personal: (body) => step(context.run(`personal-${++personalCalls}`, () => personalFor(p.userId, body))),
      canRepair: () => true,
    };

    let result: unknown;
    try {
      if (p.kind === "upload") {
        // streams the staged clip into Gemini (this part does run in the function: it moves bytes).
        // A step must not throw its outcome: the step would stay unrecorded and the next replay
        // would meet a different step. So the outcome comes back as a value; other errors still
        // throw and QStash retries the step.
        type Handoff = { file: { name: string; uri: string; mimeType: string; state: string } } | { error: string; status: number };
        const out = await step(context.run("handoff", async (): Promise<Handoff> => {
          try {
            const f = await handoffStagedClip(p.body as { blobUrl?: string; name?: string; mimeType?: string });
            return { file: { name: f.name, uri: f.uri, mimeType: f.mimeType, state: f.state } };
          } catch (e) {
            if (isOutcome(e)) return { error: e.message, status: e.status };
            throw e;
          }
        }));
        if ("error" in out) throw new AIError(out.error ?? "ส่งคลิปให้ Gemini ไม่สำเร็จ", out.status ?? 502);
        result = out.file;
      } else if (isStageName(p.kind)) {
        result = await runStage(p.kind, p.body, deps);
      } else {
        throw new AIError("ไม่รู้จักงานนี้", 400);
      }
    } catch (e) {
      // a step failed: the SDK answers 500 and QStash retries the delivery
      if (e instanceof StepFailure) throw e.original;
      if (isWorkflowSignal(e)) throw e;
      // anything else came from the stage code, which would fail the same way on every retry
      const out = isOutcome(e) ? { error: e.message, status: e.status } : { error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง", status: 500 };
      await context.run("failed", async () => {
        if (!isOutcome(e)) console.error(`[queue] ${p.kind} failed:`, e);
        await finish(p.jobId, out);
      });
      return;
    }
    await context.run("done", async () => {
      // a cancelled job (the browser gave up) is not charged; `ref` keeps a retried step from charging twice
      const won = await finish(p.jobId, { result });
      if (won && p.userId && p.kind !== "upload") await charge(p.userId, { kind: p.kind, meter, runId: p.runId, ref: `job:${p.jobId}` });
    });
  },
  {
    url: ENV.publicUrl + QUEUE_PATH,
    // on Node, Hono's c.env holds the request objects, not the environment
    env: process.env,
    disableTelemetry: true,
    // QStash gave up on a step (endpoint kept failing): tell the browser instead of leaving it polling
    failureFunction: async ({ context, failStatus }) => {
      const jobId = (context.requestPayload as JobPayload | undefined)?.jobId;
      if (jobId) await finish(jobId, { error: "งาน AI ล้มเหลวหลังลองหลายครั้ง ลองใหม่อีกครั้ง", status: failStatus >= 400 ? 502 : 500 });
    },
  },
);

export { isStageName };

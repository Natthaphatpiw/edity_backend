/**
 * An AI call that is made inside one request, done once and charged once.
 *
 * When the app names the step (see `placeOf` in ai/jobs.ts) the call becomes a job: asked for again, also
 * after the app was closed, it answers what is there instead of running and charging again. Without a step,
 * or before the migration has run, it is a plain call.
 */
import type { Context } from "hono";
import { requireUser, type Env } from "../lib/auth";
import { HttpError } from "../lib/http";
import { AIError } from "./gemini";
import { claim, finish, getJob, jobOfStep, resumable, type JobPlace } from "./jobs";
import { cancelJob } from "./queue";

/** what the call came to, and how it is paid for (`ref` ties the charge to the job) */
export interface Outcome {
  result: object;
  charge: (ref: { ref?: string }) => Promise<void>;
}

/**
 * `ready` checks the request (credits, input) and hands back the work. It is asked only when there is no
 * answer yet, so what was paid for opens with no credits left too. Throws what went wrong.
 */
export async function once(c: Context<Env>, kind: string, place: JobPlace, ready: () => Promise<() => Promise<Outcome>>): Promise<Response> {
  const user = requireUser(c);
  const known = await jobOfStep(kind, user.id, place);
  // the app gave up on the queue and runs it here: the queued one must not run as well
  if (known?.status === "queued") await cancelJob(known.id);
  else if (known) return answerOf(c, known.id);
  const work = await ready();
  let jobId: string | undefined;
  if (place.runId && place.step && (await resumable())) {
    const job = await claim(kind, user.id, place, { direct: true });
    if (!job.fresh) return answerOf(c, job.id);
    jobId = job.id;
  }
  try {
    const { result, charge } = await work();
    // one that was given up on meanwhile is not charged
    if (!jobId || (await finish(jobId, { result }))) await charge(jobId ? { ref: `job:${jobId}` } : {});
    return c.json(result);
  } catch (e) {
    if (jobId) {
      const told = e instanceof AIError || e instanceof HttpError;
      await finish(jobId, told ? { error: e.message, status: e.status } : { error: "เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง", status: 500 }).catch(() => undefined);
    }
    throw e;
  }
}

/** what a step that was asked for before has to say: its result, or 409 with the job to wait for */
async function answerOf(c: Context<Env>, id: string) {
  const job = await getJob(id);
  if (!job) throw new HttpError(410, "ผลงานนี้หมดอายุแล้ว", "expired");
  if (job.status === "done") return c.json(job.result as object);
  if (job.status === "failed") throw new AIError(job.error ?? "งาน AI ไม่สำเร็จ", job.errorStatus ?? 502);
  return c.json({ error: "ขั้นนี้กำลังทำอยู่แล้ว", code: "running", id }, 409);
}

/**
 * The ai_jobs table: every AI stage an app may have to find again.
 *
 * The apps drive an edit stage by stage and can be closed at any moment. What a stage answered was paid
 * for, so it stays here for JOB_KEEP_DAYS, and an app that comes back asks for it again in two ways:
 * - GET /v1/ai/jobs lists the user's own jobs (by edit or by project)
 * - the same step of the same edit, asked for again, is the same job: `claim` hands back the one that is
 *   running or done, and nothing is run or charged a second time. A failed one cost nothing and is run anew.
 *
 * Seven days: long enough to come back to a clip after a weekend or a trip, and past the 48 hours Gemini
 * keeps the footage, after which the missing stages need a new upload anyway. A result is some 10 to 100 KB;
 * a drawn picture is 1 to 2 MB, so its file goes to the store (`ai-made/<user>/`) and the row keeps where it is.
 */
import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import { sql } from "../db/sql";
import { blobPath, blobPathname, blobReady, deleteBlob, putPrivateFile, readBlob } from "../lib/blob";
import { runOf } from "../lib/credits";
import { HttpError } from "../lib/http";
import type { AIJob, AIJobList } from "../shared/api/types";

export const JOB_KEEP_DAYS = 7;
/** a clip handed to Gemini is usable for 48 hours; an older hand-off is done again (it costs nothing) */
const UPLOAD_KEEP_HOURS = 46;
const keepHours = (kind: string) => (kind === "upload" ? UPLOAD_KEEP_HOURS : JOB_KEEP_DAYS * 24);
/** a direct call ends with its request (300 s on Vercel); one still "running" after this was cut off */
const DIRECT_LOST_MINUTES = 10;
/** the apps stop waiting after 20 minutes; a queued job this old will not be delivered any more */
const QUEUE_LOST_MINUTES = 60;

export type JobStatus = AIJob["status"];
export type JobView = { id: string; kind: string; status: JobStatus; result?: unknown; error?: string; errorStatus?: number; createdAt: string };
/** which part of which edit a job is. Without `runId` and `step` it cannot be found again by step */
export type JobPlace = { runId?: string; step?: string; projectId?: string };

const STEP = /^[\w.:@/-]{1,160}$/;
const PROJECT = /^[\w-]{1,80}$/;
/** what an app sent as a place in an edit; anything odd is left out */
export const placeOf = (runId: string | undefined, step: unknown, projectId: unknown): JobPlace => ({
  runId,
  step: runId && typeof step === "string" && STEP.test(step) ? step : undefined,
  projectId: typeof projectId === "string" && PROJECT.test(projectId) ? projectId : undefined,
});

/** the step this request is for, as an app names it in its headers (or in the body of POST /jobs) */
export const stepOf = (c: Context, step: unknown = c.req.header("x-edity-step"), project: unknown = c.req.header("x-edity-project")) => placeOf(runOf(c), step, project);

/* ---------------- before the migration has run ---------------- */

let found: Promise<boolean> | null = null;
/** whether ai_jobs has the columns of 2026-12-18-ai-job-resume.sql; asked again every minute until it does */
export function resumable(): Promise<boolean> {
  found ??= sql`select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'ai_jobs' and column_name in ('run_id', 'step', 'project_id', 'direct')`.then(
    ([r]) => {
      if (Number(r?.n) === 4) return true;
      setTimeout(() => (found = null), 60_000).unref?.();
      return false;
    },
    () => {
      found = null;
      return false;
    },
  );
  return found;
}

/* ---------------- one job ---------------- */

const iso = (v: unknown) => new Date(v as string).toISOString();

type JobRow = { id: string; user_id: string | null; kind: string; status: JobStatus; result: unknown; error: string | null; error_status: number | null; created_at: string };

export async function getJob(id: string): Promise<(JobView & { userId: string | null }) | null> {
  if (!/^job_[A-Za-z0-9_-]{16,40}$/.test(id)) return null;
  const read = () => sql<JobRow[]>`
    select id, user_id, kind, status, result, error, error_status, created_at from ai_jobs
    where id = ${id} and created_at > now() - make_interval(days => ${JOB_KEEP_DAYS})`;
  let [r] = await read();
  if (r?.user_id && (r.status === "queued" || r.status === "running") && (await giveUpLost(r.user_id))) [r] = await read();
  if (!r) return null;
  const result = r.status === "done" ? await unpacked(r.result) : undefined;
  if (r.status === "done" && !result) return null;
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    userId: r.user_id,
    createdAt: iso(r.created_at),
    ...(result ? { result } : {}),
    ...(r.status === "failed" ? { error: r.error ?? "งาน AI ไม่สำเร็จ", errorStatus: r.error_status ?? 502 } : {}),
  };
}

export async function setRunning(id: string) {
  await sql`update ai_jobs set status = 'running', updated_at = now() where id = ${id} and status = 'queued'`;
}

/** the first outcome wins: a job that is already done or failed stays that way */
export async function finish(id: string, out: { result: unknown } | { error: string; status: number }): Promise<boolean> {
  if ("result" in out) {
    const result = await packed(id, out.result);
    const won = await sql`update ai_jobs set status = 'done', result = ${sql.json(result as never)}, updated_at = now()
                          where id = ${id} and status in ('queued', 'running') returning id`;
    if (!won.length) await dropPictures([{ file: pictureIn(result)?.file }]);
    return won.length > 0;
  }
  const rows = await sql`update ai_jobs set status = 'failed', error = ${out.error.slice(0, 500)}, error_status = ${out.status}, updated_at = now()
                  where id = ${id} and status in ('queued', 'running') returning id`;
  return rows.length > 0;
}

/* ---------------- pictures ---------------- */

type Picture = { data?: string; mimeType?: string; file?: string };
const pictureIn = (result: unknown) => (result as { image?: Picture } | null)?.image;
const PICTURES = "ai-made";

/** a drawn picture goes to the file store; everything else, or when the store does not take it, stays in the row as it is */
async function packed(id: string, result: unknown): Promise<unknown> {
  const image = pictureIn(result);
  if (!image?.data || !blobReady()) return result;
  const { data, ...rest } = image;
  const [job] = await sql`select user_id from ai_jobs where id = ${id}`;
  if (!job?.user_id) return result;
  try {
    const type = image.mimeType ?? "image/png";
    const file = await putPrivateFile(`${PICTURES}/${job.user_id}/${id}.${type.split("/")[1] ?? "png"}`, Buffer.from(data, "base64"), type);
    return { ...(result as object), image: { ...rest, file } };
  } catch (e) {
    console.warn("[jobs] the picture stays in the table:", e instanceof Error ? e.message : e);
    return result;
  }
}

/** the result as it was answered the first time; null when its picture is not there any more */
async function unpacked(result: unknown): Promise<unknown> {
  const image = pictureIn(result);
  if (!image?.file) return result;
  const { file, ...rest } = image;
  const p = blobPathname(file);
  const r = p && blobReady() ? await readBlob(p) : null;
  if (!r || r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, "เปิดภาพที่เก็บไว้ไม่สำเร็จ ลองใหม่อีกครั้ง");
  return { ...(result as object), image: { ...rest, data: Buffer.from(await r.arrayBuffer()).toString("base64") } };
}

/** removes the files of rows that are gone (`file` = result.image.file) */
async function dropPictures(rows: Iterable<{ file?: unknown }>) {
  for (const { file } of rows) if (typeof file === "string") await deleteBlob(file, blobPath(PICTURES));
}

/** ends the user's jobs that nothing will ever finish, so nobody waits for them. A late answer is not charged */
async function giveUpLost(userId: string): Promise<boolean> {
  if (!(await resumable())) return false;
  const rows = await sql`
    update ai_jobs set status = 'failed', error = 'งาน AI ใช้เวลานานผิดปกติ ลองใหม่อีกครั้ง', error_status = 504, updated_at = now()
    where user_id = ${userId} and status in ('queued', 'running')
      and updated_at < now() - make_interval(mins => case when direct then ${DIRECT_LOST_MINUTES}::int else ${QUEUE_LOST_MINUTES}::int end)
    returning id`;
  return rows.length > 0;
}

/* ---------------- starting one ---------------- */

/** the live job of this step of this edit, if there is one */
export async function jobOfStep(kind: string, userId: string, place: JobPlace): Promise<{ id: string; status: JobStatus } | null> {
  if (!place.runId || !place.step || !(await resumable())) return null;
  await giveUpLost(userId);
  const [r] = await sql<{ id: string; status: JobStatus }[]>`
    select id, status from ai_jobs
    where user_id = ${userId} and run_id = ${place.runId} and kind = ${kind} and step = ${place.step} and status <> 'failed'
      and created_at > now() - make_interval(hours => ${keepHours(kind)})`;
  return r ?? null;
}

/**
 * Writes a new job, or finds the one that already does this step (`fresh: false`). Two requests for the
 * same step at the same moment get the same job.
 */
export async function claim(kind: string, userId: string | null, place: JobPlace, o: { direct?: boolean } = {}): Promise<{ id: string; status: JobStatus; fresh: boolean }> {
  const id = `job_${randomBytes(18).toString("base64url")}`;
  const status: JobStatus = o.direct ? "running" : "queued";
  if (!(await resumable())) {
    await sql`insert into ai_jobs (id, user_id, kind, status) values (${id}, ${userId}, ${kind}, ${status})`;
    return { id, status, fresh: true };
  }
  const step = userId && place.runId ? place.step : undefined;
  if (step) {
    // a kept result that has run out is not found any more, and must not hold the step either
    await dropPictures(
      await sql`delete from ai_jobs where user_id = ${userId} and run_id = ${place.runId!} and kind = ${kind} and step = ${step}
                and created_at <= now() - make_interval(hours => ${keepHours(kind)}) returning result->'image'->>'file' as file`,
    );
    for (let i = 0; i < 2; i++) {
      const old = await jobOfStep(kind, userId!, place);
      if (old) return { ...old, fresh: false };
      const rows = await sql`
        insert into ai_jobs (id, user_id, kind, status, run_id, step, project_id, direct)
        values (${id}, ${userId}, ${kind}, ${status}, ${place.runId!}, ${step}, ${place.projectId ?? null}, ${!!o.direct})
        on conflict do nothing returning id`;
      if (rows.length) return { id, status, fresh: true };
    }
  }
  await sql`
    insert into ai_jobs (id, user_id, kind, status, run_id, project_id, direct)
    values (${id}, ${userId}, ${kind}, ${status}, ${place.runId ?? null}, ${place.projectId ?? null}, ${!!o.direct})`;
  return { id, status, fresh: true };
}

/** removes what is past its time. Called when a job starts, and by the daily sweep */
export async function forgetOldJobs(): Promise<number> {
  const gone = await sql`delete from ai_jobs where created_at < now() - make_interval(days => ${JOB_KEEP_DAYS}) returning result->'image'->>'file' as file`;
  await dropPictures(gone);
  return gone.length;
}

/* ---------------- my jobs ---------------- */

/** the user's jobs, newest first, without the results themselves (they are large) */
export async function listJobs(userId: string, o: { runId?: string; projectId?: string; before?: string; limit?: number } = {}): Promise<AIJobList> {
  if (!(await resumable())) return { jobs: [], keepDays: JOB_KEEP_DAYS };
  await giveUpLost(userId);
  const limit = Math.max(1, Math.min(100, Math.round(o.limit ?? 50) || 50));
  // an id breaks ties, so jobs of the same moment are neither skipped nor repeated. `::text` first: as a
  // timestamp the driver would cut it to milliseconds, and skip the jobs of that millisecond
  const [at, last] = (o.before ?? "").split("~");
  const before = last && Number.isFinite(Date.parse(at)) ? sql`and (j.created_at, j.id) < (${at}::text::timestamptz, ${last})` : sql``;
  const rows = await sql`
    select j.id, j.kind, j.status, j.run_id, j.step, j.project_id, j.created_at, j.updated_at, j.error, j.error_status,
      to_char(j.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as exact,
      j.created_at + make_interval(days => ${JOB_KEEP_DAYS}) as expires_at, l.charged, l.free
    from ai_jobs j left join credit_ledger l on l.ref = 'job:' || j.id
    where j.user_id = ${userId} and j.created_at > now() - make_interval(days => ${JOB_KEEP_DAYS})
      ${o.runId ? sql`and j.run_id = ${o.runId}` : sql``}
      ${o.projectId ? sql`and j.project_id = ${o.projectId}` : sql``}
      ${before}
    order by j.created_at desc, j.id desc limit ${limit + 1}`;
  const page = rows.slice(0, limit);
  const end = page.at(-1);
  return {
    jobs: page.map((r): AIJob => ({
      id: String(r.id),
      kind: String(r.kind),
      status: r.status as JobStatus,
      ...(r.run_id ? { runId: String(r.run_id) } : {}),
      ...(r.step ? { step: String(r.step) } : {}),
      ...(r.project_id ? { projectId: String(r.project_id) } : {}),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
      expiresAt: iso(r.expires_at),
      ...(r.status === "done" ? { resultPath: `/v1/ai/jobs/${r.id}` } : {}),
      credits: r.charged ? -Number(r.charged) : 0,
      free: !!r.free,
      ...(r.status === "failed" ? { error: String(r.error ?? "งาน AI ไม่สำเร็จ"), errorStatus: Number(r.error_status ?? 502) } : {}),
    })),
    keepDays: JOB_KEEP_DAYS,
    ...(rows.length > limit && end ? { nextBefore: `${end.exact}~${end.id}` } : {}),
  };
}

/**
 * Plumbing for the AI eval: probing clips, handing them to Gemini, and running stages with a
 * disk cache so a rerun only pays for the stages whose prompt, schema, model or input changed.
 *
 * Nothing here touches the database or Vercel Blob: clips go straight to the Gemini Files API
 * (kept 48 hours there) and stages run in this process through `runStage`.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { STAGES, gemini, runJson, type JsonCall } from "../../src/ai/gemini";
import { runStage, type StageName } from "../../src/ai/stages";
import { textCostUsd } from "../../src/lib/pricing";

export const HERE = dirname(new URL(import.meta.url).pathname);
export const CACHE_DIR = resolve(process.env.EVAL_CACHE ?? join(HERE, ".cache"));
export const OUT_DIR = resolve(process.env.EVAL_OUT ?? join(HERE, "out"));
for (const d of [CACHE_DIR, OUT_DIR]) mkdirSync(d, { recursive: true });

const sha = (s: string) => createHash("sha1").update(s).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ mp4 / mov probe */

export interface Probe {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  bytes: number;
}

/** reads duration, picture size and whether there is sound from an MP4/MOV, without ffprobe */
export function probe(path: string): Probe {
  const fd = openSync(path, "r");
  const size = statSync(path).size;
  try {
    const head = Buffer.alloc(16);
    const atom = (pos: number) => {
      if (readSync(fd, head, 0, 16, pos) < 8) return null;
      let len = head.readUInt32BE(0);
      let hdr = 8;
      if (len === 1) {
        len = Number(head.readBigUInt64BE(8));
        hdr = 16;
      } else if (len === 0) len = size - pos;
      return { type: head.toString("latin1", 4, 8), len, hdr };
    };
    let moov: Buffer | null = null;
    for (let pos = 0; pos < size; ) {
      const a = atom(pos);
      if (!a || a.len < 8) break;
      if (a.type === "moov") {
        moov = Buffer.alloc(a.len - a.hdr);
        readSync(fd, moov, 0, moov.length, pos + a.hdr);
        break;
      }
      pos += a.len;
    }
    if (!moov) throw new Error(`no moov atom in ${path}`);
    const out: Probe = { duration: 0, width: 0, height: 0, hasAudio: false, bytes: size };
    const walk = (buf: Buffer, depth: number, ctx: { handler?: string; w?: number; h?: number }) => {
      for (let p = 0; p + 8 <= buf.length; ) {
        const len = buf.readUInt32BE(p);
        const type = buf.toString("latin1", p + 4, p + 8);
        if (len < 8 || p + len > buf.length) break;
        const body = buf.subarray(p + 8, p + len);
        if (type === "mvhd") {
          const v1 = body[0] === 1;
          const scale = body.readUInt32BE(v1 ? 20 : 12);
          const dur = v1 ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
          out.duration = scale ? dur / scale : 0;
        } else if (type === "tkhd") {
          ctx.w = body.readUInt32BE(body.length - 8) / 65536;
          ctx.h = body.readUInt32BE(body.length - 4) / 65536;
        } else if (type === "hdlr") {
          ctx.handler = body.toString("latin1", 8, 12);
        } else if (type === "trak") {
          const t: typeof ctx = {};
          walk(body, depth + 1, t);
          if (t.handler === "vide" && t.w && t.h && !out.width) {
            out.width = Math.round(t.w);
            out.height = Math.round(t.h);
          }
          if (t.handler === "soun") out.hasAudio = true;
        } else if (type === "mdia" || (depth === 0 && type === "moov")) {
          walk(body, depth + 1, ctx);
        }
        p += len;
      }
    };
    walk(moov, 0, {});
    return out;
  } finally {
    closeSync(fd);
  }
}

/* ------------------------------------------------------------------ Gemini files */

export type GemFile = { uri: string; mimeType: string; name: string; key: string };
const FILES_JSON = join(CACHE_DIR, "files.json");
const uriKeys = new Map<string, string>();

const mimeOf = (path: string) =>
  /\.mov$/i.test(path) ? "video/quicktime" : /\.webm$/i.test(path) ? "video/webm" : /\.png$/i.test(path) ? "image/png" : /\.jpe?g$/i.test(path) ? "image/jpeg" : /\.webp$/i.test(path) ? "image/webp" : "video/mp4";

/** uploads a clip to the Gemini Files API once (reused for 46 h) and waits until it can be watched */
export async function upload(path: string): Promise<GemFile> {
  const st = statSync(path);
  const key = sha(`${basename(path)}|${st.size}|${st.mtimeMs}`).slice(0, 16);
  const known = existsSync(FILES_JSON) ? (JSON.parse(readFileSync(FILES_JSON, "utf8")) as Record<string, GemFile & { at: number }>) : {};
  const hit = known[key];
  if (hit && Date.now() - hit.at < 46 * 3600_000) {
    uriKeys.set(hit.uri, key);
    return hit;
  }
  const client = gemini();
  if (!client) throw new Error("GEMINI_API_KEY is not set");
  const mimeType = mimeOf(path);
  let f = await client.files.upload({ file: path, config: { mimeType, displayName: `eval-${basename(path)}`.slice(0, 120) } });
  for (let i = 0; f.state === "PROCESSING" && i < 80; i++) {
    await sleep(2500);
    f = await client.files.get({ name: f.name! });
  }
  if (f.state !== "ACTIVE") throw new Error(`Gemini could not process ${path} (${f.state})`);
  const file = { uri: f.uri!, mimeType: f.mimeType ?? mimeType, name: f.name!, key };
  known[key] = { ...file, at: Date.now() };
  writeFileSync(FILES_JSON, JSON.stringify(known, null, 1));
  uriKeys.set(file.uri, key);
  return file;
}

/* ------------------------------------------------------------------ stages, metered and cached */

export interface CallRecord {
  stage: string;
  model: string;
  ms: number;
  input: number;
  cached: number;
  output: number;
  thought: number;
  usd: number;
  fromCache: boolean;
}

type Usage = { total_input_tokens?: number; total_cached_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number; total_tool_use_tokens?: number };

export interface RunOptions {
  /** stages to call again even when a cached answer exists */
  fresh?: Set<string>;
  /** separates repeats of the same input (run-to-run agreement) */
  repeat?: number;
  /** never call the model: fail when the answer is not cached */
  offline?: boolean;
}

let liveCalls = 0;
export const liveCallCount = () => liveCalls;

/**
 * Runs one stage like the API would, but answers from disk when this exact call (stage settings,
 * system prompt, input, schema) was made before. Returns the stage's response and what each
 * model call cost.
 */
export async function stage<T>(name: StageName, body: Record<string, unknown>, o: RunOptions = {}): Promise<{ result: T; calls: CallRecord[] }> {
  const calls: CallRecord[] = [];
  const result = (await runStage(name, body, {
    run: async <D>(call: JsonCall) => {
      const cfg = STAGES[call.stage];
      // Gemini file URIs change with every upload: key on the local file instead
      const stable = JSON.stringify(call.input).replace(/https:\/\/generativelanguage\.googleapis\.com\/[^"]+/g, (u) => `file:${uriKeys.get(u) ?? u}`);
      const key = sha(JSON.stringify([call.stage, cfg.model, cfg.thinking, call.system, stable, call.schema, call.tools ?? null, o.repeat ?? 0]));
      const file = join(CACHE_DIR, `${call.stage}-${key.slice(0, 20)}.json`);
      if (existsSync(file) && !o.fresh?.has(call.stage) && !o.fresh?.has(name)) {
        const c = JSON.parse(readFileSync(file, "utf8")) as { data: D; record: CallRecord };
        calls.push({ ...c.record, fromCache: true });
        return { data: c.data, model: c.record.model };
      }
      if (o.offline) throw new Error(`offline: no cached answer for ${call.stage}`);
      const t0 = Date.now();
      liveCalls++;
      const r = await runJson<D>(call);
      const u = (r.usage ?? {}) as Usage;
      const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);
      const input = n(u.total_input_tokens) + n(u.total_tool_use_tokens);
      const cached = Math.min(n(u.total_cached_tokens), n(u.total_input_tokens));
      const record: CallRecord = {
        stage: call.stage,
        model: r.model,
        ms: Date.now() - t0,
        input,
        cached,
        output: n(u.total_output_tokens),
        thought: n(u.total_thought_tokens),
        usd: textCostUsd({ model: r.model, input, cached, output: n(u.total_output_tokens) + n(u.total_thought_tokens) }),
        fromCache: false,
      };
      writeFileSync(file, JSON.stringify({ data: r.data, record }, null, 1));
      calls.push(record);
      return { data: r.data, model: r.model };
    },
    // the eval runs without an account: the style reference comes from the body, no creator memory
    personal: async (b) => ({ styleReference: b.styleReference || undefined, creatorMemory: undefined }),
    canRepair: () => true,
  })) as T;
  return { result, calls };
}

/* ------------------------------------------------------------------ small helpers */

export const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
export const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
/** numbers rounded to 2 places, like the browser does before it sends an understanding to the planner */
export const compact = <T>(x: T): T => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)));
export const sumCalls = (calls: CallRecord[]) => ({
  calls: calls.length,
  ms: calls.reduce((s, c) => s + c.ms, 0),
  input: calls.reduce((s, c) => s + c.input, 0),
  cached: calls.reduce((s, c) => s + c.cached, 0),
  output: calls.reduce((s, c) => s + c.output + c.thought, 0),
  usd: round(calls.reduce((s, c) => s + c.usd, 0), 4),
});

/**
 * Gemini access through the Interactions API (@google/genai).
 * Reads GEMINI_API_KEY and the per-stage model env vars at import time (call loadEnv() first).
 */
import { GoogleGenAI, type Interactions } from "@google/genai";

type Thinking = "low" | "medium" | "high" | "xhigh";

/** Reads a model id from env; tolerates empty values and inline `# comments`. */
const envModel = (...keys: string[]) => {
  for (const k of keys) {
    const v = process.env[k]?.split("#")[0].trim();
    if (v) return v;
  }
  return "gemini-4-neon";
};

/** budgetMs = wall-clock limit for the whole stage incl. fallbacks; keep it under the route's maxDuration. */
export const STAGES = {
  refine: { model: envModel("GEMINI_MODEL_REFINE", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 105_000 },
  analyze: { model: envModel("GEMINI_MODEL_ANALYZE", "GEMINI_MODEL"), thinking: "medium" as Thinking, budgetMs: 270_000 },
  // LLM2 assessment + LLM_tool (question designer + preference synthesizer) — fast interactive Q&A
  assess: { model: envModel("GEMINI_MODEL_CLARIFY", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 90_000 },
  clarify: { model: envModel("GEMINI_MODEL_CLARIFY", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 90_000 },
  synthesize: { model: envModel("GEMINI_MODEL_CLARIFY", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 90_000 },
  plan: { model: envModel("GEMINI_MODEL_PLAN", "GEMINI_MODEL"), thinking: "medium" as Thinking, budgetMs: 270_000 },
  review: { model: envModel("GEMINI_MODEL_REVIEW", "GEMINI_MODEL"), thinking: "medium" as Thinking, budgetMs: 270_000 },
  // chat follow-ups ("make this text smaller") — must feel instant
  revise: { model: envModel("GEMINI_MODEL_REVISE", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 105_000 },
  // creator's own edited clip → StyleDNA (watches the whole reference once)
  style: { model: envModel("GEMINI_MODEL_STYLE", "GEMINI_MODEL_ANALYZE", "GEMINI_MODEL"), thinking: "medium" as Thinking, budgetMs: 200_000 },
  // prompt → template skeleton (no footage)
  template: { model: envModel("GEMINI_MODEL_TEMPLATE", "GEMINI_MODEL_PLAN", "GEMINI_MODEL"), thinking: "medium" as Thinking, budgetMs: 150_000 },
  // the user's own pictures → what each one shows (one batched look at up to 6 pictures). The small
  // model reads them as well as the analyze model does at a sixth of the price (docs/AI.md), so it is
  // the default here even when GEMINI_MODEL names a larger one.
  pictures: { model: process.env.GEMINI_MODEL_PICTURES?.split("#")[0].trim() || "gemini-3.5-flash-lite", thinking: "low" as Thinking, budgetMs: 90_000 },
  // the user's own secondary overlay videos (B-roll / PiP) → what each clip shows + best span
  overlays: { model: process.env.GEMINI_MODEL_OVERLAYS?.split("#")[0].trim() || "gemini-3.5-flash-lite", thinking: "low" as Thinking, budgetMs: 120_000 },
  // employer's brief → the creators that fit it (reads profiles, no footage)
  match: { model: envModel("GEMINI_MODEL_MATCH", "GEMINI_MODEL_CLARIFY", "GEMINI_MODEL"), thinking: "low" as Thinking, budgetMs: 50_000 },
};
export type Stage = keyof typeof STAGES;

let client: GoogleGenAI | null = null;
export function gemini(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  client ??= new GoogleGenAI({ apiKey: key });
  return client;
}

export class AIError extends Error {
  constructor(
    message: string,
    public status = 500,
  ) {
    super(message);
  }
}

export function parseJson<T>(text: string): T {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  return JSON.parse(cleaned) as T;
}

/** Models tried in order when the stage model is busy (503/429/timeout). Comma-separated in env. */
const FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODEL?.split("#")[0].trim() || "gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
/** model -> timestamp until which we skip it after it was busy */
const cooldown = new Map<string, number>();
const COOLDOWN_MS = 3 * 60_000;

/** stage model first, then the fallbacks, without duplicates */
export const modelChain = (stage: Stage) => [STAGES[stage].model, ...FALLBACK_MODELS].filter((m, i, a) => m && a.indexOf(m) === i);

/** one Gemini call that must return JSON matching `schema` */
export type JsonCall = {
  stage: Stage;
  system: string;
  input: Interactions.CreateModelInteractionParamsNonStreaming["input"];
  schema: object;
  tools?: Interactions.Tool[];
};

/** request body of POST /v1/interactions, shared by the SDK path and the queued (REST) path */
export function interactionParams(call: JsonCall, model: string, tools: Interactions.Tool[] | undefined) {
  return {
    model,
    system_instruction: call.system,
    input: call.input,
    ...(tools?.length ? { tools } : {}),
    response_format: { type: "text" as const, mime_type: "application/json", schema: call.schema as Record<string, unknown> },
    generation_config: { max_output_tokens: 65536, thinking_level: STAGES[call.stage].thinking },
    store: false as const,
  };
}

type RawStep = { type?: string; content?: { type?: string; text?: string }[] };
/**
 * The answer text of a raw interaction: the last run of text parts in the trailing
 * model_output steps, skipping thoughts. Same rule as the SDK's `output_text`.
 */
export function outputText(interaction: { steps?: RawStep[] }): string {
  const steps = interaction.steps ?? [];
  const parts: string[] = [];
  let collecting = false;
  outer: for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.type === "user_input") break;
    if (step.type === "thought") continue;
    if (step.type !== "model_output") {
      if (collecting) break;
      continue;
    }
    const content = step.content ?? [];
    for (let j = content.length - 1; j >= 0; j--) {
      if (content[j].type === "text") {
        collecting = true;
        parts.push(content[j].text ?? "");
      } else if (collecting) break outer;
    }
  }
  return parts.reverse().join("");
}

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isOverload = (e: unknown) => /\b(503|429)\b|high demand|overloaded|RESOURCE_EXHAUSTED|UNAVAILABLE|try again later/i.test(msgOf(e));
const isTimeout = (e: unknown) => (e instanceof Error && /Timeout/i.test(e.name)) || /timed out|ContinuationInterrupted/i.test(msgOf(e));
const isTransient = (e: unknown) => /\b(500|502|504)\b|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(msgOf(e));
/** the provider refused the account itself (no prepaid balance left, billing off, key revoked): no model in the chain will answer */
const isAccountRefusal = (e: unknown) => !(e instanceof AIError) && /\b(401|402|403)\b|prepayment|billing|API key not valid|API_KEY_INVALID|PERMISSION_DENIED/i.test(msgOf(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ACCOUNT_REFUSED = "ระบบ AI ของ Edity ใช้งานไม่ได้ชั่วคราว ลองใหม่อีกครั้งภายหลัง ขั้นตอนที่ไม่สำเร็จไม่คิดเครดิต";

/**
 * For provider calls made outside `runJson` (the footage upload): an account refusal becomes the
 * same plain 503 the stages answer with, and the cause is logged. Any other error passes through.
 */
export function plainRefusal(e: unknown, where: string): unknown {
  if (!isAccountRefusal(e)) return e;
  console.error(`[ai:${where}] the provider refused this account (billing or key). Every AI call fails until that is fixed:`, msgOf(e).slice(0, 240));
  return new AIError(ACCOUNT_REFUSED, 503);
}

/**
 * Runs one stage and returns parsed JSON that matches `schema`.
 * - Busy model (503/429) or a call that runs past the stage budget → next model in the chain
 *   (the busy model is skipped for COOLDOWN_MS so later stages don't wait on it).
 * - `tools` (e.g. google_search) are optional; a non-API failure with tools retries without them.
 * - Transient errors / malformed JSON are retried on the same model.
 * - The provider refusing the account (billing, key) fails at once with a plain 503.
 */
export async function runJson<T>(opts: JsonCall): Promise<{ data: T; usage?: unknown; model: string }> {
  const ai = gemini();
  if (!ai) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);
  const { budgetMs } = STAGES[opts.stage];
  const deadline = Date.now() + budgetMs;
  const chain = modelChain(opts.stage);
  const ready = chain.filter((m) => (cooldown.get(m) ?? 0) < Date.now());
  const left = () => deadline - Date.now();

  const call = (model: string, tools: Interactions.Tool[] | undefined, perCallMs: number) =>
    ai.interactions.create(
      interactionParams(opts, model, tools),
      // SDK default = 4 retries honouring retry-after (~33s per 503). A 503 returns in <1s,
      // so fail fast and let this function pick the next model instead.
      { maxRetries: 0, timeout_ms: perCallMs },
    );

  let lastError: unknown = null;
  // round 0: models not cooling down; round 1 (after a short pause): every model again
  for (let round = 0; round < 2; round++) {
    if (round === 1) {
      if (!(isOverload(lastError) || isTimeout(lastError)) || left() < 15_000) break;
      await sleep(2500);
    }
    const list = round === 0 && ready.length ? ready : chain;
    for (let mi = 0; mi < list.length; mi++) {
      const model = list[mi];
      let tools = opts.tools;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (left() < 8_000) break;
        // the primary model gets most of the budget; a fallback gets whatever is left
        const perCallMs = mi === 0 && round === 0 ? Math.round(left() * 0.75) : left();
        const t0 = Date.now();
        try {
          const res = await call(model, tools, perCallMs);
          const u = res.usage;
          console.info(
            `[ai:${opts.stage}] ${model}${tools?.length ? "+tools" : ""} → ${res.status} in ${Date.now() - t0}ms · tokens in ${u?.total_input_tokens ?? "?"} (cached ${u?.total_cached_tokens ?? 0}) out ${u?.total_output_tokens ?? "?"} thought ${u?.total_thought_tokens ?? 0} tool ${u?.total_tool_use_tokens ?? 0}`,
          );
          if (res.status !== "completed") throw new AIError(`Gemini (${opts.stage}) จบด้วยสถานะ ${res.status}`, 502);
          try {
            return { data: parseJson<T>(res.output_text ?? ""), usage: res.usage, model };
          } catch {
            throw new AIError(`Gemini (${opts.stage}) ตอบ JSON ไม่ถูกต้อง`, 502);
          }
        } catch (e) {
          lastError = e;
          if (isAccountRefusal(e)) {
            // seen 2026-12-11: "402 Your prepayment credits are depleted". The creator can do nothing
            // about it and must not read the provider's billing message: say it plainly, log the cause.
            console.error(`[ai:${opts.stage}] ${model}: the provider refused this account (billing or key). Every AI call fails until that is fixed:`, msgOf(e).slice(0, 240));
            throw new AIError(ACCOUNT_REFUSED, 503);
          }
          if (isOverload(e) || isTimeout(e)) {
            cooldown.set(model, Date.now() + COOLDOWN_MS);
            console.warn(`[ai:${opts.stage}] ${model} busy after ${Date.now() - t0}ms → next model:`, msgOf(e).slice(0, 100));
            break;
          }
          if (tools?.length && !(e instanceof AIError)) {
            console.warn(`[ai:${opts.stage}] ${model} retry without tools:`, msgOf(e).slice(0, 160));
            tools = undefined;
            continue;
          }
          if (attempt < 2 && (isTransient(e) || e instanceof AIError)) {
            await sleep(1200 * (attempt + 1));
            continue;
          }
          throw e;
        }
      }
    }
  }
  if (isOverload(lastError) || isTimeout(lastError) || lastError === null) throw new AIError("ตอนนี้ Gemini มีคนใช้หนาแน่นชั่วคราว ลองใหม่อีกครั้งในอีกสักครู่นะครับ", 503);
  throw lastError instanceof Error ? lastError : new AIError(msgOf(lastError), 502);
}

export function errorResponse(e: unknown) {
  const status = e instanceof AIError ? e.status : 500;
  const message = e instanceof Error ? e.message : String(e);
  console.error("[ai]", message);
  return Response.json({ error: message }, { status });
}

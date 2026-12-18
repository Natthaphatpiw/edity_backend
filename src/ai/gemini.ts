/**
 * Multi-provider AI runner: Google Gemini (Interactions API via @google/genai) + OpenAI (Responses API).
 *
 * `runJson` walks `resolveStageChain(stage, tier, { durationSec, multimodal })`:
 * - Calls Gemini Interactions API when `target.provider === "gemini"`
 * - Calls OpenAI Responses API (`strict: true` JSON schema + `stripNulls`) when `target.provider === "openai"`
 * - Busy model (503/429/timeout) or single-provider billing refusal → skips to the next target (including
 *   cross-vendor failover between Gemini and OpenAI!)
 * - Returns `{ data, usage, model, provider }` so callers meter exact tokens per provider.
 */
import { GoogleGenAI, type Interactions } from "@google/genai";
import { DEFAULT_AI_TIER, type AITier } from "../shared/ai/contracts";
import {
  ALL_STAGES,
  STAGE_BUDGETS,
  primaryTarget,
  resolveStageChain,
  type ModelTarget,
  type Provider,
  type Stage,
  type Thinking,
} from "./models";
import {
  callOpenAIResponses,
  openaiErrorMessage,
  openaiOutputText,
  stripNulls,
  type OpenAIResponseBody,
} from "./openai";
import { geminiBase } from "./provider-url";

export type { ModelTarget, Provider, Stage, Thinking };

/** Backward-compatible stage map (reflects default tier primaries + budgets) */
export const STAGES = Object.fromEntries(
  ALL_STAGES.map((stage) => {
    const p = primaryTarget(stage, DEFAULT_AI_TIER);
    return [stage, { provider: p.provider, model: p.model, thinking: p.thinking, budgetMs: STAGE_BUDGETS[stage] }];
  }),
) as Record<Stage, { provider: Provider; model: string; thinking: Thinking; budgetMs: number }>;

let client: GoogleGenAI | null = null;
export function gemini(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  client ??= new GoogleGenAI({ apiKey: key, ...(process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: geminiBase() } } : {}) });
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

/** `provider:model` (or `provider:*` on account refusal) -> timestamp until which we skip it */
const cooldown = new Map<string, number>();
const COOLDOWN_MS = 3 * 60_000;
const ACCOUNT_COOLDOWN_MS = 10 * 60_000;

const isCooling = (target: ModelTarget) => {
  const now = Date.now();
  return (cooldown.get(`${target.provider}:${target.model}`) ?? 0) > now || (cooldown.get(`${target.provider}:*`) ?? 0) > now;
};

/** one structured-JSON AI call that must return JSON matching `schema` */
export type JsonCall = {
  stage: Stage;
  tier?: AITier;
  /** source video duration in seconds (used by Pro `analyze` long-clip cost guardrail) */
  durationSec?: number;
  system: string;
  input: Interactions.CreateModelInteractionParamsNonStreaming["input"];
  schema: object;
  tools?: Interactions.Tool[];
};

/** request body of POST /v1/interactions, shared by the SDK path and the queued (REST) path */
export function interactionParams(
  call: JsonCall,
  model: string,
  tools: Interactions.Tool[] | undefined,
  thinking?: Thinking,
) {
  return {
    model,
    system_instruction: call.system,
    input: call.input,
    ...(tools?.length ? { tools } : {}),
    response_format: { type: "text" as const, mime_type: "application/json", schema: call.schema as Record<string, unknown> },
    generation_config: { max_output_tokens: 65536, thinking_level: thinking ?? primaryTarget(call.stage, call.tier).thinking },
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
const isOverload = (e: unknown) => /\b(503|429)\b|high demand|overloaded|RESOURCE_EXHAUSTED|UNAVAILABLE|rate_limit|try again later/i.test(msgOf(e));
const isTimeout = (e: unknown) => (e instanceof Error && /Timeout|AbortError/i.test(e.name)) || /timed out|ContinuationInterrupted/i.test(msgOf(e));
const isTransient = (e: unknown) => /\b(500|502|504)\b|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(msgOf(e));
/** the provider refused the account itself (no prepaid balance left, billing off, key revoked) */
const isAccountRefusal = (e: unknown) =>
  !(e instanceof AIError) &&
  /\b(401|402|403)\b|prepayment|billing|insufficient_quota|API key not valid|API_KEY_INVALID|invalid_api_key|PERMISSION_DENIED/i.test(msgOf(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const ACCOUNT_REFUSED = "ระบบ AI ของ Edity ใช้งานไม่ได้ชั่วคราว ลองใหม่อีกครั้งภายหลัง ขั้นตอนที่ไม่สำเร็จไม่คิดเครดิต";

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
 * Runs one stage and returns parsed JSON matching `schema` + provider & token usage.
 * Walks the tier's dual-provider chain (`resolveStageChain`) with cross-vendor failover.
 */
export async function runJson<T>(opts: JsonCall): Promise<{ data: T; usage?: unknown; model: string; provider: Provider }> {
  const multimodal = typeof opts.input !== "string";
  const chain = resolveStageChain(opts.stage, opts.tier ?? DEFAULT_AI_TIER, { durationSec: opts.durationSec, multimodal });
  if (!chain.length) throw new AIError("ยังไม่ได้ตั้งค่า GEMINI_API_KEY", 503);

  const budgetMs = STAGE_BUDGETS[opts.stage];
  const deadline = Date.now() + budgetMs;
  const ready = chain.filter((target) => !isCooling(target));
  const left = () => deadline - Date.now();

  let lastError: unknown = null;
  let allRefused = true;
  let sawAnyFailure = false;

  // round 0: targets not cooling down; round 1 (after a short pause): every target again
  for (let round = 0; round < 2; round++) {
    if (round === 1) {
      if (!(isOverload(lastError) || isTimeout(lastError)) || left() < 15_000) break;
      await sleep(2500);
    }
    const list = round === 0 && ready.length ? ready : chain;
    for (let mi = 0; mi < list.length; mi++) {
      const target = list[mi];
      let tools = target.provider === "gemini" ? opts.tools : undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (left() < 8_000) break;
        const perCallMs = mi === 0 && round === 0 && list.length > 1 ? Math.round(left() * 0.72) : left();
        const t0 = Date.now();
        try {
          if (target.provider === "openai") {
            if (typeof opts.input !== "string") break;
            const res = await callOpenAIResponses(
              { stage: opts.stage, system: opts.system, input: opts.input, schema: opts.schema },
              target.model,
              target.thinking,
              perCallMs,
            );
            if (res.status < 200 || res.status >= 300) {
              const errMsg = `OpenAI HTTP ${res.status} ${openaiErrorMessage(res.body)}`.trim();
              throw new Error(errMsg);
            }
            const body = (typeof res.body === "object" && res.body ? res.body : {}) as OpenAIResponseBody;
            const u = body.usage;
            console.info(
              `[ai:${opts.stage}] openai/${target.model} (${target.thinking}) → ${body.status ?? "ok"} in ${Date.now() - t0}ms · tokens in ${u?.input_tokens ?? "?"} (cached ${u?.input_tokens_details?.cached_tokens ?? 0}) out ${u?.output_tokens ?? "?"} reasoning ${u?.output_tokens_details?.reasoning_tokens ?? 0}`,
            );
            if (body.status && body.status !== "completed") {
              throw new AIError(`OpenAI (${opts.stage}) จบด้วยสถานะ ${body.status}`, 502);
            }
            const { text, refusal } = openaiOutputText(body);
            if (refusal || !text.trim()) throw new AIError(`OpenAI (${opts.stage}) ไม่ส่งผลลัพธ์ JSON`, 502);
            try {
              const parsed = stripNulls(parseJson<T>(text));
              return { data: parsed, usage: body.usage, model: target.model, provider: "openai" };
            } catch {
              throw new AIError(`OpenAI (${opts.stage}) ตอบ JSON ไม่ถูกต้อง`, 502);
            }
          } else {
            const ai = gemini();
            if (!ai) break;
            const res = await ai.interactions.create(
              interactionParams(opts, target.model, tools, target.thinking),
              // SDK default = 4 retries honouring retry-after (~33s per 503). Fail fast so we try the next target instead.
              { maxRetries: 0, timeout_ms: perCallMs },
            );
            const u = res.usage;
            console.info(
              `[ai:${opts.stage}] gemini/${target.model} (${target.thinking})${tools?.length ? "+tools" : ""} → ${res.status} in ${Date.now() - t0}ms · tokens in ${u?.total_input_tokens ?? "?"} (cached ${u?.total_cached_tokens ?? 0}) out ${u?.total_output_tokens ?? "?"} thought ${u?.total_thought_tokens ?? 0} tool ${u?.total_tool_use_tokens ?? 0}`,
            );
            if (res.status !== "completed") throw new AIError(`Gemini (${opts.stage}) จบด้วยสถานะ ${res.status}`, 502);
            try {
              return { data: parseJson<T>(res.output_text ?? ""), usage: res.usage, model: target.model, provider: "gemini" };
            } catch {
              throw new AIError(`Gemini (${opts.stage}) ตอบ JSON ไม่ถูกต้อง`, 502);
            }
          }
        } catch (e) {
          lastError = e;
          sawAnyFailure = true;
          if (isAccountRefusal(e)) {
            cooldown.set(`${target.provider}:*`, Date.now() + ACCOUNT_COOLDOWN_MS);
            console.error(
              `[ai:${opts.stage}] ${target.provider}/${target.model}: provider refused account (billing or key) → trying next provider:`,
              msgOf(e).slice(0, 240),
            );
            break;
          }
          allRefused = false;
          if (isOverload(e) || isTimeout(e)) {
            cooldown.set(`${target.provider}:${target.model}`, Date.now() + COOLDOWN_MS);
            console.warn(`[ai:${opts.stage}] ${target.provider}/${target.model} busy after ${Date.now() - t0}ms → next model:`, msgOf(e).slice(0, 120));
            break;
          }
          if (target.provider === "gemini" && tools?.length && !(e instanceof AIError)) {
            console.warn(`[ai:${opts.stage}] ${target.model} retry without tools:`, msgOf(e).slice(0, 160));
            tools = undefined;
            continue;
          }
          if (attempt < 2 && (isTransient(e) || e instanceof AIError)) {
            await sleep(1200 * (attempt + 1));
            continue;
          }
          // Non-transient error on one provider (e.g. schema/400 on OpenAI): fail over to the next provider if available
          if (mi < list.length - 1) {
            console.warn(`[ai:${opts.stage}] ${target.provider}/${target.model} failed → trying next target:`, msgOf(e).slice(0, 160));
            break;
          }
          throw e;
        }
      }
    }
  }
  if (sawAnyFailure && allRefused) throw new AIError(ACCOUNT_REFUSED, 503);
  if (isOverload(lastError) || isTimeout(lastError) || lastError === null) {
    throw new AIError("ตอนนี้ระบบ AI มีคนใช้หนาแน่นชั่วคราว ลองใหม่อีกครั้งในอีกสักครู่นะครับ", 503);
  }
  throw lastError instanceof Error ? lastError : new AIError(msgOf(lastError), 502);
}

export function errorResponse(e: unknown) {
  const status = e instanceof AIError ? e.status : 500;
  const message = e instanceof Error ? e.message : String(e);
  console.error("[ai]", message);
  return Response.json({ error: message }, { status });
}

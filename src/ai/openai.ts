/**
 * OpenAI Responses API adapter (`POST https://api.openai.com/v1/responses`).
 *
 * Uses native `fetch` (zero extra dependencies) and mirrors `src/ai/gemini.ts`:
 * - `toOpenAIStrictSchema` converts Edity's shared JSON Schemas into OpenAI Structured Outputs
 *   (`strict: true`: `additionalProperties: false`, every property in `required`, optional fields
 *   wrapped as nullable) without touching any shared schema file.
 * - `stripNulls` turns nullable `null` fields back into omitted/`undefined` properties so the
 *   returned TypeScript objects are 100% identical to Gemini's output.
 * - `openaiRequestParams` / `openaiOutputText` are shared by both direct calls and Upstash
 *   Workflow (`src/ai/queue.ts`).
 */
import type { Thinking } from "./models";

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

export function openaiKey(): string | null {
  const k = process.env.OPENAI_API_KEY?.trim();
  return k || null;
}

type JsonSchema = Record<string, unknown>;

function makeNullable(node: JsonSchema): JsonSchema {
  if (Array.isArray(node.anyOf)) {
    const hasNull = node.anyOf.some((x) => x && typeof x === "object" && (x as JsonSchema).type === "null");
    return hasNull ? node : { anyOf: [...node.anyOf, { type: "null" }] };
  }
  const t = node.type;
  // Simple primitive without enum: `type: [t, "null"]` is compact and universally accepted
  if (typeof t === "string" && (t === "string" || t === "number" || t === "integer" || t === "boolean") && !("enum" in node)) {
    return { ...node, type: [t, "null"] };
  }
  // Objects, arrays, and enums use `anyOf: [inner, { type: "null" }]` for OpenAI strict mode
  return { anyOf: [node, { type: "null" }] };
}

/**
 * Converts a standard JSON Schema into OpenAI Structured Outputs strict format:
 * - Every `object` node gets `additionalProperties: false`
 * - Every key in `properties` is added to `required`
 * - Properties that were originally optional become nullable so OpenAI can emit `null` for them
 */
export function toOpenAIStrictSchema(schema: object): JsonSchema {
  const walk = (raw: unknown): JsonSchema => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const node = raw as JsonSchema;
    const out: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" || k === "items" || k === "required" || k === "additionalProperties" || k === "anyOf" || k === "oneOf") continue;
      out[k] = v;
    }
    if (Array.isArray(node.anyOf)) {
      out.anyOf = node.anyOf.map(walk);
    }
    if (node.type === "array" && node.items) {
      out.items = walk(node.items);
    }
    if (node.type === "object") {
      const props = (node.properties ?? {}) as Record<string, JsonSchema>;
      const origReq = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
      const strictProps: Record<string, JsonSchema> = {};
      const keys = Object.keys(props);
      for (const key of keys) {
        const child = walk(props[key]);
        strictProps[key] = origReq.has(key) ? child : makeNullable(child);
      }
      out.properties = strictProps;
      out.required = keys;
      out.additionalProperties = false;
    }
    return out;
  };
  return walk(schema);
}

/**
 * Strips `null` optional object properties returned by OpenAI strict structured output,
 * restoring the exact optional-key TypeScript shape Gemini produces.
 */
export function stripNulls<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripNulls(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === null || v === undefined) continue;
      out[k] = stripNulls(v);
    }
    return out as T;
  }
  return value;
}

/** Maps Edity's thinking level to OpenAI Responses API `reasoning.effort` */
function openaiEffort(model: string, thinking: Thinking): string | undefined {
  // Ultra-light models like gpt-6-luna don't need heavy reasoning overhead on low effort
  if (/luna/i.test(model) && thinking === "low") return "low";
  if (thinking === "xhigh") return "high";
  return thinking;
}

export type OpenAIResponseBody = {
  id?: string;
  status?: string;
  output_text?: string;
  output?: {
    type?: string;
    role?: string;
    content?: { type?: string; text?: string; refusal?: string }[];
  }[];
  incomplete_details?: { reason?: string };
  error?: { message?: string; code?: string; type?: string } | null;
  usage?: {
    input_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens?: number;
    output_tokens_details?: { reasoning_tokens?: number };
  };
};

/** Builds the POST /v1/responses payload, shared by direct calls and Upstash Workflow */
export function openaiRequestParams(
  opts: { stage: string; system: string; input: string; schema: object },
  model: string,
  thinking: Thinking,
  optsExtra?: { omitReasoning?: boolean; maxOutputTokens?: number },
): Record<string, unknown> {
  const effort = optsExtra?.omitReasoning ? undefined : openaiEffort(model, thinking);
  const safeName = `edity_${opts.stage.replace(/[^a-z0-9_]/gi, "_")}`.slice(0, 60);
  return {
    model,
    instructions: opts.system,
    input: opts.input,
    ...(effort ? { reasoning: { effort } } : {}),
    text: {
      format: {
        type: "json_schema",
        name: safeName,
        strict: true,
        schema: toOpenAIStrictSchema(opts.schema),
      },
    },
    max_output_tokens: optsExtra?.maxOutputTokens ?? 32_768,
    store: false,
  };
}

/** Extracts text content from an OpenAI Responses API payload */
export function openaiOutputText(res: OpenAIResponseBody): { text: string; refusal?: string } {
  if (typeof res.output_text === "string" && res.output_text.trim()) {
    return { text: res.output_text };
  }
  const parts: string[] = [];
  let refusal: string | undefined;
  for (const item of res.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text" && typeof c.text === "string") parts.push(c.text);
      else if (c.type === "refusal" && typeof c.refusal === "string") refusal = c.refusal;
    }
  }
  return { text: parts.join(""), refusal };
}

export function openaiErrorMessage(body: unknown): string {
  if (body && typeof body === "object") {
    const e = (body as { error?: { message?: string; code?: string } | string }).error;
    if (typeof e === "string") return e;
    if (e?.message) return e.code ? `${e.code}: ${e.message}` : e.message;
  }
  return typeof body === "string" ? body.slice(0, 300) : "";
}

/**
 * Direct HTTP call to OpenAI Responses API (used by `runJson` when not running in QStash Workflow).
 * Automatically retries once without `reasoning` if a model rejects `reasoning.effort` with 400.
 */
export async function callOpenAIResponses(
  opts: { stage: string; system: string; input: string; schema: object },
  model: string,
  thinking: Thinking,
  timeoutMs: number,
): Promise<{ status: number; body: OpenAIResponseBody | string }> {
  const key = openaiKey();
  if (!key) throw new Error("OPENAI_API_KEY is not configured");
  const send = async (omitReasoning: boolean) => {
    const r = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(openaiRequestParams(opts, model, thinking, { omitReasoning })),
      signal: AbortSignal.timeout(Math.max(5_000, timeoutMs)),
    });
    const text = await r.text();
    let parsed: OpenAIResponseBody | string = text;
    try {
      parsed = JSON.parse(text) as OpenAIResponseBody;
    } catch {
      /* keep text */
    }
    return { status: r.status, body: parsed };
  };
  const first = await send(false);
  if (first.status === 400 && /reasoning|effort|unsupported_parameter/i.test(openaiErrorMessage(first.body))) {
    return send(true);
  }
  return first;
}

/**
 * Ultra-cheap Thai → English stock-photo query translation via OpenAI (e.g. `gpt-6-luna`).
 * Returns null if unavailable or fails so `images.ts` falls back smoothly to Gemini Flash-Lite.
 */
export async function openaiTranslateQuery(
  query: string,
  model = "gpt-6-luna",
): Promise<{ query: string; model: string; usage?: OpenAIResponseBody["usage"] } | null> {
  const key = openaiKey();
  if (!key) return null;
  try {
    const r = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        instructions:
          "Turn this Thai description of a picture into an English stock-photo search query of 1 to 3 common nouns (no brand names, no adjectives about style). Answer with the English query only.",
        input: query,
        max_output_tokens: 64,
        store: false,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as OpenAIResponseBody;
    const { text } = openaiOutputText(j);
    const out = text.replace(/["'`.\n]/g, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
    if (!/^[a-z0-9 -]{2,}$/.test(out)) return null;
    return { query: out, model, usage: j.usage };
  } catch {
    return null;
  }
}

/**
 * Turns a creator's Thai or English picture idea into a clean, art-directed image-generation prompt
 * (optimized for Thai TikTok / Reels / Lemon8 overlays — natural lighting, tasteful editorial look, zero garbled text).
 */
export async function openaiDirectImagePrompt(
  instructions: string,
  input: string,
  model = "gpt-6-luna",
): Promise<{ prompt: string; model: string; usage?: OpenAIResponseBody["usage"] } | null> {
  const key = openaiKey();
  if (!key) return null;
  try {
    const r = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        instructions,
        input,
        max_output_tokens: 260,
        store: false,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as OpenAIResponseBody;
    const { text } = openaiOutputText(j);
    const out = text.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 750);
    if (out.length < 8) return null;
    return { prompt: out, model, usage: j.usage };
  } catch {
    return null;
  }
}

/**
 * Dual-provider (Google Gemini + OpenAI) stage routing and 2-tier quality matrix.
 *
 * Strategy (Approach C + D):
 * - BOTH tiers keep `gemini-4-neon (high)` as the core `plan` brain so every edit looks like a pro
 *   editor made it.
 * - `pro` (default): flagship vision (`neon:med` with >4 min guardrail → `hydrogen:high`),
 *   `gpt-6.2-sol` interactive Q&A & chat revisions, and guaranteed 2nd-pass `neon:med` review.
 * - `balanced`: faster and ~32% lighter on credits using `hydrogen` vision, `gpt-6.1-terra`/`gpt-6-luna`
 *   text stages, and smart-escalation `auto` review (only calls `neon:med` if deterministic checks flag issues).
 * - Cross-vendor failover: if Gemini Neon is overloaded (503/429), text stages fail over to OpenAI
 *   `gpt-6.2-sol`, and if OpenAI is unavailable or `OPENAI_API_KEY` is unset, text stages fail over
 *   seamlessly to Google Gemini (`hydrogen` / `flash-lite`).
 *
 * Env overrides (optional):
 *   AI_MODEL_<TIER>_<STAGE>=provider:model:effort   (e.g. AI_MODEL_BALANCED_PLAN=openai:gpt-6.2-sol:high)
 *   AI_MODEL_<STAGE>=provider:model:effort          (overrides both tiers)
 *   AI_REVIEW_BALANCED=auto|always                  (default: auto)
 *   AI_REVIEW_PRO=auto|always                       (default: always)
 *   AI_ANALYZE_GUARDRAIL_SEC=240                    (pro analyze clips longer than this step down to hydrogen:high)
 */
import { DEFAULT_AI_TIER, type AITier } from "../shared/ai/contracts";

export type Provider = "gemini" | "openai";
export type Thinking = "low" | "medium" | "high" | "xhigh";
export type ModelTarget = { provider: Provider; model: string; thinking: Thinking };

/** wall-clock budget per stage incl. fallbacks (kept under Vercel route maxDuration) */
export const STAGE_BUDGETS = {
  refine: 105_000,
  analyze: 270_000,
  assess: 90_000,
  clarify: 90_000,
  synthesize: 90_000,
  plan: 270_000,
  review: 270_000,
  revise: 105_000,
  style: 200_000,
  template: 150_000,
  pictures: 90_000,
  overlays: 120_000,
  match: 50_000,
  script: 60_000,
  repurpose: 60_000,
  brief: 50_000,
  proposal: 50_000,
} as const;

export type Stage = keyof typeof STAGE_BUDGETS;
export const ALL_STAGES = Object.keys(STAGE_BUDGETS) as Stage[];

/** stages that send Gemini Files API video URIs or multimodal image batches (must stay on Gemini) */
const MULTIMODAL_STAGES = new Set<Stage>(["analyze", "style", "pictures", "overlays"]);

export function normalizeTier(raw: unknown): AITier {
  return raw === "balanced" ? "balanced" : raw === "pro" ? "pro" : DEFAULT_AI_TIER;
}

const cleanEnv = (k: string) => process.env[k]?.split("#")[0].trim() || "";

/** Parses `"provider:model:thinking"`, `"model:thinking"`, or `"model"` into a ModelTarget */
export function parseTarget(spec: string, fallbackThinking: Thinking): ModelTarget | null {
  const s = spec.trim();
  if (!s) return null;
  const parts = s.split(":").map((x) => x.trim()).filter(Boolean);
  let provider: Provider;
  let model: string;
  let thinking: Thinking = fallbackThinking;
  const isThinking = (v: string): v is Thinking => v === "low" || v === "medium" || v === "high" || v === "xhigh";

  if (parts[0] === "gemini" || parts[0] === "openai") {
    provider = parts[0];
    model = parts[1] ?? "";
    if (parts[2] && isThinking(parts[2])) thinking = parts[2];
  } else {
    model = parts[0] ?? "";
    provider = providerOf(model);
    if (parts[1] && isThinking(parts[1])) thinking = parts[1];
  }
  if (!model) return null;
  return { provider, model, thinking };
}

/** who runs a model, from its name (the ledger keeps only the name) */
export const providerOf = (model: string): Provider => (/^(gpt-|o1|o3|o4|chatgpt-)/i.test(model) ? "openai" : "gemini");

const t = (provider: Provider, model: string, thinking: Thinking): ModelTarget => ({ provider, model, thinking });

const DEFAULT_MATRIX: Record<AITier, Record<Stage, ModelTarget>> = {
  balanced: {
    refine: t("gemini", "gemini-4-hydrogen", "low"),
    analyze: t("gemini", "gemini-4-hydrogen", "medium"),
    style: t("gemini", "gemini-4-hydrogen", "high"),
    pictures: t("gemini", "gemini-3.5-flash-lite", "low"),
    overlays: t("gemini", "gemini-3.5-flash-lite", "low"),
    assess: t("openai", "gpt-6.1-terra", "medium"),
    clarify: t("openai", "gpt-6.1-terra", "medium"),
    synthesize: t("openai", "gpt-6-luna", "low"),
    plan: t("gemini", "gemini-4-neon", "high"),
    review: t("gemini", "gemini-4-neon", "medium"),
    revise: t("openai", "gpt-6.1-terra", "medium"),
    template: t("gemini", "gemini-4-neon", "medium"),
    match: t("openai", "gpt-6.1-terra", "low"),
    script: t("openai", "gpt-6.1-terra", "medium"),
    repurpose: t("gemini", "gemini-4-hydrogen", "medium"),
    brief: t("openai", "gpt-6.1-terra", "low"),
    proposal: t("openai", "gpt-6.1-terra", "low"),
  },
  pro: {
    refine: t("gemini", "gemini-4-hydrogen", "low"),
    analyze: t("gemini", "gemini-4-neon", "medium"),
    style: t("gemini", "gemini-4-neon", "high"),
    pictures: t("gemini", "gemini-3.5-flash-lite", "low"),
    overlays: t("gemini", "gemini-4-hydrogen", "low"),
    assess: t("openai", "gpt-6.2-sol", "medium"),
    clarify: t("openai", "gpt-6.2-sol", "medium"),
    synthesize: t("openai", "gpt-6.1-terra", "low"),
    plan: t("gemini", "gemini-4-neon", "high"),
    review: t("gemini", "gemini-4-neon", "medium"),
    revise: t("openai", "gpt-6.2-sol", "medium"),
    template: t("gemini", "gemini-4-neon", "high"),
    match: t("openai", "gpt-6.1-terra", "low"),
    script: t("gemini", "gemini-4-neon", "low"),
    repurpose: t("gemini", "gemini-4-neon", "medium"),
    brief: t("openai", "gpt-6.2-sol", "low"),
    proposal: t("openai", "gpt-6.2-sol", "low"),
  },
};

/** Clips longer than this (seconds) in Pro `analyze` step down to `gemini-4-hydrogen:high` to cap multi-chunk cost */
export function longClipGuardrailSec(): number {
  const raw = cleanEnv("AI_ANALYZE_GUARDRAIL_SEC");
  if (raw === "0") return 0;
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : 240;
}

/** Primary target for a stage + tier, honoring env overrides (`AI_MODEL_<TIER>_<STAGE>` → `AI_MODEL_<STAGE>`) */
export function primaryTarget(stage: Stage, tier: AITier = DEFAULT_AI_TIER, opts?: { durationSec?: number }): ModelTarget {
  const def = DEFAULT_MATRIX[tier][stage];
  const stageKey = stage.toUpperCase();
  const tierKey = tier.toUpperCase();
  const envSpec = cleanEnv(`AI_MODEL_${tierKey}_${stageKey}`) || cleanEnv(`AI_MODEL_${stageKey}`);
  const parsed = envSpec ? parseTarget(envSpec, def.thinking) : null;
  if (parsed) {
    // Multimodal stages must stay on Gemini (video/image parts use Gemini Files API)
    if (MULTIMODAL_STAGES.has(stage) && parsed.provider !== "gemini") return def;
    return parsed;
  }
  // Long-clip cost guardrail for Pro `analyze`: >4 min steps down from Neon Med → Hydrogen High
  if (tier === "pro" && stage === "analyze") {
    const cap = longClipGuardrailSec();
    if (cap > 0 && typeof opts?.durationSec === "number" && opts.durationSec > cap) {
      return t("gemini", "gemini-4-hydrogen", "high");
    }
  }
  return def;
}

/** Cross-vendor failover chain behind the primary target */
function failoverTargets(stage: Stage, tier: AITier): ModelTarget[] {
  if (MULTIMODAL_STAGES.has(stage)) {
    const extra = cleanEnv("GEMINI_FALLBACK_MODEL")
      .split(",")
      .map((m) => parseTarget(m, "medium"))
      .filter((x): x is ModelTarget => !!x && x.provider === "gemini");
    return extra.length
      ? extra
      : [t("gemini", "gemini-4-hydrogen", stage === "style" ? "high" : "medium"), t("gemini", "gemini-3.5-flash-lite", "low")];
  }
  switch (stage) {
    case "plan":
      return [
        t("openai", "gpt-6.2-sol", tier === "pro" ? "xhigh" : "high"),
        t("gemini", "gemini-4-hydrogen", "high"),
        t("gemini", "gemini-3.5-flash-lite", "medium"),
      ];
    case "review":
      return [
        t("openai", "gpt-6.2-sol", "medium"),
        t("gemini", "gemini-4-hydrogen", "medium"),
        t("gemini", "gemini-3.5-flash-lite", "low"),
      ];
    case "template":
      return [
        t("openai", "gpt-6.2-sol", "high"),
        t("gemini", "gemini-4-hydrogen", "high"),
      ];
    case "refine":
      return [
        t("openai", "gpt-6.1-terra", "low"),
        t("gemini", "gemini-3.5-flash-lite", "low"),
      ];
    case "assess":
    case "clarify":
    case "revise":
      return [
        t("gemini", "gemini-4-hydrogen", "low"),
        t("openai", "gpt-6.1-terra", "medium"),
        t("gemini", "gemini-3.5-flash-lite", "low"),
      ];
    case "synthesize":
    case "match":
    case "brief":
    case "proposal":
      return [
        t("gemini", "gemini-4-hydrogen", "low"),
        t("gemini", "gemini-3.5-flash-lite", "low"),
      ];
    case "script":
    case "repurpose":
      return [
        t("openai", "gpt-6.2-sol", "low"),
        t("gemini", "gemini-4-hydrogen", "medium"),
        t("openai", "gpt-6.1-terra", "medium"),
      ];
    default:
      return [t("gemini", "gemini-4-hydrogen", "medium"), t("gemini", "gemini-3.5-flash-lite", "low")];
  }
}

export function configuredProviders() {
  return {
    gemini: !!process.env.GEMINI_API_KEY?.trim(),
    openai: !!process.env.OPENAI_API_KEY?.trim(),
  };
}

/**
 * Resolves the ordered provider+model failover chain for one stage call.
 * - Filters out any provider whose API key is not configured on this server.
 * - Filters out OpenAI if the call carries multimodal input (video/image parts).
 * - Deduplicates by `provider:model`.
 */
export function resolveStageChain(
  stage: Stage,
  tier: AITier = DEFAULT_AI_TIER,
  opts?: { durationSec?: number; multimodal?: boolean; providers?: { gemini: boolean; openai: boolean } },
): ModelTarget[] {
  const avail = opts?.providers ?? configuredProviders();
  const multimodal = opts?.multimodal || MULTIMODAL_STAGES.has(stage);
  const raw = [primaryTarget(stage, tier, opts), ...failoverTargets(stage, tier)];
  const seen = new Set<string>();
  const out: ModelTarget[] = [];
  for (const target of raw) {
    if (multimodal && target.provider !== "gemini") continue;
    if (target.provider === "gemini" && !avail.gemini) continue;
    if (target.provider === "openai" && !avail.openai) continue;
    const key = `${target.provider}:${target.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

/** Review execution policy per quality tier (`balanced` = auto smart-escalation, `pro` = always) */
export function reviewByTier(): Record<AITier, "auto" | "always"> {
  const bal = cleanEnv("AI_REVIEW_BALANCED") || cleanEnv("AI_REVIEW") || "auto";
  const pro = cleanEnv("AI_REVIEW_PRO") || "always";
  return {
    balanced: bal === "always" ? "always" : "auto",
    pro: pro === "auto" ? "auto" : "always",
  };
}

/** Readable target label for logs and admin console, e.g. `openai/gpt-6.2-sol (medium)` */
export const targetLabel = (x: ModelTarget) => `${x.provider === "openai" ? "openai/" : ""}${x.model} (${x.thinking})`;

/** Default stage table (reflects DEFAULT_AI_TIER) kept for backward compatibility with callers reading `STAGES` */
export function stagesSummary() {
  const avail = configuredProviders();
  return ALL_STAGES.map((stage) => {
    const chain = (tier: AITier) => {
      const [first = primaryTarget(stage, tier), ...rest] = resolveStageChain(stage, tier, { providers: avail });
      return { first, rest: rest.map(targetLabel) };
    };
    const b = chain("balanced");
    const p = chain("pro");
    const balanced = b.first;
    const pro = p.first;
    const def = DEFAULT_AI_TIER === "balanced" ? balanced : pro;
    return {
      stage,
      model: def.model,
      balanced: targetLabel(balanced),
      pro: targetLabel(pro),
      fallback: { balanced: b.rest, pro: p.rest },
    };
  });
}

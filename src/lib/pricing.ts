/**
 * What an AI call costs us (USD list prices) and what it costs the creator (credits).
 *
 *   real cost (USD) = tokens × the model's list price                  ← PRICES, IMAGE_PRICES
 *   effective rate  = CREDITS_PER_USD × tierMult × (1 - proDiscount)   ← Stage 1 / 2 / 3 knobs
 *   credits         = real cost × effective rate
 *
 * Value-based dynamic credit economy (Gamma / ElevenLabs style):
 * - Credit counts stay small, calm and intuitive (~30 balanced / ~44 pro cr/clip at launch) rather
 *   than exposing hundreds of thousands of raw tokens.
 * - `PRICING_STAGE` (1 | 2 | 3) sets the launch → growth → profit margin curve in one knob, while
 *   keeping credit pack sticker prices and pack credit amounts unchanged:
 *     Stage 1 (Launch, default): CREDITS_PER_USD=60,  tierMult={balanced:1.00, pro:1.00}, proDiscount=10%
 *     Stage 2 (Growth):          CREDITS_PER_USD=85,  tierMult={balanced:1.00, pro:1.05}, proDiscount=10%
 *     Stage 3 (Profit harvest):  CREDITS_PER_USD=115, tierMult={balanced:1.00, pro:1.12}, proDiscount=10%
 * - Individual env vars (`CREDITS_PER_USD`, `AI_TIER_MULT_BALANCED`, `AI_TIER_MULT_PRO`,
 *   `PRO_PLAN_DISCOUNT_PCT`) always override the stage preset so you can micro-step gradually.
 *
 * Prices are per 1M tokens, paid standard tier (Dec 2026). Thinking/reasoning tokens bill as output.
 * AI_PRICES_JSON overrides or adds models: {"gemini-4-neon":{"in":3,"out":15,"cached":0.15}}.
 */
import { DEFAULT_AI_TIER, type AITier } from "../shared/ai/contracts";
import type { CreditPack, PricingRates, TierTypicalCredits, TierTypicalUsd } from "../shared/api/types";

export type TextPrice = { in: number; out: number; cached: number };

const PRICES: Record<string, TextPrice> = {
  // Google Gemini (Dec 2026 Standard API pricing)
  "gemini-4-carbon": { in: 4, out: 20, cached: 0.2 },
  "gemini-4-neon": { in: 3, out: 15, cached: 0.15 },
  "gemini-4-hydrogen": { in: 1.5, out: 7.5, cached: 0.075 },
  // 2027-01-01 rate (0.75 / 3.75 until then): priced at the post-increase rate for safety
  "gemini-3.8-flash": { in: 1.5, out: 7.5, cached: 0.15 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5, cached: 0.03 },
  // OpenAI (Dec 2026 Standard API pricing)
  "gpt-6.3-astra": { in: 8, out: 40, cached: 0.4 },
  "gpt-6.2-sol": { in: 2, out: 10, cached: 0.1 },
  "gpt-6.1-terra": { in: 1, out: 5, cached: 0.05 },
  "gpt-6-luna": { in: 0.1, out: 0.5, cached: 0.01 },
};
/** a model missing from the table is priced defensively so a new model is never given away */
const UNKNOWN: TextPrice = { in: 4, out: 20, cached: 0.2 };

/** USD per generated picture (about 1024 px on the long side) */
const IMAGE_PRICES: Record<string, number> = {
  "gemini-nano-banana-3": 0.0336,
  "gemini-3.1-flash-lite-image": 0.0336,
  "gpt-image-2.6-flare:low": 0.0247,
  "gpt-image-2.6-flare:medium": 0.0435,
};
const UNKNOWN_IMAGE = 0.05;

(() => {
  const raw = process.env.AI_PRICES_JSON?.trim();
  if (!raw) return;
  try {
    for (const [model, p] of Object.entries(JSON.parse(raw) as Record<string, Partial<TextPrice> & { image?: number }>)) {
      if (typeof p.image === "number") IMAGE_PRICES[model] = p.image;
      if (typeof p.in === "number" && typeof p.out === "number") PRICES[model] = { in: p.in, out: p.out, cached: p.cached ?? p.in / 10 };
    }
  } catch {
    console.error("[pricing] AI_PRICES_JSON is not valid JSON; using the built-in prices");
  }
})();

const num = (name: string, fallback: number, min = 0) => {
  const raw = process.env[name]?.split("#")[0].trim();
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(n) && n >= min ? n : fallback;
};

export type PricingStage = 1 | 2 | 3;

const STAGE_PRESETS: Record<PricingStage, { creditsPerUsd: number; balancedMult: number; proMult: number; proDiscountPct: number }> = {
  // Stage 1 — Launch & User Acquisition: low barrier (~30 balanced / ~44 pro cr/clip), 10% Pro discount cap
  1: { creditsPerUsd: 60, balancedMult: 1.0, proMult: 1.0, proDiscountPct: 10 },
  // Stage 2 — Growth & Optimization: healthy SaaS margin (48–61% gross margin), subtle Pro value premium
  2: { creditsPerUsd: 85, balancedMult: 1.0, proMult: 1.05, proDiscountPct: 10 },
  // Stage 3 — Profit Harvest: full SaaS margin (61–73% gross margin), Pro mode captures commercial value
  3: { creditsPerUsd: 115, balancedMult: 1.0, proMult: 1.12, proDiscountPct: 10 },
};

/**
 * The packs on offer, sold through lib/payments.ts; an admin can also add one by hand
 * (POST /v1/admin/users/:id/credits). Price and credits stay the same in every stage; the stage
 * changes what a credit buys.
 */
export const CREDIT_PACKS: CreditPack[] = [
  { id: "try", name: "Try", priceThb: 99, credits: 100, bonus: 0 },
  { id: "regular", name: "Regular", priceThb: 299, credits: 330, bonus: 30 },
  { id: "creator", name: "Creator", priceThb: 499, credits: 600, bonus: 100 },
  { id: "studio", name: "Studio", priceThb: 990, credits: 1300, bonus: 300 },
];

const rawStage = Math.round(num("PRICING_STAGE", 1, 1));
export const PRICING_STAGE: PricingStage = rawStage === 2 ? 2 : rawStage >= 3 ? 3 : 1;
const preset = STAGE_PRESETS[PRICING_STAGE];

/** the price tables as the server runs them (built-in prices plus AI_PRICES_JSON), for the admin console */
export function priceTables() {
  return {
    text: Object.entries(PRICES).map(([model, p]) => ({ model, ...p })),
    image: Object.entries(IMAGE_PRICES).map(([model, usd]) => ({ model, usd })),
  };
}

/** baht per US dollar, only for showing costs in baht in the admin console (USD_THB, default 34) */
export const USD_THB = num("USD_THB", 34, 0.0001);

/** base credits taken per USD of real cost (defaults from PRICING_STAGE; override via CREDITS_PER_USD) */
export const CREDITS_PER_USD = num("CREDITS_PER_USD", preset.creditsPerUsd, 0.0001);

/** per-tier margin multiplier (lets Stage 2/3 capture commercial value on Pro mode cleanly) */
export const TIER_MULTIPLIERS: Record<AITier, number> = {
  balanced: num("AI_TIER_MULT_BALANCED", preset.balancedMult, 0.1),
  pro: num("AI_TIER_MULT_PRO", preset.proMult, 0.1),
};

/** percentage discount active Pro Plan subscribers receive on Pro-tier AI runs (0–50) */
export const PRO_PLAN_DISCOUNT_PCT = Math.min(50, Math.round(num("PRO_PLAN_DISCOUNT_PCT", preset.proDiscountPct, 0)));

/** credits a new account gets once its email is verified (100 = ~2 full Pro clips or ~3 Balanced clips at launch) */
export const SIGNUP_BONUS = Math.floor(num("CREDITS_SIGNUP_BONUS", 100));
/** how far below 0 a run that started with credits may go before its next call is refused */
export const OVERDRAFT = Math.floor(num("CREDITS_OVERDRAFT", 60));

/** the stage presets, and which env vars replace a value of the active one (for the admin console) */
export function pricingPresets(): { presets: (PricingRates & { stage: PricingStage })[]; overrides: string[] } {
  const overrides = (
    [
      ["CREDITS_PER_USD", CREDITS_PER_USD, preset.creditsPerUsd],
      ["AI_TIER_MULT_BALANCED", TIER_MULTIPLIERS.balanced, preset.balancedMult],
      ["AI_TIER_MULT_PRO", TIER_MULTIPLIERS.pro, preset.proMult],
      ["PRO_PLAN_DISCOUNT_PCT", PRO_PLAN_DISCOUNT_PCT, preset.proDiscountPct],
    ] as const
  )
    .filter(([, now, base]) => now !== base)
    .map(([name]) => name);
  return {
    presets: ([1, 2, 3] as const).map((stage) => {
      const p = STAGE_PRESETS[stage];
      return { stage, creditsPerUsd: p.creditsPerUsd, tierMultipliers: { balanced: p.balancedMult, pro: p.proMult }, proDiscountPct: p.proDiscountPct };
    }),
    overrides,
  };
}

/** token counts of one model answer (Gemini Interactions or OpenAI Responses) */
export type TokenUse = { model: string; input: number; cached: number; output: number };

export function textCostUsd(u: TokenUse): number {
  const p = PRICES[u.model] ?? UNKNOWN;
  const fresh = Math.max(0, u.input - u.cached);
  return (fresh * p.in + u.cached * p.cached + u.output * p.out) / 1_000_000;
}

export function imageCostUsd(model: string | undefined, quality?: string): number {
  if (!model) return UNKNOWN_IMAGE;
  return IMAGE_PRICES[quality ? `${model}:${quality}` : model] ?? IMAGE_PRICES[model] ?? UNKNOWN_IMAGE;
}

/**
 * Converts real USD cost into credits using the active stage/tier rate and optional Pro Plan discount.
 * Pro Plan subscribers receive PRO_PLAN_DISCOUNT_PCT off when running in `pro` quality mode.
 */
export function creditsFor(usd: number, opts?: { tier?: AITier; proPlan?: boolean }): number {
  const tier = opts?.tier;
  const mult = tier ? TIER_MULTIPLIERS[tier] : 1;
  const discount = tier === "pro" && opts?.proPlan && PRO_PLAN_DISCOUNT_PCT > 0 ? 1 - PRO_PLAN_DISCOUNT_PCT / 100 : 1;
  return usd * CREDITS_PER_USD * mult * discount;
}

/**
 * Measured real USD averages for one typical 45–60s clip per quality tier (calibrated from live runs, Dec 2026):
 * - balanced: Hydrogen refine/analyze + Terra/Luna clarify + Neon High plan + auto Neon Med review (~30% trigger) → ~$0.50 (~30 cr @ Stage 1)
 * - pro:      Hydrogen refine + Neon Med analyze + Sol/Terra clarify + Neon High plan + always Neon Med review     → ~$0.733 (~44 cr @ Stage 1)
 */
export const TYPICAL_USD: Record<AITier, TierTypicalUsd> = {
  balanced: { clip: 0.5, clipWithReference: 0.6, revise: 0.015, template: 0.09 },
  pro: { clip: 0.733, clipWithReference: 0.9, revise: 0.03, template: 0.11 },
};

/**
 * What typical work costs in credits, for the "about N credits" hints in the app.
 * Top-level fields reflect the default tier (`pro`) for backward compatibility; `tiers` exposes both.
 */
/** the free 15-second preview: which quality it uses, and where its AI bill stops */
export const PREVIEW_TIER: AITier = "balanced";
export const PREVIEW_MAX_USD = Number(process.env.PREVIEW_MAX_USD) > 0 ? Number(process.env.PREVIEW_MAX_USD) : 0.65;

export function typicalCredits(opts?: { proPlan?: boolean }) {
  const forTier = (tier: AITier): TierTypicalCredits => {
    const u = TYPICAL_USD[tier];
    const c = (usd: number) => Math.max(1, Math.round(creditsFor(usd, { tier, proPlan: opts?.proPlan })));
    return {
      clip: c(u.clip),
      clipWithReference: c(u.clipWithReference),
      revise: c(u.revise),
      template: c(u.template),
    };
  };
  const balanced = forTier("balanced");
  const pro = forTier("pro");
  const def = DEFAULT_AI_TIER === "balanced" ? balanced : pro;
  return {
    clip: def.clip,
    clipWithReference: def.clipWithReference,
    revise: def.revise,
    image: Math.max(1, Math.round(creditsFor(imageCostUsd(process.env.GEMINI_IMAGE_MODEL?.split("#")[0].trim() || "gemini-nano-banana-3")))),
    template: def.template,
    tiers: { balanced, pro },
  };
}

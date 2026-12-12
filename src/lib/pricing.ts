/**
 * What an AI call costs us (USD list prices) and what it costs the creator (credits).
 *
 *   real cost (USD)  = tokens × the model's price                    ← PRICES, IMAGE_PRICES
 *   credits          = real cost × CREDITS_PER_USD                   ← the one pricing knob
 *
 * CREDITS_PER_USD = THB per USD × markup ÷ THB a credit sells for. The default 85 is
 * 34 THB/USD × 2.5 markup ÷ 1 THB per credit: a clip that costs us about 13.5 THB in tokens
 * takes about 34 credits. docs/CREDITS.md has the measurements and the reasoning.
 *
 * Prices are per 1M tokens, paid tier, read from ai.google.dev/gemini-api/docs/pricing and
 * developers.openai.com/api/docs/pricing on 2026-12-10. Thinking tokens bill as output.
 * AI_PRICES_JSON overrides or adds models: {"gemini-4-neon":{"in":3,"out":15,"cached":0.15}}.
 */

export type TextPrice = { in: number; out: number; cached: number };

const PRICES: Record<string, TextPrice> = {
  "gemini-4-neon": { in: 3, out: 15, cached: 0.15 },
  "gemini-4-hydrogen": { in: 1.5, out: 7.5, cached: 0.075 },
  // the price from 2027-01-01 (0.75 / 3.75 until then): priced at the higher one from the start
  "gemini-3.8-flash": { in: 1.5, out: 7.5, cached: 0.15 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5, cached: 0.03 },
};
/** a model missing from the table is priced as the dearest one, so a new model is never given away */
const UNKNOWN: TextPrice = { in: 3, out: 15, cached: 0.15 };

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
  const n = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== "" && Number.isFinite(n) && n >= min ? n : fallback;
};

/** the price tables as the server runs them (built-in prices plus AI_PRICES_JSON), for the admin console */
export function priceTables() {
  return {
    text: Object.entries(PRICES).map(([model, p]) => ({ model, ...p })),
    image: Object.entries(IMAGE_PRICES).map(([model, usd]) => ({ model, usd })),
  };
}

/** baht per US dollar, only for showing costs in baht in the admin console (USD_THB, default 34) */
export const USD_THB = num("USD_THB", 34, 0.0001);

/** credits taken per USD of real cost */
export const CREDITS_PER_USD = num("CREDITS_PER_USD", 85, 0.0001);
/** credits a new account gets once its email is verified */
export const SIGNUP_BONUS = Math.floor(num("CREDITS_SIGNUP_BONUS", 100));
/** how far below 0 a run that started with credits may go before its next call is refused */
export const OVERDRAFT = Math.floor(num("CREDITS_OVERDRAFT", 60));

/** token counts of one model answer (Gemini Interactions `usage`) */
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

export const creditsFor = (usd: number) => usd * CREDITS_PER_USD;

/**
 * What typical work costs in credits, for the "about N credits" hints in the app. From a
 * measured run (43 s clip, questions answered, 2026-12): 82k tokens in, 29k out, $0.41.
 */
export function typicalCredits() {
  const c = (usd: number) => Math.max(1, Math.round(creditsFor(usd)));
  return {
    clip: c(0.406),
    // plus one pass over the reference clip
    clipWithReference: c(0.406 + 0.054),
    revise: c(0.02),
    image: c(imageCostUsd(process.env.GEMINI_IMAGE_MODEL?.split("#")[0].trim() || "gemini-nano-banana-3")),
    template: c(0.083),
  };
}

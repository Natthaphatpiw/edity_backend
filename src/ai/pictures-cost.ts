/**
 * What letting Edity place the user's own pictures adds to one edit, for the note next to the
 * "your pictures" control. Token counts are from measured runs (scripts/eval, 2026-12-11,
 * pictures sent at 1024 px on the long side):
 *
 *   the read (one call for all pictures)   5,029 tokens in and 534 out for 4 pictures: 470 in for
 *                                          the instructions, then 1,140 in and 135 out a picture
 *   plan and review (both grow)            the placing rules add 2,356 characters to each prompt
 *                                          and every picture 376 more; a placement is about 195
 *                                          characters of the answer. At the 0.39 tokens a character
 *                                          of the measured plan call: 920 in, then 150 in and 80 out
 *                                          a picture. Extra thinking is not in here (not measurable
 *                                          apart from run-to-run variation).
 *
 * Prices come from the models each stage runs on here, so the note follows the env settings.
 * The charge itself is never this estimate: every call is billed on the tokens it really used.
 */
import { STAGES } from "./gemini";
import { creditsFor, textCostUsd } from "../lib/pricing";

const READ = { fixedIn: 470, eachIn: 1140, eachOut: 135 };
const PLACE = { fixedIn: 920, eachIn: 150, eachOut: 80 };

export function picturesCostUsd(count: number): number {
  const n = Math.max(0, Math.floor(count));
  if (!n) return 0;
  const read = textCostUsd({ model: STAGES.pictures.model, input: READ.fixedIn + READ.eachIn * n, cached: 0, output: READ.eachOut * n });
  const place = [STAGES.plan.model, STAGES.review.model].reduce((s, model) => s + textCostUsd({ model, input: PLACE.fixedIn + PLACE.eachIn * n, cached: 0, output: PLACE.eachOut * n }), 0);
  return read + place;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** credits (decimals kept: charges are fractional too) for one picture and for the most a clip can carry */
export function picturesTypical(max: number) {
  const one = creditsFor(picturesCostUsd(1));
  const most = creditsFor(picturesCostUsd(max));
  // base + each × n reproduces both ends, so the app can show the figure for the number attached
  const each = max > 1 ? (most - one) / (max - 1) : 0;
  return { base: r2(one - each), each: r2(each), max };
}

/**
 * Secondary overlay video clips (B-roll / PiP): watched once at 1 fps low res (≈ 600 tokens/s,
 * typical 15s clip ≈ 9,000 in + 220 out on STAGES.overlays) plus clarify/plan/review placement tokens.
 */
const OVERLAY_READ = { eachIn: 9500, eachOut: 240 };
const OVERLAY_PLACE = { fixedIn: 950, eachIn: 240, eachOut: 110 };

export function overlaysCostUsd(count: number): number {
  const n = Math.max(0, Math.floor(count));
  if (!n) return 0;
  const read = textCostUsd({ model: STAGES.overlays.model, input: OVERLAY_READ.eachIn * n, cached: 0, output: OVERLAY_READ.eachOut * n });
  const place = [STAGES.assess.model, STAGES.plan.model, STAGES.review.model].reduce(
    (s, model) => s + textCostUsd({ model, input: OVERLAY_PLACE.fixedIn + OVERLAY_PLACE.eachIn * n, cached: 0, output: OVERLAY_PLACE.eachOut * n }),
    0,
  );
  return read + place;
}

export function overlaysTypical(max: number) {
  const one = creditsFor(overlaysCostUsd(1));
  const most = creditsFor(overlaysCostUsd(max));
  const each = max > 1 ? (most - one) / (max - 1) : 0;
  return { base: r2(one - each), each: r2(each), max };
}

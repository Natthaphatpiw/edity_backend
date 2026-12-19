# The AI pipeline

What each model call is for, what it costs, how it is measured, and what the last tuning pass changed. Written 2026-12-11.

Code: `src/ai/gemini.ts` (models, the call wrapper), `src/ai/stages.ts` (one handler per stage), `src/ai/prompts.ts`, `src/routes/ai.ts` (routes, charging). The browser side lives in the web app under `src/lib/ai/`: `pipeline-client.ts` (the order of the calls), `compiler.ts` (plan → timeline), `plan-check.ts`, `pictures.ts`, `picture-layout.ts`, `merge.ts`, `local-planner.ts`.

> **Open on the day this was written.** The Gemini account ran out of prepaid balance during the last eval run (`402 Your prepayment credits are depleted`) and answered again about half an hour later. The eval numbers below were measured before that. The final full eval rerun is still owed (commands under "Rerun"); the real browser run with pictures was done afterwards and is recorded under "The real run".

> **Models changed on 2026-12-12.** Each stage now has one model per quality mode (balanced and pro), on Gemini or OpenAI, with fallbacks across both. `src/ai/models.ts` is the source, env vars are `AI_MODEL_<TIER>_<STAGE>`, and `/admin/settings` shows what the server runs. The "Model (env)" column, the costs and the `AI_REVIEW` notes below are from before that.

## The calls

Every stage is one `POST /v1/ai/<name>` and one line in `credit_ledger` with `kind = <name>`. All calls go through the Interactions API with a JSON schema, `store: false`, at most 65,536 output tokens. A busy model (503, 429, timeout) hands over to `GEMINI_FALLBACK_MODEL` in order. Failed calls cost nothing.

| Stage | Its one job | Who reads the answer | Model (env) | Sees | Thinking | Measured, one call |
| --- | --- | --- | --- | --- | --- | --- |
| `refine` | Turns the creator's words into a brief | analyze, clarify, plan, review | `GEMINI_MODEL_REFINE` gemini-3.8-flash | text, may use `google_search` | low | 4.2k in, 0.9k out, 8 s, $0.013 |
| `analyze` | Watches the footage: what is said and when, scenes, where the face is, pauses, claims, products | clarify, plan, review, the compiler, the plan checks | `GEMINI_MODEL_ANALYZE` gemini-4-hydrogen | video by Files API, medium resolution, 4 fps (3 over 75 s, 2 over 150 s, 1 when only the words matter), one call per 120 s window | medium | 10.6k in, 5.0k out, 21 s, $0.053 (45 s clip) |
| `clarify` | Two calls: what is still unclear (`assess`), then the questions to ask | the questions screen | `GEMINI_MODEL_CLARIFY` gemini-4-hydrogen | text | low | not in the eval; one ledger row: 6.9k in, 4.0k out, 3.4 credits |
| `synthesize` | Answers → preferences | plan, review, the plan checks | same as clarify | text | low | not in the eval |
| `plan` | Writes the edit: kept stretches and every text, caption, sound, zoom, picture | review, the validator, the compiler | `GEMINI_MODEL_PLAN` gemini-4-neon | text (brief, understanding, preferences, style, memory, pictures list) | medium | 19.6k in, 7.4k out, 46 s, $0.156 |
| `review` | Second look at the plan; also the repair call when the validator finds errors | the validator, the compiler | `GEMINI_MODEL_REVIEW` gemini-4-hydrogen | text, the same context plus the plan | medium | 20.7k in, 6.3k out, 47 s, $0.068 |
| `revise` | A follow-up typed in chat → changes to the timeline | the editor | `GEMINI_MODEL_REVISE` gemini-3.8-flash | text (the timeline) | low | one ledger row: 10.1k in, 0.1k out, 1.4 credits |
| `style-reference` | Watches the creator's own finished clip and writes down its style | refine, clarify, plan, review (as preferences), the compiler (text looks) | `GEMINI_MODEL_STYLE`, else the analyze model | video: up to 75 s at 4 fps high resolution, up to 120 s at 3 fps medium, longer at 1.5 fps; first 180 s only | medium | 20.3k in, 5.2k out, 30 to 38 s, $0.064 to $0.07 |
| `pictures` (new) | Reads the creator's own pictures, all in one call | plan and review (as a list), the compiler (layout, crop, length) | `GEMINI_MODEL_PICTURES` gemini-3.5-flash-lite | up to 6 images inline, about 1024 px, high resolution (1,120 tokens each) | low | 5.0k in, 0.5k out, 4.3 s, $0.0028 (4 pictures) |
| `template` | Prompt → template skeleton | the template maker | `GEMINI_MODEL_TEMPLATE`, else the plan model | text | medium | $0.083 to $0.096 (`docs/CREDITS.md`) |
| match (`src/ai/match.ts`) | Ranks creators for an employer's brief | the employer's page | `GEMINI_MODEL_MATCH`, else the clarify model | text | low | not in the eval |
| `image` | Finds or draws an illustration; the search translates the query with the refine model | the compiler | image model, see `.env.example` | text | none | `search` 0.1 credit, a drawn picture 2 to 4 |

The memory and template routes call no model themselves: memory is stored habits that `personal()` adds to refine, clarify, plan and review.

One clip in brief mode is refine, analyze, clarify (two calls), synthesize, plan, review: about $0.41, 35 credits. Plan and review are 55% of that.

**How a run fails.** A busy model moves to the next one. If a stage still fails, the web app falls back to `local-planner.ts` (no model) and says so. A failed picture read is not fatal: the pictures are placed by the clip's rhythm and the user is told once. When the provider refuses the account itself (no balance, billing off, key revoked) the wrapper now stops at once with a 503 that says in Thai that Edity's AI is unavailable for the moment (before, the creator got the generic "server error"), and logs the cause as `[ai:<stage>] … the provider refused this account`, so the reason is one search away in the Vercel logs.

## What was checked in the documentation

Read on 2026-12-11, not from memory: model names and prices (`gemini-4-neon` $3 / $15 per million tokens, `gemini-4-hydrogen` $1.50 / $7.50, `gemini-3.8-flash` $0.75 / $3.75 until 2026-12-31 and $1.50 / $7.50 after, `gemini-3.5-flash-lite` $0.30 / $2.50); thinking tokens are billed as output; an inline image at high resolution is 1,120 tokens; structured output enforces `enum`, `minimum`, `maximum` and `required` but ignores `minLength` and `maxLength`, so text lengths are cut in code; Vercel refuses request bodies over 4.5 MB, so a picture batch is capped at 4.2 MB of base64.

`src/lib/pricing.ts` already prices `gemini-3.8-flash` at $1.50 / $7.50. Until 2026-12-31 that is twice what the provider charges for refine and revise (about half a credit a clip).

## The eval

`scripts/eval/run.ts` runs the real stage handlers on fixed inputs and scores the answers with checks a machine can run (`scripts/eval/checks.ts`). Every model answer is cached on disk (`scripts/eval/.cache`, keyed on stage, model, thinking, prompt, input and schema), so a rerun after a code change costs nothing and a rerun after a prompt change pays only for the calls that changed. `scripts/eval/rescore.ts` scores the plans a past run saved with today's compiler, without any model.

Inputs:

- Footage: `talk.mp4`, 45.1 s, 9:16, made by `make-speech-clip.swift`: synthetic Thai speech with known line times, 14 pauses and fillers (`talk.truth.json`). The clips supplied for testing (`small.mp4`, `big.mp4` and the others) are silent screen recordings of an animated wallpaper: nothing is said and nobody is in frame, so they cannot test cutting, captions or face avoidance.
- References: four finished template previews from the web app (`public/brand/tpl/*.mp4`, 11.6 to 15 s) with the template spec as ground truth for what is on screen.
- Pictures: four made by `make-test-pictures.swift` (an orange, a review screenshot, a promotion sign, a strawberry that the clip never mentions).

The clip, its truth file and the pictures sit in `scripts/eval/media/` (`pictures/` inside it). That folder, the answer cache and the raw answers are not committed; on another machine make the media again with the two `.swift` scripts or point `EVAL_MEDIA` at a folder that has them.

Checks: schema validity and validator errors; every time inside the source; no two texts or pictures on top of each other; text inside the safe area; caption reading speed; cuts inside a spoken line; speech lost, fillers and long pauses kept; average shot length against the reference; share of the reference's traits the plan carries; agreement between two runs of the same input; for pictures: used once, on the words it illustrates, length, overlap, on the face, on captions, on text, off frame; latency, tokens, cost (from `src/lib/pricing.ts`).

### Rerun

```bash
cd edity_backend
# everything (about 12 new calls after today's changes; the rest comes from the cache)
DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/run.ts --label after
# only the style reader, or only the pictures
DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/run.ts --label style --cases none
DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/run.ts --label pictures --cases pics-brief,pics-ref --refs outfit-price
# score saved plans again with today's code, no model
DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/rescore.ts baseline --analyze analyze-3f91e1b5bf1d04b009c7.json
DATABASE_URL=postgres://postgres:local@localhost:54329/edity npx tsx scripts/eval/rescore.ts pictures-plan
```

Flags: `--label`, `--footage`, `--refs a,b|none`, `--cases a,b|none`, `--pictures`, `--pictures-models a,b`, `--plan-only`, `--no-repeat`, `--fresh <stage>`, `--offline` (cache only, fails on a miss). To try a stage on another model, set its env var on the command line (`GEMINI_MODEL_PLAN=gemini-4-hydrogen …`). Always pass `DATABASE_URL` for the local database: `.env` points at production. Results land in `scripts/eval/out/<label>.json`.

## Numbers

41 model calls were used in all, about $3.0.

### Baseline, before any change (16 calls, $1.24)

| | ref-perfume | ref-outfit | brief-captions |
| --- | --- | --- | --- |
| Validator errors, times outside the source | 0, 0 | 0, 0 | 0, 0 |
| Text on text, text outside the safe area, captions too fast | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 |
| Cuts inside a spoken line | 1 of 22 | 1 of 22 | 1 of 22 |
| Fillers kept, long pauses kept | 0 of 0.9 s, 0.96 of 11.2 s | same | same |
| Speech removed (fillers included) | 3.0 of 30.2 s | same | same |
| Reference traits carried over | 0.94 | 0.92 | none asked |
| Average shot, plan against reference | 2.56 s against 2.23 s | 2.56 s against 1.97 s | 2.57 s |
| Plan call | 45.6 s, $0.164 | 47.2 s, $0.180 | 45.5 s, $0.160 |
| Review call | 21.3 s, $0.080 | 94.5 s, $0.047 | 25.9 s, $0.079 |

Two runs of the same plan input agreed completely (same kept stretches, same operations, same texts). The understanding heard 0.91 of the scripted phrases with a mean timing error of 0.03 s (worst 0.48 s) and put no words inside a pause.

The plan cannot follow the reference's cut rhythm on this footage: it is one take, and the plan cuts only where speech pauses. That is the right behaviour, and it is why the shot length does not move toward the reference.

What the machine checks could not see at first, and a careful read of the saved plans found:

1. **Colours the renderer cannot draw.** The style reader returned 15 of 57 colours without `#` (`ffffff`, or with a leading space). The planner copied them, and in one case the reviewer removed the `#` from every colour of a plan. A canvas ignores such a value, so the text is drawn in whatever colour was used last.
2. **A line break typed as `\n`** (two characters) in a product header; the reviewer fixed it, at the price of a full review call.
3. **Text that just appears.** The style reader answers `animationIn: "none"` when it cannot see the entrance, the planner copies it, and the text gets no entrance at all.
4. **Captions landing on a call-to-action** at the same height (seen once pictures were in the plan).

### After, on the same saved plans (code changes only, no new calls)

| Check | Before | After |
| --- | --- | --- |
| Text colours the renderer cannot draw, ref-perfume (draft and final) | 9 | 0 |
| Same, ref-outfit after review | 14 | 0 |
| Line breaks typed as `\n`, brief-captions draft | 1 | 0 |
| Texts with no entrance, ref-perfume | 2 of 8 | 0 of 8 |
| Captions on top of other text, pics-brief | 2 | 0 |
| Everything else in the baseline table | | unchanged |

### The style reader (the call that understands the sample clip)

Mean over the four references, one run each. Two runs of one reference agreed on 0.89 of the traits and 0.85 of the per-role fields, so a difference under about 0.1 is noise.

| | Text found | Time error | Role | Position | Preset | Entrance, exact | Transitions | Filter | Seconds | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline | 1.00 | 0.08 s | 0.78 | 0.79 | 0.53 | 0.43 | 0.33 | 1 of 4 | 30 | $0.068 |
| v1 | 1.00 | 0.08 s | 0.87 | 0.81 | 0.80 | 0.03 | 0.33 | 2 of 4 | 40 | $0.072 |
| v2 | 1.00 | 0.00 s | 0.85 | 0.89 | 0.74 | 0.29 | 0.48 | 2 of 4 | 37 | $0.066 |
| v3 (denser frames) | 1.00 | 0.05 s | 0.85 | 0.82 | 0.69 | 0.16 | 0.48 | 2 of 4 | 59 | $0.084 |
| v4 | 1.00 | 0.00 s | 0.85 | 0.89 | 0.74 | 0.12 | 0.48 | 2 of 4 | 29 | $0.066 |
| **v5, kept** | 1.00 | 0.08 s | **0.94** | 0.84 | **0.85** | 0.21 | 0.33 | 2 of 4 | 38 | $0.073 |

Kept (v5): the prompt now says who reads the answer (a planner that never sees the clip), gives the screen height of each position in percent, describes what every text preset looks like (generated from the preset data, so it cannot drift), and says how to tell a flash, a zoom and a fade apart at a cut and when a clip really has a colour filter. Video settings are as before. Effect: the right preset 0.53 → 0.85, the right role 0.78 → 0.94, position 0.79 → 0.84, filter 1 of 4 → 2 of 4, for about 8 s and $0.005 more a reference.

Did not help:

- **Reading the entrance animation.** Exact matches fell from 0.43 to 0.21 and no prompt version brought them back; the reader answers "none" for most animated text. The loose check added later (same family of motion) gives 0.44 for v5 and has no baseline. Mitigated in code rather than in the prompt: an entrance of "none" from the reader is treated as "not seen", and the text takes the preset's own entrance.
- **Denser frames (v3).** About 7k more input tokens a reference, twice the latency, a quarter more cost, no better reading. Reverted.
- **Lighter input (v2, v4, about 3k fewer input tokens a reference).** Slightly cheaper and as good on position and transitions, but worse on preset and role, which the plan depends on most. Reverted.

### The picture reader (new)

Four pictures in one call, 1024 px JPEG, 556 KB of base64.

| Model | Text read | Invented text | Works small, right | Kind, right | Names the subject | Seconds | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| gemini-4-hydrogen | 1.00 | 0 | 4 of 4 | 4 of 4 | 4 of 4 | 8.1 | $0.0176 |
| gemini-3.5-flash-lite, chosen | 1.00 | 0 | 4 of 4 | 3 of 4 | 4 of 4 | 4.3 | $0.0028 |

The small model called the strawberry "product" where the truth said "food"; both get the same layout, so nothing downstream changes. It also puts the focus point at the centre of every picture, so the crop is centred; pictures with text are never cropped into anyway. It is the default for this stage at a sixth of the price.

### Pictures in the plan (`pics-brief`: the 45 s clip, four pictures)

| | Result |
| --- | --- |
| Placed by the planner | 3 of 4; the strawberry was left out with the reason "the clip never mentions it", repeated in the summary the user reads |
| On the words it illustrates | 3 of 3, mean start error 0.02 s |
| Used more than once, forgotten, unknown ids | 0, 0, 0 |
| Outside the clip, wrong length, overlapping another picture | 0, 0, 0 |
| On captions, on other text, off frame | 0, 0, 0 |
| Where | review screenshot 2.7 to 6.7 s full screen; orange 13.3 to 16.3 s sticker, upper left, 22% wide; promotion sign 23.5 to 26.9 s card, 92% wide, above the captions |
| Cost of the run | pictures $0.0028, plan $0.190 (17.4k in, 9.2k out, 59 s), review $0.080 |

"On the face" is 0 here too, but this footage has no face. Face avoidance is tested only by a geometry exercise without a model (a face at top, middle and bottom with captions on: picture-in-picture, side card and sticker all land clear, and two pictures at once take opposite sides). It has not been seen on real footage of a person.

`pics-ref` (pictures together with a style reference) has not run: the account ran out first.

### What the review call adds

Four plans, each compared before and after review:

| Plan | What the review changed | What the code checks said beforehand |
| --- | --- | --- |
| ref-perfume | one header split into two lines | nothing to fix |
| ref-outfit | removed `#` from every colour (a fault, now repaired in code) | "one product, no product header"; the review did not add one |
| brief-captions | the typed `\n` (now repaired in code) | nothing to fix |
| pics-brief | added a product header | "one product, no product header" |

The review never changed a cut. Its four changes: one header split over two lines, one typed line break repaired, one product header the checks had already asked for, and one fault. With `AI_REVIEW=auto` the web app calls the review only when `checkPlan` (`src/lib/ai/plan-check.ts`) finds something; on these four plans that is two calls saved, about $0.07 or 6 credits each, and 20 to 90 s of waiting. Four plans are thin evidence, so the default stays `always`.

## What changed

**Deterministic, in code (the web app's `src/lib/ai/`):**

- The validator repairs colours (`ffffff`, ` #fff`, `FFFFFF` → `#ffffff`; anything else falls back to the preset's colour) and line breaks typed as `\n`. The style handler on the server cleans the reader's colours the same way.
- A text entrance of "none" from the plan means "not chosen".
- Captions step up out of the way of other text at their height.
- `plan-check.ts`: the machine-testable half of the reviewer's checklist (validator errors, kept length, cuts inside a line, pauses the understanding said to keep, caption, music, sound and illustration choices, product header, disclosure wording, stacked texts, every rule about the user's pictures), plus the claims the creator should know about as warnings.
- Pictures: layout, length, crop, position, size and de-overlap are worked out by code (below).
- Framing (`framing.ts`): scenes carry `keepLeft` / `keepRight` (0 to 1000 of the source width: the face plus whatever is held up). On footage wider than the frame the crop window slides just far enough to keep that whole, exactly at cuts and only for misses over 3% inside a shot. 0 and 0, or no value, is the old centre crop.
- Product cards (`cards.ts`): a card introduces the product for up to 8 s, steps off close-ups and comes back for the recap. It stays up for talks of 15 s or less (25 s with several products), or throughout when the user asks for it in words. The index ("01") is dropped when there is one product.
- `plan-check.ts` also finds notes that all sound and look alike, facts shown without the speaker's own doubt, and a slow opening with a stronger moment later on. With `AI_REVIEW=auto` these can call the review on plans that used to skip it.

**Prompts and schemas:** the style reader (v5 above); a new `PICTURES_SYSTEM` and schema with a tight `kind` enum; a pictures block in the plan and review input, and three optional fields in the plan schema (`pictureId`, `layout`, `skippedPictures`) that are offered only when pictures were handed over. The plan and review system prompts are otherwise untouched: the baseline had nothing wrong that a prompt could fix.

**Settings:** the pictures stage on gemini-3.5-flash-lite at low thinking. No other model or thinking setting changed; the planned test of the planner on gemini-4-hydrogen (half the price of the dearest call) did not run.

## The creator's own pictures

1. **Composer** (`StyleDesk.tsx`): up to 6 JPEG, PNG or WebP, scaled in the browser to 1600 px on the long side. The info dot quotes `credits.typical.pictures` from `GET /v1/ai/status`.
2. **Read** (`POST /v1/ai/pictures`, `src/lib/ai/pictures.ts`): one call for all of them at 1024 px, started while the clip is still being analysed. The answer is written onto each asset (`MediaAsset.picture`), so planning again or revising does not pay again.
3. **Plan:** the planner gets one line a picture (what it shows, its text, kind, orientation, whether it works small) and answers with the moment and a layout, or a reason for leaving it out.
4. **Settle** (`settleUserPictures`): unknown ids and repeats are dropped; a picture the plan forgot is placed on the transcript line it matches best, else spread over the clip at the start of a kept stretch; found or drawn illustrations at the same moment give way; reasons for skipped pictures go into the summary.
5. **Compile** (`compiler.ts`, `picture-layout.ts`): the layout is corrected to what the picture can bear (a screenshot or a chart never becomes a sticker), length follows the text to read within each layout's limits (full 1.5 to 4 s, picture-in-picture and side card 2 to 6 s, sticker 1.2 to 5 s), pictures never overlap in time, a full-screen picture fills the frame only when little is lost, and the others are placed by search over the frame for the spot that covers least of the face band (from the understanding's scenes), the captions, other text and other pictures. A picture nobody read is shown whole, unless it already nearly fills the frame.

No database change: the notes live on the asset in the browser's project, and the charge uses the existing ledger with a new `kind`.

Cost: the read is its own ledger line (`pictures`, measured 0.24 credit for four). The plan and review calls grow by the picture rules (2,356 characters) and 376 characters a picture, which is charged inside those lines. `src/ai/pictures-cost.ts` turns that into the number the composer shows: about 1 credit for one picture, about 2 for six.

## The real run

One full run through the web app on the final code (local API, 2026-12-11, 375 px wide): the 45 s test clip, three pictures (orange, promotion sign, review screenshot), brief mode, the four questions answered with the suggested options.

| Call | Model | Seconds | Tokens in / out (+ thinking) | Credits |
| --- | --- | --- | --- | --- |
| pictures (3) | gemini-3.5-flash-lite | 3.1 | 3,934 / 418 | 0.19 |
| refine | gemini-3.8-flash | 14.6 | 2,396 / 876 | 0.86 |
| analyze | gemini-4-hydrogen | 21.7 | 10,537 / 2,671 + 2,234 | 4.47 |
| clarify (two calls) | gemini-4-hydrogen | 13.8 | 8,758 / 2,029 + 474 | 2.71 |
| synthesize | gemini-4-hydrogen | 4.8 | 3,799 / 457 + 346 | 1.00 |
| plan | gemini-4-neon | 59.8 | 18,133 / 3,602 + 5,597 | 16.35 |
| review | gemini-4-hydrogen | 19.7 | 19,493 / 2,465 + 2,821 | 5.86 |
| **Whole clip** | | about 3 min with the questions | | **31.4** |

The composer had quoted "about 35 credits a clip plus about 1 for 3 pictures". All three pictures were placed on the lines that talk about them (the review screenshot full screen during the texture line, the orange during the scent line, the promotion sign as a card above the call-to-action at the end), and the summary the creator reads says so. The `pictures` read is its own ledger row. The clip came out at 30 s from 45 s with 11 texts and no validator errors.

The same page was also run while the provider refused every call: the creator sees the quick cut from `local-planner.ts`, one line saying some of the work did not succeed and offering to cut again, one line saying the pictures could not be read and were placed by the clip's rhythm, and no charge. The footage upload now answers that refusal with the same plain 503 as the stages (it was a generic 500).

## Text burned into the footage

A cut can throw out a text that is part of the picture (a placeholder, an old price). On 2026-12-19 one of them still flashed for 0.4 s in the saved file: the reader had said the text ended at 3.8 s, it ended at 4.29 s, and the plan cut at 3.85 s.

The times were off because the reader looked at 1.5 pictures a second. Measured on four template previews whose text times are known (31 texts, balanced) and on `talk.mp4` (45 s, pro, two runs each):

| | 1.5 fps | 4 fps |
| --- | --- | --- |
| Text still there after the end it gave, worst | 0.60 s | 0.30 s |
| Text there before the start it gave, worst | 0.33 s | 0.35 s |
| Spoken phrases heard right | 91% | 91% |
| Mean error of the speech times | 0.01 s | 0.01 s |
| Input tokens for 45 s | 10.6k | 19.3k |
| Cost of the call, pro / balanced | $0.108 / $0.051 | $0.123 / $0.070 |

Two things follow:

- `lookFps` in `src/ai/stages.ts` sets the rate from the length of the clip. Clients leave `fps` out; 1 means only the words matter. A window of 121 s at 3 fps took 25 s (balanced) and 39 s (pro).
- `src/shared/ai/cut-text.ts` runs on the final edges of every cut. A text goes out whole, with up to 0.5 s on both sides, when the plan names it in `cutTexts` or when the cut shows it for 0.6 s or less. It stops at words and texts the plan keeps, and what is placed by the clock of the cut moves along. A named text stays when words are spoken over it, or when taking it out would leave less than half of the cut; the summary then says it can still be seen.

Better times were not enough. With the first fix in place, two real runs on the phones still showed the placeholder in full. In one the AI offered to hide the text and keep the picture, and then zoomed in on the jar. In the other the plan left the text out and the plan check asked for it back, because the reader had marked that pause as worth keeping. So:

- The questions, the plan and the review are all told the same thing (`BURNED_IN` in `src/ai/prompts.ts`): the only way to take such a text out is to cut its time out.
- The plan names the texts that must go in `cutTexts`, and the code does the cutting.
- `plan-check.ts` no longer asks for a pause back when a named text is on screen in it.

Six runs from the questions to the finished cut, on the saved readings of the two clips: the first run on `talk_label`, before the change to the plan check, kept both labels. In the other five the placeholder was on screen for 0 s. Then the whole flow on the phones: the saved files had no frame with the placeholder, every other text stayed, and only the two fillers of the spoken clip were gone.

## The editor's newer tools (2026-12-19)

The planner and the chat editor can use every clip tool the web editor has. What they write and how it is compiled is in the web repo's `docs/EDITOR_FORMAT.md` (1.15 and Appendix B); the guide the model reads is sections 11 and 12 of `toolCatalog()`.

- Plan: op `move` (`punch-in`, `punch-out`, `slow-zoom`, `reframe`, `parallax`, with `strength` and `motionBlur`); per segment `speedCurve`, `reverse`, `stabilize`; per script `voice`; `beats` on the music op; `cutout` on an overlay op.
- Chat: the same on clips that are already there, as `set` fields (`speedCurve`, `reverse`, `stabilize`, `motionBlur`, `cutout`, `voice`, `beats`), and `move` through op `add`.
- Reverse, stabilise, voice and beats need the footage itself. The compiler leaves them on the clip as `todo`; the web editor does the work after the cut is on the timeline. `/v1/edit` returns the same `todo`, so a cut made from a phone is finished the next time it is opened on the web.
- The prompts keep all of them off unless the user asks, or the shot is a silent product shot in a lively style. A segment with speech never gets `speedCurve` or `reverse`.

Real run, 2026-12-19, two clips (14 s and 45 s), refine + analyze + plan + review + one chat edit each, about 0.95 USD in all:

| Asked | Plan | Compile |
|---|---|---|
| "ตัดคลิปให้กระชับ พร้อมลง TikTok" | no new tool used (one `zoom`, text, sfx) | no errors, no warnings |
| zoom in on two emphasised words with blur, steady the whole clip, robot voice, soft music with beats marked | `move punch-in` twice with `motionBlur 0.6`, `stabilize 2` on all 7 segments, `voice robot`, music `beats: true` | no errors; 7 clips with `todo`, two with scale keys and blur; in the browser all the work finished by itself (7 clips measured, one voice file shared by 7 sound clips, 36 beats) |
| chat: "กันสั่นคลิปแรกระดับกลาง ใส่เบลอตอนขยับ…" | `set stabilize 2`, `motionBlur 0.4` | applied |
| chat: "ซูมพุ่งเข้าที่วินาทีที่ 3 แล้วเล่นคลิปสุดท้ายถอยหลัง" | `add move punch-in` at 3 s, `set reverse true` on the last clip | applied |

In one of two tries the chat editor did not put the `hero` curve on a clip and asked which part has no speech instead. Not measured: how often the planner reaches for these tools unasked across many clips and styles.

## Not verified

- The final full eval rerun after the last change, `pics-ref` (pictures together with a style reference), and the planner on a cheaper model. The first stopped on the provider's 402; none was rerun afterwards, to leave the balance for production.
- Face avoidance on footage of a real person.
- The plan and review growth for pictures is worked out from prompt sizes, not from a measured pair of runs.

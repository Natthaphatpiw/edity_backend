# Architecture

## Why a separate backend

The web app started as one Next.js project with `/api/ai/*` route handlers. We split it out for three reasons:

1. **Mobile.** An iOS or Android app needs the same API. Route handlers inside the web app tie the API to the web deploy.
2. **Heavy jobs.** Server-side ffmpeg rendering, audio cleanup and Python models (speech-to-text, background removal) need long-running workers and larger machines. Vercel-style functions don't suit them. The Docker image already ships ffmpeg.
3. **Separate release cycles.** Prompt and pricing changes can ship without rebuilding the frontend, and the other way round.

The browser still does what it does best:

- It decodes video, detects silence and renders exports with WebCodecs. The user's footage never leaves the device, except the copy sent to Gemini for analysis.
- It runs the stage-by-stage pipeline (refine → analyze → clarify → plan → review → compile). Each stage is one HTTP call, so the UI can show progress and ask clarifying questions mid-run.

## Shared contracts

The web app owns the TypeScript contracts: the AI schemas, the editor types, the style and template specs, and the API types. `npm run sync:shared` copies them into `src/shared/`. Never edit `src/shared/` by hand; change the web app and re-sync.

The backend owns `src/ai/prompts.ts`, `src/ai/patch-check.ts` and `src/ai/gemini.ts`. These are server-only, and prompt text should not ship to browsers.

## Personal context in the prompts

Two optional inputs shape every planning prompt:

- `styleReference`: a `StyleDNA` read from a clip the creator edited before (`POST /v1/ai/style-reference`). The client sends it with the request.
- `creatorMemory`: looked up server-side from the session token. It contains the default saved style, averaged habits (SFX density, caption mode, music, pacing), user-written notes and the most recent revision requests. The client never sends it.

When these conflict, the prompts resolve them in this order:

1. what the user typed for this clip;
2. the reference clip's style;
3. memory;
4. preset defaults.

## Data

`src/db/store.ts` keeps one JSON document (`data/db.json`). It writes atomically (tmp + rename) and debounces saves by 150 ms. Every route goes through `db.data` and `db.save()`.

**Collections:**

- users, sessions, memory (keyed by user);
- templates, savedTemplates, purchases;
- creators, services, reviews;
- jobs, proposals, orders.

**Moving to Postgres** means replacing `store.ts` with a repository layer. The route logic stays the same. Each collection maps one-to-one to a table. Orders keep events, deliveries and messages as JSONB, or as child tables if they need querying.

## Marketplace rules

The marketplace follows Fastwork's model, adapted for creator work:

1. **Services** have up to three packages (basic / standard / premium). Each package sets a price, delivery days, revision rounds, deliverables and ad-usage rights.
2. **Job board.** A brand posts a job. Creators send offers with a price. Only the poster sees the offers and prices. Accepting an offer creates an order.
3. **Order states:**

   `awaiting_payment → in_progress → draft_submitted ⇄ revision_requested → draft_approved → posted → completed`

   Creator work needs a draft approval before posting, which a plain freelance delivery does not. A post link is then submitted as proof.
4. **Auto-advance.** If the buyer doesn't respond within 72 hours, a submitted draft is approved automatically. The same applies to a submitted post, which is then confirmed. This runs on every read (`sweep`).
5. **Fees.** The buyer pays 5% on top. The creator pays 10%, taken from the payout. Both rates are in `FEES` in the shared types.
6. **Contact details** unlock only after payment. Phone numbers sent in chat before payment are masked.
7. **Disputes** freeze auto-advance.

## Before launch

- [ ] Real auth: LINE Login, Google, or email OTP. Expire sessions, hash tokens at rest, and rate-limit sign-in.
- [ ] Postgres, and object storage for template covers. Covers are currently inline data URLs, capped at 400 KB.
- [ ] Payment provider (Omise or 2C2P, with PromptPay plus cards) and an escrow ledger. Payouts need KYC (Thai ID / bank book).
- [ ] A dispute desk and admin tools.
- [ ] Move the order sweep to a scheduled job.
- [ ] Rate limits per user on the `/v1/ai/*` routes, plus usage metering for credit plans.
- [ ] Moderation for published templates and job posts.
- [ ] Shrink the CORS allow-list to production origins.

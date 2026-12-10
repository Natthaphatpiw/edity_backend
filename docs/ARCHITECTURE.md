# Architecture

## Why a separate backend

The web app started as one Next.js project with `/api/ai/*` route handlers. We split it out for three reasons:

1. **Mobile.** An iOS or Android app needs the same API. Route handlers inside the web app tie the API to the web deploy.
2. **Heavy jobs.** Server-side ffmpeg rendering, audio cleanup and Python models (speech-to-text, background removal) need long-running workers and larger machines. Vercel-style functions don't suit them. The Docker image already ships ffmpeg.
3. **Separate release cycles.** Prompt and pricing changes can ship without rebuilding the frontend, and the other way round.

The browser still does what it does best:

- It decodes video, detects silence and renders exports with WebCodecs. The user's footage never leaves the device, except the copy sent to Gemini for analysis.
- It runs the stage-by-stage pipeline (refine → analyze → clarify → plan → review → compile). Each stage is one call, so the UI can show progress and ask clarifying questions mid-run.

## AI jobs on a queue

A stage can take minutes (video analysis, planning). Run directly, a function sits waiting for Gemini the whole time and the browser keeps the request open; a slow answer can also run into the function's 300-second limit.

With QStash configured (`src/ai/queue.ts`), a stage is a job instead:

1. `POST /v1/ai/jobs` writes a row in `ai_jobs` and triggers an Upstash Workflow run. It answers in well under a second.
2. QStash calls `POST /v1/workflows/ai` once per step. Steps that only touch our data (`context.run`: mark running, read the creator's memory, save the result) take milliseconds.
3. Each Gemini request is a `context.call`: QStash sends it, waits for the answer, and calls back with it. No function runs in the meantime. Model fallbacks work as in `runJson`; when every model is busy, the job sleeps in QStash (free) and tries the chain again.
4. Flow control (`AI_QUEUE_PARALLELISM`) caps how many Gemini calls run at once; the rest wait in QStash.
5. The browser polls `GET /v1/ai/jobs/:id`, and cancels the job when the user cancels. A job QStash never starts within 45 seconds (wrong signing key, unreachable URL) is cancelled and the stage runs directly.

**Retries.** QStash retries a delivery that fails, which only helps when a step failed (database down, QStash unreachable). Step calls go through `step()` in `queue.ts`, which marks those failures for a retry. Any other error comes from the stage code, which would fail the same way on every replay, so it ends the job at once. A step never throws its outcome either (the clip hand-off returns it as a value), so the step is recorded and replays stay in order.

The stage logic lives once in `src/ai/stages.ts` and takes the Gemini runner as a parameter, so the direct routes and the jobs cannot drift apart. Workflow code runs again from the top on every step, so the stage code must decide the same way every time: no clocks or random values between Gemini calls.

The trade-offs: the Gemini API key travels to Upstash in the `context.call` headers (redacted in the Upstash console, along with prompt bodies); every step is a QStash message (a stage is about 5 messages, a full edit roughly 40 to 80); and a job carries its input in every message, so requests over `AI_QUEUE_MAX_BYTES` run directly. Moving off Vercel later does not change any of this: QStash only needs a public URL for `/v1/workflows/ai`.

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

## Illustrations

`POST /v1/ai/image` is the image tool's only server part (`src/ai/images.ts`). The browser calls it once per picture after the plan is reviewed, then stores the result as an ordinary image asset.

- `{ mode: "search", query, look }` looks on Openverse (CC0, public domain and CC BY only). A Thai query is first turned into a 1–3 word English one by a fast Gemini call. Openverse is asked twice, once for CC0 and public domain and once for CC BY, because in a single page Flickr photos that are only *named* after the thing ("Strawberry Fair") crowd out photos of it. Results are scored by how many query words their title and tags contain, plus a bonus when the title's main noun is the query ("Fresh Lychees") and a penalty when it is something else ("Lychee Martini"). With no good match it tries Wikimedia Commons (paintings and engravings excluded for the photo looks). As a last resort it only takes a picture that is actually of the thing; otherwise it answers 404. Downloads must be https, not an IP or localhost, at most 8 MB, and an image content type. The answer includes the credit (title, creator, licence, page, query, look).
- `{ mode: "generate", provider, prompt, look, aspect }` draws with Gemini (`GEMINI_IMAGE_MODEL`, transparent background) or OpenAI (`OPENAI_IMAGE_MODEL`, needs `OPENAI_API_KEY`). A refused prompt answers 422; a missing key 503. The browser then falls back to search.
- `GET /v1/ai/status` reports `images: { search, gemini, openai }` so the app can grey out a provider without a key.

The questions step (`/v1/ai/clarify` with `askIllustrations`) appends fixed picture questions built in `illustrationQuestions` (`src/ai/stages.ts`): which look (or none), who makes the pictures (Gemini, OpenAI or the free library; only providers with a key, and only when the creator allowed AI pictures) and how often (few, some, many). Each look option carries a sample picture per source, so the browser can show Gemini's and OpenAI's own drawings of the same strawberry.

Like every AI route it needs a signed-in user with credits (see Accounts and credits below). A drawn picture is charged at its list price; a search costs only the few tokens of the query translation, and stays available with no credits left. The browser also caps one edit at 8 drawn pictures.

## Accounts and credits

**Sign-in** is Better Auth, running inside the web app (email and password, emailed 6-digit codes through Resend, Google). It writes `users`, `auth_sessions`, `auth_accounts` and `auth_verifications` in this database. This service never sees a password: the web app sends the session token as `Authorization: Bearer …`, and `src/lib/auth.ts` looks it up in `auth_sessions` on every request, so signing out or deleting the row cuts access at once. `users` is shared: Better Auth owns identity (name, email, picture, verified), this service owns `role`, `creator_id`, `status`, `credits`.

**AI routes** (`/v1/ai/*` except `GET /status`, and `POST /v1/uploads`) need a session: 401 with `code: "signin"` otherwise.

**Credits** replace the old daily limits (`src/lib/credits.ts`, `src/lib/pricing.ts`, full reasoning in `docs/CREDITS.md`):

- Every Gemini call reports its token counts. A `Meter` adds them up per request or queued job, prices them at the model's list price, and `charge()` converts USD to credits at `CREDITS_PER_USD` and takes whole credits from `users.credits`. Fractions wait in `users.credit_carry`, so small calls add up fairly instead of rounding up each time.
- Charging happens after the work succeeded. A failed call, a cancelled job or a retry of a queue step costs nothing (`credit_ledger.ref` is unique per job).
- `allow()` runs before the work: `suspended` → 403, no credits → 402 `code: "credits"`. An edit that began with credits may run down to `-CREDITS_OVERDRAFT`, so the last credits never leave a half-made clip; the next edit needs a top-up.
- `status = 'trial'` is never charged. The ledger still records what each call would have cost (`free = true`), so trial usage can be measured.
- New accounts get `CREDITS_SIGNUP_BONUS` once, when the email is verified (`users.signup_bonus_at`).
- `credit_ledger` is the audit trail: one row per charge or grant, with model, tokens and real USD cost. `select public.grant_credits('<email>', <n>, '<note>')` adds credits by hand until payments exist.

`usage_counters` is still used, but only for send limits on sign-in emails (per address and per IP, kept by the web app).

## Data

Everything lives in Supabase Postgres; the schema is `supabase/schema.sql`. The backend connects with `DATABASE_URL` (Transaction pooler, port 6543) through `postgres.js` with prepared statements off, as the pooler requires.

- `src/db/sql.ts`: the client, `tx()` for transactions.
- `src/db/tables.ts`: one column list per table, mapping snake_case rows to the camelCase API types in both directions. Nested data (template specs, packages, order events/deliveries/messages, style DNA) is JSONB.
- **Writes that read first** (order actions, proposals, saves, memory updates) run in one transaction and lock the row with `select … for update`, so two tabs cannot both apply a step.
- **Row Level Security** is on for every table with no policies. Only the backend (the `postgres` role) can read or write. The Supabase anon key sees nothing.

**Tables:** users, auth_sessions, auth_accounts, auth_verifications, auth_rate_limits, credit_ledger, usage_counters; creator_memory, style_profiles; templates, saved_templates, template_purchases; creators, services, reviews; jobs, proposals, orders.

## Files

Files go to Vercel Blob; rows keep only the URL.

- **Public or private store.** Both work; the access mode comes from `BLOB_ACCESS` or one probe write per server start. A private store's URLs do not open in a browser, so `GET /v1/files/<pathname>` (`src/routes/files.ts`) streams those files with Range support. Covers there are public and CDN-cached. Order files need the signed link that `orderView` puts in place of the stored blob URL: HMAC over pathname and expiry, rounded to 12-hour windows so the link stays the same between polls.
- **Template covers.** The web app sends a small data URL; the backend uploads it (`src/lib/blob.ts`) and stores the Blob URL, or the `/v1/files/` URL on a private store. A cover URL from the client is kept only if it is in that template's own folder. Replacing or deleting a template deletes the old blob, and deletes never leave the folder they were meant for.
- **Draft clips attached to orders.** The browser uploads straight to Blob with `@vercel/blob/client`. `POST /v1/uploads` only checks that the user is a party to the order and issues a short-lived client token for `${BLOB_PREFIX}/orders/<orderId>/…`. Large files never pass through this server.
- **Clips for the AI.** Same direct upload, under `${BLOB_PREFIX}/ai/`. `POST /v1/ai/upload` with `{ blobUrl }` (or an `upload` job when the queue is on) checks the URL belongs to this store, streams it into a resumable Gemini upload 8 MB at a time (`src/ai/files.ts`), and deletes the blob. A 1-day expiry removes clips that never got that far. This is how clips over 4.5 MB get past Vercel's request limit.
- **Reference clips for AI analysis** still go to the Gemini Files API (kept 48 hours) and are not stored by Edity.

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

- [x] Real auth: Better Auth in the web app (email and password, email OTP, Google), sessions that expire, rate-limited sign-in.
- [ ] Selling credits: a payment provider and a top-up page. Until then credits are granted by hand (`grant_credits`).
- [x] Postgres (Supabase) and object storage (Vercel Blob) for covers and order files.
- [ ] Versioned migrations (`supabase/migrations/`) once the schema starts changing; `schema.sql` only creates what is missing.
- [ ] Payment provider (Omise or 2C2P, with PromptPay plus cards) and an escrow ledger. Payouts need KYC (Thai ID / bank book).
- [ ] A dispute desk and admin tools.
- [ ] Move the order sweep to a scheduled job.
- [x] Usage metering on the `/v1/ai/*` routes, charged as credits.
- [ ] Moderation for published templates and job posts.
- [ ] Shrink the CORS allow-list to production origins.

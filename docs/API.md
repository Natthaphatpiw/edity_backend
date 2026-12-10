# API

Base URL: `http://localhost:8787` in development.

**Formats.** Request and response bodies are JSON. `POST /v1/ai/upload` also takes `multipart/form-data` for small clips. Errors come back as `{ "error": "<Thai message for the user>", "code"? }` with a 4xx or 5xx status. `code` is `"signin"` (401: sign in first), `"credits"` (402: the account is out of credits) or `"suspended"` (403: AI use is paused for this account).

**Auth.** Sign-in is Better Auth, which runs in the web app (`/api/auth/*` there) and writes `auth_sessions` in the same database. Send that session's token as `Authorization: Bearer <token>`; the web app reads it from `GET /api/auth/get-session` (`session.token`). Routes marked 🔒 return 401 without it. Every `/v1/ai` route except `GET /v1/ai/status` is 🔒 (the AI costs money per call), and so is `POST /v1/uploads`. Other routes work signed out; with a token they add per-user fields such as `saved` and `owned`.

**Credits.** A successful AI call is priced from the tokens it used and taken from `users.credits` (`src/lib/credits.ts`, prices in `src/lib/pricing.ts`, reasoning in `docs/CREDITS.md`). Failed calls cost nothing. An account with `status = 'trial'` is never charged; `status = 'suspended'` cannot use the AI. With no credits left a route answers 402 `code: "credits"`, except that an edit already under way may finish (see `CREDITS_OVERDRAFT`). The web app sends `X-Edity-Run: <id>` on every call of one edit, so they are one line in the history.

## Health

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | `{ ok, service, health, docs }` |
| GET | `/health` | `{ ok, db, dbConfigured, blob, corsOrigins, publicUrl, queue, auth, credits: { perUsd, signupBonus, overdraft }, service, version }`; 503 with `db: false` when Supabase is unreachable. `auth: false` means the Better Auth tables are missing (run `supabase/schema.sql`) |

## AI pipeline: `/v1/ai`

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/status` | → `{ configured, models: {stage: model}, queue, queueMaxBytes, images, credits: { signupBonus, typical } }`. `queue: true` means stages should go through `/jobs`. `typical` is what common work costs in credits (clip, clipWithReference, revise, image, template). The only AI route open signed out |
| POST | `/jobs` | `{ kind, body }` → 202 `{ id, status: "queued" }`. `kind` is a stage name below (its `body` is that stage's body) or `"upload"` (body `{ blobUrl, name, mimeType }`). 503 when the queue is off or QStash refused the job, 413 over `queueMaxBytes`: run the stage directly instead |
| GET | `/jobs/:id` | `{ id, kind, status: queued\|running\|done\|failed, result?, error?, errorStatus? }`. `result` is what the direct route would have answered; `error`/`errorStatus` what it would have failed with. Jobs are visible only to the user who started them; jobs are deleted after a day |
| DELETE | `/jobs/:id` | Stops a job nobody waits for any more; it ends as `failed` with status 499 |
| POST | `/upload` | Hands a video to Gemini Files (kept 48h) → `{ name, uri, mimeType, state }`. Either JSON `{ blobUrl, name, mimeType }` for a clip staged in Blob under `${prefix}/ai/` (streamed to Gemini, then deleted from Blob), or multipart `file`, `name`, `mimeType` for clips under 4.5 MB. Waits up to 45 s for processing; if `state` is still `PROCESSING`, poll `/files/:id` |
| GET | `/files/:id` | `{ name, uri, mimeType, state }` for `files/<id>`; use the file once `state` is `ACTIVE`. 422 when Gemini could not process it |
| POST | `/refine` | `{ prompt, context, styleReference? }` → `{ brief, model }` |
| POST | `/analyze` | `{ file, assetName, start, end, duration, silences, brief, fps? }` → `{ analysis, model }` |
| POST | `/clarify` | `{ prompt, brief, understanding, styleReference? }` → `{ assessment, clarify: {intro, questions}, models }` |
| POST | `/synthesize` | `{ prompt, clarify, answers, extraNote?, videoSummary? }` → `{ preferences, model }` |
| POST | `/plan` | `{ brief, understanding, project, preferences?, request?, styleReference? }` → `{ script, model }` |
| POST | `/review` | `{ brief, understanding, script, preferences?, errors?, styleReference? }` → `{ script, model }` |
| POST | `/revise` | `{ request, timeline, brief? }` → `{ result, model }` |
| POST | `/style-reference` | `{ file, name, duration, note? }` → `{ dna: StyleDNA, model }` |
| POST | `/template` | `{ prompt, aspectRatio?, seconds?, base? }` → `{ spec: TemplateSpec, model }` |

**Queued or direct.** Every stage route below also runs as a job (same body, same result). The web app uses jobs when `/status` says `queue: true`, so no request stays open while Gemini works. `POST /v1/workflows/ai` is the endpoint QStash calls for those jobs; it accepts only requests signed by QStash.

**Personal context.** `refine`, `clarify`, `plan` and `review` also receive the creator's memory, looked up server-side.

## Account: `/v1/auth`, `/v1/credits`

Signing in and out, passwords, email codes and Google all happen in the web app (Better Auth). These routes are the backend's view of the signed-in account.

| Method | Path | Body → Response |
| --- | --- | --- |
| GET 🔒 | `/v1/auth/me` | → `{ user, creator?, welcomeCredits? }`. `user` has `status` (`standard` \| `trial` \| `suspended`) and `credits`. The first call after the email is verified grants the sign-up credits and returns `welcomeCredits` that one time. A creator gets a profile on first call |
| PATCH 🔒 | `/v1/auth/me` | `{ name?, role?, creator?: { bio, city, categories, platforms } }` → `{ user, creator? }` |
| GET 🔒 | `/v1/credits` | `?run=<id>` optional → `{ credits, status, free, typical, runSpent? }`. `runSpent` is what that edit has used; on a trial account it is what the edit would have cost |
| GET 🔒 | `/v1/credits/history` | → `{ entries: [{ id, at, what, credits, free, note? }] }`, newest first, one entry per edit. `what` is `clip`, `template`, `revise`, `image`, `style`, `grant` or `other` |

## Creator memory: `/v1/me/memory` 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | Full `CreatorMemory` |
| DELETE | `/` | Forget everything |
| POST | `/styles` | `{ dna, name?, sourceName?, makeDefault? }` saves a reference style |
| PATCH | `/styles/:id` | `{ name?, isDefault? }` |
| DELETE | `/styles/:id` | |
| POST | `/edits` | `{ preferences, summary? }`; call after each finished AI edit to update habits |
| POST | `/events` | `{ kind, text }`, e.g. a chat revision request |
| PUT | `/notes` | `{ notes: string[] }`, rules the user writes themself ("ไม่ชอบเสียงดัง") |

## Templates: `/v1/templates`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/?category&q&sort=popular\|new\|free\|paid` | `{ items, total }` |
| GET 🔒 | `/mine` | `{ made, saved, bought, earnings }` |
| GET | `/:id` | `{ template, related }` |
| POST 🔒 | `/` | `{ spec, title?, description?, price?, cover?, publish?, fromAI? }` |
| PATCH 🔒 | `/:id` | Author only |
| DELETE 🔒 | `/:id` | Author only |
| POST | `/:id/use` | `{ spec, template }`; 402 if paid and not bought |
| POST 🔒 | `/:id/purchase` | Simulated payment |
| POST 🔒 | `/:id/save` | Toggles |

## Marketplace: `/v1/market`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/meta` | Categories, platforms, fees |
| GET | `/services?q&category&platform&minFollowers&maxPrice&verified=1&sort=recommended\|rating\|orders\|price_asc\|price_desc` | `ServiceCard[]` |
| GET | `/services/:id` | `{ service, creator, reviews, more, similar }` |
| GET | `/creators/:idOrHandle` | `{ creator, services, reviews, templates }` |
| POST 🔒 | `/orders` | `{ serviceId, tier, note? }`; the order starts at `awaiting_payment` |
| GET 🔒 | `/orders` | Orders where you are the buyer or the creator |
| GET 🔒 | `/orders/:id` | `{ order, party, actingAsDemoCreator, creator, contact? }` |
| POST 🔒 | `/orders/:id/actions` | `{ action, note?, link? }`, where `action` is one of `pay`, `submit_draft`, `request_revision`, `approve_draft`, `submit_post`, `confirm_post`, `cancel`, `dispute` |
| POST 🔒 | `/orders/:id/messages` | `{ text, as?: "creator" }` |
| POST 🔒 | `/orders/:id/review` | `{ scores: {response, service, skill, value}, text }`; buyer only, after completion |
| GET | `/jobs?q&category&platform` | Open jobs |
| GET 🔒 | `/jobs/mine` | `{ posted, offered }` |
| GET | `/jobs/:id` | `{ job, isOwner, proposals }`; offers are visible to the poster, or to the creator who sent them |
| POST 🔒 | `/jobs` | Post a job |
| POST 🔒 | `/jobs/:id/close` | |
| POST 🔒 | `/jobs/:id/proposals` | Creator accounts only: `{ message, price, days }` |
| POST 🔒 | `/jobs/:id/proposals/:pid/accept` | Poster only; creates an order |

## Files in a private store: `/v1/files`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/<pathname>` | Streams a file from a private Blob store; forwards `Range`. Covers (`${prefix}/templates/…`) are public and cached. Other files need `?exp=…&sig=…`, which the API adds to order delivery links (valid 12 to 24 hours); 403 without it |

## File uploads: `/v1/uploads`

Files go straight from the browser to Vercel Blob. Use `upload()` from `@vercel/blob/client` with `handleUploadUrl` set to this route and the Bearer token (if any) in `headers`. `clientPayload` says what the file is for:

- `JSON.stringify({ orderId })`: a draft clip or image for an order (signed in)
- `JSON.stringify({ kind: "ai" })`: a clip for the AI, then `POST /v1/ai/upload` with the resulting URL as `blobUrl` (signed in, like the AI routes)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/status` | `{ ready, access, maxBytes, prefix }`; `ready` is false until `BLOB_READ_WRITE_TOKEN` is set. Pass `access` (`public` or `private`) to `upload()`: it must match the store |
| POST 🔒 | `/` | Vercel Blob `handleUpload` body. The pathname must start with `${prefix}/orders/<orderId>/`, and the user must be the buyer or the creator on that order. Video or image, up to 500 MB. Returns a client token. Submit the resulting URL as the `link` of `submit_draft`. With `{ kind: "ai" }`: pathname under `${prefix}/ai/`, video only, up to 500 MB, expires after 1 day |

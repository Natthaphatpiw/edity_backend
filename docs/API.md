# API

Base URL: `http://localhost:8787` in development.

**Formats.** Request and response bodies are JSON, except `POST /v1/ai/upload`, which takes `multipart/form-data`. Errors come back as `{ "error": "<Thai message for the user>" }` with a 4xx or 5xx status.

**Auth.** Send `Authorization: Bearer <token>` with a token from `POST /v1/auth/demo`. Routes marked 🔒 return 401 without it. All other routes work signed out; with a token they add per-user fields such as `saved` and `owned`.

## Health

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | `{ ok, service, health, docs }` |
| GET | `/health` | `{ ok, db, dbConfigured, blob, corsOrigins, service, version }`; 503 with `db: false` when Supabase is unreachable |

## AI pipeline: `/v1/ai`

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/status` | → `{ configured, models: {stage: model} }` |
| POST | `/upload` | multipart `file`, `name`, `mimeType` → `{ name, uri, mimeType }` (Gemini Files, kept 48h) |
| POST | `/refine` | `{ prompt, context, styleReference? }` → `{ brief, model }` |
| POST | `/analyze` | `{ file, assetName, start, end, duration, silences, brief, fps? }` → `{ analysis, model }` |
| POST | `/clarify` | `{ prompt, brief, understanding, styleReference? }` → `{ assessment, clarify: {intro, questions}, models }` |
| POST | `/synthesize` | `{ prompt, clarify, answers, extraNote?, videoSummary? }` → `{ preferences, model }` |
| POST | `/plan` | `{ brief, understanding, project, preferences?, request?, styleReference? }` → `{ script, model }` |
| POST | `/review` | `{ brief, understanding, script, preferences?, errors?, styleReference? }` → `{ script, model }` |
| POST | `/revise` | `{ request, timeline, brief? }` → `{ result, model }` |
| POST | `/style-reference` | `{ file, name, duration, note? }` → `{ dna: StyleDNA, model }` |
| POST | `/template` | `{ prompt, aspectRatio?, seconds?, base? }` → `{ spec: TemplateSpec, model }` |

**Personal context.** When a session token is present, `refine`, `clarify`, `plan` and `review` also receive the creator's memory, looked up server-side.

## Auth: `/v1/auth`

| Method | Path | Body → Response |
| --- | --- | --- |
| POST | `/demo` | `{ name?, email, role: "creator" \| "brand" }` → `{ token, user }` |
| GET 🔒 | `/me` | → `{ user, creator? }` |
| PATCH 🔒 | `/me` | `{ name?, role?, creator?: { bio, city, categories, platforms } }` → `{ user, creator? }` |
| POST | `/logout` | revokes the token |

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

## File uploads: `/v1/uploads`

Draft clips and images attached to an order go straight from the browser to Vercel Blob. Use `upload()` from `@vercel/blob/client` with `handleUploadUrl` set to this route, the Bearer token in `headers`, and `clientPayload: JSON.stringify({ orderId })`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/status` | `{ ready, maxBytes, prefix }`; `ready` is false until `BLOB_READ_WRITE_TOKEN` is set |
| POST 🔒 | `/` | Vercel Blob `handleUpload` body. The pathname must start with `${prefix}/orders/<orderId>/`, and the user must be the buyer or the creator on that order. Video or image, up to 500 MB. Returns a client token. Submit the resulting URL as the `link` of `submit_draft` |

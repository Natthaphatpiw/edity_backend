# API

Base URL: `http://localhost:8787` in development.

**Formats.** Request and response bodies are JSON. `POST /v1/ai/upload` also takes `multipart/form-data` for small clips. Errors come back as `{ "error": "<Thai message for the user>", "code"? }` with a 4xx or 5xx status. `code` is `"signin"` (401: sign in first), `"credits"` (402: the account is out of credits), `"plan"` (402: the plan does not include this), `"storage"` (413: the video library is full), `"payments_closed"` (503: this server takes no money), `"slip"` (409: that transfer already paid for something) or `"suspended"` (403: AI use is paused for this account).

**Auth.** Sign-in is Better Auth, which runs in the web app (`/api/auth/*` there) and writes `auth_sessions` in the same database. Send that session's token as `Authorization: Bearer <token>`; the web app reads it from `GET /api/auth/get-session` (`session.token`). Routes marked 🔒 return 401 without it. Every `/v1/ai` route except `GET /v1/ai/status` is 🔒 (the AI costs money per call), and so is `POST /v1/uploads`. Other routes work signed out; with a token they add per-user fields such as `saved` and `owned`.

**Credits.** A successful AI call is priced from the tokens it used and taken from `users.credits` (`src/lib/credits.ts`, prices in `src/lib/pricing.ts`, reasoning in `docs/CREDITS.md`). Failed calls cost nothing. An account with `status = 'trial'` is never charged; `status = 'suspended'` cannot use the AI. With no credits left a route answers 402 `code: "credits"`, except that an edit already under way may finish (see `CREDITS_OVERDRAFT`). The web app sends `X-Edity-Run: <id>` on every call of one edit, so they are one line in the history.

**Lists.** Every list that can grow answers `{ items, nextCursor, total }` and takes `?limit=` and `?cursor=<nextCursor>` (`src/lib/page.ts`). `total` is how many rows match, not how many were sent; `nextCursor` is null on the last page. Without `limit` a list sends as many rows as it did before there were pages: 300 jobs, services and videos, 200 creators, orders and review links, 100 campaigns, invitations, payouts and style packs, 50 reviews, deal links, inquiries and packs, 500 templates, 400 sounds, 40 credit lines. A cursor of another list or sort order is a 400 with `code: "cursor"`. Details: `docs/MOBILE_API.md` 1.6.

## Health

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | `{ ok, service, health, docs }` |
| GET | `/health` | `{ ok, db, dbConfigured, blob, corsOrigins, publicUrl, queue, auth, credits: { perUsd, signupBonus, overdraft }, service, version }`; 503 with `db: false` when Supabase is unreachable. `auth: false` means the Better Auth tables are missing (run `supabase/schema.sql`) |

## AI pipeline: `/v1/ai`

**Going on with an edit.** The app runs an edit stage by stage and can be closed at any moment. A call that names its place (`X-Edity-Run` plus `step` in `POST /jobs`, or the header `X-Edity-Step` on a direct stage; `X-Edity-Project` is optional) is kept for 7 days and is never done or charged twice. The same step asked for again:

- is done: the same answer, at no cost, also with no credits left
- is under way: `POST /jobs` gives its id; a direct stage answers 409 `{ code: "running", id }`. Poll `/jobs/:id`
- failed, was cancelled, or is past its 7 days (a clip handed to Gemini: 46 hours): it runs anew

The body is not compared: a step name stands for one question within a run, and an app that asks something else uses another name or another run. Step names are up to 160 characters of `A-Z a-z 0-9 _ . : @ / -`.

| Method | Path | Body → Response |
| --- | --- | --- |
| GET | `/status` | → `{ configured, models: {stage: model}, queue, queueMaxBytes, images, review, credits: { signupBonus, typical } }`. `queue: true` means stages should go through `/jobs`. `resume: true` means a call may name its step, so an edit can go on after the app was closed (below; `false` until `supabase/migrations/2026-12-18-ai-job-resume.sql` has run). `review` is `"always"` or `"auto"` (env `AI_REVIEW`): with `auto` the web app asks for `/review` only when its own checks find something in the plan. `typical` is what common work costs in credits (clip, clipWithReference, revise, image, template) plus `pictures: { base, each, max }`: handing over n of the creator's own pictures adds about `base + each × n` credits, up to `max` pictures. The only AI route open signed out |
| GET | `/jobs` | The signed-in user's own jobs, newest first → `{ jobs: [{ id, kind, status, runId?, step?, projectId?, createdAt, updatedAt, expiresAt, resultPath?, credits, free, error?, errorStatus? }], keepDays: 7, nextBefore? }`. `?run=` one edit, `?project=` one editor project, `?limit=` (50, at most 100), `?before=<nextBefore>` the next page. `resultPath` is there once the job is done; `credits` is what it cost (0 while it runs and when it failed) |
| POST | `/jobs` | `{ kind, body, step?, projectId? }` → 202 `{ id, status: "queued" }`. With `step` and `X-Edity-Run`, a job that already does this step is answered instead: 200 `{ id, status }`. `kind` is a stage name below (its `body` is that stage's body) or `"upload"` (body `{ blobUrl, name, mimeType }`). 503 when the queue is off or QStash refused the job, 413 over `queueMaxBytes`: run the stage directly instead |
| GET | `/jobs/:id` | `{ id, kind, status: queued\|running\|done\|failed, result?, error?, errorStatus? }`. `result` is what the direct route would have answered; `error`/`errorStatus` what it would have failed with. Jobs are visible only to the user who started them, for 7 days; after that 404 |
| DELETE | `/jobs/:id` | Stops a job nobody waits for any more; it ends as `failed` with status 499 |
| POST | `/upload` | Hands a video to Gemini Files (kept 48h) → `{ name, uri, mimeType, state }`. Either JSON `{ blobUrl, name, mimeType }` for a clip staged in Blob under `${prefix}/ai/` (streamed to Gemini, then deleted from Blob), or multipart `file`, `name`, `mimeType` for clips under 4.5 MB. Waits up to 45 s for processing; if `state` is still `PROCESSING`, poll `/files/:id` |
| GET | `/files/:id` | `{ name, uri, mimeType, state }` for `files/<id>`; use the file once `state` is `ACTIVE`. 422 when Gemini could not process it |
| POST | `/refine` | `{ prompt, context, styleReference? }` → `{ brief, model }` |
| POST | `/analyze` | `{ file, assetName, start, end, duration, silences, brief, fps? }` → `{ analysis, model }` |
| POST | `/clarify` | `{ prompt, brief, understanding, styleReference? }` → `{ assessment, clarify: {intro, questions}, models }` |
| POST | `/synthesize` | `{ prompt, clarify, answers, extraNote?, videoSummary? }` → `{ preferences, model }` |
| POST | `/pictures` | `{ pictures: [{ id, name?, width?, height?, data, mimeType }], about? }` → `{ pictures: [{ id, info }], model }`. Reads the creator's own pictures in one call: up to 6, JPEG/PNG/WebP, `data` is base64 without the `data:` prefix, all of them together under 4.2 MB of base64 (the web app sends about 1024 px JPEGs). `info` is `PictureInfo`: `description` (one line), `shows`, `text` (what is written in it), `kind` (product, food, person, screenshot, chart, document, promo, before-after, logo, scenery, other), `orientation` (from the pixels), `readsSmall`, `focusX`, `focusY`. 400 when no picture is readable, 413 when the batch is too large. Charged as its own ledger line, kind `pictures`; the web app keeps the answer on the asset, so it is paid once |
| POST | `/plan` | `{ brief, understanding, project, preferences?, request?, styleReference?, userPictures? }` → `{ script, model }`. With `userPictures` (`[{ id, name, width, height, description, shows, text, kind, orientation, readsSmall }]`) the plan may hold image ops with `pictureId` and `layout` (`full`, `pip`, `side`, `sticker`) and `skippedPictures: [{ pictureId, reason }]` for a picture it chose not to use. The plan gives the moment and the layout; position, size, crop and length are worked out by the web app's compiler |
| POST | `/review` | `{ brief, understanding, script, preferences?, errors?, styleReference?, userPictures? }` → `{ script, model }` |
| POST | `/revise` | `{ request, timeline, brief? }` → `{ result, model }` |
| POST | `/style-reference` | `{ file, name, duration, note? }` → `{ dna: StyleDNA, model }` |
| POST | `/template` | `{ prompt, aspectRatio?, seconds?, base? }` → `{ spec: TemplateSpec, model }` |

| POST | `/image` | `{ mode: "search", query, look }` or `{ mode: "generate", provider, prompt, look, aspect }` → `{ image }`. Never queued. A `generate` call that names its step is kept for 7 days like a stage; its file then lies in Blob under `ai-made/<user>/`, which no address opens |
| GET | `/preview` | `{ available, nextAt }`: may this account cut 15 seconds free now? Only a verified account with no credits left, once every 30 days |
| POST | `/preview` | Opens the free preview for the run named in `X-Edity-Run`. The calls of that run are free for two hours or until they cost `PREVIEW_MAX_USD`, then answer 402 |

**Queued or direct.** Every stage route below also runs as a job (same body, same result). The web app uses jobs when `/status` says `queue: true`, so no request stays open while Gemini works. `POST /v1/workflows/ai` is the endpoint QStash calls for those jobs; it accepts only requests signed by QStash.

**Personal context.** `refine`, `clarify`, `plan` and `review` also receive the creator's memory, looked up server-side.

## Account: `/v1/auth`, `/v1/credits`

Signing in and out, passwords, email codes and Google all happen in the web app (Better Auth). These routes are the backend's view of the signed-in account.

| Method | Path | Body → Response |
| --- | --- | --- |
| GET 🔒 | `/v1/auth/me` | → `{ user, creator?, welcomeCredits? }`. `user` has `status` (`standard` \| `trial` \| `suspended`), `credits`, and `plan` (`free` \| `pro`, with `planUntil`). A paid plan's monthly credits are added here when they fall due. The first call after the email is verified grants the sign-up credits and returns `welcomeCredits` that one time. A creator gets a profile on first call |
| PATCH 🔒 | `/v1/auth/me` | `{ name?, role?, creator?: { bio, city, categories, platforms } }` → `{ user, creator? }`. The web app now sends only `name`; the creator profile is edited through `/v1/hub/profile` |
| GET 🔒 | `/v1/credits` | `?run=<id>` optional → `{ credits, status, free, typical, runSpent? }`. `runSpent` is what that edit has used; on a trial account it is what the edit would have cost |
| GET 🔒 | `/v1/credits/history` | → `{ items: [{ id, at, what, credits, free, note? }], nextCursor, total }`, newest first, one entry per edit (`entries` holds the same rows, for apps from before pages). `what` is `clip`, `template`, `revise`, `image`, `style`, `match`, `grant` or `other` |

| GET 🔒 | `/v1/me/waiting` | → `{ hub, employer, employerOrders, employerOffers, invites, inquiries, notices }`: what needs an answer from this person, in one call. `employer` is the two after it together |
| GET 🔒 | `/v1/me/notices` | `Paged<Notice>`, not read yet, newest first: something they posted was taken down, or put back |
| POST 🔒 | `/v1/me/notices/:id/read` | |
| POST 🔒 | `/v1/me/delete` | `{ confirm: "DELETE" }` → `{ ok }`. Deletes the account for good (`src/lib/delete-account.ts`). 400 with code `orders` while an order is open on either side, `money` while a payout, a slip check or a refund is pending. The `users` and `creators` rows stay, emptied, because orders, reviews and payments hang on them; the address can sign up again, without a second welcome bonus, invite bonus or early free preview |

## Creator memory: `/v1/me/memory` 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | Full `CreatorMemory` |
| DELETE | `/` | Forget everything |
| POST | `/styles` | `{ dna, name?, sourceName?, makeDefault? }` saves a reference style. The free plan holds 1 and Pro 30 (402, code `plan`); styles got from a style pack do not count |
| PATCH | `/styles/:id` | `{ name?, isDefault? }` |
| DELETE | `/styles/:id` | |
| POST | `/edits` | `{ preferences, summary? }`; call after each finished AI edit to update habits |
| POST | `/events` | `{ kind, text }`, e.g. a chat revision request |
| PUT | `/notes` | `{ notes: string[] }`, rules the user writes themself ("ไม่ชอบเสียงดัง") |
| PUT | `/enabled` | `{ enabled: boolean }` → `CreatorMemory`. While off, the AI stages get no memory at all (saved default style included) and `/edits` and `/events` record nothing. What is stored stays, and `DELETE /` leaves the switch where it is |

## Report and block: `/v1/safety` 🔒

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/reports` | `ReportRequest` → `{ ok, blocked }`. `target` is `user`, `message` (also send `orderId`), `job`, `service`, `review`, `template` or `style_pack`; `reason` is a key of `REPORT_REASONS`; `note` up to 1,000 characters; `block: true` also blocks the person behind it. What was reported is copied as it is at that moment. Reporting the same thing again while the first report is open updates it. 40 a day |
| GET | `/blocks` | `{ items: BlockedPerson[], total }`, newest first, not capped |
| POST | `/blocks` | `{ id }`: a creator profile's id (`Order.creatorId`, `CreatorCard.id`) or an account's id (`Order.buyerId`, `JobPost.ownerId`) → `{ block }`. 400 for a sample profile, which has no account |
| DELETE | `/blocks/:id` | The block's own id → `{ ok }` |

What a block does is in `docs/ARCHITECTURE.md`, "Report and block". Needs `supabase/migrations/2026-12-18-report-block.sql`. Something an admin took down cannot be reported again (404).

## Templates: `/v1/templates`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/?category&q&sort=recommended\|popular\|new\|free\|paid` | `{ items, total }`. `recommended` (the default) lists Edity's own templates first, newest first, then the rest by uses |
| GET 🔒 | `/mine` | `{ made, saved, bought, earnings }` |
| GET | `/:id` | `{ template, related }`. One that was taken down (`removedAt`) or unpublished opens for its author and for accounts that unlocked it with credits, and 404 for the rest. A paid template the caller has not opened comes as an outline, here and in every list: shots, words on screen and song, without the timing, motion, text styles, effects and stickers |
| POST 🔒 | `/` | `{ spec, title?, description?, price?, cover?, publish?, fromAI? }` |
| PATCH 🔒 | `/:id` | Author only |
| DELETE 🔒 | `/:id` | Author only |
| POST | `/:id/use` | `{ spec, template }`. A paid template opens for its author, for Pro, and for accounts that unlocked it; otherwise 402 |
| POST 🔒 | `/:id/unlock-credits` | Opens one paid template for good, for 10 to 15 credits (12 unless the template says otherwise); a second press costs nothing |
| POST 🔒 | `/:id/export` | A clip made with it was finished. Counts once per member, template and month, for Pro members only; royalties are shared from this |
| POST 🔒 | `/:id/save` | Toggles |

## Sound library: `/v1/sounds`

Music and sound effects the editor offers on top of its built-in set. Public, read-only. Every
file is public domain (CC0); each row keeps the licence, the author and the source page. The
files are in Blob under `${prefix}/sounds/`; on a private store the row holds the path
(`/v1/files/…`) and this route puts the API's own address in front of it. The rows must point at
the prefix of the environment that reads them: run the script with that environment's
`BLOB_PREFIX` (production: `BLOB_PREFIX=edity npm run db:sounds -- --files <folder>`). `data/sounds.json` is
the list, and `npm run db:sounds` (see `scripts/sounds.ts`) stores the files and writes the rows.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/?kind=music\|sfx&category&q` | `{ items, total }`; each item has `id, kind, title, label, category, tags, duration, url, licence, author, sourceName, sourceUrl` |

## Marketplace: `/v1/market`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/meta` | Categories, platforms, fees |
| GET | `/services?q&category&platform&minFollowers&maxPrice&verified=1&sort=recommended\|rating\|orders\|price_asc\|price_desc` | `Paged<ServiceCard>`: published services of published profiles |
| GET | `/services/:id` | `{ service, creator, reviews, reviewsPage, more, similar, mine }`; a draft or paused service is returned to its owner only |
| GET | `/creators?q&category&platform&style&deal&minFollowers&maxPrice&open=1&verified=1&sort=recommended\|followers\|rating\|new\|price_asc` | `{ items: CreatorCard[], total }`, published profiles only. `saved` is set on each card when signed in; `rateFrom` falls back to the cheapest package |
| GET | `/creators/:idOrHandle` | `{ creator, services, reviews, reviewsPage, templates, mine, saved? }`. A draft profile is returned to its owner only. Contact details are never part of `creator` |
| GET | `/creators/:idOrHandle/reviews` | `Paged<Review>`, newest first; goes on from `reviewsPage.nextCursor` |
| POST 🔒 | `/orders` | `{ serviceId, tier, note?, editableHandoff? }`; the order starts at `awaiting_payment` |
| GET 🔒 | `/deals` | The creator's own deal links (a client they brought) |
| POST 🔒 | `/deals` | Makes one: title, price, days, deliverables, rights. The client opens `/deal/<token>` |
| POST 🔒 | `/deals/:id/cancel` | |
| GET | `/deals/:token` | What the client reads before saying yes; no account ids |
| POST 🔒 | `/deals/:token/accept` | The client agrees → an order with `isByoc`: 0% from the buyer, 2% from the creator |
| GET 🔒 | `/orders?side=buyer\|creator&state=waiting\|moving\|done\|open\|finished\|drafting&sort=turn\|activity` | `OrdersPage`: orders where you are the buyer or the creator, with `counts` over all of them. `waiting` means the next step is yours (`buyerMoves`, `creatorMoves` in `src/lib/orders.ts`) |
| GET 🔒 | `/orders/:id/messages` | `Paged<OrderMessage>`, backwards from the newest; the messages of a page come oldest first |
| GET 🔒 | `/orders/:id?messages=40` | `{ order, messagesPage, party, actingAsDemoCreator, creator, contact? }`. Once the order is paid, the buyer's `contact` also carries the creator's `line`, `phone` and `email` from Creator Hub |
| POST 🔒 | `/orders/:id/actions` | `{ action, note?, link? }`, where `action` is one of `pay` (sample creators and test mode only; real orders are paid through `/v1/payments`), `accept_terms`, `set_tracking` (`trackingNo`, `carrier`), `confirm_received`, `submit_draft`, `request_revision`, `approve_draft`, `submit_post`, `confirm_post`, `submit_spark_code` (`sparkCode`), `handoff_project` (`editableProject`), `cancel`, `dispute` |
| POST 🔒 | `/orders/:id/messages` | `{ text, as?: "creator" }` |
| POST 🔒 | `/orders/:id/review` | `{ scores: {response, service, skill, value}, text }`; buyer only, after completion |
| GET | `/jobs?q&category&platform` | Open jobs. Every job carries `images`, `employer` (`id, name, logo, kind, verified` of who posted it) and `applied` when this creator already sent an offer (`src/lib/jobs.ts`) |
| GET 🔒 | `/jobs/mine` | `{ posted, offered }` |
| GET | `/jobs/:id` | `{ job, isOwner, proposals, employer? }`; offers are visible to the poster, or to the creator who sent them. `employer` is the poster's public profile (`EmployerPublic`, no contact details). `job.fixedPrice` is set when the post belongs to a campaign paid from a pack |
| POST 🔒 | `/jobs` | Post a job: the earlier fields plus `dealType`, `referenceUrl?`, `creatorsWanted` (1–50), `usageRights`, `sendsProduct`, `images` (up to 4, uploaded with kind `image`). The first post creates the account's employer profile from `brandName`; after that the name comes from the profile |
| POST 🔒 | `/jobs/:id/close` | |
| POST 🔒 | `/jobs/:id/proposals` | `{ message?, price, days }` (days 1 to 90; the profile goes with it, so a message is optional). On a pack campaign the price must be the pack's. Needs a published creator profile (403, code `profile`); the account's `role` no longer matters |
| POST 🔒 | `/jobs/:id/proposals/:pid/accept` | Poster only; creates an order. Works on a closed post too: closing stops new offers, not the choice among those already sent |

## Creator Hub: `/v1/hub` 🔒

A creator's own workspace. Everything here reads and writes the signed-in account's rows only.
One account can hold both a creator profile and an employer profile; `role` only records which
side it started on.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/overview` | `HubOverview`: profile status and what is missing, services published and in draft, offers waiting, orders in progress and waiting on the creator, open jobs in the creator's categories |
| GET | `/profile` | `{ creator?, contact, missing }` (`HubProfile`). `missing` lists what stops publishing: `name`, `bio` (40+ characters), `categories`, `platforms` |
| PUT | `/profile` | Any of `name, handle, tagline, bio, city, avatar, categories` (≤ 4)`, styles` (≤ 4)`, dealTypes, rateFrom, availability, platforms[{ platform, followers, avgViews, url? }], audience{ femalePct, ages, note }, contact{ line, phone, email }, publish?` → `HubProfile`. `publish: true` with something missing is 400, code `incomplete`. A profile saved without a required field goes back to draft. Pictures must be files uploaded through `/v1/uploads` (`kind: "image"`), a `/brand/…` path, or the sign-in picture |
| GET | `/handle?value=` | `HandleCheck`: whether a page address can be used, while it is typed |
| PUT | `/portfolio` | `{ items: PortfolioItem[] }` (≤ 12) → `HubProfile`. `videoUrl` must be a clip in the account's video library |
| GET | `/services` | `{ items: Service[] }`, drafts and paused ones included |
| POST | `/services` | Service fields + `publish?` → `{ service }`. Up to 12; title ≥ 8 characters, description ≥ 30, 1–3 packages (price 100–1,000,000, 1–90 days, 0–10 revisions, at least one deliverable). Published only when the profile is published |
| PUT | `/services/:id` | Fields to change, `publish: true` (400, code `profile`, when the profile is a draft) or `status: "paused" \| "draft"` |
| DELETE | `/services/:id` | Refused when the service has orders: pause it instead |
| GET | `/videos?project=1&family=` | `Paged<CreatorVideo>`; `project=1`: only clips that still have their project |
| POST | `/videos` | `{ url, title, duration, width, height, thumb?, source: "upload" \| "edity", projectJson?, aspectRatio?, parentVideoId?, variantLabel? }` → `{ video, projectSaved? }`. `projectSaved: false` = the clip is in, its project was too large to keep (over 1,000,000 characters). After uploading with `kind: "video"`. Free: 5 clips, 2 GB, 250 MB a file; Pro: 300 clips, 10 GB, 500 MB a file. The file's real size is read from Blob and checked against the plan (413, code `storage`) |
| PATCH | `/videos/:id` | `{ title }` |
| GET | `/videos/:id` | One clip |
| DELETE | `/videos/:id` | Deletes the file and its poster, and a portfolio piece that played it keeps its title and link. Refused while a review link or a style pack uses it |
| GET | `/plan` | `PlanState`: the plan, when it ends, every plan's limits and price, storage used, the next monthly credits, and `selfServe` |
| POST | `/plan` | `{ plan: "pro" \| "free" }` → `PlanState & { creditsAdded, credits }`. 403 unless `PLANS_SELF_SERVE=1`, which a Vercel deployment ignores (see CREDITS.md) |
| GET | `/planner` | `{ items: PlannerItem[], orders: PlannerOrder[], ordersPage }`. `orders` are the creator's marketplace orders, read-only, newest 200, with the due date and the net amount |
| GET | `/planner/orders?cursor=` | `Paged<PlannerOrder>`; goes on from `ordersPage.nextCursor` |
| POST | `/planner/items` | Any `PlannerItem` fields; `title` is required → `{ item }` |
| PATCH | `/planner/items/:id` | Only the keys sent change; `null` clears `date`, `time`, `dealType`, `draftUrl`, `postUrl` or `views` → `{ item }`. Clearing the date clears the time, and an item of kind `content` holds no amount (money is tracked on `job` and `income` items) |
| DELETE | `/planner/items/:id` | |
| GET | `/finance/summary?year=` | Income of the year: gross, withheld tax, net, what is unpaid and what is late, by brand, with the tax papers. Orders on Edity and jobs on the planner together |
| GET | `/finance/payouts?year=` | `Paged<Payout>`, newest first |
| PUT | `/finance/tax-info` | Name, tax id, address and receiving account → kept on the owner's account, read by an admin when a payout is made |
| GET | `/invites?unhired=1` | `Paged<CampaignInvite> & { waiting }`: campaigns that want this creator, with the whole brief |
| POST | `/invites/:id` | `{ accept, price?, message? }`. A price is ignored on a pack campaign |

## Employers: `/v1/employer` 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/profile` | `{ employer?: EmployerProfile }` |
| PUT | `/profile` | `name` (2+ characters, required the first time), `kind`, `about`, `categories` (≤ 4), `city`, `website`, `shopUrl`, `logo`, `contactName`, `contactLine`, `contactPhone` → `{ employer }`. Renaming also renames the account's open job posts and running campaigns, except those under a client's brand. The contact fields are never public |
| GET | `/overview` | `EmployerOverview`: open posts, offers not yet answered, orders in progress and waiting on the employer, saved creators |
| GET | `/saved` | `{ items: CreatorCard[], total }` |
| PUT / DELETE | `/saved/:creatorId` | `{ saved }` |
| POST | `/match` | `{ brief (20+ characters), category?, platform?, budgetMax?, followerMin?, dealType? }` → `{ results: [{ creator, score, reasons, caution? }] (≤ 5), considered, by: "ai" \| "rules", summary?, fallback? }`. Every published creator gets a rule score first (category, platform, followers, budget, deal type, record, availability; with no `category` the one the brief names first is used); the best 24 go to Gemini (stage `match`), which returns the five with reasons. Costs credits (kind `match`, about 2 per brief). With no key, no credits (`fallback: "credits"`) or an error (`fallback: "unavailable"`) the rule ranking is returned and nothing is charged. 40 briefs a day per account; the free plan has 2 AI matches a month |
| GET | `/plan` | `{ plan, until?, plans, matchesThisMonth, monthlySpendThb, proSavingsThb }`. Bought through `/v1/payments` |
| GET | `/packs?open=1` | `Paged<UgcPackOrder> & { packs }`: the clip packs on sale and the ones bought, with clips left |
| GET | `/campaigns?open=1` | `Paged<Campaign> & { running }` |
| POST | `/campaigns` | Campaign fields + `publish?` (also makes a public job post) + `packOrderId?` (the pack then sets price, rights and number of clips). `brandName` needs the Agency plan |
| GET | `/campaigns/:id` | `{ campaign, members, pack? }`; a hired member's status comes from its order |
| PATCH | `/campaigns/:id` | Fields, `publish`, `status` → `{ campaign, askedAgain }`. When the price, deadline, rights or agreement change, creators who had said yes and are not hired go back to `invited`; `askedAgain` says how many |
| POST | `/campaigns/:id/invite` | `{ creatorIds, note? }`, up to the plan's creators per campaign |
| POST | `/campaigns/:id/members/:mid/hire` | The creator's yes becomes an order. 402 (`plan`) past the plan's limit; a pack campaign is limited by its clips |
| DELETE | `/campaigns/:id/members/:mid` | Only before hiring |

### Their own channel: `/v1/hub/channel`

`src/lib/channel.ts`, `src/lib/tiktok.ts`. A creator links their TikTok and types the numbers, or connects it (Display API) and Edity reads them, here and once a day. Only the owner sees them, and no ranking, search or AI match uses them.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | `ChannelStats`. `canConnect` is false until the four `TIKTOK_*` variables are set. A connected channel is read again when the last reading is over 5 hours old |
| PUT | `/` | `ChannelInput`: today's numbers (Thai day). 400 `connected` while TikTok gives them |
| PUT | `/clips` | `ChannelClipInput`: one clip by its TikTok link, up to 50. Without a title we ask TikTok's oEmbed |
| DELETE | `/clips/:id`, `/days/:day` | |
| POST | `/connect` | `{ client: "web" \| "app" }` → `{ url }` |
| POST | `/connected` | `{ code, state }` from the redirect. The state is signed for the account that asked and lasts 15 minutes |
| POST | `/refresh` | Reads TikTok now, 20 a day |
| DELETE | `/` | Hands the permission back to TikTok and deletes every number |

## Projects in the account: `/v1/projects` 🔒

`src/routes/projects.ts`. The timeline of a signed-in user's project, so it opens on another device; their footage only with `keepFiles`. Rules for a client: `docs/MOBILE_API.md` 4.22. Every request, and `POST /v1/uploads`, may carry `X-Edity-Account`, the account the projects on the device belong to: 409 `account` when somebody else is signed in.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | `CloudProjects`: `Paged<CloudProject> & { max }` |
| GET | `/:id?have=` | `{ project, data?, files }`; `files[].url` is signed, and `data` is left out when `have` is the version it is at |
| PUT | `/:id` | `SaveProjectRequest` → `{ project, missing }`. 409 `conflict` when the account has a newer version, 404 `deleted`, 402 `plan` over the plan's number (10 free, 200 Pro), 413 over 3.5 MB |
| DELETE | `/:id?version=` | With the files no other project uses. `version` is the one this device had: 409 `conflict` when the account is at another, and nothing is deleted. → `DeletedProject` |
| POST | `/files` | `KeepFileRequest` → `{ file }`. Counts against the plan's storage together with the video library (413 `storage`) |

## Payments: `/v1/payments`

PromptPay and a slip; the rules are in `src/lib/payments.ts`. The server sets every price: a client only names what it wants.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/catalog` | What is on sale, and `mode`: `auto` (slips are checked with the bank), `manual` (an admin checks), `test` or `closed` |
| POST 🔒 | `/checkout` | `{ kind, itemId? }` → `{ payment }` with its QR, good for 30 minutes; the slip is taken for 3 days. `kind`: `credits`, `pro_plan`, `employer_pro`, `agency_plan`, `ugc_pack`, `style_pack`, `order`, `campaign` (every unpaid hire at once), `job_featured`, `profile_boost` |
| GET 🔒 | `/`, `/:id` | `Paged<PaymentOrder>` (`payments` holds the same rows, for apps from before pages), or one |
| POST 🔒 | `/:id/slip` | `{ slipUrl }`, a picture uploaded with kind `doc` → `paid`, `review` (an admin will look) or 400 with the reason. 409 (`slip`) when the transfer was used before |
| POST 🔒 | `/:id/test` | Test mode only |

## Review rooms: `/v1/reviews`

A link where a client watches a watermarked copy, comments on a moment and approves. The real file is never in a viewer's answer before it is released: by the buyer's approval on an order, by the owner otherwise.

| Method | Path | Notes |
| --- | --- | --- |
| GET 🔒 | `/mine?video=&order=&open=1` | The account's links, or those of one clip or order, or those that can take another round |
| POST 🔒 | `/` | `{ videoId, previewUrl, orderId?, title?, accessMode: "public" \| "password" \| "emails", password?, allowedEmails?, expiresDays?, unprotected? }`. `previewUrl` is the watermarked copy; `unprotected: true` shows the real clip instead. Free: 1 a month |
| PATCH, DELETE 🔒 | `/:id` | Who may open it, title, end date. A new password ends the old passes |
| POST 🔒 | `/:id/version` | The next round at the same address; old comments stay |
| POST 🔒 | `/:id/release` | `{ released? }`: the owner has been paid |
| GET | `/:token` | The room, or `{ locked: "password" \| "signin" \| "forbidden" \| "expired" }` |
| POST | `/:token/unlock` | `{ password }` → `{ room, pass }`; send `pass` as `X-Review-Pass`. 15 wrong tries, then 429 |
| POST | `/:token/comments` | `{ text, timeSec?, tag?, authorName? }` |
| PATCH | `/:token/comments/:cid` | `{ resolved }` |
| POST | `/:token/approve`, `/:token/changes` | On an order only its buyer counts; a guest's approval is a message |

## Media kit: `/v1/mediakit`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/:handle` | The public page's data: published profiles only, no contact details or account id |
| POST | `/:handle/event` | `{ action, targetId? }`; a visitor counts once a day per action |
| POST | `/:handle/inquire` | `{ brandName, contact, budget?, message }` → a new deal on the creator's planner |
| GET 🔒 | `/hub/radar` | Who looked. Free: the numbers; Pro: shops by name and the clips |
| GET 🔒 | `/hub/inquiries` | `Paged<MediaInquiry>`, unanswered first |
| PUT 🔒 | `/hub/config` | How the page looks |
| PATCH 🔒 | `/hub/inquiries/:id` | `{ status }` |

## AI helpers: `/v1/ai-tools`

Small text helpers, priced like any AI call unless noted. All but `/compliance` are 🔒.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/script` | Three openings and a shot list, with the claim check done. Free: 3 a month |
| POST | `/compliance` | `{ text }` → risky phrases. Word rules only: no AI, no credits. A reminder, not legal advice |
| POST | `/hooks` | Three openings picked from a finished clip's own lines (flat price). With `X-Edity-Run` and `X-Edity-Step` the picks are kept and charged once, like a stage |
| POST | `/lemon8` | Cover title, caption and tags for the 3:4 version (flat price) |
| POST | `/smart-brief` | A first draft of a hiring brief |
| POST | `/job-from-text` | `{ text }`, an old post (20 to 6,000 characters) → `{ draft: JobTextDraft }`. Only what the post says; the rest stays out. One AI call, kept and charged once with `X-Edity-Run` and `X-Edity-Step` |
| POST | `/proposal-coach` | `{ jobId, angle? }` → a first draft of an offer |
| POST | `/bio-coach` | A starting rate card (a formula) and, with `useAi`, a bio |

## Style packs: `/v1/style-packs`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/?others=1&usable=1`, `/:id` | `Paged<StylePack>`, or `{ pack }`; the style itself goes only to people who have the pack |
| GET 🔒 | `/mine` | `{ made, bought, earningsNetThb }` |
| POST, PATCH 🔒 | `/`, `/:id` | `{ styleProfileId, title, description?, price, sampleBefore?, sampleAfter? }`. Price 0 or 99 to 299 THB; a paid pack must show a sample |
| POST 🔒 | `/:id/claim` | A free pack. Paid ones go through `/v1/payments` |
| DELETE 🔒 | `/:id` | Deleted when nobody has it, otherwise only taken off sale |

## Invite a friend: `/v1/referrals` 🔒

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/me` | The account's code, its link and who came |
| POST | `/claim` | `{ code }`, once, within 14 days of signing up. Both sides get 50 credits after the friend verifies their email, for the first 5 friends |

## Files in a private store: `/v1/files`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/<pathname>` | Streams a file from a private Blob store; forwards `Range`. Covers (`${prefix}/templates/…`), library sounds (`${prefix}/sounds/…`), profile pictures (`${prefix}/images/…`) and library videos (`${prefix}/videos/…`) are public and cached. Other files need `?exp=…&sig=…`, which the API adds to order delivery links (valid 12 to 24 hours); 403 without it. A path outside this API's own `BLOB_PREFIX` is a 404, except library sounds (`<any prefix>/sounds/music\|sfx/…`), so a local API reading another environment's rows can still play them |

## Visits: `/v1/events`

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/` | `{ kind, path, visitor }`; `kind` is `view`, `editor_open`, `export` or `template_use`, `visitor` a random id the browser keeps (8 to 64 letters, digits, `_` or `-`). The query and hash are cut from `path`. A token, if sent, ties the event to the account. Always 204: bots, unknown kinds, more than 40 a minute per visitor and a missing `site_events` table are dropped quietly |

## Admin: `/v1/admin` 🔒

Every route needs an account with `users.is_admin` (403 otherwise). Days are Bangkok days; `days` is 1 to 365, default 30.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/overview?days=` | `AdminOverview`: users, traffic, AI cost (total, trial share, by kind, by model, by quality mode, the model that answered each stage, top 10 accounts), recorded income, one row per day, storage. Also deletes `site_events` older than 400 days |
| GET | `/revenue?days=` | `AdminRevenue`: recorded payments (total, by pack, the last 50), AI cost, credits sold, given, used and still held, the real cost per finished clip in each mode next to the estimate, and `pricing`: the stage in use, its overrides, the three presets, the packs |
| GET | `/users?q=&status=&plan=&sort=&days=&limit=&offset=` | `{ items: AdminUserRow[], total }`. `q` matches name, email or id; `sort` is `recent`, `seen`, `cost`, `costAll` or `credits`. Sample (demo) accounts are left out |
| GET | `/users/:id` | `AdminUserDetail`: the account, its cost by kind, its last 150 ledger lines and the admin changes made to it |
| POST | `/users/:id/credits` | `{ amount, note?, pack?, paidThb? }`. `amount` is a whole number, negative to take back, at most 1,000,000 either way. `pack` is a pack id and `amount` must be its credits. `paidThb` is the money received, or given back as a negative number with a negative `amount`. Writes a `grant` ledger line the user sees and an `admin_actions` row. Answers `{ user }` |
| PATCH | `/users/:id` | `{ status?, plan?, planDays?, paidThb? }`. `plan: "pro"` with `planDays` (1 to 3650, added after the end date of a Pro that is still running) or `null` for no end date; `plan: "free"` ends it. `paidThb` is the money received with `pro`, or given back (negative) with `free`. Each change is an `admin_actions` row. Answers `{ user }` |
| GET | `/actions?limit=` | `{ items: AdminAction[] }`, newest first, up to 300 |
| GET | `/settings` | `AdminSettings`: credits per USD, sign-up bonus, overdraft, `USD_THB`, the price tables, the model and fallbacks of each stage in both modes, when the review runs, the long-clip limit, the plans, and the same `pricing` as `/revenue` |

**Reports: `/v1/admin/reports`.**

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/?status=open\|resolved&limit=&offset=` | `AdminReports`: open ones oldest first, resolved ones newest first; `open` is the number waiting whatever the filter |
| POST | `/:id/resolve` | `{ outcome: "action_taken" \| "no_action", note? }`. Records the decision here and in `admin_actions`; by itself it changes nothing about the account or the content |
| POST | `/:id/takedown` | → `{ report }`. Takes the reported message, job, service, review, template or style pack down for everyone but its owner (and whoever opened or bought a template or pack before), and leaves the owner a notice (`/v1/me/notices`). Works on open and resolved reports; every report on the same thing then shows `state: "removed"`. 400 when the report is about a person, 404 when the owner deleted the thing |
| POST | `/:id/restore` | → `{ report }`. Puts it back as its owner left it. Doing either twice changes nothing |
| GET | `/:id/chat` | `AdminReportChat`: up to 10 messages before and 10 after a reported message, nothing hidden. 400 for any other report. Read-only |

The last three write `takedown`, `restore` and `report_chat` rows in `admin_actions`. `AdminReport.state` is the thing as it is now (`shown`, `removed`, `gone`), not as it was reported. What a takedown hides and stops is in `docs/ARCHITECTURE.md`, "Taking content down".

**Money: `/v1/admin/money`.** Edity moves no money by itself: transfers are made in the bank app and recorded here, and each change writes an `admin_actions` row.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` | Slips to check, payments with no slip, payouts to make, refunds due, disputes: the first page of each, with `pages` and totals over everything |
| GET | `/list/:name?cursor=` | The rest of one of them: `review`, `recent`, `unpaid`, `payouts`, `disputes` |
| GET | `/orders/:id` | One order as both sides see it. Read-only, and every look is logged |
| POST | `/payments/:id/confirm` | `{ bankRef }`: the money is in the account. The number on the slip is needed unless the slip service already read it, and one number pays for one thing (409) |
| POST | `/payments/:id/reject` | `{ note }`, which the buyer sees |
| POST | `/payments/:id/refunded` | `{ ref }` |
| POST | `/payouts/:id/paid` | `{ transferRef, whtThb? }` |
| POST | `/payouts/:id/void` | `{ note }` |
| POST | `/orders/:id/settle` | `{ outcome: "release" \| "refund", note }` ends a dispute |
| GET | `/royalties?month=YYYY-MM` | `{ proThb, suggestedThb, exports, authors: [{ name, exports, share, thb? }], sharedThb? }`. Every Pro member counts the same, split between the templates they used |
| POST | `/royalties` | `{ month, poolThb }`: one payout per author, once a month |

`GET /v1/auth/me` adds `isAdmin: true` to the user for an admin.

## File uploads: `/v1/uploads`

Files go straight from the browser to Vercel Blob. Use `upload()` from `@vercel/blob/client` with `handleUploadUrl` set to this route and the Bearer token (if any) in `headers`. `clientPayload` says what the file is for:

- `JSON.stringify({ orderId })`: a draft clip or image for an order (signed in)
- `JSON.stringify({ kind: "ai" })`: a clip for the AI, then `POST /v1/ai/upload` with the resulting URL as `blobUrl` (signed in, like the AI routes)
- `JSON.stringify({ kind: "image" })`: a profile picture, cover or poster, under `${prefix}/images/<user id>/` (JPEG, PNG or WebP, up to 5 MB, 80 a day)
- `JSON.stringify({ kind: "video" })`: a clip for the Creator Hub video library, under `${prefix}/videos/<user id>/` (MP4, MOV or WebM). The token's size limit is the smaller of the plan's file limit and the room left (413, code `storage`, when full). Record it with `POST /v1/hub/videos`
- `JSON.stringify({ kind: "project" })`: the user's own footage, kept with a project, under `${prefix}/projects/<user id>/` (video, picture or sound; same limits as `video`). Record it with `POST /v1/projects/files`
- `JSON.stringify({ kind: "preview" })`: the watermarked copy for a review room, under `${prefix}/previews/<user id>/`
- `JSON.stringify({ kind: "doc" })`: a payment slip or a tax paper, under `${prefix}/docs/<user id>/`

Files under `orders/`, `projects/`, `previews/` and `docs/` open only through signed links, and only when the store is private.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/status` | `{ ready, access, maxBytes, prefix }`; `ready` is false until `BLOB_READ_WRITE_TOKEN` is set. Pass `access` (`public` or `private`) to `upload()`: it must match the store |
| POST 🔒 | `/` | For the phone apps: `{ kind \| orderId, name, contentType, size? }` → `{ method, url, headers }`. The server makes the path; send the file with exactly that request within an hour, and use the `url` it answers. Same rules as below; 400 for a type that is not allowed, 413 over the limit. One request, so for files up to about 50 MB |
| POST 🔒 | `/` | Vercel Blob `handleUpload` body. The pathname must start with `${prefix}/orders/<orderId>/`, and the user must be the buyer or the creator on that order. Video or image, up to 500 MB. Returns a client token. Submit the resulting URL as the `link` of `submit_draft`. With `{ kind: "ai" }`: pathname under `${prefix}/ai/`, video only, up to 500 MB, expires after 1 day |

## Phone apps: `/v1/app`

Both work signed out. Shapes, rules and the `APP_*` variables behind them: `docs/MOBILE_API.md` 4.19.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/config?platform=ios\|android&version=` | `AppSettings`: whether the app must be updated, a notice, the hosts, the Google client ids, what is switched on (`payments` follows the checkout, `digitalSales` is `APP_DIGITAL_SALES`), and the upload settings. Never cached |
| GET | `/catalog` | `AppCatalog`: Thai labels, fees, the editor's presets and the built-in sounds. Sends an `ETag`; `If-None-Match` answers 304 |

## The editor's own work: `/v1/edit` 🔒

What the web app does in the browser between the AI stages, run here from the same files (`src/shared`, copied by `npm run sync:shared`), for the phone apps. All are POST, JSON in and out. No AI, no credits, nothing stored. 400 for a body that is no project or plan, 413 over 4.4 MB. Bodies and answers: the `Edit…` types in `src/shared/api/types.ts`, explained in `docs/MOBILE_API.md` 4.18.

| Path | Does |
| --- | --- |
| `/understanding` | Joins the analysed windows of each file, gives the product names to confirm, puts the corrected ones in |
| `/check` | What the editor cannot run in a plan, what a reviewer should look at, and whether to ask for `/v1/ai/review` |
| `/compile` | Plan → project |
| `/timeline`, `/apply` | What `/v1/ai/revise` is shown, and its answer put on the timeline |
| `/context` | What the AI stages are told about the project |
| `/local` | A brief and a plan without the AI |
| `/template`, `/template/fill` | A template → project with empty slots, and clips put into them |
| `/openings`, `/takes`, `/lemon8` | Other openings for a finished clip, openings filmed for it, the 3:4 version |

## Daily sweep: `GET /v1/cron/sweep`

Called by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`. Moves on the orders whose 72 hours are over, ends payments nobody paid, and deletes `profile_views` older than 400 days, AI results past their week and project files that no project has used for a day. Last, for up to a minute, it reads the connected TikTok channels that were not read in the last 12 hours. Orders also move on whenever someone reads them, so a missed day loses nothing.

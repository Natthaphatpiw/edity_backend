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

**After the app was closed.** The apps drive the edit, so a closed app stops after the stage in progress. What was paid for stays in `ai_jobs` for 7 days (`JOB_KEEP_DAYS` in `src/ai/jobs.ts`): long enough to come back after a weekend or a trip, and past the 48 hours Gemini keeps the footage, after which missing stages need a new upload anyway. A row holds its run, its step and its project. An app that comes back asks for the same steps of the same run and gets the stored answers, then goes on with the ones that are missing. A partial unique index (`ai_jobs_step_idx`) allows one live job per step, and the charge carries the job's id, so neither two devices nor a retry can pay twice. Direct stages write the same rows. A job that nothing will finish (its server was cut off, or QStash lost it) is marked failed when somebody looks: after 10 minutes for a direct stage, after an hour for a queued one.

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

`POST /v1/ai/image` is the image tool's only server part (`src/ai/images.ts`). The apps call it once per picture and store the result as an ordinary image. A drawing that names its step is a job like a stage (`src/ai/once.ts`): the picture's file waits in Blob (`ai-made/<user>/`) for the same 7 days, the sweep removes both, and deleting the account removes the folder.

- `{ mode: "search", query, look }` looks on Openverse (CC0, public domain and CC BY only). A Thai query is first turned into a 1–3 word English one by a fast Gemini call. Openverse is asked twice, once for CC0 and public domain and once for CC BY, because in a single page Flickr photos that are only *named* after the thing ("Strawberry Fair") crowd out photos of it. Results are scored by how many query words their title and tags contain, plus a bonus when the title's main noun is the query ("Fresh Lychees") and a penalty when it is something else ("Lychee Martini"). With no good match it tries Wikimedia Commons (paintings and engravings excluded for the photo looks). As a last resort it only takes a picture that is actually of the thing; otherwise it answers 404. Downloads must be https, not an IP or localhost, at most 8 MB, and an image content type. The answer includes the credit (title, creator, licence, page, query, look).
- `{ mode: "generate", provider, prompt, look, aspect }` draws with Gemini (`GEMINI_IMAGE_MODEL`, transparent background) or OpenAI (`OPENAI_IMAGE_MODEL`, needs `OPENAI_API_KEY`). A refused prompt answers 422; a missing key 503. The browser then falls back to search.
- `GET /v1/ai/status` reports `images: { search, gemini, openai }` so the app can grey out a provider without a key.

The questions step (`/v1/ai/clarify` with `askIllustrations`) appends fixed picture questions built in `illustrationQuestions` (`src/ai/stages.ts`): which look (or none), who makes the pictures (Gemini, OpenAI or the free library; only providers with a key, and only when the creator allowed AI pictures) and how often (few, some, many). Each look option carries a sample picture per source, so the browser can show Gemini's and OpenAI's own drawings of the same strawberry.

Like every AI route it needs a signed-in user with credits (see Accounts and credits below). A drawn picture is charged at its list price; a search costs only the few tokens of the query translation, and stays available with no credits left. The browser also caps one edit at 8 drawn pictures.

## Accounts and credits

**Sign-in** is Better Auth, running inside the web app (email and password, emailed 6-digit codes through Resend, Google). It writes `users`, `auth_sessions`, `auth_accounts` and `auth_verifications` in this database. This service never sees a password: the web app sends the session token as `Authorization: Bearer …`, and `src/lib/auth.ts` looks it up in `auth_sessions` on every request, so signing out or deleting the row cuts access at once. `users` is shared: Better Auth owns identity (name, email, picture, verified), this service owns `role`, `creator_id`, `status`, `credits`.

**AI routes** (`/v1/ai/*` except `GET /status`, and `POST /v1/uploads`) need a session: 401 with `code: "signin"` otherwise.

**Credits** replace the old daily limits (`src/lib/credits.ts`, `src/lib/pricing.ts`, full reasoning in `docs/CREDITS.md`):

- Every Gemini call reports its token counts. A `Meter` adds them up per request or queued job, prices them at the model's list price, and `charge()` converts USD to credits (`creditsFor` in `src/lib/pricing.ts`: the pricing stage, the quality mode and the Pro-plan discount) and takes whole credits from `users.credits`. Fractions wait in `users.credit_carry`, so small calls add up fairly instead of rounding up each time.
- Charging happens after the work succeeded. A failed call, a cancelled job or a retry of a queue step costs nothing (`credit_ledger.ref` is unique per job).
- `allow()` runs before the work: `suspended` → 403, no credits → 402 `code: "credits"`. An edit that began with credits may run down to `-CREDITS_OVERDRAFT`, so the last credits never leave a half-made clip; the next edit needs a top-up.
- `status = 'trial'` is never charged. The ledger still records what each call would have cost (`free = true`), so trial usage can be measured.
- New accounts get `CREDITS_SIGNUP_BONUS` once, when the email is verified (`users.signup_bonus_at`).
- `credit_ledger` is the audit trail: one row per charge or grant, with model, tokens and real USD cost. Credits are added by hand on the admin console, or with `select public.grant_credits('<email>', <n>, '<note>')`, until payments exist.

**Admin console** (`src/routes/admin.ts`, `src/lib/admin.ts`): `/v1/admin/*` needs `users.is_admin`, which only SQL can set. It reads users, `credit_ledger`, `auth_sessions.updated_at` (last seen), `creator_videos` and `site_events` (visits, posted by the web app to `POST /v1/events`), and writes credit, status and plan changes in one transaction each, with a row in `admin_actions`. Money an admin receives is kept in that row (`detail.thb`) and is the only record of income; `src/lib/revenue.ts` sums it for `/v1/admin/revenue`.

`usage_counters` is still used, but only for send limits on sign-in emails (per address and per IP, kept by the web app).

## Data

Everything lives in Supabase Postgres; the schema is `supabase/schema.sql`. The backend connects with `DATABASE_URL` (Transaction pooler, port 6543) through `postgres.js` with prepared statements off, as the pooler requires.

- `src/db/sql.ts`: the client, `tx()` for transactions.
- `src/db/tables.ts`: one column list per table, mapping snake_case rows to the camelCase API types in both directions. Nested data (template specs, packages, order events/deliveries/messages, style DNA) is JSONB.
- **Writes that read first** (order actions, proposals, saves, memory updates) run in one transaction and lock the row with `select … for update`, so two tabs cannot both apply a step.
- **Row Level Security** is on for every table with no policies. Only the backend (the `postgres` role) can read or write. The Supabase anon key sees nothing.

**Tables:** users, auth_sessions, auth_accounts, auth_verifications, auth_rate_limits, credit_ledger, usage_counters, site_events, admin_actions; creator_memory, style_profiles; templates, saved_templates, template_purchases; sounds; creators, services, reviews; employers, saved_creators; creator_videos, planner_items; jobs, proposals, orders; payment_orders, payouts; campaigns, campaign_members, ugc_pack_orders, deal_invites; review_links, review_comments; profile_views, media_inquiries; style_packs, style_pack_purchases, template_exports; referrals, preview_runs, ai_jobs.

## Files

Files go to a private Cloudflare R2 bucket (`src/lib/r2.ts` signs the requests, `src/lib/blob.ts` decides what goes where); rows keep only an address on this API, `/v1/files/<pathname>`. Rows from before December 2026 hold a Vercel Blob address with the same pathname and are read the same way.

- **Why the bytes stay out of the API.** A function has a 4.5 MB request limit, a 300-second time limit and paid transfer; R2 has none of the three. So uploads go straight to R2 with links this API signs. Downloads were meant to as well: with `R2_DIRECT=1` videos and private files are opened by a redirect to a signed R2 link. That is off, because parts of a clip that nobody has read yet come very slowly from R2 to Bangkok (19 December 2026, 2 MB pieces: 32 of 48 took more than 5 seconds over R2's link, 22 of 150 through the server in Singapore, and the same 22 of 150 from the old Vercel store). So files are streamed through, and the public ones kept by the CDN. Downloads in the web and both apps come 8 MB at a time, so no answer runs into the 300 seconds and a lost line goes on from where it was. They also leave a connection that brings nothing for 6 seconds or less than 256 KB a second: about one in five between Bangkok and Singapore is like that for as long as it lives. A browser opens another one only for a request with cookies, which is why the API allows those (it reads none).
- **What a link allows.** An upload link holds the exact size and type in its signature, and a whole file is never written over, so a draft cannot change after it was handed in. Private files need the signed link that `orderView` and the others put in place of the stored address: HMAC over pathname and expiry, rounded to 12-hour windows so the link stays the same between polls. The R2 link behind it uses the same windows.
- **Large files** go in parts of 8 MB. The upload is named by a signed ticket the client keeps, so nothing about it is stored here; asking `finish` says which parts are missing, which is also how an upload goes on after the app was closed. R2 forgets unfinished uploads after 7 days (its default rule).
- **Template covers.** The web app sends a small data URL; the backend uploads it (`src/lib/blob.ts`) and stores its address. A cover URL from the client is kept only if it is in that template's own folder. Replacing or deleting a template deletes the old file, and deletes never leave the folder they were meant for.
- **Draft clips attached to orders.** `POST /v1/uploads` checks that the user is a party to the order and signs links for `${BLOB_PREFIX}/orders/<orderId>/…`.
- **Clips for the AI.** Same direct upload, under `${BLOB_PREFIX}/ai/`. `POST /v1/ai/upload` with `{ blobUrl }` (or an `upload` job when the queue is on) checks the URL belongs to this store, streams it into a resumable Gemini upload 8 MB at a time (`src/ai/files.ts`), and deletes it. A 1-day lifecycle rule on the bucket (`${BLOB_PREFIX}/ai/`) removes clips that never got that far. This is how clips over 4.5 MB get past Vercel's request limit.
- **Reference clips for AI analysis** still go to the Gemini Files API (kept 48 hours) and are not stored by Edity.
- **Profile pictures and covers** (`${BLOB_PREFIX}/images/<user id>/`) and **Creator Hub videos** (`${BLOB_PREFIX}/videos/<user id>/`) are direct uploads too. The upload route checks the plan and the room left before it signs a link for a video, and `POST /v1/hub/videos` reads the stored file's real size before it writes the row, so the limit does not rest on what the browser says. A picture or clip URL is accepted on a profile only when it sits in that account's own folder. These folders are public through `/v1/files`, because a profile is public.
- **Library sounds** (`${BLOB_PREFIX}/sounds/`) are uploaded by `scripts/sounds.ts`, never by users. Their rows keep a path without a host, so the files route also serves a sound stored under another environment's prefix; every other file outside the API's own prefix is a 404.

## Two sides, one account

An account is not a creator or an employer; it may have a row in `creators`, a row in `employers`, or both. `users.role` only records where the account started and gates nothing.

- **Creator profile** (`src/lib/creators.ts`, `/v1/hub`). A profile is `draft` until it has a name, a bio of 40+ characters, a category and a channel; only `published` profiles appear in search, in match results and on the public page, and only they may send offers. Saving a published profile without a required field puts it back to draft. Contact details live in `creators.contact`, which is not in the public column list: they leave the API only on the owner's own profile and on a paid order.
- **Services** have a `status` (`draft`, `published`, `paused`). Publishing needs a published profile. A service with orders cannot be deleted, only paused, so old orders keep their record.
- **Employer profile** (`src/lib/employers.ts`, `/v1/employer`). Two fields are enough to start, and posting a first job creates it. The public part (`EmployerPublic`) is shown on that account's job posts.
- **Plans** (`src/lib/plans.ts`) are separate from credits: see `docs/CREDITS.md`.
- **Planner** (`planner_items`) is the creator's private board: content and paid work, including work taken outside Edity, with a stage, a date, an amount and whether it was paid. Marketplace orders are merged in read-only at read time; they are not copied into the table.

## Matching creators to a brief

`POST /v1/employer/match` (`src/ai/match.ts`) answers "who should I hire for this?" with up to five creators and the reasons.

1. Every published creator gets a rule score from data only: category, platform, followers against the minimum asked, starting price against the budget, deal type, record on Edity, availability. A brief with no category picked gets the one it names first (`hintCategory`: a keyword table with look-arounds, because Thai words nest inside longer ones).
2. The best 24 go to Gemini with the brief. Profiles are sent as data inside the prompt, with a note that text in them is not an instruction, and the answer is a strict JSON schema of ids, scores, reasons and one caution. Ids not in the list are dropped.
3. The call is charged as credits (kind `match`). With no key, no credits or an error, step 1's ranking is returned with rule-written reasons, `by: "rules"`, and nothing is charged. The page says which of the two the visitor is looking at.

The model never sees contact details, and demo profiles are marked so the page can label them.

## Marketplace rules

The marketplace follows Fastwork's model, adapted for creator work:

1. **Services** have up to three packages (basic / standard / premium). Each package sets a price, delivery days, revision rounds, deliverables and ad-usage rights.
2. **Job board.** A brand posts a job. Creators send offers with a price. Only the poster sees the offers and prices. Accepting an offer creates an order.
3. **Order states:**

   `awaiting_payment → in_progress → draft_submitted ⇄ revision_requested → draft_approved → posted → completed`

   Creator work needs a draft approval before posting, which a plain freelance delivery does not. A post link is then submitted as proof.
4. **Auto-advance.** If the buyer doesn't respond within 72 hours, a submitted draft is approved automatically. The same applies to a submitted post, which is then confirmed. This runs on every read (`sweepOrders` in `src/lib/orders.ts`) and once a day from `GET /v1/cron/sweep`.
5. **Fees.** The buyer pays 5% on top (2.5% on a paid employer plan). The creator pays 10%, taken from the payout (5% on Pro). A client the creator brought: 0% and 2%. A hire from a prepaid pack: nothing more from the buyer. All rates are in `FEES` in the shared types, and an order keeps the amounts it was made with.
6. **Contact details** unlock only after payment. Phone numbers sent in chat before payment are masked.
7. **Disputes** freeze auto-advance. An admin ends one at `/admin/money`: release to the creator or refund to the buyer.
8. **What was agreed** is written into the order (`termsText`) with the time each side said yes. A campaign whose price, deadline, rights or agreement change asks the creators again before they can be hired.

## Report and block

Anyone signed in can report a person, a chat message, a job, a service or a review; admins answer at `/admin/reports`. Blocking is one row in `blocks`, and either side's row works for both (`src/lib/safety.ts`).

- **Hidden from both:** creator profile, media kit and services, jobs, offers, campaign invites and applications, deal links, AI match, saved creators, and the chat and contact details of every order they share. Hidden reads as "not found", so nobody is told they were blocked. Signed out, public pages stay public.
- **Stopped:** messages, offers, invites and new orders (every way to hire ends in `newOrder`, which refuses), and paying for an order that has not started.
- **Goes on:** an order that is already paid. Its money is held, so both sides still see the order and press its steps, with the notes that belong to them; a dispute is open to both.
- **Undone:** only by the person who blocked. Nothing was deleted, so the chat, offers and invites come back.

## Projects in the account

`src/routes/projects.ts`, tables `projects` and `project_media`. The timeline of every project of a signed-in user is kept (up to 3.5 MB, without file addresses and thumbnails, which belong to one device). Their footage is kept only when they ask for it on that project, lives under `${BLOB_PREFIX}/projects/<user id>/`, opens only through signed links and counts against the plan's storage together with the video library.

- **One writer at a time, by version.** A save names the version it was made from; an older one gets 409 and changes nothing. Nothing is ever merged: the device keeps its own as a copy. `save_id` makes a repeated save harmless.
- **Files belong to the account, not to a project**, keyed by the asset id. A file goes when the last project with `keep_files` that uses it goes. One that was cut out of a timeline goes in the daily sweep after a day.

## Their own channel

`src/lib/channel.ts`, `src/lib/tiktok.ts`, tables `channels`, `channel_days`, `channel_clips`. Numbers typed in by the creator, or read from TikTok's Display API with their permission: when they open the page, and once a day for the graph. The tokens are sealed with AES-256-GCM (`TIKTOK_TOKEN_KEY`); a refresh token works once, so the row is locked while it is changed. Only the owner sees any of it, and it must stay out of `/hire`, search and AI match. Disconnecting deletes everything.

## Taking content down

An admin can take down a reported job, service, message, review, template or style pack from `/admin/reports`, and put it back (`src/lib/takedown.ts`, `src/routes/admin-reports.ts`). Nothing is deleted. `services`, `jobs`, `reviews`, `templates` and `style_packs` have `removed_at`; a message has `removedAt` inside `orders.messages`, and a removed review has it in `orders.review` too. The owner's own status is not touched, so a restore brings the thing back the way they left it.

- **Hidden from everyone else:** lists, pages, counts, the media kit, saved creators and AI match leave it out, and its page reads as "not found". The other side of a chat stops getting the message; the creator stops getting the review, and its stars leave the averages. Any new query over `services`, `jobs` or `reviews` has to use `listed`, `hiring` or `reviewStands`, not `status` alone.
- **Its owner** still gets it with `removedAt` and can delete it, but not edit, publish or promote it. A template also stays open for whoever unlocked it with credits, and a style pack for whoever has it. The owner gets a row in `notices` (`src/lib/notices.ts`), and another when it is put back after they had read the first.
- **Stopped:** new orders, offers and hires from it. An order made from it that is not paid yet cannot be paid and carries `sourceRemoved`; it is not cancelled, because a restore has to bring it back. When it is a campaign's public post, the campaign stops inviting and hiring too, also when a prepaid pack pays for it.
- **Goes on:** every order that is already paid, with its brief and its steps. Money that arrives for an order whose source came down meanwhile, or whose two sides are blocked by then, does **not** start the work: the order is cancelled with the reason in its chat, and the amount waits as a refund in `/admin/money` (`startPaidOrder` in `src/lib/payments.ts`).
- **Logged:** `takedown`, `restore` and `report_chat` (an admin read the chat around a reported message) in `admin_actions`.

## Money

`src/lib/payments.ts` owns it; the screens are the checkout window and `/admin/money`.

1. `openPayment` works out the price on the server and draws a PromptPay QR. The buyer uploads the slip.
2. With `SLIP_VERIFY_KEY` the slip is checked with the bank: amount, receiving account, time, and that the transfer is new. Without it, or when that service is down, the payment waits for an admin, who types the number on the slip.
3. `settle` hands over what was bought in one transaction with the payment row locked, so pressing twice gives it once. A unique index on `slip_ref` makes one transfer pay for one thing; numbers are compared without spaces, dashes or case.
4. What cannot be handed over any more (an order called off meanwhile) becomes a refund due, shown to the admin.
5. A finished order, a sold style pack and a month's royalties each write a row in `payouts`. Transfers are made in the bank app and recorded there.

## Still open

What has to be done outside the code before taking money (terms, tax, the receiving account) is listed in the web repository: `docs/engineering/PLAN.md` and `REQUIREMENTS.md`.

- [ ] Notifications (email, LINE) for offers, drafts, payments and due dates.
- [ ] Proof that a creator owns the channels on the profile; follower counts are self-reported.
- [ ] A retention rule for stored videos after a plan ends.
- [ ] Report, block and takedown for published templates and style packs.
- [ ] Telling the owner by email or push when something of theirs is taken down; today they see it when they open it.
- [ ] Agency seats: one account is one login.
- [ ] Shrink the CORS allow-list to production origins.

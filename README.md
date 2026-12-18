# edity_backend

API for [Edity](https://github.com/Natthaphatpiw/edity). It covers four things:

- the AI editing pipeline on Gemini;
- the template store;
- the KOL marketplace;
- accounts, AI credits and creator memory (sign-in itself is Better Auth in the web app).

The Next.js web app calls this service directly. A mobile app can use the same endpoints later.

```
etidy (Next.js, browser)  ──HTTPS + Bearer token──▶  edity_backend (Hono on Node)
   │ cuts video in the browser (WebCodecs)              │ Gemini Interactions API
   │ keeps project files in IndexedDB                   │ Supabase Postgres (data), Cloudflare R2 (files)
   └ renders/export on device                           └ ffmpeg in the image for later server jobs
```

## Run locally

First create the tables in Supabase and a Cloudflare R2 bucket: follow [`supabase/README.md`](supabase/README.md) (Thai). Then:

```bash
npm install
cp .env.example .env      # add DATABASE_URL, GEMINI_API_KEY, R2_*
npm run dev               # http://localhost:8787 — /health shows "db": true when Supabase is reachable
```

The server refuses to start without `DATABASE_URL`.

In another terminal:

```bash
DATABASE_URL=postgres://postgres:local@localhost:54329/edity_test npm run test:api   # money, orders, plans (no AI calls)
```

Run the web app with `NEXT_PUBLIC_API_URL=http://localhost:8787`. The default `CORS_ORIGINS` already allows `http://localhost:3000`.

Without `GEMINI_API_KEY`, every `/v1/ai/*` call returns 503 and the web app falls back to its local rule-based planner. Templates and the marketplace still work.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Watch mode with tsx |
| `npm run build` / `npm start` | Bundle to `dist/index.js` with esbuild, then run it |
| `npm run build:vercel` | Bundle into `.vercel/output` for Vercel (run by Vercel itself) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run sync:shared` | Copy shared contracts from the web app (`FRONTEND_DIR`, default `../etidy`) into `src/shared/` |
| `npm run db:seed` | Insert the demo data through `DATABASE_URL` (existing rows are left alone) |
| `npm run db:seed:sql` | Regenerate `supabase/seed.sql` from `src/db/seed.ts` |
| `npm run db:reset` | Empty every Edity table, then seed again (development databases only) |
| `npm run test:api` | Every money, order and permission rule, against a local database made from `supabase/schema.sql` and `seed.sql`. Refuses any host but localhost; starts its own stand-ins for R2 and the slip service |
| `npm run fake-r2` | A stand-in for Cloudflare R2, for running the app locally without the production key |
| `npm run r2 -- check` | Tries everything the app does with the real bucket, on files of its own that it deletes. `copy` moves the files of the old Vercel Blob store |

### Keeping local test uploads

Set `FAKE_R2_DIR` to a private directory outside the repository before starting `npm run fake-r2`. Completed files and their metadata are kept there across restarts. Without the setting, the test service uses memory. Interrupted multipart uploads remain temporary. Use sample files only. It checks signatures like R2 (the key is `local`/`local`) and listens on loopback.

Run `node --test scripts/local-blob-files.test.mjs` to check persistence, replacement and deletion.

## Layout

```
src/
  app.ts              the Hono app: CORS, session middleware, route mounting
  index.ts            long-running Node server (dev, start, Docker)
  vercel.ts           Vercel Function entry (bundled by scripts/build-vercel.mjs)
  env.ts              loads .env first
  ai/                 Gemini client (fallbacks, cooldown, budgets), prompts (backend-owned),
                      stages (shared by direct routes and jobs), queue (Upstash Workflow)
  routes/             ai, auth, memory, templates, market, uploads (signed links)
  db/                 Postgres client, table ↔ object mapping, seed data
  lib/                http errors, auth helpers, the file store (blob.ts, r2.ts)
supabase/
  schema.sql          tables (incl. ai_jobs), indexes, RLS lock-down (run in the Supabase SQL Editor)
  seed.sql            demo data (generated; run after schema.sql)
  README.md           setup steps for Supabase and Cloudflare R2
  shared/             contracts synced from the web app; do not edit here
docs/
  API.md              every endpoint
  ARCHITECTURE.md     decisions, data model, what to change before launch
  AI.md               every model call, what it costs, how it is measured (scripts/eval), last tuning results
  CREDITS.md          what each action costs and the env vars behind it
```

## Things that are not real yet

The UI says so wherever these show up:

- **Buying credits**: there is no payment yet. New accounts get free credits; more are granted by hand (`docs/CREDITS.md`).
- **Payments** for templates and marketplace orders are simulated. No money moves.
- **Seed creators, services and jobs** are sample profiles (`demo: true`). The buyer can play the creator's side on demo orders, so the whole flow can be tried alone.
- **Disputes** are recorded, but nobody resolves them yet.

See `docs/ARCHITECTURE.md` for the checklist before production.

## Deploy on Vercel

`vercel.json` makes Vercel run `npm run build:vercel`. That script bundles `src/vercel.ts` and every dependency into one function under `.vercel/output` (Build Output API). Without it, Vercel's Hono preset compiles `src/` file by file and every request fails with `FUNCTION_INVOCATION_FAILED`.

1. Import the repository in Vercel. The framework preset in the dashboard does not matter; `vercel.json` overrides it.
2. Under Settings → Environment Variables, add the same variables as `.env`: `DATABASE_URL`, `GEMINI_API_KEY`, the `GEMINI_MODEL_*` lines, `R2_URL`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `BLOB_PREFIX`, and `CORS_ORIGINS` (optionally `PUBLIC_URL` for a custom domain). `CORS_ORIGINS` must include the web app's URL, for example `https://edity-five.vercel.app,https://edity-*.vercel.app` (the second entry covers preview deployments). `/health` shows the origins it parsed.
3. Redeploy after changing variables, then open `/health`. It should show `"db": true`. `"dbConfigured": false` means `DATABASE_URL` is missing for that environment.

The function runs in `sin1` (Singapore, next to a Supabase project there) with a 300-second limit. Set `FUNCTION_REGION` or `FUNCTION_MAX_DURATION` as build-time variables to change them.

**AI job queue (optional).** Create a QStash project at [console.upstash.com](https://console.upstash.com) and add `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY` to the Vercel project (and `QSTASH_URL` if the console shows a regional one). Run `supabase/schema.sql` again so the `ai_jobs` table exists, then redeploy; `/health` shows `"queue": true`. From then on each AI stage is a queued job and no function waits on Gemini (see `docs/ARCHITECTURE.md`). If the production URL sits behind Vercel Deployment Protection, QStash cannot reach `/v1/workflows/ai`; this project's production domain is public. Locally, `QSTASH_DEV=true` runs the same queue against a QStash dev server with no account.

**Trying the AI without paying for it.** `npm run fake-ai` starts a stand-in for Gemini on port 8795 that answers every stage with a valid, dull result. Start the API with `GEMINI_BASE_URL=http://localhost:8795 GEMINI_API_KEY=local-simulated OPENAI_API_KEY=` and, for the queue, `QSTASH_DEV=true`. `GEMINI_BASE_URL` is honoured only for an address on this machine. `POST /_control` makes a stage slow or lets it fail (see `scripts/fake-ai.mjs`).

**Creator Hub (v0.6).** Run `supabase/migrations/2026-12-11-creator-hub.sql` in the Supabase SQL Editor before deploying this version: the creator, employer, plan and planner routes (`/v1/hub`, `/v1/employer`) need its columns and tables. The plan's price and limits are env vars (`PLAN_PRO_*`), see `docs/CREDITS.md`. Library sounds and Creator Hub files are served through `/v1/files`, so deploy the API together with the web app.

**Payments, campaigns and review rooms (v0.7).** Run `supabase/migrations/2026-12-13-creator-os-b2b.sql` before deploying this version. Nothing can be bought until `PROMPTPAY_ID` and `PROMPTPAY_ACCOUNT_NAME` are set; `SLIP_VERIFY_KEY` checks slips by itself, and `CRON_SECRET` turns on the daily sweep. Keep the bucket private (no public development URL), or draft clips and slips open to anyone who has their address.

**Report and block.** Run `supabase/migrations/2026-12-18-report-block.sql` **before** deploying this version: every signed-in marketplace list reads `blocks`, so without the table those lists answer 500.

**Taking reported content down.** Then run `supabase/migrations/2026-12-18-report-takedown.sql`, also **before** deploying: every list of services, jobs and reviews reads `removed_at`, signed in or not. `supabase/checks/verify-report-takedown.sql` should answer `ok = true` three times.

**Video size.** Vercel rejects request bodies over 4.5 MB, so the web app does not send big clips to the API. Clips over 4 MB go from the browser to the file store (`${BLOB_PREFIX}/ai/`), and `POST /v1/ai/upload` with `{ blobUrl }` streams them into Gemini in 8 MB pieces, then deletes the file. Clips up to 500 MB work this way. Without the `R2_*` variables, only the multipart path is available, which on Vercel means clips under 4.5 MB.

## Docker

```bash
docker build -t edity-backend .
docker run -p 8787:8787 --env-file .env -e CORS_ORIGINS=https://your-web-app edity-backend
```

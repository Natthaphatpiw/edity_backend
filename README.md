# edity_backend

API for [Edity](https://github.com/Natthaphatpiw/edity). It covers four things:

- the AI editing pipeline on Gemini;
- the template store;
- the KOL marketplace;
- demo sign-in with creator memory.

The Next.js web app calls this service directly. A mobile app can use the same endpoints later.

```
etidy (Next.js, browser)  ──HTTPS + Bearer token──▶  edity_backend (Hono on Node)
   │ cuts video in the browser (WebCodecs)              │ Gemini Interactions API
   │ keeps project files in IndexedDB                   │ JSON store → Postgres later
   └ renders/export on device                           └ ffmpeg in the image for later server jobs
```

## Run locally

```bash
npm install
cp .env.example .env      # add GEMINI_API_KEY
npm run dev               # http://localhost:8787
```

In another terminal:

```bash
npm run smoke             # sign-in, templates, a full marketplace order (no Gemini calls)
```

Run the web app with `NEXT_PUBLIC_API_URL=http://localhost:8787`. The default `CORS_ORIGINS` already allows `http://localhost:3000`.

Without `GEMINI_API_KEY`, every `/v1/ai/*` call returns 503 and the web app falls back to its local rule-based planner. Templates and the marketplace still work.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Watch mode with tsx |
| `npm run build` / `npm start` | Bundle to `dist/index.js` with esbuild, then run it |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run sync:shared` | Copy shared contracts from the web app (`FRONTEND_DIR`, default `../etidy`) into `src/shared/` |
| `npm run seed:reset` | Delete `data/db.json`; the next start re-seeds |
| `npm run smoke` | End-to-end check against a running server |

## Layout

```
src/
  index.ts            app, CORS, session middleware, route mounting
  env.ts              loads .env first
  ai/                 Gemini client (fallbacks, cooldown, budgets) and prompts (backend-owned)
  routes/             ai, auth, memory, templates, market
  db/                 JSON store + seed data (demo creators, jobs, templates)
  lib/                http errors, auth helpers
  shared/             contracts synced from the web app; do not edit here
docs/
  API.md              every endpoint
  ARCHITECTURE.md     decisions, data model, what to change before launch
```

## Things that are not real yet

The UI says so wherever these show up:

- **Sign-in** is a demo: email only, with no password and no verification.
- **Payments** for templates and marketplace orders are simulated. No money moves.
- **Seed creators, services and jobs** are sample profiles (`demo: true`). The buyer can play the creator's side on demo orders, so the whole flow can be tried alone.
- **Disputes** are recorded, but nobody resolves them yet.

See `docs/ARCHITECTURE.md` for the checklist before production.

## Docker

```bash
docker build -t edity-backend .
docker run -p 8787:8787 -e GEMINI_API_KEY=... -e CORS_ORIGINS=https://your-web-app -v edity-data:/data edity-backend
```

# Mobile API contract (iPhone and Android)

The two native apps (SwiftUI, Kotlin Compose) are built from this document. It describes the API **as the code answers today** (backend 0.7.0 and the web app as they were on 15 Dec 2026), then what is still missing. Scope: every user-facing feature of the web app. The admin console (`/v1/admin/*`) is out.

How to read it

| Mark | Meaning |
|---|---|
| (auth) | Needs `Authorization: Bearer <token>`; 401 without |
| (open) | Works signed out; some fields are added when signed in |
| `TypeName` | A JSON shape in Appendix B (copied from the TypeScript the two repos share) |
| `?` after a field | The key may be absent: an empty field is left out, not sent as null. Fields that can be null are marked `\| null` |
| (new) | Added for the apps on 15 Dec 2026. It is in the code of both repos and **reaches production when the owner releases them**: until then the live hosts answer 404 (or, on the sign-in host, ignore the bearer token) |
| Section 7 | Endpoints that **do not exist yet** |

How it was checked: every shape in sections 1 to 6 was read from the route code, not only from the web client. The Better Auth behaviour in section 2 was run against the installed package (better-auth 1.7.30, in memory, no network). The Blob requests in section 5.3 were captured from the installed SDK (@vercel/blob 2.9.0) against a local dummy server. The calls marked (new) were run against a local server and database (`npm run test:api`). Nothing was tried against production. Section 9 lists what could not be verified.

**Types in the apps.** `scripts/build-app-models.mjs` in the web repo writes the Swift and Kotlin models, the Thai labels and the editor's presets from `src/lib/api/types.ts` and the other shared files. Run `npx tsx scripts/build-app-models.mjs` there after a shared type changes. A type the apps need has to be an exported interface in one of those files. The bodies and answers of the (new) calls are there: `AppSettings`, `AppCatalog`, `WaitingCounts`, `UploadTarget`, `SavedVideo` and everything that starts with `Edit`.

Contents: 1 Basics · 2 Sign-in · 3 Screens and endpoints · 4 Endpoint reference · 5 The AI cut · 6 Work the device must do itself · 7 Still to build · 8 Gaps · 9 Not verified, and errors in `API.md` · Appendix A Thai labels and constants · Appendix B JSON types

---

## 1. Basics

### 1.1 Hosts

| Host | What | Notes |
|---|---|---|
| `https://editybackend.vercel.app` | The API, all `/v1/...` paths | One Vercel function in Singapore, hard limit 300 s per request |
| `https://www.edityaicreate.com` | Sign-in (`/api/auth/*`) and static files | **Sign-in is not on the API host.** Use `www`: that is the address sign-in runs on |
| `https://vercel.com/api/blob` | Direct file upload | Only with a short-lived token from `POST /v1/uploads` |

Keep all three in the app's build config. `GET /v1/app/config` (4.19) can move the second one.

**Local development.** API `npm run dev` on `http://localhost:8787`, web app on `http://localhost:3000`, and `node scripts/fake-blob.mjs` (port 8798) as a stand-in for Blob storage. On this setup the web host prints email codes in its log when no Resend key is set.

### 1.2 Headers

| Header | When |
|---|---|
| `Authorization: Bearer <token>` | Every signed-in call. `<token>` is the raw session token, 32 characters (see 2.3). Format accepted by the API: `^[\w.-]{16,128}$` |
| `Content-Type: application/json` | Every body, except multipart on `POST /v1/ai/upload` |
| `X-Edity-Run: run_<20 hex>` | On `/v1/ai/*` only. Same value for all calls of one edit. Format `^[\w-]{8,64}$`. Groups the calls into one line of credit history and lets a started edit finish a little below 0 credits |
| `X-Review-Pass: <pass>` | Review rooms with a password (4.15) |
| `User-Agent` | Send a normal one, e.g. `Edity/1.0 (iOS 27; iPhone)`. `POST /v1/events` ignores agents matching bot, curl, wget, python |

The API does not check `Origin`, cookies or CSRF. CORS only limits browsers, so native calls are not blocked by it. (The sign-in host does check `Origin`, see 2.4.)

### 1.3 JSON conventions

- Times are ISO 8601 in UTC **with milliseconds**: `"2026-12-15T15:25:44.101Z"`. Swift's `.iso8601` decoding strategy rejects fractions by default; use a formatter with fractional seconds.
- Plain dates are `"YYYY-MM-DD"`, clock times `"HH:mm"`. Both are Thai local time as the user typed it.
- Money is whole baht, fields end in `Thb` or are named `price`, `amount`, `budgetMin`. Credits are whole numbers and can be negative.
- Ids are strings with a prefix (`usr_`, `ord_`, `job_`…). Do not parse them.
- Absent optional fields are omitted. Decode unknown keys and unknown enum values without failing: rows can carry extra keys (for example `bytes` and `status` on a sound), and enums grow.
- Lists answer `{ "items": [...], "nextCursor": "…" | null, "total": n }` (`Paged<T>`) and come in pages: see 1.6.

### 1.4 Errors

```json
{ "error": "ข้อความภาษาไทยสำหรับผู้ใช้", "code": "credits" }
```

`error` is always Thai and safe to show as it is. `code` is present only for the cases below. Any status of 500 and above that did not come from an AI provider answers the generic text `เซิร์ฟเวอร์ขัดข้อง ลองใหม่อีกครั้ง`.

| Status | `code` | Meaning | What the app does |
|---|---|---|---|
| 400 | | A field is missing or wrong; the text says which | Show the text at the form |
| 400 | `incomplete` | Profile cannot be published yet | Show the missing fields from `HubProfile.missing` |
| 400 / 409 | `slip` | Payment slip unreadable, wrong, or already used | Show, let the user pick another picture |
| 400 / 403 | `profile` | Needs a published creator profile | Open the profile form |
| 401 | `signin` or **none** | Not signed in or session ended. Only `/v1/ai/*` sends the code | **Key on the status, not the code.** Drop the stored token, open sign-in |
| 402 | `credits` | Not enough credits | Open the top-up screen |
| 402 | `plan` | Limit of the free plan, or a paid template | Open the plan screen, or the unlock choice |
| 402 | `payment` | This order is paid through checkout, not through the `pay` action | Open checkout for the order |
| 403 | `suspended` | AI is switched off for this account | Show the text |
| 403 | `verify` | Email not verified yet | Open the code screen |
| 403 | `password`, `signin`, `forbidden`, `expired` | Review room is locked | See 4.15 |
| 403 | `blocked` | One of the two blocked the other: no message, and no payment for an order that has not started | Show the text, load the order again (4.21) |
| 403 | `removed` | The Edity team took the service or job post down: no edit, no hire, no payment for an order that has not started | Show the text, load the thing again (4.21) |
| 404 | | Not found **or not yours** | |
| 413 | `storage`, `plan` | Storage full, or file over the plan's limit | Offer Pro or delete clips |
| 413 | none, body may be HTML | Body over about 4.5 MB, refused by Vercel before the API sees it | Upload through Blob instead |
| 422 | | The AI refused or could not read the file | |
| 429 | | Daily or per-minute limit; the text says which | Show, do not retry |
| 499 | | A queued AI job was cancelled | Ignore |
| 502 / 503 | | AI provider busy, or a feature that is not configured | Retry later |
| 503 | `payments_closed` | Payments are closed. **They are closed in production until the owner sets the PromptPay settings** | Hide the buy buttons |

Network timeouts: 30 s is fine for normal calls. Direct (not queued) AI calls can take up to 300 s.

### 1.5 Addresses inside answers

| Looks like | Rule |
|---|---|
| `https://…/v1/files/…` | Full address on the API host. Supports `Range`. Templates, sounds, images and videos are public and cache for ever |
| `https://…/v1/files/…?exp=…&sig=…` | Signed link (order files, documents, review copies). Valid 12 to 24 h. **Do not store it**; after that it answers 403. Read the parent object again to get a new one |
| `/brand/…`, `/illustrations/…`, `/library/…`, `/review/<token>` | Relative: put `https://www.edityaicreate.com` in front. Seen in template covers, cover pictures, built-in music and sound effects, and the draft link of an order |
| `data:image/…;base64,…` | `User.image` and template covers can be data URLs |

---

### 1.6 Lists in pages

Every list marked "pages of ≤n" in section 4 takes two parameters and answers `{items, nextCursor, total}`:

| | |
|---|---|
| `limit` | Rows per page, 1 to n. **Send it.** Without it the answer holds n rows, as it did before there were pages, so an app from before them keeps what it had |
| `cursor` | The `nextCursor` of the page before, untouched. Same filters, same `sort` |
| `total` | How many rows the filters match in all, on every page. Show this one, never the number of rows read so far |
| `nextCursor` | `null` on the last page |

- A cursor names the last row sent, not a position. Rows that come or go while somebody scrolls never make another row appear twice or go missing. A row that moves to another place in the order (a post that gets promoted, an order with a new message) can come a second time: **drop rows whose `id` is already on screen.**
- What a list is filtered or split by has to be asked of the server (`side`, `state`, `open=1`, `project=1`…). Filtering a page on the device gives short or empty pages and wrong counts.
- 400 with `code: "cursor"`: the cursor is not one of this list in this order. Start again from the first page.
- Pull to refresh, a changed filter and a changed sort start again without a cursor.

**The messages of an order run backwards.** `GET /v1/market/orders/:id?messages=40` gives the room with its newest 40 messages and `messagesPage: {nextCursor, total}`. `GET /v1/market/orders/:id/messages?limit=40&cursor=` gives the ones before them. The messages of a page come oldest first, ready to go above what is on screen. Send `?messages=40` with `/actions`, `/messages` and `/review` too: they answer with the whole room. When such an answer arrives while older messages are on screen, keep those that are older than its first message. Without `messages` the room holds every message and `nextCursor` is null. Once one side blocked the other, the room holds no messages, `messagesPage.total` is 0, and `/messages` answers 403 with `code: "blocked"`, whatever cursor was kept.

The room draws `events` between the messages and the server always sends all events. While `nextCursor` is not null, hide the events older than the oldest message on screen, or they would pile up above it.

## 2. Sign-in

### 2.1 How it works today

1. Accounts live in **Better Auth 1.7.30 inside the web app** (`etidy/src/lib/auth.ts`, served by `etidy/src/app/api/auth/[...all]/route.ts`). It writes `users`, `auth_sessions`, `auth_accounts`, `auth_verifications` and `auth_rate_limits` in the same Postgres the API uses.
2. The browser holds a cookie `__Secure-edity.session_token=<token>.<signature>` (HttpOnly, Secure, SameSite=Lax, 30 days).
3. The web app reads `GET /api/auth/get-session`, takes `session.token` (the raw 32-character token) and sends it to the API as `Authorization: Bearer <token>`.
4. The API (`edity_backend/src/lib/auth.ts`, middleware `session`) looks the token up on every request: `auth_sessions.token = $token and expires_at > now()`. There is no JWT and no shared secret. Deleting the row signs the device out at once.
5. `GET /v1/auth/me` gives the API's view of the account (`User`, credits, plan, creator profile).

| Setting | Value |
|---|---|
| Session life | 30 days from sign-in |
| Extension | Any `GET /api/auth/get-session` on the **web host** that is more than 1 day after the last extension moves the end to 30 days from now. The token stays the same. **The API never extends a session**, so an app that only talks to the API is signed out after 30 days |
| Password | 8 to 128 characters, email must be verified before the first session |
| Email code | 6 digits, 10 minutes, 5 tries |
| Code limits | 12 codes a day per email, 60 a day per IP address |
| Password limits (new) | Wrong passwords count **per account**: 10 a day from one network, 100 a day from all networks together. Over it: 429 `TOO_MANY_PASSWORDS`, even with the right password. The email code and Google still work; the right password or a reset clears the count |
| Request limits (new) | Per IP address and path. 10 per 10 s: `/sign-in/*`, `/sign-up/*`, `/email-otp/verify-email`, `/email-otp/check-verification-otp`, `/email-otp/reset-password`. 10 per 60 s: `/email-otp/send-verification-otp`, `/email-otp/request-password-reset`. 3 per 10 s: `/change-password`, `/change-email`. 3 per 60 s: `/email-otp/request-email-change`, `/email-otp/change-email`. Everything else: 100 per 60 s. `/get-session`: no limit |
| Social | Google when the server has its keys; Apple when `APPLE_BUNDLE_ID` is set (2.7) |
| Plugins | `emailOTP` and `bearer` (new), which takes the signed token only (2.5) |

Errors from the sign-in host have another shape than the API: `{ "code": "INVALID_OTP", "message": "รหัสไม่ถูกต้อง ตรวจอีกครั้งหรือขอรหัสใหม่" }`. `message` is Thai (mapped in `etidy/src/lib/auth-errors.ts`), `code` is stable.

### 2.2 Sign-in endpoints (base `https://www.edityaicreate.com/api/auth`)

All bodies are JSON. The last column says what the call needs: nothing, or `Authorization: Bearer <authToken>` (2.5). An app can make all of them (new); without the release only those that need nothing work.

| Call | Body | 200 answer | Needs |
|---|---|---|---|
| `POST /sign-up/email` | `{name, email, password}` | `{token: null, user}`; a 6-digit code is mailed. An address that already has an account gets the same answer on purpose | nothing |
| `POST /email-otp/verify-email` | `{email, otp}` | `{status: true, token, user}`. Signs in | nothing |
| `POST /sign-in/email` | `{email, password}` | `{redirect: false, token, user}`. 401 `INVALID_EMAIL_OR_PASSWORD`; 403 `EMAIL_NOT_VERIFIED` (a new code was mailed, go to the code screen) | nothing |
| `POST /email-otp/send-verification-otp` | `{email, type}`; type `sign-in`, `email-verification`, `forget-password` | `{success: true}` | nothing |
| `POST /sign-in/email-otp` | `{email, otp, name?}` | `{token, user}`. Creates the account when there is none; the name defaults to the part before @ | nothing |
| `POST /email-otp/check-verification-otp` | `{email, type, otp}` | `{success: true}`, the code stays usable | nothing |
| `POST /email-otp/request-password-reset` | `{email}` | `{success: true}` | nothing |
| `POST /email-otp/reset-password` | `{email, otp, password}` | `{success: true}`. Ends all sessions; does not sign in, so call `/sign-in/email` next | nothing |
| `POST /sign-in/social` | `{provider: "google" \| "apple", idToken: {token, nonce?, user?}}` | `{redirect: false, token, user}`. 401 `INVALID_TOKEN` when the audience is wrong | nothing. Audiences: 2.6 |
| `GET /get-session` | | `{session: {id, token, userId, expiresAt, createdAt, updatedAt, ipAddress, userAgent}, user}` or `null` | `authToken` |
| `POST /sign-out` | `{}` | `{success: true}` | `authToken` |
| `POST /update-user` | `{name?, image?}`; `image: null` removes it. The web app sends a small data URL | `{status: true}` | `authToken`. The name alone can also be changed with `PATCH /v1/auth/me` |
| `POST /change-password` | `{currentPassword, newPassword, revokeOtherSessions: true}` | `{token, user}`. **With `revokeOtherSessions` a new token comes back: store it, the old one is dead** | `authToken` |
| `POST /email-otp/request-email-change` | `{newEmail}` | `{success: true}`, code goes to the new address | `authToken` |
| `POST /email-otp/change-email` | `{newEmail, otp}` | `{success: true}` | `authToken` |
| `GET /list-accounts` | | `[{id, accountId, providerId, userId, createdAt, updatedAt, scopes}]`; `providerId` is `credential`, `google`, (`apple`) | `authToken` |
| `POST /link-social` | `{provider, idToken: {token}}` | Connects Google or Apple to this account. Same email address only | `authToken` |
| `POST /unlink-account` | `{accountId}` | `{status: true}`. The last way in cannot be removed (`FAILED_TO_UNLINK_LAST_ACCOUNT`). Needs a session younger than 1 day | `authToken` |
| `GET /list-sessions` | | `[{id, token, createdAt, expiresAt, ipAddress, userAgent}]`. Needs a session younger than 1 day, else 403 `SESSION_NOT_FRESH` | `authToken` |
| `POST /revoke-session` | `{token}` | `{status: true}` | `authToken` |
| `POST /revoke-other-sessions` | `{}` | `{status: true}` | `authToken` |

`user` here is `{id, name, email, emailVerified, image?, createdAt, updatedAt}`. For credits, plan and role use `GET /v1/auth/me`.

Codes the app should handle by name: `INVALID_EMAIL_OR_PASSWORD`, `EMAIL_NOT_VERIFIED`, `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`, `PASSWORD_TOO_SHORT`, `SESSION_NOT_FRESH` (ask the user to sign in again), `CREDENTIAL_ACCOUNT_NOT_FOUND` (Google account without a password: send them to the reset flow to set one), `PROVIDER_NOT_FOUND`, `TOO_MANY_PASSWORDS` (429: offer the email code or the reset). The other 429 has no code, only the Thai message.

### 2.3 Right after sign-in

1. Take `token` from the answer body and the header `set-auth-token` (2.5). Store both in Keychain / Keystore-backed storage.
2. `GET /v1/auth/me` with it. This call also gives the sign-up credits, settles a referral, adds a Pro account's monthly credits and creates an empty creator profile. `welcomeCredits` is present once: show the greeting.
3. If the app was opened from an invite link, `POST /v1/referrals/claim {code}`.

### 2.4 Traps for a client that is not a browser (measured)

| Trap | What happens | Do |
|---|---|---|
| Cookies kept by the HTTP library | The sign-in answer sets a cookie. On the next `POST` the cookie goes along without an `Origin` header, and Better Auth answers 403 `MISSING_OR_NULL_ORIGIN`. Even signing in again fails | Switch cookies off for this client: `httpShouldSetCookies = false`, `httpCookieStorage = nil` (URLSession); no `CookieJar` (OkHttp, which is its default) |
| Own `Origin` header | `Origin: edity://` answers 403 `INVALID_ORIGIN` | Send no `Origin` |
| `POST /sign-out` with the raw token (or before the release) | Answers `{"success": true}` and **deletes nothing**. The token works for up to 30 more days | Send `authToken` |
| `get-session` with the raw token (or before the release) | Answers 200 `null`, not 401. Every other signed-in call answers 401 | Send `authToken` |
| No `set-auth-token` in the answer | The header is left out for anything that looks like a browser: a request with `Sec-Fetch-Site`, `Origin` or `Cookie`. A page must never be able to read the string the cookie protects | Send none of the three. `fetch` in Node sends them: test with curl |
| `callbackURL: "edity://…"` | 403 `INVALID_CALLBACK_URL` | Not needed with ID-token sign-in |
| Opening the Google address fetched by the app | `POST /sign-in/social` without an ID token returns an address **and** sets a signed `state` cookie. Opened in the system browser the cookie is missing, and the return ends on `/auth/error?error=state_mismatch` | Use ID-token sign-in (2.6) |
| Two forms of the token | The response header `set-auth-token` holds `<token>.<signature>`, containing `.`, `/`, `+`, `=`. The **API refuses that form** (its lookup is on the raw token) | Raw token (`body.token`) for the API. Signed token only for the sign-in host (2.5) |

### 2.5 Two strings from one sign-in (new)

The sign-in host accepts `Authorization: Bearer`, but only the **signed** form of the token. The raw token is sent to a second host and stored as plain text in the database; it must not be enough to change an email address or a password.

So the app keeps **two strings from the same sign-in**:

| Name | Where it comes from | Sent to |
|---|---|---|
| `apiToken` | `token` in the body of any sign-in call | `editybackend.vercel.app` |
| `authToken` | response header `set-auth-token` of the same call | `www.edityaicreate.com/api/auth/*` |

Every way in gives both: password, email code, verified email, Google, Apple. They are the same session: `authToken` starts with `apiToken + "."`. Whenever an answer carries `set-auth-token` (change password does), replace both. `apiToken` is the part before the first `.`.

**App launch, at most once a day:** `GET /api/auth/get-session` with `authToken`. A body of `null` means signed out. Otherwise the session has been extended (measured: the end moves, the token stays).

**Sign-out:** `POST /api/auth/sign-out` with `authToken`, then delete both strings. The session row is deleted, so `apiToken` stops working at once (measured).

On the server this is `appTokens()` in `etidy/src/lib/auth.ts`. What the browser gets did not change.

### 2.6 Google on the phone

Get an ID token on the phone and send it to the sign-in host. Accepted audiences: the web client id (`GOOGLE_CLIENT_ID`) and every id in `GOOGLE_NATIVE_CLIENT_IDS` (new), both set in the web project. `GET /v1/app/config` tells the app which ids to use (`google`); a missing id hides the button.

| | iPhone | Android |
|---|---|---|
| How | The system browser sheet (`ASWebAuthenticationSession`) with PKCE and the **iOS** client id (`iosClientId`); it comes back on the reversed client id | Credential Manager, `GetGoogleIdOption` with `setServerClientId(webClientId)` |
| Audience of the token | The iOS client id: it must be in `GOOGLE_NATIVE_CLIENT_IDS` | The web client id. Google also needs an Android client for the package name and signing key in the same project |
| Nonce | Make one, put it into the request to Google, send the same string as `nonce` | The same, through `setNonce` |

```json
POST https://www.edityaicreate.com/api/auth/sign-in/social
{ "provider": "google", "idToken": { "token": "<id token>", "nonce": "<the raw nonce, if one was used>" } }
→ { "redirect": false, "token": "…32 characters…", "user": { … } }
```

A Google account with the same email address as an existing account is joined to it (Google is a trusted provider in `account.accountLinking`).

No `callbackURL` is needed, and none to `edity://` is accepted: no redirect of the sign-in host returns to the app.

### 2.7 Sign in with Apple

Apple's App Store rule 4.8 asks for a privacy-preserving sign-in choice when an app offers Google for its main account; Sign in with Apple meets it. The rule text was not re-read for this document. Plan for it on iPhone. The server side is ready (new) and off until `APPLE_BUNDLE_ID` is set in the web project; `features.apple` in the app config (`APP_APPLE_SIGN_IN`) says whether to show the button.

`ASAuthorizationAppleIDProvider` gives an identity token whose audience is the bundle id. Send:

```json
{ "provider": "apple",
  "idToken": { "token": "<identityToken>", "nonce": "<raw nonce>",
               "user": { "name": { "firstName": "…", "lastName": "…" }, "email": "…" } } }
```

Apple gives the name only the first time, so pass it then. Better Auth accepts the nonce raw or as its SHA-256. A user who hides their address gets a new account with a relay address; they can connect it to an existing one later with `/link-social` only if the addresses match. The link is a row in `auth_accounts`.

Only the bundle id is accepted as the audience, so this works in the iPhone app and not on the web or Android: those need Apple's browser flow with a service id and a client secret, which is not built. Apple also asks apps to revoke its token when an account is deleted; that needs a key from the Apple account and is not built either.

### 2.8 Deleting an account (new)

`POST /v1/me/delete` on the **API host**, with `apiToken`: 4.20. Afterwards every session and sign-in method is gone, so the app only forgets both strings. The web has the same under `/account/settings/security`.

---
## 3. Screens and the calls behind them

Paths on the left are the web routes. "Device" means work with no server call (section 6).

| Area | Screen | Calls |
|---|---|---|
| Home | `/` | `GET /v1/templates?sort=popular`, `GET /v1/market/services?sort=recommended`, `GET /v1/market/jobs` |
| Studio | `/studio` | `GET /v1/ai/status`, `GET /v1/credits`, `GET /v1/ai/preview`, `GET /v1/me/memory`, then section 5. After: `GET /v1/credits?run=`, `POST /v1/me/memory/edits`, `POST /v1/me/memory/styles` |
| Image studio | `/images` | `GET /v1/ai/status`, `POST /v1/ai/image` |
| Editor | `/editor` | Device, `GET/PUT/DELETE /v1/projects`, `GET /v1/sounds`, `POST /v1/ai/image`, chat edits through `POST /v1/ai/revise`, save through `POST /v1/hub/videos` |
| Templates | `/templates`, `/templates/[id]`, `/templates/new` | `GET /v1/templates`, `GET /v1/templates/:id`, `/use`, `/unlock-credits`, `/save`, `/export`; new: `POST /v1/ai/template`, `POST /v1/templates`. Style tab: `GET /v1/style-packs`, `/mine`, `POST /:id/claim` |
| Jobs | `/jobs`, `/jobs/[id]`, `/jobs/new` | `GET /v1/market/jobs`, `/jobs/:id`, `POST …/proposals`, `…/accept`, `…/close`, `POST /v1/ai-tools/proposal-coach`; new: `GET /v1/employer/profile`, `/plan`, `POST /v1/ai-tools/smart-brief`, `POST /v1/market/jobs` |
| Hire | `/hire`, `/hire/services/[id]`, `/hire/creators/[id]`, `/for-brands`, `/for-creators` | `GET /v1/market/services`, `/services/:id`, `/creators`, `/creators/:id`, `PUT /v1/employer/saved/:id`, `POST /v1/market/orders` |
| Order room | `/orders/[id]` | `GET /v1/market/orders/:id`, `/actions`, `/messages`, `/review`, checkout (4.17), `GET /v1/hub/videos`, `POST /v1/ai-tools/compliance`, `POST /v1/reviews` |
| Deal link | `/deal/[token]` | `GET /v1/market/deals/:token`, `POST …/accept` |
| Clip review | `/review/[token]` | `GET /v1/reviews/:token`, `/unlock`, `/comments`, `/approve`, `/changes`; owner: `/release`, `GET /v1/hub/videos/:id` |
| Media kit, public | `/m/[handle]` | `GET /v1/mediakit/:handle`, `/event`, `/inquire` |
| Hub home | `/hub` | `GET /v1/hub/overview`, `/planner`, `/plan` |
| Hub planner | `/hub/planner` | `GET /v1/hub/planner`, `POST/PATCH/DELETE …/items`, `POST /v1/ai-tools/script`, `/compliance` |
| Hub videos | `/hub/videos` | `GET /v1/hub/videos`, `/videos/:id`, `PATCH`, `DELETE`, `GET /v1/hub/plan`, `GET /v1/reviews/mine`, `POST /v1/reviews`, `/version`, `POST /v1/ai-tools/hooks`, `/lemon8` |
| Hub portfolio | `/hub/portfolio` | `GET /v1/hub/profile`, `PUT /v1/hub/portfolio` |
| Hub profile | `/hub/profile` | `GET/PUT /v1/hub/profile`, `POST /v1/ai-tools/bio-coach` |
| Hub services | `/hub/services`, `/new`, `/[id]` | `GET/POST/PUT/DELETE /v1/hub/services` |
| Hub deals | `/hub/deals` | `GET /v1/hub/invites`, `POST /v1/hub/invites/:id`, `GET /v1/market/orders`, `GET/POST /v1/market/deals`, `…/cancel` |
| Hub media kit | `/hub/mediakit` | `GET /v1/mediakit/hub/radar`, `PUT /v1/mediakit/hub/config`, `PATCH /v1/mediakit/hub/inquiries/:id`, `GET /v1/mediakit/:handle` |
| Hub channel | `/hub/channel` | `GET/PUT/DELETE /v1/hub/channel`, `/clips`, `/days/:day`, `/connect`, `/connected`, `/refresh` |
| Hub finance | `/hub/finance` | `GET /v1/hub/finance/summary`, `PUT /v1/hub/finance/tax-info`, planner items, `POST /v1/ai-tools/bio-coach` |
| Hub plan | `/hub/plan` | `GET /v1/hub/plan`, `GET /v1/referrals/me`, checkout |
| Employer home | `/employer` | `GET /v1/employer/overview`, `/profile`, `/campaigns` |
| Employer find, saved | `/employer/find`, `/saved` | `GET /v1/market/creators`, `POST /v1/employer/match`, `GET/PUT/DELETE /v1/employer/saved` |
| Employer jobs | `/employer/jobs` | `GET /v1/market/jobs/mine` |
| Employer campaigns | `/employer/campaigns` | `GET/POST/PATCH /v1/employer/campaigns`, `/invite`, `/members/:mid/hire`, `DELETE …/members/:mid`, checkout kind `campaign` |
| Employer packs, orders, plan, profile | | `GET /v1/employer/packs`, `GET /v1/market/orders`, `GET /v1/employer/plan`, `GET/PUT /v1/employer/profile` |
| Account | `/account`, `/account/settings/*` | `GET /v1/credits`, `/credits/history`, `GET/PUT/PATCH/DELETE /v1/me/memory…`, `GET /v1/templates/mine`, `GET /v1/market/orders`, `PATCH /v1/auth/me`, sign-in host calls (2.2), `POST /v1/me/delete` |
| App start | | `GET /v1/app/config`, `GET /v1/app/catalog`, `GET /v1/auth/me` |
| Checkout sheet | everywhere | `GET /v1/payments/catalog`, `POST /checkout`, `GET /:id`, `POST /:id/slip` |

**Badges.** Remote delivery is optional (7.1). The app still refreshes badge counts independently. `GET /v1/me/waiting` (4.20) answers all counts at once; ask when a screen opens, at most once a minute. (The web still reads the two overviews: `HubOverview.ordersToDo`, and `EmployerOverview.ordersToDo + proposalsNew`.)

**Reports.** People, messages, jobs, services, reviews, templates and style packs: 4.21. A problem with an order is raised with the `dispute` action.

Header names, for the same words in the tab bar: `หน้าแรก` home, `ตัดคลิป` studio, `สร้างภาพ` images, `เทมเพลต` templates, `งาน` jobs, `จ้างครีเอเตอร์` hire, `งานของฉัน` hub, `พื้นที่นายจ้าง` employer, `ตัดต่อเองใน Editor` editor.

---

## 4. Endpoint reference

`→` is the 200 answer. `≤n` after a text field is its maximum length in characters (longer text is cut, unless a minimum is also given). Every (auth) call can answer 401.

### 4.1 Account `/v1/auth`

| Call | Body → answer |
|---|---|
| (auth) `GET /v1/auth/me` | → `{user: User, creator?: CreatorProfile, welcomeCredits?: number}`. Side effects: 2.3 |
| (auth) `PATCH /v1/auth/me` | `{name?: ≤60, role?: "creator"\|"brand", creator?: {bio ≤300, city ≤60, categories ≤5, platforms ≤7}}` → `{user, creator?}`. Send only `name` and `role`. The `creator` part does not check category and platform keys; edit the profile through `PUT /v1/hub/profile` |

`User` as JSON:

```json
{ "id": "usr_…", "name": "…", "email": "…", "role": "creator", "creatorId": "cr_…", "demo": false,
  "createdAt": "2026-12-15T15:25:44.101Z", "emailVerified": true, "image": "https://… or data:…",
  "status": "standard", "credits": 100, "plan": "free", "planUntil": "…", "referralCode": "ED1A2B3C" }
```

`status`: `standard` pays with credits, `trial` uses the AI free, `suspended` AI is off. `role` only decides which side the app opens on; every account can do both.

### 4.2 Credits `/v1/credits`

| Call | Answer |
|---|---|
| (auth) `GET /v1/credits?run=<runId>` | `CreditSummary`; `runSpent` only when `run` is given. `typical` holds the "about N credits" numbers |
| (auth) `GET /v1/credits/history` | `{items: CreditEntry[], nextCursor, total}`, pages of ≤40, newest first, one line per edit. The same rows are also in `entries`, the old name. Labels for `what`: A.4 |

Show a history line as: `free` → `ฟรี (ปกติ N)`; positive → `+N`; 0 → `น้อยกว่า 1`.

### 4.3 What the AI remembers `/v1/me/memory`

Every call but the last answers the full `CreatorMemory`.

| Call | Body |
|---|---|
| (auth) `GET /` | |
| (auth) `DELETE /` | Forget everything |
| (auth) `PUT /enabled` | `{enabled: boolean}` |
| (auth) `POST /styles` | `{dna: StyleDNA, name?, sourceName?, makeDefault?}`. 402 `plan` (free: 1 style, Pro: 30) |
| (auth) `PATCH /styles/:id` | `{name?, isDefault?}` |
| (auth) `DELETE /styles/:id` | |
| (auth) `POST /edits` | `{preferences?: UserPreferences, summary?}`; after each finished AI edit |
| (auth) `PUT /notes` | `{notes: string[]}`, ≤20 of ≤160 |
| (auth) `POST /events` | `{kind: "clarify"\|"revise"\|"style"\|"template", text ≤240}` → `{ok: true}`. Fire and forget |

### 4.4 AI `/v1/ai`

Order of use, queueing and the full inputs are in section 5.

| Call | Body → answer |
|---|---|
| (open) `GET /status` | → see below |
| (auth) `GET /preview` | → `{available: boolean, nextAt: string\|null}`. Free try-out for an account at 0 credits: once in 30 days, verified email, status `standard` |
| (auth) `POST /preview` | Header `X-Edity-Run` required → `{ok: true}`. Calls with that run id are then free for 2 h or 0.65 USD of AI cost, always in the balanced tier |
| (auth) `GET /jobs` | → `AIJobList`, newest first, without the results. `?run=`, `?project=`, `?limit=` (50, at most 100), `?before=` = `nextBefore` of the page before |
| (auth) `POST /jobs` | `{kind, body, step?, projectId?}` → **202** `{id, status: "queued"}`, or **200** `{id, status}` when this step of this run already has a job (5.5). `kind` = a stage name, or `"upload"` |
| (auth) `GET /jobs/:id` | → `{id, kind, status: "queued"\|"running"\|"done"\|"failed", createdAt, result?, error?, errorStatus?}`. Kept for 7 days, only for its owner, then 404 |
| (auth) `DELETE /jobs/:id` | → `{ok: true}` |
| (auth) `POST /upload` | `{blobUrl, name, mimeType}` or multipart (`file`, `name`, `mimeType`; under 4.5 MB) → `GeminiFile {name, uri, mimeType, state}` |
| (auth) `GET /files/:id` | `:id` is `name` without `files/` → `GeminiFile`; `state` `PROCESSING` or `ACTIVE`. 422 failed, 404 after 48 h |
| (auth) `POST /refine`, `/analyze`, `/clarify`, `/synthesize`, `/plan`, `/review`, `/revise`, `/style-reference`, `/pictures`, `/overlays`, `/template` | 5.5 |
| (auth) `POST /image` | below. Never queued, up to 150 s. Name its step and a drawn picture is kept for 7 days (5.5) |

```ts
// GET /v1/ai/status
interface AIStatus {
  configured: boolean;                                  // false: no AI at all, hide the Studio's AI button
  providers: { gemini: boolean; openai: boolean };
  defaultTier: "pro" | "balanced";                      // "pro"
  models: Record<string, string>;
  queue: boolean;                                       // true: send stages through POST /jobs
  queueMaxBytes: number;                                // 600000; larger bodies go direct
  resume: boolean;                                      // true: name each step, an edit can go on later (5.5)
  images: { search: boolean; gemini: boolean; openai: boolean };
  review: "always" | "auto";
  reviewByTier: Record<"pro" | "balanced", "always" | "auto">;   // { pro: "always", balanced: "auto" }
  credits: {
    signupBonus: number; pricingStage: number; proDiscountPct: number;
    typical: {
      clip: number; clipWithReference: number; revise: number; image: number; template: number;
      tiers?: Record<"balanced" | "pro", TierTypicalCredits>;
      pictures: { base: number; each: number; max: number };   // max 6
      overlays: { base: number; each: number; max: number };   // max 4
    };
  };
}

// GET /v1/ai/jobs
interface AIJobList { jobs: AIJob[]; keepDays: number; nextBefore?: string }
interface AIJob {
  id: string; kind: string; status: "queued" | "running" | "done" | "failed";
  runId?: string; step?: string; projectId?: string;
  createdAt: string; updatedAt: string; expiresAt: string;
  resultPath?: string;                                  // done: GET it, as often as needed, at no cost
  credits: number; free: boolean;                       // whole credits taken; 0 while it runs and when it failed
  error?: string; errorStatus?: number;
}
```

**`POST /v1/ai/image`**

```ts
type ImageRequest =
  | { mode: "search"; query: string; look?: ImageLook }                     // free, also at 0 credits; query ≤120
  | { mode: "generate"; provider: "gemini" | "openai"; prompt: string;      // prompt ≤600
      look?: ImageLook; style?: ImageStudioStyle; aspect?: ImageStudioAspect; // default "realistic", none, "1:1"
      enhance?: boolean;
      source?: { data: string /* base64, ≤4,000,000 chars */; mimeType: "image/png" | "image/jpeg" | "image/webp" } };

interface ImageAnswer { image: {
  data: string; /* base64 */ mimeType: string; width?: number; height?: number;
  transparent: boolean;
  whiteBackground?: boolean;   // true: cut the white background out on the device
  credit: ImageCredit;         // must be shown next to a picture found by search
  model?: string; enhancedPrompt?: string;
} }
```

Errors: 400 input, 404 nothing found, 413 source too large, 422 blocked by the provider, 429 busy, 502/503 provider down or no key.

### 4.5 Uploads, files, visits

| Call | Body → answer |
|---|---|
| (open) `GET /v1/uploads/status` | → `{ready: boolean, access: "public"\|"private"\|null, maxBytes: 524288000, prefix: string}` |
| (auth) `POST /v1/uploads` | `{kind \| orderId, name, contentType, size?}` (`kind`: `ai`, `image`, `video`, `project`, `preview`, `doc`) → `UploadTarget` `{method, url, headers}` (new), or a token for an upload in parts. Both in 5.3 |
| (open) `GET /v1/files/*` | The file itself (1.5) |
| (open) `GET /v1/sounds?kind=music\|sfx&category=&q=` | → `Paged<Sound>`, pages of ≤400, plus `categories: string[]`, the ones that have sounds. Search (label, title, tags, author, Thai name of the category) and category are for the server: a page is not the library. `url` can be relative. Categories: A.1 |
| (open) `POST /v1/events` | `{kind: "view"\|"editor_open"\|"export"\|"template_use", path, visitor: 8–64 chars}` → 204. Anonymous usage count. The web keeps `v_<20 hex>` per install and sends nothing when the browser asks not to be tracked |

### 4.6 Templates `/v1/templates`

| Call | Body → answer |
|---|---|
| (open) `GET /?q=&category=&sort=` | sort `recommended` (default), `popular`, `new`, `free`, `paid` (and `usable=1`: only those this person can use without buying, for an app that sells nothing) → `Paged<Template & {saved, owned}>`, pages of ≤500. **Each item carries its full spec, so ask for small pages** (24) |
| (auth) `GET /mine` | → `{made: Template[], saved: Template[], bought: Template[], earnings: number, exportsThisMonth: number}` |
| (open) `GET /:id` | → `{template, related: Template[] ≤6}` |
| (open) `POST /:id/use` | → `{spec: TemplateSpec, template}`. Counts a use and returns the full spec. Signed out works for free ones. 402 `plan` when it is paid and not owned |
| (auth) `POST /:id/unlock-credits` | → `{template, credits}` (balance left). Costs `Template.creditPrice`, 10 to 15 (12 when absent). 402 `credits` |
| (auth) `POST /:id/save` | Toggles → `{template}` |
| (auth) `POST /:id/export` | → `{ok: true}`. Call after a video made from the template is exported; royalties are paid from it |
| (auth) `POST /` | `{spec: TemplateSpec, title? ≤40, description? ≤160, price? 0–999, cover?, publish?, fromAI?}` → `{template}`. `cover`: JPEG data URL ≤400,000 characters |
| (auth) `PATCH /:id` | Any of `title, description, price, publish, spec, cover` → `{template}` |
| (auth) `DELETE /:id` | → `{ok: true}` |

A paid template the caller does not own comes as an **outline** everywhere: slots with `motion: "none"`, texts with `offset: 0`, `duration: 0`, `preset: ""`, `animationIn: ""`, sounds with `id: ""`, no stickers. Decode those fields as plain strings.

### 4.7 Style packs `/v1/style-packs`

| Call | Body → answer |
|---|---|
| (open) `GET /?q=&category=&others=1&usable=1` | → `Paged<StylePack>`, pages of ≤100. `others=1` leaves out the person's own (they are in `/mine`), `usable=1` those they would have to buy |
| (open) `GET /:id` | → `{pack: StylePack}`. One pack, for a screen opened by a link. 404 |
| (auth) `GET /mine` | → `{made: StylePack[], bought: StylePack[], earningsNetThb: number}` |
| (auth) `POST /` | `{styleProfileId, title 3–60, description ≤400, category, price: 0 or 99–299, sampleBefore?, sampleAfter?, publish?}` → `{pack}`. Samples are clips of the own library; a paid pack needs `sampleAfter` |
| (auth) `PATCH /:id` | Same fields → `{pack}` |
| (auth) `POST /:id/claim` | Free packs only → `{ok: true, pack}`. Paid: checkout kind `style_pack` |
| (auth) `DELETE /:id` | → `{ok: true, deleted: boolean}` (`false`: it was sold before, so it is only hidden) |

### 4.8 Finding people and services `/v1/market`

| Call | Answer |
|---|---|
| (open) `GET /meta` | `{categories, platforms, fees}`: key → Thai label maps, and the fee constants |
| (open) `GET /services?q=&category=&platform=&minFollowers=&maxPrice=&verified=1&sort=` | sort `recommended`, `rating`, `orders`, `price_asc`, `price_desc` → `Paged<ServiceCard>`, pages of ≤300 |
| (open) `GET /services/:id` | `{service: ServiceCard, creator: CreatorProfile, reviews: Review[] ≤50, reviewsPage: PageInfo, reviewScores: Review["scores"] \| null (averages over all reviews), more: ServiceCard[], similar: ServiceCard[] ≤4, mine: boolean}`. 404 for drafts of others |
| (open) `GET /creators?q=&category=&platform=&style=&deal=&minFollowers=&maxPrice=&open=1&verified=1&sort=` | sort `recommended`, `followers`, `rating`, `new`, `price_asc` → `Paged<CreatorCard>`, pages of ≤200. `saved` only when signed in |
| (open) `GET /creators/:idOrHandle` | `{creator: CreatorProfile, services: ServiceCard[], reviews: Review[] ≤50, reviewsPage: PageInfo, templates: Template[] (outlines), mine: boolean, saved?: boolean}` |
| (open) `GET /creators/:idOrHandle/reviews` | → `Paged<Review>`, pages of ≤50, newest first. `reviewsPage.nextCursor` above goes on here |

A public `CreatorProfile` never holds `userId`; `score` is there once the creator has 3 finished orders and a rating. Cards that were paid to come first carry `boosted` (`featured` on jobs). Always label them `โปรโมต`.

### 4.9 Orders `/v1/market/orders`

Every order call answers an `OrderView`:

```ts
interface OrderView {
  order: Order;                              // Appendix B.1; hasProject instead of the project file
  party: "buyer" | "creator" | null;
  actingAsDemoCreator: boolean;              // sample creator: the buyer plays both sides; a message for the creator side needs as: "creator"
  freePay: boolean;                          // true: action "pay" works. false: open checkout kind "order"
  payable: number;                           // what the buyer pays, baht, fees included
  creatorNet: number;                        // what the creator receives
  creator?: CreatorProfile;                  // without userId
  brief?: { title: string; body: string; goal: CampaignGoal | string; evergreen: boolean; threeHooks: boolean;
            details: Record<string, string | string[] | number | boolean> };   // StructuredBrief, 4.10
  contact?: { handle: string; note: string; line?: string; phone?: string; email?: string };  // after payment
}
```

| Call | Body |
|---|---|
| (auth) `POST /` | `{serviceId, tier: "basic"\|"standard"\|"premium", note? ≤1000, editableHandoff?, sparkAdsDays?: 0\|30\|90\|365}` |
| (auth) `GET /?side=&state=&sort=&chats=` | → `OrdersPage`, pages of ≤200. `side`: `buyer` or `creator`, else both; the caller is the buyer when `buyerId` equals their user id. `state`: `waiting` (the next step is this person's), `moving`, `done`, `open` (not completed, cancelled or refunded), `finished` (completed or refunded), `drafting` (a draft is expected). `sort`: `turn` (waiting, then moving, then done, newest first in each), `activity` (latest message or step first, done last), else newest first. `counts: {waiting, moving, done, buying, selling}` is about all orders, whatever `state` says; the first three follow `side`. `chats=1` is for a list of conversations: an order whose chat a block closed is left out of rows, `total` and `counts`, except paid work that still goes on, which comes after everything else. An unpaid order that a block or a takedown stopped (`chatClosed`, `sourceRemoved`) waits for nobody. With `limit` an order holds its newest 30 messages only, and none while `chatClosed` |
| (auth) `GET /:id?messages=40` | Also moves the order on when its 72 hours ran out. `messages`: see 1.6 |
| (auth) `GET /:id/messages` | → `Paged<OrderMessage>`, pages of ≤100, backwards from the newest: see 1.6 |
| (auth) `POST /:id/actions` | `{action: OrderAction, note?, link?, trackingNo?, carrier?, sparkCode?, editableProject?}` |
| (auth) `POST /:id/messages` | `{text ≤1000, as?: "creator"}`. Phone numbers and LINE ids are masked until the order is paid |
| (auth) `POST /:id/review` | `{scores: {response, service, skill, value}: 1–5 each, text ≤800}`. Buyer, once, after `completed` |

The room has no live channel. The web reads the order again after each action and when the page opens; an app should poll slowly (20 to 30 s) while the room is on screen.

**Who may do what**

| Action | Who | In state | Needs | Result |
|---|---|---|---|---|
| `pay` | buyer | `awaiting_payment` | `freePay`, else 402 `payment` | `in_progress` |
| `accept_terms` | either | `awaiting_payment`, `in_progress`, `draft_submitted`, `revision_requested` | | Stored per side |
| `set_tracking` | buyer | `in_progress`, `revision_requested` | `trackingNo` ≤60, `carrier?` ≤40 | Product sent |
| `confirm_received` | creator | same | | The work days start now, `dueAt` is set |
| `submit_draft` | creator | `in_progress`, `revision_requested` | `link` (http/https ≤400), terms accepted by the creator first | `draft_submitted`, 72 h start |
| `request_revision` | buyer | `draft_submitted` | `note` ≥5, revisions left | `revision_requested` |
| `approve_draft` | buyer | `draft_submitted` | | `draft_approved`; `completed` when `needsPost` is false |
| `submit_post` | creator | `draft_approved` | `link` | `posted`, 72 h start |
| `confirm_post` | buyer | `posted` | | `completed` |
| `submit_spark_code` | creator | `draft_approved`, `posted`, `completed` | `sparkCode` ≤160 | Only when `sparkAdsDays > 0` and `needsPost` is not false |
| `handoff_project` | creator | `in_progress` … `completed` | `editableProject` (project JSON ≤1,500,000 characters, its files uploaded with `{orderId}`, 5.3) | Only when `editableHandoff` |
| `cancel` | either | `awaiting_payment` | Not while a slip is being checked | `cancelled` |
| `dispute` | either | `in_progress`, `draft_submitted`, `revision_requested`, `draft_approved`, `posted` | `note` ≥10 | `disputed`, Edity decides |

After 72 hours without an answer a draft or a post is accepted by itself (`autoAt`). A draft link can be relative (`/review/<token>`).

Money: the buyer pays `price + buyerFee + 300 (editable handoff)`; the creator gets `price − creatorFee + 200 (editable handoff)`. Percentages in `FEES`, Appendix A.1. **Show `payable` and `creatorNet` from the server, do not compute them.**

### 4.10 Jobs `/v1/market/jobs`

| Call | Body → answer |
|---|---|
| (open) `GET /?q=&category=&platform=` | → `Paged<JobPost>`, pages of ≤300, promoted first, then newest |
| (auth) `GET /mine` | → `{posted: JobPost[], offered: (Proposal & {job: JobPost})[]}` |
| (open) `GET /:id` | → `{job: JobPost & {fixedPrice?: number}, isOwner: boolean, proposals: Proposal[], employer?: EmployerPublic}`. All proposals for the owner, only the own one for a creator |
| (auth) `POST /` | below → `{job}` |
| (auth) `POST /:id/close` | → `{job}` |
| (auth) `POST /:id/proposals` | `{message? ≤2000, price ≥100, days 1–90}` → `{proposal}`. The creator's profile goes with it, so a message is not needed. `price` must equal `fixedPrice` when the job has one; 0 is allowed for `barter`. 403 `profile` without a published creator profile. One per job |
| (auth) `POST /:id/proposals/:pid/accept` | → `OrderView` |

```ts
interface NewJob {
  title: string;                    // 8–100
  body: string;                     // 20–1500
  category?: MarketCategory;        // default "beauty"
  platforms?: Platform[];           // ≤4, default ["tiktok"]
  budgetMin: number; budgetMax: number;
  deliverables?: string[];          // ≤8 × ≤120
  followerMin?: number;
  due?: string;                     // YYYY-MM-DD, default in 14 days
  dealType?: DealType;
  referenceUrl?: string;            // http(s) ≤300
  creatorsWanted?: number;          // 1–50
  usageRights?: string;             // ≤120
  sendsProduct?: boolean;
  goal?: CampaignGoal;
  smartBrief?: StructuredBrief;
  evergreen?: boolean; threeHooks?: boolean;
  sparkAdsDays?: 0 | 30 | 90 | 365;
  editableHandoff?: boolean;
  agreementText?: string;           // ≤4000
  brandName?: string;               // creates the employer profile when there is none yet
  images?: string[];                // ≤4, uploaded first with kind "image" (4.5)
}

// Every JobPost of /jobs, /jobs/mine and /jobs/:id carries `images`, `employer` (who posted it, for the head of the card;
// no logo when an agency posts for a client) and, for a creator who already sent an offer, `applied: true`.

/** stored as a free object (keys \w{1,40}, ≤20 keys, strings ≤2000, lists ≤20 × ≤300); older rows can miss keys */
interface StructuredBrief {
  product: string; sellingPoints: string[]; bannedClaims: string[];
  mustShow: string; lengthSec: number /* 0 = free */; extra: string;
}
```

**Brief → AI prompt.** "Cut this with Edity" on an order fills the Studio's text box with these lines, skipping empty ones, joined by line breaks: `สินค้า: …` · `จุดขายที่ต้องเน้น: a, b` · `ต้องเห็นในคลิป: …` · `ห้ามใช้คำหรือคำอ้างเหล่านี้ในข้อความบนจอ: a, b` · `ความยาวประมาณ N วินาที` · goal `affiliate`: `ปิดท้ายชวนกดตะกร้า` · goal `ugc_ads`: `ใช้ยิงแอด เปิดเรื่องให้แรงใน 3 วินาทีแรก` · then `extra`, or the first 600 characters of `body`.

### 4.11 Deal links (a creator's own client) `/v1/market/deals`

| Call | Body → answer |
|---|---|
| (auth) `GET /` | → `Paged<DealInvite>`, pages of ≤50 |
| (auth) `POST /` | `{title 4–100, clientName? ≤80, price 300–1,000,000, days 1–90 (7), revisions 0–10 (2), deliverables ≤8 × ≤120, note? ≤1000, sparkAdsDays?, editableHandoff?, sendsProduct?, termsText? ≤2000}` → `{deal}`. 403 `profile`. 20 a day, the link lives 30 days |
| (auth) `POST /:id/cancel` | → `{deal}` |
| (open) `GET /:token` | → `{deal: DealInvite & {creator: CreatorCard}, mine: boolean, buyerFee: number, total: number}`. `deal.orderId` only for the two parties |
| (auth) `POST /:token/accept` | → `OrderView` |

Share address: `https://www.edityaicreate.com/deal/<token>`.

### 4.12 Creator Hub `/v1/hub`

| Call | Body → answer |
|---|---|
| (auth) `GET /overview` | → `HubOverview` |
| (auth) `GET /profile` | → `HubProfile` |
| (auth) `PUT /profile` | Partial, below → `HubProfile`. 400 `incomplete` when `publish: true` and something in `missing` is open. A published profile that loses a required field goes back to draft |
| (auth) `PUT /portfolio` | `{items: {id?, title ≤80 (required), platform, views, thumb, url?, videoUrl?, brand? ≤60}[] ≤12}`, replaces all → `HubProfile`. `videoUrl` must be a clip of the own library |
| (auth) `GET /services` | → `{items: Service[]}` |
| (auth) `POST /services`, `PUT /services/:id` | below → `{service}`. Max 12 |
| (auth) `DELETE /services/:id` | → `{ok: true}`. 400 when it has orders: set `status: "paused"` instead |
| (auth) `GET /videos?project=1&family=` | → `Paged<CreatorVideo>`, pages of ≤300, without the project (`hasProject`). `project=1`: only clips that have one. `family=<id>`: that clip and the versions made from it |
| (auth) `GET /videos/:id` | → `{video: CreatorVideo & {projectJson?: Project}}` |
| (auth) `POST /videos` | below → `SavedVideo` `{video, projectSaved?: false}` |
| (auth) `PATCH /videos/:id` | `{title}` → `{video}` |
| (auth) `DELETE /videos/:id` | → `{ok: true}`. 400 while a review link or a style pack uses it |
| (auth) `GET /plan` | → `PlanState` |
| (auth) `GET /planner` | → `PlannerData`, ≤1500 items and ≤200 orders |
| (auth) `POST /planner/items` | Fields below → `{item: PlannerItem}` |
| (auth) `PATCH /planner/items/:id` | Only the keys present change; `null` clears → `{item}` |
| (auth) `DELETE /planner/items/:id` | → `{ok: true}` |
| (auth) `GET /finance/summary?year=2026` | → `FinanceSummary`. `byMonth`, `byBrand` only on Pro. `payouts` is the first page of the next call with the same year, `fromEdityThb` what Edity paid in that year after tax: show that, do not add up a page |
| (auth) `GET /finance/payouts?year=` | → `Paged<Payout>`, pages of ≤100, newest first. `year`: what was paid in that year (Thai time) and what is still owed |
| (auth) `PUT /finance/tax-info` | `{fullName ≤120, taxId: 13 digits, address ≤300, promptPayId: 10, 13 or 15 digits, bankName ≤60, bankAccount ≤40}`, replaces all → `{taxInfo: CreatorTaxInfo}` |
| (auth) `GET /invites?unhired=1` | → `Paged<CampaignInvite> & {waiting: number}`, pages of ≤100, unanswered first. `unhired=1` leaves out those that became an order; `waiting` counts the unanswered ones |
| (auth) `POST /invites/:id` | `{accept: boolean, price? ≥100, message? ≤1000}` → `{status: "applied"\|"declined", price?}` |

(`POST /v1/hub/plan` only works when the server runs in test payment mode. Do not build on it.)

```ts
interface ProfilePatch {            // PUT /v1/hub/profile, every key optional
  name: string;                     // 2–60
  handle: string;                   // ^[a-z0-9][a-z0-9._]{2,23}$, unique
  tagline: string;                  // ≤80
  bio: string;                      // ≤600, 40 needed to publish
  city: string;                     // ≤60
  avatar: string;                   // url of an own image upload; "" removes it
  categories: MarketCategory[];     // ≤4
  styles: ContentStyle[];           // ≤4
  dealTypes: DealType[];            // ≤4
  rateFrom: number;
  availability: "open" | "limited" | "closed";
  platforms: { platform: Platform; followers: number; avgViews: number; url?: string }[];   // ≤7
  audience: { femalePct?: number; ages?: AgeGroup[]; note?: string /* ≤160 */ };
  contact: { line?: string /* ≤60 */; phone?: string /* ≤20 */; email?: string /* ≤120 */ };  // buyers see it after paying
  publish: boolean;
}

interface ServiceInput {            // POST /v1/hub/services, PUT /v1/hub/services/:id
  title: string;                    // 8–100
  description: string;              // 30–3000
  category: MarketCategory;
  platforms: Platform[];            // 1–4
  cover?: string;                   // own image upload, or a /brand/… path
  packages: {                       // 1–3; the position decides the tier: basic, standard, premium
    name?: string;                  // ≤40, default เริ่มต้น / มาตรฐาน / จัดเต็ม
    description?: string;           // ≤200
    price: number;                  // 100–1,000,000
    days: number;                   // 1–90
    revisions: number;              // 0–10
    deliverables: string[];         // 1–8 × ≤120
    usageRights?: string;           // ≤120
  }[];
  faq?: { q: string; a: string }[]; // ≤6, q ≤120, a ≤400
  publish?: boolean;                // PUT answers 400 "profile" while the creator profile is a draft; POST saves a draft silently
  status?: "paused" | "draft";      // PUT only
}

interface VideoInput {              // POST /v1/hub/videos, after the file is uploaded with kind "video"
  url: string; thumb?: string;      // Blob urls from 5.3 (kinds "video" and "image")
  title: string;                    // ≤100
  duration: number; width: number; height: number;
  source: "edity" | "upload";
  projectJson?: Project;            // ≤3,500,000 bytes after JSON.stringify, UTF-8. A larger one returns HTTP 413 with projectSaved: false, without creating a video.
  aspectRatio?: AspectRatio;
  parentVideoId?: string; variantLabel?: string;   // ≤80, for the 3-hooks and Lemon8 versions
}

interface PlannerInput {            // POST and PATCH /v1/hub/planner/items
  kind: PlannerKind; title: string; // title ≤120 required
  status?: PlannerStatus;
  date?: string; time?: string;     // YYYY-MM-DD, HH:mm (needs a date)
  platforms?: Platform[];           // ≤7
  brand?: string;                   // ≤60
  dealType?: DealType;
  amount?: number;                  // 0–100,000,000
  pay?: PayStatus; paidAt?: string;
  notes?: string;                   // ≤4000
  checklist?: { id: string; text: string; done: boolean }[];   // ≤30 × ≤160
  draftUrl?: string; postUrl?: string;   // http(s) ≤300
  views?: number; gmv?: number;
  crmStage?: CrmStage;
  scriptData?: ScriptData;          // ≤40,000 characters
  whtPct?: number;                  // 0–15
  taxDocUrl?: string;               // Pro only (402 plan); own upload of kind "doc"; comes back as a signed link
  taxYear?: number;                 // 2026 or 2569
  invoiceNo?: string; postedAt?: string;
  clientContact?: string; clientTaxId?: string; clientAddress?: string;   // ≤120, ≤30, ≤300
}
```

Planner rules the server applies: an amount with `pay: "none"` becomes `waiting`; `content` items have no amount; `pay: "paid"` sets `paidAt`; status `posted` sets `postedAt`; an `income` item without a status is `posted`; a time without a date is dropped; something paid or posted without a date gets that day. So show the item from the answer, not the one that was sent.

#### The numbers of their own channel `/v1/hub/channel`

| Call | Body → answer |
|---|---|
| (auth) `GET /` | → `ChannelStats`. Reads TikTok again first when it is connected and the last reading is older than 5 hours |
| (auth) `PUT /` | `ChannelInput`: today's numbers, typed in → `ChannelStats`. Fields left out keep what they were |
| (auth) `PUT /clips` | `ChannelClipInput`: one clip by its link; the same link again changes it → `ChannelStats` |
| (auth) `DELETE /clips/:id`, `DELETE /days/:day` | → `ChannelStats` |
| (auth) `POST /connect` | `{client: "app"}` → `{url}`: TikTok's page. 503 while the keys are not set: look at `canConnect` first |
| (auth) `POST /connected` | `{code, state}` → `ChannelStats`. 403 when the state is older than 15 minutes or another account's; 400 `scope` when a permission was left out |
| (auth) `POST /refresh` | → `ChannelStats`. 20 a day |
| (auth) `DELETE /` | Disconnects and deletes every number kept → `ChannelStats` |

Only the owner sees any of this. While `source` is `"tiktok"`, typed numbers are refused (400 `connected`). `expired: true` means TikTok no longer lets us read: show the history and a button to connect again. `thumb` of a clip from TikTok works for 6 hours, so load it again with the list and do not keep it.

**Connecting from an app.** Open `url` in the system's sign-in browser (`ASWebAuthenticationSession`, Custom Tabs). TikTok returns to the web page `/hub/channel/connected`, which hands `code` and `state` to `edity://hub/channel/connected` when the state starts with `app.`. The app then posts both with its own session; the code is worth nothing to anybody else, because the state only counts for the account that asked.

### 4.13 AI helpers `/v1/ai-tools`

All need a signed-in user. `tier` is optional. These are direct calls, up to 60 s.

| Call | Body → answer | Cost |
|---|---|---|
| (auth) `POST /script` | `{product 2–160, sellingPoints? ≤600, goal? ≤80, durationSec 15–180, tone? ≤80, avoid? ≤600}` → `{script: ScriptData}` | By use; free plan 3 a month (402 `plan`) |
| (auth) `POST /compliance` | `{text ≤5000}` → `{flags: ScriptComplianceFlag[], safeScore: number}` | Free, word list only |
| (auth) `POST /hooks` | (kept by step, 5.5) `{title, product?, durationSec 6–900, lines: {from, to, text}[] ≤200}` → `HookPicks`. A pick with `from = to = 0` is words only: keep the clip's own opening | 8 credits |
| (auth) `POST /lemon8` | `{title, product?, script ≤4000}` → `Lemon8Copy` | 5 credits |
| (auth) `POST /smart-brief` | `{productName, goal, category, targetAudience?, keyPoints?, evergreen?, threeHooks?, sparkAdsDays?, editableHandoff?}` → `{draft: SmartBriefDraft}` | By use |
| (auth) `POST /proposal-coach` | `{jobId, angle? ≤300}` → `{message, sampleHook, suggestedPrice, suggestedDays}` | By use |
| (auth) `POST /bio-coach` | `{niche, followers, avgViews, style?, useAi?: boolean}` → `{rateCard: {organic, ugc, sparkAds30d, threeHooksBundle}, tagline, bio}` | Free without `useAi` |

### 4.14 Media kit `/v1/mediakit`

| Call | Body → answer |
|---|---|
| (open) `GET /:handle` | → `PublicMediaKit` |
| (open) `POST /:handle/event` | `{action: "view"\|"ratecard"\|"clip", targetId?}` → `{ok: true}` |
| (open) `POST /:handle/inquire` | `{brandName 2–80, contact 4–120, budget?, message ≤1000, website: ""}` → `{ok: true}`. `website` is a trap for robots: send it empty or leave it out. 8 a day per address |
| (auth) `GET /hub/radar` | → `BrandViewRadar`. `inquiries` is the first page of the next call, `inquiriesNew` how many wait for an answer |
| (auth) `GET /hub/inquiries` | → `Paged<MediaInquiry>`, pages of ≤50, unanswered first |
| (auth) `PUT /hub/config` | `MediaKitConfig` → `{mediaKit}`. `accent` `#rrggbb` (default `#1E7FC2`), `headline` ≤120, `featuredIds` ≤6 |
| (auth) `PATCH /hub/inquiries/:id` | `{status: "new"\|"replied"\|"converted"}` → `{inquiry: MediaInquiry}` |

Share address: `https://www.edityaicreate.com/m/<handle>`.

### 4.15 Clip review `/v1/reviews`

**Owner**

| Call | Body → answer |
|---|---|
| (auth) `GET /mine?video=&order=&open=1` | → `Paged<ReviewLink>`, pages of ≤200. `video`, `order`: only the links of one clip or one order. `open=1`: only those that can take another round (no order, not released) |
| (auth) `POST /` | `{videoId, previewUrl, unprotected?, title? ≤120, accessMode?: "public"\|"password"\|"emails", password? 6–64, allowedEmails? ≤30, expiresDays? ≤90, orderId?, note? ≤1000}` → `{review}`. 402 `plan` (free: 1 link a month, links for an order are not counted) |
| (auth) `PATCH /:id` | `{title?, accessMode?, password?, allowedEmails?, expiresDays?}` (`expiresDays: 0` = never) → `{review}` |
| (auth) `POST /:id/version` | `{videoId, previewUrl or unprotected: true, note?}` → `{review}`, `round` + 1 |
| (auth) `POST /:id/release` | `{released?: boolean}` → `{review}`. Not for links of an order |
| (auth) `DELETE /:id` | → `{ok: true}`. 400 while its order is open |

`previewUrl` is a **watermarked copy rendered on the device** and uploaded with kind `preview` (6.4). With `unprotected: true` viewers get the real file. With `orderId` the call also hands the draft in (`submit_draft`); sending again for the same order makes the next round of the same link.

**Room** (guests allowed)

| Call | Body → answer |
|---|---|
| (open) `GET /:token` | → `ReviewRoomData`. When `locked` is set, only `ownerName`, `ownerHandle`, `role` and an empty `comments` are there |
| (open) `POST /:token/unlock` | `{password}` → `{room: ReviewRoomData, pass?: string}`. Send `pass` as `X-Review-Pass` from then on (7 days). 403 `password` when wrong, 15 tries a day |
| (open) `POST /:token/comments` | `{timeSec, authorName?, tag?: ReviewTag, text ≤600}` → `{comment: ReviewComment}`. 120 a day, 500 per room |
| (auth) `PATCH /:token/comments/:cid` | `{resolved: boolean}`, owner → `{comment}` |
| (open) `POST /:token/approve` | `{name?}` → `ReviewRoomData`. With an order only the signed-in buyer can |
| (open) `POST /:token/changes` | `{note ≤600}` → `ReviewRoomData`. Same rule |

`locked`: `password` ask for it · `signin` sign in with the invited address · `forbidden` this account is not invited · `expired`.

### 4.16 Employer `/v1/employer`

| Call | Body → answer |
|---|---|
| (auth) `GET /profile` | → `{employer?: EmployerProfile}` |
| (auth) `PUT /profile` | Partial `{name 2–60 (required the first time), kind: EmployerKind, about ≤600, city ≤60, website, shopUrl, categories ≤4, logo (own image), contactName ≤60, contactLine ≤60, contactPhone ≤20, taxId ≤20, taxAddress ≤300}` → `{employer}` |
| (auth) `GET /overview` | → `EmployerOverview` |
| (auth) `GET /saved` | → `{items: CreatorCard[], total}` |
| (auth) `PUT /saved/:creatorId`, `DELETE` | → `{saved: true}` / `{saved: false}`, ≤200 |
| (auth) `POST /match` | `MatchRequest` (brief 20–1500) → `MatchResponse`, ≤5 results. 402 `plan` (free: 2 a month), 429 at 40 a day. Uses credits when `by` is `ai` |
| (auth) `GET /plan` | → `{plan: EmployerPlanId, until?, plans: Record<EmployerPlanId, EmployerPlanInfo>, matchesThisMonth, monthlySpendThb, proSavingsThb}` |
| (auth) `GET /packs?open=1` | → `Paged<UgcPackOrder> & {packs: UgcPackDef[]}`, pages of ≤50 (the same rows are also in `orders`, the old name), those without a campaign first. `open=1`: only those with clips left. Buy with checkout kind `ugc_pack` |
| (auth) `GET /campaigns?open=1` | → `Paged<Campaign & {memberCount, hiredCount}> & {running: number}`, pages of ≤100, completed last; `running` counts those that are not completed. `open=1`: without the completed ones |
| (auth) `POST /campaigns` | below → `{campaign}` |
| (auth) `GET /campaigns/:id` | → `{campaign: Campaign & {jobOpen, jobRemoved?, memberCount, hiredCount}, members: CampaignMember[], pack?: UgcPackOrder}` |
| (auth) `PATCH /campaigns/:id` | Same fields, `publish`, `status: "active"\|"completed"` → `{campaign, askedAgain: number}` (how many creators must accept the changed terms again). On a campaign made from a pack the goal, budget, ad days, handoff and head count cannot be changed |
| (auth) `POST /campaigns/:id/invite` | `{creatorIds ≤50, note? ≤300}` → `{ok: true, invited: number}`. 402 `plan` over the plan's creators per campaign |
| (auth) `POST /campaigns/:id/members/:mid/hire` | → `OrderView` |
| (auth) `DELETE /campaigns/:id/members/:mid` | → `{ok: true}`. 400 once hired |

```ts
interface CampaignInput {
  title: string;                    // 4–120
  goal: CampaignGoal;
  budgetPerCreator: number;         // ≥300 (0 for goal "barter"), ≤1,000,000
  creatorsWanted: number;           // up to the plan: 5, 30 or 200
  days: number;                     // 1–60
  platforms: Platform[];            // ≤4
  productName?: string;             // ≤120
  category?: MarketCategory;
  brief: StructuredBrief;
  evergreen?: boolean; threeHooks?: boolean;
  sparkAdsDays?: 0 | 30 | 90 | 365;
  editableHandoff?: boolean; sendsProduct?: boolean;
  agreementText?: string;           // ≤3000
  brandName?: string;               // agency plan only
  packOrderId?: string;             // a bought UGC pack this campaign uses up
  publish?: boolean;                // also opens a public job post
}
```

### 4.17 Payments `/v1/payments` and referrals

| Call | Body → answer |
|---|---|
| (open) `GET /catalog` | → `PaymentCatalog`. `mode`: `auto` slips are checked by a service, `manual` by a person, `test` a button pays, `closed` nothing can be bought. **Read prices from here, never from constants** |
| (auth) `POST /checkout` | `{kind: PaymentKind, itemId}` → `{payment: PaymentOrder}`. Opening the same thing again gives the open one back. 40 a day. 503 `payments_closed` |
| (auth) `GET /` | → `{payments: PaymentOrder[]}`, ≤50, without open and expired ones |
| (auth) `GET /:id` | → `{payment, credits, plan, planUntil?}` |
| (auth) `POST /:id/slip` | `{slipUrl}` → same. The picture is an upload of kind `doc`, JPEG/PNG/WebP ≤4 MB. 15 a day. 400/409 `slip` |
| (auth) `POST /:id/test` | Test mode only → same |
| (auth) `GET /v1/referrals/me` | → `ReferralSummary` |
| (auth) `POST /v1/referrals/claim` | `{code: "ED" + 6 hex}` → `{ok: true, rewardedCredits: number}`, within 14 days of signing up |

| `kind` | `itemId` |
|---|---|
| `credits` | `CreditPack.id`: `try`, `regular`, `creator`, `studio` |
| `pro_plan`, `employer_pro`, `agency_plan`, `profile_boost` | ignored, send `""` |
| `ugc_pack` | `starter5`, `growth10` |
| `style_pack` | pack id |
| `order` | order id |
| `campaign` | campaign id: pays all its waiting orders at once |
| `job_featured` | job id |

Flow: checkout → draw `qrPayload` as a QR code, show `amountThb` and `accountName` → the user pays in a bank app and gives the slip picture → upload (5.3) → `/slip` → `paid`, or `review` (read `GET /:id` every 8 s while the sheet is open). The QR is good for 30 minutes, a slip for it is accepted for 3 days. On a phone, also offer "save the QR to Photos": the bank app runs on the same screen. **Digital goods in store apps: see gap 3 before building this.**

### 4.18 The editor's own work `/v1/edit` (new)

What the browser does between the AI stages, run on the server from the same files, so an app gets the same cut as the web. Nothing here calls the AI, costs credits or is stored: the project goes in, the new project comes out. All are (auth) `POST`, JSON in and out. Types: B.1 ("phone apps"), B.2, B.5.

**What to send.** A `Project` with `assets` (`id`, `kind`, `name`, `duration`, `width`, `height`, `hasAudio`), `tracks` and `clips`. Leave `thumbnail` out and send `url: ""` for the phone's own files. Missing settings get the editor's defaults, rows that are not objects are dropped, and `tracks` may be left out while there are no clips: a project that holds only `assets` is valid.

**Errors.** 400 with a Thai text: no project, no plan, a clip without `id`, `type`, `trackId`, `start` or `duration`, a plan without one usable segment. 413: a body over 4.4 MB, or more than 4,000 rows in one list. 401 signed out.

| Call | Body → answer |
|---|---|
| `/understanding` | `EditUnderstandingRequest` → `EditUnderstandingAnswer` |
| `/check` | `EditCheckRequest` → `EditCheckAnswer` |
| `/compile` | `EditCompileRequest` → `EditCompileAnswer` |
| `/timeline` | `{project, selection: string[], playhead}` → `{timeline: Timeline}` (5.8) |
| `/apply` | `{project, patches: RevisePatch[]}` → `{project, applied, warnings}`. `applied: 0` means nothing matched: show the warnings and offer a full new cut |
| `/context` | `{project, assetIds?}` → `{context: ProjectContext}` (5.5) |
| `/local` | `{prompt, project, signals: Record<assetId, {silences: {start, end}[]}>, brief?}` → `{brief, script}`. A cut without the AI: silences out, a title, music. 400 when the project has no video |
| `/template` | `{spec: TemplateSpec, name?}` → `{project, slots: EmptySlot[]}`. The assets in the slots have `url: ""`: the app draws the placeholder cards |
| `/template/fill` | `{project, fills: {clipId, asset: MediaAsset}[]}` → `{project}`. A video or a picture. 400 for an unknown `clipId` |
| `/openings` | `{clip: MediaAsset, project?, picks: {headline, from, to, name}[]}` → `{projects}`, one per pick; only the first 10 picks are used. `from` to `to` is the line moved to the front. With `to` ≤ `from` only the words change, inside `project` when it is sent |
| `/takes` | `EditTakesRequest` → `{ranges, projects}`. Openings filmed in one file, each put before the body of a finished clip. Without `ranges` it finds three takes at the longest pauses; show `ranges`, let the user correct them and send them back. The projects are called `<name> เทคเปิด 1` and so on. 400 when less than 2 s of the body would be left |
| `/lemon8` | `{project}` or `{clip: MediaAsset}`, and `name` → `{project}` in 3:4 |

**`/understanding`** joins the analysed windows of each file. `parts[].analysis` is `null` for a window that failed. `products` are the names to confirm (5.7). Send the corrected ones back as `productFixes` (`key` unchanged) **with the same `assets`**; the answer is the corrected reading. It may go to the AI stages as it is, they shorten it themselves.

**`/check`**

| Field | Meaning |
|---|---|
| `script` | The plan without what cannot run |
| `errors` | What was taken out |
| `findings` | Everything a reviewer should look at, `errors` included |
| `warnings` | For the user, and only when the review is skipped. A reviewed plan has its own in `script.review.warnings` |
| `review` | Whether to send the plan to `/v1/ai/review`: the server's policy for this `tier` asks for it, or there are findings |

**`/compile`** puts the footage on the main track when that is empty (`assetIds` gives the order; without it, all videos that are not in `overlays`), places the user's own pictures and extra clips the plan forgot, cleans the plan again and builds the project. It removes what an earlier AI cut placed (clips with `aiNote`) and the main track, and keeps everything the user added by hand.

- `prompt` is everything the user typed about this cut, so that a wish like "ขึ้นชื่อสินค้าค้างไว้ทั้งคลิป" is heard. The answer's `holdCards` goes into the next cut of the same clip.
- Show `warnings`. `errors` (plan steps that were left out) are for the log.
- Library sounds in `project.assets` have addresses under `/library/…` (1.5).

### 4.19 App settings and words `/v1/app` (new)

**(open) `GET /v1/app/config?platform=ios&version=1.2.0`** → `AppSettings`, never cached. `platform` is `ios` or `android`.

```json
{ "update": "none",
  "storeUrl": "",
  "message": "",
  "webOrigin": "https://www.edityaicreate.com",
  "authOrigin": "https://www.edityaicreate.com",
  "supportUrl": "",
  "google": { "webClientId": "…", "iosClientId": "…", "androidClientId": "…" },
  "features": { "payments": false, "digitalSales": false, "apple": false, "push": false, "styles": true },
  "uploads": { "ready": true, "access": "private", "prefix": "edity", "maxBytes": 524288000 } }
```

| Field | Rule | Set by (env of the backend) |
|---|---|---|
| `update` | `required` below the lowest version that still works, `offer` below the newest, else `none`. `1.10` is newer than `1.9`. Without `platform` or `version`: `none` | `APP_IOS_MIN`, `APP_IOS_LATEST`, `APP_ANDROID_MIN`, `APP_ANDROID_LATEST` |
| `storeUrl` | Empty until set | `APP_IOS_URL`, `APP_ANDROID_URL` |
| `message`, `supportUrl` | Show when not empty | `APP_MESSAGE`, `APP_SUPPORT_URL` |
| `webOrigin`, `authOrigin` | Default `https://www.edityaicreate.com`; `authOrigin` follows `webOrigin` | `APP_WEB_ORIGIN`, `APP_AUTH_ORIGIN` |
| `google` | Native IDs are optional. Check `GET /api/auth/phone/providers` on the web origin for browser login | `APP_GOOGLE_WEB_CLIENT_ID`, `APP_GOOGLE_IOS_CLIENT_ID`, `APP_GOOGLE_ANDROID_CLIENT_ID` |
| `features.payments` | The switch of the checkout itself: false while no PromptPay account is set. False hides every buy button | `PROMPTPAY_ID`, `PROMPTPAY_ACCOUNT_NAME` |
| `features.digitalSales` | False hides what the stores count as digital goods: credits, Pro, paid templates, style packs, boosts. Paying a creator for an order stays. Default false. Requires payments plus explicit opt-in. The server checks the mobile channel at checkout, slip submission and simulated settlement | `APP_DIGITAL_SALES` (`1`, `true` or `on` to enable) |
| `features.apple` | Show Sign in with Apple. Default false | `APP_APPLE_SIGN_IN` (`1`, `true` or `on`) |
| `features.push`, `features.styles` | Push is per platform and off until server configuration and tables are present. Styles default to true | |

A 404 from this call means the backend is older than the app: use the built-in defaults.

**(open) `GET /v1/app/catalog`** → `AppCatalog`, about 54 kB: the labels, the fees, the editor's presets and the built-in sounds (absolute addresses). `version` is also the `ETag`: send it as `If-None-Match`, and an unchanged catalog answers 304.

`labels` is list → value → Thai word. The lists have the names of the constants in the code and in Appendix A: `PLATFORMS`, `ORDER_STATUS`, `STYLE_NAMES` and so on. A list whose entries hold more than a label became several: `ORDER_STATUS` and `ORDER_STATUS_HINT` (others end in `_SUB`, `_DESC`, `_MARK`, `_LOOK`). Number keys are strings (`AD_RIGHTS["30"]`). Ship a copy inside the app, and show a value without a label as it is.

### 4.20 The account as a whole `/v1/me` (new)

| Call | Body → answer |
|---|---|
| (auth) `GET /v1/me/waiting` | → `WaitingCounts` |
| (auth) `GET /v1/me/notices` | → `Paged<Notice>`, the ones not read yet, newest first (4.21) |
| (auth) `POST /v1/me/notices/:id/read` | → `{ok: true}` |
| (auth) `POST /v1/me/delete` | `{confirm: "DELETE"}` → `{ok: true}` |

```ts
interface WaitingCounts {
  hub: number;              // orders where the creator has the next move
  employer: number;         // the two below together
  employerOrders: number;   // orders to pay, a draft or a post to check
  employerOffers: number;   // offers on open jobs with no answer yet
  invites: number;          // open invites from employers
  inquiries: number;        // new messages from the media kit
  notices: number;          // what the Edity team told them and they have not read (4.21)
}
```

**Deleting** cannot be undone. Let the user type a word first (the web asks for `ลบบัญชี`). Every refusal is a 400 with a Thai text to show:

| Code | When |
|---|---|
| none | `confirm` is missing or wrong |
| `orders` | An order is open on either side: any status but `completed`, `cancelled`, `refunded`. One that waits for payment can be cancelled by both. Rehearsals with a sample creator do not count |
| `money` | A payout has not been transferred yet, a slip is being checked, or a refund is owed |

What happens, in one transaction:

1. **Deleted:** sessions and sign-in methods, what the AI remembers, styles, saved creators and templates, planner, video library, review links, AI jobs, own templates, unsold style packs, services nobody ordered, offers, invites and deal links without an order, media kit visits and messages, the employer profile, jobs and campaigns without an order.
2. **Emptied:** the rows other people's data hangs on. The name becomes `ผู้ใช้ที่ลบบัญชี` on the profile, orders, reviews, campaigns, review comments and sold style packs; contact, tax and bank details are cleared; the email is replaced, so the address can sign up again. Credits, Pro and employer plans end.
3. **Kept, without a name:** orders with their chat and files, payments and slips, payouts, the credit ledger, and the review room of a **finished** order, because the buyer opens the clip they paid for there.

Blocks in both directions are deleted. Reports stay for the admins: the ones this person wrote lose their note, the ones about them lose the name.

After the commit the files go: pictures, videos, review copies, documents and template covers. A new account with the same address gets no welcome credits, no invite bonus, and no free preview within 30 days of the last one: the emptied row keeps a one-way mark of the address.

### 4.22 Projects in the account `/v1/projects` (new)

| Call | Body → answer |
|---|---|
| (auth) `GET /` | → `CloudProjects` (`Paged<CloudProject> & {max}`), newest change first, pages of ≤100 |
| (auth) `GET /:id?have=<version>` | → `CloudProjectDetail`: the timeline and links to the files that are kept. `data` is left out when `have` is the version it is at. 404 `deleted` |
| (auth) `PUT /:id` | `SaveProjectRequest` → `SavedProject` |
| (auth) `DELETE /:id?version=<version>` | → `DeletedProject`, also when it was gone already. `version` is the one this device last had (0: the account never had it). 409 `conflict` with `project` when the account is at another version: nothing was deleted |
| (auth) `POST /files` | `KeepFileRequest` → `{file: ProjectFile}`: records a file just uploaded with kind `project` |

**Whose projects.** Send `X-Edity-Account: <user id>` with every one of these calls: the id of the account the local store belongs to, not the one that happens to be signed in. 409 `account` means they are not the same person any more: stop the round, change nothing on the device, and read the session again. `POST /v1/uploads` takes the same header, so footage never lands in the account of whoever signed in meanwhile: send it with kind `project`.

**Saving.** `id` is the project's own id, made on the device that created it. Send `baseVersion`, the version this copy came from (0 for one that was never saved), and a new `saveId` for each save; when the answer gets lost, send the same body again and nothing happens twice. Save a few seconds after the last change, when the editor closes and when the app goes to the background, not on every stroke.

| Answer | What to do |
|---|---|
| 200 | Keep `project.version`. `missing` lists the files still to upload while `keepFiles` is on |
| 409 `conflict`, with `project` | When `project.saveId` is a save of this device whose answer never came: no conflict, take its `version` and save again. Otherwise another device saved a newer one. Take that one, and keep this device's as a new project named "… (สำเนาจากเครื่องนี้)". Nothing is merged and nothing is thrown away |
| 404 `deleted` | It was deleted on another device. Keep the local one, not synced, and offer to save it again (as `baseVersion: 0`) |
| 402 `plan` | The plan's number of projects (`max`) is used up. The project stays on this device |
| 413 | Over 3.5 MB of timeline |

**Deleting.** Remember the version with the wish to delete, in case there is no line. On 409 `conflict` another device has worked on it since: forget the wish, put the project back in the list and say so. `inClips` names the footage that clips in the video library were cut from. Take the other files of the deleted project off the device, never those: the clip opens as a project with them. So delete files only after this answer; without a line they wait with the wish.

**Files.** They are matched by `asset.id`, so an id never changes once the project was saved. For each id in `missing`: upload the original with kind `project` (4.5, 5.3), then `POST /files`. When another device was first the answer is its file, and the second copy is deleted. On phones do this on Wi-Fi unless the user allows mobile data. On the other device load `files[].url` when it is needed (the links work for 12 to 24 hours; ask for the project again after that) and put the file in the local store under the same asset id. An imported asset with no file there and none here is a gap: show which clip it is and let the user pick the file on this device.

`url`, `thumbnail` and `gemini` of imported assets (`source: "upload"`) are taken out before a project is kept: they belong to the device that made them. Turning `keepFiles` off or deleting the project deletes the files no other project uses; a file that was only cut out of the timeline stays a day, for an undo.

### 4.21 Report and block `/v1/safety` (new, 18 Dec 2026)

| Call | Body → answer |
|---|---|
| (auth) `POST /v1/safety/reports` | `ReportRequest` → `{ok: true, blocked: boolean}` |
| (auth) `GET /v1/safety/blocks` | → `{items: BlockedPerson[], nextCursor: null, total}`, newest first, always all of them |
| (auth) `POST /v1/safety/blocks` | `{id}` → `{block: BlockedPerson}` |
| (auth) `DELETE /v1/safety/blocks/:id` | the block's `id` → `{ok: true}` |

```ts
interface ReportRequest {
  target: "user" | "message" | "job" | "service" | "review" | "template" | "style_pack";
  id: string;          // user: Order.creatorId, Order.buyerId, CreatorCard.id or JobPost.ownerId. message: OrderMessage.id
  orderId?: string;    // needed for "message"; with "user" it tells the admin which chat it was about
  reason: "scam" | "harassment" | "sexual" | "danger" | "fake" | "copyright" | "spam" | "other";
  note?: string;       // up to 1,000 characters
  block?: boolean;     // also block the person behind it
}
interface BlockedPerson { id: string; name: string; avatar?: string; handle?: string; at: string }
```

The words for `target` and `reason` are in the catalog: `REPORT_TARGETS`, `REPORT_REASONS` (4.19). Keep the order above.

**After a block** the other person's profile, services, jobs, offers and invites answer 404 or are left out of lists, for both sides. An `Order` between the two gets `chatClosed: true` and an empty `messages`; leave it out of the list of chats, keep it in the list of orders. An app whose chat tab is also its list of work shows the ones that are paid and still running under a heading of their own, because the badge of `/v1/me/waiting` counts them; one that was not paid yet (`awaiting_payment`) can only be cancelled and is not counted. Work that is paid for goes on: every step still works. The blocker's own answer also carries `blockId`, so the order page can offer to unblock; the other side sees only that the chat is closed. Do not tell them they were blocked.

**Samples** (`demo: true` with no account) can be reported but not blocked: hide the block choice for `creator.demo`.

**When an admin takes something down** nobody gets it any more but its owner, who gets it with `removedAt`. Show it dimmed with the line for its kind from `REMOVED_NOTES` (type listing, and the generated labels):

| What | Who still gets it | Where |
|---|---|---|
| `Service` | the creator | `/hub/services`, `/market/services/:id`, `/market/creators/:id`. No edit, publish or link to the sales page; delete still works |
| `JobPost` | whoever posted it | `/market/jobs/mine`, `/market/jobs/:id`. No accept, no promotion. `Campaign.jobRemoved` says the same on the campaign |
| `OrderMessage` | whoever wrote it | `Order.messages`, in the order and in the list |
| `Review`, `Order.review` | the buyer who wrote it | `/market/services/:id`, `/market/creators/:id`, the order. Leave it out of any average worked out from the list |
| `Template` | its author, and whoever opened it with credits | `/templates/mine`, `/templates/:id`. The author cannot edit it (403 `removed`); delete still works. `/use` goes on for those two |
| `StylePack` | its author, and whoever has it | `/style-packs/mine`, `/style-packs/:id`. No edit (403 `removed`), no claim, no sale |

For everyone else it is missing or answers 404. An order that is not paid yet and came from such a service or post has `sourceRemoved: true`: show it like an order stopped by a block, with cancel as the only button. Paid orders never have it. Everything comes back when the admin restores it.

**Telling the owner.** Whoever posted it gets a `Notice` (types below): one when it is taken down, with the reason, and one when it is put back after they had read the first. Show the newest at the top of the hub (creator) or the employer's home with "รับทราบ", which posts `/read`. The words for `reason` are `REPORT_REASONS`, for `target` `REPORT_TARGETS`.

```ts
interface Notice {
  id: string;
  at: string;
  kind: "takedown" | "restore";
  target: Exclude<ReportRequest["target"], "user">;
  title: string;              // the job, service, template or pack; for a message or a review, the order
  reason?: ReportRequest["reason"];   // only on a takedown
  path?: string;              // where its owner finds it: the web path, the same as a deep link
}
```

---

## 5. The AI cut, step by step

Source: `etidy/src/lib/ai/pipeline-client.ts` (`runAIEdit`, `runAIRequest`). The **client** drives the pipeline; the server only answers single stages. Between the stages the browser runs about 3,300 lines of its own code (checks, the compiler). The apps do not port it: they call `/v1/edit/*` (4.18, new), which runs the same files on the server.

### 5.1 Overview

| # | Step (id, words on screen) | Where | Call |
|---|---|---|---|
| 0 | `signals` ฟังเสียง หาช่วงเงียบ | Device | 6.1 |
| 0a | read the user's own pictures and extra clips (in parallel) | Server | `/pictures`, upload + `/overlays` |
| 0b | `style` อ่านสไตล์จากคลิปตัวอย่าง (only with a reference clip) | Server | upload, `/style-reference` |
| 1 | `refine` เข้าใจสิ่งที่คุณต้องการ | Server | `/refine` |
| 2 | `analyze` ดูคลิปทีละช่วง ถอดเสียงพูด | Server | upload, `/analyze` per 120 s |
| 2a | join the parts into one understanding, names to confirm | Server (the web does it itself) | `/v1/edit/understanding` |
| 3 | `clarify` ถามความต้องการเพิ่มเติม | Server + user | `/clarify`, `/synthesize` |
| 4 | `plan` วางแผนการตัดต่อ | Server | `/plan` |
| 5 | `review` ตรวจงาน + เช็กคำต้องห้าม | Server (the check: the web does it itself) | `/v1/edit/check`, `/review` |
| 6 | `apply` ประกอบคลิปลงไทม์ไลน์ | Server (the web does it itself) | `/v1/edit/compile` |
| 7 | `render` สร้างไฟล์วิดีโอ | Device | 6.3 |
| | `revise` อ่านคำขอ หาจุดที่ต้องแก้ (chat after the cut) | Server | `/v1/edit/timeline`, `/revise`, `/v1/edit/apply` |

(`images` หาภาพประกอบ exists as a step id, but the cut no longer fetches pictures by itself.)

### 5.2 Studio inputs

| Input | Values |
|---|---|
| Clips | One or more videos. Metadata the pipeline needs per clip: `id`, `name`, `duration`, `width`, `height`, `hasAudio` |
| Prompt | Free text, or a reference clip, or both |
| Own pictures | ≤6, each with an optional instruction ≤300 |
| Extra clips (B-roll) | ≤4, each with an optional instruction ≤300 |
| Platform | `tiktok` TikTok / Reels · `lemon8` Lemon8 |
| Length | 0 อัตโนมัติ · 15 วิ · 30 วิ · 60 วิ |
| Quality (`tier`) | `pro` ละเอียดระดับโปร · `balanced` สมดุล. Show `(~N)` from `AIStatus.credits.typical.tiers` |
| Style | none ให้ Edity เลือกเอง, or a `StylePreset` (names A.4) |

Platform, style and length reach the AI **as lines of the prompt**, not as fields (`briefPrompt` in `etidy/src/components/studio/Studio.tsx`). Build it the same way, joined by line breaks:

```
<the user's text, or: ตัดต่อคลิปนี้ให้พร้อมโพสต์>
แพลตฟอร์ม: TikTok / Reels (อัตราส่วน 9:16)        or  แพลตฟอร์ม: Lemon8 (อัตราส่วน 3:4)
สไตล์ที่เลือก: <StylePreset id> — <its text in STYLE_PRESETS, Appendix A.2>      only when picked
ความยาวเป้าหมาย: ประมาณ 30 วินาที                                              only when not 0
```

With a reference clip and no text of the user, send only the length line, or an empty prompt when the length is 0.

### 5.3 Uploading a file (plain HTTP)

The API never takes a large file itself (body limit about 4.5 MB). The client asks the API for a token for one path and sends the bytes straight to Vercel Blob.

**The short way (new): one request, for files up to about 50 MB.** The server makes the path and the headers, the app only follows:

```json
POST https://editybackend.vercel.app/v1/uploads
{ "kind": "video", "name": "my clip.mp4", "contentType": "video/mp4", "size": 18234411 }
→ { "method": "PUT", "url": "https://vercel.com/api/blob/?pathname=…", "headers": { "authorization": "Bearer …", "x-content-type": "video/mp4", … } }
```

`kind` is `ai`, `image`, `video`, `preview` or `doc`; for a file of an order send `"orderId": "ord_…"` instead. Send the bytes with exactly this method, address and headers, within the hour. The answer of that request holds `url`: use it in every later call. `size` is optional and lets the server refuse before anything is sent: 400 for a type that is not allowed, 413 for a file over the limit, plus the errors of the table below. Larger files go in parts, the long way:

**Step 1. Where may it go?** `GET /v1/uploads/status` → `prefix`, `access`. If `ready` is false, uploads are off.

**Step 2. Token** (auth)

```json
POST https://editybackend.vercel.app/v1/uploads
{ "type": "blob.generate-client-token",
  "payload": { "pathname": "<prefix>/videos/<userId>/my-clip.mp4",
               "clientPayload": "{\"kind\":\"video\"}",
               "multipart": false } }
→ { "type": "blob.generate-client-token", "clientToken": "vercel_blob_client_<STOREID>_<base64>" }
```

`clientPayload` is a **string** holding JSON. The token is good for 1 hour and only for that `pathname`.

| `clientPayload` | `pathname` must start with | Types | Limit |
|---|---|---|---|
| `{"kind":"ai"}` | `<prefix>/ai/` | video | 500 MB. Deleted after about a day |
| `{"kind":"video"}` | `<prefix>/videos/<userId>/` | mp4, quicktime, webm | Plan file size and room left. 402 `plan`, 413 `storage` |
| `{"kind":"image"}` | `<prefix>/images/<userId>/` | jpeg, png, webp | 5 MB, 80 a day |
| `{"kind":"preview"}` | `<prefix>/previews/<userId>/` | mp4, webm | 200 MB, 40 a day |
| `{"kind":"doc"}` | `<prefix>/docs/<userId>/` | pdf, jpeg, png, webp | 10 MB, 40 a day. Opened through signed links only |
| `{"orderId":"ord_…"}` | `<prefix>/orders/<orderId>/` | video, image, audio | 500 MB, only the two parties |

File name: ASCII letters, digits, `-`, `_` (others become `-`), ≤60 characters, extension kept. No `//` in the path. The store adds a random suffix, so names never clash.

**Step 3a. Up to 50 MB: one request** (measured against the SDK)

```
PUT https://vercel.com/api/blob/?pathname=<url-encoded pathname>
authorization: Bearer <clientToken>
x-api-version: 13
x-vercel-blob-access: <access from step 1>
x-vercel-blob-store-id: <STOREID, the 4th part of the token split at "_">
x-content-type: video/mp4
x-api-blob-request-id: <STOREID>:<unix ms>:<random hex>
x-api-blob-request-attempt: 0

<raw bytes>
→ { "url", "downloadUrl", "pathname", "contentType", "contentDisposition", "etag" }
```

Use **`url` from this answer** in every later call; its path has the random suffix. Do not send the SDK's optional headers for suffix, overwrite or cache: the token already holds them.

**Step 3b. Larger: in parts.** Ask for the token with `"multipart": true`, then, always with the headers above:

| Request | Extra headers | Body | Answer |
|---|---|---|---|
| `POST https://vercel.com/api/blob/mpu?pathname=…` | `x-mpu-action: create` | empty | `{key, uploadId}` |
| same address, once per part | `x-mpu-action: upload`, `x-mpu-key: <url-encoded key>`, `x-mpu-upload-id`, `x-mpu-part-number: 1…n` | 8 MiB (8,388,608 bytes), the last part is the rest | `{etag}` |
| same address | `x-mpu-action: complete`, `x-mpu-key`, `x-mpu-upload-id`, `content-type: application/json` | `[{"partNumber": 1, "etag": "…"}, …]` | as in 3a |

`pathname` in the query stays the one the token was made for. Parts may go at the same time (the web sends up to 6). This is the form to use with a background `URLSession` or `WorkManager`: each part is its own file-backed request.

**Errors from Blob:** `{"error": {"code", "message"}}`. Retry with a growing pause on `unknown_error`, `service_unavailable`, `internal_server_error`, `rate_limited` (raise `x-api-blob-request-attempt`). Ask for a new token on `client_token_expired`. `file_too_large`, `content_type_not_allowed`, `client_token_pathname_mismatch` are final.

This wire format is Vercel's own SDK protocol, not a documented public API: it can change with an SDK upgrade. The short way does not depend on it, the upload in parts does.

**Step 4. Tell the API:** `POST /v1/hub/videos`, `/v1/reviews`, `/v1/payments/:id/slip`, `PUT /v1/hub/profile`, or the AI upload below.

**Pictures the web sends:** clip poster = frame at `min(1 s, duration / 4)`, long side ≤720, JPEG 0.82 (kind `image`). Profile and cover pictures: long side ≤1600, JPEG 0.86, untouched when ≤900 KB.

### 5.4 Handing a clip to the AI

1. File ≤4 MB: `POST /v1/ai/upload` as multipart (`file`, `name`, `mimeType`). Larger: upload with kind `ai`, then `{blobUrl, name, mimeType}` to the job `upload` (or straight to `POST /v1/ai/upload` when the queue is off).
2. Answer: `{name: "files/abc", uri, mimeType, state}`. While `state` is not `ACTIVE`, read `GET /v1/ai/files/abc` every 3 s, at most 10 minutes.
3. Keep `{uri, mimeType, name}` with the clip for 46 hours and use it again; the file is gone after 48.

To save time and data the app may upload a smaller copy (720p H.264 with sound should be enough for the analysis; a suggestion, not tested) as long as the **time line is identical**. The web sends the original.

### 5.5 Running a stage

Give one edit one run id and send it as `X-Edity-Run` on every `/v1/ai/*` call.

```
if status.queue and body < queueMaxBytes − 1024:
    POST /v1/ai/jobs {kind, body, step, projectId} → id
    poll GET /v1/ai/jobs/:id after 800 ms, then +400 ms each time up to 3000 ms
      done   → result (exactly what the direct route answers)
      failed → error, errorStatus (treat errorStatus like an HTTP status)
      up to 5 misses in a row (network, 5xx) are fine
      still "queued" after 45 s → DELETE the job, run direct, leave the queue alone for 5 minutes
    give up after 20 minutes; cancel button → DELETE
    POST /jobs answered 413 or 503 → run direct
else:
    POST /v1/ai/<stage> with a timeout of 300 s
```

**Use jobs whenever the queue is on.** iOS and Android stop long requests when the app goes to the background; a job goes on, and its result waits for 7 days.

**Going on after the app was closed** (`resume: true` in `/status`). Give every call its step: `step` in `POST /jobs`, or the headers `X-Edity-Step` and `X-Edity-Project` on a direct stage. The server does and charges a step of a run once; asked for again it gives the stored answer, also with no credits left. So the app saves the run id, the inputs, the creator's answers and the job ids on disk before it waits, and on reopening walks the same steps with the same run id: finished ones come back at once, the missing ones run.

| Step | Name |
|---|---|
| Hand-off of a clip (`kind: "upload"`) | `upload:<assetId>` |
| `pictures`, `refine`, `clarify`, `synthesize`, `plan`, `review`, `revise`, `style-reference` | the stage name; the second review is `review:repair` |
| `overlays` | `overlays:<assetId>` |
| `analyze` | `analyze:<assetId>:<start of the part in seconds>` |
| `template`, `POST /v1/ai/image` (`generate`), `POST /v1/ai-tools/hooks` | `template`, `image`, `hooks`. Each request is a run of its own |

- A direct stage that answers 409 `running` is under way already: poll `/jobs/<id>` from its body.
- A saved job id that answers 404 has expired. Say so and let the creator decide: running it again costs credits again.
- A failed step cost nothing. Asked for again it runs anew.
- Change of plan (other answers, another request): use a new run id, or a new step name.
- Pictures and openings are always direct calls, so the headers carry the step and a 409 `running` names the job to wait for. 410 `expired` means the stored answer is gone.
- A picture nobody waits for any more: `GET /v1/ai/jobs?run=` and `DELETE` the running job, then it is not charged.

**What ends the run:** cancel, 401, 402 `credits`, 403 `suspended`. Any other failure of a stage falls back (column "If it fails"). Failed calls cost nothing. The credit and account checks run when the job is created, so `POST /jobs` itself answers 402 or 403 with the normal `code`. A job that failed later carries only `error` and `errorStatus`.

All bodies also take `tier: "pro" | "balanced"` (default `pro`).

| Stage | Body | Answer | If it fails |
|---|---|---|---|
| `pictures` | `{pictures: {id, name?, width?, height?, data, mimeType, userPrompt?}[] ≤6, about?}` | `{pictures: ({id: string, read: boolean} & PictureInfo)[], model}` | Use the file name as description |
| `overlays` | `{file: {uri, mimeType}, name, duration, width?, height?, about?, userPrompt?}` | `{overlay: OverlayClipInfo, model}` | same |
| `style-reference` | `{file: {uri, mimeType}, name, duration, note?}` | `{dna: StyleDNA, model}`. Looks at the first 3 minutes | Go on without a style |
| `refine` | `{prompt, context: ProjectContext & {previousBrief?: CreativeBrief}, styleReference?: StyleDNA}` | `{brief: CreativeBrief, model}` | `/v1/edit/local` gives a `brief` |
| `analyze` | `{file: {uri, mimeType}, assetName, start, end, duration, silences: {start, end}[], brief, fps?}` | `{analysis: ChunkAnalysis, model}` | That part is `null`; all parts null → cut from silences only |
| `clarify` | `{prompt, brief, understanding, styleReference?, askIllustrations: false, userPictures?, userOverlays?}` | `{assessment: PlannerAssessment, clarify: ClarifyPayload, models}` | Ask nothing |
| `synthesize` | `{prompt, clarify: ClarifyPayload, answers: ClarifyAnswers, customAnswers?: Record<string, string>, extraNote?, videoSummary?, userPictures?, userOverlays?}` | `{preferences: UserPreferences, model}` | Map the sliders (5.7) |
| `plan` | `{brief, understanding, project: ProjectContext, preferences?, request?, styleReference?, userPictures?, userOverlays?}` | `{script: EditScript, model}` | `/v1/edit/local` (send the `brief`) |
| `review` | `{brief, understanding, script, preferences?, errors?: string[], styleReference?, userPictures?, userOverlays?}` | `{script: EditScript, model}` | Keep the draft |
| `revise` | `{request, timeline: Timeline, brief?}` | `{result: ReviseResult, model}` | Show the error |
| `template` | `{prompt, aspectRatio?, seconds?, base?: TemplateSpec}` | `{spec: TemplateSpec, model}` | Show the error |

Pictures for `/pictures`: long side ≤1024, JPEG 0.82 on white; all base64 together ≤3,600,000 characters, else 768 px and 0.72. The server refuses over 4,200,000 (413).

```ts
interface ProjectContext {                 // numbers rounded to 2 decimals
  aspectRatio: AspectRatio;
  currentDuration: number;
  sourceVideos: { assetId: string; name: string; duration: number; width?: number; height?: number; hasAudio?: boolean }[];
  currentMainTrack: { assetId: string; from: number; to: number; timelineStart: number }[];
  otherClips: { type: ClipType; start: number; duration: number; text?: string }[];
}
// userPictures sent to clarify, synthesize, plan, review
type PlannerPicture = Omit<UserPicture, "focusX" | "focusY">;
// userOverlays: UserOverlay[]
```

Time the server gives each stage: pictures 90 s, overlays 120, style-reference 200, refine 105, analyze 270, clarify 90 + 90, synthesize 90, plan 270, review 270, revise 105, template 150.

### 5.6 Order and details

1. `GET /v1/ai/status`. Not `configured` → offer the editor only.
2. Credits: below 1 → `GET /v1/ai/preview`. `available` → offer the free 15 seconds (`POST /v1/ai/preview` with the run id first; then: balanced tier, one clip only, its first 24 s re-encoded at 2/3 size before the upload, no questions, and a result of at most 15 s at 2/3 size with the watermark `ตัวอย่างจาก Edity`). Else top-up.
3. At the same time: sound analysis per clip (6.1), `/pictures`, `/overlays`, and the style reference.
4. `/refine`. `previousBrief` goes along on a follow-up. With only a reference clip and no text, the prompt is `ตัดคลิปนี้ให้เหมือนสไตล์คลิปตัวอย่างของฉัน: <StyleDNA.summary>`.
5. Upload each clip (5.4). Read it in windows of 120 s with 1.5 s overlap. Window *i* is `start = 120·i`, `end = min(duration, start + 121.5)`. Up to 4 `/analyze` calls at once over all clips. `fps` 1.5 when the clip is ≤150 s, else 1. `silences` = those inside the window.
6. `/v1/edit/understanding` joins the windows → `VideoUnderstanding` (one `AssetUnderstanding` per clip) and the product names to confirm. All windows failed → go on with `understanding: null`.
7. Questions (5.7), then `/synthesize`.
8. `/plan`.
9. `/v1/edit/check` with the plan as it came. `review: true` → `/v1/ai/review` with the **same plan** and `findings` as `errors`. `review: false` → skip it and show the check's `warnings`.
10. After a review: `/v1/edit/check` once more with the reviewed plan. Are there `errors`? One more `/v1/ai/review`, now with the **cleaned** `script` of that check and its `errors`. Keep the cleaned one when this fails or comes back without `segments`.
11. `/v1/edit/compile` → put `project` in the editor as one undo step, show `stats`, and as warnings `script.review.warnings` and `warnings`. Keep `holdCards`.
12. Fire and forget: `POST /v1/me/memory/edits {preferences, summary}`. Then `GET /v1/credits?run=<id>` and show `runSpent`.

Credits to show under the post: every placed picture with `credit` (`ImageCredit`).

### 5.7 Questions to the user

`ClarifyPayload` has `intro` and up to 5 questions (6 with own media). `inputType` decides the control: see `ClarifyInputType`, `ClarifyOption`, `ClarifyCondition` (show a question only when another answer matches) and `ClarifySliderConfig` (zones with their own words) in B.2.

Without a reference clip there is always a pacing slider (`topic: "pacing"`, normally id `q_pacing`).

```ts
// what is sent back to /synthesize
answers: Record<string /* question id */, string[] /* option ids */ | number /* slider 0–100 */>;
customAnswers: Record<string /* question id */, string>;   // text for the option id "__custom__"
extraNote: string;                                          // "anything else" box
```

**Product names.** Before the questions the web shows the names the AI read off the packaging (≤12, from `understanding[].products`, one per brand + name) and lets the user correct them. The names come as `products` from `/v1/edit/understanding`; send the corrected `brand` (≤60) and `name` (≤100) back to it as `productFixes` and use the new `understanding` in every later call. Do this also when there are no questions: a wrong product name on screen is the most expensive mistake of the pipeline.

Skip the questions: follow-up request, the user pressed skip, or a reference clip without text and without unexplained media (then the style itself gives the preferences).

When `/synthesize` fails, sliders map by rule: sound effects ≤0 `none`, ≤25 `subtle-smooth`, ≤55 `balanced-kol`, ≤80 `fun-energetic`, else `extreme-viral`; pacing ≤30 `natural`, ≤70 `tight-kol`, else `ultra-fast`.

### 5.8 Chat after the cut

1. `POST /v1/me/memory/events {kind: "revise", text}` (fire and forget).
2. `/v1/edit/timeline` → `/revise {request, timeline, brief}` with that `timeline`, as below.
3. `result.action` is `replan`, or `patches` is empty → run 5.6 again from step 4 with `request` set, no questions. Else `/v1/edit/apply` with `result.patches`, show `result.reply` and the warnings.

```ts
interface Timeline {
  aspectRatio: AspectRatio; frame: { w: number; h: number; label: string };
  duration: number; playhead: number; selectedClipIds: string[];
  clips: TimelineClip[];
}
/** every clip: id, type, track ("main" or the track kind), start, end; then by type */
type TimelineClip = { id: string; type: ClipType; track: "main" | TrackKind; start: number; end: number } & (
  | { role?: TextRole; text: string; font: string; size: number; weight: number; color: string; background: string /* or "none" */;
      stroke: string /* "3px #000000" */; highlights?: string[]; x: number; y: number; scale?: number;
      animationIn?: string; motion?: string; underline?: boolean; arc?: number }                    // text
  | { source: string; from: number; to: number; speed: number; volume: number; filter: string; zooms?: number; transition?: string } // video
  | { source: string; x: number; y: number; scale: number; frame?: string; motion?: string }         // image
  | { sound: string; role?: string; volume: number; muted?: boolean; loop?: boolean }                // audio
  | { emoji: string; size: number; x: number; y: number }                                            // sticker
  | { effect: EffectKind; intensity: number }                                                        // effect
);
// x and y are percent of the frame with 1 decimal, other numbers have 2 decimals
```

### 5.9 Smaller AI flows

| Flow | Steps |
|---|---|
| AI template | `/template` → show the spec → fill the slots with the user's clips: `/v1/edit/template`, `/template/fill` |
| Three openings ("ทำช่วงเปิด 3 แบบ") | Needs spoken lines: from the project's captions, else upload + `/analyze` of the clip → `POST /v1/ai-tools/hooks` → `/v1/edit/openings` (or `/takes` for openings filmed on purpose) → render each → save with `parentVideoId`, `variantLabel` |
| Lemon8 post | `POST /v1/ai-tools/lemon8` → copy; `/v1/edit/lemon8` → the 3:4 project; a cover picture → render → save |
| AI picture | `POST /v1/ai/image`; with `whiteBackground: true` cut the background out on the device |
| Save a style | `POST /v1/me/memory/styles {dna, name, sourceName}` |

---

## 6. Work the device must do itself

None of this exists on the server, and it is not proposed to move it there: it needs the footage, which never leaves the phone except for the AI copy.

### 6.1 Sound analysis

Mono, 16 kHz, RMS in 20 ms windows, in dB.

```
floor     = 15th percentile     speech = 70th percentile     peak = maximum
threshold = clamp(min(floor + 10, speech − 14), −52, −28)
silence   = run of windows below threshold, at least 0.25 s long
peaks     = 50 values per second, for the waveform
audioIssue = "no-audio"  when peak < −55
           = "too-quiet" when peak < −26 or speech < −36      (then report no silences)
```

```ts
interface AssetSignals {
  silences: { start: number; end: number }[];
  peaks: number[]; peaksPerSecond: number;         // 50
  loudnessDb: number; noiseFloorDb: number; peakDb: number;
  audioIssue?: "no-audio" | "too-quiet";
}
```

### 6.2 Importing

Per file: `duration`, `width`, `height` (after rotation), `hasAudio`, a 160 px JPEG thumbnail from 0.5 s. Ids are `ast_`, `clp_`, `trk_`, `prj_` + 8 hex.

### 6.3 Preview and export

The project file (`Project`, B.5) is the contract between the apps, the web editor and the server. Frame sizes: `AspectRatio` table in A.3, 30 fps. Positions are shares of the frame (0 to 1), text sizes are pixels at the full frame size.

Reference code for the drawing: `etidy/src/lib/editor/render.ts` (1,285 lines, one pure function of project and time), `keyframes.ts`, `curve.ts`. For the file: `export.ts`.

Sound mix: 48 kHz stereo. Music under speech goes to 32 % with 0.15 s ramps (gaps under 0.45 s count as speech). 12 ms fades at every cut. Limiter at −1.5 dB, ratio 12, attack 3 ms, release 80 ms. Loops and volume keyframes apply.

Text: the 8 families in A.3 are free Google Fonts. **Bundle the files**; a phone's own Thai font breaks the line widths the compiler measured with.

**What may differ between the apps and the web** must be decided per effect; the shared test is the same project giving the same picture. Agree on 10 projects and compare frames.

### 6.4 Watermarked copies

For client review (kind `preview`) and the free try-out: slanted rows of text drifting slowly, opacity 0.26, IBM Plex Sans Thai 700, turned −0.42 rad. The server cannot check that a copy is marked, so the app must never offer "unprotected" as the default.

### 6.5 Projects on more than one device

See 4.22. A signed-in user's timelines are kept in the account by themselves; the footage only when they switch on "เก็บไฟล์บนคลาวด์" for a project. Drafts of somebody who is not signed in stay on the device. `POST /v1/hub/videos` still stores its own snapshot with a finished clip, and `handoff_project` still sends a project to the employer of an order.

---
## 7. Push and pending features

What used to be proposed here and exists now: `/v1/edit/*` → 4.18, `/v1/app/*` → 4.19, `/v1/me/waiting` and `/v1/me/delete` → 4.20, reports and blocks → 4.21.

### 7.1 Push

Run [the migration](../supabase/migrations/2026-12-16-mobile-push.sql) after the Creator OS schema, then [verify it](../supabase/checks/verify-mobile-push.sql). Run the API with the server database role. Clients have no SQL access to device or queue tables. Leave `PUSH_ENABLED=0` during setup.

| Request | Contract |
|---|---|
| `PUT /v1/me/devices` | Bearer session required. Body has a random installation UUID, platform `ios` with `token` (APNs hex) or `android` with `fid` (Firebase installation ID), and nonempty `topics`. Returns `{device, topics}`. Repeat to rotate the target or change preferences. |
| `DELETE /v1/me/devices` | Bearer session plus `{installation}`. Revokes that device for that session. Refuses to affect another user or a later sign-in. |
| `POST /v1/me/devices/retire` | Offline logout recovery only. The pair `{installation,device}` authorizes deletion of exactly that retired registration. A successful response is the same whether it existed or not. No bearer secret is kept for this retry. |
| `GET /v1/cron/push` | Scheduler only. `Authorization: Bearer <CRON_SECRET>`. Batches of 20, five concurrent deliveries, two-minute lease, at most five attempts. |

Topics are `messages`, `orders`, `reviews`, `payments`, `invites` and `ai`. Five triggers enqueue deliveries in the same transaction as changes. Every device has a distinct delivery ID. A unique event key prevents duplicate work for the same device. The worker rechecks session, environment and topics, purges expired sessions and targets inactive for 60 days, drops invalidated tokens, stops retrying after a day and removes history after seven days. The device ID travels with a safe path, event ID, topic and generic text. Actual delivery is at least once when retried, and acceptance by a provider is not a read receipt.

Set the secrets listed in `.env.example` only in the appropriate server environment. Use independent projects, keys and databases for testing. Configure direct APNs on iOS and [FCM HTTP v1 with FIDs](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids) on Android. Use either an authenticated external scheduler or set `PUSH_CRON=1` at Vercel build time where minutely cron is supported. To stop dispatch set `PUSH_ENABLED=0` and stop the scheduler. Planner reminders are local. Test in a disposable DB with `EDITY_QA_PUSH=1 npm run test:api` after the migration. This uses local delivery stubs.

### 7.2 Reports and blocks

Built: 4.21. Templates and style packs are not covered yet.

### 7.3 The whole cut as one job

One job `POST /v1/ai/jobs {kind: "edit"}` that runs steps 4 to 11 of 5.6 on the server and stops for the questions. It would finish the whole cut while the app is closed. Today only the stage in progress goes on, and the rest waits until the app opens again (5.5). It needs stored run state, so a table. Not needed for a first version.

---

## 8. Gaps

**Done on 15 Dec 2026, waiting for the release of both repos** (the numbers stay, other documents use them):

| # | Was missing | Now |
|---|---|---|
| 1 | The sign-in host took no bearer token; no Google client ids of the apps, no Apple | 2.5, 2.6, 2.7. `etidy/src/lib/auth.ts`. To set in the web project: `GOOGLE_NATIVE_CLIENT_IDS`, and `APPLE_BUNDLE_ID` when Apple is wanted |
| 2 | No way to delete an account | 4.20. `src/routes/me.ts`, `src/lib/delete-account.ts`; on the web under `/account/settings/security` |
| 5 | The compiler and all checks ran only in the browser | 4.18. `src/routes/edit.ts`; the shared files are listed in `scripts/sync-shared.mjs` |
| 7 | No version and settings call | 4.19. `src/routes/app.ts` |
| 8 | Links from outside did not open the app | `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` on the web host. Each answers 404 until `APPLE_TEAM_ID` / `ANDROID_CERT_SHA256` is set in the web project. Bundle id and package: `com.edity.app`. Paths for the iPhone: `/deal/…`, `/review/…`, `/m/…`, `/orders/…`, `/jobs/…`, `/templates/…`, and `/auth/sign-up` with `?ref=`. Android reads its paths from the app's manifest: use the same |
| 9 | Uploads spoke a private SDK protocol | 5.3, the short way |
| 11 | Labels lived in the web code | 4.19, the catalog. `src/shared/market/labels.ts`, `words.ts` |
| 12 | Two badge counts cost two calls | 4.20 |
| 14 | `POST /v1/hub/videos` dropped a large project silently | `projectSaved: false` in the answer (4.12) |
| 4 | Templates and style packs could not be reported or taken down | 4.21 (18 Dec 2026) |
| 13 | Projects and footage did not sync | 4.22, 6.5 (18 Dec 2026). `2026-12-18-plan-dev.sql` |
| 15 | 3 sign-ins per 10 s for everyone behind one carrier address | 2.1: more room per address, and wrong passwords count per account |

**Open.** Size: **small** up to a day, **medium** some days, **large** a week or more. Schema changes are run by the owner by hand, so the last column matters.

| # | Gap | Needed for | Size | Files | Schema change |
|---|---|---|---|---|---|
| 3 | **Buying digital goods.** Checkout is PromptPay + slip. Credits, Pro, Employer Pro, paid templates, style packs, boosts count as digital goods in the store rules and normally have to go through Apple's and Google's own billing. Paying a creator for work on an order is a service by a person and may stay outside | Selling anything in the app | large (medium to leave it out of version 1) | `src/lib/payments.ts`, `src/routes/payments.ts`, `src/lib/plans.ts`, new `src/lib/store-billing.ts` | **Yes, one line**: the check on `payment_orders.provider` allows only `promptpay_slip`, `manual`, `simulated`. `slip_ref` (unique) can hold the store's transaction id. Avoidable only by booking store sales as `manual`, which spoils the revenue report |
| 6 | Push implemented, real delivery pending (7.1) | Confirm receipt on QA devices | external | `src/lib/push*.ts` and native settings | `2026-12-16-mobile-push.sql` |
| 10 | Templates come with the full spec, in a list too. (Lists have pages since 2026-12-18, 1.6) | Speed on mobile data | low | `src/routes/templates.ts`: `?view=card` without `spec` | **No** |

**Nothing depends on CORS.** The API answers calls without an `Origin`. Cookies and `Origin` matter only on the sign-in host (2.4).

**On gap 2.** How long invoices and payment records of a deleted account are kept, and whether a tax number has to stay with them, is a legal question for the owner. Today the records stay without a name and the tax details are cleared.

**Suggested order.** Verify delivery in QA, then tackle store billing. Leave `APP_DIGITAL_SALES=0` on mobile during testing.

---

## 9. Not verified, and errors found on the way

**Not verified**

- Nothing was tried against production. Values set by environment variables there (packs, prices, plan limits, whether the queue, Google or payments are on, whether Blob is public or private) are the defaults in the code. Read them at run time from `/v1/ai/status`, `/v1/uploads/status`, `/v1/payments/catalog`, `/v1/hub/plan`.
- The Blob requests were captured from the SDK against a dummy server. The real service was not called with hand-made requests, also not with those of the short way (5.3); deleting the files of an account was tried against the stand-in only.
- A real Google or Apple ID token was not exchanged. Shown with tokens signed by a key made for the test: every id of 2.6 and 2.7 is accepted as audience, another one is refused.
- The two `.well-known` files were checked for their content, not with Apple's or Google's validator: that needs the real team id and fingerprint on the live host.
- Store rules (Apple 1.2, 3.1.1, 4.8, 5.1.1(v); Google Play payments, user content, account deletion) are named from memory and have to be read before submission.
- Menu names and the labels of A.4 were read from the web repo's working copy, branch `feat/redesign-float`, which had unreleased design changes. A few words may differ from the live site.
- Whether the same project draws identically on iOS, Android and the web: no renderer exists yet.

**Where the older `docs/API.md` or comments differ from the code** (this document follows the code)

| Place | Says | Code |
|---|---|---|
| API.md, errors | `"signin"` is the code of a 401 | Only `/v1/ai/*` sends it, every other 401 has no code. `verify`, `payment`, `profile`, `incomplete` are not listed |
| API.md, `/pictures` | `{id, info}` | `{id, read, …PictureInfo}` flat |
| API.md, AI table | No `/overlays` | Exists. `customAnswers` of `/synthesize` is missing too |
| API.md, `/v1/market/services` | Answers `ServiceCard[]` | `{items, total}` |
| API.md, `/templates/mine` | No `exportsThisMonth` | Sent |
| Header comment of `src/routes/ai-tools.ts` | `/compliance` works signed out | It needs an account |
| Comment in `src/routes/uploads.ts` | A thrown limit error turns into a 500 | With @vercel/blob 2.9.0 it keeps its status and `code` (tested). The web app hides it, native apps can show it |

**Worth fixing in the backend, found while reading**

- `PATCH /v1/auth/me` stores `creator.categories` and `creator.platforms` without checking the keys.
- `PATCH /v1/reviews/:token/comments/:cid` is the one comment answer that carries `authorEmail` (owner only, so not a leak, but apps should ignore it).
- `POST /v1/hub/services` with `publish: true` while the profile is a draft saves a draft without saying so; `PUT` answers 400 `profile`. Check `service.status` in the answer.

---
## Appendix A. Thai labels and constants

Generated from the shared TypeScript (`edity_backend/src/shared`, `etidy/src/lib/market/labels.ts`) on 15 Dec 2026. The key is what the API sends, the Thai text is what the web shows.

### A.1 Marketplace, hub and employer

**OrderStatus (`ORDER_STATUS`)**

| key | label |
|---|---|
| `awaiting_payment` | รอชำระเงิน (hint: ชำระเข้า Safe Pay แล้วครีเอเตอร์จึงเริ่มงาน) |
| `in_progress` | กำลังทำงาน (hint: ครีเอเตอร์กำลังถ่ายและตัด) |
| `draft_submitted` | ส่งร่างแล้ว รอตรวจ (hint: แบรนด์ตรวจร่าง อนุมัติหรือขอแก้) |
| `revision_requested` | ขอแก้ร่าง (hint: ครีเอเตอร์แก้ตามที่ขอแล้วส่งใหม่) |
| `draft_approved` | อนุมัติร่างแล้ว รอโพสต์ (hint: ครีเอเตอร์ลงโพสต์จริงแล้วแนบลิงก์) |
| `posted` | โพสต์แล้ว รอยืนยัน (hint: แบรนด์ยืนยันโพสต์ แล้ว Safe Pay ปล่อยเงิน) |
| `completed` | เสร็จสิ้น (hint: ปล่อยเงินให้ครีเอเตอร์แล้ว) |
| `cancelled` | ยกเลิก |
| `disputed` | แจ้งปัญหา (hint: ทีม Edity กำลังตรวจสอบ) |
| `refunded` | คืนเงินแล้ว |

Timeline drawn on the order page (`ORDER_PATH`): `awaiting_payment` → `in_progress` → `draft_submitted` → `draft_approved` → `posted` → `completed`

**OrderAction button labels (`ACTION_LABEL`)**

| key | label |
|---|---|
| `pay` | ชำระเงินเข้า Safe Pay |
| `submit_draft` | ส่งร่างให้ตรวจ |
| `request_revision` | ขอแก้ร่าง |
| `approve_draft` | อนุมัติร่าง |
| `submit_post` | แนบลิงก์โพสต์ |
| `confirm_post` | ยืนยันโพสต์และปล่อยเงิน |
| `cancel` | ยกเลิกออเดอร์ |
| `dispute` | แจ้งปัญหา |
| `set_tracking` | บันทึกเลขพัสดุ |
| `confirm_received` | ยืนยันรับสินค้าแล้ว |
| `submit_spark_code` | ส่งรหัส Spark Ads |
| `handoff_project` | ส่งไฟล์โปรเจกต์ Edity |
| `accept_terms` | ตกลงเงื่อนไขงาน |

- **Platform**: `tiktok` TikTok · `instagram` Instagram · `youtube` YouTube · `facebook` Facebook · `lemon8` Lemon8 · `shopee` Shopee Video · `x` X
- **MarketCategory**: `beauty` บิวตี้/สกินแคร์ · `fashion` แฟชั่น · `food` อาหาร/คาเฟ่ · `travel` ท่องเที่ยว/ที่พัก · `mom` แม่และเด็ก · `pet` สัตว์เลี้ยง · `tech` ไอที/แกดเจ็ต · `home` บ้านและของใช้ · `health` สุขภาพ/ฟิตเนส · `ugc` UGC ไม่ลงช่อง · `live` ไลฟ์ขายของ
- **DealType**: `paid` ค่าจ้างต่อชิ้น · `affiliate` ค่าคอมมิชชัน · `barter` สินค้าแลกรีวิว · `retainer` จ้างรายเดือน
- **ContentStyle**: `honest` รีวิวตรง ๆ · `funny` ตลก · `story` เล่าเรื่อง · `howto` สอนใช้ ทีละขั้น · `aesthetic` ภาพสวย มินิมอล · `unbox` แกะกล่อง · `voiceover` พากย์เสียง ไม่ออกหน้า · `daily` ชีวิตประจำวัน · `live` ไลฟ์ขายของ · `beforeafter` ก่อน-หลังใช้
- **AgeGroup**: `13-17` `18-24` `25-34` `35-44` `45+`
- **CreatorLevel**: `new` ครีเอเตอร์ใหม่ · `rising` กำลังมาแรง · `pro` มือโปร
- **availability**: `open` รับงานอยู่ · `limited` รับได้อีกไม่กี่งาน · `closed` ปิดรับงานชั่วคราว
- **profile fields in `missing[]`**: `name` ชื่อที่ใช้ในวงการ · `bio` แนะนำตัว (อย่างน้อย 40 ตัวอักษร) · `categories` หมวดที่ทำ · `platforms` ช่องทางที่ลงงาน
- **Service.status**: `published` เปิดขายอยู่ · `paused` ปิดการขายชั่วคราว · `draft` ฉบับร่าง
- **PlannerStatus**: `idea` ไอเดีย · `script` เขียนสคริปต์ · `shoot` ถ่าย · `edit` ตัดต่อ · `ready` รอโพสต์ · `posted` โพสต์แล้ว
- **PlannerKind**: `content` คลิปของตัวเอง · `job` งานจ้าง · `income` รายรับ
- **PayStatus**: `none` ไม่มีค่าตอบแทน · `waiting` รอรับเงิน · `paid` ได้รับแล้ว
- **CrmStage**: `lead` ทักมา/สนใจ · `quoted` ส่งเรตการ์ด · `waiting_sample` รอสินค้าตัวอย่าง · `producing` กำลังถ่าย/ตัด · `draft_sent` ส่งร่างแล้ว · `waiting_pay` รอโอนเงิน · `done` จบงาน
- **EmployerKind**: `shop` ร้านค้าออนไลน์ · `brand` แบรนด์ · `agency` เอเจนซี · `person` บุคคลทั่วไป
- **CampaignGoal (campaign and job `goal`)**: `organic` รีวิวลงช่องครีเอเตอร์ (ครีเอเตอร์ลงคลิปในช่องของตัวเอง) · `ugc_ads` คลิปไว้ยิงแอด (แบรนด์ได้ไฟล์คลิปไปใช้เอง ครีเอเตอร์ไม่ต้องลงโพสต์) · `affiliate` ปักตะกร้า แบ่งค่าคอม (ครีเอเตอร์ได้ค่าคอมจากยอดขาย จะมีค่าจ้างเพิ่มด้วยหรือไม่ก็ได้) · `barter` ส่งสินค้าแลกรีวิว (ให้สินค้าแทนค่าจ้าง)
- **CampaignMemberStatus**: `invited` รอตอบรับ · `declined` ไม่สะดวกรับ · `applied` พร้อมรับงาน · `selected` จ้างแล้ว · `shipped` ส่งสินค้าแล้ว · `draft_submitted` รอตรวจร่าง · `approved` อนุมัติแล้ว · `posted` โพสต์แล้ว · `completed` ปิดงาน
- **PaymentKind**: `credits` เติมเครดิต · `pro_plan` แพ็กเกจ Pro · `employer_pro` Employer Pro · `agency_plan` Agency · `ugc_pack` แพ็กคลิป UGC · `style_pack` Style Pack · `order` ค่าจ้างงาน · `campaign` ค่าจ้างทั้งแคมเปญ · `job_featured` ดันประกาศงาน · `profile_boost` ดันโปรไฟล์
- **ReviewTag**: `caption` แก้ข้อความ/ซับ · `pace` ตัดให้ไวขึ้น · `music` ลดเสียงเพลง · `fda` แก้คำเสี่ยง อย. · `visual` ปรับภาพ/สินค้า · `hook` ปรับ Hook เปิด
- **Sound categories, music**: `upbeat` สดใส · `chill` ชิล · `luxury` หรู นุ่ม · `cute` น่ารัก · `hype` มันส์ · `acoustic` อะคูสติก · `cinematic` ซีเนมาติก · `funny` ตลก
- **Sound categories, sfx**: `pop` ป๊อป · `whoosh` วูบ · `ding` ติ๊ง · `click` คลิก · `impact` กระแทก · `cash` เหรียญ · `camera` กล้อง · `notify` แจ้งเตือน · `comedy` ตลก · `ambient-hit` เปิดตัว

Constants

```json
{
 "FEES": {
  "buyerPct": 5,
  "buyerProPct": 2.5,
  "creatorPct": 10,
  "creatorProPct": 5,
  "byocPct": 2,
  "autoApproveHours": 72,
  "editableHandoffThb": 300,
  "editableHandoffCreatorThb": 200,
  "royaltyPct": 15,
  "stylePackPct": 25
 },
 "PROFILE_MIN": {
  "bio": 40,
  "categories": 1,
  "platforms": 1
 },
 "AD_RIGHTS_DAYS": [
  0,
  30,
  90,
  365
 ],
 "SCORE_MIN_ORDERS": 3,
 "STYLE_PACK_PRICE": {
  "min": 99,
  "max": 299
 },
 "TOOL_CREDITS": {
  "hooks": 8,
  "lemon8": 5
 }
}
```

### A.2 AI and templates

- **TemplateCategory (in store chip order)**: `perfume` น้ำหอม · `skincare` สกินแคร์ · `beauty` เมคอัพ · `supplement` อาหารเสริม · `food` อาหาร/เครื่องดื่ม · `fashion` แฟชั่น · `home` ของใช้ในบ้าน · `gadget` แกดเจ็ต · `shop` โปร/ลดราคา · `review` รีวิวทั่วไป · `tutorial` สอน/ทีละขั้น · `vlog` วล็อก · `travel` ท่องเที่ยว · `meme` มีม/ตลก
- **StylePreset**: `kol-review` รีวิว/ป้ายยาสไตล์ KOL มือโปร — การ์ดชื่อสินค้า 3 ชั้นด้านบน (เลข+แบรนด์+รุ่น), โน้ตสั้นไร้กล่องด้านล่าง (*เนื้อบางเบา* / #ซ้ำแน่นอน), ฮุกเหลืองอุ่น, เสียงพูดชัดนำ เอฟเฟกต์คมเฉพาะจังหวะสำคัญ · `beauty-glam` บิวตี้/น้ำหอมคลีน Editorial — ตัวหนังสือขาวบางสะอาด เงานุ่ม ไร้กล่อง ไร้ขอบหนา แค่หัวเรื่องและป้ายชื่อแบรนด์/สีแบบไม่บังหน้า เสียงจริงคมชัด ลื่นหู · `teen-fast` วัยรุ่นจังหวะสนุก — ตัดช่วงเงียบกระชับกำลังดี ฮุกเหลืองคม คำเน้นสั้นเด้งจังหวะมุก ซูมเน้นช็อตเด็ด เอฟเฟกต์พอสนุก · `tiktok-shop` ขายของ TikTok Shop — ฮุกชัดใน 3 วิแรก หัวข้อสินค้า ป้ายราคา ปุ่ม CTA กดตะกร้า ตรวจคำเคลม อย./TikTok Shop · `honest-review` รีวิวจริงใจ/ลิสต์รันข้อ — ตัดเฉพาะเดดแอร์ยาว เก็บจังหวะเล่าเรื่องธรรมชาติ ลิสต์รันข้อหรือโน้ตสะอาด ฟังสบายไม่ยัดเอฟเฟกต์ · `lemon8-minimal` มินิมอล Lemon8 — 3:4 ฟอนต์สะอาดบางหรือลายมือ เงานุ่มไร้กล่อง ไม่มีเสียงเอฟเฟกต์รก โทนภาพนุ่มนวล · `custom` กำหนดเองตามคำสั่ง
- **ImageLook**: `photo-cutout` ภาพถ่ายจริงแบบไดคัท พื้นหลังโปร่ง เหมือนสติกเกอร์ตัดขอบ · `realistic` ภาพสมจริงเต็มกรอบ · `cartoon` การ์ตูนลายเส้นสดใส · `painting` ภาพวาดสีน้ำ / สีไม้ · `3d` 3D น่ารัก แบบของเล่น · `flat-icon` ไอคอนแบนเรียบง่าย
- **ImageLook, short names shown in the app (`LOOK_NAMES`)**: `photo-cutout` ภาพจริงไดคัท · `realistic` ภาพถ่ายเต็มกรอบ · `cartoon` การ์ตูน · `painting` ภาพวาดสีน้ำ · `3d` 3D น่ารัก · `flat-icon` ไอคอนแบน
- **ImageStudioStyle**: `editorial-photo` ภาพถ่าย Editorial คลีน · `mood-scene` ภาพบุคคล / ฟีลลิ่ง / ฉาก · `product-cutout` ไดคัทพื้นหลังโปร่ง · `cute-sticker` ภาพวาดน่ารัก (ไดคัท) · `3d-clean` 3D คลีน (ไดคัท) · `watercolor` สีน้ำละมุน
- **ImageStudioAspect**: `1:1` `3:4` `9:16` `4:3`
- **preferences.captionMode**: `selective-focus` ขึ้นเฉพาะคำสำคัญ · `full-punchy` ซับทุกประโยค จังหวะเร็ว · `full-clean` ซับเต็ม เรียบ · `none` ไม่มีซับ
- **preferences.musicMode**: `none` ไม่ใส่เพลง · `subtle-bed` เพลงเบา ๆ หลังเสียงพูด · `upbeat` เพลงจังหวะสนุก
- **preferences.pacing**: `jump-tight` ตัดถี่ ไม่เว้นช่วง · `natural` จังหวะธรรมชาติ · `montage` ตัดแบบมอนทาจ

### A.3 Editor

- **AspectRatio**: `9:16` 9:16 TikTok / Reels / Shorts 1080×1920 · `3:4` 3:4 Lemon8 1080×1440 · `1:1` 1:1 โพสต์สี่เหลี่ยม 1080×1080 · `4:5` 4:5 IG Feed 1080×1350 · `16:9` 16:9 YouTube 1920×1080
- **AnimationType**: `none` ไม่มี · `fade` เฟด · `pop` ป๊อป · `elastic` ยืดหยุ่นเด้ง · `scale-bounce` ขยายเด้งใหญ่ · `bounce` เด้งสปริง · `stamp` ปั๊มกระแทก · `letter-pop` เด้งทีละตัว · `word-pop` เด้งทีละคำ · `wave` คลื่นทีละตัว · `typewriter` พิมพ์ทีละตัว · `tracking-in` บีบช่องไฟหรู · `rise-blur` ลอยชัดขึ้น · `blur-in` ชัดขึ้นจากเบลอ · `slide-up` สไลด์ขึ้น · `slide-down` สไลด์ลง · `slide-left` สไลด์ซ้าย · `slide-right` สไลด์ขวา · `zoom-in` ซูมเข้า · `zoom-out` ซูมออก · `wipe` ปาดเข้า · `split-in` แยกกลางเข้า · `flip-in` พลิกขึ้น · `swing` แกว่งเข้า · `drop` ตกลงมา · `glitch-in` กลิตช์เข้า · `shake-in` สั่นกระตุกเข้า
- **TransitionType**: `none` ตัดตรง · `fade` เฟด · `flash` แฟลชขาว · `zoom` ซูมพุ่ง · `slide-left` สไลด์ · `slide-up` ปัดขึ้น · `whip` วิป (เบลอเร็ว) · `blur` เบลอ · `dip-black` ดำ
- **LoopMotionType**: `none` นิ่ง · `float` ลอยขึ้นลง · `sway` โยกซ้ายขวา · `pulse` ตุ้บ ๆ · `heartbeat` เต้นเป็นจังหวะ · `wiggle` ดุ๊กดิ๊ก · `jitter` สั่นมือวาด · `spin` หมุนช้า ๆ
- **ImageFrame**: `none` ไม่มีกรอบ · `rounded` มุมโค้งมน (PiP) · `outline` ขอบขาวไดคัท · `shadow` เงานุ่ม · `torn` กระดาษฉีก · `circle` วงกลม · `polaroid` โพลารอยด์
- **EffectKind**: `flash` แฟลช · `shake` สั่น · `zoom-pulse` ซูมเต้น · `vignette` ขอบมืด · `blur` เบลอ · `black-white` ขาวดำ · `glow` เรืองแสงนุ่ม
- **Font key (`TextStyle.font`)**: `noto-sans-thai` Noto Sans Thai · `kanit` Kanit · `prompt` Prompt · `mitr` Mitr · `itim` Itim · `sriracha` Sriracha · `chakra-petch` Chakra Petch · `pridi` Pridi

Filter presets (`FILTER_PRESETS`)

```json
{
 "none": {"label":"ปกติ","values":{"brightness":1,"contrast":1,"saturation":1,"temperature":0,"blur":0,"vignette":0}},
 "bright": {"label":"สว่างใส","values":{"brightness":1.1,"contrast":1.02,"saturation":1.08,"temperature":0.05,"blur":0,"vignette":0}},
 "warm": {"label":"อุ่น","values":{"brightness":1.04,"contrast":1.05,"saturation":1.1,"temperature":0.35,"blur":0,"vignette":0.15}},
 "cool": {"label":"เย็น","values":{"brightness":1.02,"contrast":1.08,"saturation":0.95,"temperature":-0.35,"blur":0,"vignette":0.1}},
 "vivid": {"label":"สีสด","values":{"brightness":1.03,"contrast":1.12,"saturation":1.35,"temperature":0.05,"blur":0,"vignette":0}},
 "pastel": {"label":"พาสเทล","values":{"brightness":1.1,"contrast":0.9,"saturation":0.85,"temperature":0.1,"blur":0,"vignette":0}},
 "vintage": {"label":"วินเทจ","values":{"brightness":1,"contrast":0.92,"saturation":0.75,"temperature":0.3,"blur":0,"vignette":0.35}},
 "mono": {"label":"ขาวดำ","values":{"brightness":1.02,"contrast":1.15,"saturation":0,"temperature":0,"blur":0,"vignette":0.25}},
 "cinematic": {"label":"ซีเนมาติก","values":{"brightness":0.97,"contrast":1.18,"saturation":0.9,"temperature":0.12,"blur":0,"vignette":0.4}}
}
```

Text presets (`TEXT_PRESETS`); a clip stores the resolved `style`, so these are only needed for the preset picker and for new text

```json
{
 "caption-kol-clean": {"label":"ซับขาวขอบบาง","role":"caption","style":{"font":"prompt","size":46,"weight":500,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.72)","strokeWidth":3,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.72,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "caption-minimal": {"label":"ซับมินิมอลไร้ขอบ","role":"caption","style":{"font":"prompt","size":42,"weight":400,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.72,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "caption-punchy": {"label":"ซับสั้นจังหวะเร็ว","role":"caption","style":{"font":"kanit","size":54,"weight":700,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.85)","strokeWidth":4.5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.72,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "caption-box": {"label":"ซับบนแถบโปร่ง","role":"caption","style":{"font":"prompt","size":42,"weight":500,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":"rgba(15,15,18,0.56)","backgroundPadding":12,"backgroundRadius":12,"shadow":false,"align":"center","lineHeight":1.24,"maxWidth":0.72,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "title-tiktok": {"label":"หัวข้อขาวหนา","role":"title","style":{"font":"kanit","size":72,"weight":700,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.85)","strokeWidth":5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.16,"maxWidth":0.74,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "editorial-title": {"label":"หัวข้อมีเชิงคลีน","role":"title","style":{"font":"pridi","size":68,"weight":600,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.18,"maxWidth":0.74,"highlightColor":"#ffe34d","italic":false,"letterSpacing":1,"secondLineScale":0.6}},
 "kol-hook-yellow": {"label":"คำเน้นสีเหลือง","role":"title","style":{"font":"kanit","size":66,"weight":700,"color":"#ffe34d","strokeColor":"rgba(0,0,0,0.88)","strokeWidth":4.5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.16,"maxWidth":0.72,"highlightColor":"#ffffff","italic":false,"letterSpacing":0}},
 "title-handwrite": {"label":"ลายมือนุ่มนวล","role":"title","style":{"font":"itim","size":62,"weight":400,"color":"#fffdf5","strokeColor":"rgba(0,0,0,0.55)","strokeWidth":2,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.72,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "kol-card": {"label":"ป้ายชื่อสินค้า 3 ชั้น","role":"label","style":{"font":"prompt","size":56,"weight":700,"color":"#ffd9e6","strokeColor":"rgba(0,0,0,0.7)","strokeWidth":3,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.18,"maxWidth":0.74,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0,"secondLineScale":0.66,"thirdLineScale":0.5}},
 "editorial-tag": {"label":"ป้ายชื่อสินค้ามินิมอล","role":"label","style":{"font":"prompt","size":40,"weight":500,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.6,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0.3,"secondLineScale":0.82}},
 "kol-note": {"label":"โน้ตสั้นล่างจอ","role":"label","style":{"font":"prompt","size":44,"weight":600,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.7)","strokeWidth":3,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.22,"maxWidth":0.7,"highlightColor":"#ff8ab8","italic":false,"letterSpacing":0}},
 "kol-aside": {"label":"โน้ตแซวลายมือ","role":"label","style":{"font":"sriracha","size":58,"weight":400,"color":"#ffe34d","strokeColor":"rgba(0,0,0,0.86)","strokeWidth":3.5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.7,"highlightColor":"#ff9cc4","italic":false,"letterSpacing":0}},
 "kol-list": {"label":"ลิสต์รันข้อสะสม","role":"label","style":{"font":"kanit","size":44,"weight":500,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":3.5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"left","lineHeight":1.28,"maxWidth":0.7,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "corner-tag": {"label":"ป้ายเล็กค้างทั้งคลิป","role":"label","style":{"font":"prompt","size":32,"weight":400,"color":"rgba(255,255,255,0.94)","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.6,"highlightColor":"#ffe34d","italic":true,"letterSpacing":0}},
 "keyword-pop": {"label":"คำเน้นสั้นขาว","role":"label","style":{"font":"kanit","size":66,"weight":700,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.84)","strokeWidth":4.5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.7,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "verdict-yes": {"label":"คำตัดสิน: ซ้ำ/ผ่าน","role":"label","style":{"font":"kanit","size":72,"weight":700,"color":"#fff5f9","strokeColor":"#b81d58","strokeWidth":5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.7,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "verdict-no": {"label":"คำตัดสิน: ไม่ซ้ำ/เตือน","role":"label","style":{"font":"kanit","size":72,"weight":700,"color":"#fff3b8","strokeColor":"rgba(24,24,28,0.9)","strokeWidth":5,"background":null,"backgroundPadding":14,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.7,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "label-chip": {"label":"ป้ายเล็กสีขาว","role":"label","style":{"font":"prompt","size":38,"weight":600,"color":"#18181b","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":"rgba(255,255,255,0.92)","backgroundPadding":11,"backgroundRadius":14,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.84,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "price-tag": {"label":"ป้ายราคา","role":"price","style":{"font":"kanit","size":62,"weight":700,"color":"#ffffff","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":"#e63956","backgroundPadding":16,"backgroundRadius":16,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.84,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}},
 "cta-basket": {"label":"ปุ่มกดตะกร้า","role":"cta","style":{"font":"kanit","size":50,"weight":700,"color":"#18181b","strokeColor":"rgba(0,0,0,0.78)","strokeWidth":0,"background":"#ffd147","backgroundPadding":14,"backgroundRadius":32,"shadow":true,"align":"center","lineHeight":1.24,"maxWidth":0.84,"highlightColor":"#ffe34d","italic":false,"letterSpacing":0}}
}
```

Defaults: `DEFAULT_TRANSFORM` = `{"x":0.5,"y":0.5,"scale":1,"rotation":0,"opacity":1}`, `DEFAULT_FILTER` = `{"preset":"none","brightness":1,"contrast":1,"saturation":1,"temperature":0,"blur":0,"vignette":0}`, `MOTION_DEFAULTS` = `{"none":{"amount":0,"speed":0},"float":{"amount":0.35,"speed":0.55},"sway":{"amount":0.35,"speed":0.6},"pulse":{"amount":0.3,"speed":1.1},"heartbeat":{"amount":0.35,"speed":1},"wiggle":{"amount":0.4,"speed":2.2},"jitter":{"amount":0.35,"speed":6},"spin":{"amount":0.3,"speed":0.12}}`.

Old preset ids still found in stored templates (`LEGACY_PRESETS`, map before lookup): `{"caption-classic":"caption-kol-clean","caption-bold-yellow":"caption-punchy","title-luxury":"editorial-title","title-pastel":"title-tiktok","title-lime":"kol-hook-yellow","product-header":"kol-card","product-luxury":"editorial-tag","badge-note":"kol-note"}`.

Built-in music (`MUSIC_LIBRARY`, files on the web origin)

| id | label | url | seconds | bpm |
|---|---|---|---|---|
| `upbeat-pop` | อัปบีต ป๊อปสดใส | `/library/music/upbeat-pop.wav` | 16 | 120 |
| `hype-trap` | แทร็ปมันส์ | `/library/music/hype-trap.wav` | 13.714 | 140 |
| `chill-lofi` | ชิลโลไฟ | `/library/music/chill-lofi.wav` | 22.588 | 85 |
| `luxury-ambient` | หรูหรา นุ่มลึก | `/library/music/luxury-ambient.wav` | 20.571 | 70 |

Built-in sound effects (`SFX_LIBRARY`, 20 files on the web origin)

| id | label | url | seconds |
|---|---|---|---|
| `pop-clean` | ป๊อปใสสั้น (Clean Pop) | `/library/sfx/pop-clean.wav` | 0.19 |
| `pop-cute-1` | ป๊อปโน้ตสดใส (Cute Pop Chime) | `/library/sfx/pop-cute-1.wav` | 0.837 |
| `pop-cute-2` | ป๊อปฟองนุ่ม (Soft Bubble Pop) | `/library/sfx/pop-cute-2.wav` | 0.68 |
| `tiktok-pop-chime` | ติ๊งป๊อป TikTok (TikTok Pop Chime) | `/library/sfx/tiktok-pop-chime.wav` | 1.323 |
| `tiktok-sparkle-chime` | วิ้งประกายบิวตี้ (Sparkle Chime) | `/library/sfx/tiktok-sparkle-chime.wav` | 0.619 |
| `tiktok-boom-bling` | บูมวิ้งไวรัล (TikTok Boom Bling) | `/library/sfx/tiktok-boom-bling.wav` | 1.072 |
| `ding-crisp` | ติ๊งใสคม (Crisp Ding) | `/library/sfx/ding-crisp.wav` | 0.528 |
| `bell-clear` | กระดิ่งใสชัด (Clear Bell) | `/library/sfx/bell-clear.wav` | 1.271 |
| `point-bloop` | ปุ๊บชี้จุด (Point Bloop) | `/library/sfx/point-bloop.wav` | 0.9 |
| `click-soft` | คลิกนุ่ม (Soft Click) | `/library/sfx/click-soft.wav` | 0.486 |
| `click-ui` | คลิกปุ่มจิ๋ว (Micro UI Tick) | `/library/sfx/click-ui.wav` | 0.19 |
| `whoosh-snap` | วูบสั้นคม (Snappy Whoosh) | `/library/sfx/whoosh-snap.wav` | 0.405 |
| `swoosh-fast` | ฟิ้วเร็วปัง (Fast Swoosh) | `/library/sfx/swoosh-fast.wav` | 0.197 |
| `swoosh-smooth` | วูบนุ่มลื่น (Smooth Swoosh) | `/library/sfx/swoosh-smooth.wav` | 0.602 |
| `zoom-whoosh` | วูบซูมลึก (Zoom Whoosh) | `/library/sfx/zoom-whoosh.wav` | 1.45 |
| `camera-flash` | ชัตเตอร์แฟลช (Camera Flash) | `/library/sfx/camera-flash.wav` | 1.15 |
| `bass-drop` | เบสดรอปทุ้ม (Sub Bass Drop) | `/library/sfx/bass-drop.wav` | 1.25 |
| `punch-hit` | ตึ่งกระแทกมุก (Punch Impact) | `/library/sfx/punch-hit.wav` | 0.715 |
| `glitch-digital` | กลิตช์สะดุด (Digital Glitch) | `/library/sfx/glitch-digital.wav` | 0.95 |
| `shock-sting` | ช็อกหักมุม (Shock Sting) | `/library/sfx/shock-sting.wav` | 1.4 |

### A.4 Words of the web components (now also in `src/shared/market/words.ts`, sent by the catalog)

- **Credit history, `CreditEntry.what`**: `clip` ให้ AI ตัดคลิป · `template` ให้ AI วางเทมเพลต · `revise` ขอแก้คลิป · `image` รูปประกอบ · `style` อ่านสไตล์จากคลิปตัวอย่าง · `match` ให้ AI หาครีเอเตอร์ · `script` เขียนบทและช่วงเปิดคลิป · `hooks` ทำช่วงเปิด 3 แบบ · `lemon8` แปลงเป็นโพสต์ Lemon8 · `writing` ช่วยร่างข้อความ · `grant` ได้รับเครดิต (or `note` when present) · `other` งาน AI
- **AI memory, `MemoryEvent.kind`**: `clarify` ตอบคำถาม · `revise` ขอแก้ · `style` บันทึกสไตล์ · `template` เทมเพลต
- **Style picker in the Studio (`StylePreset`)**: none ให้ Edity เลือกเอง · `kol-review` รีวิว KOL มือโปร · `beauty-glam` บิวตี้คลีน Editorial · `teen-fast` วัยรุ่นจังหวะสนุก · `tiktok-shop` ขายของ TikTok Shop · `honest-review` รีวิวจริงใจ / ลิสต์ข้อ · `lemon8-minimal` Lemon8 มินิมอล
- **Image studio, `ImageStudioAspect`**: `1:1` 1:1 จัตุรัส (วางกลางจอหรือมุมจอ) · `3:4` 3:4 แนวตั้ง (การ์ดแนวตั้ง Lemon8) · `9:16` 9:16 เต็มจอ (เต็มจอ TikTok และ Reels) · `4:3` 4:3 แนวนอน (ฉากกว้าง บรรยากาศ)
- **Template sort**: `recommended` แนะนำ · `popular` ใช้เยอะสุด · `new` ใหม่ล่าสุด · `free` ฟรี · `paid` พรีเมียม
- **Service sort**: `recommended` แนะนำ · `rating` คะแนนสูงสุด · `orders` จ้างบ่อยสุด · `price_asc` ราคาต่ำไปสูง · `price_desc` ราคาสูงไปต่ำ
- **Service filters**: `minFollowers` 0 ทุกขนาด · 10000 1 หมื่นขึ้นไป · 50000 5 หมื่นขึ้นไป · 100000 1 แสนขึ้นไป. `maxPrice` 0 ทุกงบ · 1500 ไม่เกิน ฿1,500 · 3000 ไม่เกิน ฿3,000 · 6000 ไม่เกิน ฿6,000
- **Creator sort**: `recommended` เรียงตามแนะนำ · `followers` ผู้ติดตามมากสุด · `rating` คะแนนรีวิวสูงสุด · `price_asc` ราคาเริ่มต้นต่ำสุด · `new` เปิดโปรไฟล์ล่าสุด
- **Creator filters**: `minFollowers` 1000 1 พันขึ้นไป · 10000 1 หมื่นขึ้นไป · 50000 5 หมื่นขึ้นไป · 100000 1 แสนขึ้นไป. `maxPrice` 1000 ไม่เกิน ฿1,000 · 3000 ไม่เกิน ฿3,000 · 5000 ไม่เกิน ฿5,000 · 10000 ไม่เกิน ฿10,000
- **`sparkAdsDays` picker**: 0 ไม่ยิงแอด · 30 30 วัน · 90 90 วัน · 365 1 ปี. As a sentence: 0 ไม่รวมสิทธิ์ยิงแอด · 30 ยิงแอดได้ 30 วัน · 365 ยิงแอดได้ 1 ปี
- **`evergreen`**: คลิปใช้ได้นาน (ไม่พูดวันที่หรือโปรที่มีวันหมด คลิปจะไม่ตกรุ่น). **`threeHooks`**: ขอช่วงเปิดคลิป 3 แบบ (เนื้อคลิปเดียวกัน เปิดต่างกัน 3 แบบ เอาไปลองยิงแอดดูว่าแบบไหนคนดูต่อ)
- **Review scores**: `response` ตอบไว · `service` บริการ · `skill` ฝีมือ · `value` คุ้มราคา
- **Promoted label**: โปรโมต
- **`ReviewLink.accessMode`**: `public` ทุกคนที่มีลิงก์ · `password` ต้องใส่รหัส · `emails` เฉพาะอีเมลที่เลือก
- **`MediaInquiry.status`**: `new` ใหม่ · `replied` ตอบแล้ว · `converted` ได้งานแล้ว
- **`Payout.status`**: `pending` รอ Edity โอน · `paid` โอนแล้ว · `void` ยกเลิก
- **Planner views**: ปฏิทิน · บอร์ด · ดีล · ตาราง
- **Editor panels**: สื่อ · เสียง · ข้อความ · สติกเกอร์ · เอฟเฟกต์ · ทรานสิชัน · ฟิลเตอร์ · ภาพ AI
- **Editor, clip types**: `video` วิดีโอ · `image` รูปภาพ · `text` ข้อความ · `audio` เสียง · `sticker` สติกเกอร์ · `effect` เอฟเฟกต์
- **Editor, inspector tabs**: พื้นฐาน · ข้อความ · เสียง · ความเร็ว · แอนิเมชัน · ปรับสี. Per type: video พื้นฐาน, เสียง, ความเร็ว, แอนิเมชัน, ปรับสี; image พื้นฐาน, แอนิเมชัน, ปรับสี; text ข้อความ, แอนิเมชัน; audio เสียง, ความเร็ว; sticker พื้นฐาน, แอนิเมชัน; effect พื้นฐาน
- **Editor, `KeyEase`**: `linear` สม่ำเสมอ · `in` ออกตัวช้า · `out` ช้าลงตอนถึง · `in-out` ช้าทั้งต้นและปลาย
- **Editor, `BlendMode`**: `normal` ปกติ · `screen` สกรีน (สว่างขึ้น) · `lighten` เอาส่วนสว่าง · `multiply` คูณ (มืดลง) · `darken` เอาส่วนมืด · `overlay` โอเวอร์เลย์ · `soft-light` แสงนุ่ม · `hard-light` แสงจัด · `difference` ส่วนต่างสี
- **Editor, text weight**: 400 ปกติ · 500 กลาง · 600 หนา · 700 หนามาก · 800 หนาสุด
- **Quick fixes under a finished cut**: ซับใหญ่ขึ้นอีกนิด · เฮดไลน์เล็กลง ขยับมาตรงกลาง · เพลงเบาลงหน่อย · ขอสั้นลงเหลือ 30 วิ

---

## Appendix B. JSON types

Copied by script from the files named below, comments included. Derived unions are written out, and the result was checked with the TypeScript compiler. Reading guide: `string` in a field ending in `At` is a time (1.3); `Record<K, V>` is an object with keys K; `Pick`, `Omit`, `Partial` take the named fields of, leave them out of, or make optional the fields of a type.

### B.1 `src/shared/api/types.ts` (admin types left out)

```ts
export type Role = "creator" | "brand";

/**
 * standard: pays for AI with credits · trial: uses the AI free · suspended: AI switched off.
 * Set by hand in Supabase (users.status).
 */
export type UserStatus = "standard" | "trial" | "suspended";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** creator profile id when role = creator */
  creatorId?: string;
  createdAt: string;
  /** a sample account from the seed data */
  demo: boolean;
  emailVerified: boolean;
  /** profile picture (from Google, or uploaded) */
  image?: string;
  status: UserStatus;
  /** whole credits left for AI work; can be a little below 0 right after a run that used the last of them */
  credits: number;
  /** Creator Hub plan in effect now (a paid plan past its end date reads as "free") */
  plan: PlanId;
  /** when the paid period ends */
  planUntil?: string;
  /** may open the admin console (/admin). Set by hand in the database (users.is_admin) */
  isAdmin?: boolean;
  /** unique Gamma-style referral code */
  referralCode?: string;
}

/**
 * A plan is separate from credits: credits pay for AI work, a plan pays for what Edity keeps
 * for the creator (video storage). A paid plan also adds credits every month.
 */
export type PlanId = "free" | "pro";

export interface PlanInfo {
  id: PlanId;
  name: string;
  /** baht per month; 0 = free */
  priceThb: number;
  /** credits added at the start of every paid month */
  monthlyCredits: number;
  /** video storage, bytes */
  storageBytes: number;
  /** largest single video, bytes */
  maxVideoBytes: number;
  /** max clips kept in video library */
  maxVideos?: number;
  /** max saved StyleDNA profiles (purchased Style Packs do not count against this) */
  styleLimit?: number;
  /** marketplace creator fee percentage */
  creatorFeePct?: number;
  /** Pro AI mode discount percentage */
  proAiDiscountPct?: number;
  /** Client Draft Review links allowed per month (-1 = unlimited) */
  reviewLinksPerMonth?: number;
  /** AI script + compliance checks per month (-1 = unlimited) */
  scriptsPerMonth?: number;
  /** editor projects kept in the account (/v1/projects) */
  maxProjects?: number;
}

/** GET /v1/hub/plan */
export interface PlanState {
  plan: PlanId;
  until?: string;
  plans: Record<PlanId, PlanInfo>;
  /** `usedBytes` is everything that counts: the video library, and `projectBytes` of files kept with projects */
  storage: { usedBytes: number; limitBytes: number; videos: number; maxVideos?: number; projectBytes?: number; projects?: number; maxProjects?: number };
  /** when the next monthly credits arrive (paid plans) */
  nextCreditsAt?: string;
  /** this server lets an account switch plans without paying (test mode); otherwise use PromptPay checkout */
  selfServe: boolean;
  /** active Pro-mode AI discount percentage (10%) */
  proDiscountPct?: number;
  /** live marketplace fee savings math based on recent orders */
  feeMath?: {
    monthlyOrderVolume: number;
    proSavingsThb: number;
    creatorFeePct: number;
    proFeePct: number;
  };
}

/** typical credit counts for one quality tier */
export interface TierTypicalCredits {
  clip: number;
  clipWithReference: number;
  revise: number;
  template: number;
}

/** GET /v1/credits */
export interface CreditSummary {
  credits: number;
  status: UserStatus;
  /** trial accounts use the AI without credits */
  free: boolean;
  /** what typical work costs, in credits (measured averages, for "about N credits" hints) */
  typical: {
    clip: number;
    clipWithReference: number;
    revise: number;
    image: number;
    template: number;
    tiers?: Record<"balanced" | "pro", TierTypicalCredits>;
  };
  /** percentage discount active Pro Plan members get on Pro-mode AI runs (0–50) */
  proDiscountPct?: number;
  /** set when the request named a run: whole credits that run has used so far */
  runSpent?: number;
}

/** one line of GET /v1/credits/history: a whole edit (many AI calls) or a single action */
export interface CreditEntry {
  id: string;
  at: string;
  /** "clip" | "revise" | "image" | "template" | "style" | "match" | "script" | "hooks" | "lemon8" | "writing" | "grant" | "other" */
  what: string;
  /** whole credits: negative = used, positive = added */
  credits: number;
  /** trial account: counted but not taken */
  free: boolean;
  note?: string;
}

export interface StyleProfile {
  id: string;
  name: string;
  /** file name of the reference clip it came from */
  sourceName: string;
  dna: StyleDNA;
  isDefault: boolean;
  /** set when unlocked via AI Style Pack marketplace (exempt from Free 1-style limit) */
  packId?: string;
  createdAt: string;
}

export type MemoryEventKind = "clarify" | "revise" | "style" | "template";

export interface MemoryEvent {
  id: string;
  at: string;
  kind: MemoryEventKind;
  text: string;
}

export interface CreatorMemory {
  styles: StyleProfile[];
  /** running tallies from finished edits; the AI reads these as defaults */
  habits: {
    edits: number;
    avgSfxPct: number | null;
    captionModes: Record<string, number>;
    musicModes: Record<string, number>;
    pacing: Record<string, number>;
  };
  /** things the user told us directly ("ไม่ชอบเพลงดัง") */
  notes: string[];
  events: MemoryEvent[];
  updatedAt: string;
  /**
   * false = paused: the AI neither reads this memory nor adds to it, so edits come out as if the
   * creator were new. What is stored stays, and switching back on brings it all back.
   */
  enabled: boolean;
}

export type TemplateSource = "edity" | "community" | "ai";

export interface TemplateAuthor {
  id: string;
  name: string;
  handle: string;
}

export interface Template {
  id: string;
  title: string;
  description: string;
  category: TemplateCategory;
  tags: string[];
  aspectRatio: TemplateSpec["aspectRatio"];
  duration: number;
  slotCount: number;
  spec: TemplateSpec;
  /** image URL (absolute, relative to the frontend, or data URL) */
  cover: string;
  previewVideo?: string;
  author: TemplateAuthor;
  /** baht; 0 = free */
  price: number;
  uses: number;
  saves: number;
  source: TemplateSource;
  status: "draft" | "published";
  /** Pro Pass usage count (royalty metric for template creators) */
  proUses?: number;
  /** credit cost for Free users to unlock a paid template without Pro */
  creditPrice?: number;
  createdAt: string;
  /** the Edity team took it down: its author, and whoever opened it with credits before, still get it */
  removedAt?: string;
}

/** recommended: Edity's own templates first (newest first), then the rest by uses */
export type TemplateSort = "recommended" | "popular" | "new" | "free" | "paid";

export type Platform = "tiktok" | "instagram" | "youtube" | "facebook" | "lemon8" | "shopee" | "x";

export type MarketCategory = "beauty" | "fashion" | "food" | "travel" | "mom" | "pet" | "tech" | "home" | "health" | "ugc" | "live";

export interface PlatformStat {
  platform: Platform;
  followers: number;
  avgViews: number;
  /** link to the channel, so an employer can check it */
  url?: string;
}

export type DealType = "paid" | "affiliate" | "barter" | "retainer";

export type ContentStyle = "honest" | "funny" | "story" | "howto" | "aesthetic" | "unbox" | "voiceover" | "daily" | "live" | "beforeafter";

export const AGE_GROUPS = ["13-17", "18-24", "25-34", "35-44", "45+"] as const;

export type AgeGroup = "13-17" | "18-24" | "25-34" | "35-44" | "45+";

export interface PortfolioItem {
  /** absent on older rows */
  id?: string;
  title: string;
  platform: Platform;
  views: number;
  /** image URL; empty when the item only has a link */
  thumb: string;
  /** link to the post */
  url?: string;
  /** a clip from the creator's video library (Pro) */
  videoUrl?: string;
  /** who it was made for, when it was paid work */
  brand?: string;
}

export type CreatorLevel = "new" | "rising" | "pro";

export interface CreatorProfile {
  id: string;
  userId?: string;
  handle: string;
  name: string;
  bio: string;
  city: string;
  categories: MarketCategory[];
  platforms: PlatformStat[];
  rating: number;
  reviewCount: number;
  completedOrders: number;
  /** clients who hired this creator more than once */
  repeatClients: number;
  /** median hours to first reply */
  responseHours: number;
  onTimePct: number;
  verified: boolean;
  level: CreatorLevel;
  portfolio: PortfolioItem[];
  joinedAt: string;
  /** seed data shown before real creators sign up */
  demo: boolean;
  /** draft: only its owner sees it · published: employers can find it */
  status: "draft" | "published";
  avatar?: string;
  /** one line under the name, e.g. "รีวิวสกินแคร์ผิวแพ้ง่าย พูดตรง" */
  tagline: string;
  styles: ContentStyle[];
  dealTypes: DealType[];
  /** lowest price for one clip, baht; 0 = not stated */
  rateFrom: number;
  /** open: taking work · limited: a few slots · closed: not now */
  availability: "open" | "limited" | "closed";
  /** who watches: the creator fills this in from their own channel analytics */
  audience: { femalePct?: number; ages?: AgeGroup[]; note?: string };
  /** customizable Live Media Kit settings */
  mediaKit?: MediaKitConfig;
  /** Edity Score 0-100, sent once there are SCORE_MIN_ORDERS finished orders and a rating */
  score?: number;
}

/** what only the creator and Edity see; shared with a buyer once an order is paid */
export interface CreatorContact {
  line: string;
  phone: string;
  email: string;
}

/** a creator as listed for employers (GET /v1/market/creators) */
export type CreatorCard = Pick<
  CreatorProfile,
  | "id"
  | "handle"
  | "name"
  | "avatar"
  | "tagline"
  | "bio"
  | "city"
  | "categories"
  | "platforms"
  | "rating"
  | "reviewCount"
  | "completedOrders"
  | "responseHours"
  | "verified"
  | "level"
  | "styles"
  | "dealTypes"
  | "rateFrom"
  | "availability"
  | "demo"
> & {
  /** up to three portfolio thumbnails */
  samples: string[];
  /** 0-100 from finished orders on Edity; missing until there are enough of them (SCORE_MIN_ORDERS) */
  score?: number;
  /** the creator paid to be shown first; always labelled */
  boosted?: boolean;
  serviceCount: number;
  /** the signed-in employer saved this creator */
  saved?: boolean;
};

/** what a creator must fill in before the profile can be published */
export const PROFILE_MIN = { bio: 40, categories: 1, platforms: 1 } as const;

/** GET and PUT /v1/hub/profile */
export interface HubProfile {
  /** absent until the account starts a creator profile */
  creator?: CreatorProfile;
  contact: CreatorContact;
  /** fields still needed before publishing: "name" | "bio" | "categories" | "platforms" */
  missing: string[];
}

/** GET /v1/hub/handle?value=: may this link name be used? */
export interface HandleCheck {
  ok: boolean;
  /** why not, in words to show beside the field */
  message?: string;
}

/** GET /v1/hub/overview: what needs the creator's attention */
export interface HubOverview {
  profile: { status: "none" | "draft" | "published"; missing: string[]; handle?: string };
  services: { published: number; draft: number };
  /** offers sent to job posts that have no answer yet */
  proposalsWaiting: number;
  /** orders in progress where this account is the creator */
  ordersActive: number;
  /** of those, the ones waiting for the creator (send a draft, fix it, post) */
  ordersToDo: number;
  /** open job posts in the creator's categories */
  jobsForMe: number;
  /** campaigns that asked this creator to join and are waiting for an answer */
  invitesNew: number;
  /** brands that wrote through the media kit and have not been answered */
  inquiriesNew: number;
  /** posted work that is 15 days or more past its date and still not paid */
  overduePayments: number;
}

export interface CreatorVideo {
  id: string;
  title: string;
  url: string;
  /** poster image */
  thumb?: string;
  bytes: number;
  /** seconds */
  duration: number;
  width: number;
  height: number;
  /** upload: sent from the device · edity: saved from the Edity editor / AI Studio */
  source: "upload" | "edity";
  /** the Edity project behind the clip (only in GET /v1/hub/videos/:id; lists carry `hasProject`) */
  projectJson?: Record<string, unknown>;
  hasProject?: boolean;
  aspectRatio?: string;
  parentVideoId?: string;
  variantLabel?: string;
  createdAt: string;
}

export type CrmStage = "lead" | "quoted" | "waiting_sample" | "producing" | "draft_sent" | "waiting_pay" | "done";

export interface ScriptComplianceFlag {
  phrase: string;
  risk: "high" | "medium";
  reason: string;
  safeAlternative: string;
}

export interface ScriptHook {
  label: string;
  angle: string;
  text: string;
  visualTip: string;
}

export interface ScriptLine {
  timeRange: string;
  section: string;
  spoken: string;
  visual: string;
  onScreenText?: string;
}

export interface ScriptData {
  product: string;
  goal: string;
  hooks: ScriptHook[];
  lines: ScriptLine[];
  directorTips: string[];
  compliance: ScriptComplianceFlag[];
  safeScore: number;
  generatedAt: string;
}

export type PlannerStatus = "idea" | "script" | "shoot" | "edit" | "ready" | "posted";

/** content: the creator's own clip · job: paid work for a brand · income: money only (e.g. an affiliate payout) */
export type PlannerKind = "content" | "job" | "income";

/** none: no money involved · waiting: not received yet · paid: received */
export type PayStatus = "none" | "waiting" | "paid";

export interface PlannerCheck {
  id: string;
  text: string;
  done: boolean;
}

export interface PlannerItem {
  id: string;
  kind: PlannerKind;
  title: string;
  status: PlannerStatus;
  /** YYYY-MM-DD: the day it is due to be posted (or, for income, the day the money counts) */
  date?: string;
  /** HH:MM */
  time?: string;
  platforms: Platform[];
  /** brand or shop the work is for */
  brand: string;
  dealType?: DealType;
  /** baht: the agreed fee (job) or the amount (income) */
  amount: number;
  pay: PayStatus;
  notes: string;
  checklist: PlannerCheck[];
  draftUrl?: string;
  postUrl?: string;
  /** views after posting, typed in by the creator */
  views?: number;
  /** Deal CRM stage for brand jobs */
  crmStage?: CrmStage;
  /** AI-generated script + hooks + compliance checks (used by Teleprompter & Studio) */
  scriptData?: ScriptData;
  /** TikTok Shop affiliate GMV / sales generated, baht */
  gmv?: number;
  /** withholding tax the client takes off this payment, percent; missing = not set (counted as 0) */
  whtPct?: number;
  /** uploaded 50 ทวิ (ทวิ 50) tax document URL */
  taxDocUrl?: string;
  /** Thai tax year (e.g. 2569 / 2026) */
  taxYear?: number;
  /** invoice / quotation reference number */
  invoiceNo?: string;
  /** when the clip went live (used for 15d/30d overdue payment alerts) */
  postedAt?: string;
  /** when the client's money came in */
  paidAt?: string;
  clientContact?: string;
  clientTaxId?: string;
  clientAddress?: string;
  createdAt: string;
  updatedAt: string;
}

/** an Edity marketplace order as the planner shows it (read-only; the order page changes it) */
export interface PlannerOrder {
  id: string;
  title: string;
  brand: string;
  status: OrderStatus;
  /** YYYY-MM-DD the work is due */
  date: string;
  /** what the creator receives after Edity's fee */
  net: number;
  /** money released to the creator */
  paid: boolean;
}

/** GET /v1/hub/planner */
export interface PlannerData {
  items: PlannerItem[];
  orders: PlannerOrder[];
  /** more orders than these: go on with GET /v1/hub/planner/orders?cursor= (Paged<PlannerOrder>) */
  ordersPage?: PageInfo;
}

export type EmployerKind = "shop" | "brand" | "agency" | "person";

/** what creators see about who is hiring */
export interface EmployerPublic {
  id: string;
  name: string;
  kind: EmployerKind;
  logo?: string;
  about: string;
  categories: MarketCategory[];
  website: string;
  /** link to the shop: TikTok Shop, Shopee, Lazada, LINE OA… */
  shopUrl: string;
  city: string;
  verified: boolean;
  createdAt: string;
  jobsPosted: number;
  hires: number;
}

/** the employer's own view: adds the contact person, never shown publicly */
export interface EmployerProfile extends EmployerPublic {
  contactName: string;
  contactLine: string;
  contactPhone: string;
  plan?: EmployerPlanId;
  planUntil?: string;
  taxId?: string;
  taxAddress?: string;
}

/** GET /v1/employer/overview: what needs the employer's attention */
export interface EmployerOverview {
  jobsOpen: number;
  /** offers on the employer's open posts that are still unanswered */
  proposalsNew: number;
  ordersActive: number;
  /** orders waiting for the employer (pay, check a draft, confirm a post) */
  ordersToDo: number;
  saved: number;
}

/** POST /v1/employer/match */
export interface MatchRequest {
  brief: string;
  category?: MarketCategory;
  platform?: Platform;
  /** most the employer will pay one creator, baht */
  budgetMax?: number;
  followerMin?: number;
  dealType?: DealType;
}

export interface MatchResult {
  creator: CreatorCard;
  /** 0–100: how well this creator fits the brief */
  score: number;
  /** two or three short reasons, each tied to something in the profile */
  reasons: string[];
  /** something to check before hiring, when there is one */
  caution?: string;
}

export interface MatchResponse {
  results: MatchResult[];
  /** how many published creators were compared */
  considered: number;
  /** ai: the model read the brief · rules: ranked by category, platform, followers and price only */
  by: "ai" | "rules";
  /** how the brief was understood, in one sentence */
  summary?: string;
  /** why the model did not read the brief: out of credits, or the AI could not be reached */
  fallback?: "credits" | "unavailable";
}

export type PackageTier = "basic" | "standard" | "premium";

export interface ServicePackage {
  tier: PackageTier;
  name: string;
  description: string;
  price: number;
  days: number;
  revisions: number;
  deliverables: string[];
  /** how long the brand may reuse the clip in ads, e.g. "30 วัน" or "ไม่รวม" */
  usageRights: string;
}

export interface Service {
  id: string;
  creatorId: string;
  title: string;
  category: MarketCategory;
  platforms: Platform[];
  cover: string;
  description: string;
  packages: ServicePackage[];
  faq: { q: string; a: string }[];
  rating: number;
  reviewCount: number;
  orders: number;
  createdAt: string;
  /** draft: only its owner sees it · paused: hidden for now · published: listed */
  status: "draft" | "published" | "paused";
  /** the Edity team took it down, whatever `status` says: only its owner still gets it (REMOVED_NOTES) */
  removedAt?: string;
}

export interface ServiceCard extends Service {
  creator: Pick<CreatorProfile, "id" | "handle" | "name" | "level" | "verified" | "platforms" | "responseHours" | "demo" | "avatar">;
  startingPrice: number;
  /** the creator paid to be shown first; always labelled */
  boosted?: boolean;
}

export interface Review {
  id: string;
  orderId: string;
  serviceId?: string;
  creatorId: string;
  buyerName: string;
  rating: number;
  /** the four sub-scores buyers give (1–5) */
  scores: { response: number; service: number; skill: number; value: number };
  text: string;
  at: string;
  /** the Edity team took it down: only whoever wrote it still gets it, and it counts in no average */
  removedAt?: string;
}

export interface JobPost {
  id: string;
  ownerId: string;
  brandName: string;
  title: string;
  body: string;
  category: MarketCategory;
  platforms: Platform[];
  budgetMin: number;
  budgetMax: number;
  deliverables: string[];
  followerMin: number;
  /** YYYY-MM-DD */
  due: string;
  status: "open" | "closed";
  proposalCount: number;
  createdAt: string;
  /** pictures of the post, up to JOB_IMAGES_MAX, in the order the poster put them (POST /v1/uploads kind "image") */
  images: string[];
  /** who is hiring, for the head of the post */
  employer?: Pick<EmployerPublic, "id" | "name" | "logo" | "kind" | "verified">;
  /** the signed-in creator already sent an offer */
  applied?: boolean;
  dealType: DealType;
  /** a clip showing the kind of work wanted */
  referenceUrl?: string;
  creatorsWanted: number;
  /** how the brand will reuse the clip, e.g. "ยิงแอด 30 วัน"; empty = organic post only */
  usageRights: string;
  /** the brand sends the product to the creator */
  sendsProduct: boolean;
  goal?: CampaignGoal;
  smartBrief?: Record<string, unknown>;
  evergreen?: boolean;
  threeHooks?: boolean;
  sparkAdsDays?: number;
  editableHandoff?: boolean;
  agreementText?: string;
  /** paid to be shown first (7 days); always labelled */
  featured?: boolean;
  featuredUntil?: string;
  /** set when the post recruits for a campaign: everyone who applies joins its tracker */
  campaignId?: string;
  /** the campaign runs on a prepaid pack: every creator gets this much, and an offer cannot change it (GET /jobs/:id) */
  fixedPrice?: number;
  /** the Edity team took it down, whatever `status` says: only its owner still gets it, and nobody can be hired from it */
  removedAt?: string;
}

/** pictures one job post may carry */
export const JOB_IMAGES_MAX = 4;

/** POST /v1/ai-tools/job-from-text: an old post read into the fields of a job. What the text does not say is missing */
export interface JobTextDraft {
  title: string;
  body: string;
  category?: MarketCategory;
  platforms: Platform[];
  deliverables: string[];
  budgetMin?: number;
  budgetMax?: number;
  creatorsWanted?: number;
  followerMin?: number;
  /** YYYY-MM-DD */
  due?: string;
  dealType?: DealType;
  sendsProduct?: boolean;
}

export interface Proposal {
  id: string;
  jobId: string;
  creatorId: string;
  creator?: Pick<CreatorProfile, "id" | "handle" | "name" | "avatar" | "tagline" | "level" | "verified" | "platforms" | "rating" | "reviewCount" | "completedOrders">;
  /** may be empty: the creator's profile goes along with every offer */
  message: string;
  price: number;
  days: number;
  status: "sent" | "accepted" | "declined";
  createdAt: string;
}

/**
 * KOL order lifecycle (money is held by Edity from payment until completion):
 *   awaiting_payment → in_progress → draft_submitted ⇄ revision_requested
 *   draft_submitted → draft_approved → posted → completed
 *   in_progress|draft_submitted|revision_requested → disputed → completed | refunded
 *   awaiting_payment → cancelled
 */
export type OrderStatus =
  | "awaiting_payment"
  | "in_progress"
  | "draft_submitted"
  | "revision_requested"
  | "draft_approved"
  | "posted"
  | "completed"
  | "cancelled"
  | "disputed"
  | "refunded";

export type OrderAction =
  | "pay"
  | "submit_draft"
  | "request_revision"
  | "approve_draft"
  | "submit_post"
  | "confirm_post"
  | "cancel"
  | "dispute"
  | "set_tracking"
  | "confirm_received"
  | "submit_spark_code"
  | "handoff_project"
  | "accept_terms";

export type OrderParty = "buyer" | "creator" | "system";

export interface OrderEvent {
  at: string;
  status: OrderStatus;
  by: OrderParty;
  note?: string;
}

export interface OrderDelivery {
  at: string;
  kind: "draft" | "post";
  link: string;
  note: string;
}

export interface OrderMessage {
  id: string;
  at: string;
  from: OrderParty;
  text: string;
  /** the Edity team took it down: the other side does not get it any more, only whoever wrote it */
  removedAt?: string;
}

export interface Order {
  id: string;
  buyerId: string;
  buyerName: string;
  creatorId: string;
  creatorName: string;
  serviceId?: string;
  jobId?: string;
  proposalId?: string;
  title: string;
  packageName: string;
  deliverables: string[];
  /** agreed price the creator quoted */
  price: number;
  /** service fee added for the buyer */
  buyerFee: number;
  /** service fee deducted from the creator's payout */
  creatorFee: number;
  days: number;
  revisionsAllowed: number;
  revisionsUsed: number;
  status: OrderStatus;
  /** when the next automatic step happens if the buyer does nothing */
  autoAt?: string;
  events: OrderEvent[];
  deliveries: OrderDelivery[];
  messages: OrderMessage[];
  /** `removedAt`: the Edity team took it down, and only the buyer who wrote it still gets it */
  review?: { rating: number; text: string; at: string; removedAt?: string };
  /** contact details unlock once the order is paid (like Fastwork) */
  contactUnlocked: boolean;
  /** the creator brought this client to Edity (FEES.byocPct instead of the normal fees) */
  isByoc?: boolean;
  /** the buyer also gets the editable Edity project (+FEES.editableHandoffThb) */
  editableHandoff?: boolean;
  /** the project itself; only in GET /orders/:id, and for the buyer only once the draft is approved */
  editableProject?: Record<string, unknown>;
  /** a project is attached (also while the buyer cannot open it yet) */
  hasProject?: boolean;
  /** how long the brand may run the clip as an ad, days; 0 = no ad rights */
  sparkAdsDays?: number;
  /** TikTok Spark Ads authorization code submitted by creator */
  sparkCode?: string;
  /** linked Client Draft Review Portal token */
  reviewToken?: string;
  /** product shipment tracking number & carrier */
  trackingNo?: string;
  carrier?: string;
  productReceivedAt?: string;
  /** the buyer sends a product first: the deadline starts when the creator has it */
  sendsProduct?: boolean;
  /** when the first draft is due; set once the clock has started */
  dueAt?: string;
  /** the one-page agreement both sides accept before work starts */
  termsText?: string;
  buyerAgreedAt?: string;
  creatorAgreedAt?: string;
  /** the payment that holds this order's money; missing on sample orders */
  paymentId?: string;
  /** false = an ad-only clip: approving the draft finishes the work, no post link needed */
  needsPost?: boolean;
  /** number of the tax invoice Edity's accounts issued for it, once there is one */
  taxInvoiceNo?: string;
  campaignId?: string;
  /** one side blocked the other: `messages` is empty and nobody can write; the work itself goes on */
  chatClosed?: boolean;
  /** the block is the viewer's own: DELETE /v1/safety/blocks/:id opens the chat again */
  blockId?: string;
  /** not paid yet, and the service or job post it came from was taken down by the Edity team: it can only be cancelled */
  sourceRemoved?: boolean;
  createdAt: string;
}

/** ad rights a brand can ask for, days */
export const AD_RIGHTS_DAYS = [0, 30, 90, 365] as const;

/** finished orders before a creator gets a score */
export const SCORE_MIN_ORDERS = 3;

export type SoundKind = "music" | "sfx";

/** One file in the sound library. Every file is public domain (CC0); the row keeps where it came from. */
export interface Sound {
  id: string;
  kind: SoundKind;
  /** the name its author gave it */
  title: string;
  /** what the editor shows */
  label: string;
  category: string;
  tags: string[];
  /** seconds */
  duration: number;
  url: string;
  licence: string;
  author: string;
  sourceName: string;
  sourceUrl: string;
}

/**
 * Where a list goes on. Ask for the next page with `?cursor=<nextCursor>` and the same filters,
 * sort and `limit`. A list asked for without `limit` answers with as many rows as it always did.
 */
export interface PageInfo {
  /** null when there is nothing after this page */
  nextCursor: string | null;
  /** how many there are in all, on every page */
  total: number;
}

export interface Paged<T> extends PageInfo {
  items: T[];
}

/**
 * GET /v1/market/orders. `side=buyer|creator` keeps the orders this person pays for or works on;
 * `state` is waiting, moving or done as in `counts`, open (not completed, cancelled or refunded),
 * finished (completed or refunded) or drafting (a draft is expected). `sort=turn` puts what waits for this person first and what is over last, `sort=activity`
 * the latest message or step first with what is over last, anything else the newest order first.
 * `chats=1` is for a list of conversations: an order whose chat a block closed is left out of the
 * rows and of `counts`, except paid work that still goes on, which comes after everything else.
 * With `limit`, an order carries its newest 30 messages only.
 */
export interface OrdersPage extends Paged<Order> {
  counts: OrderCounts;
}

/** this person's orders, whatever `state` was asked for; the first three follow `side`, the last two do not */
export interface OrderCounts {
  /** the next step is theirs */
  waiting: number;
  /** running, and the next step is the other side's or Edity's */
  moving: number;
  /** completed, cancelled or refunded, with nothing left to hand over */
  done: number;
  buying: number;
  selling: number;
}

/** what the web app counts about visits (POST /v1/events). No IP or personal data is stored */
export type SiteEventKind = "view" | "editor_open" | "export" | "template_use";

export type AiProvider = "gemini" | "openai";

/** a credit pack: sold by hand until there is a payment provider */
export interface CreditPack {
  id: string;
  name: string;
  priceThb: number;
  /** all the credits the buyer gets, bonus included */
  credits: number;
  bonus: number;
}

export type PaymentKind = "credits" | "pro_plan" | "employer_pro" | "agency_plan" | "ugc_pack" | "style_pack" | "order" | "campaign" | "job_featured" | "profile_boost";

/**
 * How this server takes money (GET /v1/payments/catalog):
 *   auto    a slip is checked against the bank by the slip service, then applied at once
 *   manual  an admin checks the slip; the item is applied when they confirm
 *   test    nothing is charged (a developer's machine only, never on the live server)
 *   closed  no account to pay into is set up: checkout says so instead of showing a QR
 */
export type PaymentMode = "auto" | "manual" | "test" | "closed";

export type PaymentStatus = "pending" | "review" | "paid" | "rejected" | "expired" | "cancelled";

export interface PaymentOrder {
  id: string;
  kind: PaymentKind;
  itemId: string;
  label: string;
  amountThb: number;
  creditsGrant: number;
  status: PaymentStatus;
  provider: "promptpay_slip" | "manual" | "simulated";
  mode: PaymentMode;
  /** PromptPay QR text; empty when there is nothing to scan (test, closed, already paid) */
  qrPayload: string;
  /** the name the bank app should show before the buyer confirms */
  accountName: string;
  createdAt: string;
  /** the QR should not be paid after this */
  expiresAt?: string;
  paidAt?: string;
  /** why a slip was turned down */
  note?: string;
}

/** GET /v1/payments/catalog */
export interface PaymentCatalog {
  mode: PaymentMode;
  accountName: string;
  creditPacks: CreditPack[];
  proPlan: PlanInfo;
  employerPlans: EmployerPlanInfo[];
  ugcPacks: UgcPackDef[];
  addons: { kind: "job_featured" | "profile_boost"; name: string; priceThb: number; days: number }[];
  /** set only when the company behind Edity can issue a Thai tax invoice */
  taxInvoice: boolean;
}

/** money Edity owes someone: a finished order, a style pack sale or a template royalty */
export interface Payout {
  id: string;
  source: "order" | "style_pack" | "royalty";
  ref: string;
  label: string;
  grossThb: number;
  feeThb: number;
  netThb: number;
  /** withheld tax, filled in when it is paid */
  whtThb: number;
  status: "pending" | "paid" | "void";
  createdAt: string;
  paidAt?: string;
  transferRef?: string;
}

export interface ReferralSummary {
  code: string;
  link: string;
  bonusCredits: number;
  maxReferrals: number;
  rewardedCount: number;
  pendingCount: number;
  totalCreditsEarned: number;
}

export type ReviewAccessMode = "public" | "password" | "emails";

export type ReviewTag = "caption" | "pace" | "music" | "fda" | "visual" | "hook";

/** a link as its owner sees it */
export interface ReviewLink {
  id: string;
  token: string;
  videoId?: string;
  title: string;
  accessMode: ReviewAccessMode;
  allowedEmails: string[];
  expiresAt?: string;
  /** the order this draft was sent for */
  orderId?: string;
  /** 1 for the first draft, +1 each time a new version replaces it */
  round: number;
  approvedAt?: string;
  approvedBy?: string;
  changesRequestedAt?: string;
  /** viewers may download the clean file */
  released: boolean;
  /** viewers get a copy with the watermark burned in, never the real file */
  watermarked: boolean;
  hideBranding: boolean;
  createdAt: string;
  commentCount?: number;
  openCount?: number;
}

export interface ReviewComment {
  id: string;
  reviewId: string;
  timeSec: number;
  authorName: string;
  /** only the owner of the link sees it */
  authorEmail?: string;
  authorRole: "owner" | "client";
  /** which version of the draft it was written on */
  round: number;
  tag: string;
  text: string;
  resolved: boolean;
  createdAt: string;
}

/** GET /v1/reviews/:token. When `locked` is set nothing else about the draft is in the answer. */
export interface ReviewRoomData {
  locked?: "password" | "signin" | "forbidden" | "expired";
  ownerName: string;
  ownerHandle?: string;
  review?: ReviewLink;
  comments: ReviewComment[];
  /** owner: made the link · buyer: hired them for the linked order · guest: anyone else */
  role: "owner" | "buyer" | "guest";
  /** what the player loads: the watermarked copy for viewers, the real clip for the owner */
  streamUrl?: string;
  /** the clean file; only for the owner, or once it is released */
  downloadUrl?: string;
  order?: { id: string; title: string; status: OrderStatus; revisionsLeft: number };
}

export interface MediaKitConfig {
  theme: "clean" | "editorial" | "contrast" | "warm";
  accent: string;
  layout: "grid" | "spotlight";
  headline: string;
  showRateCard: boolean;
  showStats: boolean;
  showInquiry: boolean;
  featuredIds: string[];
}

export interface PublicMediaKit {
  creator: CreatorCard & Pick<CreatorProfile, "bio" | "portfolio" | "mediaKit" | "onTimePct">;
  services: ServiceCard[];
  /** average views, and what it was worked out from; 0 = not shown */
  avgViewsComputed: number;
  avgViewsFrom: "posts" | "platforms" | "none";
  postsCounted: number;
  totalFollowers: number;
  topClips: PortfolioItem[];
  hideBranding: boolean;
}

export interface MediaInquiry {
  id: string;
  creatorId: string;
  brandName: string;
  contact: string;
  budget: number;
  message: string;
  status: "new" | "replied" | "converted";
  plannerItemId?: string;
  createdAt: string;
}

export interface BrandViewRadar {
  isPro: boolean;
  views7d: number;
  views30d: number;
  rateCardClicks30d: number;
  clipClicks30d: number;
  inquiries30d: number;
  recentEvents?: { id: string; at: string; action: string; company: string; category: string; targetId?: string }[];
  topTargets?: { targetId: string; label: string; clicks: number }[];
  /** what waits for an answer first; the first page of GET /v1/mediakit/hub/inquiries */
  inquiries: MediaInquiry[];
  inquiriesPage: PageInfo;
  /** how many wait for an answer */
  inquiriesNew: number;
}

export interface CreatorTaxInfo {
  fullName: string;
  taxId: string;
  address: string;
  promptPayId: string;
  bankName: string;
  bankAccount: string;
}

export interface FinanceSummary {
  year: number;
  /** years that have at least one item, newest first */
  years: number[];
  isPro: boolean;
  grossThb: number;
  whtThb: number;
  netThb: number;
  pendingThb: number;
  paidCount: number;
  pendingCount: number;
  /** the year's items that carry money, newest first */
  items: PlannerItem[];
  /** posted 15-29 days ago and still not paid */
  overdue15: PlannerItem[];
  /** 30 days or more */
  overdue30: PlannerItem[];
  /** Pro only (empty on the free plan) */
  byMonth: { month: string; gross: number; wht: number; net: number }[];
  byBrand: { brand: string; deals: number; total: number; paid: number; waiting: number; lastAt: string; avgPayDays?: number }[];
  taxInfo: CreatorTaxInfo;
  /** what Edity owes now and what it paid in `year`, newest first; the first page of GET /v1/hub/finance/payouts?year= */
  payouts: Payout[];
  payoutsPage: PageInfo;
  /** what Edity paid into the account in `year`, after tax */
  fromEdityThb: number;
}

export type EmployerPlanId = "free" | "pro" | "agency";

export interface EmployerPlanInfo {
  id: EmployerPlanId;
  name: string;
  priceThb: number;
  buyerFeePct: number;
  aiMatchesPerMonth: number;
  maxCreatorsPerCampaign: number;
  features: string[];
}

export type CampaignGoal = "organic" | "ugc_ads" | "affiliate" | "barter";

export type CampaignMemberStatus = "invited" | "declined" | "applied" | "selected" | "shipped" | "draft_submitted" | "approved" | "posted" | "completed";

export interface Campaign {
  id: string;
  employerUserId: string;
  title: string;
  goal: CampaignGoal;
  productName: string;
  category: MarketCategory;
  platforms: Platform[];
  brief: Record<string, unknown>;
  budgetPerCreator: number;
  creatorsWanted: number;
  evergreen: boolean;
  threeHooks: boolean;
  sparkAdsDays: number;
  editableHandoff: boolean;
  sendsProduct: boolean;
  agreementText: string;
  status: "open" | "active" | "completed";
  /** which of the employer's brands this is for (agencies run several) */
  brandName: string;
  /** days to the first draft */
  days: number;
  /** the public job post creators apply through */
  jobId?: string;
  /** that post takes applications right now (GET /v1/employer/campaigns/:id only) */
  jobOpen?: boolean;
  /** the Edity team took that post down: nobody new can be invited or hired (GET /v1/employer/campaigns/:id only) */
  jobRemoved?: boolean;
  /** hires are paid from this prepaid pack */
  packOrderId?: string;
  memberCount?: number;
  hiredCount?: number;
  createdAt: string;
}

export interface CampaignMember {
  id: string;
  campaignId: string;
  creatorId: string;
  creator?: CreatorCard;
  /** before hiring: the invitation; after: follows the order */
  status: CampaignMemberStatus;
  /** what the creator asked for; missing = the campaign's budget */
  price?: number;
  /** the creator's message when they applied */
  message: string;
  orderId?: string;
  order?: { id: string; status: OrderStatus; price: number; trackingNo: string; carrier: string; sparkCode: string; reviewToken?: string; postUrl: string; dueAt?: string; /** not paid yet and cannot be: one side blocked the other, or the post was taken down (Order.chatClosed, Order.sourceRemoved) */ stuck?: boolean };
  note: string;
  createdAt: string;
  updatedAt: string;
}

/** GET /v1/hub/invites: a campaign that wants this creator */
export interface CampaignInvite {
  id: string;
  status: CampaignMemberStatus;
  note: string;
  createdAt: string;
  orderId?: string;
  /** what this creator asked for when they said yes */
  price?: number;
  /** paid from a pack: the price is set and cannot be negotiated */
  fixedPrice: boolean;
  campaign: Pick<
    Campaign,
    "id" | "title" | "goal" | "productName" | "category" | "platforms" | "budgetPerCreator" | "threeHooks" | "evergreen" | "sparkAdsDays" | "editableHandoff" | "sendsProduct" | "agreementText" | "brandName" | "days" | "brief"
  > & {
    /** the brief in plain lines */
    details: string;
  };
}

/** a deal a creator made outside Edity and wants to close here (BYOC); the client opens /deal/<token> */
export interface DealInvite {
  id: string;
  token: string;
  title: string;
  clientName: string;
  price: number;
  days: number;
  revisions: number;
  deliverables: string[];
  note: string;
  sparkAdsDays: number;
  editableHandoff: boolean;
  sendsProduct: boolean;
  termsText: string;
  status: "open" | "accepted" | "cancelled";
  orderId?: string;
  expiresAt: string;
  createdAt: string;
  creator?: CreatorCard;
}

export type UgcPackId = "starter5" | "growth10";

export interface UgcPackDef {
  id: UgcPackId;
  name: string;
  clips: number;
  priceThb: number;
  perClipThb: number;
  /** what the creator is offered per clip */
  creatorThb: number;
  adDays: number;
  editableHandoff: boolean;
  includes: string[];
}

export interface UgcPackOrder {
  id: string;
  employerUserId: string;
  packId: UgcPackId;
  clipsTotal: number;
  clipsUsed: number;
  priceThb: number;
  status: "active" | "completed";
  campaignId?: string;
  createdAt: string;
}

export interface StylePack {
  id: string;
  authorId: string;
  authorName: string;
  authorHandle: string;
  title: string;
  description: string;
  category: string;
  /** 0 = free, else STYLE_PACK_PRICE */
  price: number;
  /** only for people who have the pack */
  dna?: StyleDNA;
  /** one line about the style, for the feed */
  summary?: string;
  sampleBefore?: string;
  sampleAfter?: string;
  sales: number;
  status: "draft" | "published";
  createdAt: string;
  owned?: boolean;
  /** the Edity team took it down: its author and whoever has it already still get it */
  removedAt?: string;
}

export const STYLE_PACK_PRICE = { min: 99, max: 299 };

/** credits for the two flat-priced helpers of the video library */
export const TOOL_CREDITS = { hooks: 8, lemon8: 5 };

/** one opening the AI picked from the clip's own lines; times are seconds on the finished clip */
export interface HookPick {
  label: string;
  /** why this moment stops the scroll */
  reason: string;
  from: number;
  to: number;
  /** words for the first seconds, on screen */
  headline: string;
}

/** POST /v1/ai-tools/hooks */
export interface HookPicks {
  picks: HookPick[];
}

/** POST /v1/ai-tools/lemon8: words for the 3:4 version */
export interface Lemon8Copy {
  coverTitle: string;
  caption: string;
  tags: string[];
}

export interface SmartBriefDraft {
  title: string;
  body: string;
  deliverables: string[];
  recommendedBudgetMin: number;
  recommendedBudgetMax: number;
  complianceWarnings: string[];
  hookSuggestions: string[];
  agreementText: string;
}

/** POST /v1/hub/videos */
export interface SavedVideo {
  video: CreatorVideo;
  /** Legacy video-only response. A new oversized project fails before inserting the row. */
  projectSaved?: false;
}

/* ---------------- phone apps ---------------- */

/** GET /v1/app/config?platform=ios&version=1.2.0: what the owner changes without a release */
export interface AppSettings {
  /** "offer" = a newer version is out, "required" = this one no longer works with the server */
  update: "none" | "offer" | "required";
  /** empty until the app is in the store */
  storeUrl: string;
  /** shown as a notice when not empty */
  message: string;
  webOrigin: string;
  /** host of /api/auth */
  authOrigin: string;
  supportUrl: string;
  /** Google OAuth client ids; one that is missing hides that platform's button */
  google: { webClientId?: string; iosClientId?: string; androidClientId?: string };
  features: {
    /** anything can be paid for at all */
    payments: boolean;
    /** what the stores count as digital goods: credits, Pro, paid templates, style packs, boosts. Paying a creator is not */
    digitalSales: boolean;
    apple: boolean;
    push: boolean;
    styles: boolean;
  };
  uploads: UploadStatus;
}
/** GET /v1/uploads/status */
export interface UploadStatus {
  ready: boolean;
  access: "private" | "public" | null;
  prefix: string;
  maxBytes: number;
}

/** GET /v1/app/catalog: words and presets, so new ones reach the apps without a release */
export interface AppCatalog {
  /** also the ETag: send it back as If-None-Match and an unchanged catalog answers 304 */
  version: string;
  /** value → Thai word, by the name of the list */
  labels: Record<string, Record<string, string>>;
  fees: Record<string, number>;
  editor: {
    aspects: Record<AspectRatio, { w: number; h: number; label: string }>;
    animations: Record<string, string>;
    transitions: Record<string, string>;
    motions: Record<string, string>;
    frames: Record<string, string>;
    effects: Record<string, string>;
    /** font key → family name on Google Fonts */
    fonts: Record<string, string>;
    filterPresets: Record<string, AppFilterPreset>;
    textPresets: Record<string, AppTextPreset>;
    /** retired preset id → the one that replaced it */
    legacyPresets: Record<string, string>;
  };
  /** file addresses are absolute here */
  library: { music: LibrarySound[]; sfx: LibrarySound[] };
}
export interface AppFilterPreset {
  label: string;
  desc: string;
  values: Omit<FilterSettings, "preset">;
}
export interface AppTextPreset {
  label: string;
  role: "title" | "caption" | "cta" | "price" | "label";
  desc: string;
  style: TextStyle;
}
export interface LibrarySound {
  id: string;
  kind: "sfx" | "music";
  label: string;
  url: string;
  duration: number;
  /** what it sounds like and when to use it */
  use: string;
  tags: string[];
  /** music only */
  bpm?: number;
  energy?: "low" | "mid" | "high";
}

/* ---------------- report and block (/v1/safety/*) ---------------- */

/** what can be reported; a message also needs the order its chat belongs to */
export const REPORT_TARGETS = {
  user: "ผู้ใช้",
  message: "ข้อความในแชต",
  job: "ประกาศงาน",
  service: "บริการ",
  review: "รีวิว",
} as const;
export type ReportTarget = keyof typeof REPORT_TARGETS;

export const REPORT_REASONS = {
  scam: "หลอกลวง หรือชวนโอนเงินนอก Edity",
  harassment: "คุกคาม ดูหมิ่น หรือข่มขู่",
  sexual: "เนื้อหาทางเพศ",
  danger: "รุนแรง อันตราย หรือผิดกฎหมาย",
  fake: "แอบอ้าง หรือให้ข้อมูลเท็จ",
  copyright: "ใช้ผลงานคนอื่นโดยไม่ได้รับอนุญาต",
  spam: "สแปม หรือโพสต์ซ้ำ ๆ",
  other: "เรื่องอื่น",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export const REPORT_OUTCOMES = {
  action_taken: "ผิดกฎ จัดการแล้ว",
  no_action: "ไม่พบว่าผิดกฎ",
} as const;
export type ReportOutcome = keyof typeof REPORT_OUTCOMES;

/** what the Edity team can take down: everything that can be reported, but a person */
export type RemovableTarget = Exclude<ReportTarget, "user">;

/** what the owner reads beside something the Edity team took down. Nobody else gets it any more */
export const REMOVED_NOTES = {
  message: "ทีม Edity นำข้อความนี้ออกแล้ว มีแค่คุณที่ยังเห็น",
  job: "ทีม Edity นำประกาศนี้ออกแล้ว มีแค่คุณที่ยังเห็น และจ้างจากประกาศนี้ไม่ได้ งานที่จ่ายเงินแล้วทำต่อได้ตามเดิม",
  service: "ทีม Edity นำบริการนี้ออกแล้ว มีแค่คุณที่ยังเห็น แก้ไขหรือเปิดขายไม่ได้ งานที่จ่ายเงินแล้วทำต่อได้ตามเดิม",
  review: "ทีม Edity นำรีวิวนี้ออกแล้ว มีแค่คุณที่ยังเห็น",
} as const;

/** the longest note with a report, and with an admin's decision */
export const REPORT_NOTE_MAX = 1000;

/** POST /v1/safety/reports. Reporting the same thing again while the first report is open updates it */
export interface ReportRequest {
  target: ReportTarget;
  /** user: the id of a creator profile or an account (Order.creatorId, Order.buyerId, JobPost.ownerId). message: OrderMessage.id */
  id: string;
  /** with target "message" */
  orderId?: string;
  reason: ReportReason;
  note?: string;
  /** also block the person behind it */
  block?: boolean;
}

export interface ReportAnswer {
  ok: true;
  /** the person behind it is blocked now; false when that was not asked for, or there is no account to block (sample profiles) */
  blocked: boolean;
}

/** GET /v1/safety/blocks, newest first */
export interface BlockedPerson {
  /** of the block, for DELETE /v1/safety/blocks/:id */
  id: string;
  name: string;
  avatar?: string;
  /** their creator profile's handle, when it is public */
  handle?: string;
  at: string;
}

/** GET /v1/me/waiting: what needs an answer from this person */
export interface WaitingCounts {
  /** orders to work on as a creator */
  hub: number;
  /** as an employer: the two below together */
  employer: number;
  /** orders to pay, or a draft or post to check */
  employerOrders: number;
  /** offers on open jobs with no answer yet */
  employerOffers: number;
  /** open invites from employers */
  invites: number;
  /** new messages from the media kit */
  inquiries: number;
  /** what the Edity team told them and they have not read: GET /v1/me/notices */
  notices: number;
}

/* ---------------- projects kept in the account (/v1/projects) ---------------- */

/**
 * An editor project as the account keeps it. Its timeline is kept for every project; its own footage
 * only when `keepFiles` is on. One device writes over another only when it had the latest version.
 */
export interface CloudProject {
  /** the project's own id */
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  /** seconds */
  duration: number;
  /** a small picture (data URL) for lists */
  thumb?: string;
  /** goes up by one with every save */
  version: number;
  /** the device that saved it last, e.g. "iPhone" */
  device: string;
  /** the save that made this version: a device that never heard back finds its own save here, and it is no conflict */
  saveId: string;
  keepFiles: boolean;
  /** the user's own files it uses, and how many of them are kept here */
  files: number;
  filesKept: number;
  createdAt: string;
  updatedAt: string;
}

/** GET /v1/projects, newest change first */
export interface CloudProjects extends Paged<CloudProject> {
  /** how many the plan keeps */
  max: number;
}

/** one file of the account, by the id its asset has in the project. The same file serves every project that uses it */
export interface ProjectFile {
  assetId: string;
  name: string;
  contentType: string;
  bytes: number;
  /** opens for 12 to 24 hours, reads by Range */
  url: string;
}

/** GET /v1/projects/:id?have=<version> */
export interface CloudProjectDetail {
  project: CloudProject;
  /** as it was saved: uploads have no `url`, no thumbnail and no AI upload in it. Left out when `have` is the version it is at */
  data?: Project;
  files: ProjectFile[];
}

/** PUT /v1/projects/:id */
export interface SaveProjectRequest {
  /** 0 for one that was never saved here, otherwise the version this device had */
  baseVersion: number;
  data: Project;
  device: string;
  thumb?: string;
  keepFiles?: boolean;
  /** made new for every save: sending the same save again changes nothing */
  saveId: string;
}

/**
 * The answer to a save. 409 with code "conflict" = another device saved a newer version (keep this one as a copy with an id
 * of its own); 404 with code "deleted" = it was deleted on another device; 402 with code "plan" = no room for another project.
 */
export interface SavedProject {
  project: CloudProject;
  /** asset ids whose files are not kept here yet; empty when `keepFiles` is off */
  missing: string[];
}

/** POST /v1/projects/files, after the upload (POST /v1/uploads kind "project") */
export interface KeepFileRequest {
  assetId: string;
  /** the address the upload answered with */
  url: string;
  name?: string;
}

/* ---------------- channel statistics (/v1/hub/channel) ---------------- */

/** the numbers of one day; what was not given is missing */
export interface ChannelDay {
  /** YYYY-MM-DD, Thai time */
  day: string;
  followers?: number;
  /** likes of all clips together */
  likes?: number;
  videos?: number;
  /** manual: typed in by the creator. tiktok: read from TikTok with their permission */
  source: "manual" | "tiktok";
}

export interface ChannelClip {
  id: string;
  title: string;
  url: string;
  thumb?: string;
  /** when it was posted */
  postedAt?: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  /** likes, comments and shares of every 100 views; missing without views */
  engagementPct?: number;
  source: "manual" | "tiktok";
}

/** GET /v1/hub/channel: only its owner ever gets it. Nothing in it is used to rank or match creators */
export interface ChannelStats {
  /** none: nothing given yet. manual: the creator types the numbers. tiktok: connected */
  source: "none" | "manual" | "tiktok";
  /** this server has the keys to connect a TikTok account */
  canConnect: boolean;
  /** without the @ */
  handle?: string;
  url?: string;
  /** the newest numbers, whichever day they are from */
  latest?: ChannelDay;
  /** one row for each day that has numbers, oldest first, a year at most */
  days: ChannelDay[];
  /** newest first, 50 at most */
  clips: ChannelClip[];
  /** of the clips above */
  avgViews?: number;
  engagementPct?: number;
  /** when TikTok was last read */
  syncedAt?: string;
  /** TikTok no longer answers for this account: connect it again */
  expired?: boolean;
  /** what the creator profile says about TikTok, to start the form with */
  profile?: { url?: string; followers?: number };
}

/** POST /v1/hub/channel/connect { client: "web" | "app" }: the TikTok page that asks for permission. It comes back to the web app with ?code= and ?state=, and whoever asked sends both to POST /v1/hub/channel/connected */
export interface ChannelConnect {
  url: string;
}

/** PUT /v1/hub/channel: today's numbers, typed in. A missing field keeps what today already has */
export interface ChannelInput {
  /** a profile link or a handle */
  account?: string;
  followers?: number;
  likes?: number;
  videos?: number;
}

/** PUT /v1/hub/channel/clips: adds a clip by its link, or changes the numbers of one that is there */
export interface ChannelClipInput {
  url: string;
  title?: string;
  /** YYYY-MM-DD */
  postedAt?: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

/** POST /v1/uploads {kind | orderId, name, contentType, size?}: one request that stores the file. Send it as it is, with the file as the body */
export interface UploadTarget {
  method: string;
  url: string;
  headers: Record<string, string>;
}

/* POST /v1/edit/*: the steps between the AI stages, run on the server for the apps */

export interface TimeSpan {
  start: number;
  end: number;
}
export interface SpokenLine {
  from: number;
  to: number;
  text: string;
}

/** /understanding */
export interface EditUnderstandingRequest {
  assets: {
    assetId: string;
    assetName: string;
    duration: number;
    /** quiet stretches the app measured */
    signalSilences: TimeSpan[];
    /** one per analysed window; null = that window failed */
    parts: { win: TimeSpan; analysis: ChunkAnalysis | null }[];
  }[];
  /** the products as the user corrected them, `key` unchanged */
  productFixes?: ConfirmProduct[];
}
export interface EditUnderstandingAnswer {
  understanding: VideoUnderstanding;
  products: ConfirmProduct[];
}

/** a picture the user gave Edity to place, with what /v1/ai/pictures read from it */
export interface EditPicture {
  id: string;
  name: string;
  userPrompt?: string;
  info?: PictureInfo;
}
/** an extra clip the user gave Edity to place, with what /v1/ai/overlays read from it */
export interface EditOverlay {
  id: string;
  name: string;
  duration: number;
  userPrompt?: string;
  info?: OverlayClipInfo;
}

/** /check */
export interface EditCheckRequest {
  project: Project;
  script: EditScript;
  understanding: VideoUnderstanding | null;
  brief?: CreativeBrief;
  preferences?: UserPreferences;
  pictures?: EditPicture[];
  overlays?: EditOverlay[];
  tier?: "pro" | "balanced";
}
export interface EditCheckAnswer {
  /** the plan without what the editor cannot run */
  script: EditScript;
  /** what was taken out */
  errors: string[];
  /** everything a reviewer should look at, `errors` included */
  findings: string[];
  /** for the user, when the review is skipped */
  warnings: string[];
  /** whether to send the plan to /v1/ai/review */
  review: boolean;
}

/** /compile */
export interface EditCompileRequest {
  project: Project;
  /** main clips in order, used when the main track is empty */
  assetIds?: string[];
  script: EditScript;
  understanding: VideoUnderstanding | null;
  brief: CreativeBrief;
  style?: StyleDNA | null;
  /** the user's own words, answers they typed included */
  prompt?: string;
  /** `holdCards` of the cut before this one */
  holdCards?: boolean;
  pictures?: EditPicture[];
  overlays?: EditOverlay[];
}
export interface EditCompileAnswer {
  project: Project;
  /** what was really compiled */
  script: EditScript;
  stats: CompileStats;
  errors: string[];
  warnings: string[];
  /** the product name stays up the whole clip: send it with the next cut */
  holdCards: boolean;
}

/** /timeline: what /v1/ai/revise is shown */
export interface EditTimelineAnswer {
  timeline: unknown;
}
/** /apply */
export interface EditApplyRequest {
  project: Project;
  patches: RevisePatch[];
}
export interface EditApplyAnswer {
  project: Project;
  /** 0 = nothing matched */
  applied: number;
  warnings: string[];
}
/** /context: what /v1/ai/refine, assess and plan are told about the project */
export interface EditContextAnswer {
  context: unknown;
}
/** /local: a cut without the AI */
export interface EditLocalAnswer {
  brief: CreativeBrief;
  script: EditScript;
}

/** /template */
export interface EditTemplateAnswer {
  project: Project;
  slots: EmptySlot[];
}
/** an empty place in a template */
export interface EmptySlot {
  clipId: string;
  index: number;
  label: string;
  hint: string;
  duration: number;
}
/** /template/fill */
export interface EditFillRequest {
  project: Project;
  fills: { clipId: string; asset: MediaAsset }[];
}
/** /template/fill and /lemon8 */
export interface EditProjectAnswer {
  project: Project;
}

/** /openings */
export interface EditOpeningsRequest {
  clip: MediaAsset;
  /** the editable project of the clip, for picks that only change the words */
  project?: Project;
  /** `to` ≤ `from`: no line of the clip is moved to the front */
  picks: { headline: string; from: number; to: number; name: string }[];
}
export interface EditProjectsAnswer {
  projects: Project[];
}
/** /takes: openings filmed in one file, each put before the body of a finished clip */
export interface EditTakesRequest {
  take: MediaAsset;
  /** where the takes are in the file; left out = three takes, split at the longest pauses in `silences` */
  ranges?: { from: number; to: number }[];
  silences?: TimeSpan[];
  /** what is said in `take`, for captions */
  lines?: SpokenLine[];
  headlines?: string[];
  body: MediaAsset;
  bodyFrom: number;
  name: string;
}
export interface EditTakesAnswer {
  ranges: { from: number; to: number }[];
  projects: Project[];
}
```

### B.2 `src/shared/ai/contracts.ts` (model schemas left out)

```ts
export type AITier = "pro" | "balanced";

export const DEFAULT_AI_TIER: AITier = "pro";

export type StylePreset = "kol-review" | "beauty-glam" | "teen-fast" | "tiktok-shop" | "honest-review" | "lemon8-minimal" | "custom";

export interface CreativeBrief {
  refinedPrompt: string;
  contentType: "product-review" | "tiktok-shop" | "tutorial" | "vlog" | "unboxing" | "before-after" | "talking-head" | "other";
  product: { name: string; category: string; keyBenefits: string[]; price: string; promo: string };
  audience: string;
  platform: "tiktok" | "lemon8" | "reels" | "shorts" | "facebook" | "shopee";
  aspectRatio: "9:16" | "3:4" | "1:1" | "4:5" | "16:9";
  tone: string;
  stylePreset: StylePreset;
  pacing: {
    targetDurationSec: number; // 0 = keep natural length
    cutAggressiveness: "low" | "medium" | "high";
    minSilenceToCutSec: number;
    removeFillers: boolean;
    retakes: "keep-last" | "keep-best" | "keep-all";
  };
  hook: { strategy: string; titleIdeas: string[] };
  captions: { enabled: boolean; mode: "selective-focus" | "full-punchy" | "full-clean" | "none"; preset: string; highlightKeywords: string[]; maxCharsPerLine: number };
  overlays: { titlePreset: string; productHeaderPreset: string; showPrice: boolean; cta: string };
  audio: { music: string; musicVolume: number; sfxDensity: "none" | "low" | "medium" | "high" };
  visual: { filterPreset: string; zoomFrequency: "none" | "low" | "medium" | "high"; transitions: "none" | "subtle" | "energetic" };
  compliance: { disclosure: boolean; riskyClaimsToAvoid: string[] };
  assumptions: string[];
}

export interface TimedText {
  start: number;
  end: number;
  text: string;
}

export interface ChunkProduct {
  start: number;
  end: number;
  index: number;
  brand: string;
  name: string;
  notes: string[];
  verdict: string;
  note: string;
}

export interface ExistingTextRegion {
  start: number;
  end: number;
  text: string;
  region: "top" | "middle" | "bottom";
}

export interface ChunkAnalysis {
  summary: string;
  /** true when the raw footage already has background music playing under the speech */
  hasExistingMusic?: boolean;
  transcript: TimedText[];
  products: ChunkProduct[];
  existingText: ExistingTextRegion[];
  scenes: {
    start: number;
    end: number;
    description: string;
    shot: "talking-head" | "product-closeup" | "demo" | "b-roll" | "screen" | "other";
    productVisible: boolean;
    faceRegion: "top" | "middle" | "bottom" | "none";
    /**
     * left and right edge of what has to stay on screen (face + the thing being held up), 0–1000 from the
     * left of the picture. 0 and 0 = nothing in particular. Missing on analyses made before this was asked.
     */
    keepLeft?: number;
    keepRight?: number;
  }[];
  silenceReview: { start: number; end: number; verdict: "cut" | "keep" | "shorten"; reason: string }[];
  fillers: TimedText[];
  retakes: { start: number; end: number; reason: string }[];
  highlights: { start: number; end: number; why: string; score: number; hook: boolean }[];
  claims: { start: number; end: number; text: string; risk: "low" | "medium" | "high"; note: string }[];
}

export interface AssetUnderstanding extends ChunkAnalysis {
  assetId: string;
  assetName: string;
  duration: number;
  chunks: { start: number; end: number; ok: boolean }[];
  /** deterministic signal pass */
  signalSilences: { start: number; end: number }[];
}

export type VideoUnderstanding = AssetUnderstanding[];

export type OpTool = "text" | "captions" | "sfx" | "music" | "zoom" | "sticker" | "effect" | "image" | "overlay";

export type ImageProvider = "gemini" | "openai";

export type ImageLook = "photo-cutout" | "realistic" | "cartoon" | "painting" | "3d" | "flat-icon";

export const IMAGE_FRAMES = ["none", "rounded", "outline", "shadow", "torn", "circle", "polaroid"] as const;

export const LOOP_MOTIONS = ["none", "float", "sway", "pulse", "heartbeat", "wiggle", "jitter", "spin"] as const;

export const IMAGE_SUBJECTS = ["product", "ingredient", "object", "food", "place", "person", "icon", "scene"] as const;

/** where illustrations come from: the free library, or drawn by one of the AI providers */
export type ImageSource = "library" | ImageProvider;

export type ImageStudioStyle = "editorial-photo" | "mood-scene" | "product-cutout" | "cute-sticker" | "3d-clean" | "watercolor";

export type ImageStudioAspect = "1:1" | "3:4" | "9:16" | "4:3";

/** looks the free library can actually serve (it has photos and drawings, not 3D or watercolour on demand) */
export const LIBRARY_LOOKS: ImageLook[] = ["realistic", "cartoon"];

export interface IllustrationPrefs {
  use: boolean;
  look: ImageLook;
  frame: "none" | "rounded" | "outline" | "shadow" | "torn" | "circle" | "polaroid";
  /** how often: few = 1-3 per clip, some = when a new thing is named, many = most talking points */
  density: "few" | "some" | "many";
  /** kinds of things to illustrate, e.g. ingredient, product */
  subjects: string[];
}

/** pictures a creator may hand over with one clip */
export const MAX_USER_PICTURES = 6;

export type PictureKind = "product" | "screenshot" | "chart" | "promo" | "person" | "before-after" | "logo" | "scenery" | "food" | "document" | "other";

export type PictureLayout = "full" | "center" | "packshot" | "pip" | "side" | "sticker";

/** what Edity read from one picture (kept on the asset, so planning again reads nothing again) */
export interface PictureInfo {
  /** one line a creator can read: what this picture is */
  description: string;
  /** what is in it, concretely */
  shows: string;
  /** words readable in the picture, "" when there are none */
  text: string;
  kind: PictureKind;
  /** from the pixel size, not from the model */
  orientation: "portrait" | "landscape" | "square";
  /** still clear at a fifth of the screen width (one plain subject, no small print) */
  readsSmall: boolean;
  /** where the subject is inside the picture, 0-100 from the left / from the top (crops keep it in view) */
  focusX: number;
  focusY: number;
  /** optional placement/usage instruction typed by the user on upload (highest priority!) */
  userPrompt?: string;
}

/** one picture as the planner sees it */
export interface UserPicture extends PictureInfo {
  id: string;
  name: string;
  width: number;
  height: number;
}

export const MAX_USER_OVERLAYS = 4;

export type OverlayLayout = "pip" | "cutaway" | "split";

/** what Edity read from one secondary overlay video clip (kept on the asset across re-plans) */
export interface OverlayClipInfo {
  /** one line a creator can read: what this clip shows (< 60 chars, no emoji) */
  description: string;
  /** concrete action/scenes visible in the clip (1-2 sentences) */
  shows: string;
  /** best highlight start inside the overlay clip (seconds) */
  bestStart: number;
  /** best highlight end inside the overlay clip (seconds) */
  bestEnd: number;
  orientation: "portrait" | "landscape" | "square";
  suggestedPlacement: OverlayLayout;
  /** short Thai cue of when it could fit */
  suggestedMoment: string;
  /** optional placement/usage instruction typed by the user on upload (highest priority!) */
  userPrompt?: string;
}

/** one secondary video clip as the planner & clarify stages see it */
export interface UserOverlay extends OverlayClipInfo {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
}

export interface PlanOp {
  tool: OpTool;
  why: string;
  timeRef: "source" | "timeline" | "end";
  assetId: string;
  start: number;
  end: number;
  text?: string;
  preset?: string;
  position?: "top" | "upper" | "center" | "lower" | "bottom" | "custom";
  x?: number;
  y?: number;
  rotation?: number;
  font?: string;
  size?: number;
  color?: string;
  background?: string;
  highlights?: string[];
  animationIn?: string;
  animationOut?: string;
  captionLines?: TimedText[];
  maxCharsPerLine?: number;
  soundId?: string;
  volume?: number;
  duck?: boolean;
  scale?: number;
  focusX?: number;
  focusY?: number;
  emoji?: string;
  effect?: string;
  intensity?: number;
  /** text / sticker / image: movement that keeps going while it is on screen */
  motion?: string;
  /** text: a thin line under the last line */
  underline?: boolean;
  /** text: bend a single line along an arc, degrees (+ arches up) */
  arc?: number;
  // ---- image tool ----
  /** short English search terms for a free-to-use photo, e.g. "raspberry fruit isolated" */
  imageQuery?: string;
  /** English description to draw when AI pictures are allowed */
  imagePrompt?: string;
  imageSubject?: string;
  imageLook?: string;
  frame?: string;
  /** filled by the client after it found or made the picture (not by the model) */
  imageAssetId?: string;
  // ---- the user's own picture ----
  /** id from userPictures: place that picture (no imageQuery / imagePrompt needed) */
  pictureId?: string;
  /** how it sits in the frame (PICTURE_LAYOUTS) */
  layout?: string;
  // ---- secondary overlay video clip (B-roll / PiP) ----
  /** id from userOverlays: place that video clip on an overlay track */
  overlayId?: string;
  /** pip = in-frame layer, cutaway = full-screen B-roll over speaker voice, split = upper split screen */
  overlayMode?: OverlayLayout;
  /** source in-point inside the overlay video clip (seconds) */
  clipFrom?: number;
  /** source out-point inside the overlay video clip (seconds) */
  clipTo?: number;
  /** mute the overlay clip audio so the main speaker's voice stays clear (default true) */
  muteOverlay?: boolean;
}

export interface PlanSegment {
  assetId: string;
  from: number;
  to: number;
  speed: number;
  transition: string;
  why: string;
}

export interface EditScript {
  version: 1;
  summary: string;
  aspectRatio: CreativeBrief["aspectRatio"];
  filterPreset: string;
  sourceVolume: number;
  segments: PlanSegment[];
  ops: PlanOp[];
  review?: { issues: string[]; fixes: string[]; warnings: string[] };
  /** the user's pictures the plan leaves out, each with a reason the creator will read */
  skippedPictures?: { pictureId: string; reason: string }[];
  /** secondary overlay video clips the plan leaves out, each with a reason */
  skippedOverlays?: { overlayId: string; reason: string }[];
}

export interface PlannerAssessment {
  videoInsightSummary: string;
  needs: {
    topic: string;
    reason: string;
    plannerQuestionGoal: string;
    suggestedDefault: string;
  }[];
}

export type ClarifyInputType = "choice" | "slider" | "toggle" | "multi";

export interface ClarifyOption {
  id: string;
  label: string;
  desc: string;
  recommended: boolean;
  /** a small picture of what this option looks like */
  preview?: string;
  /** pictures per answer of another question (see ClarifyQuestion.previewFrom) */
  previews?: Record<string, string>;
  /** only offered while this holds */
  showWhen?: ClarifyCondition;
}

/** shows a question or an option only while another question's answer is (not) one of these */
export interface ClarifyCondition {
  question: string;
  in?: string[];
  notIn?: string[];
}

export interface ClarifySliderZone {
  min: number;
  max: number;
  label: string;
  desc: string;
  recommended: boolean;
}

export interface ClarifySliderConfig {
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  zones: ClarifySliderZone[];
}

export interface ClarifyQuestion {
  id: string;
  topic: string;
  question: string;
  hint: string;
  inputType: ClarifyInputType;
  /** Used for inputType "choice" | "toggle" | "multi" */
  options?: ClarifyOption[];
  /** Used for inputType "slider" */
  slider?: ClarifySliderConfig;
  /** only asked while this holds (e.g. how often, only when pictures are wanted at all) */
  showWhen?: ClarifyCondition;
  /** option pictures follow this question's answer (option.previews[answer]) */
  previewFrom?: string;
}

export interface ClarifyPayload {
  intro: string;
  questions: ClarifyQuestion[];
}

export type ClarifyAnswers = Record<string, string[] | number>;

export interface UserPreferences {
  summaryForUser: string;
  summaryForPlanner: string;
  captionMode: "selective-focus" | "full-punchy" | "full-clean" | "none";
  /** Thai KOL visual text archetype chosen by user */
  textArchetype?: "kol-pro" | "editorial-clean" | "running-list" | "full-captions" | "none";
  /** text animation energy: minimal-clean, balanced-kol, or lively-kinetic */
  textEnergy?: "minimal-clean" | "balanced-kol" | "lively-kinetic";
  sfxIntensityPct: number;
  sfxStyle: "none" | "subtle-smooth" | "balanced-kol" | "fun-energetic" | "extreme-viral";
  textSfxSync: "none" | "key-headers" | "important-texts" | "almost-all-texts";
  musicMode: "none" | "subtle-bed" | "upbeat";
  /** 0 = ปล่อยไหลธรรมชาติไม่ตัดเงียบ, 25 = ตัดเฉพาะเดดแอร์ยาว, 55 = กระชับกำลังดี, 85-100 = กระชับไวมาก (ห้ามตัดกลางประโยค) */
  pacingTightnessPct?: number;
  pacingStyle: "natural" | "tight-kol" | "ultra-fast";
  keepFunnyMoments: boolean;
  directives: string[];
  /** illustrations: only when the user said yes (questions step) or the reference clip uses them */
  illustrations?: IllustrationPrefs;
}

export type ReviseTargetRole = "caption" | "title" | "cta" | "price" | "label" | "all-text" | "sfx" | "music" | "sticker" | "effect" | "video" | "overlay";

/** fields an update/global patch may change — the model must list the ones it changes in `fields` */
export const PATCH_FIELDS = [
  "text", "start", "end", "x", "y", "scale", "rotation", "opacity", "size", "sizeMul", "color", "font", "weight", "background",
  "strokeColor", "strokeWidth", "highlightColor", "highlights", "preset", "animationIn", "animationOut", "volume", "volumeMul",
  "muted", "speed", "emoji", "effect", "intensity", "aspectRatio", "filterPreset", "motion", "underline", "arc", "frame",
] as const;

export type PatchField = "text" | "start" | "end" | "x" | "y" | "scale" | "rotation" | "opacity" | "size" | "sizeMul" | "color" | "font" | "weight" | "background" | "strokeColor" | "strokeWidth" | "highlightColor" | "highlights" | "preset" | "animationIn" | "animationOut" | "volume" | "volumeMul" | "muted" | "speed" | "emoji" | "effect" | "intensity" | "aspectRatio" | "filterPreset" | "motion" | "underline" | "arc" | "frame";

export interface RevisePatch {
  op: "update" | "delete" | "add" | "cut" | "global";
  why: string;
  /**
   * What the model sends for update/global: one entry per changed field, values as text.
   * (A flat object with ~30 optional keys made the model fill defaults everywhere, and with
   * schema-ordered decoding it could not go back to `x`/`y` after writing `size`.)
   * `normalizePatch` turns this into the flat fields below.
   */
  set?: { field: PatchField; value: string }[];
  /** filled by normalizePatch: the only fields an update/global may change */
  fields?: PatchField[];
  /** update/delete: explicit clip ids from the timeline */
  clipIds?: string[];
  /** update/delete: every clip of this kind (e.g. all captions) */
  targetRole?: ReviseTargetRole;
  // ---- update fields (timeline seconds, positions in % of frame) ----
  text?: string;
  start?: number;
  end?: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
  size?: number;
  sizeMul?: number;
  color?: string;
  font?: string;
  weight?: number;
  background?: string;
  strokeColor?: string;
  strokeWidth?: number;
  highlightColor?: string;
  highlights?: string[];
  preset?: string;
  animationIn?: string;
  animationOut?: string;
  volume?: number;
  volumeMul?: number;
  muted?: boolean;
  speed?: number;
  emoji?: string;
  effect?: string;
  intensity?: number;
  motion?: string;
  underline?: boolean;
  arc?: number;
  frame?: string;
  // ---- add: a tool op placed on the current timeline ----
  add?: PlanOp;
  // ---- global ----
  aspectRatio?: CreativeBrief["aspectRatio"];
  filterPreset?: string;
}

export interface ReviseResult {
  action: "patch" | "replan";
  reply: string;
  patches: RevisePatch[];
}

/** a product the video reader named, shown to the creator to confirm or correct before the cut */
export interface ConfirmProduct {
  key: string;
  brand: string;
  name: string;
  /** seconds into the source where it is first talked about */
  at: number;
}

/** what the compiler put on the timeline */
export interface CompileStats {
  originalDuration: number;
  finalDuration: number;
  segments: number;
  captions: number;
  texts: number;
  sfx: number;
  music: number;
  zooms: number;
  stickers: number;
  effects: number;
  images?: number;
  /** how many of those are the user's own pictures */
  ownPictures?: number;
  /** secondary overlay video clips placed (PiP / cutaway / split) */
  overlays?: number;
}
```

### B.3 `src/shared/ai/reference.ts`

```ts
export const TEXT_ROLES = ["headline", "keyword", "product-header", "caption", "badge", "price", "cta"] as const;

export type TextRole = "headline" | "keyword" | "product-header" | "caption" | "badge" | "price" | "cta";

/** one thing that appeared on screen in the reference (the evidence the rest is read from) */
export interface StyleObservation {
  at: number;
  kind: "text" | "picture" | "sticker";
  content: string;
  role: TextRole | "illustration";
  position: "top" | "upper" | "center" | "lower" | "bottom" | "near-subject" | "left" | "right" | "varied";
  entrance: string;
  idle: string;
  rotation: number;
  curved: boolean;
  underline: boolean;
  look: string;
}

/** how one kind of on-screen text looks and moves in the reference */
export interface TextRoleStyle {
  role: TextRole;
  /** closest editor preset */
  preset: string;
  font: string;
  color: string;
  highlightColor: string;
  strokeColor: string;
  /** "none" or #RRGGBB */
  background: string;
  size: "s" | "m" | "l" | "xl";
  position: "top" | "upper" | "center" | "lower" | "bottom" | "near-subject" | "left" | "right" | "varied";
  /** typical tilt in degrees (absolute) */
  rotation: number;
  /** tilt changes from one appearance to the next (left / right) */
  rotationVaries: boolean;
  animationIn: string;
  animationOut: string;
  motion: string;
  underline: boolean;
  arc: number;
  letterSpacing: "tight" | "normal" | "wide";
  example: string;
}

export interface StyleIllustrations {
  used: boolean;
  look: ImageLook;
  frame: "none" | "rounded" | "outline" | "shadow" | "torn" | "circle" | "polaroid";
  subjects: string[];
  placement: "top" | "beside-text" | "near-subject" | "corners" | "varied";
  /** when pictures show up, e.g. "every time a scent note is named" */
  trigger: string;
  perMinute: number;
  animationIn: string;
  motion: string;
  holdSeconds: number;
}

export interface StyleDNA {
  /** every on-screen text / picture the reader saw, in time order (optional on styles saved before this existed) */
  observations?: StyleObservation[];
  textRoles?: TextRoleStyle[];
  illustrations?: StyleIllustrations;
  /** what the creator will read back, plain Thai, no emoji */
  summary: string;
  tone: string;
  contentFormat: string;
  stylePreset: StylePreset;
  aspectRatio: CreativeBrief["aspectRatio"];
  pacing: { avgShotSeconds: number; cutStyle: "jump-tight" | "natural" | "montage"; keepsPauses: boolean };
  captions: {
    mode: UserPreferences["captionMode"];
    position: "top" | "middle" | "bottom";
    maxWordsPerLine: number;
    emphasisStyle: string;
  };
  text: {
    font: string;
    primaryColor: string;
    highlightColor: string;
    strokeColor: string;
    backgroundBox: boolean;
    animationIn: string;
    headerStyle: string;
    emojiUse: "none" | "light" | "heavy";
  };
  overlays: { productHeaders: boolean; keywordPops: boolean; badges: boolean; priceTags: boolean; stickers: boolean };
  audio: {
    musicMode: UserPreferences["musicMode"];
    musicMood: string;
    sfxIntensityPct: number;
    sfxTypes: string[];
    voiceFirst: boolean;
  };
  visual: { zoomPunchIns: "none" | "some" | "frequent"; transitions: string[]; filterPreset: string; colorLook: string };
  hook: string;
  cta: string;
  structure: string[];
  avoid: string[];
  plannerDirectives: string[];
  /** 0..1 — how sure the model is; low when the reference is short or unedited */
  confidence: number;
}
```

### B.4 `src/shared/ai/template-spec.ts`

```ts
export type TemplateCategory = "perfume" | "skincare" | "beauty" | "supplement" | "food" | "fashion" | "home" | "gadget" | "shop" | "review" | "tutorial" | "vlog" | "travel" | "meme";

export type SlotMotion = "none" | "punch-in" | "slow-push" | "shake";

export type TextPosition = "top" | "upper" | "middle" | "lower" | "bottom";

export type StickerCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";

export interface TemplateSlot {
  /** what to film for this slot, shown on the placeholder */
  label: string;
  hint: string;
  duration: number;
  transition: string;
  motion: SlotMotion;
}

export interface TemplateText {
  slot: number;
  offset: number;
  duration: number;
  text: string;
  preset: string;
  position: TextPosition;
  animationIn: string;
  highlights: string[];
}

export interface TemplateSfx {
  slot: number;
  offset: number;
  id: string;
}

export interface TemplateSticker {
  slot: number;
  offset: number;
  duration: number;
  emoji: string;
  corner: StickerCorner;
}

export interface TemplateSpec {
  title: string;
  description: string;
  category: TemplateCategory;
  tags: string[];
  aspectRatio: "9:16" | "3:4" | "1:1" | "4:5" | "16:9";
  mood: string;
  music: string;
  filterPreset: string;
  slots: TemplateSlot[];
  texts: TemplateText[];
  sfx: TemplateSfx[];
  stickers: TemplateSticker[];
}
```

### B.5 `src/shared/editor/types.ts` (the project file)

```ts
export type AspectRatio = "9:16" | "3:4" | "1:1" | "4:5" | "16:9";

export type MediaKind = "video" | "audio" | "image";

export interface MediaAsset {
  id: string;
  kind: MediaKind;
  name: string;
  /** object URL (uploads) or /public path (library) */
  url: string;
  /** seconds; 0 for images */
  duration: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  /** "placeholder" = an empty template slot waiting for the user's footage */
  source: "upload" | "library" | "placeholder";
  /** template slot this placeholder stands for */
  slot?: { index: number; label: string; hint: string };
  /** library id for SFX / music, so plans can refer to it */
  libraryId?: string;
  /** small JPEG data URL used in the media bin */
  thumbnail?: string;
  /** set when the file has been uploaded to Gemini for analysis */
  gemini?: { uri: string; mimeType: string; name: string; uploadedAt: number };
  /** pictures found by the image tool: where they came from and how to credit them */
  credit?: ImageCredit;
  /** a picture the user gave Edity to place: what was read from it (kept, so planning again reads nothing again) */
  picture?: PictureInfo;
  /** a secondary overlay video clip the user gave Edity to place: what was read from it */
  overlay?: OverlayClipInfo;
  /** optional placement/usage instruction typed by the user when uploading this picture or overlay video */
  userPrompt?: string;
}

export interface ImageCredit {
  source: "openverse" | "wikimedia" | "gemini" | "openai";
  title: string;
  creator: string;
  /** e.g. "CC BY 4.0", "CC0", or "AI-generated" */
  license: string;
  licenseUrl?: string;
  pageUrl?: string;
  /** what the AI was asked to draw, or what was searched for */
  query?: string;
  /** the look it was made in (photo-cutout, cartoon…) */
  look?: string;
}

export interface Transform {
  x: number; // 0..1 centre
  y: number; // 0..1 centre
  scale: number; // 1 = fit (media) / 1x (text)
  rotation: number; // degrees
  opacity: number; // 0..1
}

export interface FilterSettings {
  preset: string; // "none" | preset id
  brightness: number; // 1 = unchanged
  contrast: number;
  saturation: number;
  temperature: number; // -1..1 (cool..warm)
  blur: number; // px at 1080 ref
  vignette: number; // 0..1
  /** colour wheel turn in degrees, -180..180 (0 = unchanged) */
  hue?: number;
  /** -1..1 (green..magenta), 0 = unchanged */
  tint?: number;
  /** 0..1, lifts the darkest tones for a washed film look */
  fade?: number;
  // ---- the fields below need the per-pixel stage (stage.ts); without WebGL they are left out of the picture
  /** -1..1: darkens or lifts the bright tones (0 = unchanged) */
  highlights?: number;
  /** -1..1: darkens or lifts the dark tones (0 = unchanged) */
  shadows?: number;
  /** 0..1 */
  sharpen?: number;
  /** 0..1 film grain */
  grain?: number;
  /** master tone curve from (0,0) to (1,1), x ascending; absent = a straight line */
  curve?: CurvePoint[];
  /** shifts for one colour family at a time */
  hsl?: Partial<Record<HueRange, HueShift>>;
}

export interface CurvePoint {
  x: number; // 0..1 input level
  y: number; // 0..1 output level
}

/** the six colour families the HSL controls work on, 60 degrees apart */
export type HueRange = "red" | "yellow" | "green" | "cyan" | "blue" | "magenta";

export const HUE_RANGES: HueRange[] = ["red", "yellow", "green", "cyan", "blue", "magenta"];

export interface HueShift {
  /** -1..1, turns the colour toward its neighbours (1 = 30 degrees) */
  hue: number;
  /** -1..1 */
  sat: number;
  /** -1..1 */
  lum: number;
}

/** green screen: pixels near `color` become see-through */
export interface ChromaKey {
  color: string; // #rrggbb
  /** 0..1, how far from the key colour still counts as background */
  tolerance: number;
  /** 0..1, width of the soft edge */
  softness: number;
  /** 0..1, how much of the key colour's cast is taken out of what stays */
  spill: number;
}

/** shows only part of a clip's picture; position and size are shares of that picture (after crop) */
export interface ClipMask {
  shape: "rect" | "ellipse";
  x: number; // centre 0..1
  y: number;
  w: number; // full width and height, 0..1 (may go past 1)
  h: number;
  /** 0..1 soft edge */
  feather: number;
  /** show everything except the shape */
  invert?: boolean;
}

/** how a clip's picture mixes with what is under it (canvas composite operations) */
export type BlendMode = "normal" | "screen" | "multiply" | "overlay" | "soft-light" | "hard-light" | "lighten" | "darken" | "difference";

/** share of the source picture cut away from each side, 0..0.9 */
export interface CropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** a named point on the timeline */
export interface Marker {
  id: string;
  /** seconds */
  t: number;
  label?: string;
}

export type AnimationType =
  | "none"
  | "fade"
  | "pop"
  | "letter-pop"
  | "word-pop"
  | "wave"
  | "elastic"
  | "stamp"
  | "scale-bounce"
  | "tracking-in"
  | "rise-blur"
  | "blur-in"
  | "typewriter"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "zoom-in"
  | "zoom-out"
  | "bounce"
  | "wipe"
  | "split-in"
  | "flip-in"
  | "swing"
  | "drop"
  | "glitch-in"
  | "shake-in";

/** a small movement that keeps going while the clip is on screen, so overlays never sit dead still */
export type LoopMotionType = "none" | "float" | "sway" | "pulse" | "heartbeat" | "wiggle" | "jitter" | "spin";

export interface LoopMotion {
  type: LoopMotionType;
  /** 0..1, how far it moves */
  amount: number;
  /** cycles per second */
  speed: number;
}

/** how a picture or overlay video is framed */
export type ImageFrame = "none" | "rounded" | "outline" | "shadow" | "torn" | "circle" | "polaroid";

export interface ClipAnimation {
  type: AnimationType;
  duration: number; // seconds
}

export type TransitionType = "none" | "fade" | "flash" | "zoom" | "slide-left" | "slide-up" | "whip" | "blur" | "dip-black";

export interface Transition {
  type: TransitionType;
  duration: number; // seconds, applied at the START of the clip it is attached to
}

/** A keyframed zoom ("punch-in") on a media clip, times relative to clip start. */
export interface ZoomKey {
  t: number; // seconds from clip start
  scale: number;
  x: number; // focus point 0..1
  y: number;
}

/** how a value travels from one keyframe to the next */
export type KeyEase = "linear" | "in" | "out" | "in-out";

/** one keyframe of one value: `t` is seconds from the clip's start, `ease` shapes the way to the next key */
export interface PropKey {
  t: number;
  v: number;
  ease?: KeyEase;
}

/** the values of a clip that can change over time */
export type KeyProp = "x" | "y" | "scale" | "rotation" | "opacity" | "volume";

/**
 * Keyframes per value. A value with keys follows them (holding the first before it and the last after it)
 * and the clip's own field is ignored; a value without keys reads the clip's field as before. Keys may lie
 * outside 0..duration after a trim or a split: they still shape the part that is left.
 */
export type ClipKeys = Partial<Record<KeyProp, PropKey[]>>;

export interface TextStyle {
  font: string; // VideoFontKey
  size: number; // px at 1080 ref width
  weight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number; // px at 1080 ref
  background: string | null; // box color or null
  backgroundPadding: number;
  backgroundRadius: number;
  shadow: boolean;
  align: "left" | "center" | "right";
  lineHeight: number;
  maxWidth: number; // fraction of frame width
  highlightColor: string; // color for highlighted words
  italic: boolean;
  letterSpacing: number;
  /** optional scale multiplier for line 1 (e.g. 0.68 for Brand\n*Category*\nModel product header cards) */
  secondLineScale?: number;
  /** optional scale multiplier for line 2+ (e.g. 0.54 for 3-tier Thai KOL product cards: Brand / Category / Shade) */
  thirdLineScale?: number;
  /** a line under the last line, drawn in as the text arrives */
  underline?: boolean;
  /** bend single-line text along an arc: degrees of arc, + arches up, - dips down (0 = straight) */
  arc?: number;
}

export type ClipType = "video" | "image" | "audio" | "text" | "sticker" | "effect";

interface ClipBase {
  id: string;
  trackId: string;
  type: ClipType;
  /** timeline start (s) */
  start: number;
  /** timeline duration (s) */
  duration: number;
  name?: string;
  /** set by the AI so the user can see why it was added */
  aiNote?: string;
  /** keyframes (optional: clips saved before keyframes have none) */
  keys?: ClipKeys;
}

export interface MediaClipFields {
  assetId: string;
  /** source in-point (s) */
  trimStart: number;
  speed: number;
  volume: number; // 0..2
  muted: boolean;
  fadeIn: number; // s (audio)
  fadeOut: number; // s (audio)
}

export interface VideoClip extends ClipBase, MediaClipFields {
  type: "video";
  transform: Transform;
  fit: "cover" | "contain";
  filter: FilterSettings;
  transition?: Transition;
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  zoom?: ZoomKey[];
  /** mirror left-right / top-bottom */
  flipH?: boolean;
  flipV?: boolean;
  crop?: CropRect;
  /** default "normal" */
  blend?: BlendMode;
  /** optional card/border frame when placed on an overlay track (e.g. PiP) */
  frame?: ImageFrame;
  motion?: LoopMotion;
  chroma?: ChromaKey;
  mask?: ClipMask;
}

export interface ImageClip extends ClipBase {
  type: "image";
  assetId: string;
  transform: Transform;
  fit: "cover" | "contain";
  filter: FilterSettings;
  transition?: Transition;
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  zoom?: ZoomKey[];
  /** overlay pictures only (not the main track) */
  frame?: ImageFrame;
  motion?: LoopMotion;
  /** mirror left-right / top-bottom */
  flipH?: boolean;
  flipV?: boolean;
  crop?: CropRect;
  /** default "normal" */
  blend?: BlendMode;
  chroma?: ChromaKey;
  mask?: ClipMask;
}

export interface AudioClip extends ClipBase, MediaClipFields {
  type: "audio";
  role?: "music" | "sfx" | "voice";
  /** lower this clip while any video clip has speech audio */
  duck?: boolean;
  /** repeat the source when the clip is longer than the file (music beds) */
  loop?: boolean;
}

export interface TextClip extends ClipBase {
  type: "text";
  text: string;
  /** "title" = headline / label, "caption" = subtitle line */
  role: "title" | "caption" | "cta" | "price" | "label";
  style: TextStyle;
  transform: Transform;
  /** words (substrings) drawn in style.highlightColor */
  highlights?: string[];
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  motion?: LoopMotion;
}

export interface StickerClip extends ClipBase {
  type: "sticker";
  emoji: string;
  transform: Transform;
  size: number; // px at 1080 ref
  animationIn?: ClipAnimation;
  animationOut?: ClipAnimation;
  motion?: LoopMotion;
}

export type EffectKind = "flash" | "shake" | "zoom-pulse" | "vignette" | "blur" | "black-white" | "glow";

/** An adjustment-layer style effect applied to everything below it while active. */
export interface EffectClip extends ClipBase {
  type: "effect";
  effect: EffectKind;
  intensity: number; // 0..1
}

export type Clip = VideoClip | ImageClip | AudioClip | TextClip | StickerClip | EffectClip;

export type VisualClip = VideoClip | ImageClip | TextClip | StickerClip;

export type TrackKind = "video" | "overlay" | "text" | "audio" | "effect";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface Project {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  fps: number;
  background: string;
  /** Tracks in display order: index 0 is the TOP track (drawn last / on top). */
  tracks: Track[];
  clips: Clip[];
  assets: MediaAsset[];
  /** named points on the ruler (optional: older saved projects have none) */
  markers?: Marker[];
  /** the template this project was started from: an export of it counts for the template's maker */
  templateId?: string;
}

export const ASPECT_SIZES: Record<AspectRatio, { w: number; h: number; label: string }> = {
  "9:16": { w: 1080, h: 1920, label: "9:16 TikTok / Reels / Shorts" },
  "3:4": { w: 1080, h: 1440, label: "3:4 Lemon8" },
  "1:1": { w: 1080, h: 1080, label: "1:1 โพสต์สี่เหลี่ยม" },
  "4:5": { w: 1080, h: 1350, label: "4:5 IG Feed" },
  "16:9": { w: 1920, h: 1080, label: "16:9 YouTube" },
};
```

# Credits

How AI use is paid for: what a credit is, what things cost, why the numbers are what they are, and how to run it by hand until payments exist.

Code: `src/lib/pricing.ts` (prices, the conversion), `src/lib/credits.ts` (gate, charge, history), `src/routes/credits.ts`, tables `users` and `credit_ledger` in `supabase/schema.sql`.

## The rule

```
real cost (USD) = tokens used × the model's list price          (input, cached input, output + thinking)
credits         = real cost × CREDITS_PER_USD                   (default 85)
```

`CREDITS_PER_USD` is the one pricing knob:

```
CREDITS_PER_USD = THB per USD × markup ÷ THB one credit sells for
             85 = 34          × 2.5    ÷ 1
```

So one credit costs us about **0.40 THB** of AI and is meant to sell for about **1 THB**. The creator never sees tokens: they see whole credits, a number in the hundreds.

Only AI work costs credits. Templates, the editor, the marketplace and the free picture library need no credits and no account.

## What things cost

Measured on the live pipeline (December 2026), real cost at list prices:

| Work | Real cost | Credits | Notes |
| --- | --- | --- | --- |
| AI cuts one clip (brief mode) | $0.406 ≈ 13.8 THB | **35** | about 82k tokens in, 29k out, across refine, analyze, clarify, synthesize, plan, review |
| AI cuts one clip from a reference clip | ≈ $0.46 | **39** | adds reading the reference's style |
| AI lays out a template | $0.083–0.096 | **7–8** | measured twice; depends on length |
| One AI-drawn picture | $0.025–0.044 | **2–4** | by provider and quality |
| One revision of a clip | ≈ $0.02 | **2** | |
| One picture search | ≈ $0.0015 | **0.1** | only the query translation; fractions add up, see below |
| Edity places the creator's own pictures | ≈ $0.007 for 1, ≈ $0.023 for 6 | **about 1 to 2** on top of the clip | reading them is its own call and its own ledger line (kind `pictures`; measured $0.0028 for 4 pictures); the rest is what their notes and placements add to plan and review, which is charged inside those lines. Adding pictures by hand in the Editor costs nothing |

`GET /v1/ai/status` returns the rounded typical numbers (`credits.typical`), and the web app shows them as "about N credits" before the work starts. They are estimates: a long clip or a detailed brief uses more. Update `typicalCredits()` in `src/lib/pricing.ts` when the pipeline changes. `credits.typical.pictures` (`{ base, each, max }`, from `src/ai/pictures-cost.ts`) is what the note beside the composer's "your pictures" control quotes: `base + each × n` credits for n pictures, worked out from measured token counts and the prices of the models set in env.

## Proposed prices

Nothing is sold yet. This is the proposal the conversion rate was built around.

| Pack | Price | Credits | THB per credit | Our AI cost | Gross margin |
| --- | --- | --- | --- | --- | --- |
| Try | 99 THB | 100 | 0.99 | 40 THB | 60% |
| Regular | 299 THB | 330 (300 + 30) | 0.91 | 132 THB | 56% |
| Creator | 499 THB | 600 (500 + 100) | 0.83 | 240 THB | 52% |
| Studio | 990 THB | 1,300 (1,000 + 300) | 0.76 | 520 THB | 47% |

Margin is before payment fees (about 3–4%) and VAT. At these prices one AI-cut clip costs the creator 27–35 THB.

The sign-up bonus is 100 credits: at most 40 THB of AI per new account, enough for two full clips with a few revisions, or one clip plus templates and pictures. Two clips is the point where someone has seen the result on their own footage twice and can judge it.

If Gemini prices or the exchange rate move, change `CREDITS_PER_USD` (or `AI_PRICES_JSON`); the packs stay as they are.

## Why it is shaped this way

The request was that the deduction be designed for how it feels, not only for margin.

1. **Whole numbers in the hundreds.** A balance of 100 that drops by 35 is easy to reason about. A balance of 1.18 USD, or 120,000 tokens, is not. The token count is larger than the credit count on purpose: 111k tokens become 35 credits, so the number the creator watches is small and calm while its money value is above our cost.
2. **One line per job, not per call.** A clip is six or more model calls. Showing six small deductions feels like being nickel-and-dimed and invites questions about each one. Every call of one edit carries the same `X-Edity-Run` id; the history and the "used X, left Y" line show the edit as one amount.
3. **Say the price before, confirm it after.** Before: "about 35 credits per clip, you have 100". After: "used 34, 66 left". A charge that matches what was announced feels fair; a surprise does not, even when it is smaller.
4. **Small things are small.** A revision is 2, a picture 3. People should feel free to ask for one more fix. The expensive step (the first cut) is the one that visibly does the most work.
5. **Never charge for failure.** Credits are taken only after the call succeeded. A stage that errors, a cancelled job and a queue retry cost nothing. This is said in the UI, because fear of paying for a broken result is the main reason people hesitate to press the button.
6. **Never strand a half-made clip.** An edit that started with credits may finish below zero (down to `-CREDITS_OVERDRAFT`, default 60). Running out mid-edit and losing the work would feel like the product broke. The next edit needs a top-up.
7. **Fractions carry, they do not round up.** A picture search costs 0.1 credit. Charging 1 each time would be a 10× markup on the smallest action; charging 0 forever is a leak. The fraction waits in `users.credit_carry` and becomes a whole credit when it adds up.
8. **Bonus credits, not discounts.** Bigger packs give extra credits (300 + 30) instead of a lower price. Extra credits read as a gift and keep the per-credit anchor at about 1 THB.
9. **Trial accounts still see the price.** A trial account is not charged, but its history shows "free (normally 35)". People learn what the work is worth before they are asked to pay for it.

## Account status

`users.status`, changed on the admin console (`/admin/users/<id>` in the web app) or by hand in Supabase:

| Status | Meaning |
| --- | --- |
| `standard` | Pays with credits. The default |
| `trial` | Uses the AI free, with no limit. Credits are not touched; the ledger records what each call would have cost (`free = true`) |
| `suspended` | Cannot use the AI (403). Everything else still works |

```sql
-- give someone free use
update users set status = 'trial' where email = 'someone@example.com';
-- back to paying with credits
update users set status = 'standard' where email = 'someone@example.com';
-- add credits (returns the new balance, and writes a ledger line the user sees)
select public.grant_credits('someone@example.com', 300, 'เติมเครดิต 299 บาท');
-- take credits back: a negative amount
select public.grant_credits('someone@example.com', -50, 'ปรับยอด');
```

Use the admin console or `grant_credits` instead of editing `users.credits` directly, so the history explains every change. The console also writes `admin_actions` (who changed what, and when).

## Watching the numbers

```sql
-- real AI cost and credits charged per day (trial use included in cost)
select date_trunc('day', created_at at time zone 'Asia/Bangkok') as day,
       round(sum(cost_usd), 2) as usd, -sum(charged) as credits_charged,
       count(distinct user_id) as users
from credit_ledger where kind <> 'grant' group by 1 order by 1 desc;

-- what trial accounts are costing
select u.email, round(sum(l.cost_usd), 2) as usd, round(-sum(l.amount)) as credits_worth
from credit_ledger l join users u on u.id = l.user_id
where l.free group by 1 order by 2 desc;

-- real cost per kind of work (check the "typical" numbers against this)
select kind, count(*), round(avg(cost_usd), 4) as avg_usd, round(avg(-amount), 1) as avg_credits
from credit_ledger where kind <> 'grant' group by 1 order by 3 desc;
```

## Plans (Creator Hub)

A plan is separate from credits. Credits pay for AI work and can be granted at any time; a plan
pays for keeping video files with Edity. The paid plan also adds credits every 30 days, and those
are ordinary credits.

| Plan | Price | Video library | Monthly credits |
| --- | --- | --- | --- |
| `free` | 0 | none (portfolio items can still link out) | none |
| `pro` | `PLAN_PRO_PRICE_THB` (199) baht a month | `PLAN_PRO_STORAGE_GB` (10) GB, one file up to `PLAN_PRO_MAX_VIDEO_MB` (500) MB | `PLAN_PRO_CREDITS` (150) |

These numbers are a proposal, not a decision: change the env vars and both the API and the web
app follow (`GET /v1/hub/plan` carries them).

- `users.plan`, `users.plan_until` (null = no end) and `users.plan_credits_at` hold the state. A
  `pro` row past `plan_until` reads as `free` everywhere; nothing runs on a schedule.
- Monthly credits are added when the account is next read (`/v1/auth/me`, `/v1/hub/plan`) and 30
  days have passed since the last time, with the ledger note "เครดิตประจำเดือนของแพ็กเกจ Pro".
- When Pro ends, clips already stored stay viewable and stay on the profile; uploading is refused.
  No job deletes them. Decide a retention rule before charging real money.
- There is no payment provider. Switch a plan by hand:

```sql
-- 30 days of Pro (monthly credits arrive at the account's next visit)
update users set plan = 'pro', plan_until = now() + interval '30 days' where email = 'someone@example.com';
-- back to free
update users set plan = 'free', plan_until = null where email = 'someone@example.com';
```

- `PLANS_SELF_SERVE=1` lets any account switch itself on `/hub/plan` without paying. It is a test
  mode: the page says so. Leave it unset in production until payment exists.

## Settings

| Env var | Default | Meaning |
| --- | --- | --- |
| `CREDITS_PER_USD` | 85 | Credits taken per 1 USD of real AI cost |
| `CREDITS_SIGNUP_BONUS` | 100 | Free credits for a new account, once its email is verified. 0 turns it off |
| `CREDITS_OVERDRAFT` | 60 | How far below 0 an edit already under way may go |
| `PLAN_PRO_PRICE_THB`, `PLAN_PRO_CREDITS`, `PLAN_PRO_STORAGE_GB`, `PLAN_PRO_MAX_VIDEO_MB` | 199, 150, 10, 500 | The paid plan (see Plans) |
| `PLANS_SELF_SERVE` | unset | `1` = accounts may switch plans themselves, without paying (test mode) |
| `GEMINI_MODEL_MATCH` | the clarify model | Model that ranks creators for an employer's brief |
| `GEMINI_MODEL_PICTURES` | `gemini-3.5-flash-lite` | Model that reads the creator's own pictures |
| `AI_REVIEW` | `always` | `auto` = the review call is made only when the web app's own checks find something in the plan (saves about 7 credits on a clean plan) |
| `USD_THB` | 34 | Baht per USD, only for showing costs in baht on the admin console |
| `AI_PRICES_JSON` | none | Override or add model prices, e.g. `{"gemini-4-neon":{"in":3,"out":15,"cached":0.15}}` (USD per 1M tokens) or `{"some-image-model":{"image":0.04}}` |

A model missing from the price table is charged at the dearest text price, so a new model is never given away; add it to `PRICES` or `AI_PRICES_JSON` when a stage changes model.

## Admin console

`/admin` in the web app, backed by `/v1/admin/*` (see `docs/API.md`). Only accounts with `users.is_admin` can open it, and nothing in the app can set that flag:

```sql
update public.users set is_admin = true where email = lower('you@example.com');
```

- **Overview:** accounts, active accounts (signed in, used the AI or opened a page in the last 1, 7 and 30 days), page views and visitors, editor opens, exports, template uses, AI runs, real AI cost per day split into paying and trial accounts, the database size and the video library size.
- **Costs:** by kind of call, by model and by account, with token counts. The numbers come from `credit_ledger.cost_usd`, which is the list price of the tokens each successful call reported. Failed calls are never written, so the total can sit a little under the providers' bills; check those from time to time. Shown in baht at `USD_THB` (default 34).
- **Accounts:** search, then add or take back credits (a `grant` line with the note, which the user sees), change `status`, or give Pro for N days or with no end date. Pro given here still brings the monthly credits at the account's next visit.
- **Change log:** every admin change, newest first.
- **Prices and models:** the knobs the server is running with. Change them through env vars and redeploy.

Visits are counted by the web app (`src/lib/site/track.ts`) into `site_events`: the page path without its query, a random id kept in the browser, and the account if signed in. No IP or user agent is stored, Do Not Track and Global Privacy Control are respected, bots and `/admin` pages are skipped, and rows older than 400 days are deleted when the overview is read.

## Not built yet

- Buying credits (payment provider, top-up page, receipts). Until then: `grant_credits`.
- Paying for a plan (the plan and its monthly credits exist; the charge does not).
- Credits that expire, and referral bonuses.

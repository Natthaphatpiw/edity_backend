# Credits

How AI use is paid for: what a credit is, what things cost, why the numbers are what they are, and how they are sold.

Code: `src/lib/pricing.ts` (prices, stages, packs, the conversion), `src/lib/credits.ts` (gate, charge, history), `src/lib/revenue.ts` (the admin console's revenue page), `src/routes/credits.ts`, tables `users` and `credit_ledger` in `supabase/schema.sql`.

## The rule

```
real cost (USD) = tokens used × the model's list price          (input, cached input, output + thinking)
credits         = real cost × CREDITS_PER_USD × tier multiplier × (1 − Pro discount)
```

The creator picks a quality mode before a cut: `balanced` ("สมดุล") or `pro` ("ละเอียดระดับโปร"). The multiplier belongs to the mode. The Pro discount applies only to an account on the Pro plan working in `pro` mode. The creator never sees tokens: they see whole credits, a number in the hundreds.

`PRICING_STAGE` picks a set of these numbers. Packs never change; a later stage makes one credit buy less AI:

| | Stage 1: launch (now) | Stage 2: growth | Stage 3: harvest |
| --- | --- | --- | --- |
| `CREDITS_PER_USD` | 60 | 85 | 115 |
| Multiplier, balanced / pro | 1.00 / 1.00 | 1.00 / 1.05 | 1.00 / 1.12 |
| Pro-plan discount in pro mode | 10% | 10% | 10% |
| Credits per clip, balanced / pro / pro on the Pro plan | 20 / 30 / 27 | 29 / 44 / 40 | 39 / 64 / 57 |
| Our AI cost behind one credit | 0.57 THB | 0.40 THB | 0.30 THB |
| The same, for a Pro-plan account in pro mode | 0.63 THB | 0.42 THB | 0.29 THB |

`CREDITS_PER_USD`, `AI_TIER_MULT_BALANCED`, `AI_TIER_MULT_PRO` and `PRO_PLAN_DISCOUNT_PCT` override one value of the stage, for moving in small steps (60 → 68 → 76 → 85 → 98 → 115). Try a step on `/admin/revenue` before setting it.

Raising `CREDITS_PER_USD` also shrinks credits people already hold. Announce a change before it goes live.

Only AI work costs credits. Templates, the editor, the marketplace and the free picture library need no credits and no account.

## What things cost

Averages for December 2026, at list prices:

| Work | Real cost, balanced / pro | Credits at stage 1, balanced / pro |
| --- | --- | --- |
| AI cuts one clip of 45 to 60 s (brief mode) | $0.336 / $0.495 | **20 / 30** |
| AI cuts one clip from a reference clip | $0.410 / $0.643 | **25 / 39** |
| AI lays out a template | $0.081 / $0.090 | **5 / 5** |
| One revision of a clip | $0.013 / $0.025 | **1 / 2** |
| One AI-drawn picture | $0.025 to $0.044 | **1 to 3**, by provider and quality |
| One picture search | ≈ $0.0015 | **0.1**: only the query translation; fractions add up, see below |

The first four rows are `TYPICAL_USD` in `src/lib/pricing.ts`. `/admin/revenue` puts them next to what finished clips really cost; update them when the two drift apart.

Placing the creator's own pictures adds about $0.007 for one and $0.023 for six (about 1 credit) on top of the clip. Reading them is its own call and its own ledger line (kind `pictures`; measured $0.0028 for 4 pictures); the rest is what their notes and placements add to plan and review, which is charged inside those lines. Adding pictures by hand in the Editor costs nothing.

`GET /v1/ai/status` returns the rounded typical numbers (`credits.typical`), and the web app shows them as "about N credits" before the work starts. They are estimates: a long clip or a detailed brief uses more. Update `TYPICAL_USD` in `src/lib/pricing.ts` when the pipeline changes. `credits.typical.pictures` (`{ base, each, max }`, from `src/ai/pictures-cost.ts`) is what the note beside the composer's "your pictures" control quotes: `base + each × n` credits for n pictures, worked out from measured token counts and the prices of the models set in env.

## Packs

`CREDIT_PACKS` in `src/lib/pricing.ts`. Accounts buy them at `/credits` with PromptPay (`src/lib/payments.ts`); an admin can still add one by hand on the account's page, which records the sale.

| Pack | Price | Credits | Gross margin at stage 1 | Stage 2 | Stage 3 |
| --- | --- | --- | --- | --- | --- |
| Try | 99 THB | 100 | 43% / 36% | 60% / 57% | 70% / 70% |
| Regular | 299 THB | 330 (300 + 30) | 37% / 31% | 56% / 53% | 67% / 68% |
| Creator | 499 THB | 600 (500 + 100) | 32% / 24% | 52% / 49% | 64% / 65% |
| Studio | 990 THB | 1,300 (1,000 + 300) | 26% / **17%** | 47% / 44% | 61% / 61% |

The first number is an ordinary account. The second is a Pro-plan account that spends the whole pack in pro mode: the plan discount applies to bought credits too, so at stage 1 the Studio pack has the thinnest margin. Margins are before VAT and the slip-checking service, at 34 THB per USD; a PromptPay transfer itself has no fee.

The sign-up bonus is 100 credits: 57 THB of AI per new account at stage 1, and up to 91 THB when the account also uses the 60-credit overdraft.

If model prices or the exchange rate move, change `CREDITS_PER_USD` (or `AI_PRICES_JSON`); the packs stay as they are.

## Why it is shaped this way

The request was that the deduction be designed for how it feels, not only for margin.

1. **Whole numbers in the hundreds.** A balance of 100 that drops by 30 is easy to reason about. A balance of 1.18 USD, or 120,000 tokens, is not. The token count is larger than the credit count on purpose: 111k tokens become 30 credits, so the number the creator watches is small and calm while its money value is above our cost.
2. **One line per job, not per call.** A clip is six or more model calls. Showing six small deductions feels like being nickel-and-dimed and invites questions about each one. Every call of one edit carries the same `X-Edity-Run` id; the history and the "used X, left Y" line show the edit as one amount.
3. **Say the price before, confirm it after.** Before: "about 30 credits per clip, you have 100". After: "used 29, 71 left". A charge that matches what was announced feels fair; a surprise does not, even when it is smaller.
4. **Small things are small.** A revision is 1 or 2, a picture 1 to 3. People should feel free to ask for one more fix. The expensive step (the first cut) is the one that visibly does the most work.
5. **Never charge for failure.** Credits are taken only after the call succeeded. A stage that errors, a cancelled job and a queue retry cost nothing. This is said in the UI, because fear of paying for a broken result is the main reason people hesitate to press the button.
6. **Never strand a half-made clip.** An edit that started with credits may finish below zero (down to `-CREDITS_OVERDRAFT`, default 60). Running out mid-edit and losing the work would feel like the product broke. The next edit needs a top-up.
7. **Fractions carry, they do not round up.** A picture search costs 0.1 credit. Charging 1 each time would be a 10× markup on the smallest action; charging 0 forever is a leak. The fraction waits in `users.credit_carry` and becomes a whole credit when it adds up.
8. **Bonus credits, not discounts.** Bigger packs give extra credits (300 + 30) instead of a lower price. Extra credits read as a gift and keep the per-credit anchor at about 1 THB.
9. **Trial accounts still see the price.** A trial account is not charged, but its history shows "free (normally 30)". People learn what the work is worth before they are asked to pay for it.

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

-- the same per quality mode (the mode is written at the start of the note)
select kind, split_part(split_part(note, ' ', 1), ':', 2) as tier, model, count(*), round(avg(cost_usd), 4) as avg_usd
from credit_ledger where kind <> 'grant' and note like 'tier:%' group by 1, 2, 3 order by 5 desc;
```

## Plans (Creator Hub)

A plan is separate from credits. Credits pay for AI work and can be granted at any time; a plan
pays for keeping video files with Edity and for a discount on AI work in pro mode. The paid plan
also adds credits every 30 days, and those are ordinary credits.

| Plan | Price | Video library | Monthly credits | Discount in pro mode |
| --- | --- | --- | --- | --- |
| `free` | 0 | 2 GB, 5 clips, one file up to 250 MB (`PLAN_FREE_*`) | none | none |
| `pro` | `PLAN_PRO_PRICE_THB` (199) baht a month | `PLAN_PRO_STORAGE_GB` (10) GB, one file up to `PLAN_PRO_MAX_VIDEO_MB` (500) MB | `PLAN_PRO_CREDITS` (150) | `PRO_PLAN_DISCOUNT_PCT` (10%) |

Pro also pays 5% instead of 10% on orders, opens every paid template, keeps 30 styles instead of 1, and has no monthly limit on review links (1 on free) or scripts (3 on free). Employers have their own plans (`EMPLOYER_PLANS` in `src/lib/plans.ts`): Employer Pro 1,990 and Agency 4,990 THB for 30 days

These numbers are a proposal, not a decision: change the env vars and both the API and the web
app follow (`GET /v1/hub/plan` carries them).

- `users.plan`, `users.plan_until` (null = no end) and `users.plan_credits_at` hold the state. A
  `pro` row past `plan_until` reads as `free` everywhere; nothing runs on a schedule.
- Monthly credits are added when the account is next read (`/v1/auth/me`, `/v1/hub/plan`) and 30
  days have passed since the last time, with the ledger note "เครดิตประจำเดือนของแพ็กเกจ Pro".
- When Pro ends, clips already stored stay viewable and stay on the profile; uploading is refused.
  No job deletes them. Decide a retention rule before charging real money.
- Bought at `/hub/plan` with PromptPay, 30 days at a time; nothing renews by itself. It can also be given on the admin console, which records the payment, or by SQL:

```sql
-- 30 days of Pro (monthly credits arrive at the account's next visit)
update users set plan = 'pro', plan_until = now() + interval '30 days' where email = 'someone@example.com';
-- back to free
update users set plan = 'free', plan_until = null where email = 'someone@example.com';
```

- `PLANS_SELF_SERVE=1` lets any account switch itself on `/hub/plan` without paying. It is a test
  mode, and a Vercel deployment ignores it.

## Settings

| Env var | Default | Meaning |
| --- | --- | --- |
| `PRICING_STAGE` | 1 | 1, 2 or 3: the set of values above |
| `CREDITS_PER_USD` | from the stage (60) | Credits taken per 1 USD of real AI cost |
| `AI_TIER_MULT_BALANCED`, `AI_TIER_MULT_PRO` | from the stage (1, 1) | Multiplier of each quality mode |
| `PRO_PLAN_DISCOUNT_PCT` | from the stage (10) | Pro-plan discount in pro mode |
| `CREDITS_SIGNUP_BONUS` | 100 | Free credits for a new account, once its email is verified. 0 turns it off |
| `CREDITS_OVERDRAFT` | 60 | How far below 0 an edit already under way may go |
| `PREVIEW_MAX_USD` | 0.5 | Where the AI bill of one free 15-second preview stops |
| `PLAN_PRO_PRICE_THB`, `PLAN_PRO_CREDITS`, `PLAN_PRO_STORAGE_GB`, `PLAN_PRO_MAX_VIDEO_MB` | 199, 150, 10, 500 | The paid plan (see Plans) |
| `PLAN_EMPLOYER_PRO_THB`, `PLAN_EMPLOYER_AGENCY_THB` | 1990, 4990 | The employer plans |
| `PROMPTPAY_ID`, `PROMPTPAY_ACCOUNT_NAME` | unset | Where buyers transfer to. Without both, nothing can be bought |
| `SLIP_VERIFY_KEY` | unset | EasySlip API v2 key. With it slips are checked with the bank at once; without it an admin checks each one |
| `PAYMENTS_SIMULATED` | unset | `1` = "pay" without money. Development only: a Vercel deployment ignores it |
| `PLANS_SELF_SERVE` | unset | `1` = accounts may switch plans themselves, without paying. Development only as well |
| `AI_MODEL_PRO_<STAGE>`, `AI_MODEL_BALANCED_<STAGE>`, `AI_MODEL_<STAGE>` | `src/ai/models.ts` | Model of one stage, e.g. `AI_MODEL_PRO_PLAN=gemini:gemini-4-neon:high` |
| `AI_REVIEW_BALANCED`, `AI_REVIEW_PRO` | `auto`, `always` | `auto` = the second look is made only when the web app's own checks find something in the plan |
| `USD_THB` | 34 | Baht per USD, only for showing costs in baht on the admin console |
| `AI_PRICES_JSON` | none | Override or add model prices, e.g. `{"gemini-4-neon":{"in":3,"out":15,"cached":0.15}}` (USD per 1M tokens) or `{"some-image-model":{"image":0.04}}` |

A model missing from the price table is charged at the dearest text price, so a new model is never given away; add it to `PRICES` or `AI_PRICES_JSON` when a stage changes model.

## Admin console

`/admin` in the web app, backed by `/v1/admin/*` (see `docs/API.md`). Only accounts with `users.is_admin` can open it, and nothing in the app can set that flag:

```sql
update public.users set is_admin = true where email = lower('you@example.com');
```

- **Overview:** accounts, active accounts (signed in, used the AI or opened a page in the last 1, 7 and 30 days), page views and visitors, editor opens, exports, template uses, AI runs, real AI cost per day split into paying and trial accounts, the database size and the video library size.
- **Revenue and prices** (`/admin/revenue`): money recorded in the range, AI cost and what is left, sales by pack, credits in and out, credits accounts still hold and what they would cost us, the real cost per finished clip next to the estimate, and the three stages side by side with a column to try other numbers in.
- **Costs:** by kind of call, by model and by account, with token counts. The numbers come from `credit_ledger.cost_usd`, which is the list price of the tokens each successful call reported. It also splits the cost by quality mode and by provider, and lists the model that really answered each stage, marking those that differ from the current setting (a fallback took over, or the setting changed). Failed calls are never written, so the total can sit a little under the providers' bills; check those from time to time. Shown in baht at `USD_THB` (default 34).
- **Accounts:** search, then sell a pack, add or take back credits (a `grant` line with the note, which the user sees), change `status`, or give Pro for N days or with no end date. Days given to a Pro that is still running are added after its end date. The money received (or given back) is typed in the same form and kept in `admin_actions.detail.thb`; together with paid rows in `payment_orders` that is the record of income, so credits added by SQL never count as revenue. Pro given here still brings the monthly credits at the account's next visit.
- **Change log:** every admin change, newest first.
- **Models and settings:** the knobs the server is running with, the model and fallbacks of every stage in both modes, and the price tables. Change them through env vars and redeploy.

Visits are counted by the web app (`src/lib/site/track.ts`) into `site_events`: the page path without its query, a random id kept in the browser, and the account if signed in. No IP or user agent is stored, Do Not Track and Global Privacy Control are respected, bots and `/admin` pages are skipped, and rows older than 400 days are deleted when the overview is read.

## The free preview

A verified account with no credits left may cut 15 seconds for free once every 30 days (`POST /v1/ai/preview`). It runs in balanced mode and its calls are written to the ledger as `free`. It ends after two hours or at `PREVIEW_MAX_USD` of real cost, whichever comes first, and the overdraft does not apply to it: without that, a run whose calls never lower the balance could go on for ever.

## Credits given away

Sign-up bonus (100, after the email is verified), the Pro plan's 150 a month, and 50 to each side when a friend joins, for an account's first 5 friends.

## Not built yet

- Credits that expire.
- Paying by card or by subscription: a plan is bought 30 days at a time.

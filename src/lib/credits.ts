/**
 * Credits: what a creator spends on AI work.
 *
 *   allow()   before an AI call: is this account allowed to start it?
 *   Meter     during the call: collects what the models really used
 *   charge()  after it succeeded: prices the usage, writes the ledger, moves the balance
 *
 * A failed call is never charged. Balances are whole credits: the exact (fractional) price of
 * each call is added to users.credit_carry, and only whole credits move to users.credits, so
 * nothing is rounded up per call and the creator never sees decimals.
 *
 * Accounts with status "trial" pass allow() with any balance and are charged nothing; their use
 * is still written to the ledger (free = true) so the real cost stays visible.
 *
 * A preview run (see 15 seconds before paying) works the same way for one run: it is opened by
 * startPreview() for an account with no credits, once a month, and ends when its AI calls have
 * cost PREVIEW_MAX_USD.
 */
import type { Context } from "hono";
import { sql, tx } from "../db/sql";
import type { AITier } from "../shared/ai/contracts";
import type { CreditEntry, CreditSummary, Paged, User } from "../shared/api/types";
import { HttpError } from "./http";
import { formerAccounts } from "./delete-account";
import { page, type Asked } from "./page";
import { OVERDRAFT, PREVIEW_MAX_USD, PREVIEW_TIER, PRO_PLAN_DISCOUNT_PCT, SIGNUP_BONUS, creditsFor, textCostUsd, typicalCredits, type TokenUse } from "./pricing";

/** the edit this call belongs to (one id per run in the web app), from the X-Edity-Run header */
export function runOf(c: Context): string | undefined {
  const v = c.req.header("x-edity-run");
  return v && /^[\w-]{8,64}$/.test(v) ? v : undefined;
}

type RawUsage = { total_input_tokens?: number; total_cached_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number; total_tool_use_tokens?: number };
type OpenAIUsage = {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens?: number;
  output_tokens_details?: { reasoning_tokens?: number };
};

/** what one request used: model answers (tokens) and flat-priced items (pictures) */
export class Meter {
  uses: TokenUse[] = [];
  private flatUsd = 0;
  private flatModel: string | undefined;

  /** a Gemini Interactions answer; `usage` is its `usage` object */
  add(model: string, usage: unknown) {
    const u = (usage ?? {}) as RawUsage;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
    this.uses.push({
      model,
      // tool-use tokens (search results fed back to the model) bill as input
      input: n(u.total_input_tokens) + n(u.total_tool_use_tokens),
      cached: Math.min(n(u.total_cached_tokens), n(u.total_input_tokens)),
      // thinking bills as output
      output: n(u.total_output_tokens) + n(u.total_thought_tokens),
    });
  }
  /** an OpenAI Responses API answer; `output_tokens` already includes reasoning tokens */
  addOpenAI(model: string, usage: unknown) {
    const u = (usage ?? {}) as OpenAIUsage;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
    const input = n(u.input_tokens);
    this.uses.push({
      model,
      input,
      cached: Math.min(n(u.input_tokens_details?.cached_tokens), input),
      output: n(u.output_tokens),
    });
  }
  /** dispatches Gemini Interactions or OpenAI Responses usage into the same meter */
  addProvider(provider: "gemini" | "openai", model: string, usage: unknown) {
    if (provider === "openai") this.addOpenAI(model, usage);
    else this.add(model, usage);
  }
  /** a generateContent answer; `usage` is its `usageMetadata` */
  addContent(model: string, usage: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number } | undefined) {
    this.uses.push({
      model,
      input: usage?.promptTokenCount ?? 0,
      cached: Math.min(usage?.cachedContentTokenCount ?? 0, usage?.promptTokenCount ?? 0),
      output: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
    });
  }
  /** something with a flat price (one generated picture) */
  addUsd(usd: number, model?: string) {
    this.flatUsd += usd;
    this.flatModel = model ?? this.flatModel;
  }
  get usd() {
    return this.uses.reduce((s, u) => s + textCostUsd(u), this.flatUsd);
  }
  get input() {
    return this.uses.reduce((s, u) => s + u.input, 0);
  }
  get output() {
    return this.uses.reduce((s, u) => s + u.output, 0);
  }
  /** the model that cost the most here (for the ledger line) */
  get model() {
    const top = [...this.uses].sort((a, b) => textCostUsd(b) - textCostUsd(a))[0];
    return top?.model ?? this.flatModel;
  }
}

const NO_CREDITS = "เครดิตหมดแล้ว เติมเครดิตเพื่อให้ AI ทำงานต่อ ส่วนการตัดต่อเองใน Editor และเทมเพลตยังใช้ได้ตามปกติ";

/**
 * Throws unless `user` may start an AI call now: 403 (code "suspended") or 402 (code "credits").
 * A run that began with credits may finish below 0 (down to -OVERDRAFT), so the last credits
 * never leave a half-made clip behind; the next run needs a top-up.
 */
export async function allow(user: User, runId?: string, need = 1): Promise<void> {
  if (user.status === "suspended") throw new HttpError(403, "บัญชีนี้ถูกพักการใช้ AI ไว้ ติดต่อทีม Edity", "suspended");
  if (user.status === "trial" || user.credits >= need) return;
  if (need > 1) throw new HttpError(402, `ต้องใช้ ${need} เครดิต ตอนนี้มี ${Math.max(0, user.credits)} เครดิต`, "credits");
  if (runId) {
    // a free preview ends at its cost limit or after its two hours, and never gets the overdraft below:
    // its calls are written as free, so the credits would not go down and it could go on for ever
    const [preview] = await sql`
      select created_at > now() - interval '2 hours' as open,
        (select coalesce(sum(cost_usd), 0) from credit_ledger where user_id = ${user.id} and run_id = ${runId} and free) as usd
      from preview_runs where run_id = ${runId} and user_id = ${user.id}`;
    if (preview?.open && Number(preview.usd) < PREVIEW_MAX_USD) return;
    if (preview) throw new HttpError(402, "ตัวอย่างฟรีรอบนี้ใช้ครบแล้ว เติมเครดิตเพื่อตัดทั้งคลิป", "credits");
  }
  if (runId && user.credits > -OVERDRAFT) {
    const [started] = await sql`
      select 1 from credit_ledger
      where user_id = ${user.id} and run_id = ${runId} and created_at > now() - interval '30 minutes' limit 1`;
    if (started) return;
  }
  throw new HttpError(402, NO_CREDITS, "credits");
}

/* ---------------- see 15 seconds before paying ---------------- */

const PREVIEW_EVERY_DAYS = 30;

async function isPreview(userId: string, runId: string): Promise<boolean> {
  const [r] = await sql`select 1 from preview_runs where run_id = ${runId} and user_id = ${userId} and created_at > now() - interval '2 hours'`;
  return !!r;
}

/** the quality a run may use: a free preview is always cut in the cheaper mode */
export async function tierFor(userId: string, runId: string | undefined, asked: AITier): Promise<AITier> {
  return runId && (await isPreview(userId, runId)) ? PREVIEW_TIER : asked;
}

/** when the account may open its next free preview; null = now */
export async function nextPreviewAt(user: User): Promise<string | null> {
  const ids = [user.id, ...(await formerAccounts(sql, user.email))];
  const [r] = await sql`select max(created_at) + make_interval(days => ${PREVIEW_EVERY_DAYS}) as at from preview_runs where user_id in ${sql(ids)}`;
  return r?.at && new Date(r.at as string).getTime() > Date.now() ? new Date(r.at as string).toISOString() : null;
}

export async function startPreview(user: User, runId: string | undefined): Promise<void> {
  if (!runId) throw new HttpError(400, "ไม่พบรหัสงานตัดต่อ");
  if (user.status === "suspended") throw new HttpError(403, "บัญชีนี้ถูกพักการใช้ AI ไว้ ติดต่อทีม Edity", "suspended");
  if (!user.emailVerified) throw new HttpError(403, "ยืนยันอีเมลก่อนใช้ตัวอย่างฟรี", "verify");
  if (user.credits > 0 || user.status === "trial") throw new HttpError(400, "ยังมีเครดิตอยู่ ตัดทั้งคลิปได้เลย");
  await tx(async (q) => {
    await q`select id from users where id = ${user.id} for update`;
    const ids = [user.id, ...(await formerAccounts(q, user.email))];
    const [used] = await q`select run_id from preview_runs where user_id in ${q(ids)} and created_at > now() - make_interval(days => ${PREVIEW_EVERY_DAYS}) limit 1`;
    if (used && used.run_id !== runId) throw new HttpError(402, "ใช้ตัวอย่างฟรีของเดือนนี้ไปแล้ว เติมเครดิตเพื่อตัดทั้งคลิป", "credits");
    if (!used) await q`insert into preview_runs (run_id, user_id) values (${runId}, ${user.id}) on conflict do nothing`;
  });
}

/**
 * Prices what `meter` collected and takes it from the account. Never throws: the work is
 * already done, so a bookkeeping error is logged instead of failing the creator's request.
 * `ref` makes it safe to call twice for the same piece of work (a retried queue step).
 * `flat` is a fixed price in credits, shown to the creator before they press the button.
 */
export async function charge(userId: string, o: { kind: string; meter: Meter; runId?: string | null; ref?: string; tier?: AITier; flat?: number }): Promise<void> {
  const usd = o.meter.usd;
  if (!(usd > 0) && !o.flat) return;
  try {
    await tx(async (q) => {
      if (o.ref) {
        const [dup] = await q`select 1 from credit_ledger where ref = ${o.ref}`;
        if (dup) return;
      }
      const [u] = await q`select status, credits, credit_carry, plan, plan_until from users where id = ${userId} for update`;
      if (!u) return;
      const preview = !!o.runId && Number(u.credits) <= 0 && (await q`select 1 from preview_runs where run_id = ${o.runId} and user_id = ${userId}`).length > 0;
      const free = u.status === "trial" || preview;
      const proPlan = u.plan === "pro" && (!u.plan_until || Date.parse(String(u.plan_until)) > Date.now());
      const amount = o.flat ?? Math.round(creditsFor(usd, { tier: o.tier, proPlan }) * 10_000) / 10_000;
      const discountApplied = !o.flat && o.tier === "pro" && proPlan && PRO_PLAN_DISCOUNT_PCT > 0;
      const note = o.tier ? (discountApplied ? `tier:pro (-${PRO_PLAN_DISCOUNT_PCT}% Pro)` : `tier:${o.tier}`) : null;
      let credits = Number(u.credits);
      let charged = 0;
      if (!free && o.flat) {
        charged = o.flat;
        credits -= charged;
        await q`update users set credits = ${credits} where id = ${userId}`;
      } else if (!free) {
        const total = Number(u.credit_carry) + amount;
        charged = Math.floor(total + 1e-9);
        credits -= charged;
        await q`update users set credits = ${credits}, credit_carry = ${Math.max(0, total - charged)} where id = ${userId}`;
      }
      await q`
        insert into credit_ledger (user_id, kind, run_id, ref, amount, charged, balance, free, model, input_tokens, output_tokens, cost_usd, note)
        values (${userId}, ${o.kind}, ${o.runId ?? null}, ${o.ref ?? null}, ${-amount}, ${-charged}, ${credits}, ${free},
                ${o.meter.model ?? null}, ${o.meter.input}, ${o.meter.output}, ${usd}, ${note})`;
    });
  } catch (e) {
    console.error(`[credits] could not charge ${userId} for ${o.kind} ($${usd.toFixed(4)}):`, e instanceof Error ? e.message : e);
  }
}

/** the free credits of a new account, given once, when its email is verified. Returns true if given now. */
export async function grantSignupBonus(userId: string): Promise<boolean> {
  if (SIGNUP_BONUS <= 0) return false;
  return tx(async (q) => {
    const [u] = await q`
      update users set credits = credits + ${SIGNUP_BONUS}, signup_bonus_at = now()
      where id = ${userId} and signup_bonus_at is null and email_verified
      returning credits, email`;
    if (!u) return false;
    // signed up again with the address of a deleted account: the bonus was given then
    if ((await formerAccounts(q, String(u.email))).length) {
      await q`update users set credits = credits - ${SIGNUP_BONUS} where id = ${userId}`;
      return false;
    }
    await q`insert into credit_ledger (user_id, kind, amount, charged, balance, note)
            values (${userId}, 'grant', ${SIGNUP_BONUS}, ${SIGNUP_BONUS}, ${u.credits}, 'เครดิตต้อนรับสมาชิกใหม่')`;
    return true;
  });
}

export async function summary(user: User, runId?: string): Promise<CreditSummary> {
  const [u] = await sql`select credits, status, plan, plan_until from users where id = ${user.id}`;
  const proPlan = u ? u.plan === "pro" && (!u.plan_until || Date.parse(String(u.plan_until)) > Date.now()) : user.plan === "pro";
  const out: CreditSummary = {
    credits: Number(u?.credits ?? user.credits),
    status: (u?.status ?? user.status) as User["status"],
    free: (u?.status ?? user.status) === "trial",
    typical: typicalCredits({ proPlan }),
    proDiscountPct: PRO_PLAN_DISCOUNT_PCT,
  };
  if (runId) {
    const [r] = await sql`select coalesce(sum(-charged), 0) as spent, coalesce(sum(-amount), 0) as worth from credit_ledger where user_id = ${user.id} and run_id = ${runId} and kind <> 'grant'`;
    // a trial run shows what it would have cost
    out.runSpent = out.free ? Math.round(Number(r?.worth ?? 0)) : Number(r?.spent ?? 0);
  }
  return out;
}

/** what a run was, from the kinds of calls in it */
function label(kinds: string[]): string {
  const has = (k: string) => kinds.includes(k);
  if (has("grant")) return "grant";
  if (has("plan") || has("analyze") || has("review")) return "clip";
  if (has("template")) return "template";
  if (has("revise")) return "revise";
  if (has("image") || has("search")) return "image";
  if (has("style-reference")) return "style";
  if (has("match")) return "match";
  if (has("script")) return "script";
  if (has("hooks")) return "hooks";
  if (has("lemon8")) return "lemon8";
  if (has("brief") || has("proposal")) return "writing";
  return "other";
}

/** newest first; the calls of one edit are folded into one line */
export async function history(userId: string, ask: Asked = {}): Promise<Paged<CreditEntry>> {
  const { rows, ...more } = await page(ask, {
    name: "credits",
    max: 40,
    select: sql`*`,
    from: sql`(
      select coalesce(run_id, 'e' || id::text) as key, min(created_at) as at, sum(charged) as charged, sum(amount) as amount,
             bool_or(free) as free, array_agg(distinct kind) as kinds, max(note) as note
      from credit_ledger where user_id = ${userId}
      group by 1) h`,
    order: [
      { by: sql`h.at`, type: "time", desc: true },
      { by: sql`h.key`, type: "text" },
    ],
  });
  const items = rows.map((r) => ({
    id: String(r.key),
    at: new Date(r.at as string).toISOString(),
    what: label(r.kinds as string[]),
    credits: r.free ? Math.round(Number(r.amount)) : Number(r.charged),
    free: !!r.free,
    ...(r.note ? { note: String(r.note) } : {}),
  }));
  return { items, ...more };
}

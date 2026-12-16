/**
 * Invite a friend: every account has a code (ED + 6 characters). A friend who signs up with it
 * and verifies their email gives both sides credits, for the first few friends only.
 *
 * Against farming: only an account made in the last CLAIM_DAYS days can use a code, once; nothing
 * is given before its email is verified; and the inviter's row is locked while their count is
 * checked, so many friends at the same moment cannot slip past the limit.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { originAllowed } from "../env";
import { requireUser, type Env } from "../lib/auth";
import { formerAccounts } from "../lib/delete-account";
import { bad, id, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import type { ReferralSummary } from "../shared/api/types";

const BONUS = 50;
const MAX_FRIENDS = 5;
const CLAIM_DAYS = 14;

async function codeOf(q: Q, userId: string): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const [u] = await q`select referral_code from users where id = ${userId}`;
    if (u?.referral_code) return String(u.referral_code);
    const code = `ED${randomBytes(3).toString("hex").toUpperCase()}`;
    await q`
      update users set referral_code = ${code}
      where id = ${userId} and referral_code is null and not exists (select 1 from users where referral_code = ${code})`;
  }
  throw new Error("could not make a referral code");
}

async function give(q: Q, userId: string, ref: string, amount: number, note: string) {
  const [u] = await q`update users set credits = credits + ${amount}, updated_at = now() where id = ${userId} returning credits`;
  if (u) await q`insert into credit_ledger (user_id, kind, ref, amount, charged, balance, note) values (${userId}, 'grant', ${ref}, ${amount}, ${amount}, ${u.credits}, ${note})`;
}

/** gives both sides their credits once the friend's email is verified; safe to call again and again */
export async function settlePendingReferral(refereeId: string): Promise<number> {
  // the usual case, with no lock taken: nothing is waiting
  const [waiting] = await sql`select referrer_id from referrals where referee_id = ${refereeId} and status = 'pending'`;
  if (!waiting) return 0;
  const referrerId = String(waiting.referrer_id);
  return tx(async (q) => {
    // always in the same order, so two friends of each other cannot wait for one another
    await q`select id from users where id in ${q([referrerId, refereeId])} order by id for update`;
    const [ref] = await q`
      select r.id, r.bonus_credits from referrals r join users u on u.id = r.referee_id
      where r.referee_id = ${refereeId} and r.status = 'pending' and u.email_verified for update of r`;
    if (!ref) return 0;
    const [{ n }] = await q`select count(*)::int as n from referrals where referrer_id = ${referrerId} and status = 'rewarded'`;
    if (n >= MAX_FRIENDS) return 0;
    const bonus = Number(ref.bonus_credits);
    await q`update referrals set status = 'rewarded', rewarded_at = now() where id = ${String(ref.id)}`;
    await give(q, refereeId, `ref:in:${ref.id}`, bonus, "โบนัสสมัครจากลิงก์เพื่อน");
    await give(q, referrerId, `ref:out:${ref.id}`, bonus, "โบนัสชวนเพื่อน");
    return bonus;
  });
}

export const referrals = new Hono<Env>()
  .get("/me", async (c) => {
    try {
      const u = requireUser(c);
      const code = await codeOf(sql, u.id);
      const [stats] = await sql`
        select count(*) filter (where status = 'rewarded')::int as rewarded, count(*) filter (where status = 'pending')::int as pending,
               coalesce(sum(bonus_credits) filter (where status = 'rewarded'), 0)::int as earned
        from referrals where referrer_id = ${u.id}`;
      // the web app that asked is the one the link should open
      const origin = c.req.header("origin");
      const base = (process.env.WEB_URL || (origin && originAllowed(origin) ? origin : "https://www.edityaicreate.com")).replace(/\/+$/, "");
      const out: ReferralSummary = {
        code,
        link: `${base}/auth/sign-up?ref=${code}`,
        bonusCredits: BONUS,
        maxReferrals: MAX_FRIENDS,
        rewardedCount: stats.rewarded,
        pendingCount: stats.pending,
        totalCreditsEarned: stats.earned,
      };
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/claim", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { code?: string };
      const code = str(b.code, 24).toUpperCase();
      if (!/^ED[0-9A-F]{6}$/.test(code)) throw bad("รหัสชวนเพื่อนไม่ถูกต้อง");
      if (!(await underDailyLimit(`user:${u.id}`, "referral-claim", 10))) throw bad("ลองหลายครั้งเกินไป ลองใหม่พรุ่งนี้");
      const [me] = await sql`select (created_at < now() - make_interval(days => ${CLAIM_DAYS})) as old, (select 1 from referrals r where r.referee_id = users.id) as used from users where id = ${u.id}`;
      if (!me?.used) {
        if (me?.old) throw bad(`ใช้รหัสชวนเพื่อนได้ภายใน ${CLAIM_DAYS} วันหลังสมัคร`);
        const [referrer] = await sql`select id from users where referral_code = ${code}`;
        if (!referrer) throw bad("ไม่พบรหัสชวนเพื่อนนี้");
        if ((await formerAccounts(sql, u.email)).length) throw bad("รหัสชวนเพื่อนใช้ได้กับคนที่สมัครครั้งแรกเท่านั้น");
        if (referrer.id === u.id) throw bad("ใช้รหัสของตัวเองไม่ได้");
        const [{ n }] = await sql`select count(*)::int as n from referrals where referrer_id = ${String(referrer.id)} and status = 'rewarded'`;
        if (n >= MAX_FRIENDS) throw bad("รหัสนี้ใช้ครบจำนวนแล้ว");
        await tx(async (q) => {
          await q`
            insert into referrals (id, referrer_id, referee_id, code, status, bonus_credits)
            values (${id("ref")}, ${String(referrer.id)}, ${u.id}, ${code}, 'pending', ${BONUS}) on conflict (referee_id) do nothing`;
          await q`update users set referred_by = ${code} where id = ${u.id} and referred_by is null`;
        });
      }
      return c.json({ ok: true, rewardedCredits: u.emailVerified ? await settlePendingReferral(u.id) : 0 });
    } catch (e) {
      return toResponse(e);
    }
  });

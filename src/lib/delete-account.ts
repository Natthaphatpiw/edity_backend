/**
 * Deleting an account (POST /v1/me/delete).
 *
 * The `users` and `creators` rows stay, emptied: foreign keys cascade from them, so removing one
 * would take the other side's orders, reviews and the record of paid money along. Without
 * sessions and sign-in methods nobody can get into the account again, and its email address is
 * free to sign up with.
 *
 * Kept, without a name: orders with their chat and files, payments and slips, payouts, the credit
 * ledger, and the review rooms of finished orders (that is where the buyer opens the clip they paid for).
 */
import { blobPath, blobPathname, deleteFolder } from "./blob";
import { forgetChannel, handIn } from "./channel";
import { sql, tx, type Q } from "../db/sql";
import { HttpError } from "./http";
import { hmac } from "./secret";
import type { User } from "../shared/api/types";

const GONE = "ผู้ใช้ที่ลบบัญชี";

/** a one-way mark of an address, kept in the emptied row: deleting an account must not earn the new-member credits again */
const markOf = (email: string) => Buffer.from(hmac("deleted", email.trim().toLowerCase()), "base64url").toString("hex").slice(0, 24);

/** deleted accounts that had this (verified) address: what is free once per person was already given to them */
export async function formerAccounts(q: Q, email: string): Promise<string[]> {
  const rows = await q`select id from users where email like ${`deleted+%.${markOf(email)}@deleted.invalid`}`;
  return rows.map((r) => String(r.id));
}

export async function deleteAccount(me: User): Promise<void> {
  const { templates, keep, tiktok } = await tx(async (q) => {
    const [u] = await q`select email, email_verified, creator_id, credits from users where id = ${me.id} for update`;
    if (!u) throw new HttpError(401, "กรุณาเข้าสู่ระบบก่อน");
    const email = String(u.email);
    const cr = u.creator_id ? String(u.creator_id) : "";
    await refuseWhileOpen(q, me.id, cr);

    /* only theirs */
    await q`delete from auth_sessions where user_id = ${me.id}`;
    await q`delete from auth_accounts where user_id = ${me.id}`;
    await q`delete from auth_verifications where right(identifier, ${email.length + 5}) = ${`-otp-${email}`}`;
    await q`delete from creator_memory where user_id = ${me.id}`;
    await q`delete from style_profiles where user_id = ${me.id}`;
    await q`delete from saved_creators where user_id = ${me.id} or creator_id = ${cr}`;
    await q`delete from saved_templates where user_id = ${me.id}`;
    await q`delete from planner_items where user_id = ${me.id}`;
    await q`delete from projects where user_id = ${me.id}`;
    await q`delete from project_media where user_id = ${me.id}`;
    await q`delete from notices where user_id = ${me.id}`;
    const tiktok = await forgetChannel(q, me.id);
    await q`delete from ai_jobs where user_id = ${me.id}`;
    await q`delete from blocks where user_id = ${me.id} or blocked_user_id = ${me.id}`;
    // what they reported stays for the admins, without their own words; what others reported about them, without their name
    await q`update reports set note = '' where reporter_id = ${me.id}`;
    await q`update reports set content = jsonb_build_object('title', ${GONE}::text, 'text', case when target = 'user' then '' else content->>'text' end) where reported_user_id = ${me.id}`;
    await q`delete from referrals where status = 'pending' and (referrer_id = ${me.id} or referee_id = ${me.id})`;
    await q`
      delete from review_links r where owner_id = ${me.id}
        and not exists (select 1 from orders o where o.id = r.order_id and o.status = 'completed')`;
    await q`delete from creator_videos where user_id = ${me.id}`;
    await q`update site_events set user_id = null where user_id = ${me.id}`;
    await q`update profile_views set viewer_user_id = null, viewer_company = '' where viewer_user_id = ${me.id}`;
    await q`update review_comments set author_name = ${GONE}, author_email = '' where author_email = ${email}`;

    /* what they sold or offered */
    const templates = (await q`delete from templates where author_id = ${me.id} returning id`).map((t) => String(t.id));
    // a sold pack is already in its buyers' styles; the row stays for the sale, like DELETE /v1/style-packs/:id
    await q`delete from style_packs p where author_id = ${me.id} and not exists (select 1 from style_pack_purchases s where s.pack_id = p.id)`;
    await q`
      update style_packs set status = 'draft', author_name = ${GONE}, author_handle = '', sample_before = '', sample_after = ''
      where author_id = ${me.id}`;

    /* as a creator */
    if (cr) {
      const sent = await q`delete from proposals where creator_id = ${cr} and status <> 'accepted' returning job_id`;
      const jobs = sent.map((p) => String(p.job_id));
      if (jobs.length) await q`update jobs set proposal_count = greatest(0, proposal_count - 1) where id in ${q(jobs)}`;
      await q`delete from media_inquiries where creator_id = ${cr}`;
      await q`delete from profile_views where creator_id = ${cr}`;
      await q`delete from deal_invites where creator_id = ${cr} and order_id is null`;
      await q`delete from campaign_members where creator_id = ${cr} and order_id is null`;
      await q`delete from services s where creator_id = ${cr} and not exists (select 1 from orders o where o.service_id = s.id)`;
      await q`update services set status = 'paused' where creator_id = ${cr}`;
      await q`
        update orders set creator_name = ${GONE}, review_token = case when status = 'completed' then review_token end
        where creator_id = ${cr}`;
      await q`
        update creators set
          name = ${GONE}, handle = ${`deleted.${cr}`}, bio = '', tagline = '', city = '', avatar = null, categories = '[]', platforms = '[]',
          styles = '[]', deal_types = '[]', portfolio = '[]', audience = '{}', contact = '{}', media_kit = '{}', tax_info = '{}',
          rate_from = 0, availability = 'closed', verified = false, boost_until = null, status = 'draft', updated_at = now()
        where id = ${cr}`;
    }

    /* as an employer */
    await q`delete from jobs j where owner_id = ${me.id} and not exists (select 1 from orders o where o.job_id = j.id)`;
    await q`update jobs set status = 'closed', brand_name = ${GONE}, featured_until = null where owner_id = ${me.id}`;
    await q`delete from campaigns c where employer_user_id = ${me.id} and not exists (select 1 from orders o where o.campaign_id = c.id)`;
    await q`update campaigns set status = 'completed', brand_name = ${GONE} where employer_user_id = ${me.id}`;
    // only rehearsals with a sample creator can still be open here
    await q`
      update orders set status = 'cancelled', auto_at = null
      where buyer_id = ${me.id} and status not in ('completed', 'cancelled', 'refunded')`;
    await q`update reviews set buyer_name = ${GONE} where order_id in (select id from orders where buyer_id = ${me.id})`;
    await q`update review_links set approved_by = ${GONE} where approved_by is not null and order_id in (select id from orders where buyer_id = ${me.id})`;
    await q`update deal_invites set client_name = ${GONE} where order_id in (select id from orders where buyer_id = ${me.id})`;
    await q`update orders set buyer_name = ${GONE} where buyer_id = ${me.id}`;
    await q`delete from employers where user_id = ${me.id}`;

    /* the account itself */
    await q`update payment_orders set status = 'cancelled' where user_id = ${me.id} and status = 'pending'`;
    if (u.credits)
      await q`
        insert into credit_ledger (user_id, kind, amount, charged, balance, note)
        values (${me.id}, 'grant', ${-u.credits}, ${-u.credits}, 0, 'ลบบัญชี')`;
    await q`
      update users set
        name = ${GONE}, email = ${`deleted+${me.id}${u.email_verified ? `.${markOf(email)}` : ""}@deleted.invalid`}, email_verified = false, image = null,
        credits = 0, credit_carry = 0, plan = 'free', plan_until = null, is_admin = false, referral_code = null, updated_at = now()
      where id = ${me.id}`;

    const kept = [
      ...(await q`select video_url as a, preview_url as b from review_links where owner_id = ${me.id}`),
      ...(await q`select slip_url as a, null as b from payment_orders where user_id = ${me.id} and slip_url is not null`),
    ];
    return { templates, tiktok, keep: new Set(kept.flatMap((r) => [r.a, r.b]).map((x) => (x ? blobPathname(String(x)) : null))) };
  });

  await handIn(tiktok);
  // after the commit: a file that could not be deleted does not bring the account back
  for (const kind of ["images", "videos", "projects", "previews", "docs", "ai-made"]) await deleteFolder(blobPath(kind, me.id), keep);
  for (const t of templates) await deleteFolder(blobPath("templates", t));
}

async function refuseWhileOpen(q: Q, userId: string, creatorId: string) {
  const [w] = await q`
    select (select count(*)::int from orders o join creators c on c.id = o.creator_id
            where (o.buyer_id = ${userId} or o.creator_id = ${creatorId}) and o.status not in ('completed', 'cancelled', 'refunded')
              and not (c.demo and c.user_id is null)) as orders,
           (select count(*)::int from payouts where user_id = ${userId} and status = 'pending') as payouts,
           (select count(*)::int from payment_orders where user_id = ${userId} and (status = 'review' or refund_thb > refunded_thb)) as payments`;
  if (w.orders) throw new HttpError(400, `มีงานที่ยังไม่จบ ${w.orders} งาน ทำให้จบหรือยกเลิกก่อน แล้วจึงลบบัญชีได้`, "orders");
  if (w.payouts) throw new HttpError(400, "มีเงินที่ Edity ยังไม่ได้โอนให้คุณ รอให้โอนครบก่อน แล้วจึงลบบัญชีได้", "money");
  if (w.payments) throw new HttpError(400, "มีการชำระเงินที่กำลังตรวจสลิป หรือรอโอนคืนให้คุณ รอให้เสร็จก่อน แล้วจึงลบบัญชีได้", "money");
}

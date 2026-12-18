/**
 * Taking reported content down, and putting it back (routes/admin-reports.ts). Nothing is deleted:
 * a service, job post, review, template or style pack gets `removed_at`, and a message gets `removedAt`
 * inside its order.
 * The owner's own status is left alone, so a restore brings it back the way they left it.
 *
 * Hidden from everyone but the owner: lists, pages, counts, AI match and the media kit leave it out,
 * and its page answers "not found". The other side of a chat does not get the message any more.
 * The owner gets it with `removedAt` and cannot sell or publish it again.
 *
 * What stops: new orders, offers and invites from it, and paying for an order made from it that has
 * not started (`sourceRemoved`). Such an order is not cancelled, because a restore must bring it back.
 * Money that still arrives for one (a slip sent before) does not start it: the order is cancelled and the
 * money goes back (lib/payments.ts). A template or style pack cannot be opened, bought or taken any more.
 * What goes on: every order that is already paid, with its brief and its steps, and a template or pack
 * for whoever opened or bought it before.
 */
import { sql, type Q } from "../db/sql";
import { byKey, CREATORS, ORDERS, REVIEWS, save } from "../db/tables";
import { HttpError, now } from "./http";
import type { Order, OrderMessage, RemovableTarget, User } from "../shared/api/types";

type Fragment = ReturnType<typeof sql>;

/* ---------------- what others see ---------------- */

/** SQL: a service people can find and buy; `s` is the table's alias */
export const listed = (s = "s") => sql`(${sql(s)}.status = 'published' and ${sql(s)}.removed_at is null)`;
/** SQL: a job post that takes offers; `j` is the table's alias */
export const hiring = (j = "j") => sql`(${sql(j)}.status = 'open' and ${sql(j)}.removed_at is null)`;
/** SQL: a review the viewer may read: their own stays theirs (alias `r`) */
export const reviewStands = (viewer: Pick<User, "id"> | null) =>
  viewer ? sql`(r.removed_at is null or exists (select 1 from orders o where o.id = r.order_id and o.buyer_id = ${viewer.id}))` : sql`r.removed_at is null`;

/** SQL: the service or job post an order was made from is taken down; `o` is the orders table's alias */
export const sourceRemoved = (o = "orders"): Fragment => sql`(
  exists (select 1 from services x where x.id = ${sql(o)}.service_id and x.removed_at is not null)
  or exists (select 1 from jobs x where x.id = ${sql(o)}.job_id and x.removed_at is not null))`;
/** SQL: the public post of a campaign is taken down; `cp` is the campaigns table's alias */
export const postRemoved = (cp = "cp"): Fragment => sql`exists (select 1 from jobs x where x.id = ${sql(cp)}.job_id and x.removed_at is not null)`;

export async function madeFromRemoved(q: Q, o: { serviceId?: string; jobId?: string }): Promise<boolean> {
  if (!o.serviceId && !o.jobId) return false;
  const [r] = await q`
    select exists (select 1 from services where id = ${o.serviceId ?? ""} and removed_at is not null)
        or exists (select 1 from jobs where id = ${o.jobId ?? ""} and removed_at is not null) as removed`;
  return !!r?.removed;
}

/** a message the reader gets: one an admin took down is left only to whoever wrote it */
export const messageStands = (wrote: (who: "buyer" | "creator") => boolean) => (m: OrderMessage) => !m.removedAt || (m.from !== "system" && wrote(m.from));

/** the chat and review of an order as one side gets them: what an admin took down is left only to whoever wrote it */
export function withoutRemoved(o: Order, wrote: (who: "buyer" | "creator") => boolean): Pick<Order, "messages" | "review"> {
  return {
    messages: o.messages.filter(messageStands(wrote)),
    review: o.review?.removedAt && !wrote("buyer") ? undefined : o.review,
  };
}

export const removedSource = () => new HttpError(403, "ชำระงานนี้ไม่ได้ เพราะทีม Edity นำบริการหรือประกาศของงานนี้ออกแล้ว ยกเลิกออเดอร์นี้ได้เลย", "removed");
export const removedPost = () => new HttpError(403, "ทีม Edity นำประกาศงานนี้ออกแล้ว จ้างหรือรับคนเพิ่มจากประกาศนี้ไม่ได้", "removed");
/** for the owner of a template or a style pack who wants to change it */
export const removedWork = (what: string) => new HttpError(403, `ทีม Edity นำ${what}นี้ออกแล้ว แก้ไขหรือเผยแพร่ไม่ได้`, "removed");
export const removedService = () => new HttpError(403, "ทีม Edity นำบริการนี้ออกแล้ว แก้ไขหรือเปิดขายไม่ได้", "removed");

/* ---------------- an admin's decision ---------------- */

const TABLES = { service: "services", job: "jobs", template: "templates", style_pack: "style_packs" } as const;
const gone = () => new HttpError(404, "เจ้าของลบเนื้อหานี้ไปแล้ว");

/** takes one thing down (`down`) or puts it back, inside a transaction. True when that changed anything */
export async function setRemoved(q: Q, what: { target: RemovableTarget; id: string; orderId?: string }, down: boolean): Promise<boolean> {
  const at = down ? now() : undefined;
  switch (what.target) {
    case "service":
    case "job":
    case "template":
    case "style_pack": {
      const t = q(TABLES[what.target]);
      const [row] = await q`select removed_at from ${t} where id = ${what.id} for update`;
      if (!row) throw gone();
      if (!!row.removed_at === down) return false;
      await q`update ${t} set removed_at = ${at ?? null} where id = ${what.id}`;
      return true;
    }
    case "message": {
      const o = await byKey(q, ORDERS, what.orderId, true);
      const m = o?.messages.find((x) => x.id === what.id);
      if (!o || !m) throw gone();
      if (!!m.removedAt === down) return false;
      m.removedAt = at;
      await save(q, ORDERS, o);
      return true;
    }
    case "review": {
      // the order first: whoever writes a review locks it before the profile and the service it counts for
      const orderId = (await byKey(q, REVIEWS, what.id))?.orderId;
      const o = await byKey(q, ORDERS, orderId, true);
      const r = await byKey(q, REVIEWS, what.id, true);
      if (!r) throw gone();
      if (!!r.removedAt === down) return false;
      await save(q, REVIEWS, { ...r, removedAt: at });
      if (o?.review) {
        o.review.removedAt = at;
        await save(q, ORDERS, o);
      }
      const cr = await byKey(q, CREATORS, r.creatorId, true);
      await recount(q, "creators", r.creatorId, r.rating, down, !!cr?.demo);
      if (r.serviceId) await recount(q, "services", r.serviceId, r.rating, down, !!cr?.demo);
      return true;
    }
  }
}

/** the stars of a profile or a service without the review that went, or with the one that came back */
async function recount(q: Q, table: "creators" | "services", id: string, rating: number, down: boolean, sample: boolean) {
  // locked first, so the count below also has a review that was written meanwhile
  await q`select 1 from ${q(table)} where id = ${id} for update`;
  // a sample profile came with a number of reviews that have no rows: take this one out of its average, or add it
  if (sample)
    await q`
      update ${q(table)} set
        rating = case when ${down} and review_count <= 1 then 0
          else round(least(5, greatest(0, case when ${down} then (rating * review_count - ${rating}) / (review_count - 1) else (rating * review_count + ${rating}) / (review_count + 1) end))::numeric, 1)::float8 end,
        review_count = greatest(0, review_count + ${down ? -1 : 1})
      where id = ${id}`;
  else
    await q`
      update ${q(table)} t set (rating, review_count) = (
        select coalesce(round(avg(r.rating)::numeric, 1), 0)::float8, count(*)::int
        from reviews r where ${table === "creators" ? q`r.creator_id` : q`r.service_id`} = t.id and r.removed_at is null)
      where t.id = ${id}`;
}

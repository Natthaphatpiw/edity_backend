/**
 * Blocking: two accounts stop seeing each other. One row in `blocks` is enough, whoever made it.
 *
 * What it hides from both: creator profiles, services, jobs, offers, campaign invites and
 * applications, deal links, and the chat of every order they share. What it stops: new messages,
 * new offers, invites and orders between them, and paying for an order that has not started.
 *
 * What goes on: an order that is already paid. Money is held for it, so both still see the order
 * and press its steps; only its chat and contact details are closed.
 *
 * The blocked side is never told: what is hidden reads as "not found", and a closed chat says only
 * that it is closed.
 */
import { sql, type Q } from "../db/sql";
import { bad, HttpError, id } from "./http";
import type { Ctx } from "./orders";
import { sourceRemoved } from "./takedown";
import type { User } from "../shared/api/types";

type Fragment = ReturnType<typeof sql>;
/** which of a person's names the blocker knows them by */
export type SeenAs = "creator" | "employer";

/** SQL condition for lists: the account in `col` and the viewer have not blocked each other. A row with no account passes, and so does every row when signed out */
export const unblocked = (viewer: Pick<User, "id"> | null, col: Fragment) =>
  viewer
    ? sql`coalesce(${col}, '') <> all (array(
        select blocked_user_id from blocks where user_id = ${viewer.id}
        union all select user_id from blocks where blocked_user_id = ${viewer.id}))`
    : sql`true`;

/** for counts of what waits for a buyer: an order that a block or a takedown stopped before payment waits for nobody */
export const payable = (viewer: Pick<User, "id">) =>
  sql`(status <> 'awaiting_payment' or (${unblocked(viewer, sql`(select user_id from creators where id = orders.creator_id)`)} and not ${sourceRemoved()}))`;

/** `mine` is the viewer's own block, which they can undo */
export async function blockBetween(q: Q, viewerId: string | undefined, otherId: string | undefined): Promise<{ closed: boolean; mine?: string }> {
  if (!viewerId || !otherId || viewerId === otherId) return { closed: false };
  const rows = await q`
    select id, user_id from blocks
    where (user_id = ${viewerId} and blocked_user_id = ${otherId}) or (user_id = ${otherId} and blocked_user_id = ${viewerId})`;
  const mine = rows.find((r) => r.user_id === viewerId);
  return { closed: rows.length > 0, ...(mine ? { mine: String(mine.id) } : {}) };
}
export const areBlocked = async (q: Q, a: string | undefined, b: string | undefined) => (await blockBetween(q, a, b)).closed;

/** the two sides of an order have blocked each other */
export const chatClosed = (q: Q, { o, c }: Ctx) => areBlocked(q, o.buyerId, c?.userId);
export const closedChat = () => new HttpError(403, "แชตนี้ปิดอยู่ ส่งข้อความหากันไม่ได้", "blocked");

export async function block(q: Q, me: User, otherId: string, seenAs: SeenAs) {
  if (otherId === me.id) throw bad("บล็อกตัวเองไม่ได้");
  await q`
    insert into blocks (id, user_id, blocked_user_id, seen_as) values (${id("blk")}, ${me.id}, ${otherId}, ${seenAs})
    on conflict (user_id, blocked_user_id) do nothing`;
}

/**
 * What the Edity team tells a person about something they posted (GET /v1/me/notices). One is written
 * when it is taken down, and one when it is put back after they had read that.
 */
import type { Q } from "../db/sql";
import { id } from "./http";
import type { Notice, RemovableTarget, ReportReason } from "../shared/api/types";

/** what it is called to its owner, and where they find it */
async function nameOf(q: Q, target: RemovableTarget, key: string, orderId?: string): Promise<{ title: string; path?: string }> {
  const one = async (rows: Promise<readonly Record<string, unknown>[]>, path: (r: Record<string, unknown>) => string | undefined) => {
    const [r] = await rows;
    return r ? { title: String(r.title), path: path(r) } : { title: "" };
  };
  switch (target) {
    case "job":
      return one(q`select title from jobs where id = ${key}`, () => `/jobs/${key}`);
    case "service":
      return one(q`select title from services where id = ${key}`, () => `/hire/services/${key}`);
    case "template":
      return one(q`select title from templates where id = ${key}`, () => `/templates/${key}`);
    case "style_pack":
      return one(q`select title from style_packs where id = ${key}`, () => "/templates?tab=styles");
    case "message":
      return one(q`select title from orders where id = ${orderId ?? ""}`, () => `/orders/${orderId}`);
    case "review":
      return one(q`select o.title, o.id from reviews r join orders o on o.id = r.order_id where r.id = ${key}`, (r) => `/orders/${String(r.id)}`);
  }
}

export async function tellOwner(q: Q, ownerId: string | null, what: { target: RemovableTarget; id: string; orderId?: string }, down: boolean, reason?: ReportReason) {
  if (!ownerId) return;
  if (!down) {
    // put back before they saw it was gone: there is nothing to tell
    const unread = await q`delete from notices where user_id = ${ownerId} and target = ${what.target} and target_id = ${what.id} and kind = 'takedown' and read_at is null returning id`;
    if (unread.length) return;
  }
  const { title, path } = await nameOf(q, what.target, what.id, what.orderId);
  await q`
    insert into notices (id, user_id, kind, target, target_id, title, reason, path)
    values (${id("ntc")}, ${ownerId}, ${down ? "takedown" : "restore"}, ${what.target}, ${what.id}, ${title}, ${down ? (reason ?? null) : null}, ${path ?? null})`;
}

export const noticeView = (r: Record<string, unknown>): Notice => ({
  id: String(r.id),
  at: new Date(r.created_at as string).toISOString(),
  kind: r.kind as Notice["kind"],
  target: r.target as RemovableTarget,
  title: String(r.title),
  ...(r.reason ? { reason: r.reason as ReportReason } : {}),
  ...(r.path ? { path: String(r.path) } : {}),
});

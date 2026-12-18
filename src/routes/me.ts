/**
 * /v1/me: the signed-in account as a whole (the AI's memory has its own route, /v1/me/memory).
 *
 *   GET  /waiting   what needs an answer from this person, for the badges of the apps
 *   POST /delete    deletes the account for good: see lib/delete-account.ts for what stays and why
 */
import { Hono } from "hono";
import { sql } from "../db/sql";
import { register, unregister, retire } from "../lib/push";
import { requireUser, bearer, type Env } from "../lib/auth";
import { deleteAccount } from "../lib/delete-account";
import { bad, HttpError, toResponse } from "../lib/http";
import { payable, unblocked } from "../lib/safety";
import { hiring, postRemoved } from "../lib/takedown";
import type { WaitingCounts } from "../shared/api/types";

export const me = new Hono<Env>()
  .post("/devices/retire", async c => {
    try { return c.json(await retire(await c.req.json().catch(() => null))); }
    catch (e) { return toResponse(e instanceof HttpError ? e : new HttpError(503, "Device removal unavailable")); }
  })
  .put("/devices", async c => {
    try { return c.json(await register(requireUser(c).id, bearer(c)!, await c.req.json().catch(() => null))); }
    catch (e) { return toResponse(e instanceof HttpError ? e : new HttpError(503, "Device registration unavailable")); }
  })
  .delete("/devices", async c => {
    try { return c.json(await unregister(requireUser(c).id, bearer(c)!, await c.req.json().catch(() => null))); }
    catch (e) { return toResponse(e instanceof HttpError ? e : new HttpError(503, "Device removal unavailable")); }
  })
  /** the same counts as the two overviews (/v1/hub/overview, /v1/employer/overview) */
  .get("/waiting", async (c) => {
    try {
      const u = requireUser(c);
      const cr = u.creatorId ?? "";
      const [w] = await sql`
        select (select count(*)::int from orders where creator_id = ${cr} and status in ('in_progress', 'revision_requested', 'draft_approved')) as hub,
               (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'draft_submitted', 'posted') and ${payable(u)}) as orders,
               (select count(*)::int from proposals p join jobs j on j.id = p.job_id left join creators c on c.id = p.creator_id
                where j.owner_id = ${u.id} and ${hiring()} and p.status = 'sent' and ${unblocked(u, sql`c.user_id`)}) as offers,
               (select count(*)::int from campaign_members m join campaigns cp on cp.id = m.campaign_id
                where m.creator_id = ${cr} and m.status = 'invited' and cp.status <> 'completed' and not ${postRemoved()} and ${unblocked(u, sql`cp.employer_user_id`)}) as invites,
               (select count(*)::int from media_inquiries where creator_id = ${cr} and status = 'new') as inquiries`;
      c.header("cache-control", "no-store");
      return c.json({
        hub: w.hub,
        employer: w.orders + w.offers,
        employerOrders: w.orders,
        employerOffers: w.offers,
        invites: w.invites,
        inquiries: w.inquiries,
      } satisfies WaitingCounts);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/delete", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => null)) as { confirm?: string } | null;
      if (b?.confirm !== "DELETE") throw bad("ยืนยันการลบบัญชีก่อน");
      await deleteAccount(u);
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

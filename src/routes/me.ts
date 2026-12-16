/**
 * /v1/me: the signed-in account as a whole (the AI's memory has its own route, /v1/me/memory).
 *
 *   GET  /waiting   what needs an answer from this person, for the badges of the apps
 *   POST /delete    deletes the account for good: see lib/delete-account.ts for what stays and why
 */
import { Hono } from "hono";
import { sql } from "../db/sql";
import { requireUser, type Env } from "../lib/auth";
import { deleteAccount } from "../lib/delete-account";
import { bad, toResponse } from "../lib/http";
import type { WaitingCounts } from "../shared/api/types";

export const me = new Hono<Env>()
  /** the same counts as the two overviews (/v1/hub/overview, /v1/employer/overview) */
  .get("/waiting", async (c) => {
    try {
      const u = requireUser(c);
      const cr = u.creatorId ?? "";
      const [w] = await sql`
        select (select count(*)::int from orders where creator_id = ${cr} and status in ('in_progress', 'revision_requested', 'draft_approved')) as hub,
               (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'draft_submitted', 'posted')) as orders,
               (select count(*)::int from proposals p join jobs j on j.id = p.job_id where j.owner_id = ${u.id} and j.status = 'open' and p.status = 'sent') as offers,
               (select count(*)::int from campaign_members m join campaigns cp on cp.id = m.campaign_id
                where m.creator_id = ${cr} and m.status = 'invited' and cp.status <> 'completed') as invites,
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

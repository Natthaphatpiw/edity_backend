/**
 * /v1/admin/reports: what people reported (routes/safety.ts), for admins to answer.
 *
 *   GET  /?status=open|resolved&limit=&offset=   open ones oldest first, so nothing waits forever; resolved ones newest first
 *   POST /:id/resolve   { outcome: "action_taken" | "no_action", note? }
 *
 * Resolving records the decision, here and in admin_actions. It changes nothing about the reported
 * account: suspending it is PATCH /v1/admin/users/:id.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { requireAdmin } from "../lib/admin";
import type { Env } from "../lib/auth";
import { bad, int, notFound, str, toResponse } from "../lib/http";
import { REPORT_NOTE_MAX, REPORT_OUTCOMES, type AdminReport, type AdminReports, type ReportOutcome, type UserStatus } from "../shared/api/types";

const iso = (v: unknown) => new Date(v as string).toISOString();

function view(r: Record<string, unknown>): AdminReport {
  const content = (r.content ?? {}) as { title?: string; text?: string; path?: string };
  return {
    id: String(r.id),
    at: iso(r.created_at),
    target: r.target as AdminReport["target"],
    reason: r.reason as AdminReport["reason"],
    note: String(r.note),
    content: { title: content.title ?? "", text: content.text ?? "" },
    ...(content.path ? { path: content.path } : {}),
    ...(r.order_id ? { orderId: String(r.order_id) } : {}),
    reporter: r.reporter_id ? { id: String(r.reporter_id), name: String(r.reporter_name), email: String(r.reporter_email) } : null,
    reported: r.reported_user_id ? { id: String(r.reported_user_id), name: String(r.reported_name), email: String(r.reported_email), status: r.reported_status as UserStatus } : null,
    aboutCount: Number(r.about_count),
    status: r.status as AdminReport["status"],
    ...(r.outcome ? { outcome: r.outcome as ReportOutcome } : {}),
    ...(r.resolve_note ? { resolveNote: String(r.resolve_note) } : {}),
    ...(r.resolved_at ? { resolvedAt: iso(r.resolved_at) } : {}),
    ...(r.resolver_name ? { resolvedBy: String(r.resolver_name) } : {}),
  };
}

const reportsWith = (q: Q, where: ReturnType<typeof sql>, rest: ReturnType<typeof sql>) => q`
  select r.*, f.name as reporter_name, f.email as reporter_email,
    t.name as reported_name, t.email as reported_email, t.status as reported_status, a.name as resolver_name,
    case when r.reported_user_id is null then 1 else (select count(*)::int from reports x where x.reported_user_id = r.reported_user_id) end as about_count
  from reports r
    left join users f on f.id = r.reporter_id
    left join users t on t.id = r.reported_user_id
    left join users a on a.id = r.resolved_by
  where ${where} ${rest}`;

export const adminReports = new Hono<Env>()
  .get("/", async (c) => {
    try {
      await requireAdmin(c);
      const status = c.req.query("status") === "resolved" ? "resolved" : "open";
      const limit = Math.min(100, Math.max(1, int(c.req.query("limit"), 30)));
      const offset = Math.max(0, int(c.req.query("offset")));
      const order = status === "open" ? sql`r.created_at, r.id` : sql`r.resolved_at desc, r.id`;
      const rows = await reportsWith(sql, sql`r.status = ${status}`, sql`order by ${order} limit ${limit} offset ${offset}`);
      const [n] = await sql`select count(*) filter (where status = 'open')::int as open, count(*) filter (where status = ${status})::int as total from reports`;
      c.header("cache-control", "no-store");
      return c.json({ items: rows.map(view), total: Number(n.total), open: Number(n.open) } satisfies AdminReports);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:id/resolve", async (c) => {
    try {
      const me = await requireAdmin(c);
      const b = (await c.req.json().catch(() => ({}))) as { outcome?: string; note?: string };
      if (!Object.hasOwn(REPORT_OUTCOMES, String(b.outcome))) throw bad("เลือกผลการตรวจก่อน");
      const note = str(b.note, REPORT_NOTE_MAX);
      const reportId = c.req.param("id");
      const report = await tx(async (q) => {
        const [r] = await q`select status, target, reason, reported_user_id from reports where id = ${reportId} for update`;
        if (!r) throw notFound("รายงาน");
        if (r.status !== "open") throw bad("รายงานนี้ปิดไปแล้ว");
        await q`
          update reports set status = 'resolved', outcome = ${b.outcome!}, resolve_note = ${note}, resolved_by = ${me.id}, resolved_at = now()
          where id = ${reportId}`;
        await q`
          insert into admin_actions (admin_id, target_user_id, action, detail)
          values (${me.id}, ${(r.reported_user_id as string | null) ?? null}, 'report',
            ${q.json({ report: reportId, target: String(r.target), reason: String(r.reason), outcome: b.outcome!, ...(note ? { note } : {}) })})`;
        const [row] = await reportsWith(q, sql`r.id = ${reportId}`, sql``);
        return view(row);
      });
      return c.json({ report });
    } catch (e) {
      return toResponse(e);
    }
  });

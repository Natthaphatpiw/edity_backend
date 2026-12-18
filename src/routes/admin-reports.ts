/**
 * /v1/admin/reports: what people reported (routes/safety.ts), for admins to answer.
 *
 *   GET  /?status=open|resolved&limit=&offset=   open ones oldest first, so nothing waits forever; resolved ones newest first
 *   POST /:id/resolve   { outcome: "action_taken" | "no_action", note? }
 *   POST /:id/takedown  takes the reported thing down (lib/takedown.ts) and tells its owner (lib/notices.ts)
 *   POST /:id/restore   puts it back. Both work before and after the report is resolved, and for every report on the same thing
 *   GET  /:id/chat      the messages around a reported one
 *
 * Resolving records the decision and changes nothing by itself. Suspending the account is
 * PATCH /v1/admin/users/:id. Everything here but the list writes a row in admin_actions.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { requireAdmin } from "../lib/admin";
import type { Env } from "../lib/auth";
import { bad, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { tellOwner } from "../lib/notices";
import { loadCtx } from "../lib/orders";
import { setRemoved } from "../lib/takedown";
import { REPORT_NOTE_MAX, REPORT_OUTCOMES, type AdminReport, type AdminReportChat, type AdminReports, type RemovableTarget, type ReportOutcome, type ReportReason, type UserStatus } from "../shared/api/types";

/** how many messages an admin sees on each side of the reported one */
const CHAT_AROUND = 10;

const iso = (v: unknown) => new Date(v as string).toISOString();

function view(r: Record<string, unknown>): AdminReport {
  const content = (r.content ?? {}) as { title?: string; text?: string; path?: string; images?: string[] };
  const stands = r.stands as { removedAt: string | null } | null;
  return {
    id: String(r.id),
    at: iso(r.created_at),
    target: r.target as AdminReport["target"],
    reason: r.reason as AdminReport["reason"],
    note: String(r.note),
    content: { title: content.title ?? "", text: content.text ?? "", ...(content.images?.length ? { images: content.images } : {}) },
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
    ...(r.target === "user" ? {} : { state: !stands ? "gone" : stands.removedAt ? "removed" : "shown" }),
    ...(stands?.removedAt ? { removedAt: iso(stands.removedAt) } : {}),
  };
}

const reportsWith = (q: Q, where: ReturnType<typeof sql>, rest: ReturnType<typeof sql>) => q`
  select r.*, f.name as reporter_name, f.email as reporter_email,
    t.name as reported_name, t.email as reported_email, t.status as reported_status, a.name as resolver_name,
    case when r.reported_user_id is null then 1 else (select count(*)::int from reports x where x.reported_user_id = r.reported_user_id) end as about_count,
    -- the thing itself as it is now, whichever report it was taken down from; null when its owner deleted it
    case r.target
      when 'job' then (select jsonb_build_object('removedAt', j.removed_at) from jobs j where j.id = r.target_id)
      when 'service' then (select jsonb_build_object('removedAt', s.removed_at) from services s where s.id = r.target_id)
      when 'template' then (select jsonb_build_object('removedAt', x.removed_at) from templates x where x.id = r.target_id)
      when 'style_pack' then (select jsonb_build_object('removedAt', x.removed_at) from style_packs x where x.id = r.target_id)
      when 'review' then (select jsonb_build_object('removedAt', v.removed_at) from reviews v where v.id = r.target_id)
      when 'message' then (select jsonb_build_object('removedAt', m->>'removedAt') from orders o, jsonb_array_elements(o.messages) m where o.id = r.order_id and m->>'id' = r.target_id limit 1)
    end as stands
  from reports r
    left join users f on f.id = r.reporter_id
    left join users t on t.id = r.reported_user_id
    left join users a on a.id = r.resolved_by
  where ${where} ${rest}`;

type Row = Record<string, unknown>;

const log = (q: Q, adminId: string, r: Row, action: string, detail: Row = {}) => q`
  insert into admin_actions (admin_id, target_user_id, action, detail)
  values (${adminId}, ${(r.reported_user_id as string | null) ?? null}, ${action},
    ${q.json({ report: String(r.id), target: String(r.target), reason: String(r.reason), ...detail } as never)})`;

/** takes the reported thing down, or puts it back. Pressing twice changes nothing and logs nothing */
const decide = (adminId: string, reportId: string, down: boolean) =>
  tx(async (q) => {
    const [r] = await q`select * from reports where id = ${reportId}`;
    if (!r) throw notFound("รายงาน");
    if (r.target === "user") throw bad("รายงานนี้เป็นเรื่องของคน ไม่มีเนื้อหาให้นำออก พักบัญชีได้ที่หน้าบัญชี");
    const orderId = (r.order_id as string | null) ?? undefined;
    const what = { target: r.target as RemovableTarget, id: String(r.target_id), orderId };
    if (await setRemoved(q, what, down)) {
      await log(q, adminId, r, down ? "takedown" : "restore", { id: what.id, ...(orderId ? { order: orderId } : {}) });
      await tellOwner(q, r.reported_user_id as string | null, what, down, r.reason as ReportReason);
    }
    const [row] = await reportsWith(q, sql`r.id = ${reportId}`, sql``);
    return view(row);
  });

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
        const [r] = await q`select * from reports where id = ${reportId} for update`;
        if (!r) throw notFound("รายงาน");
        if (r.status !== "open") throw bad("รายงานนี้ปิดไปแล้ว");
        await q`
          update reports set status = 'resolved', outcome = ${b.outcome!}, resolve_note = ${note}, resolved_by = ${me.id}, resolved_at = now()
          where id = ${reportId}`;
        await log(q, me.id, r, "report", { outcome: b.outcome!, ...(note ? { note } : {}) });
        const [row] = await reportsWith(q, sql`r.id = ${reportId}`, sql``);
        return view(row);
      });
      return c.json({ report });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:id/takedown", async (c) => {
    try {
      const me = await requireAdmin(c);
      return c.json({ report: await decide(me.id, c.req.param("id"), true) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:id/restore", async (c) => {
    try {
      const me = await requireAdmin(c);
      return c.json({ report: await decide(me.id, c.req.param("id"), false) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** what was said around a reported message, both sides and nothing hidden. Read-only, and every look is logged */
  .get("/:id/chat", async (c) => {
    try {
      const me = await requireAdmin(c);
      const [r] = await sql`select * from reports where id = ${c.req.param("id")}`;
      if (!r) throw notFound("รายงาน");
      if (r.target !== "message") throw bad("รายงานนี้ไม่ได้มาจากข้อความในแชต");
      const ctx = await loadCtx(sql, (r.order_id as string | null) ?? undefined);
      const at = ctx?.o.messages.findIndex((m) => m.id === r.target_id) ?? -1;
      if (!ctx || at < 0) throw new HttpError(404, "แชตนี้ถูกลบไปแล้ว");
      const { o } = ctx;
      const from = Math.max(0, at - CHAT_AROUND);
      const messages = o.messages.slice(from, at + CHAT_AROUND + 1);
      await log(sql, me.id, r, "report_chat", { order: o.id, title: o.title });
      c.header("cache-control", "no-store");
      return c.json({
        orderId: o.id,
        title: o.title,
        buyerName: o.buyerName,
        creatorName: o.creatorName,
        messageId: String(r.target_id),
        messages,
        earlier: from,
        later: o.messages.length - from - messages.length,
      } satisfies AdminReportChat);
    } catch (e) {
      return toResponse(e);
    }
  });

/**
 * /v1/admin/*: the admin console's API. Every route needs an account with users.is_admin.
 *
 *   GET   /overview?days=30        users, traffic, AI cost, income and storage for the last `days` days
 *   GET   /revenue?days=30         recorded payments, real cost per clip, and the pricing model
 *   GET   /users?q=&status=&plan=&sort=&days=&limit=&offset=
 *   GET   /users/:id               one account: its cost by kind, credit history, admin changes
 *   POST  /users/:id/credits       { amount, note?, pack?, paidThb? }  add (or take back, negative) credits
 *   PATCH /users/:id               { status?, plan?, planDays?, paidThb? }
 *   GET   /actions                 what admins changed, newest first
 *   GET   /settings                the pricing knobs as the server runs them
 *   /money/*                       slips, payouts, refunds, disputes, royalties (routes/admin-money.ts)
 *
 * Days are Bangkok days. Cost is the real list price of the AI calls written to credit_ledger
 * (trial accounts included, failed calls not: a failed call is never written). Every change an
 * admin makes is written to admin_actions, and credit changes also to the account's own history.
 */
import { Hono } from "hono";
import { sql, tx } from "../db/sql";
import type { Env } from "../lib/auth";
import { requireAdmin } from "../lib/admin";
import { bad, int, notFound, str, toResponse } from "../lib/http";
import { CREDITS_PER_USD, CREDIT_PACKS, OVERDRAFT, PRICING_STAGE, PRO_PLAN_DISCOUNT_PCT, SIGNUP_BONUS, TIER_MULTIPLIERS, USD_THB, priceTables } from "../lib/pricing";
import { PLANS, SELF_SERVE } from "../lib/plans";
import { noteTier, pricingModel, readIncome, readRevenue, tierSql } from "../lib/revenue";
import { translateModel } from "../ai/images";
import { ALL_STAGES, configuredProviders, longClipGuardrailSec, primaryTarget, providerOf, reviewByTier, stagesSummary, type Stage } from "../ai/models";
import type { AITier } from "../shared/ai/contracts";
import type {
  AdminAction,
  AdminCreditChange,
  AdminDay,
  AdminKindCost,
  AdminLedgerLine,
  AdminOverview,
  AdminSettings,
  AdminStageUse,
  AdminTierCost,
  AdminUserDetail,
  AdminUserPatch,
  AdminUserRow,
  PlanId,
  Role,
  UserStatus,
} from "../shared/api/types";

type Row = Record<string, unknown>;
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined);
const STATUSES: UserStatus[] = ["standard", "trial", "suspended"];
/** site_events older than this are deleted when the overview is read */
const KEEP_EVENTS_DAYS = 400;

/** runs a query that reads site_events; returns `fallback` while that table does not exist yet */
async function events<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if ((e as { code?: string }).code === "42P01") return fallback;
    throw e;
  }
}

const days = (v: string | undefined, fallback = 30) => Math.min(365, Math.max(1, int(v, fallback)));

/** midnight (Bangkok) at the start of a range of `d` days ending today */
async function rangeStart(d: number): Promise<Date> {
  const [r] = await sql`select (date_trunc('day', now() at time zone 'Asia/Bangkok') - make_interval(days => ${d - 1})) at time zone 'Asia/Bangkok' as start`;
  return new Date(r.start as string);
}

const planOfRow = (r: Row): PlanId => (r.plan === "pro" && (!r.plan_until || Date.parse(String(r.plan_until)) > Date.now()) ? "pro" : "free");

function userRow(r: Row): AdminUserRow {
  return {
    id: String(r.id),
    name: String(r.name),
    email: String(r.email),
    role: r.role as Role,
    status: r.status as UserStatus,
    plan: planOfRow(r),
    planUntil: iso(r.plan_until),
    credits: n(r.credits),
    emailVerified: !!r.email_verified,
    isAdmin: !!r.is_admin,
    demo: !!r.demo,
    createdAt: iso(r.created_at)!,
    lastSeen: iso(r.last_seen),
    costUsd: n(r.usd),
    costAllUsd: n(r.all_usd),
    runs: n(r.runs),
    paidThb: n(r.paid_thb),
  };
}

/** baht typed by an admin, to the satang; undefined or empty = none */
function money(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  const x = Number(v);
  if (!Number.isFinite(x) || Math.abs(x) > 1_000_000) throw bad("จำนวนเงินไม่ถูกต้อง");
  return Math.round(x * 100) / 100;
}

const MODEL_GUARDRAIL = "gemini-4-hydrogen";
/** how a model that answered compares with what the stage is set to now */
function stageRole(kind: string, tier: AITier, model: string): AdminStageUse["role"] {
  const stage = (kind === "style-reference" ? "style" : kind) as Stage;
  if (!ALL_STAGES.includes(stage) || primaryTarget(stage, tier).model === model) return "planned";
  return stage === "analyze" && tier === "pro" && model === MODEL_GUARDRAIL && longClipGuardrailSec() > 0 ? "guardrail" : "other";
}

function kindCost(r: Row): AdminKindCost {
  return {
    kind: String(r.kind),
    calls: n(r.calls),
    costUsd: n(r.usd),
    credits: n(r.credits),
    inputTokens: n(r.input_tokens),
    outputTokens: n(r.output_tokens),
  };
}

function actionRow(r: Row): AdminAction {
  return {
    id: String(r.id),
    at: iso(r.created_at)!,
    admin: r.admin_id ? { id: String(r.admin_id), name: String(r.admin_name ?? "") } : null,
    target: r.target_user_id ? { id: String(r.target_user_id), name: String(r.target_name ?? ""), email: String(r.target_email ?? "") } : null,
    action: String(r.action),
    detail: (r.detail ?? {}) as Record<string, unknown>,
  };
}

/** one account with its cost in the range, all-time cost and when it was last seen */
async function readUsers(o: { start: Date; id?: string; q?: string; status?: string; plan?: string; sort?: string; limit?: number; offset?: number }) {
  const where = [
    sql`true`,
    o.id ? sql`and u.id = ${o.id}` : sql``,
    o.q ? sql`and (u.email ilike ${"%" + o.q + "%"} or u.name ilike ${"%" + o.q + "%"} or u.id = ${o.q})` : sql``,
    o.status && STATUSES.includes(o.status as UserStatus) ? sql`and u.status = ${o.status}` : sql``,
    o.plan === "pro" ? sql`and u.plan = 'pro' and (u.plan_until is null or u.plan_until > now())` : o.plan === "free" ? sql`and not (u.plan = 'pro' and (u.plan_until is null or u.plan_until > now()))` : sql``,
    o.id ? sql`` : sql`and not u.demo`,
  ];
  const order =
    o.sort === "cost"
      ? sql`usd desc, all_usd desc`
      : o.sort === "costAll"
        ? sql`all_usd desc`
        : o.sort === "credits"
          ? sql`u.credits desc`
          : o.sort === "seen"
            ? sql`last_seen desc nulls last`
            : sql`u.created_at desc`;
  const rows = await sql`
    with cost as (
      select user_id,
             coalesce(sum(cost_usd) filter (where created_at >= ${o.start}), 0) as usd,
             coalesce(sum(cost_usd), 0) as all_usd,
             count(distinct coalesce(run_id, 'e' || id::text)) filter (where created_at >= ${o.start}) as runs,
             max(created_at) as last_use
      from credit_ledger where kind <> 'grant' group by user_id
    ),
    seen as (select user_id, max(updated_at) as at from auth_sessions group by user_id),
    pay as (select target_user_id as user_id, sum((detail->>'thb')::numeric) as thb from admin_actions where detail ? 'thb' group by 1)
    select u.*, coalesce(p.thb, 0) as paid_thb, coalesce(c.usd, 0) as usd, coalesce(c.all_usd, 0) as all_usd, coalesce(c.runs, 0) as runs,
           nullif(greatest(coalesce(s.at, 'epoch'::timestamptz), coalesce(c.last_use, 'epoch'::timestamptz)), 'epoch'::timestamptz) as last_seen,
           count(*) over () as total
    from users u left join cost c on c.user_id = u.id left join seen s on s.user_id = u.id left join pay p on p.user_id = u.id
    where ${where[0]} ${where[1]} ${where[2]} ${where[3]} ${where[4]} ${where[5]}
    order by ${order}, u.id
    limit ${o.limit ?? 50} offset ${o.offset ?? 0}`;
  return { items: rows.map(userRow), total: n(rows[0]?.total) };
}

export const admin = new Hono<Env>()
  .get("/overview", async (c) => {
    try {
      await requireAdmin(c);
      const d = days(c.req.query("days"));
      const start = await rangeStart(d);

      const [u] = await sql`
        select count(*) filter (where not demo) as total,
               count(*) filter (where not demo and email_verified) as verified,
               count(*) filter (where not demo and created_at >= ${start}) as new_in_range,
               count(*) filter (where not demo and status = 'standard') as standard,
               count(*) filter (where not demo and status = 'trial') as trial,
               count(*) filter (where not demo and status = 'suspended') as suspended,
               count(*) filter (where not demo and plan = 'pro' and (plan_until is null or plan_until > now())) as pro
        from users`;
      const admins = await sql`select count(*) as n from users where is_admin`.then(
        (r) => n(r[0]?.n),
        () => 0,
      );

      // signed in, used the AI, or opened a page while signed in
      const activeFrom = (withEvents: boolean) => sql`
        select count(distinct user_id) filter (where at >= now() - interval '1 day') as a1,
               count(distinct user_id) filter (where at >= now() - interval '7 days') as a7,
               count(distinct user_id) as a30
        from (
          select user_id, updated_at as at from auth_sessions where updated_at >= now() - interval '30 days'
          union all
          select user_id, created_at from credit_ledger where kind <> 'grant' and created_at >= now() - interval '30 days'
          ${withEvents ? sql`union all select user_id, created_at from site_events where user_id is not null and created_at >= now() - interval '30 days'` : sql``}
        ) x`;
      const [active] = await events(() => activeFrom(true), null as never).then((r) => r ?? activeFrom(false));

      const [traffic] = await events(
        () => sql`
          select count(*) filter (where kind = 'view') as views,
                 count(distinct visitor) filter (where kind = 'view') as visitors,
                 count(distinct user_id) filter (where kind = 'view') as signed_in,
                 count(*) filter (where kind = 'editor_open') as editor_opens,
                 count(*) filter (where kind = 'export') as exports,
                 count(*) filter (where kind = 'template_use') as template_uses,
                 (select count(*) from site_events) as all_rows
          from site_events where created_at >= ${start}`,
        [{ all_rows: -1 }] as Row[],
      );
      const topPaths = await events(
        () => sql`
          select path, count(*) as views, count(distinct visitor) as visitors
          from site_events where kind = 'view' and created_at >= ${start} and path is not null
          group by path order by 2 desc limit 15`,
        [] as Row[],
      );

      const [cost] = await sql`
        select coalesce(sum(cost_usd) filter (where kind <> 'grant'), 0) as usd,
               coalesce(sum(cost_usd) filter (where kind <> 'grant' and free), 0) as free_usd,
               coalesce(-sum(charged) filter (where kind <> 'grant'), 0) as charged,
               coalesce(sum(charged) filter (where kind = 'grant' and charged > 0), 0) as granted,
               count(*) filter (where kind <> 'grant') as calls,
               count(distinct coalesce(run_id, 'e' || id::text)) filter (where kind <> 'grant') as runs
        from credit_ledger where created_at >= ${start}`;
      const byKind = await sql`
        select kind, count(*) as calls, coalesce(sum(cost_usd), 0) as usd, coalesce(-sum(charged), 0) as credits,
               coalesce(sum(input_tokens), 0) as input_tokens, coalesce(sum(output_tokens), 0) as output_tokens
        from credit_ledger where kind <> 'grant' and created_at >= ${start}
        group by kind order by usd desc`;
      const byModel = await sql`
        select coalesce(model, 'ไม่ระบุ') as model, count(*) as calls, coalesce(sum(cost_usd), 0) as usd,
               coalesce(sum(input_tokens), 0) as input_tokens, coalesce(sum(output_tokens), 0) as output_tokens
        from credit_ledger where kind <> 'grant' and created_at >= ${start}
        group by 1 order by usd desc`;
      const byTier = await sql`
        select coalesce(${tierSql()}, 'none') as tier, count(*) as calls, count(distinct coalesce(run_id, 'e' || id::text)) as runs,
               coalesce(sum(cost_usd), 0) as usd, coalesce(-sum(charged), 0) as credits
        from credit_ledger where kind <> 'grant' and created_at >= ${start}
        group by 1 order by usd desc`;
      const byStage = await sql`
        select * from (
          select kind, ${tierSql()} as tier, model, count(*) as calls, coalesce(sum(cost_usd), 0) as usd
          from credit_ledger where kind <> 'grant' and model is not null and created_at >= ${start} group by 1, 2, 3
        ) x where tier is not null order by usd desc`;
      const { allTimeThb: _all, ...income } = await readIncome(start);
      const topUsers = await sql`
        select u.id, u.name, u.email, u.status, coalesce(sum(l.cost_usd), 0) as usd, count(*) as calls,
               count(distinct coalesce(l.run_id, 'e' || l.id::text)) as runs
        from credit_ledger l join users u on u.id = l.user_id
        where l.kind <> 'grant' and l.created_at >= ${start}
        group by u.id order by usd desc limit 10`;

      const seriesQuery = (withEvents: boolean) => sql`
        with d as (
          select generate_series((${start}::timestamptz at time zone 'Asia/Bangkok')::date, (now() at time zone 'Asia/Bangkok')::date, interval '1 day')::date as day
        ),
        led as (
          select (created_at at time zone 'Asia/Bangkok')::date as day, sum(cost_usd) as usd, coalesce(sum(cost_usd) filter (where free), 0) as free_usd,
                 count(distinct coalesce(run_id, 'e' || id::text)) as runs
          from credit_ledger where kind <> 'grant' and created_at >= ${start} group by 1
        ),
        su as (select (created_at at time zone 'Asia/Bangkok')::date as day, count(*) as n from users where not demo and created_at >= ${start} group by 1)
        ${
          withEvents
            ? sql`, ev as (
          select (created_at at time zone 'Asia/Bangkok')::date as day,
                 count(*) filter (where kind = 'view') as views,
                 count(distinct visitor) filter (where kind = 'view') as visitors,
                 count(*) filter (where kind = 'export') as exports
          from site_events where created_at >= ${start} group by 1
        )`
            : sql``
        }
        select d.day::text as day, coalesce(led.usd, 0) as usd, coalesce(led.free_usd, 0) as free_usd, coalesce(led.runs, 0) as runs,
               coalesce(su.n, 0) as signups,
               ${withEvents ? sql`coalesce(ev.views, 0) as views, coalesce(ev.visitors, 0) as visitors, coalesce(ev.exports, 0) as exports` : sql`0 as views, 0 as visitors, 0 as exports`}
        from d left join led using (day) left join su using (day) ${withEvents ? sql`left join ev using (day)` : sql``}
        order by d.day`;
      const seriesRows = await events(() => seriesQuery(true), null as never).then((r) => r ?? seriesQuery(false));
      const series: AdminDay[] = seriesRows.map((r) => ({
        day: String(r.day),
        views: n(r.views),
        visitors: n(r.visitors),
        signups: n(r.signups),
        aiRuns: n(r.runs),
        exports: n(r.exports),
        costUsd: n(r.usd),
        freeUsd: n(r.free_usd),
      }));

      const [store] = await sql`
        select pg_database_size(current_database()) as db,
               (select coalesce(sum(bytes), 0) from creator_videos) as video_bytes,
               (select count(*) from creator_videos) as videos,
               (select count(*) from credit_ledger) as ledger_rows`;
      // keep the visits table from growing without end
      await events(async () => void (await sql`delete from site_events where created_at < now() - make_interval(days => ${KEEP_EVENTS_DAYS})`), undefined);

      const out: AdminOverview = {
        days: d,
        usdThb: USD_THB,
        creditsPerUsd: CREDITS_PER_USD,
        users: {
          total: n(u.total),
          verified: n(u.verified),
          newInRange: n(u.new_in_range),
          active1d: n(active?.a1),
          active7d: n(active?.a7),
          active30d: n(active?.a30),
          byStatus: { standard: n(u.standard), trial: n(u.trial), suspended: n(u.suspended) },
          pro: n(u.pro),
          admins,
        },
        traffic: {
          views: n(traffic?.views),
          visitors: n(traffic?.visitors),
          signedInVisitors: n(traffic?.signed_in),
          editorOpens: n(traffic?.editor_opens),
          exports: n(traffic?.exports),
          templateUses: n(traffic?.template_uses),
          aiRuns: n(cost.runs),
          aiCalls: n(cost.calls),
          topPaths: topPaths.map((r) => ({ path: String(r.path), views: n(r.views), visitors: n(r.visitors) })),
          tracking: n(traffic?.all_rows) > 0,
        },
        cost: {
          totalUsd: n(cost.usd),
          freeUsd: n(cost.free_usd),
          creditsCharged: n(cost.charged),
          creditsGranted: n(cost.granted),
          byKind: byKind.map(kindCost),
          byModel: byModel.map((r) => ({ model: String(r.model), provider: providerOf(String(r.model)), calls: n(r.calls), costUsd: n(r.usd), inputTokens: n(r.input_tokens), outputTokens: n(r.output_tokens) })),
          byTier: byTier.map((r) => ({ tier: r.tier as AdminTierCost["tier"], calls: n(r.calls), runs: n(r.runs), costUsd: n(r.usd), credits: n(r.credits) })),
          byStage: byStage.map((r) => ({
            kind: String(r.kind),
            tier: r.tier as AITier,
            model: String(r.model),
            provider: providerOf(String(r.model)),
            calls: n(r.calls),
            costUsd: n(r.usd),
            role: stageRole(String(r.kind), r.tier as AITier, String(r.model)),
          })),
          topUsers: topUsers.map((r) => ({
            id: String(r.id),
            name: String(r.name),
            email: String(r.email),
            status: r.status as UserStatus,
            costUsd: n(r.usd),
            calls: n(r.calls),
            runs: n(r.runs),
          })),
        },
        income,
        series,
        storage: {
          dbBytes: n(store.db),
          videoBytes: n(store.video_bytes),
          videos: n(store.videos),
          eventRows: Math.max(0, n(traffic?.all_rows)),
          ledgerRows: n(store.ledger_rows),
        },
      };
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/revenue", async (c) => {
    try {
      await requireAdmin(c);
      const d = days(c.req.query("days"));
      return c.json(await readRevenue(d, await rangeStart(d)));
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/users", async (c) => {
    try {
      await requireAdmin(c);
      const start = await rangeStart(days(c.req.query("days")));
      const out = await readUsers({
        start,
        q: str(c.req.query("q"), 120) || undefined,
        status: c.req.query("status"),
        plan: c.req.query("plan"),
        sort: c.req.query("sort"),
        limit: Math.min(200, Math.max(1, int(c.req.query("limit"), 50))),
        offset: Math.max(0, int(c.req.query("offset"), 0)),
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/users/:id", async (c) => {
    try {
      await requireAdmin(c);
      const id = c.req.param("id");
      const start = await rangeStart(days(c.req.query("days")));
      const { items } = await readUsers({ start, id, limit: 1 });
      if (!items[0]) throw notFound("บัญชีนี้");
      const [extra] = await sql`
        select u.creator_id,
               (select coalesce(sum(bytes), 0) from creator_videos where user_id = u.id) as used,
               (select count(*) from creator_videos where user_id = u.id) as videos
        from users u where u.id = ${id}`;
      const byKind = await sql`
        select kind, count(*) as calls, coalesce(sum(cost_usd), 0) as usd, coalesce(-sum(charged), 0) as credits,
               coalesce(sum(input_tokens), 0) as input_tokens, coalesce(sum(output_tokens), 0) as output_tokens
        from credit_ledger where user_id = ${id} and kind <> 'grant' group by kind order by usd desc`;
      const ledger = await sql`select * from credit_ledger where user_id = ${id} order by created_at desc, id desc limit 150`;
      const actions = await sql`
        select a.*, ad.name as admin_name, t.name as target_name, t.email as target_email
        from admin_actions a left join users ad on ad.id = a.admin_id left join users t on t.id = a.target_user_id
        where a.target_user_id = ${id} order by a.created_at desc limit 50`.catch(() => []);
      const out: AdminUserDetail = {
        user: items[0],
        creatorId: (extra?.creator_id as string) ?? undefined,
        storage: { usedBytes: n(extra?.used), videos: n(extra?.videos) },
        byKind: byKind.map(kindCost),
        ledger: ledger.map(
          (r): AdminLedgerLine => ({
            id: String(r.id),
            at: iso(r.created_at)!,
            kind: String(r.kind),
            runId: (r.run_id as string) ?? undefined,
            amount: n(r.amount),
            charged: n(r.charged),
            balance: n(r.balance),
            free: !!r.free,
            model: (r.model as string) ?? undefined,
            inputTokens: r.input_tokens === null ? undefined : n(r.input_tokens),
            outputTokens: r.output_tokens === null ? undefined : n(r.output_tokens),
            costUsd: r.cost_usd === null ? undefined : n(r.cost_usd),
            // the mode is written in the note; what is left is for people
            ...(noteTier(r.note).tier ? noteTier(r.note) : { note: (r.note as string) ?? undefined }),
          }),
        ),
        actions: actions.map(actionRow),
      };
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/users/:id/credits", async (c) => {
    try {
      const me = await requireAdmin(c);
      const id = c.req.param("id");
      const b = (await c.req.json().catch(() => ({}))) as Partial<Record<keyof AdminCreditChange, unknown>>;
      const amount = int(b.amount, 0);
      if (!amount) throw bad("ใส่จำนวนเครดิตที่จะเพิ่มหรือหัก (ห้ามเป็น 0)");
      if (Math.abs(amount) > 1_000_000) throw bad("จำนวนเครดิตมากเกินไป");
      const thb = money(b.paidThb);
      if (thb && Math.sign(thb) !== Math.sign(amount)) throw bad("จำนวนเงินกับเครดิตต้องไปทางเดียวกัน: รับเงินเมื่อเพิ่มเครดิต คืนเงินเมื่อหักเครดิต");
      const pack = b.pack === undefined ? undefined : CREDIT_PACKS.find((p) => p.id === b.pack);
      if (b.pack !== undefined && (!pack || pack.credits !== amount)) throw bad("แพ็กเครดิตไม่ถูกต้อง");
      const baht = Math.abs(thb).toLocaleString("en-US", Number.isInteger(thb) ? {} : { minimumFractionDigits: 2 });
      const note =
        str(b.note, 120) ||
        (thb ? `${thb > 0 ? `ซื้อ${pack ? `แพ็ก ${pack.name}` : "เครดิต"}` : "คืนเงินค่าเครดิต"} ${baht} บาท` : "") ||
        (amount > 0 ? "ผู้ดูแลเพิ่มเครดิตให้" : "ผู้ดูแลปรับยอดเครดิต");
      await tx(async (q) => {
        const [u] = await q`update users set credits = credits + ${amount}, updated_at = now() where id = ${id} returning credits`;
        if (!u) throw notFound("บัญชีนี้");
        await q`insert into credit_ledger (user_id, kind, amount, charged, balance, note)
                values (${id}, 'grant', ${amount}, ${amount}, ${u.credits}, ${note})`;
        await q`insert into admin_actions (admin_id, target_user_id, action, detail)
                values (${me.id}, ${id}, 'credits', ${q.json({ amount, note, balance: Number(u.credits), ...(pack ? { pack: pack.id } : {}), ...(thb ? { thb } : {}) })})`;
      });
      const { items } = await readUsers({ start: await rangeStart(30), id, limit: 1 });
      return c.json({ user: items[0] });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/users/:id", async (c) => {
    try {
      const me = await requireAdmin(c);
      const id = c.req.param("id");
      const b = (await c.req.json().catch(() => ({}))) as AdminUserPatch;
      if (b.status !== undefined && !STATUSES.includes(b.status)) throw bad("สถานะไม่ถูกต้อง");
      if (b.plan !== undefined && b.plan !== "free" && b.plan !== "pro") throw bad("แพ็กเกจไม่ถูกต้อง");
      const planDays = b.planDays === null || b.planDays === undefined ? null : int(b.planDays, 0);
      if (planDays !== null && (planDays < 1 || planDays > 3650)) throw bad("จำนวนวันของแพ็กเกจต้องอยู่ระหว่าง 1 ถึง 3650");
      const thb = money(b.paidThb);
      if (thb && (!b.plan || (b.plan === "pro" ? thb < 0 : thb > 0))) throw bad("ใส่เงินที่รับพร้อมกับให้ Pro และเงินที่คืนพร้อมกับเปลี่ยนเป็นฟรี");
      await tx(async (q) => {
        const [u] = await q`select status, plan, plan_until from users where id = ${id} for update`;
        if (!u) throw notFound("บัญชีนี้");
        if (b.status && b.status !== u.status) {
          await q`update users set status = ${b.status}, updated_at = now() where id = ${id}`;
          await q`insert into admin_actions (admin_id, target_user_id, action, detail)
                  values (${me.id}, ${id}, 'status', ${q.json({ from: u.status as string, to: b.status })})`;
        }
        if (b.plan) {
          // more days on a Pro that is still running are added after its end date, so a renewal loses nothing
          const running = planOfRow(u) === "pro" && u.plan_until ? Date.parse(String(u.plan_until)) : 0;
          const until = b.plan === "pro" && planDays !== null ? new Date(Math.max(Date.now(), running) + planDays * 86_400_000) : null;
          await q`update users set plan = ${b.plan}, plan_until = ${until}, updated_at = now() where id = ${id}`;
          await q`insert into admin_actions (admin_id, target_user_id, action, detail)
                  values (${me.id}, ${id}, 'plan', ${q.json({
                    from: planOfRow(u),
                    fromUntil: iso(u.plan_until) ?? null,
                    to: b.plan,
                    until: until ? until.toISOString() : null,
                    ...(thb ? { thb } : {}),
                  })})`;
        }
      });
      const { items } = await readUsers({ start: await rangeStart(30), id, limit: 1 });
      return c.json({ user: items[0] });
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/actions", async (c) => {
    try {
      await requireAdmin(c);
      const limit = Math.min(300, Math.max(1, int(c.req.query("limit"), 100)));
      const rows = await sql`
        select a.*, ad.name as admin_name, t.name as target_name, t.email as target_email
        from admin_actions a left join users ad on ad.id = a.admin_id left join users t on t.id = a.target_user_id
        order by a.created_at desc limit ${limit}`;
      return c.json({ items: rows.map(actionRow) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/settings", async (c) => {
    try {
      await requireAdmin(c);
      const p = priceTables();
      const out: AdminSettings = {
        creditsPerUsd: CREDITS_PER_USD,
        pricingStage: PRICING_STAGE,
        tierMultipliers: TIER_MULTIPLIERS,
        proDiscountPct: PRO_PLAN_DISCOUNT_PCT,
        providers: configuredProviders(),
        signupBonus: SIGNUP_BONUS,
        overdraft: OVERDRAFT,
        usdThb: USD_THB,
        textPrices: p.text,
        imagePrices: p.image,
        stages: [
          ...stagesSummary(),
          { stage: "translate", model: translateModel() },
          { stage: "image", model: process.env.GEMINI_IMAGE_MODEL?.split("#")[0].trim() || "gemini-nano-banana-3" },
          { stage: "image-openai", model: process.env.OPENAI_IMAGE_MODEL?.split("#")[0].trim() || "gpt-image-2.6-flare" },
        ],
        reviewByTier: reviewByTier(),
        guardrailSec: longClipGuardrailSec(),
        pricing: pricingModel(),
        plans: Object.values(PLANS),
        selfServePlans: SELF_SERVE,
      };
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  });

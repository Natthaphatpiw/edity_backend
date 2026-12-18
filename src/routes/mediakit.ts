/**
 * The creator's public page (/m/<handle> in the web app): clips, rate card, a form for brands, and
 * who looked at it.
 *
 *   GET   /:handle                  the page's data (counts nothing: a server may be asking)
 *   POST  /:handle/event            a browser opened the page, the rate card or a clip
 *   POST  /:handle/inquire          a brand writes; it lands in the creator's planner as a new deal
 *   GET   /hub/radar                the owner's numbers; who and which clip are part of Pro
 *   PUT   /hub/config               how the page looks
 *   PATCH /hub/inquiries/:id        { status }
 *
 * A visitor counts once a day per action, by a one-way key that changes daily (lib/secret.ts).
 * Signed-in visitors are named only by their shop's employer profile, never by their own name.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, fromRows, insert, MEDIA_INQUIRIES, PLANNER, SERVICES, USERS, type CreatorRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { creatorCard } from "../lib/creators";
import { employerOf } from "../lib/employers";
import { bad, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { isSample } from "../lib/orders";
import { asked, page, type Asked } from "../lib/page";
import { withPlan } from "../lib/plans";
import { areBlocked } from "../lib/safety";
import { listed } from "../lib/takedown";
import { addressKey, visitorKey } from "../lib/secret";
import { MARKET_CATEGORIES, type BrandViewRadar, type MediaInquiry, type MediaKitConfig, type Paged, type PublicMediaKit, type ServiceCard, type User } from "../shared/api/types";

const DEFAULT_KIT: MediaKitConfig = { theme: "clean", accent: "#1E7FC2", layout: "grid", headline: "", showRateCard: true, showStats: true, showInquiry: true, featuredIds: [] };
/** letters a person typed or pasted: @name, Name, name */
const bare = (v: string | undefined) => str(v, 60).toLowerCase().replace(/^@/, "");

/** a published page, or the owner looking at their own draft */
async function kitOf(handle: string | undefined, viewer: User | null): Promise<{ cr: CreatorRow; mine: boolean }> {
  const h = bare(handle);
  const [row] = h ? await sql`select * from creators where lower(handle) = ${h} or lower(id) = ${h} order by (lower(handle) = ${h}) desc limit 1` : [];
  const cr = row && fromRow(CREATORS, row);
  const mine = !!cr?.userId && cr.userId === viewer?.id;
  if (!cr || (!mine && (cr.status ?? "published") !== "published") || (await areBlocked(sql, viewer?.id, cr.userId))) throw notFound("หน้านี้");
  return { cr, mine };
}

async function note(q: Q, creatorId: string, viewer: User | null, key: string, action: string, targetId = "") {
  const emp = viewer ? await employerOf(q, viewer.id) : undefined;
  await q`
    insert into profile_views (creator_id, viewer_user_id, viewer_company, viewer_category, action, target_id, viewer_key)
    values (${creatorId}, ${viewer?.id ?? null}, ${emp?.name ?? ""}, ${emp?.categories?.[0] ?? ""}, ${action}, ${targetId}, ${key})
    on conflict do nothing`;
}

/** messages left on a creator's media kit: unanswered ones first, then the newest */
async function inquiriesOf(creatorId: string, ask: Asked = {}): Promise<Paged<MediaInquiry>> {
  const { rows, ...more } = await page(ask, {
    name: "inquiries",
    max: 50,
    select: sql`*`,
    from: sql`media_inquiries`,
    where: sql`creator_id = ${creatorId}`,
    order: [
      { by: sql`(status = 'new')`, type: "bool", desc: true },
      { by: sql`created_at`, type: "time", desc: true },
      { by: sql`id`, type: "text" },
    ],
  });
  return { items: fromRows(MEDIA_INQUIRIES, rows), ...more };
}

export const mediakit = new Hono<Env>()
  /** every inquiry; the radar opens with the first page */
  .get("/hub/inquiries", async (c) => {
    try {
      const u = requireUser(c);
      c.header("cache-control", "no-store");
      return c.json(await inquiriesOf(u.creatorId ?? "", asked(c)));
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/hub/radar", async (c) => {
    try {
      const u = requireUser(c);
      const isPro = u.plan === "pro";
      const cr = u.creatorId ? await byKey(sql, CREATORS, u.creatorId) : undefined;
      const out: BrandViewRadar = { isPro, views7d: 0, views30d: 0, rateCardClicks30d: 0, clipClicks30d: 0, inquiries30d: 0, inquiriesNew: 0, inquiries: [], inquiriesPage: { nextCursor: null, total: 0 } };
      if (!cr) return c.json(out);
      const [n] = await sql`
        select count(*) filter (where action = 'view' and created_at >= now() - interval '7 days')::int as v7,
               count(*) filter (where action = 'view')::int as v30,
               count(*) filter (where action = 'ratecard')::int as rates,
               count(*) filter (where action = 'clip')::int as clips,
               count(*) filter (where action = 'inquiry')::int as asks,
               (select count(*)::int from media_inquiries where creator_id = ${cr.id} and status = 'new') as fresh
        from profile_views where creator_id = ${cr.id} and created_at >= now() - interval '30 days'`;
      Object.assign(out, { inquiriesNew: n.fresh, views7d: n.v7, views30d: n.v30, rateCardClicks30d: n.rates, clipClicks30d: n.clips, inquiries30d: n.asks });
      const { items: inquiries, ...inquiriesPage } = await inquiriesOf(cr.id);
      Object.assign(out, { inquiries, inquiriesPage });
      if (isPro) {
        const events = await sql`
          select id, created_at, action, viewer_company, viewer_category, target_id from profile_views
          where creator_id = ${cr.id} and created_at >= now() - interval '30 days' order by created_at desc limit 40`;
        out.recentEvents = events.map((r) => ({
          id: String(r.id),
          at: new Date(r.created_at as string).toISOString(),
          action: String(r.action),
          company: String(r.viewer_company),
          category: MARKET_CATEGORIES[r.viewer_category as keyof typeof MARKET_CATEGORIES] ?? "",
          ...(r.target_id ? { targetId: String(r.target_id) } : {}),
        }));
        const top = await sql`
          select target_id, count(*)::int as clicks from profile_views
          where creator_id = ${cr.id} and action = 'clip' and target_id <> '' and created_at >= now() - interval '30 days'
          group by 1 order by 2 desc limit 8`;
        out.topTargets = top.map((r) => ({ targetId: String(r.target_id), label: cr.portfolio.find((p) => p.id === r.target_id)?.title ?? "คลิปที่ลบไปแล้ว", clicks: r.clicks }));
      }
      c.header("cache-control", "no-store");
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  .put("/hub/config", async (c) => {
    try {
      const u = requireUser(c);
      if (!u.creatorId) throw bad("สร้างโปรไฟล์ครีเอเตอร์ก่อน");
      const b = (await c.req.json()) as Partial<MediaKitConfig>;
      const cfg: MediaKitConfig = {
        theme: b.theme === "editorial" || b.theme === "contrast" || b.theme === "warm" ? b.theme : "clean",
        accent: /^#[0-9a-fA-F]{6}$/.test(String(b.accent ?? "")) ? String(b.accent) : DEFAULT_KIT.accent,
        layout: b.layout === "spotlight" ? "spotlight" : "grid",
        headline: str(b.headline, 120),
        showRateCard: b.showRateCard !== false,
        showStats: b.showStats !== false,
        showInquiry: b.showInquiry !== false,
        featuredIds: Array.isArray(b.featuredIds) ? [...new Set(b.featuredIds.map((x) => str(x, 60)).filter(Boolean))].slice(0, 6) : [],
      };
      await sql`update creators set media_kit = ${sql.json(cfg as never)}, updated_at = now() where id = ${u.creatorId}`;
      return c.json({ mediaKit: cfg });
    } catch (e) {
      return toResponse(e);
    }
  })

  .patch("/hub/inquiries/:id", async (c) => {
    try {
      const u = requireUser(c);
      const status = ((await c.req.json()) as { status?: string }).status;
      if (status !== "new" && status !== "replied" && status !== "converted") throw bad("สถานะไม่ถูกต้อง");
      const [row] = u.creatorId ? await sql`update media_inquiries set status = ${status} where id = ${c.req.param("id")} and creator_id = ${u.creatorId} returning *` : [];
      if (!row) throw notFound("ข้อความนี้");
      return c.json({ inquiry: fromRow(MEDIA_INQUIRIES, row) });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/:handle", async (c) => {
    try {
      const { cr } = await kitOf(c.req.param("handle"), c.get("user"));
      const owner = cr.userId ? withPlan(await byKey(sql, USERS, cr.userId)) : undefined;
      const rows = await sql`select * from services s where s.creator_id = ${cr.id} and ${listed()} order by created_at, id`;
      const card = creatorCard(cr, { serviceCount: rows.length });
      const services: ServiceCard[] = fromRows(SERVICES, rows).map((s) => ({ ...s, creator: card, startingPrice: Math.min(...s.packages.map((p) => p.price)) }));

      // what the creator's posts really got (they type the views in after posting) beats the profile's own average
      const [posts] = cr.userId
        ? await sql`select count(*)::int as n, coalesce(avg(views), 0)::int as avg from planner_items where user_id = ${cr.userId} and status = 'posted' and views > 0 and post_url is not null`
        : [{ n: 0, avg: 0 }];
      const typed = cr.platforms.filter((p) => p.avgViews > 0);
      const fromPosts = posts.n >= 3;
      const avg = fromPosts ? posts.avg : typed.length ? Math.round(typed.reduce((s, p) => s + p.avgViews, 0) / typed.length) : 0;

      const cfg: MediaKitConfig = { ...DEFAULT_KIT, ...(cr.mediaKit ?? {}) };
      const picked = cfg.featuredIds.map((x) => cr.portfolio.find((p) => p.id === x)).filter((p) => !!p);
      const out: PublicMediaKit = {
        creator: { ...card, bio: cr.bio, portfolio: cr.portfolio, onTimePct: cr.onTimePct, mediaKit: cfg },
        services: cfg.showRateCard ? services : [],
        avgViewsComputed: cfg.showStats ? avg : 0,
        avgViewsFrom: !cfg.showStats || !avg ? "none" : fromPosts ? "posts" : "platforms",
        postsCounted: fromPosts ? posts.n : 0,
        totalFollowers: cfg.showStats ? cr.platforms.reduce((s, p) => s + (p.followers || 0), 0) : 0,
        topClips: picked.length ? picked : [...cr.portfolio].sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 6),
        hideBranding: owner?.plan === "pro",
      };
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:handle/event", async (c) => {
    try {
      const viewer = c.get("user");
      const { cr, mine } = await kitOf(c.req.param("handle"), viewer);
      if (mine) return c.json({ ok: true });
      const b = (await c.req.json().catch(() => ({}))) as { action?: string; targetId?: string };
      const action = b.action === "ratecard" || b.action === "clip" ? b.action : "view";
      // only things that are on the page
      const target = action === "clip" ? (cr.portfolio.find((p) => p.id === b.targetId)?.id ?? "") : "";
      if (action === "clip" && !target) return c.json({ ok: true });
      if (await underDailyLimit(`kit:${addressKey(c)}`, "kit-event", 300)) await note(sql, cr.id, viewer, viewer ? `u:${viewer.id}` : visitorKey(c), action, target);
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/:handle/inquire", async (c) => {
    try {
      const viewer = c.get("user");
      const { cr, mine } = await kitOf(c.req.param("handle"), viewer);
      if (mine) throw bad("นี่คือหน้าของคุณเอง");
      if (isSample(cr) || !cr.userId) throw bad("หน้านี้เป็นครีเอเตอร์ตัวอย่าง ยังส่งข้อความหาไม่ได้");
      if (!{ ...DEFAULT_KIT, ...(cr.mediaKit ?? {}) }.showInquiry) throw bad("ครีเอเตอร์ปิดรับข้อความจากหน้านี้");
      const b = (await c.req.json()) as { brandName?: string; contact?: string; budget?: number; message?: string; website?: string };
      // a field people cannot see: only a bot fills it in
      if (str(b.website, 100)) return c.json({ ok: true });
      const brandName = str(b.brandName, 80);
      const contact = str(b.contact, 120);
      if (brandName.length < 2) throw bad("ใส่ชื่อแบรนด์หรือร้าน");
      if (contact.length < 4) throw bad("ใส่ช่องทางติดต่อกลับ เช่น LINE เบอร์โทร หรืออีเมล");
      if (!(await underDailyLimit(`kit:${addressKey(c)}`, "kit-inquire", 8)) || !(await underDailyLimit(`kit:${cr.id}`, "kit-inquire", 60)))
        throw new HttpError(429, "ส่งข้อความบ่อยเกินไป ลองใหม่พรุ่งนี้");
      const budget = Math.max(0, Math.min(10_000_000, int(b.budget)));
      const message = str(b.message, 1000);
      const userId = cr.userId;
      await tx(async (q) => {
        const at = now();
        const item = await insert(q, PLANNER, {
          id: id("pln"),
          userId,
          kind: "job",
          title: `งานใหม่จาก ${brandName}`,
          status: "idea",
          platforms: cr.platforms.slice(0, 1).map((p) => p.platform),
          brand: brandName,
          dealType: "paid",
          amount: budget,
          pay: "none",
          notes: message,
          checklist: [
            { id: id("chk"), text: "ตอบกลับและส่งเรตการ์ด", done: false },
            { id: id("chk"), text: "ตกลงบรีฟและวันส่งร่าง", done: false },
          ],
          crmStage: "lead",
          clientContact: contact,
          createdAt: at,
          updatedAt: at,
        });
        const inquiry: MediaInquiry = { id: id("inq"), creatorId: cr.id, brandName, contact, budget, message, status: "new", plannerItemId: item.id, createdAt: at };
        await insert(q, MEDIA_INQUIRIES, inquiry);
        await note(q, cr.id, viewer, "", "inquiry", inquiry.id);
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

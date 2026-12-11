/**
 * For employers (shops, brands, agencies): their profile, the creators they saved, and the AI
 * match that turns a brief into a short list of creators.
 *
 *   /profile    who is hiring; creators see the public part on job posts
 *   /overview   what needs attention now
 *   /saved      creators kept for later
 *   /match      brief → up to five creators with a fit score and reasons (ai/match.ts)
 *
 * Posting jobs and paying for work stay in /v1/market. An account can be both a creator and an
 * employer; nothing here depends on `users.role`.
 */
import { Hono } from "hono";
import { sql, tx } from "../db/sql";
import { CREATORS, fromRow } from "../db/tables";
import { matchCreators } from "../ai/match";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, servedUrl } from "../lib/blob";
import { creatorCard } from "../lib/creators";
import { runOf } from "../lib/credits";
import { employerOf, employerProfile, ensureEmployer } from "../lib/employers";
import { bad, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import {
  DEAL_TYPES,
  EMPLOYER_KINDS,
  MARKET_CATEGORIES,
  PLATFORMS,
  type EmployerKind,
  type EmployerOverview,
  type EmployerProfile,
  type MarketCategory,
  type MatchRequest,
} from "../shared/api/types";

/** briefs one account may send to the matcher in a day */
const MATCHES_PER_DAY = 40;

const link = (v: unknown) => {
  const s = str(v, 200);
  if (!s) return "";
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return /^https?:\/\/[^\s<>"']+\.[^\s<>"']+$/i.test(withScheme) ? withScheme : "";
};

export const employer = new Hono<Env>()
  .get("/profile", async (c) => {
    try {
      const u = requireUser(c);
      const e = await employerOf(sql, u.id);
      return c.json({ employer: e ? await employerProfile(sql, e) : undefined });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/profile", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<EmployerProfile>;
      const out = await tx(async (q) => {
        const name = str(b.name, 60);
        const cur = await employerOf(q, u.id, true);
        if (!cur && name.length < 2) throw bad("ใส่ชื่อร้านหรือแบรนด์ อย่างน้อย 2 ตัวอักษร");
        const e = cur ?? (await ensureEmployer(q, u, name));
        if (b.name !== undefined) {
          if (name.length < 2) throw bad("ใส่ชื่อร้านหรือแบรนด์ อย่างน้อย 2 ตัวอักษร");
          e.name = name;
        }
        if (b.kind !== undefined && b.kind in EMPLOYER_KINDS) e.kind = b.kind as EmployerKind;
        if (b.about !== undefined) e.about = str(b.about, 600);
        if (b.city !== undefined) e.city = str(b.city, 60);
        if (b.website !== undefined) e.website = link(b.website);
        if (b.shopUrl !== undefined) e.shopUrl = link(b.shopUrl);
        if (b.categories !== undefined)
          e.categories = [...new Set((Array.isArray(b.categories) ? b.categories : []).filter((k): k is MarketCategory => typeof k === "string" && k in MARKET_CATEGORIES))].slice(0, 4);
        if (b.logo !== undefined) {
          const logo = str(b.logo, 600);
          const served = logo ? servedUrl(logo, blobPath("images", u.id)) : "";
          if (logo && !served) throw bad("ใช้ได้เฉพาะรูปที่อัปโหลดผ่าน Edity");
          e.logo = served || undefined;
        }
        if (b.contactName !== undefined) e.contactName = str(b.contactName, 60);
        if (b.contactLine !== undefined) e.contactLine = str(b.contactLine, 60);
        if (b.contactPhone !== undefined) e.contactPhone = str(b.contactPhone, 20);
        await q`
          update employers set name = ${e.name}, kind = ${e.kind}, logo = ${e.logo ?? null}, about = ${e.about}, categories = ${q.json(e.categories)},
            website = ${e.website}, shop_url = ${e.shopUrl}, city = ${e.city},
            contact_name = ${e.contactName}, contact_line = ${e.contactLine}, contact_phone = ${e.contactPhone}, updated_at = now()
          where id = ${e.id}`;
        // job posts carry the name they were posted under; open ones follow a rename
        await q`update jobs set brand_name = ${e.name} where owner_id = ${u.id} and status = 'open'`;
        return employerProfile(q, e);
      });
      return c.json({ employer: out });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/overview", async (c) => {
    try {
      const u = requireUser(c);
      const [r] = await sql`
        select
          (select count(*)::int from jobs where owner_id = ${u.id} and status = 'open') as jobs_open,
          (select count(*)::int from proposals p join jobs j on j.id = p.job_id where j.owner_id = ${u.id} and j.status = 'open' and p.status = 'sent') as proposals_new,
          (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested', 'draft_approved', 'posted')) as orders_active,
          (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'draft_submitted', 'posted')) as orders_todo,
          (select count(*)::int from saved_creators where user_id = ${u.id}) as saved`;
      return c.json({
        jobsOpen: r.jobs_open,
        proposalsNew: r.proposals_new,
        ordersActive: r.orders_active,
        ordersToDo: r.orders_todo,
        saved: r.saved,
      } satisfies EmployerOverview);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- saved creators ---- */
  .get("/saved", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`
        select c.*, (select count(*)::int from services s where s.creator_id = c.id and s.status = 'published') as service_count
        from saved_creators sc join creators c on c.id = sc.creator_id
        where sc.user_id = ${u.id} and c.status = 'published'
        order by sc.created_at desc`;
      const items = rows.map((r) => creatorCard(fromRow(CREATORS, r), { serviceCount: Number(r.service_count), saved: true }));
      return c.json({ items, total: items.length });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/saved/:id", async (c) => {
    try {
      const u = requireUser(c);
      const [cr] = await sql`select id from creators where id = ${c.req.param("id")} and status = 'published'`;
      if (!cr) throw notFound("ครีเอเตอร์");
      const [{ n }] = await sql`select count(*)::int as n from saved_creators where user_id = ${u.id}`;
      if (n >= 200) throw bad("เก็บครีเอเตอร์ได้ไม่เกิน 200 คน");
      await sql`insert into saved_creators (user_id, creator_id) values (${u.id}, ${cr.id as string}) on conflict do nothing`;
      return c.json({ saved: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/saved/:id", async (c) => {
    try {
      const u = requireUser(c);
      await sql`delete from saved_creators where user_id = ${u.id} and creator_id = ${c.req.param("id")}`;
      return c.json({ saved: false });
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * Brief → up to five creators. Uses credits like other AI work (a few per brief); with no
   * credits left, or when the model cannot be reached, the answer is ranked from profile facts
   * alone and says so (`by: "rules"`).
   */
  .post("/match", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<MatchRequest>;
      const brief = str(b.brief, 1500);
      if (brief.length < 20) throw bad("เล่าว่าขายอะไร อยากได้คลิปแบบไหน อย่างน้อย 20 ตัวอักษร");
      if (!(await underDailyLimit(u.id, "match", MATCHES_PER_DAY))) throw new HttpError(429, "วันนี้ใช้ตัวช่วยหาครีเอเตอร์ครบจำนวนแล้ว ลองใหม่พรุ่งนี้ หรือเลือกดูจากรายชื่อครีเอเตอร์ได้เลย");
      const req: MatchRequest = {
        brief,
        ...(b.category && b.category in MARKET_CATEGORIES ? { category: b.category } : {}),
        ...(b.platform && b.platform in PLATFORMS ? { platform: b.platform } : {}),
        ...(int(b.budgetMax) > 0 ? { budgetMax: int(b.budgetMax) } : {}),
        ...(int(b.followerMin) > 0 ? { followerMin: int(b.followerMin) } : {}),
        ...(b.dealType && b.dealType in DEAL_TYPES ? { dealType: b.dealType } : {}),
      };
      c.header("cache-control", "no-store");
      return c.json(await matchCreators(req, u, runOf(c)));
    } catch (e) {
      return toResponse(e);
    }
  });

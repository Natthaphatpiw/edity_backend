/**
 * For employers (shops, brands, agencies): their profile, the creators they saved, and the AI
 * match that turns a brief into a short list of creators.
 *
 *   /profile    who is hiring; creators see the public part on job posts
 *   /overview   what needs attention now
 *   /saved      creators kept for later
 *   /match      brief → up to five creators with a fit score and reasons (ai/match.ts)
 *   /plan       the employer plan and what it saved
 *   /packs      prepaid clip packs: how many clips are left, and starting a campaign from one
 *   /campaigns  one brief for many creators: invite, take applications, hire, follow every order
 *
 * Posting single jobs and the orders themselves stay in /v1/market; paying is /v1/payments. An account can be both a creator and an
 * employer; nothing here depends on `users.role`.
 */
import { Hono } from "hono";
import { sql, tx } from "../db/sql";
import { byKey, CAMPAIGNS, CREATORS, fromRow, fromRows, insert, JOBS, save, UGC_PACK_ORDERS, type PackRow } from "../db/tables";
import { matchCreators } from "../ai/match";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, servedUrl } from "../lib/blob";
import { askAgain, briefObject, briefText, campaignDeliverables, hire, membersOf } from "../lib/campaigns";
import { creatorCard } from "../lib/creators";
import { runOf } from "../lib/credits";
import { employerOf, employerProfile, ensureEmployer } from "../lib/employers";
import { bad, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { underDailyLimit } from "../lib/limits";
import { adDays, orderView } from "../lib/orders";
import { asked, page } from "../lib/page";
import { activeEmployerPlan, EMPLOYER_PLANS, UGC_PACKS } from "../lib/plans";
import { payable, unblocked } from "../lib/safety";
import { hiring, listed, madeFromRemoved, removedPost } from "../lib/takedown";
import {
  CAMPAIGN_GOALS,
  DEAL_TYPES,
  EMPLOYER_KINDS,
  FEES,
  MARKET_CATEGORIES,
  PLATFORMS,
  type Campaign,
  type CampaignGoal,
  type EmployerKind,
  type EmployerOverview,
  type EmployerProfile,
  type JobPost,
  type MarketCategory,
  type MatchRequest,
  type Platform,
} from "../shared/api/types";

const plainPack = ({ paymentId: _p, ...o }: PackRow) => o;
const brandPerCampaign = (e: { plan?: string; planUntil?: string } | undefined) => activeEmployerPlan(e?.plan, e?.planUntil) === "agency";
const planOfEmployer = (e: { plan?: string; planUntil?: string } | undefined) => EMPLOYER_PLANS[activeEmployerPlan(e?.plan, e?.planUntil)];

/** the parts of a campaign the employer may write; `ownBrand`: the plan lets each campaign carry its own brand name */
function campaignFields(b: Partial<Campaign>, cur: Campaign, max: number, ownBrand: boolean): Campaign {
  const platforms = Array.isArray(b.platforms) ? b.platforms.filter((p): p is Platform => p in PLATFORMS).slice(0, 4) : cur.platforms;
  const title = b.title !== undefined ? str(b.title, 120) : cur.title;
  if (title.length < 4) throw bad("ใส่ชื่อแคมเปญอย่างน้อย 4 ตัวอักษร");
  const budget = b.budgetPerCreator !== undefined ? int(b.budgetPerCreator) : cur.budgetPerCreator;
  const goal = b.goal && b.goal in CAMPAIGN_GOALS ? (b.goal as CampaignGoal) : cur.goal;
  if (goal !== "barter" && budget < 300) throw bad("ค่าจ้างต่อคนอย่างน้อย 300 บาท");
  if (budget > 1_000_000) throw bad("ค่าจ้างต่อคนไม่เกิน 1,000,000 บาท");
  return {
    ...cur,
    title,
    goal,
    brandName: ownBrand && b.brandName !== undefined ? str(b.brandName, 60) || cur.brandName : cur.brandName,
    productName: b.productName !== undefined ? str(b.productName, 120) : cur.productName,
    category: b.category && b.category in MARKET_CATEGORIES ? b.category : cur.category,
    platforms: platforms.length ? platforms : ["tiktok"],
    brief: b.brief !== undefined ? briefObject(b.brief) : cur.brief,
    budgetPerCreator: Math.max(0, budget),
    creatorsWanted: b.creatorsWanted !== undefined ? Math.min(max, Math.max(1, int(b.creatorsWanted, 5))) : cur.creatorsWanted,
    days: b.days !== undefined ? Math.min(60, Math.max(1, int(b.days, 7))) : cur.days,
    evergreen: b.evergreen !== undefined ? !!b.evergreen : cur.evergreen,
    threeHooks: b.threeHooks !== undefined ? !!b.threeHooks : cur.threeHooks,
    sparkAdsDays: b.sparkAdsDays !== undefined ? adDays(b.sparkAdsDays) : cur.sparkAdsDays,
    editableHandoff: b.editableHandoff !== undefined ? !!b.editableHandoff : cur.editableHandoff,
    sendsProduct: b.sendsProduct !== undefined ? !!b.sendsProduct : cur.sendsProduct,
    agreementText: b.agreementText !== undefined ? str(b.agreementText, 3000) : cur.agreementText,
  };
}

/** the public post that lets creators apply to a campaign */
function jobOfCampaign(camp: Campaign, brandName: string): JobPost {
  return {
    id: camp.jobId ?? id("job"),
    ownerId: camp.employerUserId,
    brandName: camp.brandName || brandName,
    title: camp.title,
    body: [camp.productName && `สินค้า: ${camp.productName}`, briefText(camp.brief)].filter(Boolean).join("\n") || camp.title,
    category: camp.category,
    platforms: camp.platforms,
    budgetMin: camp.budgetPerCreator,
    budgetMax: camp.budgetPerCreator,
    deliverables: campaignDeliverables(camp),
    followerMin: 0,
    due: new Date(Date.now() + (camp.days + 7) * 86_400_000).toISOString().slice(0, 10),
    status: "open",
    proposalCount: 0,
    createdAt: now(),
    images: [],
    dealType: camp.goal === "barter" ? "barter" : camp.goal === "affiliate" ? "affiliate" : "paid",
    creatorsWanted: camp.creatorsWanted,
    // ad rights have their own field (sparkAdsDays); this one is for other uses
    usageRights: "",
    sendsProduct: camp.sendsProduct,
    goal: camp.goal,
    smartBrief: camp.brief,
    evergreen: camp.evergreen,
    threeHooks: camp.threeHooks,
    sparkAdsDays: camp.sparkAdsDays,
    editableHandoff: camp.editableHandoff,
    agreementText: camp.agreementText,
    campaignId: camp.id,
  };
}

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
        const oldName = e.name;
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
        if (b.taxId !== undefined) e.taxId = str(b.taxId, 20);
        if (b.taxAddress !== undefined) e.taxAddress = str(b.taxAddress, 300);
        await q`
          update employers set name = ${e.name}, kind = ${e.kind}, logo = ${e.logo ?? null}, about = ${e.about}, categories = ${q.json(e.categories)},
            website = ${e.website}, shop_url = ${e.shopUrl}, city = ${e.city},
            contact_name = ${e.contactName}, contact_line = ${e.contactLine}, contact_phone = ${e.contactPhone},
            tax_id = ${e.taxId ?? ""}, tax_address = ${e.taxAddress ?? ""}, updated_at = now()
          where id = ${e.id}`;
        // job posts carry the name they were posted under; open ones follow a rename. A campaign that an
        // agency runs under a client's brand keeps that brand
        if (cur && oldName !== e.name) {
          await q`update jobs set brand_name = ${e.name} where owner_id = ${u.id} and status = 'open' and (campaign_id is null or brand_name = ${oldName})`;
          await q`update campaigns set brand_name = ${e.name} where employer_user_id = ${u.id} and status <> 'completed' and brand_name = ${oldName}`;
        }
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
          (select count(*)::int from jobs j where owner_id = ${u.id} and ${hiring()}) as jobs_open,
          (select count(*)::int from proposals p join jobs j on j.id = p.job_id left join creators c on c.id = p.creator_id
           where j.owner_id = ${u.id} and ${hiring()} and p.status = 'sent' and ${unblocked(u, sql`c.user_id`)}) as proposals_new,
          (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested', 'draft_approved', 'posted')) as orders_active,
          (select count(*)::int from orders where buyer_id = ${u.id} and status in ('awaiting_payment', 'draft_submitted', 'posted') and ${payable(u)}) as orders_todo,
          (select count(*)::int from saved_creators sc join creators c on c.id = sc.creator_id where sc.user_id = ${u.id} and ${unblocked(u, sql`c.user_id`)}) as saved`;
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
        select c.*, (select count(*)::int from services s where s.creator_id = c.id and ${listed()}) as service_count
        from saved_creators sc join creators c on c.id = sc.creator_id
        where sc.user_id = ${u.id} and c.status = 'published' and ${unblocked(u, sql`c.user_id`)}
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
      const [cr] = await sql`select id from creators where id = ${c.req.param("id")} and status = 'published' and ${unblocked(u, sql`user_id`)}`;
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
      const limit = planOfEmployer(await employerOf(sql, u.id)).aiMatchesPerMonth;
      if (limit >= 0) {
        const [r] = await sql`
          select count(*)::int as n from credit_ledger
          where user_id = ${u.id} and kind = 'match' and created_at >= date_trunc('month', now())`;
        if (Number(r.n) >= limit) throw new HttpError(402, `แพ็กเกจฟรีใช้ AI Match ได้เดือนละ ${limit} ครั้ง และเดือนนี้ใช้ครบแล้ว เลือกดูจากรายชื่อครีเอเตอร์ได้ไม่จำกัด`, "plan");
      }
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
  })

  /* ---- plan ---- */
  .get("/plan", async (c) => {
    try {
      const u = requireUser(c);
      const emp = await employerOf(sql, u.id);
      const current = activeEmployerPlan(emp?.plan, emp?.planUntil);
      const [used] = await sql`
        select count(*)::int as matches_this_month from credit_ledger
        where user_id = ${u.id} and kind = 'match' and created_at >= date_trunc('month', now())`;
      const [vol] = await sql`
        select coalesce(sum(price), 0)::int as spend from orders
        where buyer_id = ${u.id} and status not in ('awaiting_payment', 'cancelled', 'refunded')
          and created_at >= now() - interval '30 days'`;
      const monthlySpendThb = Number(vol?.spend ?? 0);
      const proSavingsThb = Math.round((monthlySpendThb * (FEES.buyerPct - FEES.buyerProPct)) / 100);
      return c.json({
        plan: current,
        ...(current !== "free" && emp?.planUntil ? { until: emp.planUntil } : {}),
        plans: EMPLOYER_PLANS,
        matchesThisMonth: Number(used?.matches_this_month ?? 0),
        monthlySpendThb,
        proSavingsThb,
      });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- prepaid clip packs ---- */
  .get("/packs", async (c) => {
    try {
      const u = requireUser(c);
      const { rows, ...more } = await page(asked(c), {
        name: "packs",
        max: 50,
        select: sql`*`,
        from: sql`ugc_pack_orders`,
        // `open=1`: packs with clips left to hire with
        where: sql`employer_user_id = ${u.id} ${c.req.query("open") === "1" ? sql`and clips_used < clips_total and status = 'active'` : sql``}`,
        // paid for and still without a brief: the next thing to do
        order: [
          { by: sql`(campaign_id is null)`, type: "bool", desc: true },
          { by: sql`created_at`, type: "time", desc: true },
          { by: sql`id`, type: "text" },
        ],
      });
      const items = fromRows(UGC_PACK_ORDERS, rows).map(plainPack);
      // `orders`: the name from before there were pages
      return c.json({ packs: Object.values(UGC_PACKS), items, orders: items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- campaigns ---- */
  .get("/campaigns", async (c) => {
    try {
      const u = requireUser(c);
      const { rows, ...more } = await page(asked(c), {
        name: "campaigns",
        max: 100,
        select: sql`cp.*,
          (select count(*)::int from campaign_members cm join creators c on c.id = cm.creator_id
           where cm.campaign_id = cp.id and cm.status <> 'declined' and (cm.order_id is not null or ${unblocked(u, sql`c.user_id`)})) as member_count,
          (select count(*)::int from orders o where o.campaign_id = cp.id and o.status not in ('cancelled', 'refunded')) as hired_count`,
        from: sql`campaigns cp`,
        // `open=1`: only those that can still take people
        where: sql`cp.employer_user_id = ${u.id} ${c.req.query("open") === "1" ? sql`and cp.status <> 'completed'` : sql``}`,
        order: [
          { by: sql`(cp.status = 'completed')`, type: "bool" },
          { by: sql`cp.created_at`, type: "time", desc: true },
          { by: sql`cp.id`, type: "text" },
        ],
      });
      const [n] = await sql`select count(*)::int as running from campaigns where employer_user_id = ${u.id} and status <> 'completed'`;
      return c.json({ items: rows.map((r) => ({ ...fromRow(CAMPAIGNS, r), memberCount: Number(r.member_count), hiredCount: Number(r.hired_count) })), ...more, running: n.running });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** `publish: true` also puts it on the job board; `packOrderId` pays every hire from a prepaid pack */
  .post("/campaigns", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<Campaign> & { publish?: boolean };
      const out = await tx(async (q) => {
        const emp = await ensureEmployer(q, u, u.name);
        const max = planOfEmployer(emp).maxCreatorsPerCampaign;
        const blank: Campaign = {
          id: id("cmp"),
          employerUserId: u.id,
          title: "",
          goal: "ugc_ads",
          productName: "",
          category: emp.categories[0] ?? "beauty",
          platforms: ["tiktok"],
          brief: {},
          budgetPerCreator: 1500,
          creatorsWanted: Math.min(5, max),
          evergreen: false,
          threeHooks: false,
          sparkAdsDays: 0,
          editableHandoff: false,
          sendsProduct: false,
          agreementText: "",
          status: "open",
          brandName: emp.name,
          days: 7,
          createdAt: now(),
        };
        let input: Partial<Campaign> = b;
        let pack: PackRow | undefined;
        if (b.packOrderId) {
          pack = await byKey(q, UGC_PACK_ORDERS, str(b.packOrderId, 60), true);
          if (!pack || pack.employerUserId !== u.id) throw notFound("แพ็กคลิป");
          if (pack.campaignId) throw bad("แพ็กนี้เปิดแคมเปญไปแล้ว");
          const def = UGC_PACKS[pack.packId];
          // the pack fixes the price and the rights; the brief is the employer's
          input = { ...b, goal: "ugc_ads", budgetPerCreator: def.creatorThb, sparkAdsDays: def.adDays, editableHandoff: def.editableHandoff, creatorsWanted: pack.clipsTotal };
        }
        const fields = campaignFields(input, blank, pack ? Math.max(max, pack.clipsTotal) : max, brandPerCampaign(emp));
        const camp = await insert(q, CAMPAIGNS, { ...fields, ...(pack ? { packOrderId: pack.id } : {}) });
        if (pack) {
          pack.campaignId = camp.id;
          await save(q, UGC_PACK_ORDERS, pack);
        }
        if (b.publish) {
          const job = await insert(q, JOBS, jobOfCampaign(camp, emp.name));
          camp.jobId = job.id;
          await save(q, CAMPAIGNS, camp);
        }
        return camp;
      });
      return c.json({ campaign: { ...out, memberCount: 0, hiredCount: 0 } });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/campaigns/:id", async (c) => {
    try {
      const u = requireUser(c);
      const camp = await byKey(sql, CAMPAIGNS, c.req.param("id"));
      if (!camp || camp.employerUserId !== u.id) throw notFound("แคมเปญ");
      const [members, pack, job] = await Promise.all([membersOf(sql, camp.id, u), byKey(sql, UGC_PACK_ORDERS, camp.packOrderId), byKey(sql, JOBS, camp.jobId)]);
      const hired = members.filter((m) => m.order).length;
      return c.json({ campaign: { ...camp, jobOpen: job?.status === "open" && !job.removedAt, ...(job?.removedAt ? { jobRemoved: true } : {}), memberCount: members.filter((m) => m.status !== "declined").length, hiredCount: hired }, members, ...(pack ? { pack: plainPack(pack) } : {}) });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** edits the brief, opens or closes applications (`publish`), or ends the campaign (`status: "completed"`) */
  .patch("/campaigns/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Partial<Campaign> & { publish?: boolean };
      const out = await tx(async (q) => {
        const cur = await byKey(q, CAMPAIGNS, c.req.param("id"), true);
        if (!cur || cur.employerUserId !== u.id) throw notFound("แคมเปญ");
        const emp = await employerOf(q, u.id);
        const input = cur.packOrderId ? { ...b, goal: undefined, budgetPerCreator: undefined, sparkAdsDays: undefined, editableHandoff: undefined, creatorsWanted: undefined } : b;
        const camp = campaignFields(input, cur, Math.max(planOfEmployer(emp).maxCreatorsPerCampaign, cur.creatorsWanted), brandPerCampaign(emp));
        if (b.status === "completed") camp.status = "completed";
        else if (b.status === "active" && cur.status === "completed") camp.status = "active";
        const open = b.publish ?? (b.status === "completed" ? false : undefined);
        if (camp.jobId) {
          const job = await byKey(q, JOBS, camp.jobId, true);
          if (job) {
            if (job.removedAt && open) throw removedPost();
            const next = jobOfCampaign(camp, emp?.name ?? u.name);
            await save(q, JOBS, { ...next, createdAt: job.createdAt, images: job.images, proposalCount: job.proposalCount, featuredUntil: job.featuredUntil, removedAt: job.removedAt, status: open === undefined ? job.status : open ? "open" : "closed" });
          }
        } else if (open) camp.jobId = (await insert(q, JOBS, jobOfCampaign(camp, emp?.name ?? u.name))).id;
        return { campaign: await save(q, CAMPAIGNS, camp), askedAgain: await askAgain(q, cur, camp) };
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** asks creators to join; they answer in Creator Hub (sample creators say yes at once) */
  .post("/campaigns/:id/invite", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { creatorIds?: string[]; note?: string };
      const ids = [...new Set((Array.isArray(b.creatorIds) ? b.creatorIds : []).map((x) => str(x, 60)).filter(Boolean))].slice(0, 50);
      if (!ids.length) throw bad("เลือกครีเอเตอร์อย่างน้อย 1 คน");
      const note = str(b.note, 300);
      const invited = await tx(async (q) => {
        const camp = await byKey(q, CAMPAIGNS, c.req.param("id"), true);
        if (!camp || camp.employerUserId !== u.id) throw notFound("แคมเปญ");
        if (camp.status === "completed") throw bad("แคมเปญนี้ปิดแล้ว");
        if (await madeFromRemoved(q, camp)) throw removedPost();
        const plan = planOfEmployer(await employerOf(q, u.id));
        const max = Math.max(plan.maxCreatorsPerCampaign, camp.packOrderId ? camp.creatorsWanted * 2 : 0);
        const fresh = await q`
          select id, (demo and user_id is null) as sample from creators
          where id in ${q(ids)} and status = 'published' and (user_id is null or user_id <> ${u.id}) and ${unblocked(u, sql`user_id`)}
            and not exists (select 1 from campaign_members m where m.campaign_id = ${camp.id} and m.creator_id = creators.id)`;
        const [{ n }] = await q`select count(*)::int as n from campaign_members where campaign_id = ${camp.id} and status <> 'declined'`;
        if (n + fresh.length > max) throw new HttpError(402, `แพ็กเกจ${plan.name}มีครีเอเตอร์ได้ไม่เกิน ${max} คนต่อแคมเปญ ตอนนี้มี ${n} คน`, "plan");
        for (const r of fresh)
          await q`
            insert into campaign_members (id, campaign_id, creator_id, status, note)
            values (${id("cmem")}, ${camp.id}, ${String(r.id)}, ${r.sample ? "applied" : "invited"}, ${note})
            on conflict (campaign_id, creator_id) do nothing`;
        return fresh.length;
      });
      return c.json({ ok: true, invited });
    } catch (e) {
      return toResponse(e);
    }
  })

  /** hires someone who said yes: makes their order (already paid when the campaign runs on a pack) */
  .post("/campaigns/:id/members/:mid/hire", async (c) => {
    try {
      const u = requireUser(c);
      const ctx = await tx(async (q) => {
        const out = await hire(q, u, c.req.param("id"), c.req.param("mid"));
        // their offer on the job board, if that is how they came, is answered too
        if (out.o.jobId) await q`update proposals set status = 'accepted' where job_id = ${out.o.jobId} and creator_id = ${out.o.creatorId} and status = 'sent'`;
        return out;
      });
      return c.json(await orderView(ctx, u));
    } catch (e) {
      return toResponse(e);
    }
  })

  /** takes someone off the list before they are hired */
  .delete("/campaigns/:id/members/:mid", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`
        delete from campaign_members m using campaigns cp
        where m.id = ${c.req.param("mid")} and m.campaign_id = ${c.req.param("id")} and cp.id = m.campaign_id and cp.employer_user_id = ${u.id}
          and not exists (select 1 from orders o where o.id = m.order_id and o.status not in ('cancelled', 'refunded'))
        returning m.id`;
      if (!rows[0]) throw bad("จ้างไปแล้ว เอาออกจากแคมเปญไม่ได้");
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

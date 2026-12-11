/**
 * Creator Hub: what a creator manages about themself.
 *
 *   /profile     the profile employers see (draft until the creator publishes it), private contact
 *   /services    the creator's own services: create, edit, pause, delete
 *   /portfolio   past work shown on the profile
 *   /videos      the video library (paid plans): clips kept in Edity's storage
 *   /plan        the Creator Hub plan and storage used
 *   /planner     content calendar, paid work and income the creator tracks themself
 *   /overview    what needs attention now
 *
 * Every route needs a signed-in user and only ever touches that user's own rows.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRows, insert, PLANNER, remove, save, SERVICES, USERS, VIDEOS, type PlannerRow, type VideoRow } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, deleteBlob, servedUrl, statBlob } from "../lib/blob";
import { createCreatorFor, freeHandle, missingFor } from "../lib/creators";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { grantPlanCredits, planOf, planState, SELF_SERVE, switchPlan, withPlan } from "../lib/plans";
import {
  AGE_GROUPS,
  CONTENT_STYLES,
  DEAL_TYPES,
  MARKET_CATEGORIES,
  PLANNER_STATUS,
  PLATFORMS,
  type AgeGroup,
  type CreatorContact,
  type CreatorProfile,
  type CreatorVideo,
  type DealType,
  type HubOverview,
  type HubProfile,
  type PlannerData,
  type PlannerItem,
  type PlannerOrder,
  type Platform,
  type PlatformStat,
  type PortfolioItem,
  type Service,
  type ServicePackage,
  type User,
} from "../shared/api/types";

const MAX_SERVICES = 12;
const MAX_PORTFOLIO = 12;
const MAX_VIDEOS = 300;
const MAX_PLANNER_ITEMS = 1500;

/* ---------------- input helpers ---------------- */
const link = (v: unknown, max = 300) => {
  const s = str(v, max);
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : "";
};
/** the valid, distinct members of `v` */
function pick<T extends string>(v: unknown, all: Record<T, unknown> | readonly T[], max: number): T[] {
  const ok = (x: unknown): x is T => typeof x === "string" && (Array.isArray(all) ? (all as readonly string[]).includes(x) : x in (all as object));
  return Array.isArray(v) ? [...new Set(v.filter(ok))].slice(0, max) : [];
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * A picture the account may show: one it uploaded (its own folder in the store), a picture that
 * ships with the web app, or its sign-in picture. "" clears it. Anything else is refused, so a
 * profile can never point at a file on someone else's server.
 */
function picture(v: unknown, u: User): string {
  const s = str(v, 600);
  if (!s) return "";
  if (/^\/brand\/[\w./-]+$/.test(s) && !s.includes("..")) return s;
  if (u.image && s === u.image) return s;
  const served = servedUrl(s, blobPath("images", u.id));
  if (!served) throw bad("ใช้ได้เฉพาะรูปที่อัปโหลดผ่าน Edity");
  return served;
}

/** the user's row (locked) and creator profile; `create` makes an empty draft when there is none */
async function mine(q: Q, userId: string, create: boolean): Promise<{ user: User; creator?: CreatorProfile }> {
  const user = (await byKey(q, USERS, userId, true))!;
  let creator = await byKey(q, CREATORS, user.creatorId, true);
  if (!creator && create) {
    creator = await createCreatorFor(q, user);
    await q`update users set creator_id = ${creator.id}, updated_at = now() where id = ${user.id}`;
  }
  return { user, creator };
}

async function contactOf(q: Q, creatorId: string | undefined): Promise<CreatorContact> {
  const [r] = creatorId ? await q`select contact from creators where id = ${creatorId}` : [];
  const c = (r?.contact ?? {}) as Partial<CreatorContact>;
  return { line: c.line ?? "", phone: c.phone ?? "", email: c.email ?? "" };
}

const profileOut = async (q: Q, creator: CreatorProfile | undefined): Promise<HubProfile> => ({
  ...(creator ? { creator } : {}),
  contact: await contactOf(q, creator?.id),
  missing: creator ? missingFor(creator) : ["name", "bio", "categories", "platforms"],
});

/* ---------------- services ---------------- */
const TIERS: ServicePackage["tier"][] = ["basic", "standard", "premium"];
const TIER_NAME = { basic: "เริ่มต้น", standard: "มาตรฐาน", premium: "จัดเต็ม" } as const;

function packagesFrom(v: unknown): ServicePackage[] {
  const list = (Array.isArray(v) ? v : []).slice(0, 3) as Partial<ServicePackage>[];
  if (!list.length) throw bad("ใส่แพ็กเกจอย่างน้อยหนึ่งแบบ");
  return list.map((p, i) => {
    const price = int(p.price);
    if (price < 100 || price > 1_000_000) throw bad("ราคาแพ็กเกจต้องอยู่ระหว่าง 100 ถึง 1,000,000 บาท");
    const deliverables = (Array.isArray(p.deliverables) ? p.deliverables : []).map((d) => str(d, 120)).filter(Boolean).slice(0, 8);
    if (!deliverables.length) throw bad("บอกว่าลูกค้าจะได้อะไรในแต่ละแพ็กเกจ อย่างน้อยหนึ่งข้อ");
    return {
      tier: TIERS[i],
      name: str(p.name, 40) || TIER_NAME[TIERS[i]],
      description: str(p.description, 200),
      price,
      days: clamp(int(p.days, 7), 1, 90),
      revisions: clamp(int(p.revisions, 1), 0, 10),
      deliverables,
      usageRights: str(p.usageRights, 120),
    };
  });
}

/** a service from a request body; `base` is the row being edited */
function serviceFrom(b: Partial<Service>, u: User, base: Service): Service {
  const title = str(b.title ?? base.title, 100);
  if (title.length < 8) throw bad("ชื่อบริการสั้นเกินไป (อย่างน้อย 8 ตัวอักษร)");
  const description = str(b.description ?? base.description, 3000);
  if (description.length < 30) throw bad("เล่ารายละเอียดบริการอย่างน้อย 30 ตัวอักษร");
  const platforms = b.platforms !== undefined ? pick(b.platforms, PLATFORMS, 4) : base.platforms;
  if (!platforms.length) throw bad("เลือกแพลตฟอร์มที่จะลงงานอย่างน้อยหนึ่งที่");
  return {
    ...base,
    title,
    description,
    category: b.category && b.category in MARKET_CATEGORIES ? b.category : base.category,
    platforms,
    cover: b.cover !== undefined ? picture(b.cover, u) : base.cover,
    packages: b.packages !== undefined ? packagesFrom(b.packages) : base.packages,
    faq:
      b.faq !== undefined
        ? (Array.isArray(b.faq) ? b.faq : [])
            .map((f) => ({ q: str(f?.q, 120), a: str(f?.a, 400) }))
            .filter((f) => f.q && f.a)
            .slice(0, 6)
        : base.faq,
  };
}

/* ---------------- planner ---------------- */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** applies the keys present in `b` to `it`; null clears an optional field */
function applyPlanner(it: PlannerItem, b: Record<string, unknown>) {
  if ("kind" in b && ["content", "job", "income"].includes(b.kind as string)) it.kind = b.kind as PlannerItem["kind"];
  if ("title" in b) {
    const t = str(b.title, 120);
    if (!t) throw bad("ใส่ชื่อรายการ");
    it.title = t;
  }
  if ("status" in b && typeof b.status === "string" && b.status in PLANNER_STATUS) it.status = b.status as PlannerItem["status"];
  if ("date" in b) it.date = typeof b.date === "string" && DATE.test(b.date) && !Number.isNaN(Date.parse(b.date)) ? b.date : undefined;
  if ("time" in b) it.time = typeof b.time === "string" && TIME.test(b.time) ? b.time : undefined;
  // a time belongs to a day: without a date there is nothing for it to be the time of
  if (!it.date) it.time = undefined;
  if ("platforms" in b) it.platforms = pick(b.platforms, PLATFORMS, 7);
  if ("brand" in b) it.brand = str(b.brand, 60);
  if ("dealType" in b) it.dealType = typeof b.dealType === "string" && b.dealType in DEAL_TYPES ? (b.dealType as DealType) : undefined;
  if ("amount" in b) it.amount = clamp(int(b.amount), 0, 100_000_000);
  if ("pay" in b && ["none", "waiting", "paid"].includes(b.pay as string)) it.pay = b.pay as PlannerItem["pay"];
  if ("notes" in b) it.notes = str(b.notes, 4000);
  if ("checklist" in b)
    it.checklist = (Array.isArray(b.checklist) ? b.checklist : [])
      .map((c: { id?: unknown; text?: unknown; done?: unknown }) => ({ id: str(c?.id, 24) || id("chk"), text: str(c?.text, 160), done: !!c?.done }))
      .filter((c) => c.text)
      .slice(0, 30);
  if ("draftUrl" in b) it.draftUrl = link(b.draftUrl) || undefined;
  if ("postUrl" in b) it.postUrl = link(b.postUrl) || undefined;
  if ("views" in b) it.views = b.views === null || b.views === "" || b.views === undefined ? undefined : clamp(int(b.views), 0, 2_000_000_000);
  // money needs a state: an amount with "none" would never show up in the income sums
  if (it.amount > 0 && it.pay === "none") it.pay = "waiting";
  // the creator's own clip earns nothing by itself: money is tracked on jobs and income only, so
  // an item changed back to "content" drops the amount it carried and no sum counts it
  if (it.kind === "content") it.amount = 0;
  if (it.amount === 0 && it.kind !== "income") it.pay = "none";
  it.updatedAt = now();
}

const plannerOut = ({ userId: _u, ...it }: PlannerRow): PlannerItem => it;
const videoOut = ({ userId: _u, ...v }: VideoRow): CreatorVideo => v;

const NEEDS_PRO = () => new HttpError(402, "คลังวิดีโอเป็นของแพ็กเกจ Pro", "plan");

export const hub = new Hono<Env>()
  /* ---- overview ---- */
  .get("/overview", async (c) => {
    try {
      const u = requireUser(c);
      const cr = await byKey(sql, CREATORS, u.creatorId);
      const out: HubOverview = {
        profile: cr ? { status: cr.status ?? "draft", missing: missingFor(cr), handle: cr.handle } : { status: "none", missing: ["name", "bio", "categories", "platforms"] },
        services: { published: 0, draft: 0 },
        proposalsWaiting: 0,
        ordersActive: 0,
        ordersToDo: 0,
        jobsForMe: 0,
      };
      if (cr) {
        const [s] = await sql`
          select count(*) filter (where status = 'published')::int as published, count(*) filter (where status <> 'published')::int as draft
          from services where creator_id = ${cr.id}`;
        out.services = { published: s.published, draft: s.draft };
        const [p] = await sql`
          select count(*)::int as n from proposals p join jobs j on j.id = p.job_id
          where p.creator_id = ${cr.id} and p.status = 'sent' and j.status = 'open'`;
        out.proposalsWaiting = p.n;
        const [o] = await sql`
          select count(*) filter (where status in ('in_progress', 'draft_submitted', 'revision_requested', 'draft_approved', 'posted'))::int as active,
                 count(*) filter (where status in ('in_progress', 'revision_requested', 'draft_approved'))::int as todo
          from orders where creator_id = ${cr.id}`;
        out.ordersActive = o.active;
        out.ordersToDo = o.todo;
        if (cr.categories.length) {
          const [j] = await sql`select count(*)::int as n from jobs where status = 'open' and owner_id <> ${u.id} and category in ${sql(cr.categories)}`;
          out.jobsForMe = j.n;
        }
      }
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- profile ---- */
  .get("/profile", async (c) => {
    try {
      const u = requireUser(c);
      return c.json(await profileOut(sql, await byKey(sql, CREATORS, u.creatorId)));
    } catch (e) {
      return toResponse(e);
    }
  })

  /**
   * Saves the fields that are present. `publish: true` asks to make the profile visible to
   * employers (refused while required fields are missing); `publish: false` hides it again.
   */
  .put("/profile", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<CreatorProfile> & { contact?: Partial<CreatorContact>; publish?: boolean };
      const out = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        if (b.name !== undefined) {
          const name = str(b.name, 60);
          if (name.length < 2) throw bad("ใส่ชื่อที่ใช้ในวงการ อย่างน้อย 2 ตัวอักษร");
          cr.name = name;
        }
        if (b.handle !== undefined) {
          const handle = str(b.handle, 24).toLowerCase().replace(/^@/, "");
          if (!/^[a-z0-9][a-z0-9._]{2,23}$/.test(handle)) throw bad("ชื่อลิงก์ใช้ได้เฉพาะ a-z ตัวเลข จุด และขีดล่าง ยาว 3 ถึง 24 ตัว");
          if (handle !== cr.handle) {
            if ((await freeHandle(q, handle, cr.id)) !== handle) throw bad("ชื่อลิงก์นี้มีคนใช้แล้ว");
            cr.handle = handle;
          }
        }
        if (b.tagline !== undefined) cr.tagline = str(b.tagline, 80);
        if (b.bio !== undefined) cr.bio = str(b.bio, 600);
        if (b.city !== undefined) cr.city = str(b.city, 60);
        if (b.avatar !== undefined) cr.avatar = picture(b.avatar, user) || undefined;
        if (b.categories !== undefined) cr.categories = pick(b.categories, MARKET_CATEGORIES, 4);
        if (b.styles !== undefined) cr.styles = pick(b.styles, CONTENT_STYLES, 4);
        if (b.dealTypes !== undefined) cr.dealTypes = pick(b.dealTypes, DEAL_TYPES, 4);
        if (b.rateFrom !== undefined) cr.rateFrom = clamp(int(b.rateFrom), 0, 10_000_000);
        if (b.availability !== undefined && ["open", "limited", "closed"].includes(b.availability)) cr.availability = b.availability;
        if (b.platforms !== undefined) {
          const seen = new Set<string>();
          cr.platforms = (Array.isArray(b.platforms) ? b.platforms : [])
            .filter((p): p is PlatformStat => !!p && typeof p.platform === "string" && p.platform in PLATFORMS && !seen.has(p.platform) && !!seen.add(p.platform))
            .slice(0, 7)
            .map((p) => {
              const url = link(p.url, 200);
              return { platform: p.platform, followers: clamp(int(p.followers), 0, 500_000_000), avgViews: clamp(int(p.avgViews), 0, 2_000_000_000), ...(url ? { url } : {}) };
            });
        }
        if (b.audience !== undefined) {
          const a = b.audience ?? {};
          const pct = a.femalePct === undefined || a.femalePct === null || (a.femalePct as unknown) === "" ? undefined : clamp(int(a.femalePct), 0, 100);
          const ages = pick<AgeGroup>(a.ages, AGE_GROUPS, AGE_GROUPS.length);
          const note = str(a.note, 160);
          cr.audience = { ...(pct !== undefined ? { femalePct: pct } : {}), ...(ages.length ? { ages } : {}), ...(note ? { note } : {}) };
        }
        const missing = missingFor(cr);
        if (b.publish === true) {
          if (missing.length) throw new HttpError(400, "ยังเปิดโปรไฟล์ไม่ได้ กรอกข้อมูลที่จำเป็นให้ครบก่อน", "incomplete");
          cr.status = "published";
        } else if (b.publish === false) cr.status = "draft";
        // a published profile that loses a required field goes back to draft instead of showing half-empty
        else if (cr.status === "published" && missing.length) cr.status = "draft";
        await save(q, CREATORS, cr);
        if (b.contact) {
          const contact: CreatorContact = { line: str(b.contact.line, 60), phone: str(b.contact.phone, 20), email: str(b.contact.email, 120) };
          await q`update creators set contact = ${q.json({ ...contact })}, updated_at = now() where id = ${cr.id}`;
        } else await q`update creators set updated_at = now() where id = ${cr.id}`;
        return profileOut(q, cr);
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- portfolio ---- */
  .put("/portfolio", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as { items?: Partial<PortfolioItem>[] };
      const out = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        const list = (Array.isArray(b.items) ? b.items : []).slice(0, MAX_PORTFOLIO);
        const wanted = list.map((i) => str(i.videoUrl, 600)).filter(Boolean);
        const library = wanted.length ? fromRows(VIDEOS, await q`select * from creator_videos where user_id = ${user.id} and url in ${q(wanted)}`) : [];
        cr.portfolio = list.map((i) => {
          const title = str(i.title, 80);
          if (!title) throw bad("ใส่ชื่อผลงานทุกชิ้น");
          const video = i.videoUrl ? library.find((v) => v.url === i.videoUrl) : undefined;
          if (i.videoUrl && !video) throw bad("คลิปนี้ไม่อยู่ในคลังวิดีโอของคุณ");
          const url = link(i.url);
          const brand = str(i.brand, 60);
          return {
            id: str(i.id, 40) || id("pf"),
            title,
            platform: typeof i.platform === "string" && i.platform in PLATFORMS ? (i.platform as Platform) : "tiktok",
            views: clamp(int(i.views), 0, 2_000_000_000),
            thumb: picture(i.thumb, user) || video?.thumb || "",
            ...(url ? { url } : {}),
            ...(video ? { videoUrl: video.url } : {}),
            ...(brand ? { brand } : {}),
          };
        });
        await save(q, CREATORS, cr);
        return profileOut(q, cr);
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- services ---- */
  .get("/services", async (c) => {
    try {
      const u = requireUser(c);
      const rows = u.creatorId ? await sql`select * from services where creator_id = ${u.creatorId} order by created_at desc, id` : [];
      return c.json({ items: fromRows(SERVICES, rows) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/services", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<Service> & { publish?: boolean };
      const s = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, true);
        const cr = creator!;
        const [{ n }] = await q`select count(*)::int as n from services where creator_id = ${cr.id}`;
        if (n >= MAX_SERVICES) throw bad(`ลงบริการได้ไม่เกิน ${MAX_SERVICES} รายการ`);
        const base: Service = {
          id: id("svc"),
          creatorId: cr.id,
          title: "",
          category: cr.categories[0] ?? "beauty",
          platforms: cr.platforms.map((p) => p.platform).slice(0, 1),
          cover: "",
          description: "",
          packages: [],
          faq: [],
          rating: 0,
          reviewCount: 0,
          orders: 0,
          createdAt: now(),
          status: "draft",
        };
        const s = serviceFrom({ ...b, packages: b.packages ?? [] }, user, base);
        // a service is listed only under a profile employers can open
        s.status = b.publish && cr.status === "published" ? "published" : "draft";
        return insert(q, SERVICES, s);
      });
      return c.json({ service: s });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/services/:id", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as Partial<Service> & { publish?: boolean };
      const s = await tx(async (q) => {
        const { user, creator } = await mine(q, me.id, false);
        const cur = await byKey(q, SERVICES, c.req.param("id"), true);
        if (!cur || !creator || cur.creatorId !== creator.id) throw notFound("บริการ");
        const s = serviceFrom(b, user, cur);
        if (b.publish === true) {
          if (creator.status !== "published") throw new HttpError(400, "เปิดโปรไฟล์ก่อน แล้วค่อยเปิดขายบริการ", "profile");
          s.status = "published";
        } else if (b.status === "paused" || b.status === "draft") s.status = b.status;
        return save(q, SERVICES, s);
      });
      return c.json({ service: s });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/services/:id", async (c) => {
    try {
      const me = requireUser(c);
      await tx(async (q) => {
        const cur = await byKey(q, SERVICES, c.req.param("id"), true);
        if (!cur || !me.creatorId || cur.creatorId !== me.creatorId) throw notFound("บริการ");
        const [o] = await q`select 1 from orders where service_id = ${cur.id} limit 1`;
        // orders and reviews point at the service: keep the row, take it off the shelf
        if (o) throw bad("บริการนี้มีออเดอร์แล้ว ลบไม่ได้ ใช้ปิดการขายแทน");
        await remove(q, SERVICES, cur.id);
      });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- video library (paid plans) ---- */
  .get("/videos", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`select * from creator_videos where user_id = ${u.id} order by created_at desc, id limit ${MAX_VIDEOS}`;
      return c.json({ items: fromRows(VIDEOS, rows).map(videoOut) });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** records a clip the browser has just uploaded to `${prefix}/videos/<user id>/` */
  .post("/videos", async (c) => {
    try {
      const u = requireUser(c);
      if (u.plan === "free") throw NEEDS_PRO();
      const b = (await c.req.json()) as Partial<CreatorVideo>;
      const folder = blobPath("videos", u.id);
      const url = servedUrl(str(b.url, 600), folder);
      if (!url) throw bad("ไฟล์นี้ไม่ได้อัปโหลดผ่าน Edity");
      const meta = await statBlob(str(b.url, 600));
      if (!meta) throw notFound("ไฟล์ที่อัปโหลด");
      if (!/^video\//.test(meta.contentType)) {
        await deleteBlob(url, folder);
        throw bad("ไฟล์นี้ไม่ใช่วิดีโอ");
      }
      const info = planOf(u);
      const row = await tx(async (q) => {
        // one upload at a time per account, so two tabs cannot both slip under the limit
        await q`select 1 from users where id = ${u.id} for update`;
        const [dup] = await q`select 1 from creator_videos where user_id = ${u.id} and url = ${url}`;
        if (dup) throw bad("คลิปนี้อยู่ในคลังแล้ว");
        const [t] = await q`select coalesce(sum(bytes), 0)::float8 as used, count(*)::int as n from creator_videos where user_id = ${u.id}`;
        if (t.n >= MAX_VIDEOS) return "count" as const;
        if (Number(t.used) + meta.size > info.storageBytes || meta.size > info.maxVideoBytes) return "full" as const;
        const thumb = b.thumb ? servedUrl(str(b.thumb, 600), blobPath("images", u.id)) : null;
        const v: VideoRow = {
          id: id("vid"),
          userId: u.id,
          title: str(b.title, 100) || "คลิปไม่มีชื่อ",
          url,
          ...(thumb ? { thumb } : {}),
          bytes: meta.size,
          duration: clamp(Number(b.duration) || 0, 0, 36_000),
          width: clamp(int(b.width), 0, 16_384),
          height: clamp(int(b.height), 0, 16_384),
          source: b.source === "edity" ? "edity" : "upload",
          createdAt: now(),
        };
        return insert(q, VIDEOS, v);
      });
      if (row === "count" || row === "full") {
        await deleteBlob(url, folder);
        throw new HttpError(413, row === "full" ? "พื้นที่เก็บวิดีโอไม่พอสำหรับคลิปนี้ ลบคลิปที่ไม่ใช้ก่อน" : `เก็บได้ไม่เกิน ${MAX_VIDEOS} คลิป`, "storage");
      }
      return c.json({ video: videoOut(row) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/videos/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { title?: string };
      const title = str(b.title, 100);
      if (!title) throw bad("ใส่ชื่อคลิป");
      const rows = await sql`update creator_videos set title = ${title} where id = ${c.req.param("id")} and user_id = ${u.id} returning *`;
      if (!rows[0]) throw notFound("คลิป");
      return c.json({ video: videoOut(fromRows(VIDEOS, rows)[0]) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/videos/:id", async (c) => {
    try {
      const u = requireUser(c);
      const v = await tx(async (q) => {
        const rows = await q`delete from creator_videos where id = ${c.req.param("id")} and user_id = ${u.id} returning *`;
        if (!rows[0]) throw notFound("คลิป");
        const v = fromRows(VIDEOS, rows)[0];
        // a portfolio piece that played this clip keeps its title and link, without the clip
        const cr = await byKey(q, CREATORS, u.creatorId, true);
        if (cr?.portfolio.some((p) => p.videoUrl === v.url)) {
          cr.portfolio = cr.portfolio.map(({ videoUrl, ...p }) => (videoUrl === v.url ? p : { ...p, videoUrl }));
          await save(q, CREATORS, cr);
        }
        return v;
      });
      await deleteBlob(v.url, blobPath("videos", u.id));
      await deleteBlob(v.thumb, blobPath("images", u.id));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- plan ---- */
  .get("/plan", async (c) => {
    try {
      const u = requireUser(c);
      if (u.plan === "pro") await grantPlanCredits(u.id);
      c.header("cache-control", "no-store");
      return c.json(await planState(u));
    } catch (e) {
      return toResponse(e);
    }
  })
  /** test mode only (PLANS_SELF_SERVE=1): nothing is charged */
  .post("/plan", async (c) => {
    try {
      const me = requireUser(c);
      if (!SELF_SERVE) throw forbidden("ยังสมัครหรือเปลี่ยนแพ็กเกจเองในเว็บไม่ได้ ติดต่อทีม Edity");
      const b = (await c.req.json()) as { plan?: string };
      if (b.plan !== "pro" && b.plan !== "free") throw bad("ไม่รู้จักแพ็กเกจนี้");
      await switchPlan(me.id, b.plan);
      const granted = b.plan === "pro" ? await grantPlanCredits(me.id) : 0;
      const u = withPlan(await byKey(sql, USERS, me.id))!;
      return c.json({ ...(await planState(u)), creditsAdded: granted, credits: u.credits });
    } catch (e) {
      return toResponse(e);
    }
  })

  /* ---- planner ---- */
  .get("/planner", async (c) => {
    try {
      const u = requireUser(c);
      const items = fromRows(PLANNER, await sql`select * from planner_items where user_id = ${u.id} order by date nulls last, time nulls last, created_at limit ${MAX_PLANNER_ITEMS}`).map(plannerOut);
      const rows = await sql`
        select o.id, o.title, o.buyer_name, o.status, o.created_at, o.days, o.price, o.creator_fee
        from orders o join creators cr on cr.id = o.creator_id
        where cr.user_id = ${u.id} and o.status not in ('awaiting_payment', 'cancelled', 'refunded')
        order by o.created_at desc limit 200`;
      const orders: PlannerOrder[] = rows.map((r) => ({
        id: r.id as string,
        title: r.title as string,
        brand: r.buyer_name as string,
        status: r.status as PlannerOrder["status"],
        date: new Date(new Date(r.created_at as string).getTime() + Number(r.days) * 86_400_000).toISOString().slice(0, 10),
        net: Number(r.price) - Number(r.creator_fee),
        paid: r.status === "completed",
      }));
      c.header("cache-control", "no-store");
      return c.json({ items, orders } satisfies PlannerData);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/planner/items", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Record<string, unknown>;
      const [{ n }] = await sql`select count(*)::int as n from planner_items where user_id = ${u.id}`;
      if (n >= MAX_PLANNER_ITEMS) throw bad("รายการในแพลนเนอร์เต็มแล้ว ลบรายการเก่าที่ไม่ใช้ก่อน");
      const it: PlannerRow = {
        id: id("pln"),
        userId: u.id,
        kind: "content",
        title: "",
        status: "idea",
        platforms: [],
        brand: "",
        amount: 0,
        pay: "none",
        notes: "",
        checklist: [],
        createdAt: now(),
        updatedAt: now(),
      };
      applyPlanner(it, { title: "", ...b });
      // money that came in has nothing left to make
      if (it.kind === "income" && !("status" in b)) it.status = "posted";
      await insert(sql, PLANNER, it);
      return c.json({ item: plannerOut(it) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/planner/items/:id", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as Record<string, unknown>;
      const it = await tx(async (q) => {
        const cur = await byKey(q, PLANNER, c.req.param("id"), true);
        if (!cur || cur.userId !== u.id) throw notFound("รายการ");
        applyPlanner(cur, b);
        return save(q, PLANNER, cur);
      });
      return c.json({ item: plannerOut(it) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/planner/items/:id", async (c) => {
    try {
      const u = requireUser(c);
      const rows = await sql`delete from planner_items where id = ${c.req.param("id")} and user_id = ${u.id} returning id`;
      if (!rows[0]) throw notFound("รายการ");
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

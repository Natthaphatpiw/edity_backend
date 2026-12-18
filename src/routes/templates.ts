/**
 * Template feed (CapCut-style): browse, use, save, publish. Paid templates open with Pro, or one
 * at a time with credits. Finishing a clip with one (POST /:id/export) is what royalties count.
 * Covers live in the file store; the row keeps the address.
 */
import { Hono } from "hono";
import { contains, sql, tx, type Q } from "../db/sql";
import { byKey, fromRow, fromRows, insert, save, TEMPLATES, USERS } from "../db/tables";
import { blobPath, blobPathname, blobReady, deleteBlob, putDataUrl } from "../lib/blob";
import { requireUser, type Env } from "../lib/auth";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import { asked, page, type Key } from "../lib/page";
import { withPlan } from "../lib/plans";
import { removedWork } from "../lib/takedown";
import { templateOutline } from "../lib/template-view";
import type { Template, TemplateSort } from "../shared/api/types";
import { TEMPLATE_CATEGORIES, normalizeTemplateSpec, templateDuration, type TemplateCategory, type TemplateSpec } from "../shared/ai/template-spec";
import { logMemoryEvent } from "./memory";

/** SQL: a template anyone may open */
const open = sql`(status = 'published' and removed_at is null)`;
/** one that was taken down, or taken back by its author, still opens for its author and for whoever opened it with credits */
async function visible(t: Template, userId?: string): Promise<boolean> {
  if ((t.status === "published" && !t.removedAt) || t.author.id === userId) return true;
  return !!userId && (await sql`select 1 from template_purchases where user_id = ${userId} and template_id = ${t.id}`).length > 0;
}

const MAX_COVER = 400_000;
/** a template's own folder in the store; its cover is only ever read from or deleted in here */
const coverFolder = (templateId: string) => blobPath("templates", templateId);

/**
 * Turns whatever cover the client sent into something safe to store: a data URL is uploaded to
 * the store, a site path or this template's own stored cover is kept, anything else is refused (undefined).
 */
async function storeCover(templateId: string, cover: unknown): Promise<string | undefined> {
  if (typeof cover !== "string" || !cover) return undefined;
  if (/^\/(?!\/)/.test(cover) || blobPathname(cover)?.startsWith(`${coverFolder(templateId)}/`)) return cover.slice(0, 500);
  if (!cover.startsWith("data:image/") || cover.length > MAX_COVER) return undefined;
  if (!blobReady()) {
    // local development without a file store: keep the small image inline
    console.warn("[files] R2 is not set up — storing the template cover inline");
    return cover;
  }
  try {
    return await putDataUrl(`templates/${templateId}/cover`, cover);
  } catch (e) {
    // the template matters more than its picture: keep the cover inline rather than fail the save
    console.error("[files] cover upload failed — storing inline", e);
    return cover;
  }
}

/** adds `saved` / `owned` for the signed-in user; Pro opens every published template. One they have not opened is an outline */
async function viewer(q: Q, userId?: string) {
  if (!userId) return (t: Template) => ({ ...templateOutline(t), saved: false, owned: false });
  const u = withPlan(await byKey(q, USERS, userId));
  const isPro = u?.plan === "pro";
  const saved = new Set((await q`select template_id from saved_templates where user_id = ${userId}`).map((r) => r.template_id as string));
  const bought = new Set((await q`select template_id from template_purchases where user_id = ${userId}`).map((r) => r.template_id as string));
  return (t: Template) => {
    const owned = isPro || t.price === 0 || t.author.id === userId || bought.has(t.id);
    return { ...(owned ? t : templateOutline(t)), saved: saved.has(t.id), owned };
  };
}

/** ?usable=1, for an app that may not sell: the templates this person can use as they are (the rule of `viewer`) */
function usable(userId?: string, pro?: boolean) {
  if (!userId) return sql`price = 0`;
  return pro ? sql`true` : sql`(price = 0 or author_id = ${userId} or exists (select 1 from template_purchases p where p.user_id = ${userId} and p.template_id = templates.id))`;
}

async function owns(q: Q, t: Template, userId?: string) {
  if (!userId) return false;
  if (t.price === 0 || t.author.id === userId) return true;
  const u = withPlan(await byKey(q, USERS, userId));
  if (u?.plan === "pro") return true;
  const [p] = await q`select 1 from template_purchases where user_id = ${userId} and template_id = ${t.id}`;
  return !!p;
}

/** credits to open one paid template: 10 to 15 */
const unlockPrice = (t: Template) => Math.max(10, Math.min(15, t.creditPrice ?? 12));

export const templates = new Hono<Env>()
  .get("/", async (c) => {
    try {
      const uid = c.get("user")?.id;
      const q = str(c.req.query("q"), 80);
      const category = c.req.query("category") as TemplateCategory | undefined;
      const sort = (c.req.query("sort") as TemplateSort) || "recommended";
      const recent: Key = { by: sql`created_at`, type: "time", desc: true };
      const used: Key = { by: sql`uses`, type: "number", desc: true };
      const filmed: Key = { by: sql`(coalesce(preview_video, '') <> '')`, type: "bool", desc: true };
      const by = sort === "new" || sort === "recommended" ? sort : "popular";
      const noBuying = c.req.query("usable") === "1";
      const pro = noBuying && uid ? withPlan(await byKey(sql, USERS, uid))?.plan === "pro" : false;
      const { rows, ...more } = await page(asked(c), {
        name: `templates.${by}`,
        max: 500,
        select: sql`*`,
        from: sql`templates`,
        order: [
          ...{
            new: [recent],
            // Edity's own templates lead; within each group the ones with a preview video come first,
            // then the most used, then the newest, so a template shown on real footage leads one
            // that only has a cover
            recommended: [{ by: sql`(source = 'edity')`, type: "bool", desc: true } satisfies Key, filmed, used, recent],
            popular: [used, filmed, recent],
          }[by],
          { by: sql`id`, type: "text" },
        ],
        where: sql`${open}
        ${category && category in TEMPLATE_CATEGORIES ? sql`and category = ${category}` : sql``}
        ${q ? sql`and concat_ws(' ', title, description, tags::text, author_name) ilike ${contains(q)}` : sql``}
        ${sort === "free" ? sql`and price = 0` : sort === "paid" ? sql`and price > 0` : sql``}
        ${noBuying ? sql`and ${usable(uid, pro)}` : sql``}`,
      });
      const view = await viewer(sql, uid);
      return c.json({ items: fromRows(TEMPLATES, rows).map(view), ...more });
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/mine", async (c) => {
    try {
      const u = requireUser(c);
      const view = await viewer(sql, u.id);
      const made = await sql`select * from templates where author_id = ${u.id} order by created_at desc`;
      const saved = await sql`
        select t.* from saved_templates s join templates t on t.id = s.template_id
        where s.user_id = ${u.id} and (t.author_id = ${u.id} or (t.status = 'published' and t.removed_at is null)
          or exists (select 1 from template_purchases p where p.user_id = ${u.id} and p.template_id = t.id))
        order by s.created_at desc`;
      const bought = await sql`
        select t.* from template_purchases p join templates t on t.id = p.template_id
        where p.user_id = ${u.id} order by p.created_at desc`;
      const [own] = await sql`
        select (select coalesce(sum(net_thb), 0)::int from payouts where user_id = ${u.id} and source = 'royalty' and status <> 'void') as earnings,
               (select count(*)::int from template_exports e join templates t on t.id = e.template_id
                where t.author_id = ${u.id} and e.month = to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM')) as exports`;
      return c.json({
        made: fromRows(TEMPLATES, made).map(view),
        saved: fromRows(TEMPLATES, saved).map(view),
        bought: fromRows(TEMPLATES, bought).map(view),
        /** baht from royalties, and how many Pro members finished a clip with these templates this month */
        earnings: own.earnings,
        exportsThisMonth: own.exports,
      });
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/:id", async (c) => {
    try {
      const uid = c.get("user")?.id;
      const t = await byKey(sql, TEMPLATES, c.req.param("id"));
      if (!t || !(await visible(t, uid))) throw notFound("เทมเพลต");
      const related = await sql`
        select * from templates
        where id <> ${t.id} and ${open} and (category = ${t.category} or author_id = ${t.author.id})
        order by uses desc, id
        limit 6`;
      const view = await viewer(sql, uid);
      return c.json({ template: view(t), related: fromRows(TEMPLATES, related).map(view) });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** create (draft or published) — from the AI generator or from a project the user built */
  .post("/", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as {
        spec?: TemplateSpec;
        title?: string;
        description?: string;
        price?: number;
        cover?: string;
        publish?: boolean;
        fromAI?: boolean;
      };
      if (!b.spec?.slots?.length) throw bad("เทมเพลตต้องมีช่องวิดีโออย่างน้อย 1 ช่อง");
      const spec = normalizeTemplateSpec({ ...b.spec, title: str(b.title, 40) || b.spec.title, description: str(b.description, 160) || b.spec.description });
      const templateId = id("tpl");
      const cover = (await storeCover(templateId, b.cover)) ?? "/brand/tpl/auto.jpg";
      const t = await tx(async (q) => {
        const [cr] = u.creatorId ? await q`select handle from creators where id = ${u.creatorId}` : [];
        const t: Template = {
          id: templateId,
          title: spec.title,
          description: spec.description,
          category: spec.category,
          tags: spec.tags,
          aspectRatio: spec.aspectRatio,
          duration: Math.round(templateDuration(spec) * 10) / 10,
          slotCount: spec.slots.length,
          spec,
          cover,
          author: { id: u.id, name: u.name, handle: (cr?.handle as string | undefined) ?? u.email.split("@")[0] },
          price: Math.max(0, Math.min(999, int(b.price))),
          uses: 0,
          saves: 0,
          source: b.fromAI ? "ai" : "community",
          status: b.publish ? "published" : "draft",
          createdAt: now(),
        };
        await insert(q, TEMPLATES, t);
        await logMemoryEvent(q, u.id, "template", `สร้างเทมเพลต "${t.title}"${b.publish ? " และเผยแพร่" : ""}`);
        return t;
      });
      return c.json({ template: (await viewer(sql, u.id))(t) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const tid = c.req.param("id");
      const b = (await c.req.json()) as { title?: string; description?: string; price?: number; publish?: boolean; spec?: TemplateSpec; cover?: string };
      // upload before taking the row lock: the store can take a second
      const newCover = b.cover && !b.cover.startsWith("/") ? await storeCover(tid, b.cover) : undefined;
      // only a cover uploaded by this request may be cleaned up if the save fails
      const uploaded = newCover && newCover !== b.cover ? newCover : undefined;
      let oldCover: string | undefined;
      const t = await tx(async (q) => {
        const t = await byKey(q, TEMPLATES, tid, true);
        if (!t) throw notFound("เทมเพลต");
        if (t.author.id !== u.id) throw forbidden();
        if (t.removedAt) throw removedWork("เทมเพลต");
        if (b.spec) {
          t.spec = normalizeTemplateSpec(b.spec);
          t.duration = Math.round(templateDuration(t.spec) * 10) / 10;
          t.slotCount = t.spec.slots.length;
          t.aspectRatio = t.spec.aspectRatio;
          t.category = t.spec.category;
          t.tags = t.spec.tags;
        }
        if (b.title) t.title = str(b.title, 40);
        if (b.description !== undefined) t.description = str(b.description, 160);
        if (b.price !== undefined) t.price = Math.max(0, Math.min(999, int(b.price)));
        if (b.publish !== undefined) t.status = b.publish ? "published" : "draft";
        if (newCover && newCover !== t.cover) {
          oldCover = t.cover;
          t.cover = newCover;
        }
        return save(q, TEMPLATES, t);
      }).catch(async (e) => {
        await deleteBlob(uploaded, coverFolder(tid));
        throw e;
      });
      await deleteBlob(oldCover, coverFolder(tid));
      return c.json({ template: (await viewer(sql, u.id))(t) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const t = await byKey(sql, TEMPLATES, c.req.param("id"));
      if (!t) throw notFound("เทมเพลต");
      if (t.author.id !== u.id) throw forbidden();
      await sql`delete from templates where id = ${t.id}`;
      await deleteBlob(t.cover, coverFolder(t.id));
      await deleteBlob(t.previewVideo, coverFolder(t.id));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** returns the spec to build a project from; a paid one needs Pro, or an unlock with credits */
  .post("/:id/use", async (c) => {
    try {
      const u = c.get("user");
      const uid = u?.id;
      const t = await byKey(sql, TEMPLATES, c.req.param("id"));
      if (!t || !(await visible(t, uid))) throw notFound("เทมเพลต");
      if (t.price > 0 && !(await owns(sql, t, uid))) {
        throw new HttpError(402, `เทมเพลตนี้อยู่ในแพ็กเกจ Pro หรือปลดล็อกเฉพาะชิ้นนี้ด้วย ${unlockPrice(t)} เครดิต`, "plan");
      }
      const [r] = await sql`update templates set uses = uses + 1 where id = ${t.id} returning *`;
      const fresh = fromRow(TEMPLATES, r);
      return c.json({ spec: fresh.spec, template: (await viewer(sql, uid))(fresh) });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** someone finished (exported) a clip made from this template; one Pro member counts once a month */
  .post("/:id/export", async (c) => {
    try {
      const u = requireUser(c);
      const t = await byKey(sql, TEMPLATES, c.req.param("id"));
      if (t && !t.removedAt && t.price > 0 && u.plan === "pro" && t.author.id !== u.id)
        await tx(async (q) => {
          const added = await q`
            insert into template_exports (template_id, user_id, month) values (${t.id}, ${u.id}, to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM'))
            on conflict do nothing returning template_id`;
          if (added.length) await q`update templates set pro_uses = pro_uses + 1 where id = ${t.id}`;
        });
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** opens one paid template for good with credits */
  .post("/:id/unlock-credits", async (c) => {
    try {
      const u = requireUser(c);
      const tid = c.req.param("id");
      const t = await byKey(sql, TEMPLATES, tid);
      if (!t || t.status !== "published" || t.removedAt) throw notFound("เทมเพลต");
      if (await owns(sql, t, u.id)) return c.json({ template: (await viewer(sql, u.id))(t), credits: u.credits });
      const cost = unlockPrice(t);
      const newBalance = await tx(async (q) => {
        const [row] = await q`select credits, status from users where id = ${u.id} for update`;
        const free = row.status === "trial";
        if (!free && Number(row.credits) < cost) throw new HttpError(402, `ต้องใช้ ${cost} เครดิต ตอนนี้มี ${Math.max(0, Number(row.credits))} เครดิต`, "credits");
        const got = await q`
          insert into template_purchases (user_id, template_id, price) values (${u.id}, ${t.id}, 0)
          on conflict (user_id, template_id) do nothing returning template_id`;
        // pressed twice: the first press already paid
        if (!got.length || free) return Number(row.credits);
        const bal = Number(row.credits) - cost;
        await q`update users set credits = ${bal}, updated_at = now() where id = ${u.id}`;
        await q`
          insert into credit_ledger (user_id, kind, ref, amount, charged, balance, note)
          values (${u.id}, 'template', ${`unlock:${u.id}:${t.id}`}, ${-cost}, ${-cost}, ${bal}, ${`ปลดล็อกเทมเพลต "${t.title}"`})`;
        return bal;
      });
      return c.json({ template: (await viewer(sql, u.id))(t), credits: newBalance });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/:id/save", async (c) => {
    try {
      const u = requireUser(c);
      const tid = c.req.param("id");
      const t = await tx(async (q) => {
        const t = await byKey(q, TEMPLATES, tid, true);
        if (!t) throw notFound("เทมเพลต");
        const removed = await q`delete from saved_templates where user_id = ${u.id} and template_id = ${t.id} returning 1`;
        if (!removed.length && !(await visible(t, u.id))) throw notFound("เทมเพลต");
        if (!removed.length) await q`insert into saved_templates (user_id, template_id) values (${u.id}, ${t.id})`;
        const [r] = await q`
          update templates set saves = greatest(0, saves + ${removed.length ? -1 : 1})
          where id = ${t.id} returning *`;
        return fromRow(TEMPLATES, r);
      });
      return c.json({ template: (await viewer(sql, u.id))(t) });
    } catch (e) {
      return toResponse(e);
    }
  });

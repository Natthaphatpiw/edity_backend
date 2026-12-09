/**
 * Template feed (CapCut-style): browse, use, save, buy (mock payment), publish.
 */
import { Hono } from "hono";
import { db } from "../db/store";
import { requireUser, type Env } from "../lib/auth";
import { bad, forbidden, HttpError, id, int, notFound, now, str, toResponse } from "../lib/http";
import type { Template, TemplateSort } from "../shared/api/types";
import { TEMPLATE_CATEGORIES, normalizeTemplateSpec, templateDuration, type TemplateCategory, type TemplateSpec } from "../shared/ai/template-spec";
import { memoryOf } from "./memory";

const visible = (t: Template, userId?: string) => t.status === "published" || t.author.id === userId;
const owns = (t: Template, userId?: string) =>
  !!userId && (t.price === 0 || t.author.id === userId || db.data.purchases.some((p) => p.userId === userId && p.templateId === t.id));

function view(t: Template, userId?: string) {
  return {
    ...t,
    saved: !!userId && db.data.savedTemplates.some((s) => s.userId === userId && s.templateId === t.id),
    owned: owns(t, userId),
  };
}

export const templates = new Hono<Env>()
  .get("/", (c) => {
    const uid = c.get("user")?.id;
    const q = str(c.req.query("q"), 80).toLowerCase();
    const category = c.req.query("category") as TemplateCategory | undefined;
    const sort = (c.req.query("sort") as TemplateSort) || "popular";
    let list = db.data.templates.filter((t) => t.status === "published");
    if (category && category in TEMPLATE_CATEGORIES) list = list.filter((t) => t.category === category);
    if (q) list = list.filter((t) => `${t.title} ${t.description} ${t.tags.join(" ")} ${t.author.name}`.toLowerCase().includes(q));
    if (sort === "free") list = list.filter((t) => t.price === 0);
    if (sort === "paid") list = list.filter((t) => t.price > 0);
    list = [...list].sort((a, b) => (sort === "new" ? b.createdAt.localeCompare(a.createdAt) : b.uses - a.uses));
    return c.json({ items: list.map((t) => view(t, uid)), total: list.length });
  })
  .get("/mine", (c) => {
    try {
      const u = requireUser(c);
      const made = db.data.templates.filter((t) => t.author.id === u.id);
      const savedIds = new Set(db.data.savedTemplates.filter((s) => s.userId === u.id).map((s) => s.templateId));
      const boughtIds = new Set(db.data.purchases.filter((p) => p.userId === u.id).map((p) => p.templateId));
      const earnings = db.data.purchases
        .filter((p) => made.some((t) => t.id === p.templateId))
        .reduce((s, p) => s + p.price, 0);
      return c.json({
        made: made.map((t) => view(t, u.id)),
        saved: db.data.templates.filter((t) => savedIds.has(t.id)).map((t) => view(t, u.id)),
        bought: db.data.templates.filter((t) => boughtIds.has(t.id)).map((t) => view(t, u.id)),
        earnings,
      });
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/:id", (c) => {
    try {
      const uid = c.get("user")?.id;
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t || !visible(t, uid)) throw notFound("เทมเพลต");
      const related = db.data.templates
        .filter((x) => x.id !== t.id && x.status === "published" && (x.category === t.category || x.author.id === t.author.id))
        .sort((a, b) => b.uses - a.uses)
        .slice(0, 6)
        .map((x) => view(x, uid));
      return c.json({ template: view(t, uid), related });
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
      const price = Math.max(0, Math.min(999, int(b.price)));
      const cover = typeof b.cover === "string" && (b.cover.startsWith("data:image/") || b.cover.startsWith("/")) && b.cover.length < 400_000 ? b.cover : "/brand/tpl/auto.jpg";
      const creator = u.creatorId ? db.data.creators.find((x) => x.id === u.creatorId) : undefined;
      const t: Template = {
        id: id("tpl"),
        title: spec.title,
        description: spec.description,
        category: spec.category,
        tags: spec.tags,
        aspectRatio: spec.aspectRatio,
        duration: Math.round(templateDuration(spec) * 10) / 10,
        slotCount: spec.slots.length,
        spec,
        cover,
        author: { id: u.id, name: u.name, handle: creator?.handle ?? u.email.split("@")[0] },
        price,
        uses: 0,
        saves: 0,
        source: b.fromAI ? "ai" : "community",
        status: b.publish ? "published" : "draft",
        createdAt: now(),
      };
      db.data.templates.unshift(t);
      const m = memoryOf(u.id);
      m.events.unshift({ id: id("mev"), at: now(), kind: "template", text: `สร้างเทมเพลต "${t.title}"${b.publish ? " และเผยแพร่" : ""}` });
      db.save();
      return c.json({ template: view(t, u.id) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t) throw notFound("เทมเพลต");
      if (t.author.id !== u.id) throw forbidden();
      const b = (await c.req.json()) as { title?: string; description?: string; price?: number; publish?: boolean; spec?: TemplateSpec; cover?: string };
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
      if (typeof b.cover === "string" && b.cover.startsWith("data:image/") && b.cover.length < 400_000) t.cover = b.cover;
      db.save();
      return c.json({ template: view(t, u.id) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/:id", (c) => {
    try {
      const u = requireUser(c);
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t) throw notFound("เทมเพลต");
      if (t.author.id !== u.id) throw forbidden();
      db.data.templates = db.data.templates.filter((x) => x.id !== t.id);
      db.save();
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** returns the spec to build a project from; paid templates must be bought first */
  .post("/:id/use", (c) => {
    try {
      const uid = c.get("user")?.id;
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t || !visible(t, uid)) throw notFound("เทมเพลต");
      if (t.price > 0 && !owns(t, uid)) throw new HttpError(402, `เทมเพลตนี้ราคา ฿${t.price} ซื้อก่อนแล้วใช้ได้ไม่จำกัด`);
      t.uses++;
      db.save();
      return c.json({ spec: t.spec, template: view(t, uid) });
    } catch (e) {
      return toResponse(e);
    }
  })
  /** mock purchase: no money moves yet */
  .post("/:id/purchase", (c) => {
    try {
      const u = requireUser(c);
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t || t.status !== "published") throw notFound("เทมเพลต");
      if (!owns(t, u.id)) db.data.purchases.push({ userId: u.id, templateId: t.id, price: t.price, at: now() });
      db.save();
      return c.json({ template: view(t, u.id) });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/:id/save", (c) => {
    try {
      const u = requireUser(c);
      const t = db.data.templates.find((x) => x.id === c.req.param("id"));
      if (!t) throw notFound("เทมเพลต");
      const i = db.data.savedTemplates.findIndex((s) => s.userId === u.id && s.templateId === t.id);
      if (i >= 0) {
        db.data.savedTemplates.splice(i, 1);
        t.saves = Math.max(0, t.saves - 1);
      } else {
        db.data.savedTemplates.push({ userId: u.id, templateId: t.id });
        t.saves++;
      }
      db.save();
      return c.json({ template: view(t, u.id) });
    } catch (e) {
      return toResponse(e);
    }
  });

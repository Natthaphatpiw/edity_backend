/**
 * What the AI remembers about a creator ("Creator Editing DNA").
 * Users can read, rename, set default, and delete everything here — nothing is hidden.
 *
 * Stored in two tables: creator_memory (habits, notes, events) and style_profiles.
 *
 * The creator can pause it (`enabled = false`, PUT /enabled). While paused the AI gets none of
 * it (compactMemory returns nothing) and nothing new is learned (the routes that record edits
 * and requests do nothing), so every clip is cut as if for a new creator. What is stored stays,
 * and the creator can still read, edit and delete it.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { fromRows, insert, STYLES } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { bad, HttpError, id, notFound, now, str, toResponse } from "../lib/http";
import { planOf } from "../lib/plans";
import type { CreatorMemory, MemoryEvent, MemoryEventKind, StyleProfile } from "../shared/api/types";
import type { StyleDNA } from "../shared/ai/reference";
import type { UserPreferences } from "../shared/ai/contracts";

const MAX_STYLES_PRO = 30;
const MAX_STYLES_FREE = 1;
const MAX_EVENTS = 40;

type Core = Omit<CreatorMemory, "styles">;

const emptyHabits = (): CreatorMemory["habits"] => ({ edits: 0, avgSfxPct: null, captionModes: {}, musicModes: {}, pacing: {} });

/** habits/notes/events row; created on first touch. `lock` holds it until the transaction ends. */
async function loadCore(q: Q, userId: string, lock = false): Promise<Core> {
  await q`insert into creator_memory (user_id) values (${userId}) on conflict (user_id) do nothing`;
  const [r] = lock
    ? await q`select * from creator_memory where user_id = ${userId} for update`
    : await q`select * from creator_memory where user_id = ${userId}`;
  return {
    habits: { ...emptyHabits(), ...(r.habits as CreatorMemory["habits"]) },
    notes: r.notes as string[],
    events: r.events as MemoryEvent[],
    updatedAt: (r.updated_at as Date).toISOString(),
    // absent on a database from before the switch existed: on
    enabled: r.enabled !== false,
  };
}

async function saveCore(q: Q, userId: string, m: Core) {
  await q`
    update creator_memory
    set habits = ${q.json(m.habits as never)}, notes = ${q.json(m.notes)}, events = ${q.json(m.events as never)}, updated_at = now()
    where user_id = ${userId}`;
}

async function loadStyles(q: Q, userId: string): Promise<StyleProfile[]> {
  const rows = await q`select * from style_profiles where user_id = ${userId} order by created_at desc, id`;
  return fromRows(STYLES, rows).map(({ userId: _u, ...s }) => s);
}

export async function loadMemory(q: Q, userId: string): Promise<CreatorMemory> {
  const [core, styles] = [await loadCore(q, userId), await loadStyles(q, userId)];
  return { styles, ...core };
}

function pushEvent(m: Core, kind: MemoryEventKind, text: string) {
  m.events = [{ id: id("mev"), at: now(), kind, text: text.slice(0, 240) }, ...m.events].slice(0, MAX_EVENTS);
}

/** append one line to the user's memory log (used by templates and the routes below); nothing while memory is paused */
export async function logMemoryEvent(q: Q, userId: string, kind: MemoryEventKind, text: string) {
  const m = await loadCore(q, userId, true);
  if (!m.enabled) return;
  pushEvent(m, kind, text);
  await saveCore(q, userId, m);
}

/** change the core memory in one locked read-modify-write, then return the full memory */
async function updateCore(userId: string, fn: (m: Core, q: Q) => void | Promise<void>): Promise<CreatorMemory> {
  return tx(async (q) => {
    const m = await loadCore(q, userId, true);
    await fn(m, q);
    await saveCore(q, userId, m);
    return { styles: await loadStyles(q, userId), ...m, updatedAt: now() };
  });
}

const top = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1])[0]?.[0];

/** Small summary the prompts receive — never the raw event log. */
export async function compactMemory(userId: string | undefined) {
  if (!userId) return undefined;
  const [r] = await sql`select * from creator_memory where user_id = ${userId}`;
  // paused: the prompts get nothing, the default style included
  if (r && r.enabled === false) return undefined;
  const [def] = await sql`select name, dna from style_profiles where user_id = ${userId} and is_default limit 1`;
  if (!r && !def) return undefined;
  const h = { ...emptyHabits(), ...((r?.habits ?? {}) as CreatorMemory["habits"]) };
  const notes = (r?.notes ?? []) as string[];
  const recentRequests = ((r?.events ?? []) as MemoryEvent[])
    .filter((e) => e.kind === "revise")
    .slice(0, 8)
    .map((e) => e.text);
  if (!def && !h.edits && !notes.length && !recentRequests.length) return undefined;
  const dna = def?.dna as StyleDNA | undefined;
  return {
    defaultStyle: def && dna ? { name: def.name as string, summary: dna.summary, directives: dna.plannerDirectives, avoid: dna.avoid } : undefined,
    habits: h.edits
      ? {
          edits: h.edits,
          usualSfxPct: h.avgSfxPct,
          usualCaptionMode: top(h.captionModes),
          usualMusic: top(h.musicModes),
          usualPacing: top(h.pacing),
        }
      : undefined,
    notes: notes.length ? notes : undefined,
    recentFixRequests: recentRequests.length ? recentRequests : undefined,
  };
}

export const memory = new Hono<Env>()
  .get("/", async (c) => {
    try {
      return c.json(await loadMemory(sql, requireUser(c).id));
    } catch (e) {
      return toResponse(e);
    }
  })
  /** pause or resume: `{ enabled: boolean }` */
  .put("/enabled", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { enabled?: unknown };
      if (typeof b.enabled !== "boolean") throw bad("ต้องระบุว่าเปิดหรือปิด");
      const on = b.enabled;
      const m = await tx(async (q) => {
        await loadCore(q, u.id, true);
        await q`update creator_memory set enabled = ${on}, updated_at = now() where user_id = ${u.id}`;
        return loadMemory(q, u.id);
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/", async (c) => {
    try {
      const u = requireUser(c);
      const m = await tx(async (q) => {
        // forgetting everything keeps the switch where the creator left it
        const [was] = await q`select enabled from creator_memory where user_id = ${u.id}`;
        await q`delete from style_profiles where user_id = ${u.id}`;
        await q`delete from creator_memory where user_id = ${u.id}`;
        if (was && was.enabled === false) await q`insert into creator_memory (user_id, enabled) values (${u.id}, false)`;
        return loadMemory(q, u.id);
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/styles", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { name?: string; sourceName?: string; dna?: StyleDNA; makeDefault?: boolean };
      if (!b.dna?.summary) throw bad("ไม่มีข้อมูลสไตล์");
      const dna = b.dna;
      const m = await updateCore(u.id, async (core, q) => {
        const [{ n }] = await q`select count(*)::int as n from style_profiles where user_id = ${u.id} and pack_id is null`;
        const limit = planOf(u).styleLimit ?? (u.plan === "pro" ? MAX_STYLES_PRO : MAX_STYLES_FREE);
        if (n >= limit) {
          throw new HttpError(
            402,
            u.plan === "pro"
              ? `เก็บสไตล์ส่วนตัวได้สูงสุด ${limit} สไตล์ ลบสไตล์เดิมที่ไม่ใช้ก่อนบันทึกใหม่`
              : "แผนฟรีจำสไตล์การตัดต่อส่วนตัวได้ 1 สไตล์ อัปเกรดเป็น Edity Pro เพื่อเก็บหลายสไตล์แยกตามลูกค้าหรือช่องได้ไม่จำกัด",
            "plan",
          );
        }
        const [{ total }] = await q`select count(*)::int as total from style_profiles where user_id = ${u.id}`;
        const profile: StyleProfile = {
          id: id("sty"),
          name: str(b.name, 60) || `สไตล์จาก ${str(b.sourceName, 60) || "คลิปตัวอย่าง"}`,
          sourceName: str(b.sourceName, 120),
          dna,
          isDefault: !!b.makeDefault || total === 0,
          createdAt: now(),
        };
        if (profile.isDefault) await q`update style_profiles set is_default = false where user_id = ${u.id}`;
        await insert(q, STYLES, { ...profile, userId: u.id });
        pushEvent(core, "style", `จำสไตล์ "${profile.name}"`);
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/styles/:sid", async (c) => {
    try {
      const u = requireUser(c);
      const sid = c.req.param("sid");
      const b = (await c.req.json()) as { name?: string; isDefault?: boolean };
      const m = await updateCore(u.id, async (_core, q) => {
        const [s] = await q`select name from style_profiles where id = ${sid} and user_id = ${u.id} for update`;
        if (!s) throw notFound("สไตล์");
        if (b.name !== undefined) await q`update style_profiles set name = ${str(b.name, 60) || (s.name as string)} where id = ${sid}`;
        if (b.isDefault) await q`update style_profiles set is_default = (id = ${sid}) where user_id = ${u.id}`;
        if (b.isDefault === false) await q`update style_profiles set is_default = false where id = ${sid}`;
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/styles/:sid", async (c) => {
    try {
      const u = requireUser(c);
      const m = await updateCore(u.id, async (_core, q) => {
        await q`delete from style_profiles where id = ${c.req.param("sid")} and user_id = ${u.id}`;
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  /** called after every finished AI edit: the choices become habits */
  .post("/edits", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { preferences?: UserPreferences; summary?: string };
      const m = await updateCore(u.id, (core) => {
        if (!core.enabled) return;
        const p = b.preferences;
        const h = core.habits;
        if (p) {
          h.avgSfxPct = h.avgSfxPct === null ? p.sfxIntensityPct : Math.round((h.avgSfxPct * h.edits + p.sfxIntensityPct) / (h.edits + 1));
          h.captionModes[p.captionMode] = (h.captionModes[p.captionMode] ?? 0) + 1;
          h.musicModes[p.musicMode] = (h.musicModes[p.musicMode] ?? 0) + 1;
          h.pacing[p.pacingStyle] = (h.pacing[p.pacingStyle] ?? 0) + 1;
        }
        h.edits++;
        pushEvent(core, "clarify", str(b.summary, 200) || p?.summaryForUser || "ตัดคลิปเสร็จ");
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/events", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { kind?: MemoryEventKind; text?: string };
      const kind: MemoryEventKind = b.kind && ["clarify", "revise", "style", "template"].includes(b.kind) ? b.kind : "revise";
      const text = str(b.text, 240);
      if (!text) throw bad("ไม่มีข้อความ");
      await tx((q) => logMemoryEvent(q, u.id, kind, text));
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/notes", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { notes?: string[] };
      const m = await updateCore(u.id, (core) => {
        core.notes = (b.notes ?? []).map((n) => str(n, 160)).filter(Boolean).slice(0, 20);
      });
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  });

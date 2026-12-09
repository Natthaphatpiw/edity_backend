/**
 * What the AI remembers about a creator ("Creator Editing DNA").
 * Users can read, rename, set default, and delete everything here — nothing is hidden.
 */
import { Hono } from "hono";
import { db } from "../db/store";
import { requireUser, type Env } from "../lib/auth";
import { bad, id, notFound, now, str, toResponse } from "../lib/http";
import type { CreatorMemory, MemoryEventKind, StyleProfile } from "../shared/api/types";
import type { StyleDNA } from "../shared/ai/reference";
import type { UserPreferences } from "../shared/ai/contracts";

export function emptyMemory(): CreatorMemory {
  return {
    styles: [],
    habits: { edits: 0, avgSfxPct: null, captionModes: {}, musicModes: {}, pacing: {} },
    notes: [],
    events: [],
    updatedAt: now(),
  };
}

export function memoryOf(userId: string): CreatorMemory {
  db.data.memory[userId] ??= emptyMemory();
  return db.data.memory[userId];
}

function logEvent(m: CreatorMemory, kind: MemoryEventKind, text: string) {
  m.events.unshift({ id: id("mev"), at: now(), kind, text: text.slice(0, 240) });
  m.events = m.events.slice(0, 40);
  m.updatedAt = now();
}

const top = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1])[0]?.[0];

/** Small summary the prompts receive — never the raw event log. */
export function compactMemory(userId: string | undefined) {
  if (!userId) return undefined;
  const m = db.data.memory[userId];
  if (!m) return undefined;
  const def = m.styles.find((s) => s.isDefault);
  const h = m.habits;
  const recentRequests = m.events
    .filter((e) => e.kind === "revise")
    .slice(0, 8)
    .map((e) => e.text);
  if (!def && !h.edits && !m.notes.length && !recentRequests.length) return undefined;
  return {
    defaultStyle: def ? { name: def.name, summary: def.dna.summary, directives: def.dna.plannerDirectives, avoid: def.dna.avoid } : undefined,
    habits: h.edits
      ? {
          edits: h.edits,
          usualSfxPct: h.avgSfxPct,
          usualCaptionMode: top(h.captionModes),
          usualMusic: top(h.musicModes),
          usualPacing: top(h.pacing),
        }
      : undefined,
    notes: m.notes.length ? m.notes : undefined,
    recentFixRequests: recentRequests.length ? recentRequests : undefined,
  };
}

export const memory = new Hono<Env>()
  .get("/", (c) => {
    try {
      return c.json(memoryOf(requireUser(c).id));
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/", (c) => {
    try {
      const u = requireUser(c);
      db.data.memory[u.id] = emptyMemory();
      db.save();
      return c.json(db.data.memory[u.id]);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/styles", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { name?: string; sourceName?: string; dna?: StyleDNA; makeDefault?: boolean };
      if (!b.dna?.summary) throw bad("ไม่มีข้อมูลสไตล์");
      const m = memoryOf(u.id);
      const profile: StyleProfile = {
        id: id("sty"),
        name: str(b.name, 60) || `สไตล์จาก ${str(b.sourceName, 60) || "คลิปตัวอย่าง"}`,
        sourceName: str(b.sourceName, 120),
        dna: b.dna,
        isDefault: !!b.makeDefault || m.styles.length === 0,
        createdAt: now(),
      };
      if (profile.isDefault) m.styles.forEach((s) => (s.isDefault = false));
      m.styles.unshift(profile);
      m.styles = m.styles.slice(0, 12);
      logEvent(m, "style", `จำสไตล์ "${profile.name}"`);
      db.save();
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/styles/:sid", async (c) => {
    try {
      const u = requireUser(c);
      const m = memoryOf(u.id);
      const s = m.styles.find((x) => x.id === c.req.param("sid"));
      if (!s) throw notFound("สไตล์");
      const b = (await c.req.json()) as { name?: string; isDefault?: boolean };
      if (b.name !== undefined) s.name = str(b.name, 60) || s.name;
      if (b.isDefault) m.styles.forEach((x) => (x.isDefault = x.id === s.id));
      if (b.isDefault === false) s.isDefault = false;
      m.updatedAt = now();
      db.save();
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  })
  .delete("/styles/:sid", (c) => {
    try {
      const u = requireUser(c);
      const m = memoryOf(u.id);
      m.styles = m.styles.filter((x) => x.id !== c.req.param("sid"));
      m.updatedAt = now();
      db.save();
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
      const m = memoryOf(u.id);
      const p = b.preferences;
      const h = m.habits;
      if (p) {
        h.avgSfxPct = h.avgSfxPct === null ? p.sfxIntensityPct : Math.round((h.avgSfxPct * h.edits + p.sfxIntensityPct) / (h.edits + 1));
        h.captionModes[p.captionMode] = (h.captionModes[p.captionMode] ?? 0) + 1;
        h.musicModes[p.musicMode] = (h.musicModes[p.musicMode] ?? 0) + 1;
        h.pacing[p.pacingStyle] = (h.pacing[p.pacingStyle] ?? 0) + 1;
      }
      h.edits++;
      logEvent(m, "clarify", str(b.summary, 200) || p?.summaryForUser || "ตัดคลิปเสร็จ");
      db.save();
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
      const m = memoryOf(u.id);
      logEvent(m, kind, text);
      db.save();
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  })
  .put("/notes", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { notes?: string[] };
      const m = memoryOf(u.id);
      m.notes = (b.notes ?? []).map((n) => str(n, 160)).filter(Boolean).slice(0, 20);
      m.updatedAt = now();
      db.save();
      return c.json(m);
    } catch (e) {
      return toResponse(e);
    }
  });

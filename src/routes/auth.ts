/**
 * Demo sign-in: no password, no email verification. It exists so memory, orders and
 * templates have an owner. Replace with real auth (LINE / Google / email OTP) before launch;
 * the session token contract (Bearer token → user) stays the same.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, fromRow, insert, save, SESSIONS, USERS } from "../db/tables";
import { bearer, requireUser, type Env } from "../lib/auth";
import { bad, id, now, str, toResponse } from "../lib/http";
import type { CreatorProfile, Role, Session, User } from "../shared/api/types";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** a creator profile for a user who just became a creator, with a free handle */
async function createCreatorFor(q: Q, user: User): Promise<CreatorProfile> {
  const base = user.email.split("@")[0].toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 24) || "creator";
  const taken = new Set((await q`select handle from creators where handle like ${`${base}%`}`).map((r) => r.handle as string));
  let handle = base;
  for (let i = 2; taken.has(handle); i++) handle = `${base}${i}`;
  const cr: CreatorProfile = {
    id: id("cr"),
    userId: user.id,
    handle,
    name: user.name,
    bio: "",
    city: "",
    categories: [],
    platforms: [],
    rating: 0,
    reviewCount: 0,
    completedOrders: 0,
    repeatClients: 0,
    responseHours: 0,
    onTimePct: 100,
    verified: false,
    level: "new",
    portfolio: [],
    joinedAt: now(),
    demo: false,
  };
  await insert(q, CREATORS, cr);
  user.creatorId = cr.id;
  return cr;
}

export const auth = new Hono<Env>()
  .post("/demo", async (c) => {
    try {
      const b = (await c.req.json()) as { name?: string; email?: string; role?: Role };
      const email = str(b.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw bad("อีเมลไม่ถูกต้อง");
      const role: Role = b.role === "brand" ? "brand" : "creator";
      const session = await tx(async (q) => {
        const fresh = { id: id("usr"), name: str(b.name, 60) || email.split("@")[0], email, role, demo: true };
        await q`insert into users ${q(fresh)} on conflict (email) do nothing`;
        const user = fromRow(USERS, (await q`select * from users where email = ${email} for update`)[0]);
        if (user.id !== fresh.id) {
          if (b.name) user.name = str(b.name, 60) || user.name;
          user.role = role;
        }
        if (user.role === "creator" && !user.creatorId) await createCreatorFor(q, user);
        await save(q, USERS, user);
        const s: Session = { token: `edt_${crypto.randomUUID().replace(/-/g, "")}`, user };
        await insert(q, SESSIONS, { token: s.token, userId: user.id, createdAt: now() });
        return s;
      });
      return c.json(session);
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/me", async (c) => {
    try {
      const u = requireUser(c);
      const creator = await byKey(sql, CREATORS, u.creatorId);
      return c.json({ user: u, creator });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/me", async (c) => {
    try {
      const me = requireUser(c);
      const b = (await c.req.json()) as { name?: string; role?: Role; creator?: Partial<Pick<CreatorProfile, "bio" | "city" | "categories" | "platforms">> };
      const out = await tx(async (q) => {
        const u = (await byKey(q, USERS, me.id, true))!;
        if (b.name) u.name = str(b.name, 60) || u.name;
        if (b.role === "brand" || b.role === "creator") u.role = b.role;
        if (u.role === "creator" && !u.creatorId) await createCreatorFor(q, u);
        await save(q, USERS, u);
        const cr = await byKey(q, CREATORS, u.creatorId, true);
        if (cr) {
          cr.name = u.name;
          if (b.creator?.bio !== undefined) cr.bio = str(b.creator.bio, 300);
          if (b.creator?.city !== undefined) cr.city = str(b.creator.city, 60);
          if (Array.isArray(b.creator?.categories)) cr.categories = b.creator.categories.slice(0, 5);
          if (Array.isArray(b.creator?.platforms)) cr.platforms = b.creator.platforms.slice(0, 7);
          await save(q, CREATORS, cr);
        }
        return { user: u, creator: cr };
      });
      return c.json(out);
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/logout", async (c) => {
    try {
      const token = bearer(c);
      if (token) await sql`delete from sessions where token = ${token}`;
      return c.json({ ok: true });
    } catch (e) {
      return toResponse(e);
    }
  });

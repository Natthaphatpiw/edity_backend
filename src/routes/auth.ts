/**
 * Demo sign-in: no password, no email verification. It exists so memory, orders and
 * templates have an owner. Replace with real auth (LINE / Google / email OTP) before launch;
 * the session token contract (Bearer token → user) stays the same.
 */
import { Hono } from "hono";
import { db } from "../db/store";
import { requireUser, type Env } from "../lib/auth";
import { bad, id, now, str, toResponse } from "../lib/http";
import type { CreatorProfile, Role, Session, User } from "../shared/api/types";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function creatorFor(user: User): CreatorProfile {
  const base = user.email.split("@")[0].toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 24) || "creator";
  let handle = base;
  for (let i = 2; db.data.creators.some((c) => c.handle === handle); i++) handle = `${base}${i}`;
  return {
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
}

export const auth = new Hono<Env>()
  .post("/demo", async (c) => {
    try {
      const b = (await c.req.json()) as { name?: string; email?: string; role?: Role };
      const email = str(b.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw bad("อีเมลไม่ถูกต้อง");
      const role: Role = b.role === "brand" ? "brand" : "creator";
      let user = db.data.users.find((u) => u.email === email);
      if (!user) {
        user = { id: id("usr"), name: str(b.name, 60) || email.split("@")[0], email, role, createdAt: now(), demo: true };
        db.data.users.push(user);
      } else {
        if (b.name) user.name = str(b.name, 60) || user.name;
        user.role = role;
      }
      if (user.role === "creator" && !user.creatorId) {
        const cr = creatorFor(user);
        db.data.creators.push(cr);
        user.creatorId = cr.id;
      }
      const session: Session = { token: `edt_${crypto.randomUUID().replace(/-/g, "")}`, user };
      db.data.sessions.push({ token: session.token, userId: user.id, createdAt: now() });
      db.save();
      return c.json(session);
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/me", (c) => {
    try {
      const u = requireUser(c);
      const creator = u.creatorId ? db.data.creators.find((x) => x.id === u.creatorId) : undefined;
      return c.json({ user: u, creator });
    } catch (e) {
      return toResponse(e);
    }
  })
  .patch("/me", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json()) as { name?: string; role?: Role; creator?: Partial<Pick<CreatorProfile, "bio" | "city" | "categories" | "platforms">> };
      if (b.name) u.name = str(b.name, 60) || u.name;
      if (b.role === "brand" || b.role === "creator") u.role = b.role;
      if (u.role === "creator" && !u.creatorId) {
        const cr = creatorFor(u);
        db.data.creators.push(cr);
        u.creatorId = cr.id;
      }
      const cr = u.creatorId ? db.data.creators.find((x) => x.id === u.creatorId) : undefined;
      if (cr) {
        cr.name = u.name;
        if (b.creator?.bio !== undefined) cr.bio = str(b.creator.bio, 300);
        if (b.creator?.city !== undefined) cr.city = str(b.creator.city, 60);
        if (Array.isArray(b.creator?.categories)) cr.categories = b.creator.categories.slice(0, 5);
        if (Array.isArray(b.creator?.platforms)) cr.platforms = b.creator.platforms.slice(0, 7);
      }
      db.save();
      return c.json({ user: u, creator: cr });
    } catch (e) {
      return toResponse(e);
    }
  })
  .post("/logout", (c) => {
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    db.data.sessions = db.data.sessions.filter((s) => s.token !== token);
    db.save();
    return c.json({ ok: true });
  });

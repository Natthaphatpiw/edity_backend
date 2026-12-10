/**
 * The signed-in account, as the app sees it.
 *
 * Signing in, signing up, passwords and Google all belong to Better Auth, which runs in the web
 * app (etidy: /api/auth/*) and writes users / auth_sessions. This API reads the session token
 * (lib/auth.ts) and owns what an account means in Edity: its role, creator profile and credits.
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { byKey, CREATORS, insert, save, USERS } from "../db/tables";
import { requireUser, type Env } from "../lib/auth";
import { grantSignupBonus } from "../lib/credits";
import { id, now, str, toResponse } from "../lib/http";
import type { CreatorProfile, Role, User } from "../shared/api/types";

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
  /**
   * The account behind the token. The first call after sign-up also finishes setting the account
   * up: a creator profile for creators, and the free credits once the email is verified.
   */
  .get("/me", async (c) => {
    try {
      const me = requireUser(c);
      let bonus = false;
      if (me.emailVerified) bonus = await grantSignupBonus(me.id);
      if (me.role === "creator" && !me.creatorId) {
        await tx(async (q) => {
          const u = (await byKey(q, USERS, me.id, true))!;
          if (u.creatorId) return;
          await createCreatorFor(q, u);
          await q`update users set creator_id = ${u.creatorId ?? null} where id = ${u.id}`;
        });
      }
      const user = (await byKey(sql, USERS, me.id))!;
      const creator = await byKey(sql, CREATORS, user.creatorId);
      return c.json({ user, creator, ...(bonus ? { welcomeCredits: user.credits } : {}) });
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
        // only the columns this route owns: credits and status never pass through here
        await q`update users set name = ${u.name}, role = ${u.role}, creator_id = ${u.creatorId ?? null}, updated_at = now() where id = ${u.id}`;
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
  });

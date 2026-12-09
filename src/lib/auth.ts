import type { Context, MiddlewareHandler } from "hono";
import { db } from "../db/store";
import type { User } from "../shared/api/types";
import { unauthorized } from "./http";

export type Env = { Variables: { user: User | null } };

/** Attaches the signed-in user (demo session token in `Authorization: Bearer …`) or null. */
export const session: MiddlewareHandler<Env> = async (c, next) => {
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const s = token ? db.data.sessions.find((x) => x.token === token) : undefined;
  c.set("user", s ? (db.data.users.find((u) => u.id === s.userId) ?? null) : null);
  await next();
};

export function requireUser(c: Context<Env>): User {
  const u = c.get("user");
  if (!u) throw unauthorized();
  return u;
}

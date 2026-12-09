import type { Context, MiddlewareHandler } from "hono";
import { sql } from "../db/sql";
import { fromRow, USERS } from "../db/tables";
import type { User } from "../shared/api/types";
import { unauthorized } from "./http";

export type Env = { Variables: { user: User | null } };

export const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || undefined;

/** Attaches the signed-in user (demo session token in `Authorization: Bearer …`) or null. */
export const session: MiddlewareHandler<Env> = async (c, next) => {
  const token = bearer(c);
  let user: User | null = null;
  if (token) {
    const rows = await sql`select u.* from sessions s join users u on u.id = s.user_id where s.token = ${token}`;
    if (rows[0]) user = fromRow(USERS, rows[0]);
  }
  c.set("user", user);
  await next();
};

export function requireUser(c: Context<Env>): User {
  const u = c.get("user");
  if (!u) throw unauthorized();
  return u;
}

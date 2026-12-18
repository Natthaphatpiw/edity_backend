import type { Context, MiddlewareHandler } from "hono";
import { sql } from "../db/sql";
import { fromRow, USERS } from "../db/tables";
import type { User } from "../shared/api/types";
import { unauthorized } from "./http";
import { withPlan } from "./plans";

export type Env = { Variables: { user: User | null } };

export const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || undefined;

/**
 * Attaches the signed-in user or null.
 *
 * Sign-in itself is Better Auth, which runs in the web app and writes `auth_sessions`. The web
 * app sends that session's token as `Authorization: Bearer …`; here it is looked up on every
 * request, so signing out (or deleting the row) cuts access at once.
 */
export const session: MiddlewareHandler<Env> = async (c, next) => {
  const token = bearer(c);
  let user: User | null = null;
  // session tokens are 32 random characters; anything else is not worth a query
  if (token && /^[\w.-]{16,128}$/.test(token)) {
    try {
      const rows = await sql`
        select u.* from auth_sessions s join users u on u.id = s.user_id
        where s.token = ${token} and s.expires_at > now()`;
      if (rows[0]) user = withPlan(fromRow(USERS, rows[0]));
    } catch (e) {
      // 42P01: the auth tables are not there yet (supabase/schema.sql not applied). Everyone is
      // signed out and the public pages keep working. Any other database error is a real one.
      if ((e as { code?: string }).code !== "42P01") throw e;
    }
  }
  c.set("user", user);
  await next();
};

export function requireUser(c: Context<Env>): User {
  const u = c.get("user");
  if (!u) throw unauthorized();
  return u;
}

/**
 * Two accounts on one device: X-Edity-Account names the account the projects on the device belong to.
 * When somebody else is signed in by now, nothing may be read, written or uploaded in their name.
 */
export const sameAccount: MiddlewareHandler<Env> = async (c, next) => {
  const meant = c.req.header("x-edity-account");
  const u = c.get("user");
  if (meant && u && meant !== u.id) return c.json({ error: "มีอีกบัญชีเข้าสู่ระบบในเครื่องนี้แล้ว โหลดหน้านี้ใหม่", code: "account" }, 409);
  await next();
};

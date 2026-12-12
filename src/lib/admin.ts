/**
 * Who may use the admin console. `users.is_admin` is set by hand in the database
 * (supabase/migrations/2026-12-12-admin-console.sql); nothing in the API can grant it.
 */
import type { Context } from "hono";
import { sql } from "../db/sql";
import type { Env } from "./auth";
import { requireUser } from "./auth";
import { forbidden } from "./http";
import type { User } from "../shared/api/types";

/** true when the account is an admin; false (not an error) while the column does not exist yet */
export async function isAdmin(userId: string): Promise<boolean> {
  try {
    const [r] = await sql`select is_admin from users where id = ${userId}`;
    return !!r?.is_admin;
  } catch (e) {
    // 42703: column is_admin is missing (the migration has not been run): nobody is an admin
    if ((e as { code?: string }).code === "42703") return false;
    throw e;
  }
}

export async function requireAdmin(c: Context<Env>): Promise<User> {
  const u = requireUser(c);
  if (!(await isAdmin(u.id))) throw forbidden("หน้านี้สำหรับผู้ดูแลระบบเท่านั้น");
  return u;
}

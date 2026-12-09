/**
 * Postgres connection to Supabase.
 *
 * Use the Transaction pooler connection string from Supabase (Project Settings → Database →
 * Connection string → Transaction pooler, port 6543). The pooler does not support prepared
 * statements, so `prepare: false` is required.
 *
 * postgres.js connects lazily, so importing this module never opens a connection;
 * index.ts refuses to start when DATABASE_URL is missing.
 */
import postgres from "postgres";
import { ENV } from "../env";

const host = (() => {
  try {
    return new URL(ENV.databaseUrl).hostname;
  } catch {
    return "";
  }
})();

export const sql = postgres(ENV.databaseUrl || "postgres://localhost:5432/postgres", {
  prepare: false,
  max: ENV.dbPoolMax,
  idle_timeout: 20,
  connect_timeout: 15,
  // Supabase accepts TLS on every endpoint; a local Postgres usually does not
  ssl: /supabase\.(co|com)$/.test(host) ? "require" : undefined,
  transform: { undefined: null },
  onnotice: () => undefined,
});

export type Q = postgres.Sql | postgres.TransactionSql;

/** run `fn` in one transaction; rows read with `for update` inside stay locked until it ends */
export const tx = <T>(fn: (q: postgres.TransactionSql) => Promise<T>) => sql.begin(fn) as Promise<T>;

/** `%text%` for ILIKE, with the user's own % and _ taken literally */
export const contains = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/**
 * Pages of a list: every list that can outgrow one answer goes through here.
 *
 *   ?limit=30            how many rows; without it a list answers with as many as it always did (its `max`)
 *   ?cursor=<nextCursor> the rows after the ones the cursor came with
 *
 * The answer carries `total` (how many rows there are in all) and `nextCursor` (null on the last page).
 *
 * A cursor holds the sort values of the last row sent, and the next page starts right after them.
 * So a row added or removed while someone scrolls never makes another row appear twice or go
 * missing, which counting rows from the top (offset) would do.
 */
import type { Context } from "hono";
import type { PendingQuery, Row } from "postgres";
import { sql } from "../db/sql";
import type { PageInfo } from "../shared/api/types";
import { HttpError } from "./http";

/** a piece of SQL, as sql`...` makes it */
export type Piece = PendingQuery<Row[]>;

/**
 * One column of a sort order. `by` must never be null (coalesce it), or the rows after a null would
 * be skipped. A number that is not an integer column has to be cast to float8 in `by`: that is the
 * only kind of fraction that comes back from JSON as exactly the same number.
 */
export interface Key {
  by: Piece;
  type: "text" | "number" | "time" | "bool";
  desc?: boolean;
}

export interface PageQuery {
  /** what the cursors of this list in this order are called: one is refused by any other list or order */
  name: string;
  /** rows in one answer at most, and when the caller names no limit */
  max: number;
  select: Piece;
  from: Piece;
  where?: Piece;
  /** the last key must be unique (the id), so that no two rows are in the same place */
  order: Key[];
}

type Value = string | number | boolean;

const badCursor = () => new HttpError(400, "รายการเปลี่ยนไปแล้ว โหลดรายการใหม่อีกครั้ง", "cursor");

/** what the caller asked for: ?limit= and ?cursor= as they came */
export interface Asked {
  limit?: string;
  cursor?: string;
}
export const asked = (c: Context): Asked => ({ limit: c.req.query("limit"), cursor: c.req.query("cursor") });

/** a number of rows between 1 and `max`; `max` when it is missing or not a number */
export function limitOf(limit: string | undefined, max: number): number {
  const n = Math.floor(Number(limit || max));
  return Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : max;
}

export const makeCursor = (name: string, values: Value[]) => Buffer.from(JSON.stringify([name, ...values])).toString("base64url");

/** the values inside a cursor, undefined without one; throws when it is not a cursor of `name` */
export function readCursor(raw: string | undefined, name: string, types: Key["type"][]): Value[] | undefined {
  if (!raw) return undefined;
  let got: unknown;
  try {
    got = raw.length > 2000 ? null : JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw badCursor();
  }
  if (!Array.isArray(got) || got[0] !== name || got.length !== types.length + 1) throw badCursor();
  const values = got.slice(1) as Value[];
  const fits = (v: unknown, type: Key["type"]) =>
    type === "number"
      ? typeof v === "number" && Number.isFinite(v)
      : type === "bool"
        ? typeof v === "boolean"
        : typeof v === "string" && !v.includes("\0") && (type === "text" || (/^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d(:\d\d)?)$/.test(v) && !Number.isNaN(Date.parse(v))));
  if (!values.every((v, i) => fits(v, types[i]))) throw badCursor();
  return values;
}

const comma = (xs: Piece[]) => xs.map((x, i) => (i ? sql`, ${x}` : x));

/** a value as a parameter. Always sent as text: the driver would cut a time to milliseconds */
const param = (v: Value, type: Key["type"]): Piece =>
  type === "bool" ? (v ? sql`true` : sql`false`) : type === "number" ? sql`${String(v)}::text::float8` : type === "time" ? sql`${String(v)}::text::timestamptz` : sql`${String(v)}::text`;

/** rows that come after `values` in this order */
function after(order: Key[], values: Value[], i = 0): Piece {
  const k = order[i];
  const v = param(values[i], k.type);
  const past = k.desc ? sql`(${k.by}) < ${v}` : sql`(${k.by}) > ${v}`;
  return i === order.length - 1 ? past : sql`(${past} or ((${k.by}) = ${v} and ${after(order, values, i + 1)}))`;
}

/** one page of a list, with the real total and the cursor of the next page */
export async function page(ask: Asked, p: PageQuery): Promise<{ rows: Row[] } & PageInfo> {
  const limit = limitOf(ask.limit, p.max);
  const from = readCursor(
    ask.cursor,
    p.name,
    p.order.map((k) => k.type),
  );
  const where = p.where ?? sql`true`;
  const [found, [n]] = await Promise.all([
    // one row more than asked for: it tells whether there is another page
    sql`
      select ${p.select}, jsonb_build_array(${comma(p.order.map((k) => k.by))}) as page_key
      from ${p.from}
      where (${where}) ${from ? sql`and ${after(p.order, from)}` : sql``}
      order by ${comma(p.order.map((k) => (k.desc ? sql`${k.by} desc` : k.by)))}
      limit ${limit + 1}`,
    sql`select count(*)::int as n from ${p.from} where (${where})`,
  ]);
  const rows = found.slice(0, limit) as Row[];
  const last = rows[rows.length - 1];
  return { rows, nextCursor: found.length > limit ? makeCursor(p.name, last.page_key as Value[]) : null, total: Number(n.n) };
}

/**
 * One page of a list that is kept whole inside a row, oldest first, like the messages of an order:
 * its last `limit` entries, or the ones before the entry the cursor names. They come oldest first,
 * ready to go above what is already on screen. `shown` leaves out what this reader does not get; a
 * cursor that names an entry which was taken down meanwhile still finds its place.
 */
export function newest<T extends { id: string }>(name: string, all: T[], limit: number, cursor?: string, shown: (x: T) => boolean = () => true): { items: T[] } & PageInfo {
  const from = readCursor(cursor, name, ["text"]);
  const end = from ? all.findIndex((x) => x.id === from[0]) : all.length;
  if (end < 0) throw badCursor();
  const before = all.slice(0, end).filter(shown);
  const start = Math.max(0, before.length - limit);
  return { items: before.slice(start), nextCursor: start > 0 ? makeCursor(name, [before[start].id]) : null, total: all.filter(shown).length };
}

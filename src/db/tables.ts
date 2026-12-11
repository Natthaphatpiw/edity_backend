/**
 * Row ↔ object mapping for every table in supabase/schema.sql.
 *
 * The API types (src/shared/api/types.ts) stay camelCase and keep optional fields optional;
 * the tables are snake_case. Each table lists its columns once here and the helpers below do
 * the conversion both ways (timestamps → ISO strings, NULL → missing, JSON columns wrapped).
 */
import type {
  CreatorProfile,
  CreatorVideo,
  EmployerProfile,
  JobPost,
  Order,
  PlannerItem,
  Proposal,
  Review,
  Service,
  Sound,
  StyleProfile,
  Template,
  User,
} from "../shared/api/types";
import { sql, type Q } from "./sql";

type Kind = "text" | "int" | "num" | "bool" | "ts" | "json";
type Col = readonly [prop: string, column: string, kind: Kind];

export interface Table<T> {
  name: string;
  /** primary key column */
  key: string;
  cols: readonly Col[];
  /** phantom type only */
  _t?: T;
}

const table = <T>(name: string, cols: readonly Col[], key = "id"): Table<T> => ({ name, key, cols });

export const USERS = table<User>("users", [
  ["id", "id", "text"],
  ["name", "name", "text"],
  ["email", "email", "text"],
  ["role", "role", "text"],
  ["creatorId", "creator_id", "text"],
  ["demo", "demo", "bool"],
  ["createdAt", "created_at", "ts"],
  ["emailVerified", "email_verified", "bool"],
  ["image", "image", "text"],
  ["status", "status", "text"],
  ["credits", "credits", "int"],
  // as stored; lib/plans.ts turns a plan past its end date into "free"
  ["plan", "plan", "text"],
  ["planUntil", "plan_until", "ts"],
]);

export type StyleRow = StyleProfile & { userId: string };
export const STYLES = table<StyleRow>("style_profiles", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["name", "name", "text"],
  ["sourceName", "source_name", "text"],
  ["dna", "dna", "json"],
  ["isDefault", "is_default", "bool"],
  ["createdAt", "created_at", "ts"],
]);

export type SoundRow = Sound & { bytes: number; status: string; createdAt: string };
export const SOUNDS = table<SoundRow>("sounds", [
  ["id", "id", "text"],
  ["kind", "kind", "text"],
  ["title", "title", "text"],
  ["label", "label", "text"],
  ["category", "category", "text"],
  ["tags", "tags", "json"],
  ["duration", "duration", "num"],
  ["url", "url", "text"],
  ["bytes", "bytes", "int"],
  ["licence", "licence", "text"],
  ["author", "author", "text"],
  ["sourceName", "source_name", "text"],
  ["sourceUrl", "source_url", "text"],
  ["status", "status", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const TEMPLATES = table<Template>("templates", [
  ["id", "id", "text"],
  ["title", "title", "text"],
  ["description", "description", "text"],
  ["category", "category", "text"],
  ["tags", "tags", "json"],
  ["aspectRatio", "aspect_ratio", "text"],
  ["duration", "duration", "num"],
  ["slotCount", "slot_count", "int"],
  ["spec", "spec", "json"],
  ["cover", "cover", "text"],
  ["previewVideo", "preview_video", "text"],
  ["author.id", "author_id", "text"],
  ["author.name", "author_name", "text"],
  ["author.handle", "author_handle", "text"],
  ["price", "price", "int"],
  ["uses", "uses", "int"],
  ["saves", "saves", "int"],
  ["source", "source", "text"],
  ["status", "status", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const CREATORS = table<CreatorProfile>("creators", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["handle", "handle", "text"],
  ["name", "name", "text"],
  ["bio", "bio", "text"],
  ["city", "city", "text"],
  ["categories", "categories", "json"],
  ["platforms", "platforms", "json"],
  ["rating", "rating", "num"],
  ["reviewCount", "review_count", "int"],
  ["completedOrders", "completed_orders", "int"],
  ["repeatClients", "repeat_clients", "int"],
  ["responseHours", "response_hours", "int"],
  ["onTimePct", "on_time_pct", "int"],
  ["verified", "verified", "bool"],
  ["level", "level", "text"],
  ["portfolio", "portfolio", "json"],
  ["joinedAt", "joined_at", "ts"],
  ["demo", "demo", "bool"],
  ["status", "status", "text"],
  ["avatar", "avatar", "text"],
  ["tagline", "tagline", "text"],
  ["styles", "styles", "json"],
  ["dealTypes", "deal_types", "json"],
  ["rateFrom", "rate_from", "int"],
  ["availability", "availability", "text"],
  ["audience", "audience", "json"],
]);
// creators.contact (LINE, phone, email) is private and has no place in CreatorProfile:
// routes/hub.ts reads and writes it by name

export const SERVICES = table<Service>("services", [
  ["id", "id", "text"],
  ["creatorId", "creator_id", "text"],
  ["title", "title", "text"],
  ["category", "category", "text"],
  ["platforms", "platforms", "json"],
  ["cover", "cover", "text"],
  ["description", "description", "text"],
  ["packages", "packages", "json"],
  ["faq", "faq", "json"],
  ["rating", "rating", "num"],
  ["reviewCount", "review_count", "int"],
  ["orders", "orders", "int"],
  ["createdAt", "created_at", "ts"],
  ["status", "status", "text"],
]);

export const REVIEWS = table<Review>("reviews", [
  ["id", "id", "text"],
  ["orderId", "order_id", "text"],
  ["serviceId", "service_id", "text"],
  ["creatorId", "creator_id", "text"],
  ["buyerName", "buyer_name", "text"],
  ["rating", "rating", "num"],
  ["scores", "scores", "json"],
  ["text", "text", "text"],
  ["at", "created_at", "ts"],
]);

export const JOBS = table<JobPost>("jobs", [
  ["id", "id", "text"],
  ["ownerId", "owner_id", "text"],
  ["brandName", "brand_name", "text"],
  ["title", "title", "text"],
  ["body", "body", "text"],
  ["category", "category", "text"],
  ["platforms", "platforms", "json"],
  ["budgetMin", "budget_min", "int"],
  ["budgetMax", "budget_max", "int"],
  ["deliverables", "deliverables", "json"],
  ["followerMin", "follower_min", "int"],
  ["due", "due", "text"],
  ["status", "status", "text"],
  ["proposalCount", "proposal_count", "int"],
  ["createdAt", "created_at", "ts"],
  ["dealType", "deal_type", "text"],
  ["referenceUrl", "reference_url", "text"],
  ["creatorsWanted", "creators_wanted", "int"],
  ["usageRights", "usage_rights", "text"],
  ["sendsProduct", "sends_product", "bool"],
]);

export const PROPOSALS = table<Proposal>("proposals", [
  ["id", "id", "text"],
  ["jobId", "job_id", "text"],
  ["creatorId", "creator_id", "text"],
  ["message", "message", "text"],
  ["price", "price", "int"],
  ["days", "days", "int"],
  ["status", "status", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const ORDERS = table<Order>("orders", [
  ["id", "id", "text"],
  ["buyerId", "buyer_id", "text"],
  ["buyerName", "buyer_name", "text"],
  ["creatorId", "creator_id", "text"],
  ["creatorName", "creator_name", "text"],
  ["serviceId", "service_id", "text"],
  ["jobId", "job_id", "text"],
  ["proposalId", "proposal_id", "text"],
  ["title", "title", "text"],
  ["packageName", "package_name", "text"],
  ["deliverables", "deliverables", "json"],
  ["price", "price", "int"],
  ["buyerFee", "buyer_fee", "int"],
  ["creatorFee", "creator_fee", "int"],
  ["days", "days", "int"],
  ["revisionsAllowed", "revisions_allowed", "int"],
  ["revisionsUsed", "revisions_used", "int"],
  ["status", "status", "text"],
  ["autoAt", "auto_at", "ts"],
  ["events", "events", "json"],
  ["deliveries", "deliveries", "json"],
  ["messages", "messages", "json"],
  ["review", "review", "json"],
  ["contactUnlocked", "contact_unlocked", "bool"],
  ["createdAt", "created_at", "ts"],
]);

export type VideoRow = CreatorVideo & { userId: string };
export const VIDEOS = table<VideoRow>("creator_videos", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["title", "title", "text"],
  ["url", "url", "text"],
  ["thumb", "thumb", "text"],
  ["bytes", "bytes", "int"],
  ["duration", "duration", "num"],
  ["width", "width", "int"],
  ["height", "height", "int"],
  ["source", "source", "text"],
  ["createdAt", "created_at", "ts"],
]);

export type PlannerRow = PlannerItem & { userId: string };
export const PLANNER = table<PlannerRow>("planner_items", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["kind", "kind", "text"],
  ["title", "title", "text"],
  ["status", "status", "text"],
  ["date", "date", "text"],
  ["time", "time", "text"],
  ["platforms", "platforms", "json"],
  ["brand", "brand", "text"],
  ["dealType", "deal_type", "text"],
  ["amount", "amount", "int"],
  ["pay", "pay", "text"],
  ["notes", "notes", "text"],
  ["checklist", "checklist", "json"],
  ["draftUrl", "draft_url", "text"],
  ["postUrl", "post_url", "text"],
  ["views", "views", "int"],
  ["createdAt", "created_at", "ts"],
  ["updatedAt", "updated_at", "ts"],
]);

/** jobsPosted and hires are counted when the profile is read, not stored */
export type EmployerRow = Omit<EmployerProfile, "jobsPosted" | "hires"> & { userId: string };
export const EMPLOYERS = table<EmployerRow>("employers", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["name", "name", "text"],
  ["kind", "kind", "text"],
  ["logo", "logo", "text"],
  ["about", "about", "text"],
  ["categories", "categories", "json"],
  ["website", "website", "text"],
  ["shopUrl", "shop_url", "text"],
  ["city", "city", "text"],
  ["verified", "verified", "bool"],
  ["contactName", "contact_name", "text"],
  ["contactLine", "contact_line", "text"],
  ["contactPhone", "contact_phone", "text"],
  ["createdAt", "created_at", "ts"],
]);

/* ---------------------------------------------------------------- conversion */
function getPath(o: unknown, path: string): unknown {
  let v: unknown = o;
  for (const k of path.split(".")) v = v == null ? undefined : (v as Record<string, unknown>)[k];
  return v;
}
function setPath(o: Record<string, unknown>, path: string, v: unknown) {
  const ks = path.split(".");
  let cur = o;
  for (const k of ks.slice(0, -1)) cur = (cur[k] ??= {}) as Record<string, unknown>;
  cur[ks[ks.length - 1]] = v;
}

export function fromRow<T>(t: Table<T>, row: Record<string, unknown>): T {
  const o: Record<string, unknown> = {};
  for (const [prop, col, kind] of t.cols) {
    let v = row[col];
    if (v === null || v === undefined) continue;
    if (kind === "ts") v = v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
    else if (kind === "int" || kind === "num") v = Number(v);
    setPath(o, prop, v);
  }
  return o as T;
}

export const fromRows = <T>(t: Table<T>, rows: readonly Record<string, unknown>[]) => rows.map((r) => fromRow(t, r));

/** [column, kind, value] for every column of `obj` (NULL for missing) */
export function columnsOf<T>(t: Table<T>, obj: T): [column: string, kind: Kind, value: unknown][] {
  return t.cols.map(([prop, col, kind]) => [col, kind, getPath(obj, prop) ?? null]);
}

export function toRow<T>(t: Table<T>, obj: T): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  // postgres.js would turn a JS array into a Postgres array; JSON columns must say so
  for (const [col, kind, v] of columnsOf(t, obj)) r[col] = v !== null && kind === "json" ? sql.json(v as never) : v;
  return r;
}

/* ---------------------------------------------------------------- generic queries */
/** one row by primary key; `lock` takes a row lock (use inside tx) */
export async function byKey<T>(q: Q, t: Table<T>, key: string | undefined | null, lock = false): Promise<T | undefined> {
  if (!key) return undefined;
  const rows = lock
    ? await q`select * from ${q(t.name)} where ${q(t.key)} = ${key} for update`
    : await q`select * from ${q(t.name)} where ${q(t.key)} = ${key}`;
  return rows[0] ? fromRow(t, rows[0]) : undefined;
}

export async function insert<T>(q: Q, t: Table<T>, obj: T): Promise<T> {
  const row = toRow(t, obj);
  await q`insert into ${q(t.name)} ${q(row)}`;
  return obj;
}

/** writes every column of `obj` back to its row */
export async function save<T>(q: Q, t: Table<T>, obj: T): Promise<T> {
  const row = toRow(t, obj);
  const key = row[t.key];
  const cols = Object.keys(row).filter((c) => c !== t.key);
  await q`update ${q(t.name)} set ${q(row as never, cols)} where ${q(t.key)} = ${key as string}`;
  return obj;
}

export async function remove<T>(q: Q, t: Table<T>, key: string) {
  await q`delete from ${q(t.name)} where ${q(t.key)} = ${key}`;
}

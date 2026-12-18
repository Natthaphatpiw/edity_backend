/**
 * Row ↔ object mapping for every table in supabase/schema.sql.
 *
 * The API types (src/shared/api/types.ts) stay camelCase and keep optional fields optional;
 * the tables are snake_case. Each table lists its columns once here and the helpers below do
 * the conversion both ways (timestamps → ISO strings, NULL → missing, JSON columns wrapped).
 */
import type {
  Campaign,
  CampaignMember,
  CreatorProfile,
  CreatorVideo,
  DealInvite,
  EmployerProfile,
  JobPost,
  MediaInquiry,
  Order,
  PaymentKind,
  PaymentStatus,
  Payout,
  PlannerItem,
  Proposal,
  Review,
  ReviewComment,
  ReviewLink,
  Service,
  Sound,
  StylePack,
  StyleProfile,
  Template,
  UgcPackOrder,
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
  ["referralCode", "referral_code", "text"],
]);

export type StyleRow = StyleProfile & { userId: string };
export const STYLES = table<StyleRow>("style_profiles", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["name", "name", "text"],
  ["sourceName", "source_name", "text"],
  ["dna", "dna", "json"],
  ["isDefault", "is_default", "bool"],
  ["packId", "pack_id", "text"],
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
  ["proUses", "pro_uses", "int"],
  ["creditPrice", "credit_price", "int"],
  ["createdAt", "created_at", "ts"],
  ["removedAt", "removed_at", "ts"],
]);

export type CreatorRow = CreatorProfile & { boostUntil?: string };
export const CREATORS = table<CreatorRow>("creators", [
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
  ["mediaKit", "media_kit", "json"],
  ["boostUntil", "boost_until", "ts"],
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
  ["removedAt", "removed_at", "ts"],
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
  ["removedAt", "removed_at", "ts"],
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
  ["images", "images", "json"],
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
  ["goal", "goal", "text"],
  ["smartBrief", "smart_brief", "json"],
  ["evergreen", "evergreen", "bool"],
  ["threeHooks", "three_hooks", "bool"],
  ["sparkAdsDays", "spark_ads_days", "int"],
  ["editableHandoff", "editable_handoff", "bool"],
  ["agreementText", "agreement_text", "text"],
  ["featuredUntil", "featured_until", "ts"],
  ["removedAt", "removed_at", "ts"],
  ["campaignId", "campaign_id", "text"],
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
  ["isByoc", "is_byoc", "bool"],
  ["editableHandoff", "editable_handoff", "bool"],
  ["editableProject", "editable_project", "json"],
  ["sparkAdsDays", "spark_ads_days", "int"],
  ["sparkCode", "spark_code", "text"],
  ["reviewToken", "review_token", "text"],
  ["trackingNo", "tracking_no", "text"],
  ["carrier", "carrier", "text"],
  ["productReceivedAt", "product_received_at", "ts"],
  ["sendsProduct", "sends_product", "bool"],
  ["dueAt", "due_at", "ts"],
  ["termsText", "terms_text", "text"],
  ["buyerAgreedAt", "buyer_agreed_at", "ts"],
  ["creatorAgreedAt", "creator_agreed_at", "ts"],
  ["paymentId", "payment_id", "text"],
  ["needsPost", "needs_post", "bool"],
  ["taxInvoiceNo", "tax_invoice_no", "text"],
  ["campaignId", "campaign_id", "text"],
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
  ["projectJson", "project_json", "json"],
  ["aspectRatio", "aspect_ratio", "text"],
  ["parentVideoId", "parent_video_id", "text"],
  ["variantLabel", "variant_label", "text"],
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
  ["crmStage", "crm_stage", "text"],
  ["scriptData", "script_data", "json"],
  ["gmv", "gmv", "int"],
  ["whtPct", "wht_pct", "int"],
  ["taxDocUrl", "tax_doc_url", "text"],
  ["taxYear", "tax_year", "int"],
  ["invoiceNo", "invoice_no", "text"],
  ["postedAt", "posted_at", "ts"],
  ["paidAt", "paid_at", "ts"],
  ["clientContact", "client_contact", "text"],
  ["clientTaxId", "client_tax_id", "text"],
  ["clientAddress", "client_address", "text"],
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
  ["plan", "plan", "text"],
  ["planUntil", "plan_until", "ts"],
  ["taxId", "tax_id", "text"],
  ["taxAddress", "tax_address", "text"],
  ["createdAt", "created_at", "ts"],
]);

/** what is stored; routes/review.ts decides who sees which part */
export type ReviewLinkRow = Omit<ReviewLink, "watermarked" | "hideBranding" | "commentCount" | "openCount"> & { ownerId: string; videoUrl: string; previewUrl?: string; passwordHash?: string; openCount: number };
export const REVIEW_LINKS = table<ReviewLinkRow>("review_links", [
  ["id", "id", "text"],
  ["token", "token", "text"],
  ["ownerId", "owner_id", "text"],
  ["videoId", "video_id", "text"],
  ["videoUrl", "video_url", "text"],
  ["previewUrl", "preview_url", "text"],
  ["title", "title", "text"],
  ["accessMode", "access_mode", "text"],
  ["passwordHash", "password_hash", "text"],
  ["allowedEmails", "allowed_emails", "json"],
  ["expiresAt", "expires_at", "ts"],
  ["orderId", "order_id", "text"],
  ["round", "round", "int"],
  ["approvedAt", "approved_at", "ts"],
  ["approvedBy", "approved_by", "text"],
  ["changesRequestedAt", "changes_requested_at", "ts"],
  ["released", "allow_download", "bool"],
  ["openCount", "open_count", "int"],
  ["createdAt", "created_at", "ts"],
]);

export const REVIEW_COMMENTS = table<ReviewComment>("review_comments", [
  ["id", "id", "text"],
  ["reviewId", "review_id", "text"],
  ["timeSec", "time_sec", "num"],
  ["authorName", "author_name", "text"],
  ["authorEmail", "author_email", "text"],
  ["authorRole", "author_role", "text"],
  ["tag", "tag", "text"],
  ["text", "text", "text"],
  ["round", "round", "int"],
  ["resolved", "resolved", "bool"],
  ["createdAt", "created_at", "ts"],
]);

export const MEDIA_INQUIRIES = table<MediaInquiry>("media_inquiries", [
  ["id", "id", "text"],
  ["creatorId", "creator_id", "text"],
  ["brandName", "brand_name", "text"],
  ["contact", "contact", "text"],
  ["budget", "budget", "int"],
  ["message", "message", "text"],
  ["status", "status", "text"],
  ["plannerItemId", "planner_item_id", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const CAMPAIGNS = table<Campaign>("campaigns", [
  ["id", "id", "text"],
  ["employerUserId", "employer_user_id", "text"],
  ["title", "title", "text"],
  ["goal", "goal", "text"],
  ["productName", "product_name", "text"],
  ["category", "category", "text"],
  ["platforms", "platforms", "json"],
  ["brief", "brief", "json"],
  ["budgetPerCreator", "budget_per_creator", "int"],
  ["creatorsWanted", "creators_wanted", "int"],
  ["evergreen", "evergreen", "bool"],
  ["threeHooks", "three_hooks", "bool"],
  ["sparkAdsDays", "spark_ads_days", "int"],
  ["editableHandoff", "editable_handoff", "bool"],
  ["sendsProduct", "sends_product", "bool"],
  ["agreementText", "agreement_text", "text"],
  ["brandName", "brand_name", "text"],
  ["days", "days", "int"],
  ["jobId", "job_id", "text"],
  ["packOrderId", "pack_order_id", "text"],
  ["status", "status", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const CAMPAIGN_MEMBERS = table<CampaignMember>("campaign_members", [
  ["id", "id", "text"],
  ["campaignId", "campaign_id", "text"],
  ["creatorId", "creator_id", "text"],
  ["status", "status", "text"],
  ["price", "price", "int"],
  ["message", "message", "text"],
  ["orderId", "order_id", "text"],
  ["note", "note", "text"],
  ["createdAt", "created_at", "ts"],
  ["updatedAt", "updated_at", "ts"],
]);

export type DealInviteRow = Omit<DealInvite, "creator"> & { creatorId: string };
export const DEAL_INVITES = table<DealInviteRow>("deal_invites", [
  ["id", "id", "text"],
  ["token", "token", "text"],
  ["creatorId", "creator_id", "text"],
  ["title", "title", "text"],
  ["clientName", "client_name", "text"],
  ["price", "price", "int"],
  ["days", "days", "int"],
  ["revisions", "revisions", "int"],
  ["deliverables", "deliverables", "json"],
  ["note", "note", "text"],
  ["sparkAdsDays", "spark_ads_days", "int"],
  ["editableHandoff", "editable_handoff", "bool"],
  ["sendsProduct", "sends_product", "bool"],
  ["termsText", "terms_text", "text"],
  ["status", "status", "text"],
  ["orderId", "order_id", "text"],
  ["expiresAt", "expires_at", "ts"],
  ["createdAt", "created_at", "ts"],
]);

export type PayoutRow = Payout & { userId?: string };
export const PAYOUTS = table<PayoutRow>("payouts", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["source", "source", "text"],
  ["ref", "ref", "text"],
  ["label", "label", "text"],
  ["grossThb", "gross_thb", "int"],
  ["feeThb", "fee_thb", "int"],
  ["netThb", "net_thb", "int"],
  ["whtThb", "wht_thb", "int"],
  ["status", "status", "text"],
  ["transferRef", "transfer_ref", "text"],
  ["createdAt", "created_at", "ts"],
  ["paidAt", "paid_at", "ts"],
]);

/** payment_orders as stored; lib/payments.ts turns it into what the buyer or an admin sees */
export interface PaymentRow {
  id: string;
  userId?: string;
  kind: PaymentKind;
  itemId: string;
  label: string;
  amountThb: number;
  creditsGrant: number;
  status: PaymentStatus;
  provider: "promptpay_slip" | "manual" | "simulated";
  qrPayload: string;
  slipRef?: string;
  slipUrl?: string;
  slipAt?: string;
  note: string;
  /** orders this payment is for */
  refs: string[];
  refundThb: number;
  refundedThb: number;
  createdAt: string;
  expiresAt?: string;
  paidAt?: string;
}
export const PAYMENTS = table<PaymentRow>("payment_orders", [
  ["id", "id", "text"],
  ["userId", "user_id", "text"],
  ["kind", "kind", "text"],
  ["itemId", "item_id", "text"],
  ["label", "label", "text"],
  ["amountThb", "amount_thb", "int"],
  ["creditsGrant", "credits_grant", "int"],
  ["status", "status", "text"],
  ["provider", "provider", "text"],
  ["qrPayload", "qr_payload", "text"],
  ["slipRef", "slip_ref", "text"],
  ["slipUrl", "slip_url", "text"],
  ["slipAt", "slip_at", "ts"],
  ["note", "note", "text"],
  ["refs", "refs", "json"],
  ["refundThb", "refund_thb", "int"],
  ["refundedThb", "refunded_thb", "int"],
  ["createdAt", "created_at", "ts"],
  ["expiresAt", "expires_at", "ts"],
  ["paidAt", "paid_at", "ts"],
]);

export type PackRow = UgcPackOrder & { paymentId?: string };
export const UGC_PACK_ORDERS = table<PackRow>("ugc_pack_orders", [
  ["id", "id", "text"],
  ["employerUserId", "employer_user_id", "text"],
  ["packId", "pack_id", "text"],
  ["clipsTotal", "clips_total", "int"],
  ["clipsUsed", "clips_used", "int"],
  ["priceThb", "price_thb", "int"],
  ["status", "status", "text"],
  ["campaignId", "campaign_id", "text"],
  ["paymentId", "payment_order_id", "text"],
  ["createdAt", "created_at", "ts"],
]);

export const STYLE_PACKS = table<StylePack>("style_packs", [
  ["id", "id", "text"],
  ["authorId", "author_id", "text"],
  ["authorName", "author_name", "text"],
  ["authorHandle", "author_handle", "text"],
  ["title", "title", "text"],
  ["description", "description", "text"],
  ["category", "category", "text"],
  ["price", "price", "int"],
  ["dna", "dna", "json"],
  ["sampleBefore", "sample_before", "text"],
  ["sampleAfter", "sample_after", "text"],
  ["sales", "sales", "int"],
  ["status", "status", "text"],
  ["createdAt", "created_at", "ts"],
  ["removedAt", "removed_at", "ts"],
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

/**
 * Adds `obj` as a new row. Fields it does not have are left out, so the column's own default
 * applies: an explicit NULL would break every `not null default …` column. Returns the row as it
 * was stored, defaults included: change and save() that one, not `obj`.
 */
export async function insert<T>(q: Q, t: Table<T>, obj: T): Promise<T> {
  const row = Object.fromEntries(Object.entries(toRow(t, obj)).filter(([, v]) => v !== null));
  const [stored] = await q`insert into ${q(t.name)} ${q(row)} returning *`;
  return fromRow(t, stored);
}

/** writes every column of `obj` back to its row; `obj` must have been read from it (missing = NULL) */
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

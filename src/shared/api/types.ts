/**
 * API contract between the Edity frontend and edity_backend.
 * The frontend owns this file; the backend keeps a synced copy (npm run sync:shared).
 */
import type { StyleDNA } from "../ai/reference";
import type { TemplateCategory, TemplateSpec } from "../ai/template-spec";

/* ---------------- users ---------------- */
export type Role = "creator" | "brand";

/**
 * standard: pays for AI with credits · trial: uses the AI free · suspended: AI switched off.
 * Set by hand in Supabase (users.status).
 */
export type UserStatus = "standard" | "trial" | "suspended";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** creator profile id when role = creator */
  creatorId?: string;
  createdAt: string;
  /** a sample account from the seed data */
  demo: boolean;
  emailVerified: boolean;
  /** profile picture (from Google, or uploaded) */
  image?: string;
  status: UserStatus;
  /** whole credits left for AI work; can be a little below 0 right after a run that used the last of them */
  credits: number;
}

/* ---------------- credits ---------------- */
/** GET /v1/credits */
export interface CreditSummary {
  credits: number;
  status: UserStatus;
  /** trial accounts use the AI without credits */
  free: boolean;
  /** what typical work costs, in credits (measured averages, for "about N credits" hints) */
  typical: { clip: number; clipWithReference: number; revise: number; image: number; template: number };
  /** set when the request named a run: whole credits that run has used so far */
  runSpent?: number;
}

/** one line of GET /v1/credits/history: a whole edit (many AI calls) or a single action */
export interface CreditEntry {
  id: string;
  at: string;
  /** "clip" | "revise" | "image" | "template" | "style" | "grant" | "other" */
  what: string;
  /** whole credits: negative = used, positive = added */
  credits: number;
  /** trial account: counted but not taken */
  free: boolean;
  note?: string;
}

/* ---------------- what the AI remembers about a creator ---------------- */
export interface StyleProfile {
  id: string;
  name: string;
  /** file name of the reference clip it came from */
  sourceName: string;
  dna: StyleDNA;
  isDefault: boolean;
  createdAt: string;
}

export type MemoryEventKind = "clarify" | "revise" | "style" | "template";
export interface MemoryEvent {
  id: string;
  at: string;
  kind: MemoryEventKind;
  text: string;
}

export interface CreatorMemory {
  styles: StyleProfile[];
  /** running tallies from finished edits; the AI reads these as defaults */
  habits: {
    edits: number;
    avgSfxPct: number | null;
    captionModes: Record<string, number>;
    musicModes: Record<string, number>;
    pacing: Record<string, number>;
  };
  /** things the user told us directly ("ไม่ชอบเพลงดัง") */
  notes: string[];
  events: MemoryEvent[];
  updatedAt: string;
}

/* ---------------- templates (CapCut-style feed + AI-made) ---------------- */
export type TemplateSource = "edity" | "community" | "ai";

export interface TemplateAuthor {
  id: string;
  name: string;
  handle: string;
}

export interface Template {
  id: string;
  title: string;
  description: string;
  category: TemplateCategory;
  tags: string[];
  aspectRatio: TemplateSpec["aspectRatio"];
  duration: number;
  slotCount: number;
  spec: TemplateSpec;
  /** image URL (absolute, relative to the frontend, or data URL) */
  cover: string;
  previewVideo?: string;
  author: TemplateAuthor;
  /** baht; 0 = free */
  price: number;
  uses: number;
  saves: number;
  source: TemplateSource;
  status: "draft" | "published";
  createdAt: string;
}

export type TemplateSort = "popular" | "new" | "free" | "paid";

/* ---------------- KOL marketplace ---------------- */
export const PLATFORMS = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  lemon8: "Lemon8",
  shopee: "Shopee Video",
  x: "X",
} as const;
export type Platform = keyof typeof PLATFORMS;

export const MARKET_CATEGORIES = {
  beauty: "บิวตี้/สกินแคร์",
  fashion: "แฟชั่น",
  food: "อาหาร/คาเฟ่",
  travel: "ท่องเที่ยว/ที่พัก",
  mom: "แม่และเด็ก",
  pet: "สัตว์เลี้ยง",
  tech: "ไอที/แกดเจ็ต",
  home: "บ้านและของใช้",
  health: "สุขภาพ/ฟิตเนส",
  ugc: "UGC ไม่ลงช่อง",
  live: "ไลฟ์ขายของ",
} as const;
export type MarketCategory = keyof typeof MARKET_CATEGORIES;

export interface PlatformStat {
  platform: Platform;
  followers: number;
  avgViews: number;
}

export interface PortfolioItem {
  title: string;
  platform: Platform;
  views: number;
  /** image URL */
  thumb: string;
}

export type CreatorLevel = "new" | "rising" | "pro";

export interface CreatorProfile {
  id: string;
  userId?: string;
  handle: string;
  name: string;
  bio: string;
  city: string;
  categories: MarketCategory[];
  platforms: PlatformStat[];
  rating: number;
  reviewCount: number;
  completedOrders: number;
  /** clients who hired this creator more than once */
  repeatClients: number;
  /** median hours to first reply */
  responseHours: number;
  onTimePct: number;
  verified: boolean;
  level: CreatorLevel;
  portfolio: PortfolioItem[];
  joinedAt: string;
  /** seed data shown before real creators sign up */
  demo: boolean;
}

export type PackageTier = "basic" | "standard" | "premium";

export interface ServicePackage {
  tier: PackageTier;
  name: string;
  description: string;
  price: number;
  days: number;
  revisions: number;
  deliverables: string[];
  /** how long the brand may reuse the clip in ads, e.g. "30 วัน" or "ไม่รวม" */
  usageRights: string;
}

export interface Service {
  id: string;
  creatorId: string;
  title: string;
  category: MarketCategory;
  platforms: Platform[];
  cover: string;
  description: string;
  packages: ServicePackage[];
  faq: { q: string; a: string }[];
  rating: number;
  reviewCount: number;
  orders: number;
  createdAt: string;
}

export interface ServiceCard extends Service {
  creator: Pick<CreatorProfile, "id" | "handle" | "name" | "level" | "verified" | "platforms" | "responseHours">;
  startingPrice: number;
}

export interface Review {
  id: string;
  orderId: string;
  serviceId?: string;
  creatorId: string;
  buyerName: string;
  rating: number;
  /** the four sub-scores buyers give (1–5) */
  scores: { response: number; service: number; skill: number; value: number };
  text: string;
  at: string;
}

export interface JobPost {
  id: string;
  ownerId: string;
  brandName: string;
  title: string;
  body: string;
  category: MarketCategory;
  platforms: Platform[];
  budgetMin: number;
  budgetMax: number;
  deliverables: string[];
  followerMin: number;
  /** YYYY-MM-DD */
  due: string;
  status: "open" | "closed";
  proposalCount: number;
  createdAt: string;
}

export interface Proposal {
  id: string;
  jobId: string;
  creatorId: string;
  creator?: Pick<CreatorProfile, "id" | "handle" | "name" | "level" | "verified" | "platforms" | "rating" | "reviewCount">;
  message: string;
  price: number;
  days: number;
  status: "sent" | "accepted" | "declined";
  createdAt: string;
}

/**
 * KOL order lifecycle (money is held by Edity from payment until completion):
 *   awaiting_payment → in_progress → draft_submitted ⇄ revision_requested
 *   draft_submitted → draft_approved → posted → completed
 *   in_progress|draft_submitted|revision_requested → disputed → completed | refunded
 *   awaiting_payment → cancelled
 */
export type OrderStatus =
  | "awaiting_payment"
  | "in_progress"
  | "draft_submitted"
  | "revision_requested"
  | "draft_approved"
  | "posted"
  | "completed"
  | "cancelled"
  | "disputed"
  | "refunded";

export type OrderAction = "pay" | "submit_draft" | "request_revision" | "approve_draft" | "submit_post" | "confirm_post" | "cancel" | "dispute";

export type OrderParty = "buyer" | "creator" | "system";

export interface OrderEvent {
  at: string;
  status: OrderStatus;
  by: OrderParty;
  note?: string;
}

export interface OrderDelivery {
  at: string;
  kind: "draft" | "post";
  link: string;
  note: string;
}

export interface OrderMessage {
  id: string;
  at: string;
  from: OrderParty;
  text: string;
}

export interface Order {
  id: string;
  buyerId: string;
  buyerName: string;
  creatorId: string;
  creatorName: string;
  serviceId?: string;
  jobId?: string;
  proposalId?: string;
  title: string;
  packageName: string;
  deliverables: string[];
  /** agreed price the creator quoted */
  price: number;
  /** service fee added for the buyer */
  buyerFee: number;
  /** service fee deducted from the creator's payout */
  creatorFee: number;
  days: number;
  revisionsAllowed: number;
  revisionsUsed: number;
  status: OrderStatus;
  /** when the next automatic step happens if the buyer does nothing */
  autoAt?: string;
  events: OrderEvent[];
  deliveries: OrderDelivery[];
  messages: OrderMessage[];
  review?: { rating: number; text: string; at: string };
  /** contact details unlock once the order is paid (like Fastwork) */
  contactUnlocked: boolean;
  createdAt: string;
}

export const FEES = { buyerPct: 5, creatorPct: 10, autoApproveHours: 72 } as const;

export interface Paged<T> {
  items: T[];
  total: number;
}

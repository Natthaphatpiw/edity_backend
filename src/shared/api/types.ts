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
  /** Creator Hub plan in effect now (a paid plan past its end date reads as "free") */
  plan: PlanId;
  /** when the paid period ends */
  planUntil?: string;
  /** may open the admin console (/admin). Set by hand in the database (users.is_admin) */
  isAdmin?: boolean;
}

/* ---------------- Creator Hub plans ---------------- */
/**
 * A plan is separate from credits: credits pay for AI work, a plan pays for what Edity keeps
 * for the creator (video storage). A paid plan also adds credits every month.
 */
export type PlanId = "free" | "pro";

export interface PlanInfo {
  id: PlanId;
  name: string;
  /** baht per month; 0 = free */
  priceThb: number;
  /** credits added at the start of every paid month */
  monthlyCredits: number;
  /** video storage, bytes; 0 = no video storage */
  storageBytes: number;
  /** largest single video, bytes */
  maxVideoBytes: number;
}

/** GET /v1/hub/plan */
export interface PlanState {
  plan: PlanId;
  until?: string;
  plans: Record<PlanId, PlanInfo>;
  storage: { usedBytes: number; limitBytes: number; videos: number };
  /** when the next monthly credits arrive (paid plans) */
  nextCreditsAt?: string;
  /** this server lets an account switch plans without paying (test mode); otherwise the Edity team switches it */
  selfServe: boolean;
}

/* ---------------- credits ---------------- */
/** typical credit counts for one quality tier */
export interface TierTypicalCredits {
  clip: number;
  clipWithReference: number;
  revise: number;
  template: number;
}

/** GET /v1/credits */
export interface CreditSummary {
  credits: number;
  status: UserStatus;
  /** trial accounts use the AI without credits */
  free: boolean;
  /** what typical work costs, in credits (measured averages, for "about N credits" hints) */
  typical: {
    clip: number;
    clipWithReference: number;
    revise: number;
    image: number;
    template: number;
    tiers?: Record<"balanced" | "pro", TierTypicalCredits>;
  };
  /** percentage discount active Pro Plan members get on Pro-mode AI runs (0–50) */
  proDiscountPct?: number;
  /** set when the request named a run: whole credits that run has used so far */
  runSpent?: number;
}

/** one line of GET /v1/credits/history: a whole edit (many AI calls) or a single action */
export interface CreditEntry {
  id: string;
  at: string;
  /** "clip" | "revise" | "image" | "template" | "style" | "match" | "grant" | "other" */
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
  /**
   * false = paused: the AI neither reads this memory nor adds to it, so edits come out as if the
   * creator were new. What is stored stays, and switching back on brings it all back.
   */
  enabled: boolean;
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

/** recommended: Edity's own templates first (newest first), then the rest by uses */
export type TemplateSort = "recommended" | "popular" | "new" | "free" | "paid";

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
  /** link to the channel, so an employer can check it */
  url?: string;
}

/** how a creator is paid for a piece of work */
export const DEAL_TYPES = {
  paid: "ค่าจ้างต่อชิ้น",
  affiliate: "ค่าคอมมิชชัน",
  barter: "สินค้าแลกรีวิว",
  retainer: "จ้างรายเดือน",
} as const;
export type DealType = keyof typeof DEAL_TYPES;

/** how a creator's clips usually look; employers filter and the AI matches on these */
export const CONTENT_STYLES = {
  honest: "รีวิวตรง ๆ",
  funny: "ตลก",
  story: "เล่าเรื่อง",
  howto: "สอนใช้ ทีละขั้น",
  aesthetic: "ภาพสวย มินิมอล",
  unbox: "แกะกล่อง",
  voiceover: "พากย์เสียง ไม่ออกหน้า",
  daily: "ชีวิตประจำวัน",
  live: "ไลฟ์ขายของ",
  beforeafter: "ก่อน-หลังใช้",
} as const;
export type ContentStyle = keyof typeof CONTENT_STYLES;

export const AGE_GROUPS = ["13-17", "18-24", "25-34", "35-44", "45+"] as const;
export type AgeGroup = (typeof AGE_GROUPS)[number];

export interface PortfolioItem {
  /** absent on older rows */
  id?: string;
  title: string;
  platform: Platform;
  views: number;
  /** image URL; empty when the item only has a link */
  thumb: string;
  /** link to the post */
  url?: string;
  /** a clip from the creator's video library (Pro) */
  videoUrl?: string;
  /** who it was made for, when it was paid work */
  brand?: string;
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
  /** draft: only its owner sees it · published: employers can find it */
  status: "draft" | "published";
  avatar?: string;
  /** one line under the name, e.g. "รีวิวสกินแคร์ผิวแพ้ง่าย พูดตรง" */
  tagline: string;
  styles: ContentStyle[];
  dealTypes: DealType[];
  /** lowest price for one clip, baht; 0 = not stated */
  rateFrom: number;
  /** open: taking work · limited: a few slots · closed: not now */
  availability: "open" | "limited" | "closed";
  /** who watches: the creator fills this in from their own channel analytics */
  audience: { femalePct?: number; ages?: AgeGroup[]; note?: string };
}

/** what only the creator and Edity see; shared with a buyer once an order is paid */
export interface CreatorContact {
  line: string;
  phone: string;
  email: string;
}

/** a creator as listed for employers (GET /v1/market/creators) */
export type CreatorCard = Pick<
  CreatorProfile,
  | "id"
  | "handle"
  | "name"
  | "avatar"
  | "tagline"
  | "bio"
  | "city"
  | "categories"
  | "platforms"
  | "rating"
  | "reviewCount"
  | "completedOrders"
  | "responseHours"
  | "verified"
  | "level"
  | "styles"
  | "dealTypes"
  | "rateFrom"
  | "availability"
  | "demo"
> & {
  /** up to three portfolio thumbnails */
  samples: string[];
  serviceCount: number;
  /** the signed-in employer saved this creator */
  saved?: boolean;
};

/** what a creator must fill in before the profile can be published */
export const PROFILE_MIN = { bio: 40, categories: 1, platforms: 1 } as const;

/** GET and PUT /v1/hub/profile */
export interface HubProfile {
  /** absent until the account starts a creator profile */
  creator?: CreatorProfile;
  contact: CreatorContact;
  /** fields still needed before publishing: "name" | "bio" | "categories" | "platforms" */
  missing: string[];
}

/** GET /v1/hub/overview: what needs the creator's attention */
export interface HubOverview {
  profile: { status: "none" | "draft" | "published"; missing: string[]; handle?: string };
  services: { published: number; draft: number };
  /** offers sent to job posts that have no answer yet */
  proposalsWaiting: number;
  /** orders in progress where this account is the creator */
  ordersActive: number;
  /** of those, the ones waiting for the creator (send a draft, fix it, post) */
  ordersToDo: number;
  /** open job posts in the creator's categories */
  jobsForMe: number;
}

/* ---------------- Creator Hub: video library (paid plans) ---------------- */
export interface CreatorVideo {
  id: string;
  title: string;
  url: string;
  /** poster image */
  thumb?: string;
  bytes: number;
  /** seconds */
  duration: number;
  width: number;
  height: number;
  /** upload: sent from the device · edity: saved from the Edity editor */
  source: "upload" | "edity";
  createdAt: string;
}

/* ---------------- Creator Hub: planner ---------------- */
/** the path a clip takes; the board's columns, left to right */
export const PLANNER_STATUS = {
  idea: "ไอเดีย",
  script: "เขียนสคริปต์",
  shoot: "ถ่าย",
  edit: "ตัดต่อ",
  ready: "รอโพสต์",
  posted: "โพสต์แล้ว",
} as const;
export type PlannerStatus = keyof typeof PLANNER_STATUS;

/** content: the creator's own clip · job: paid work for a brand · income: money only (e.g. an affiliate payout) */
export type PlannerKind = "content" | "job" | "income";
/** none: no money involved · waiting: not received yet · paid: received */
export type PayStatus = "none" | "waiting" | "paid";

export interface PlannerCheck {
  id: string;
  text: string;
  done: boolean;
}

export interface PlannerItem {
  id: string;
  kind: PlannerKind;
  title: string;
  status: PlannerStatus;
  /** YYYY-MM-DD: the day it is due to be posted (or, for income, the day the money counts) */
  date?: string;
  /** HH:MM */
  time?: string;
  platforms: Platform[];
  /** brand or shop the work is for */
  brand: string;
  dealType?: DealType;
  /** baht: the agreed fee (job) or the amount (income) */
  amount: number;
  pay: PayStatus;
  notes: string;
  checklist: PlannerCheck[];
  draftUrl?: string;
  postUrl?: string;
  /** views after posting, typed in by the creator */
  views?: number;
  createdAt: string;
  updatedAt: string;
}

/** an Edity marketplace order as the planner shows it (read-only; the order page changes it) */
export interface PlannerOrder {
  id: string;
  title: string;
  brand: string;
  status: OrderStatus;
  /** YYYY-MM-DD the work is due */
  date: string;
  /** what the creator receives after Edity's fee */
  net: number;
  /** money released to the creator */
  paid: boolean;
}

/** GET /v1/hub/planner */
export interface PlannerData {
  items: PlannerItem[];
  orders: PlannerOrder[];
}

/* ---------------- employers ---------------- */
export const EMPLOYER_KINDS = {
  shop: "ร้านค้าออนไลน์",
  brand: "แบรนด์",
  agency: "เอเจนซี",
  person: "บุคคลทั่วไป",
} as const;
export type EmployerKind = keyof typeof EMPLOYER_KINDS;

/** what creators see about who is hiring */
export interface EmployerPublic {
  id: string;
  name: string;
  kind: EmployerKind;
  logo?: string;
  about: string;
  categories: MarketCategory[];
  website: string;
  /** link to the shop: TikTok Shop, Shopee, Lazada, LINE OA… */
  shopUrl: string;
  city: string;
  verified: boolean;
  createdAt: string;
  jobsPosted: number;
  hires: number;
}

/** the employer's own view: adds the contact person, never shown publicly */
export interface EmployerProfile extends EmployerPublic {
  contactName: string;
  contactLine: string;
  contactPhone: string;
}

/** GET /v1/employer/overview: what needs the employer's attention */
export interface EmployerOverview {
  jobsOpen: number;
  /** offers on the employer's open posts that are still unanswered */
  proposalsNew: number;
  ordersActive: number;
  /** orders waiting for the employer (pay, check a draft, confirm a post) */
  ordersToDo: number;
  saved: number;
}

/** POST /v1/employer/match */
export interface MatchRequest {
  brief: string;
  category?: MarketCategory;
  platform?: Platform;
  /** most the employer will pay one creator, baht */
  budgetMax?: number;
  followerMin?: number;
  dealType?: DealType;
}

export interface MatchResult {
  creator: CreatorCard;
  /** 0–100: how well this creator fits the brief */
  score: number;
  /** two or three short reasons, each tied to something in the profile */
  reasons: string[];
  /** something to check before hiring, when there is one */
  caution?: string;
}

export interface MatchResponse {
  results: MatchResult[];
  /** how many published creators were compared */
  considered: number;
  /** ai: the model read the brief · rules: ranked by category, platform, followers and price only */
  by: "ai" | "rules";
  /** how the brief was understood, in one sentence */
  summary?: string;
  /** why the model did not read the brief: out of credits, or the AI could not be reached */
  fallback?: "credits" | "unavailable";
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
  /** draft: only its owner sees it · paused: hidden for now · published: listed */
  status: "draft" | "published" | "paused";
}

export interface ServiceCard extends Service {
  creator: Pick<CreatorProfile, "id" | "handle" | "name" | "level" | "verified" | "platforms" | "responseHours" | "demo" | "avatar">;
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
  dealType: DealType;
  /** a clip showing the kind of work wanted */
  referenceUrl?: string;
  creatorsWanted: number;
  /** how the brand will reuse the clip, e.g. "ยิงแอด 30 วัน"; empty = organic post only */
  usageRights: string;
  /** the brand sends the product to the creator */
  sendsProduct: boolean;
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

/* ---------------- sound library (music and sound effects stored by Edity) ---------------- */

export type SoundKind = "music" | "sfx";

/** One file in the sound library. Every file is public domain (CC0); the row keeps where it came from. */
export interface Sound {
  id: string;
  kind: SoundKind;
  /** the name its author gave it */
  title: string;
  /** what the editor shows */
  label: string;
  category: string;
  tags: string[];
  /** seconds */
  duration: number;
  url: string;
  licence: string;
  author: string;
  sourceName: string;
  sourceUrl: string;
}

/** key -> label, in the order the editor lists them */
export const SOUND_CATEGORIES: Record<SoundKind, Record<string, string>> = {
  music: {
    upbeat: "สดใส",
    chill: "ชิล",
    luxury: "หรู นุ่ม",
    cute: "น่ารัก",
    hype: "มันส์",
    acoustic: "อะคูสติก",
    cinematic: "ซีเนมาติก",
    funny: "ตลก",
  },
  sfx: {
    pop: "ป๊อป",
    whoosh: "วูบ",
    ding: "ติ๊ง",
    click: "คลิก",
    impact: "กระแทก",
    cash: "เหรียญ",
    camera: "กล้อง",
    notify: "แจ้งเตือน",
    comedy: "ตลก",
    "ambient-hit": "เปิดตัว",
  },
};

export interface Paged<T> {
  items: T[];
  total: number;
}

/* ---------------- admin console (/admin, /v1/admin/*) ---------------- */

/** what the web app counts about visits (POST /v1/events). No IP or personal data is stored */
export type SiteEventKind = "view" | "editor_open" | "export" | "template_use";

/** one day (Bangkok time), oldest first */
export interface AdminDay {
  day: string;
  views: number;
  visitors: number;
  signups: number;
  aiRuns: number;
  exports: number;
  /** real AI cost that day, USD (trial use included) */
  costUsd: number;
  /** part of costUsd from trial (free) accounts */
  freeUsd: number;
}

export interface AdminKindCost {
  kind: string;
  calls: number;
  costUsd: number;
  /** credits taken from accounts that pay */
  credits: number;
  inputTokens: number;
  outputTokens: number;
}

export type AiProvider = "gemini" | "openai";

export interface AdminModelCost {
  model: string;
  provider: AiProvider;
  calls: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

/** AI use per quality mode; "none" = work without a mode (pictures, matching, and calls from before the modes existed) */
export interface AdminTierCost {
  tier: "pro" | "balanced" | "none";
  calls: number;
  runs: number;
  costUsd: number;
  /** whole credits taken */
  credits: number;
}

/** which model really answered a stage in one mode */
export interface AdminStageUse {
  kind: string;
  tier: "pro" | "balanced";
  model: string;
  provider: AiProvider;
  calls: number;
  costUsd: number;
  /** planned: the model set for it now · guardrail: the cheaper reader for long clips · other: a fallback, or the setting changed since */
  role: "planned" | "guardrail" | "other";
}

/** money an admin recorded with a credit or plan change, baht (refunds are negative) */
export interface AdminIncome {
  totalThb: number;
  packThb: number;
  planThb: number;
  /** recorded payments, refunds not counted */
  sales: number;
  payers: number;
}

export interface AdminUserCost {
  id: string;
  name: string;
  email: string;
  status: UserStatus;
  costUsd: number;
  calls: number;
  runs: number;
}

/** GET /v1/admin/overview?days= */
export interface AdminOverview {
  days: number;
  /** THB per USD used to show costs in baht (USD_THB on the backend) */
  usdThb: number;
  creditsPerUsd: number;
  users: {
    total: number;
    verified: number;
    newInRange: number;
    active1d: number;
    active7d: number;
    active30d: number;
    byStatus: Record<UserStatus, number>;
    pro: number;
    admins: number;
  };
  traffic: {
    views: number;
    visitors: number;
    signedInVisitors: number;
    editorOpens: number;
    exports: number;
    templateUses: number;
    aiRuns: number;
    aiCalls: number;
    topPaths: { path: string; views: number; visitors: number }[];
    /** false until the first page view is counted (the events table may not exist yet) */
    tracking: boolean;
  };
  cost: {
    totalUsd: number;
    freeUsd: number;
    /** credits taken from paying accounts in the range */
    creditsCharged: number;
    /** credits added (sign-up bonus, plans, grants) in the range */
    creditsGranted: number;
    byKind: AdminKindCost[];
    byModel: AdminModelCost[];
    byTier: AdminTierCost[];
    byStage: AdminStageUse[];
    topUsers: AdminUserCost[];
  };
  income: AdminIncome;
  series: AdminDay[];
  storage: {
    dbBytes: number;
    videoBytes: number;
    videos: number;
    eventRows: number;
    ledgerRows: number;
  };
}

/** GET /v1/admin/users */
export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: UserStatus;
  plan: PlanId;
  planUntil?: string;
  credits: number;
  emailVerified: boolean;
  isAdmin: boolean;
  demo: boolean;
  createdAt: string;
  lastSeen?: string;
  /** AI cost in the chosen range and all time, USD */
  costUsd: number;
  costAllUsd: number;
  runs: number;
  /** all the money recorded for this account, baht */
  paidThb: number;
}

export interface AdminLedgerLine {
  id: string;
  at: string;
  kind: string;
  runId?: string;
  /** exact credits worth (negative = used) */
  amount: number;
  /** whole credits moved */
  charged: number;
  balance: number;
  free: boolean;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  note?: string;
  /** the quality mode of the call */
  tier?: "pro" | "balanced";
  /** Pro-plan discount the call got, percent */
  discountPct?: number;
}

/** GET /v1/admin/users/:id */
export interface AdminUserDetail {
  user: AdminUserRow;
  creatorId?: string;
  storage: { usedBytes: number; videos: number };
  byKind: AdminKindCost[];
  ledger: AdminLedgerLine[];
  actions: AdminAction[];
}

export interface AdminAction {
  id: string;
  at: string;
  admin: { id: string; name: string } | null;
  target: { id: string; name: string; email: string } | null;
  /** "credits" | "status" | "plan" */
  action: string;
  detail: Record<string, unknown>;
}

/** PATCH /v1/admin/users/:id */
export interface AdminUserPatch {
  status?: UserStatus;
  /** "pro" with planDays (null = no end date), or "free" */
  plan?: PlanId;
  planDays?: number | null;
  /** money received for the plan, baht (kept in the admin log, counted as income) */
  paidThb?: number;
}

/** POST /v1/admin/users/:id/credits */
export interface AdminCreditChange {
  /** whole credits; negative takes them back */
  amount: number;
  note?: string;
  /** a pack that was sold: `amount` must be its credits */
  pack?: string;
  /** money received, baht; with a negative amount, money given back (send it negative) */
  paidThb?: number;
}

/** a credit pack: sold by hand until there is a payment provider */
export interface CreditPack {
  id: string;
  name: string;
  priceThb: number;
  /** all the credits the buyer gets, bonus included */
  credits: number;
  bonus: number;
}

export interface PricingRates {
  creditsPerUsd: number;
  tierMultipliers: { balanced: number; pro: number };
  /** Pro-plan discount on Pro-mode work, percent */
  proDiscountPct: number;
}

/** what one clip is expected to cost us, USD (src/lib/pricing.ts) */
export interface TierTypicalUsd {
  clip: number;
  clipWithReference: number;
  revise: number;
  template: number;
}

/** the revenue model as the server runs it */
export interface AdminPricing extends PricingRates {
  stage: 1 | 2 | 3;
  /** env vars that replace a value of the stage's preset */
  overrides: string[];
  presets: (PricingRates & { stage: 1 | 2 | 3 })[];
  packs: CreditPack[];
  proPlan: PlanInfo;
  typicalUsd: Record<"balanced" | "pro", TierTypicalUsd>;
  signupBonus: number;
  overdraft: number;
  usdThb: number;
}

/** one recorded payment or refund */
export interface AdminSale {
  id: string;
  at: string;
  kind: "credits" | "plan";
  pack?: string;
  credits?: number;
  thb: number;
  target: { id: string; name: string; email: string } | null;
  admin: string | null;
}

/** what finished clips really cost in one mode, next to the estimate the prices are built on */
export interface AdminClipCost {
  clips: number;
  avgUsd: number;
  /** credits taken per clip; trial accounts pay none and are left out */
  avgCredits: number;
  /** clips whose plan got a second look from the model */
  reviewed: number;
  /** clips cut from a reference clip */
  withReference: number;
  /** the same mix of clips at the estimate, USD per clip */
  expectedUsd: number;
}

/** GET /v1/admin/revenue?days= */
export interface AdminRevenue {
  days: number;
  income: AdminIncome & { allTimeThb: number };
  byPack: { id: string; sales: number; thb: number; credits: number }[];
  sales: AdminSale[];
  /** AI cost in the range, USD (trial accounts included in totalUsd) */
  cost: { totalUsd: number; freeUsd: number };
  credits: {
    charged: number;
    /** credits the Pro-plan discount saved its members */
    discounted: number;
    /** credits sold, refunds taken off */
    sold: number;
    bonus: number;
    plan: number;
    /** added by an admin without a payment, minus what was taken back */
    gifted: number;
    /** credits accounts still hold now (accounts that pay with credits) */
    outstanding: number;
  };
  clips: Record<"balanced" | "pro", AdminClipCost>;
  pricing: AdminPricing;
}

/** GET /v1/admin/settings: the pricing knobs as the server runs them (changed through env vars) */
export interface AdminSettings {
  creditsPerUsd: number;
  pricingStage?: 1 | 2 | 3;
  tierMultipliers?: { balanced: number; pro: number };
  proDiscountPct?: number;
  providers?: { gemini: boolean; openai: boolean };
  signupBonus: number;
  overdraft: number;
  usdThb: number;
  textPrices: { model: string; in: number; out: number; cached: number }[];
  imagePrices: { model: string; usd: number }[];
  /** which model each AI stage uses (default pro tier, plus per-tier breakdown) and what takes over when it fails */
  stages: { stage: string; model: string; balanced?: string; pro?: string; fallback?: { balanced: string[]; pro: string[] } }[];
  /** when the second look at a plan runs */
  reviewByTier?: Record<"balanced" | "pro", "auto" | "always">;
  /** Pro-mode clips longer than this many seconds are read by the cheaper model; 0 = off */
  guardrailSec?: number;
  pricing?: AdminPricing;
  plans: PlanInfo[];
  selfServePlans: boolean;
}

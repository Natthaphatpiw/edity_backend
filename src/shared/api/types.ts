/**
 * API contract between the Edity frontend and edity_backend.
 * The frontend owns this file; the backend keeps a synced copy (npm run sync:shared).
 */
import type { ChunkAnalysis, CompileStats, ConfirmProduct, CreativeBrief, EditScript, OverlayClipInfo, PictureInfo, RevisePatch, UserPreferences, VideoUnderstanding } from "../ai/contracts";
import type { StyleDNA } from "../ai/reference";
import type { TemplateCategory, TemplateSpec } from "../ai/template-spec";
import type { AspectRatio, FilterSettings, MediaAsset, Project, TextStyle } from "../editor/types";
import type { LibraryItem } from "../library/catalog";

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
  /** unique Gamma-style referral code */
  referralCode?: string;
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
  /** video storage, bytes */
  storageBytes: number;
  /** largest single video, bytes */
  maxVideoBytes: number;
  /** max clips kept in video library */
  maxVideos?: number;
  /** max saved StyleDNA profiles (purchased Style Packs do not count against this) */
  styleLimit?: number;
  /** marketplace creator fee percentage */
  creatorFeePct?: number;
  /** Pro AI mode discount percentage */
  proAiDiscountPct?: number;
  /** Client Draft Review links allowed per month (-1 = unlimited) */
  reviewLinksPerMonth?: number;
  /** AI script + compliance checks per month (-1 = unlimited) */
  scriptsPerMonth?: number;
  /** editor projects kept in the account (/v1/projects) */
  maxProjects?: number;
}

/** GET /v1/hub/plan */
export interface PlanState {
  plan: PlanId;
  until?: string;
  plans: Record<PlanId, PlanInfo>;
  /** `usedBytes` is everything that counts: the video library, and `projectBytes` of files kept with projects */
  storage: { usedBytes: number; limitBytes: number; videos: number; maxVideos?: number; projectBytes?: number; projects?: number; maxProjects?: number };
  /** when the next monthly credits arrive (paid plans) */
  nextCreditsAt?: string;
  /** this server lets an account switch plans without paying (test mode); otherwise use PromptPay checkout */
  selfServe: boolean;
  /** active Pro-mode AI discount percentage (10%) */
  proDiscountPct?: number;
  /** live marketplace fee savings math based on recent orders */
  feeMath?: {
    monthlyOrderVolume: number;
    proSavingsThb: number;
    creatorFeePct: number;
    proFeePct: number;
  };
}

/* ---------------- credits ---------------- */
/** typical credit counts for one quality tier */
export interface TierTypicalCredits {
  clip: number;
  clipWithReference: number;
  revise: number;
  template: number;
}

/**
 * One queued AI stage of the signed-in user (GET /v1/ai/jobs). An edit is several of them with the same
 * `runId`; `step` says which part of that edit each one is, so an app that was closed finds its place again.
 */
export interface AIJob {
  id: string;
  /** a stage name ("plan", "revise"…), "upload" (the hand-off of a clip), "image" or "hooks" */
  kind: string;
  status: "queued" | "running" | "done" | "failed";
  runId?: string;
  step?: string;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
  /** the result is kept until then */
  expiresAt: string;
  /** where the finished result is: GET this path, as often as needed, at no cost */
  resultPath?: string;
  /** whole credits taken for it; 0 while it runs and when it failed */
  credits: number;
  /** nothing was taken from the account (trial account, free preview) */
  free: boolean;
  error?: string;
  errorStatus?: number;
}
export interface AIJobList {
  /** newest first */
  jobs: AIJob[];
  /** days a result is kept */
  keepDays: number;
  /** pass as `before` for the next page; missing on the last one */
  nextBefore?: string;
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
  /** "clip" | "revise" | "image" | "template" | "style" | "match" | "script" | "hooks" | "lemon8" | "writing" | "grant" | "other" */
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
  /** set when unlocked via AI Style Pack marketplace (exempt from Free 1-style limit) */
  packId?: string;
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
  /** Pro Pass usage count (royalty metric for template creators) */
  proUses?: number;
  /** credit cost for Free users to unlock a paid template without Pro */
  creditPrice?: number;
  createdAt: string;
  /** the Edity team took it down: its author, and whoever opened it with credits before, still get it */
  removedAt?: string;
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
  /** customizable Live Media Kit settings */
  mediaKit?: MediaKitConfig;
  /** Edity Score 0-100, sent once there are SCORE_MIN_ORDERS finished orders and a rating */
  score?: number;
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
  /** 0-100 from finished orders on Edity; missing until there are enough of them (SCORE_MIN_ORDERS) */
  score?: number;
  /** the creator paid to be shown first; always labelled */
  boosted?: boolean;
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

/** GET /v1/hub/handle?value=: may this link name be used? */
export interface HandleCheck {
  ok: boolean;
  /** why not, in words to show beside the field */
  message?: string;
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
  /** campaigns that asked this creator to join and are waiting for an answer */
  invitesNew: number;
  /** brands that wrote through the media kit and have not been answered */
  inquiriesNew: number;
  /** posted work that is 15 days or more past its date and still not paid */
  overduePayments: number;
}

/* ---------------- Creator Hub: video library ---------------- */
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
  /** upload: sent from the device · edity: saved from the Edity editor / AI Studio */
  source: "upload" | "edity";
  /** the Edity project behind the clip (only in GET /v1/hub/videos/:id; lists carry `hasProject`) */
  projectJson?: Record<string, unknown>;
  hasProject?: boolean;
  aspectRatio?: string;
  parentVideoId?: string;
  variantLabel?: string;
  createdAt: string;
}

/** POST /v1/hub/videos */
export interface SavedVideo {
  video: CreatorVideo;
  /** Legacy servers may keep a video only. New servers reject snapshots over 3,500,000 UTF-8 bytes with 413. */
  projectSaved?: false;
}

/* ---------------- Creator Hub: CRM, Scripts, Tax & Planner ---------------- */
export const CRM_STAGES = {
  lead: "ทักมา/สนใจ",
  quoted: "ส่งเรตการ์ด",
  waiting_sample: "รอสินค้าตัวอย่าง",
  producing: "กำลังถ่าย/ตัด",
  draft_sent: "ส่งร่างแล้ว",
  waiting_pay: "รอโอนเงิน",
  done: "จบงาน",
} as const;
export type CrmStage = keyof typeof CRM_STAGES;

export interface ScriptComplianceFlag {
  phrase: string;
  risk: "high" | "medium";
  reason: string;
  safeAlternative: string;
}

export interface ScriptHook {
  label: string;
  angle: string;
  text: string;
  visualTip: string;
}

export interface ScriptLine {
  timeRange: string;
  section: string;
  spoken: string;
  visual: string;
  onScreenText?: string;
}

export interface ScriptData {
  product: string;
  goal: string;
  hooks: ScriptHook[];
  lines: ScriptLine[];
  directorTips: string[];
  compliance: ScriptComplianceFlag[];
  safeScore: number;
  generatedAt: string;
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
  /** Deal CRM stage for brand jobs */
  crmStage?: CrmStage;
  /** AI-generated script + hooks + compliance checks (used by Teleprompter & Studio) */
  scriptData?: ScriptData;
  /** TikTok Shop affiliate GMV / sales generated, baht */
  gmv?: number;
  /** withholding tax the client takes off this payment, percent; missing = not set (counted as 0) */
  whtPct?: number;
  /** uploaded 50 ทวิ (ทวิ 50) tax document URL */
  taxDocUrl?: string;
  /** Thai tax year (e.g. 2569 / 2026) */
  taxYear?: number;
  /** invoice / quotation reference number */
  invoiceNo?: string;
  /** when the clip went live (used for 15d/30d overdue payment alerts) */
  postedAt?: string;
  /** when the client's money came in */
  paidAt?: string;
  clientContact?: string;
  clientTaxId?: string;
  clientAddress?: string;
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
  /** more orders than these: go on with GET /v1/hub/planner/orders?cursor= (Paged<PlannerOrder>) */
  ordersPage?: PageInfo;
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
  plan?: EmployerPlanId;
  planUntil?: string;
  taxId?: string;
  taxAddress?: string;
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
  /** the Edity team took it down, whatever `status` says: only its owner still gets it (REMOVED_NOTES) */
  removedAt?: string;
}

export interface ServiceCard extends Service {
  creator: Pick<CreatorProfile, "id" | "handle" | "name" | "level" | "verified" | "platforms" | "responseHours" | "demo" | "avatar">;
  startingPrice: number;
  /** the creator paid to be shown first; always labelled */
  boosted?: boolean;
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
  /** the Edity team took it down: only whoever wrote it still gets it, and it counts in no average */
  removedAt?: string;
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
  /** pictures of the post, up to JOB_IMAGES_MAX, in the order the poster put them (POST /v1/uploads kind "image") */
  images: string[];
  /** who is hiring, for the head of the post */
  employer?: Pick<EmployerPublic, "id" | "name" | "logo" | "kind" | "verified">;
  /** the signed-in creator already sent an offer */
  applied?: boolean;
  dealType: DealType;
  /** a clip showing the kind of work wanted */
  referenceUrl?: string;
  creatorsWanted: number;
  /** how the brand will reuse the clip, e.g. "ยิงแอด 30 วัน"; empty = organic post only */
  usageRights: string;
  /** the brand sends the product to the creator */
  sendsProduct: boolean;
  goal?: CampaignGoal;
  smartBrief?: Record<string, unknown>;
  evergreen?: boolean;
  threeHooks?: boolean;
  sparkAdsDays?: number;
  editableHandoff?: boolean;
  agreementText?: string;
  /** paid to be shown first (7 days); always labelled */
  featured?: boolean;
  featuredUntil?: string;
  /** set when the post recruits for a campaign: everyone who applies joins its tracker */
  campaignId?: string;
  /** the campaign runs on a prepaid pack: every creator gets this much, and an offer cannot change it (GET /jobs/:id) */
  fixedPrice?: number;
  /** the Edity team took it down, whatever `status` says: only its owner still gets it, and nobody can be hired from it */
  removedAt?: string;
}

/** pictures one job post may carry */
export const JOB_IMAGES_MAX = 4;

/** POST /v1/ai-tools/job-from-text: an old post read into the fields of a job. What the text does not say is missing */
export interface JobTextDraft {
  title: string;
  body: string;
  category?: MarketCategory;
  platforms: Platform[];
  deliverables: string[];
  budgetMin?: number;
  budgetMax?: number;
  creatorsWanted?: number;
  followerMin?: number;
  /** YYYY-MM-DD */
  due?: string;
  dealType?: DealType;
  sendsProduct?: boolean;
}

export interface Proposal {
  id: string;
  jobId: string;
  creatorId: string;
  creator?: Pick<CreatorProfile, "id" | "handle" | "name" | "avatar" | "tagline" | "level" | "verified" | "platforms" | "rating" | "reviewCount" | "completedOrders">;
  /** may be empty: the creator's profile goes along with every offer */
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

export type OrderAction =
  | "pay"
  | "submit_draft"
  | "request_revision"
  | "approve_draft"
  | "submit_post"
  | "confirm_post"
  | "cancel"
  | "dispute"
  | "set_tracking"
  | "confirm_received"
  | "submit_spark_code"
  | "handoff_project"
  | "accept_terms";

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
  /** the Edity team took it down: the other side does not get it any more, only whoever wrote it */
  removedAt?: string;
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
  /** `removedAt`: the Edity team took it down, and only the buyer who wrote it still gets it */
  review?: { rating: number; text: string; at: string; removedAt?: string };
  /** contact details unlock once the order is paid (like Fastwork) */
  contactUnlocked: boolean;
  /** the creator brought this client to Edity (FEES.byocPct instead of the normal fees) */
  isByoc?: boolean;
  /** the buyer also gets the editable Edity project (+FEES.editableHandoffThb) */
  editableHandoff?: boolean;
  /** the project itself; only in GET /orders/:id, and for the buyer only once the draft is approved */
  editableProject?: Record<string, unknown>;
  /** a project is attached (also while the buyer cannot open it yet) */
  hasProject?: boolean;
  /** how long the brand may run the clip as an ad, days; 0 = no ad rights */
  sparkAdsDays?: number;
  /** TikTok Spark Ads authorization code submitted by creator */
  sparkCode?: string;
  /** linked Client Draft Review Portal token */
  reviewToken?: string;
  /** product shipment tracking number & carrier */
  trackingNo?: string;
  carrier?: string;
  productReceivedAt?: string;
  /** the buyer sends a product first: the deadline starts when the creator has it */
  sendsProduct?: boolean;
  /** when the first draft is due; set once the clock has started */
  dueAt?: string;
  /** the one-page agreement both sides accept before work starts */
  termsText?: string;
  buyerAgreedAt?: string;
  creatorAgreedAt?: string;
  /** the payment that holds this order's money; missing on sample orders */
  paymentId?: string;
  /** false = an ad-only clip: approving the draft finishes the work, no post link needed */
  needsPost?: boolean;
  /** number of the tax invoice Edity's accounts issued for it, once there is one */
  taxInvoiceNo?: string;
  campaignId?: string;
  /** one side blocked the other: `messages` is empty and nobody can write; the work itself goes on */
  chatClosed?: boolean;
  /** the block is the viewer's own: DELETE /v1/safety/blocks/:id opens the chat again */
  blockId?: string;
  /** not paid yet, and the service or job post it came from was taken down by the Edity team: it can only be cancelled */
  sourceRemoved?: boolean;
  createdAt: string;
}

export const FEES = {
  buyerPct: 5,
  buyerProPct: 2.5,
  creatorPct: 10,
  creatorProPct: 5,
  byocPct: 2,
  autoApproveHours: 72,
  editableHandoffThb: 300,
  /** the creator's part of editableHandoffThb */
  editableHandoffCreatorThb: 200,
  /** part of the month's Pro income shared by authors of paid templates */
  royaltyPct: 15,
  stylePackPct: 25,
} as const;

/** what the buyer pays in all */
export const orderTotal = (o: Pick<Order, "price" | "buyerFee" | "editableHandoff">) => o.price + o.buyerFee + (o.editableHandoff ? FEES.editableHandoffThb : 0);
/** what the creator receives in all */
export const orderNet = (o: Pick<Order, "price" | "creatorFee" | "editableHandoff">) => o.price - o.creatorFee + (o.editableHandoff ? FEES.editableHandoffCreatorThb : 0);

/** ad rights a brand can ask for, days */
export const AD_RIGHTS_DAYS = [0, 30, 90, 365] as const;
/** finished orders before a creator gets a score */
export const SCORE_MIN_ORDERS = 3;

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

/**
 * Where a list goes on. Ask for the next page with `?cursor=<nextCursor>` and the same filters,
 * sort and `limit`. A list asked for without `limit` answers with as many rows as it always did.
 */
export interface PageInfo {
  /** null when there is nothing after this page */
  nextCursor: string | null;
  /** how many there are in all, on every page */
  total: number;
}

export interface Paged<T> extends PageInfo {
  items: T[];
}

/**
 * GET /v1/market/orders. `side=buyer|creator` keeps the orders this person pays for or works on;
 * `state` is waiting, moving or done as in `counts`, open (not completed, cancelled or refunded),
 * finished (completed or refunded) or drafting (a draft is expected). `sort=turn` puts what waits for this person first and what is over last, `sort=activity`
 * the latest message or step first with what is over last, anything else the newest order first.
 * `chats=1` is for a list of conversations: an order whose chat a block closed is left out of the
 * rows and of `counts`, except paid work that still goes on, which comes after everything else.
 * With `limit`, an order carries its newest 30 messages only.
 */
export interface OrdersPage extends Paged<Order> {
  counts: OrderCounts;
}

/** this person's orders, whatever `state` was asked for; the first three follow `side`, the last two do not */
export interface OrderCounts {
  /** the next step is theirs */
  waiting: number;
  /** running, and the next step is the other side's or Edity's */
  moving: number;
  /** completed, cancelled or refunded, with nothing left to hand over */
  done: number;
  buying: number;
  selling: number;
}

/* ---------------- report and block (/v1/safety/*) ---------------- */

/** what can be reported; a message also needs the order its chat belongs to */
export const REPORT_TARGETS = {
  user: "ผู้ใช้",
  message: "ข้อความในแชต",
  job: "ประกาศงาน",
  service: "บริการ",
  review: "รีวิว",
  template: "เทมเพลต",
  style_pack: "Style Pack",
} as const;
export type ReportTarget = keyof typeof REPORT_TARGETS;

export const REPORT_REASONS = {
  scam: "หลอกลวง หรือชวนโอนเงินนอก Edity",
  harassment: "คุกคาม ดูหมิ่น หรือข่มขู่",
  sexual: "เนื้อหาทางเพศ",
  danger: "รุนแรง อันตราย หรือผิดกฎหมาย",
  fake: "แอบอ้าง หรือให้ข้อมูลเท็จ",
  copyright: "ใช้ผลงานคนอื่นโดยไม่ได้รับอนุญาต",
  spam: "สแปม หรือโพสต์ซ้ำ ๆ",
  other: "เรื่องอื่น",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export const REPORT_OUTCOMES = {
  action_taken: "ผิดกฎ จัดการแล้ว",
  no_action: "ไม่พบว่าผิดกฎ",
} as const;
export type ReportOutcome = keyof typeof REPORT_OUTCOMES;

/** what the Edity team can take down: everything that can be reported, but a person */
export type RemovableTarget = Exclude<ReportTarget, "user">;

/** what the owner reads beside something the Edity team took down. Nobody else gets it any more */
export const REMOVED_NOTES = {
  message: "ทีม Edity นำข้อความนี้ออกแล้ว มีแค่คุณที่ยังเห็น",
  job: "ทีม Edity นำประกาศนี้ออกแล้ว มีแค่คุณที่ยังเห็น และจ้างจากประกาศนี้ไม่ได้ งานที่จ่ายเงินแล้วทำต่อได้ตามเดิม",
  service: "ทีม Edity นำบริการนี้ออกแล้ว มีแค่คุณที่ยังเห็น แก้ไขหรือเปิดขายไม่ได้ งานที่จ่ายเงินแล้วทำต่อได้ตามเดิม",
  review: "ทีม Edity นำรีวิวนี้ออกแล้ว มีแค่คุณที่ยังเห็น",
  template: "ทีม Edity นำเทมเพลตนี้ออกแล้ว มีแค่คุณที่ยังเห็น แก้ไขหรือเผยแพร่ไม่ได้",
  style_pack: "ทีม Edity นำ Style Pack นี้ออกแล้ว มีแค่คุณที่ยังเห็น แก้ไขหรือเปิดขายไม่ได้ คนที่มีอยู่แล้วใช้ต่อได้",
} as const;

/** GET /v1/me/notices (Paged<Notice>): what the Edity team did to something this person posted, newest first. POST /v1/me/notices/:id/read takes one away */
export interface Notice {
  id: string;
  at: string;
  /** takedown: taken down. restore: put back after the owner had read that it was taken down */
  kind: "takedown" | "restore";
  target: RemovableTarget;
  /** what it was called */
  title: string;
  reason?: ReportReason;
  /** where its owner finds it in the web app */
  path?: string;
}

/** Order.sourceRemoved, by what the order was made from: what both sides read instead of "pay" or "wait for the money" */
export const SOURCE_REMOVED = {
  service: "ไปต่อไม่ได้เพราะทีม Edity นำบริการนี้ออกแล้ว ยกเลิกออเดอร์นี้ได้",
  job: "ไปต่อไม่ได้เพราะทีม Edity นำประกาศงานนี้ออกแล้ว ยกเลิกออเดอร์นี้ได้",
} as const;

/** the longest note with a report, and with an admin's decision */
export const REPORT_NOTE_MAX = 1000;

/** POST /v1/safety/reports. Reporting the same thing again while the first report is open updates it */
export interface ReportRequest {
  target: ReportTarget;
  /** user: the id of a creator profile or an account (Order.creatorId, Order.buyerId, JobPost.ownerId). message: OrderMessage.id */
  id: string;
  /** with target "message" */
  orderId?: string;
  reason: ReportReason;
  note?: string;
  /** also block the person behind it */
  block?: boolean;
}

export interface ReportAnswer {
  ok: true;
  /** the person behind it is blocked now; false when that was not asked for, or there is no account to block (sample profiles) */
  blocked: boolean;
}

/** GET /v1/safety/blocks, newest first */
export interface BlockedPerson {
  /** of the block, for DELETE /v1/safety/blocks/:id */
  id: string;
  name: string;
  avatar?: string;
  /** their creator profile's handle, when it is public */
  handle?: string;
  at: string;
}

/** GET /v1/admin/reports?status=open|resolved&limit=&offset= */
export interface AdminReport {
  id: string;
  at: string;
  target: ReportTarget;
  reason: ReportReason;
  note: string;
  /** what was reported, kept as it was at that moment */
  content: { title: string; text: string; images?: string[] };
  /** where it is in the web app, when it has a page */
  path?: string;
  /** the order whose chat it came from */
  orderId?: string;
  reporter: { id: string; name: string; email: string } | null;
  /** the account behind it; null for a sample profile */
  reported: { id: string; name: string; email: string; status: UserStatus } | null;
  /** every report about that account so far, this one included */
  aboutCount: number;
  status: "open" | "resolved";
  outcome?: ReportOutcome;
  resolveNote?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  /** the thing itself as it is now: not taken down, taken down by an admin, or deleted by its owner. Missing for a person */
  state?: "shown" | "removed" | "gone";
  removedAt?: string;
}

/** GET /v1/admin/reports/:id/chat: what was said around a reported message, oldest first. Every look is logged */
export interface AdminReportChat {
  orderId: string;
  title: string;
  buyerName: string;
  creatorName: string;
  /** the reported one */
  messageId: string;
  messages: OrderMessage[];
  /** how many more there are before and after these */
  earlier: number;
  later: number;
}

export interface AdminReports {
  items: AdminReport[];
  /** how many there are with this status */
  total: number;
  /** open reports in all, whatever the filter */
  open: number;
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
  /** Edity's part of marketplace work: order fees, style pack commission, promoted posts */
  marketThb: number;
  /** buyers' money Edity is holding for work that is not finished (not income) */
  heldThb: number;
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
  /** "credits" | "status" | "plan" | "payment" | "payout" | "dispute" | "royalty" | "order" (an admin opened an order to settle it) | "report" | "takedown" | "restore" | "report_chat" (an admin read the chat around a reported message) */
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
  kind: "credits" | "plan" | "market";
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


/* ---------------- PromptPay Checkout & Referrals ---------------- */
export const PAYMENT_KINDS = {
  credits: "เติมเครดิต",
  pro_plan: "แพ็กเกจ Pro",
  employer_pro: "Employer Pro",
  agency_plan: "Agency",
  ugc_pack: "แพ็กคลิป UGC",
  style_pack: "Style Pack",
  order: "ค่าจ้างงาน",
  campaign: "ค่าจ้างทั้งแคมเปญ",
  job_featured: "ดันประกาศงาน",
  profile_boost: "ดันโปรไฟล์",
} as const;
export type PaymentKind = keyof typeof PAYMENT_KINDS;

/**
 * How this server takes money (GET /v1/payments/catalog):
 *   auto    a slip is checked against the bank by the slip service, then applied at once
 *   manual  an admin checks the slip; the item is applied when they confirm
 *   test    nothing is charged (a developer's machine only, never on the live server)
 *   closed  no account to pay into is set up: checkout says so instead of showing a QR
 */
export type PaymentMode = "auto" | "manual" | "test" | "closed";
export type PaymentStatus = "pending" | "review" | "paid" | "rejected" | "expired" | "cancelled";

export interface PaymentOrder {
  id: string;
  kind: PaymentKind;
  itemId: string;
  label: string;
  amountThb: number;
  creditsGrant: number;
  status: PaymentStatus;
  provider: "promptpay_slip" | "manual" | "simulated";
  mode: PaymentMode;
  /** PromptPay QR text; empty when there is nothing to scan (test, closed, already paid) */
  qrPayload: string;
  /** the name the bank app should show before the buyer confirms */
  accountName: string;
  createdAt: string;
  /** the QR should not be paid after this */
  expiresAt?: string;
  paidAt?: string;
  /** why a slip was turned down */
  note?: string;
}

/** GET /v1/payments/catalog */
export interface PaymentCatalog {
  mode: PaymentMode;
  accountName: string;
  creditPacks: CreditPack[];
  proPlan: PlanInfo;
  employerPlans: EmployerPlanInfo[];
  ugcPacks: UgcPackDef[];
  addons: { kind: "job_featured" | "profile_boost"; name: string; priceThb: number; days: number }[];
  /** set only when the company behind Edity can issue a Thai tax invoice */
  taxInvoice: boolean;
}

/** money Edity owes someone: a finished order, a style pack sale or a template royalty */
export interface Payout {
  id: string;
  source: "order" | "style_pack" | "royalty";
  ref: string;
  label: string;
  grossThb: number;
  feeThb: number;
  netThb: number;
  /** withheld tax, filled in when it is paid */
  whtThb: number;
  status: "pending" | "paid" | "void";
  createdAt: string;
  paidAt?: string;
  transferRef?: string;
}

/** GET /v1/admin/money */
export interface AdminMoney {
  mode: PaymentMode;
  /** slips waiting for an admin, oldest first */
  review: AdminPayment[];
  /** newest payments of every status */
  recent: AdminPayment[];
  /** opened in the last 14 days and never answered with a slip: the money may still have come in */
  unpaid: AdminPayment[];
  payouts: AdminPayout[];
  disputes: AdminDispute[];
  /** where each list goes on: GET /v1/admin/money/list/<name>?cursor= */
  pages: Record<AdminMoneyList, PageInfo>;
  totals: { reviewThb: number; payoutsThb: number; heldThb: number };
}
export type AdminMoneyList = "review" | "recent" | "unpaid" | "payouts" | "disputes";
export interface AdminDispute {
  id: string;
  title: string;
  buyerName: string;
  creatorName: string;
  amountThb: number;
  note: string;
  at: string;
  paymentId?: string;
}
export interface AdminPayment extends PaymentOrder {
  user: { id: string; name: string; email: string } | null;
  /** opens the slip for a few hours */
  slipUrl?: string;
  slipRef?: string;
  slipAt?: string;
  /** baht that has to go back to the buyer (called off, or a lost dispute) */
  refundThb: number;
  refundedThb: number;
}
/** GET /v1/admin/money/orders/:id: one order as both sides see it (read-only) */
export interface AdminOrder {
  order: Order;
  payable: number;
  creatorNet: number;
  creator?: CreatorProfile;
  /** what was pinned on the draft in its review room */
  comments: { timeSec: number; text: string; by: string; round: number; resolved: boolean; at: string }[];
}
/** GET /v1/admin/money/royalties: one finished month of paid templates used by Pro members */
export interface AdminRoyalties {
  month: string;
  /** what Pro brought in that month, baht */
  proThb: number;
  /** the share to hand out if the admin does not type another amount */
  suggestedThb: number;
  exports: number;
  /** `share` (0 to 1): every Pro member counts the same, split between the templates they used */
  authors: { userId: string; name: string; exports: number; share: number; /** what they were given, once the month was shared out */ thb?: number }[];
  /** set once the month was shared out */
  sharedThb?: number;
}

export interface AdminPayout extends Payout {
  user: { id: string; name: string; email: string } | null;
  account: CreatorTaxInfo | null;
}

export interface ReferralSummary {
  code: string;
  link: string;
  bonusCredits: number;
  maxReferrals: number;
  rewardedCount: number;
  pendingCount: number;
  totalCreditsEarned: number;
}

/* ---------------- Client Draft Review Portal (Frame.io x Edity AI) ---------------- */
export type ReviewAccessMode = "public" | "password" | "emails";

export const REVIEW_TAGS = {
  caption: "แก้ข้อความ/ซับ",
  pace: "ตัดให้ไวขึ้น",
  music: "ลดเสียงเพลง",
  fda: "แก้คำเสี่ยง อย.",
  visual: "ปรับภาพ/สินค้า",
  hook: "ปรับ Hook เปิด",
} as const;
export type ReviewTag = keyof typeof REVIEW_TAGS;

/** a link as its owner sees it */
export interface ReviewLink {
  id: string;
  token: string;
  videoId?: string;
  title: string;
  accessMode: ReviewAccessMode;
  allowedEmails: string[];
  expiresAt?: string;
  /** the order this draft was sent for */
  orderId?: string;
  /** 1 for the first draft, +1 each time a new version replaces it */
  round: number;
  approvedAt?: string;
  approvedBy?: string;
  changesRequestedAt?: string;
  /** viewers may download the clean file */
  released: boolean;
  /** viewers get a copy with the watermark burned in, never the real file */
  watermarked: boolean;
  hideBranding: boolean;
  createdAt: string;
  commentCount?: number;
  openCount?: number;
}

export interface ReviewComment {
  id: string;
  reviewId: string;
  timeSec: number;
  authorName: string;
  /** only the owner of the link sees it */
  authorEmail?: string;
  authorRole: "owner" | "client";
  /** which version of the draft it was written on */
  round: number;
  tag: string;
  text: string;
  resolved: boolean;
  createdAt: string;
}

/** GET /v1/reviews/:token. When `locked` is set nothing else about the draft is in the answer. */
export interface ReviewRoomData {
  locked?: "password" | "signin" | "forbidden" | "expired";
  ownerName: string;
  ownerHandle?: string;
  review?: ReviewLink;
  comments: ReviewComment[];
  /** owner: made the link · buyer: hired them for the linked order · guest: anyone else */
  role: "owner" | "buyer" | "guest";
  /** what the player loads: the watermarked copy for viewers, the real clip for the owner */
  streamUrl?: string;
  /** the clean file; only for the owner, or once it is released */
  downloadUrl?: string;
  order?: { id: string; title: string; status: OrderStatus; revisionsLeft: number };
}

/* ---------------- Live Media Kit + Brand-View Radar ---------------- */
export interface MediaKitConfig {
  theme: "clean" | "editorial" | "contrast" | "warm";
  accent: string;
  layout: "grid" | "spotlight";
  headline: string;
  showRateCard: boolean;
  showStats: boolean;
  showInquiry: boolean;
  featuredIds: string[];
}

export interface PublicMediaKit {
  creator: CreatorCard & Pick<CreatorProfile, "bio" | "portfolio" | "mediaKit" | "onTimePct">;
  services: ServiceCard[];
  /** average views, and what it was worked out from; 0 = not shown */
  avgViewsComputed: number;
  avgViewsFrom: "posts" | "platforms" | "none";
  postsCounted: number;
  totalFollowers: number;
  topClips: PortfolioItem[];
  hideBranding: boolean;
}

export interface MediaInquiry {
  id: string;
  creatorId: string;
  brandName: string;
  contact: string;
  budget: number;
  message: string;
  status: "new" | "replied" | "converted";
  plannerItemId?: string;
  createdAt: string;
}

export interface BrandViewRadar {
  isPro: boolean;
  views7d: number;
  views30d: number;
  rateCardClicks30d: number;
  clipClicks30d: number;
  inquiries30d: number;
  recentEvents?: { id: string; at: string; action: string; company: string; category: string; targetId?: string }[];
  topTargets?: { targetId: string; label: string; clicks: number }[];
  /** what waits for an answer first; the first page of GET /v1/mediakit/hub/inquiries */
  inquiries: MediaInquiry[];
  inquiriesPage: PageInfo;
  /** how many wait for an answer */
  inquiriesNew: number;
}

/* ---------------- Thai Creator Finance & Tax Suite ---------------- */
export interface CreatorTaxInfo {
  fullName: string;
  taxId: string;
  address: string;
  promptPayId: string;
  bankName: string;
  bankAccount: string;
}

export interface FinanceSummary {
  year: number;
  /** years that have at least one item, newest first */
  years: number[];
  isPro: boolean;
  grossThb: number;
  whtThb: number;
  netThb: number;
  pendingThb: number;
  paidCount: number;
  pendingCount: number;
  /** the year's items that carry money, newest first */
  items: PlannerItem[];
  /** posted 15-29 days ago and still not paid */
  overdue15: PlannerItem[];
  /** 30 days or more */
  overdue30: PlannerItem[];
  /** Pro only (empty on the free plan) */
  byMonth: { month: string; gross: number; wht: number; net: number }[];
  byBrand: { brand: string; deals: number; total: number; paid: number; waiting: number; lastAt: string; avgPayDays?: number }[];
  taxInfo: CreatorTaxInfo;
  /** what Edity owes now and what it paid in `year`, newest first; the first page of GET /v1/hub/finance/payouts?year= */
  payouts: Payout[];
  payoutsPage: PageInfo;
  /** what Edity paid into the account in `year`, after tax */
  fromEdityThb: number;
}

/* ---------------- B2B Employer Plans, Campaigns & UGC Packs ---------------- */
export type EmployerPlanId = "free" | "pro" | "agency";

export interface EmployerPlanInfo {
  id: EmployerPlanId;
  name: string;
  priceThb: number;
  buyerFeePct: number;
  aiMatchesPerMonth: number;
  maxCreatorsPerCampaign: number;
  features: string[];
}

export const CAMPAIGN_GOALS = {
  organic: "รีวิวลงช่องครีเอเตอร์",
  ugc_ads: "คลิปไว้ยิงแอด",
  affiliate: "ปักตะกร้า แบ่งค่าคอม",
  barter: "ส่งสินค้าแลกรีวิว",
} as const;
export type CampaignGoal = keyof typeof CAMPAIGN_GOALS;

export const CAMPAIGN_MEMBER_STATUS = {
  invited: "รอตอบรับ",
  declined: "ไม่สะดวกรับ",
  applied: "พร้อมรับงาน",
  selected: "จ้างแล้ว",
  shipped: "ส่งสินค้าแล้ว",
  draft_submitted: "รอตรวจร่าง",
  approved: "อนุมัติแล้ว",
  posted: "โพสต์แล้ว",
  completed: "ปิดงาน",
} as const;
export type CampaignMemberStatus = keyof typeof CAMPAIGN_MEMBER_STATUS;

export interface Campaign {
  id: string;
  employerUserId: string;
  title: string;
  goal: CampaignGoal;
  productName: string;
  category: MarketCategory;
  platforms: Platform[];
  brief: Record<string, unknown>;
  budgetPerCreator: number;
  creatorsWanted: number;
  evergreen: boolean;
  threeHooks: boolean;
  sparkAdsDays: number;
  editableHandoff: boolean;
  sendsProduct: boolean;
  agreementText: string;
  status: "open" | "active" | "completed";
  /** which of the employer's brands this is for (agencies run several) */
  brandName: string;
  /** days to the first draft */
  days: number;
  /** the public job post creators apply through */
  jobId?: string;
  /** that post takes applications right now (GET /v1/employer/campaigns/:id only) */
  jobOpen?: boolean;
  /** the Edity team took that post down: nobody new can be invited or hired (GET /v1/employer/campaigns/:id only) */
  jobRemoved?: boolean;
  /** hires are paid from this prepaid pack */
  packOrderId?: string;
  memberCount?: number;
  hiredCount?: number;
  createdAt: string;
}

export interface CampaignMember {
  id: string;
  campaignId: string;
  creatorId: string;
  creator?: CreatorCard;
  /** before hiring: the invitation; after: follows the order */
  status: CampaignMemberStatus;
  /** what the creator asked for; missing = the campaign's budget */
  price?: number;
  /** the creator's message when they applied */
  message: string;
  orderId?: string;
  order?: { id: string; status: OrderStatus; price: number; trackingNo: string; carrier: string; sparkCode: string; reviewToken?: string; postUrl: string; dueAt?: string; /** not paid yet and cannot be: one side blocked the other, or the post was taken down (Order.chatClosed, Order.sourceRemoved) */ stuck?: boolean };
  note: string;
  createdAt: string;
  updatedAt: string;
}

/** GET /v1/hub/invites: a campaign that wants this creator */
export interface CampaignInvite {
  id: string;
  status: CampaignMemberStatus;
  note: string;
  createdAt: string;
  orderId?: string;
  /** what this creator asked for when they said yes */
  price?: number;
  /** paid from a pack: the price is set and cannot be negotiated */
  fixedPrice: boolean;
  campaign: Pick<
    Campaign,
    "id" | "title" | "goal" | "productName" | "category" | "platforms" | "budgetPerCreator" | "threeHooks" | "evergreen" | "sparkAdsDays" | "editableHandoff" | "sendsProduct" | "agreementText" | "brandName" | "days" | "brief"
  > & {
    /** the brief in plain lines */
    details: string;
  };
}

/** a deal a creator made outside Edity and wants to close here (BYOC); the client opens /deal/<token> */
export interface DealInvite {
  id: string;
  token: string;
  title: string;
  clientName: string;
  price: number;
  days: number;
  revisions: number;
  deliverables: string[];
  note: string;
  sparkAdsDays: number;
  editableHandoff: boolean;
  sendsProduct: boolean;
  termsText: string;
  status: "open" | "accepted" | "cancelled";
  orderId?: string;
  expiresAt: string;
  createdAt: string;
  creator?: CreatorCard;
}

export type UgcPackId = "starter5" | "growth10";

export interface UgcPackDef {
  id: UgcPackId;
  name: string;
  clips: number;
  priceThb: number;
  perClipThb: number;
  /** what the creator is offered per clip */
  creatorThb: number;
  adDays: number;
  editableHandoff: boolean;
  includes: string[];
}

export interface UgcPackOrder {
  id: string;
  employerUserId: string;
  packId: UgcPackId;
  clipsTotal: number;
  clipsUsed: number;
  priceThb: number;
  status: "active" | "completed";
  campaignId?: string;
  createdAt: string;
}

/* ---------------- AI StyleDNA Packs & AI Co-Pilot Results ---------------- */
export interface StylePack {
  id: string;
  authorId: string;
  authorName: string;
  authorHandle: string;
  title: string;
  description: string;
  category: string;
  /** 0 = free, else STYLE_PACK_PRICE */
  price: number;
  /** only for people who have the pack */
  dna?: StyleDNA;
  /** one line about the style, for the feed */
  summary?: string;
  sampleBefore?: string;
  sampleAfter?: string;
  sales: number;
  status: "draft" | "published";
  createdAt: string;
  owned?: boolean;
  /** the Edity team took it down: its author and whoever has it already still get it */
  removedAt?: string;
}

export const STYLE_PACK_PRICE = { min: 99, max: 299 };

/** credits for the two flat-priced helpers of the video library */
export const TOOL_CREDITS = { hooks: 8, lemon8: 5 };

/** one opening the AI picked from the clip's own lines; times are seconds on the finished clip */
export interface HookPick {
  label: string;
  /** why this moment stops the scroll */
  reason: string;
  from: number;
  to: number;
  /** words for the first seconds, on screen */
  headline: string;
}
/** POST /v1/ai-tools/hooks */
export interface HookPicks {
  picks: HookPick[];
}
/** POST /v1/ai-tools/lemon8: words for the 3:4 version */
export interface Lemon8Copy {
  coverTitle: string;
  caption: string;
  tags: string[];
}

export interface SmartBriefDraft {
  title: string;
  body: string;
  deliverables: string[];
  recommendedBudgetMin: number;
  recommendedBudgetMax: number;
  complianceWarnings: string[];
  hookSuggestions: string[];
  agreementText: string;
}

/* ------------------------------------------------------------------ phone apps */

/** GET /v1/app/config?platform=ios&version=1.2.0: what the owner changes without a release */
export interface AppSettings {
  /** "offer" = a newer version is out, "required" = this one no longer works with the server */
  update: "none" | "offer" | "required";
  /** empty until the app is in the store */
  storeUrl: string;
  /** shown as a notice when not empty */
  message: string;
  webOrigin: string;
  /** host of /api/auth */
  authOrigin: string;
  supportUrl: string;
  /** Native OAuth client IDs. Browser availability is advertised by the auth host separately. */
  google: { webClientId?: string; iosClientId?: string; androidClientId?: string };
  features: {
    /** anything can be paid for at all */
    payments: boolean;
    /** what the stores count as digital goods: credits, Pro, paid templates, style packs, boosts. Paying a creator is not */
    digitalSales: boolean;
    apple: boolean;
    push: boolean;
    styles: boolean;
  };
  uploads: UploadStatus;
}
/** GET /v1/uploads/status */
export interface UploadStatus {
  ready: boolean;
  maxBytes: number;
}

/** GET /v1/app/catalog: words and presets, so new ones reach the apps without a release */
export interface AppCatalog {
  /** also the ETag: send it back as If-None-Match and an unchanged catalog answers 304 */
  version: string;
  /** value → Thai word, by the name of the list */
  labels: Record<string, Record<string, string>>;
  fees: Record<string, number>;
  editor: {
    aspects: Record<AspectRatio, { w: number; h: number; label: string }>;
    animations: Record<string, string>;
    transitions: Record<string, string>;
    motions: Record<string, string>;
    frames: Record<string, string>;
    effects: Record<string, string>;
    /** font key → family name on Google Fonts */
    fonts: Record<string, string>;
    filterPresets: Record<string, AppFilterPreset>;
    textPresets: Record<string, AppTextPreset>;
    /** retired preset id → the one that replaced it */
    legacyPresets: Record<string, string>;
  };
  /** file addresses are absolute here */
  library: { music: LibrarySound[]; sfx: LibrarySound[] };
}
export interface AppFilterPreset {
  label: string;
  desc: string;
  values: Omit<FilterSettings, "preset">;
}
export interface AppTextPreset {
  label: string;
  role: "title" | "caption" | "cta" | "price" | "label";
  desc: string;
  style: TextStyle;
}
export type LibrarySound = Pick<LibraryItem, "id" | "kind" | "label" | "url" | "duration" | "use" | "tags" | "bpm" | "energy">;

/** GET /v1/me/waiting: what needs an answer from this person */
export interface WaitingCounts {
  /** orders to work on as a creator */
  hub: number;
  /** as an employer: the two below together */
  employer: number;
  /** orders to pay, or a draft or post to check */
  employerOrders: number;
  /** offers on open jobs with no answer yet */
  employerOffers: number;
  /** open invites from employers */
  invites: number;
  /** new messages from the media kit */
  inquiries: number;
  /** what the Edity team told them and they have not read: GET /v1/me/notices */
  notices: number;
}

/* ---------------- projects kept in the account (/v1/projects) ---------------- */

/**
 * An editor project as the account keeps it. Its timeline is kept for every project; its own footage
 * only when `keepFiles` is on. One device writes over another only when it had the latest version.
 */
export interface CloudProject {
  /** the project's own id */
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  /** seconds */
  duration: number;
  /** a small picture (data URL) for lists */
  thumb?: string;
  /** goes up by one with every save */
  version: number;
  /** the device that saved it last, e.g. "iPhone" */
  device: string;
  /** the save that made this version: a device that never heard back finds its own save here, and it is no conflict */
  saveId: string;
  keepFiles: boolean;
  /** the user's own files it uses, and how many of them are kept here */
  files: number;
  filesKept: number;
  createdAt: string;
  updatedAt: string;
}

/** GET /v1/projects, newest change first */
export interface CloudProjects extends Paged<CloudProject> {
  /** how many the plan keeps */
  max: number;
}

/** one file of the account, by the id its asset has in the project. The same file serves every project that uses it */
export interface ProjectFile {
  assetId: string;
  name: string;
  contentType: string;
  bytes: number;
  /** opens for 12 to 24 hours, reads by Range */
  url: string;
}

/** GET /v1/projects/:id?have=<version> */
export interface CloudProjectDetail {
  project: CloudProject;
  /** as it was saved: uploads have no `url`, no thumbnail and no AI upload in it. Left out when `have` is the version it is at */
  data?: Project;
  files: ProjectFile[];
}

/** PUT /v1/projects/:id */
export interface SaveProjectRequest {
  /** 0 for one that was never saved here, otherwise the version this device had */
  baseVersion: number;
  data: Project;
  device: string;
  thumb?: string;
  keepFiles?: boolean;
  /** made new for every save: sending the same save again changes nothing */
  saveId: string;
}

/**
 * The answer to a save. 409 with code "conflict" = another device saved a newer version (keep this one as a copy with an id
 * of its own); 404 with code "deleted" = it was deleted on another device; 402 with code "plan" = no room for another project.
 */
export interface SavedProject {
  project: CloudProject;
  /** asset ids whose files are not kept here yet; empty when `keepFiles` is off */
  missing: string[];
}

/**
 * DELETE /v1/projects/:id?version=<the version this device last had, 0 for one that was only here>. 409 with code "conflict"
 * (and `project`) = another device worked on it since: nothing was deleted, and the project goes back in the list.
 */
export interface DeletedProject {
  ok: true;
  /** asset ids the clips in the video library were cut from: these files stay on the device, so a clip still opens as a project */
  inClips: string[];
}

/** POST /v1/projects/files, after the upload (POST /v1/uploads kind "project") */
export interface KeepFileRequest {
  assetId: string;
  /** the address the upload answered with */
  url: string;
  name?: string;
}

/* ---------------- channel statistics (/v1/hub/channel) ---------------- */

/** the numbers of one day; what was not given is missing */
export interface ChannelDay {
  /** YYYY-MM-DD, Thai time */
  day: string;
  followers?: number;
  /** likes of all clips together */
  likes?: number;
  videos?: number;
  /** manual: typed in by the creator. tiktok: read from TikTok with their permission */
  source: "manual" | "tiktok";
}

export interface ChannelClip {
  id: string;
  title: string;
  url: string;
  thumb?: string;
  /** when it was posted */
  postedAt?: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  /** likes, comments and shares of every 100 views; missing without views */
  engagementPct?: number;
  source: "manual" | "tiktok";
}

/** GET /v1/hub/channel: only its owner ever gets it. Nothing in it is used to rank or match creators */
export interface ChannelStats {
  /** none: nothing given yet. manual: the creator types the numbers. tiktok: connected */
  source: "none" | "manual" | "tiktok";
  /** this server has the keys to connect a TikTok account */
  canConnect: boolean;
  /** without the @ */
  handle?: string;
  url?: string;
  /** the newest numbers, whichever day they are from */
  latest?: ChannelDay;
  /** one row for each day that has numbers, oldest first, a year at most */
  days: ChannelDay[];
  /** newest first, 50 at most */
  clips: ChannelClip[];
  /** of the clips above */
  avgViews?: number;
  engagementPct?: number;
  /** when TikTok was last read */
  syncedAt?: string;
  /** TikTok no longer answers for this account: connect it again */
  expired?: boolean;
  /** what the creator profile says about TikTok, to start the form with */
  profile?: { url?: string; followers?: number };
}

/** POST /v1/hub/channel/connect { client: "web" | "app" }: the TikTok page that asks for permission. It comes back to the web app with ?code= and ?state=, and whoever asked sends both to POST /v1/hub/channel/connected */
export interface ChannelConnect {
  url: string;
}

/** PUT /v1/hub/channel: today's numbers, typed in. A missing field keeps what today already has */
export interface ChannelInput {
  /** a profile link or a handle */
  account?: string;
  followers?: number;
  likes?: number;
  videos?: number;
}

/** PUT /v1/hub/channel/clips: adds a clip by its link, or changes the numbers of one that is there */
export interface ChannelClipInput {
  url: string;
  title?: string;
  /** YYYY-MM-DD */
  postedAt?: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

/**
 * POST /v1/uploads {kind | orderId, name, contentType, size}: where one file goes. The file is sent straight to
 * the store, whole (`put`) or in parts (`parts`), never to the API.
 */
export interface UploadTarget {
  /** the file's address once it is there: this goes into the profile, the order, the project */
  url: string;
  /** one request for the whole file, sent as it is with the file as the body */
  put?: UploadPut;
  /** a larger file: PUT each part of it to its own link, then ask POST /v1/uploads/finish */
  parts?: UploadParts;
}
export interface UploadPut {
  url: string;
  headers: Record<string, string>;
}
export interface UploadParts {
  /** names this upload to POST /v1/uploads/finish, for a day */
  ticket: string;
  /** bytes in every part but the last */
  partSize: number;
  left: UploadPart[];
}
/** part `n` is bytes (n - 1) * partSize up to n * partSize of the file */
export interface UploadPart {
  n: number;
  url: string;
}
/**
 * POST /v1/uploads/finish {ticket}: joins the parts. `left` names the ones that are not there, with fresh links;
 * the file is stored once it is empty. Asking first is also how an interrupted upload goes on.
 */
export interface UploadFinish {
  url: string;
  left: UploadPart[];
}

/* POST /v1/edit/*: the steps between the AI stages, run on the server for the apps */

export interface TimeSpan {
  start: number;
  end: number;
}
export interface SpokenLine {
  from: number;
  to: number;
  text: string;
}

/** /understanding */
export interface EditUnderstandingRequest {
  assets: {
    assetId: string;
    assetName: string;
    duration: number;
    /** quiet stretches the app measured */
    signalSilences: TimeSpan[];
    /** one per analysed window; null = that window failed */
    parts: { win: TimeSpan; analysis: ChunkAnalysis | null }[];
  }[];
  /** the products as the user corrected them, `key` unchanged */
  productFixes?: ConfirmProduct[];
}
export interface EditUnderstandingAnswer {
  understanding: VideoUnderstanding;
  products: ConfirmProduct[];
}

/** a picture the user gave Edity to place, with what /v1/ai/pictures read from it */
export interface EditPicture {
  id: string;
  name: string;
  userPrompt?: string;
  info?: PictureInfo;
}
/** an extra clip the user gave Edity to place, with what /v1/ai/overlays read from it */
export interface EditOverlay {
  id: string;
  name: string;
  duration: number;
  userPrompt?: string;
  info?: OverlayClipInfo;
}

/** /check */
export interface EditCheckRequest {
  project: Project;
  script: EditScript;
  understanding: VideoUnderstanding | null;
  brief?: CreativeBrief;
  preferences?: UserPreferences;
  pictures?: EditPicture[];
  overlays?: EditOverlay[];
  tier?: "pro" | "balanced";
}
export interface EditCheckAnswer {
  /** the plan without what the editor cannot run */
  script: EditScript;
  /** what was taken out */
  errors: string[];
  /** everything a reviewer should look at, `errors` included */
  findings: string[];
  /** for the user, when the review is skipped */
  warnings: string[];
  /** whether to send the plan to /v1/ai/review */
  review: boolean;
}

/** /compile */
export interface EditCompileRequest {
  project: Project;
  /** main clips in order, used when the main track is empty */
  assetIds?: string[];
  script: EditScript;
  understanding: VideoUnderstanding | null;
  brief: CreativeBrief;
  style?: StyleDNA | null;
  /** the user's own words, answers they typed included */
  prompt?: string;
  /** `holdCards` of the cut before this one */
  holdCards?: boolean;
  pictures?: EditPicture[];
  overlays?: EditOverlay[];
}
export interface EditCompileAnswer {
  project: Project;
  /** what was really compiled */
  script: EditScript;
  stats: CompileStats;
  errors: string[];
  warnings: string[];
  /** the product name stays up the whole clip: send it with the next cut */
  holdCards: boolean;
}

/** /timeline: what /v1/ai/revise is shown */
export interface EditTimelineAnswer {
  timeline: unknown;
}
/** /apply */
export interface EditApplyRequest {
  project: Project;
  patches: RevisePatch[];
}
export interface EditApplyAnswer {
  project: Project;
  /** 0 = nothing matched */
  applied: number;
  warnings: string[];
}
/** /context: what /v1/ai/refine, assess and plan are told about the project */
export interface EditContextAnswer {
  context: unknown;
}
/** /local: a cut without the AI */
export interface EditLocalAnswer {
  brief: CreativeBrief;
  script: EditScript;
}

/** /template */
export interface EditTemplateAnswer {
  project: Project;
  slots: EmptySlot[];
}
/** an empty place in a template */
export interface EmptySlot {
  clipId: string;
  index: number;
  label: string;
  hint: string;
  duration: number;
}
/** /template/fill */
export interface EditFillRequest {
  project: Project;
  fills: { clipId: string; asset: MediaAsset }[];
}
/** /template/fill and /lemon8 */
export interface EditProjectAnswer {
  project: Project;
}

/** /openings */
export interface EditOpeningsRequest {
  clip: MediaAsset;
  /** the editable project of the clip, for picks that only change the words */
  project?: Project;
  /** `to` ≤ `from`: no line of the clip is moved to the front */
  picks: { headline: string; from: number; to: number; name: string }[];
}
export interface EditProjectsAnswer {
  projects: Project[];
}
/** /takes: openings filmed in one file, each put before the body of a finished clip */
export interface EditTakesRequest {
  take: MediaAsset;
  /** where the takes are in the file; left out = three takes, split at the longest pauses in `silences` */
  ranges?: { from: number; to: number }[];
  silences?: TimeSpan[];
  /** what is said in `take`, for captions */
  lines?: SpokenLine[];
  headlines?: string[];
  body: MediaAsset;
  bodyFrom: number;
  name: string;
}
export interface EditTakesAnswer {
  ranges: { from: number; to: number }[];
  projects: Project[];
}

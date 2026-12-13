/**
 * Creator profiles: what both the account routes and Creator Hub need.
 * A profile starts as a draft (only its owner sees it) and is published from Creator Hub.
 */
import { type Q } from "../db/sql";
import { CREATORS, insert, type CreatorRow } from "../db/tables";
import { id, now } from "./http";
import { PROFILE_MIN, SCORE_MIN_ORDERS, type CreatorCard, type CreatorProfile, type User } from "../shared/api/types";

/** a free handle starting from `base` */
export async function freeHandle(q: Q, base: string, exceptId?: string): Promise<string> {
  const taken = new Set(
    (await q`select handle from creators where handle like ${`${base}%`} ${exceptId ? q`and id <> ${exceptId}` : q``}`).map((r) => r.handle as string),
  );
  let handle = base;
  for (let i = 2; taken.has(handle); i++) handle = `${base}${i}`;
  return handle;
}

/** an empty draft profile for `user`; sets `user.creatorId` (the caller saves it) */
export async function createCreatorFor(q: Q, user: User): Promise<CreatorProfile> {
  const base = user.email.split("@")[0].toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 24) || "creator";
  const cr: CreatorProfile = {
    id: id("cr"),
    userId: user.id,
    handle: await freeHandle(q, base.length >= 3 ? base : `${base}.creator`),
    name: user.name,
    bio: "",
    city: "",
    categories: [],
    platforms: [],
    rating: 0,
    reviewCount: 0,
    completedOrders: 0,
    repeatClients: 0,
    responseHours: 0,
    onTimePct: 100,
    verified: false,
    level: "new",
    portfolio: [],
    joinedAt: now(),
    demo: false,
    status: "draft",
    ...(user.image ? { avatar: user.image } : {}),
    tagline: "",
    styles: [],
    dealTypes: [],
    rateFrom: 0,
    availability: "open",
    audience: {},
  };
  const stored = await insert(q, CREATORS, cr);
  user.creatorId = stored.id;
  return stored;
}

/** what still stops the profile from being published (field names; empty = ready) */
export function missingFor(c: CreatorProfile): string[] {
  const out: string[] = [];
  if (c.name.trim().length < 2) out.push("name");
  if (c.bio.trim().length < PROFILE_MIN.bio) out.push("bio");
  if (c.categories.length < PROFILE_MIN.categories) out.push("categories");
  if (c.platforms.length < PROFILE_MIN.platforms) out.push("platforms");
  return out;
}

/**
 * Edity Score, 0-100, from finished orders on Edity only: what buyers rated (60), drafts sent
 * before their deadline (28) and how many orders were finished (12). Undefined until there are
 * SCORE_MIN_ORDERS finished orders and a rating, so a new profile is "new", never "bad".
 */
export function scoreOf(c: CreatorProfile): number | undefined {
  if (c.completedOrders < SCORE_MIN_ORDERS || c.reviewCount < 1) return undefined;
  const experience = Math.min(1, Math.log1p(c.completedOrders) / Math.log1p(30));
  return Math.round((c.rating / 5) * 60 + (c.onTimePct / 100) * 28 + experience * 12);
}

/** paid to be listed first right now; wherever that moves someone up, the card says so */
export const isBoosted = (c: CreatorRow) => !!c.boostUntil && Date.parse(c.boostUntil) > Date.now();

/** the public profile: never the owner's account id */
export function creatorPublic(c: CreatorRow) {
  const { userId: _u, boostUntil: _b, ...rest } = c;
  const score = scoreOf(c);
  return { ...rest, ...(score !== undefined ? { score } : {}) };
}

export function creatorCard(c: CreatorRow, extra: { serviceCount?: number; saved?: boolean } = {}): CreatorCard {
  return {
    id: c.id,
    handle: c.handle,
    name: c.name,
    ...(c.avatar ? { avatar: c.avatar } : {}),
    tagline: c.tagline,
    bio: c.bio,
    city: c.city,
    categories: c.categories,
    platforms: c.platforms,
    rating: c.rating,
    reviewCount: c.reviewCount,
    completedOrders: c.completedOrders,
    responseHours: c.responseHours,
    verified: c.verified,
    level: c.level,
    styles: c.styles ?? [],
    dealTypes: c.dealTypes ?? [],
    rateFrom: c.rateFrom ?? 0,
    availability: c.availability ?? "open",
    demo: c.demo,
    samples: c.portfolio.map((p) => p.thumb).filter(Boolean).slice(0, 3),
    ...(scoreOf(c) !== undefined ? { score: scoreOf(c) } : {}),
    ...(isBoosted(c) ? { boosted: true } : {}),
    serviceCount: extra.serviceCount ?? 0,
    ...(extra.saved !== undefined ? { saved: extra.saved } : {}),
  };
}

export const totalFollowers = (c: Pick<CreatorProfile, "platforms">) => c.platforms.reduce((s, p) => s + (p.followers || 0), 0);

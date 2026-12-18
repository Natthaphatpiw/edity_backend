/** Employer profiles: one per account, next to (not instead of) a creator profile. */
import { sql, type Q } from "../db/sql";
import { EMPLOYERS, fromRow, type EmployerRow } from "../db/tables";
import { id, now } from "./http";
import type { EmployerProfile, EmployerPublic, User } from "../shared/api/types";

export async function employerOf(q: Q, userId: string, lock = false): Promise<EmployerRow | undefined> {
  const rows = lock ? await q`select * from employers where user_id = ${userId} for update` : await q`select * from employers where user_id = ${userId}`;
  return rows[0] ? fromRow(EMPLOYERS, rows[0]) : undefined;
}

/** the account's employer profile; made from `name` when there is none yet (posting a first job) */
export async function ensureEmployer(q: Q, user: User, name: string): Promise<EmployerRow> {
  const cur = await employerOf(q, user.id, true);
  if (cur) return cur;
  const e: EmployerRow = {
    id: id("emp"),
    userId: user.id,
    name: name || user.name,
    kind: "shop",
    about: "",
    categories: [],
    website: "",
    shopUrl: "",
    city: "",
    verified: false,
    contactName: user.name,
    contactLine: "",
    contactPhone: "",
    createdAt: now(),
  };
  // two first posts at once: the second finds the first one's row
  const rows = await q`insert into employers ${q(rowOf(e))} on conflict (user_id) do nothing returning id`;
  return rows[0] ? e : (await employerOf(q, user.id, true))!;
}

const rowOf = (e: EmployerRow) => ({
  id: e.id,
  user_id: e.userId,
  name: e.name,
  kind: e.kind,
  about: e.about,
  categories: sql.json(e.categories),
  website: e.website,
  shop_url: e.shopUrl,
  city: e.city,
  verified: e.verified,
  contact_name: e.contactName,
  contact_line: e.contactLine,
  contact_phone: e.contactPhone,
  created_at: e.createdAt,
});

async function counts(q: Q, userId: string) {
  const [r] = await q`
    select (select count(*)::int from jobs where owner_id = ${userId} and removed_at is null) as jobs,
           (select count(*)::int from orders where buyer_id = ${userId} and status not in ('awaiting_payment', 'cancelled', 'refunded')) as hires`;
  return { jobsPosted: Number(r?.jobs ?? 0), hires: Number(r?.hires ?? 0) };
}

export async function employerProfile(q: Q, e: EmployerRow): Promise<EmployerProfile> {
  const { userId, ...rest } = e;
  return { ...rest, ...(await counts(q, userId)) };
}

/** what creators see: no contact person, plan or tax details */
export async function employerPublic(q: Q, e: EmployerRow): Promise<EmployerPublic> {
  const { userId, contactName: _n, contactLine: _l, contactPhone: _p, plan: _pl, planUntil: _pu, taxId: _t, taxAddress: _ta, ...rest } = e;
  return { ...rest, ...(await counts(q, userId)) };
}

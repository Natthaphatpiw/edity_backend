/**
 * Campaigns: one brief for many creators. A member row is an invitation or an application; hiring
 * turns it into an ordinary order, and from then on the tracker reads everything from that order.
 */
import { sql, type Q } from "../db/sql";
import { byKey, CAMPAIGN_MEMBERS, CAMPAIGNS, CREATORS, fromRow, save, UGC_PACK_ORDERS, type CreatorRow } from "../db/tables";
import { creatorCard } from "./creators";
import { employerOf } from "./employers";
import { bad, HttpError, notFound, now, str } from "./http";
import { isSample, newOrder } from "./orders";
import { activeEmployerPlan, EMPLOYER_PLANS, UGC_PACKS } from "./plans";
import { areBlocked, unblocked } from "./safety";
import { listed, sourceRemoved } from "./takedown";
import { CAMPAIGN_GOALS, type Campaign, type CampaignMember, type CampaignMemberStatus, type JobPost, type Order, type OrderStatus, type UgcPackId, type User } from "../shared/api/types";

/** a job post with "is it promoted right now" worked out */
export const jobView = (j: JobPost): JobPost => ({ ...j, featured: !!j.featuredUntil && Date.parse(j.featuredUntil) > Date.now() });

/** the brief wizard's answers: plain text fields and short lists, nothing else, nothing huge */
export function briefObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v).slice(0, 20)) {
    if (!/^\w{1,40}$/.test(k)) continue;
    if (typeof x === "string") out[k] = str(x, 2000);
    else if (Array.isArray(x)) out[k] = x.map((i) => str(i, 300)).filter(Boolean).slice(0, 20);
    else if (typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) out[k] = x;
  }
  return out;
}

/** the same brief in plain lines, for places that show text (a post's body, an invitation) */
export function briefText(brief: Record<string, unknown>, max = 1200): string {
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 300)).filter(Boolean).join(", ") : str(v, 1200));
  const line = (label: string, v: unknown) => (list(v) ? `${label}: ${list(v)}` : "");
  const sec = typeof brief.lengthSec === "number" && brief.lengthSec > 0 ? `ความยาวราว ${Math.round(brief.lengthSec)} วินาที` : "";
  return str(
    [line("จุดขาย", brief.sellingPoints), line("ต้องเห็นในคลิป", brief.mustShow), line("ห้ามพูดว่า", brief.bannedClaims), sec, list(brief.extra), list(brief.details)].filter(Boolean).join("\n"),
    max,
  );
}

/** an order that ended before any work: the creator can be hired again */
const GONE: OrderStatus[] = ["cancelled", "refunded"];

const FROM_ORDER: Partial<Record<OrderStatus, CampaignMemberStatus>> = {
  awaiting_payment: "selected",
  in_progress: "selected",
  draft_submitted: "draft_submitted",
  revision_requested: "draft_submitted",
  draft_approved: "approved",
  posted: "posted",
  completed: "completed",
  disputed: "selected",
};

/** the members of a campaign with their creator and, once hired, the order behind them. Someone `viewer` has a block with is left out until there is an order */
export async function membersOf(q: Q, campaignId: string, viewer: User): Promise<CampaignMember[]> {
  const rows = await q`
    select cm.*, to_jsonb(cr.*) as creator_row,
      (select count(*)::int from services s where s.creator_id = cr.id and ${listed()}) as service_count,
      (o.status = 'awaiting_payment' and (${sourceRemoved("o")} or not ${unblocked(viewer, sql`cr.user_id`)})) as o_stuck,
      o.id as o_id, o.status as o_status, o.price as o_price, o.tracking_no, o.carrier, o.spark_code, o.review_token, o.product_received_at, o.due_at,
      (select d->>'link' from jsonb_array_elements(o.deliveries) d where d->>'kind' = 'post' order by d->>'at' desc limit 1) as post_url
    from campaign_members cm
    join creators cr on cr.id = cm.creator_id
    left join orders o on o.id = cm.order_id
    where cm.campaign_id = ${campaignId} and (o.id is not null or ${unblocked(viewer, sql`cr.user_id`)})
    order by cm.created_at, cm.id`;
  return rows.map((r) => {
    const m = fromRow(CAMPAIGN_MEMBERS, r);
    const creator = creatorCard(fromRow(CREATORS, r.creator_row as Record<string, unknown>), { serviceCount: Number(r.service_count ?? 0) });
    const status = r.o_status as OrderStatus | null;
    if (!status || GONE.includes(status)) {
      const { orderId: _gone, ...open } = m;
      return { ...open, creator, status: status ? "applied" : m.status };
    }
    const shipped = status === "in_progress" && !!r.tracking_no && !r.product_received_at;
    return {
      ...m,
      creator,
      status: shipped ? "shipped" : (FROM_ORDER[status] ?? "selected"),
      order: {
        id: String(r.o_id),
        status,
        price: Number(r.o_price),
        trackingNo: String(r.tracking_no ?? ""),
        carrier: String(r.carrier ?? ""),
        sparkCode: String(r.spark_code ?? ""),
        ...(r.review_token ? { reviewToken: String(r.review_token) } : {}),
        postUrl: String(r.post_url ?? ""),
        ...(r.o_stuck ? { stuck: true } : {}),
        ...(r.due_at ? { dueAt: new Date(r.due_at as string).toISOString() } : {}),
      },
    };
  });
}

/** what the creator will hand in, written from the campaign's choices */
export const campaignDeliverables = (c: Pick<Campaign, "threeHooks" | "sparkAdsDays" | "editableHandoff" | "evergreen">) => [
  c.threeHooks ? "คลิปแนวตั้ง 1 เรื่อง เปิดได้ 3 แบบ (รวม 3 ไฟล์)" : "คลิปแนวตั้ง 1 คลิป",
  ...(c.evergreen ? ["พูดแบบใช้ได้นาน ไม่อ้างโปรโมชันหรือวันที่"] : []),
  ...(c.sparkAdsDays > 0 ? [`ให้สิทธิ์แบรนด์ยิงแอด ${c.sparkAdsDays} วัน`] : []),
  ...(c.editableHandoff ? ["ไฟล์โปรเจกต์ Edity สำหรับแก้ต่อ"] : []),
];

/** what a creator gets per clip when the campaign runs on a prepaid pack; null = the price is open */
export async function packPrice(q: Q, campaignId?: string): Promise<number | null> {
  if (!campaignId) return null;
  const [r] = await q`select p.pack_id from campaigns c join ugc_pack_orders p on p.id = c.pack_order_id where c.id = ${campaignId}`;
  return r ? UGC_PACKS[r.pack_id as UgcPackId].creatorThb : null;
}

/** turns a member who said yes into an order; returns the open order when there already is one */
export async function hire(q: Q, buyer: User, campaignId: string, memberId: string, proposal?: { id: string; days: number }): Promise<{ o: Order; c: CreatorRow }> {
  const camp = await byKey(q, CAMPAIGNS, campaignId, true);
  if (!camp || camp.employerUserId !== buyer.id) throw notFound("แคมเปญ");
  const m = await byKey(q, CAMPAIGN_MEMBERS, memberId, true);
  if (!m || m.campaignId !== camp.id) throw notFound("ครีเอเตอร์ในแคมเปญนี้");
  const creator = await byKey(q, CREATORS, m.creatorId);
  if (!creator || (await areBlocked(q, buyer.id, creator.userId))) throw notFound("ครีเอเตอร์");
  if (m.orderId) {
    const [row] = await q`select * from orders where id = ${m.orderId}`;
    if (row && !GONE.includes(row.status as OrderStatus)) throw bad("จ้างคนนี้ในแคมเปญนี้แล้ว");
  } else if (m.status === "invited") throw bad("รอครีเอเตอร์ตอบรับคำชวนก่อน แล้วค่อยจ้าง");
  else if (m.status === "declined") throw bad("ครีเอเตอร์คนนี้ไม่สะดวกรับงาน");

  if (!camp.packOrderId) {
    const emp = await employerOf(q, buyer.id);
    // people who applied to the public post were never counted against the plan, so hiring counts them
    const { name, maxCreatorsPerCampaign: max } = EMPLOYER_PLANS[activeEmployerPlan(emp?.plan, emp?.planUntil)];
    const [{ n }] = await q`
      select count(*)::int as n from campaign_members x join orders o on o.id = x.order_id
      where x.campaign_id = ${camp.id} and o.status not in ${q(GONE)}`;
    if (n >= max) throw new HttpError(402, `แพ็กเกจ${name}จ้างได้ไม่เกิน ${max} คนต่อแคมเปญ`, "plan");
  }

  let price = m.price ?? camp.budgetPerCreator;
  let prepaid: { paymentId: string; note: string } | undefined;
  let { sparkAdsDays, editableHandoff } = camp;
  if (camp.packOrderId) {
    const pack = await byKey(q, UGC_PACK_ORDERS, camp.packOrderId, true);
    if (!pack || pack.employerUserId !== buyer.id) throw notFound("แพ็กคลิป");
    if (pack.clipsUsed >= pack.clipsTotal) throw bad("ใช้คลิปในแพ็กนี้ครบแล้ว");
    if (isSample(creator)) throw bad("ครีเอเตอร์ตัวอย่างใช้คลิปในแพ็กไม่ได้");
    const def = UGC_PACKS[pack.packId];
    price = def.creatorThb;
    sparkAdsDays = def.adDays;
    editableHandoff = def.editableHandoff;
    if (pack.paymentId) prepaid = { paymentId: pack.paymentId, note: `ใช้จากแพ็ก คลิปที่ ${pack.clipsUsed + 1} จาก ${pack.clipsTotal}` };
    pack.clipsUsed++;
    if (pack.clipsUsed >= pack.clipsTotal) pack.status = "completed";
    await save(q, UGC_PACK_ORDERS, pack);
    // a pack bought in test mode has no money behind it, but the work still starts
    prepaid ??= { paymentId: "", note: "ใช้จากแพ็ก (โหมดทดสอบ)" };
  }
  const o = await newOrder(q, {
    buyer,
    creator,
    title: camp.title,
    packageName: `แคมเปญ${camp.brandName ? ` ${camp.brandName}` : ""} · ${CAMPAIGN_GOALS[camp.goal]}`,
    deliverables: campaignDeliverables({ ...camp, sparkAdsDays, editableHandoff }),
    price,
    days: proposal?.days ?? camp.days,
    revisions: 2,
    ...(camp.jobId ? { jobId: camp.jobId } : {}),
    ...(proposal ? { proposalId: proposal.id } : {}),
    campaignId: camp.id,
    editableHandoff,
    sparkAdsDays,
    sendsProduct: camp.sendsProduct,
    needsPost: camp.goal !== "ugc_ads",
    extraTerms: camp.agreementText,
    creatorAgreed: true,
    ...(prepaid ? { prepaid } : {}),
  });
  m.orderId = o.id;
  m.status = "selected";
  m.updatedAt = now();
  await save(q, CAMPAIGN_MEMBERS, m);
  if (camp.status === "open") await q`update campaigns set status = 'active' where id = ${camp.id}`;
  return { o, c: creator };
}

/** an order paid from a pack was called off: its clip goes back into the pack. True when it was a pack order */
export async function returnPackClip(q: Q, o: Order): Promise<boolean> {
  if (!o.campaignId) return false;
  const [r] = await q`
    update ugc_pack_orders p set clips_used = greatest(0, clips_used - 1), status = 'active'
    from campaigns c where c.id = ${o.campaignId} and p.id = c.pack_order_id returning p.id`;
  return !!r;
}

/**
 * The employer changed what creators said yes to. Their yes was for the old terms, so whoever has
 * not been hired yet is asked again. Returns how many.
 */
export async function askAgain(q: Q, before: Campaign, after: Campaign): Promise<number> {
  const terms = (c: Campaign) => JSON.stringify([c.goal, c.days, c.threeHooks, c.evergreen, c.sparkAdsDays, c.editableHandoff, c.sendsProduct, c.agreementText.trim()]);
  const everyone = terms(before) !== terms(after);
  // someone who named their own price does not depend on the budget
  if (!everyone && before.budgetPerCreator === after.budgetPerCreator) return 0;
  const rows = await q`
    update campaign_members m set status = 'invited', updated_at = now(),
      note = 'แบรนด์แก้เงื่อนไขหลังจากคุณตอบรับแล้ว อ่านรายละเอียดใหม่แล้วตอบอีกครั้ง'
    from creators c
    where m.campaign_id = ${after.id} and m.creator_id = c.id and c.user_id is not null and m.status = 'applied' and m.order_id is null
      ${everyone ? q`` : q`and m.price is null`}
    returning m.id`;
  return rows.length;
}

/** a creator applied to a campaign's job post, or said yes to an invitation */
export async function joinCampaign(q: Q, campaignId: string, creatorId: string, newId: string, a: { price?: number; message: string }) {
  await q`
    insert into campaign_members (id, campaign_id, creator_id, status, price, message)
    values (${newId}, ${campaignId}, ${creatorId}, 'applied', ${a.price ?? null}, ${a.message})
    on conflict (campaign_id, creator_id) do update
      set status = 'applied', price = excluded.price, message = excluded.message, updated_at = now()
      where campaign_members.order_id is null`;
}

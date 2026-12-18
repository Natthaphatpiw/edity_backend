/**
 * A creator's own channel numbers: typed in, or read from TikTok once a day (lib/tiktok.ts).
 * Only their owner sees them. They are used in no ranking, search or AI match: TikTok's terms do not
 * allow that, and a typed number proves nothing.
 */
import { sql, type Q, tx } from "../db/sql";
import type { ChannelClip, ChannelDay, ChannelStats, User } from "../shared/api/types";
import { Disconnected, profileOf, refresh, revoke, seal, tiktokReady, unseal, videosOf, type Grant, type Tokens } from "./tiktok";

export const MAX_CLIPS = 50;
/** TikTok's links to cover pictures work for six hours */
const FRESH_FOR = 5 * 3_600_000;

type Row = Record<string, unknown>;
export const thaiToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const optional = (r: Row, key: string) => (r[key] === null || r[key] === undefined ? {} : { [key]: Number(r[key]) });
const pct = (hearts: number, views: number) => Math.round((hearts / views) * 1000) / 10;

function clipView(r: Row): ChannelClip {
  const [views, likes, comments, shares] = [r.views, r.likes, r.comments, r.shares].map(Number);
  return {
    id: String(r.id),
    title: String(r.title),
    url: String(r.url),
    ...(r.thumb ? { thumb: String(r.thumb) } : {}),
    ...(r.posted_at ? { postedAt: new Date(r.posted_at as string).toISOString() } : {}),
    views,
    likes,
    comments,
    shares,
    ...(views > 0 ? { engagementPct: pct(likes + comments + shares, views) } : {}),
    source: r.source as ChannelClip["source"],
  };
}

export async function channelOf(u: User): Promise<ChannelStats> {
  const [[ch], days, clipRows, [cr]] = await Promise.all([
    sql`select handle, url, token is not null as connected, synced_at, expired from channels where user_id = ${u.id}`,
    sql`select to_char(day, 'YYYY-MM-DD') as day, followers, likes, videos, source from channel_days where user_id = ${u.id} and day > now() - interval '1 year' order by channel_days.day`,
    sql`select * from channel_clips where user_id = ${u.id} order by coalesce(posted_at, created_at) desc, id limit ${MAX_CLIPS}`,
    u.creatorId ? sql`select platforms from creators where id = ${u.creatorId}` : Promise.resolve([] as Row[]),
  ]);
  const clips = clipRows.map(clipView);
  const seen = clips.filter((c) => c.views > 0);
  const views = seen.reduce((n, c) => n + c.views, 0);
  const list = days.map((d): ChannelDay => ({ day: String(d.day), ...optional(d, "followers"), ...optional(d, "likes"), ...optional(d, "videos"), source: d.source as ChannelDay["source"] }));
  const mine = ((cr?.platforms ?? []) as { platform: string; url?: string; followers?: number }[]).find((p) => p.platform === "tiktok");
  return {
    source: ch?.connected ? "tiktok" : ch || list.length || clips.length ? "manual" : "none",
    canConnect: tiktokReady(),
    ...(ch?.handle ? { handle: String(ch.handle) } : {}),
    ...(ch?.url ? { url: String(ch.url) } : {}),
    ...(list.length ? { latest: newest(list) } : {}),
    days: list,
    clips,
    ...(seen.length ? { avgViews: Math.round(views / seen.length), engagementPct: pct(seen.reduce((n, c) => n + c.likes + c.comments + c.shares, 0), views) } : {}),
    ...(ch?.synced_at ? { syncedAt: new Date(ch.synced_at as string).toISOString() } : {}),
    ...(ch?.connected && ch.expired ? { expired: true } : {}),
    ...(mine && (mine.url || mine.followers) ? { profile: { ...(mine.url ? { url: mine.url } : {}), ...(mine.followers ? { followers: mine.followers } : {}) } } : {}),
  };
}

/** each number as it was last given: a day may hold only some of them */
function newest(days: ChannelDay[]): ChannelDay {
  const last = days[days.length - 1];
  const of = (k: "followers" | "likes" | "videos") => days.findLast((d) => d[k] !== undefined)?.[k];
  const [followers, likes, videos] = [of("followers"), of("likes"), of("videos")];
  return { day: last.day, source: last.source, ...(followers !== undefined ? { followers } : {}), ...(likes !== undefined ? { likes } : {}), ...(videos !== undefined ? { videos } : {}) };
}

/* ---------------- TikTok ---------------- */

export async function saveGrant(userId: string, g: Grant) {
  await sql`
    insert into channels (user_id, open_id, token, token_until, refresh_until)
    values (${userId}, ${g.openId}, ${seal(g.tokens)}, ${g.until.toISOString()}, ${g.refreshUntil.toISOString()})
    on conflict (user_id) do update set open_id = excluded.open_id, token = excluded.token, token_until = excluded.token_until,
      refresh_until = excluded.refresh_until, expired = false, synced_at = case when channels.open_id = excluded.open_id then channels.synced_at end, updated_at = now()`;
}

/** a token that works for the next minutes. The row is locked meanwhile: a refresh token works once */
const freshToken = (userId: string) =>
  tx(async (q) => {
    const [r] = await q`select token, token_until from channels where user_id = ${userId} and token is not null for update`;
    if (!r) return null;
    const t = unseal(String(r.token));
    if (new Date(r.token_until as string).getTime() > Date.now() + 5 * 60_000) return t.access;
    const g = await refresh(t);
    await q`update channels set token = ${seal(g.tokens)}, token_until = ${g.until.toISOString()}, refresh_until = ${g.refreshUntil.toISOString()} where user_id = ${userId}`;
    return g.tokens.access;
  });

/** reads today's numbers and the newest clips. False when TikTok could not be read; the numbers from before stay */
export async function syncChannel(userId: string): Promise<boolean> {
  try {
    const token = await freshToken(userId);
    if (!token) return false;
    const [me, videos] = await Promise.all([profileOf(token), videosOf(token, MAX_CLIPS)]);
    await tx(async (q) => {
      const [ch] = await q`select handle, synced_at from channels where user_id = ${userId} and token is not null for update`;
      if (!ch) return; // disconnected meanwhile
      // the first reading of this TikTok account: numbers from before, under another name, were another channel's.
      // Later a new name is only a new name, and the history stays
      if (!ch.synced_at && ch.handle && me.handle && ch.handle !== me.handle) {
        await q`delete from channel_days where user_id = ${userId}`;
        await q`delete from channel_clips where user_id = ${userId}`;
      }
      await q`update channels set handle = ${me.handle}, url = ${me.url}, synced_at = now(), expired = false, updated_at = now() where user_id = ${userId}`;
      await q`
        insert into channel_days (user_id, day, followers, likes, videos, source) values (${userId}, ${thaiToday()}, ${me.followers}, ${me.likes}, ${me.videos}, 'tiktok')
        on conflict (user_id, day) do update set followers = excluded.followers, likes = excluded.likes, videos = excluded.videos, source = 'tiktok', updated_at = now()`;
      // the list is TikTok's now: a clip that was deleted there goes here too
      await q`delete from channel_clips where user_id = ${userId}`;
      for (const v of videos)
        await q`
          insert into channel_clips (user_id, id, title, url, thumb, posted_at, views, likes, comments, shares, source)
          values (${userId}, ${v.id}, ${v.title}, ${v.url}, ${v.thumb ?? null}, ${v.postedAt?.toISOString() ?? null}, ${v.views}, ${v.likes}, ${v.comments}, ${v.shares}, 'tiktok')
          on conflict do nothing`;
    });
    return true;
  } catch (e) {
    if (e instanceof Disconnected) await sql`update channels set expired = true where user_id = ${userId}`;
    else console.warn("[tiktok] could not read a channel", e instanceof Error ? e.message : e);
    return false;
  }
}

/** looked at again after a few hours: read it again first */
export async function refreshIfOld(userId: string) {
  const [ch] = tiktokReady() ? await sql`select synced_at from channels where user_id = ${userId} and token is not null and not expired` : [];
  if (ch && (!ch.synced_at || Date.now() - new Date(ch.synced_at as string).getTime() > FRESH_FOR)) await syncChannel(userId);
}

/** the daily reading, for the graph: a few at a time, and no longer than `ms` */
export async function syncChannels(ms = 60_000): Promise<number> {
  if (!tiktokReady()) return 0;
  const end = Date.now() + ms;
  const due = (await sql`select user_id from channels where token is not null and not expired and (synced_at is null or synced_at < now() - interval '12 hours') order by synced_at nulls first limit 1000`).map((r) => String(r.user_id));
  let n = 0;
  while (due.length && Date.now() < end) n += (await Promise.all(due.splice(0, 5).map(syncChannel))).filter(Boolean).length;
  return n;
}

/** deletes everything kept about the channel. The TikTok permission it had comes back, to hand in after the commit (`handIn`) */
export async function forgetChannel(q: Q, userId: string): Promise<Tokens | null> {
  await q`delete from channel_days where user_id = ${userId}`;
  await q`delete from channel_clips where user_id = ${userId}`;
  const [r] = await q`delete from channels where user_id = ${userId} returning token`;
  try {
    return r?.token ? unseal(String(r.token)) : null;
  } catch {
    return null; // sealed with an older key: nothing to hand in
  }
}
export const handIn = async (t: Tokens | null) => void (t && tiktokReady() && (await revoke(t)));

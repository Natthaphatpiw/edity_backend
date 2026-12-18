/**
 * A stand-in for TikTok's Login Kit and Display API on this machine, so connecting a channel can be tried
 * without a TikTok app. It knows one channel per client key and answers like the real one.
 *
 *   node scripts/fake-tiktok.mjs                (FAKE_TIKTOK_PORT, default 8793)
 *   API: TIKTOK_API_BASE=http://localhost:8793 TIKTOK_CLIENT_KEY=local TIKTOK_CLIENT_SECRET=local
 *        TIKTOK_REDIRECT_URI=http://localhost:3000/hub/channel/connected TIKTOK_TOKEN_KEY=<32 bytes in base64>
 *
 * The API takes TIKTOK_API_BASE only for an address on this machine (src/lib/tiktok.ts).
 */
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const SCOPES = "user.info.basic,user.info.profile,user.info.stats,video.list";

export function startFakeTikTok(port) {
  /** what the tests change: the numbers, how long a token lasts, whether the permission still stands */
  const state = { handle: "edity.test", followers: 12_500, likes: 98_000, videos: 45, expiresIn: 86_400, scope: SCOPES, revoked: false, down: false, refreshes: 0 };
  let access = "";
  let refresh = "";
  const codes = new Set();
  const clips = Array.from({ length: 45 }, (_, i) => ({
    id: String(7_300_000_000_000_000_000n + BigInt(i)),
    title: `คลิปที่ ${45 - i}`,
    create_time: Math.floor(Date.now() / 1000) - i * 86_400,
    share_url: `https://www.tiktok.com/@${state.handle}/video/${7_300_000_000_000_000_000n + BigInt(i)}`,
    view_count: 10_000 - i * 100,
    like_count: 800 - i * 5,
    comment_count: 60 - i,
    share_count: 40,
  }));
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const b of req) parts.push(b);
    const raw = Buffer.concat(parts).toString();
    const u = new URL(req.url, `http://localhost:${port}`);
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (state.down) return json(500, { error: { code: "internal_error", message: "" } });

    if (u.pathname === "/v2/auth/authorize/") {
      const code = randomBytes(8).toString("hex");
      codes.add(code);
      const back = (q) => `${u.searchParams.get("redirect_uri")}?${new URLSearchParams({ ...q, state: u.searchParams.get("state") ?? "" })}`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>TikTok (simulated)</title>
        <p>Simulated TikTok: let Edity read the channel @${state.handle}?</p>
        <p><a href="${back({ code, scopes: state.scope }).replace(/&/g, "&amp;")}">Authorize</a></p>
        <p><a href="${back({ error: "access_denied", error_description: "User denied" }).replace(/&/g, "&amp;")}">Cancel</a></p>`);
    }
    if (u.pathname === "/v2/oauth/token/") {
      const f = new URLSearchParams(raw);
      const good = f.get("grant_type") === "refresh_token" ? !state.revoked && f.get("refresh_token") === refresh : codes.delete(f.get("code")) || f.get("code") === "test-code";
      if (!good) return json(400, { error: "invalid_grant", error_description: "expired", log_id: "x" });
      if (f.get("grant_type") === "refresh_token") state.refreshes++;
      state.revoked = false;
      access = `act.${randomBytes(6).toString("hex")}`;
      refresh = `rft.${randomBytes(6).toString("hex")}`;
      return json(200, { access_token: access, expires_in: state.expiresIn, refresh_token: refresh, refresh_expires_in: 31_536_000, open_id: `open-${state.handle}`, scope: state.scope, token_type: "Bearer" });
    }
    if (u.pathname === "/v2/oauth/revoke/") {
      state.revoked = true;
      return json(200, {});
    }
    if (u.pathname === "/oembed") return json(200, { title: "ชื่อคลิปจาก TikTok" });

    if (state.revoked || req.headers.authorization !== `Bearer ${access}`) return json(401, { data: {}, error: { code: "access_token_invalid", message: "", log_id: "x" } });
    if (u.pathname === "/v2/user/info/")
      return json(200, { data: { user: { open_id: `open-${state.handle}`, username: state.handle, profile_deep_link: `https://www.tiktok.com/@${state.handle}`, follower_count: state.followers, likes_count: state.likes, video_count: state.videos } }, error: { code: "ok", message: "", log_id: "x" } });
    if (u.pathname === "/v2/video/list/") {
      const b = JSON.parse(raw || "{}");
      const from = Number(b.cursor ?? 0);
      const list = clips.slice(from, from + b.max_count);
      return json(200, { data: { videos: list, cursor: from + list.length, has_more: from + list.length < clips.length }, error: { code: "ok", message: "", log_id: "x" } });
    }
    json(404, { error: { code: "not_found" } });
  });
  server.listen(port);
  return { state, close: () => server.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.FAKE_TIKTOK_PORT ?? 8793);
  startFakeTikTok(port);
  console.log(`simulated TikTok on http://localhost:${port}`);
}

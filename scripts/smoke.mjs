// Quick end-to-end check against a running server (no Gemini calls).
//   npm run dev        # in one terminal
//   npm run smoke      # in another (API_URL defaults to http://localhost:8787)
const API = process.env.API_URL ?? "http://localhost:8787";
let failed = 0;

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function check(name, ok, extra = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failed++;
}

const health = await call("GET", "/health");
check("health", health.data.ok === true);

const status = await call("GET", "/v1/ai/status");
check("ai status", typeof status.data.configured === "boolean", `configured=${status.data.configured}`);

const tpls = await call("GET", "/v1/templates");
check("templates feed", tpls.data.total > 0, `${tpls.data.total} templates`);

const services = await call("GET", "/v1/market/services");
check("market services", services.data.total > 0, `${services.data.total} services`);

const email = `smoke-${Date.now()}@example.test`;
const brand = await call("POST", "/v1/auth/demo", { name: "Smoke Brand", email, role: "brand" });
check("demo sign-in", !!brand.data.token);
const t = brand.data.token;

const mem = await call("GET", "/v1/me/memory", null, t);
check("memory starts empty", Array.isArray(mem.data.styles) && mem.data.styles.length === 0);

const paid = tpls.data.items.find((x) => x.price > 0);
if (paid) {
  const blocked = await call("POST", `/v1/templates/${paid.id}/use`, null, t);
  check("paid template needs purchase", blocked.status === 402);
  await call("POST", `/v1/templates/${paid.id}/purchase`, null, t);
  const used = await call("POST", `/v1/templates/${paid.id}/use`, null, t);
  check("use after purchase", used.status === 200 && !!used.data.spec);
}

const svc = services.data.items[0];
const order = await call("POST", "/v1/market/orders", { serviceId: svc.id, tier: svc.packages[0].tier }, t);
check("create order", order.data.order?.status === "awaiting_payment");
const oid = order.data.order.id;
const steps = [
  [{ action: "pay" }, "in_progress"],
  [{ action: "submit_draft", link: "https://example.com/draft" }, "draft_submitted"],
  [{ action: "approve_draft" }, "draft_approved"],
  [{ action: "submit_post", link: "https://example.com/post" }, "posted"],
  [{ action: "confirm_post" }, "completed"],
];
for (const [body, want] of steps) {
  const r = await call("POST", `/v1/market/orders/${oid}/actions`, body, t);
  check(`order ${body.action}`, r.data.order?.status === want, r.data.error ?? "");
}

await call("POST", "/v1/auth/logout", null, t);
const after = await call("GET", "/v1/auth/me", null, t);
check("logout revokes token", after.status === 401);

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);

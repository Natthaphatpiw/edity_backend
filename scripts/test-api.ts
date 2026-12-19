/**
 * Runs the whole API in this process against a database on this machine and checks what it does:
 * payments, orders, deals, campaigns, packs, review rooms, media kit, finance, style packs,
 * templates, referrals, admin money, the daily sweep, the phone apps' calls, report and block, taking
 * reported content down, deleting an account, and who may see what.
 *
 *   docker run -d --name edity-pg -e POSTGRES_PASSWORD=local -p 54329:5432 postgres:17
 *   createdb, then run supabase/schema.sql and `npm run db:seed` on it
 *   DATABASE_URL=postgres://postgres:local@localhost:54329/<db> npm run test:api
 *
 * It writes test accounts, so it refuses any database that is not on localhost. No AI is called
 * (scripts/fake-ai.mjs answers in its place), and files go to scripts/fake-r2.mjs, never to the real store.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const db = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1):/.test(db)) {
  console.error("DATABASE_URL must point at a database on localhost. Nothing was run.");
  process.exit(1);
}
// another copy of this script, or a sandbox, may already hold the usual two
const R2_PORT = Number(process.env.TEST_R2_PORT || 8797);
const SLIP_PORT = Number(process.env.TEST_SLIP_PORT || 8796);
const AI_PORT = Number(process.env.TEST_AI_PORT || 8794);
const TIKTOK_PORT = Number(process.env.TEST_TIKTOK_PORT || 8793);
Object.assign(process.env, {
  // .env never overrides what is already set, so nothing here can reach a real service
  R2_URL: `http://localhost:${R2_PORT}/edity-test`,
  R2_ACCESS_KEY_ID: "local",
  R2_SECRET_ACCESS_KEY: "local",
  BLOB_PREFIX: "edity",
  FILE_URL_SECRET: "test-secret",
  PUBLIC_URL: "http://localhost:8787",
  GEMINI_API_KEY: "",
  GEMINI_BASE_URL: `http://localhost:${AI_PORT}`,
  OPENAI_API_KEY: "",
  QSTASH_TOKEN: "",
  QSTASH_DEV: "",
  QSTASH_URL: `http://localhost:${AI_PORT}`,
  PROMPTPAY_ID: "",
  PROMPTPAY_ACCOUNT_NAME: "",
  SLIP_VERIFY_KEY: "",
  SLIP_VERIFY_URL: `http://localhost:${SLIP_PORT}/verify`,
  PAYMENTS_SIMULATED: "",
  COMPANY_VAT_REGISTERED: "",
  TIKTOK_API_BASE: `http://localhost:${TIKTOK_PORT}`,
  TIKTOK_CLIENT_KEY: "",
  TIKTOK_CLIENT_SECRET: "",
  TIKTOK_REDIRECT_URI: "https://edity.example/hub/channel/connected",
  TIKTOK_TOKEN_KEY: "",
  PLAN_FREE_MAX_PROJECTS: "3",
  CRON_SECRET: "",
  VERCEL: "",
  CORS_ORIGINS: "http://localhost:3000",
});
const store = spawn(process.execPath, ["scripts/fake-r2.mjs"], { env: { ...process.env, FAKE_R2_PORT: String(R2_PORT), FAKE_R2_DIR: "" }, stdio: "ignore" });

/** what the slip service answers next */
let slipAnswer: { status: number; body: unknown } = { status: 200, body: {} };
let slipCalls = 0;
const slipServer = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    slipCalls++;
    res.writeHead(slipAnswer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(slipAnswer.body));
  });
}).listen(SLIP_PORT);

const { app } = await import("../src/app");
const { ENV } = await import("../src/env");
const { sql } = await import("../src/db/sql");
const r2 = await import("../src/lib/r2");
const { fileUrl, viewableUrl } = await import("../src/lib/blob");
type Piece = import("../src/lib/page").Piece;

// the request log and expected refusals are noise here: VERBOSE=1 shows them
const log = console.log.bind(console);
if (!process.env.VERBOSE) console.log = (...a: unknown[]) => (/^(<--|-->)|^\[api\]/.test(String(a[0])) ? undefined : log(...a));
const warn = console.error.bind(console);
if (!process.env.VERBOSE) console.error = (...a: unknown[]) => (/^\[api\]/.test(String(a[0])) && !(a[1] instanceof Error) ? undefined : warn(...a));

let passed = 0;
const failed: string[] = [];
function check(name: string, ok: unknown, got?: unknown) {
  if (ok) passed++;
  else {
    failed.push(name);
    console.log(`  FAIL ${name}${got === undefined ? "" : ` → ${JSON.stringify(got).slice(0, 300)}`}`);
  }
}
const section = (s: string) => console.log(`\n${s}`);

type Res = { status: number; body: any };
const run = randomBytes(4).toString("hex");
const call = async (token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
  const r = await app.request(path, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": headers.ip ?? "10.0.0.1", "user-agent": "test", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
async function person(name: string, role: "creator" | "brand", o: { admin?: boolean; ageDays?: number; verified?: boolean } = {}) {
  const id = `t_${run}_${name}`;
  const token = `tok_${id}_${randomBytes(8).toString("hex")}`;
  await sql`
    insert into users (id, name, email, role, email_verified, is_admin, created_at)
    values (${id}, ${name}, ${`${id}@example.test`}, ${role}, ${o.verified !== false}, ${!!o.admin}, now() - make_interval(days => ${o.ageDays ?? 0}))`;
  await sql`insert into auth_sessions (id, token, user_id, expires_at) values (${`s_${id}`}, ${token}, ${id}, now() + interval '1 day')`;
  const go = (m: string, p: string, b?: unknown, h?: Record<string, string>) => call(token, m, p, b, h);
  return { id, token, email: `${id}@example.test`, get: (p: string, h?: Record<string, string>) => go("GET", p, undefined, h), post: (p: string, b: unknown = {}, h?: Record<string, string>) => go("POST", p, b, h), put: (p: string, b: unknown) => go("PUT", p, b), patch: (p: string, b: unknown) => go("PATCH", p, b), del: (p: string) => go("DELETE", p) };
}
type Person = Awaited<ReturnType<typeof person>>;
const credits = async (p: Person) => Number((await sql`select credits from users where id = ${p.id}`)[0].credits);
/** puts a file where the browser would have uploaded it; returns its address */
async function file(pathname: string, type: string, text = randomBytes(40).toString("hex")): Promise<string> {
  await r2.putObject(pathname, Buffer.from(text), type);
  return fileUrl(pathname);
}
/** the names in the store that begin with `prefix` */
const inStore = async (prefix: string) => (await r2.listObjects(prefix)).map((f) => f.key);
/** opens a link the way a player does, wherever the API sends it */
async function openLink(link: string): Promise<{ status: number; text: string }> {
  const u = new URL(link);
  const r = await app.request(u.pathname + u.search);
  if (r.status !== 302) return { status: r.status, text: r.ok ? await r.text() : "" };
  const f = await fetch(r.headers.get("location")!);
  return { status: f.status, text: await f.text() };
}
const slip = (p: Person, text?: string) => file(`edity/docs/${p.id}/slip-${randomBytes(4).toString("hex")}.png`, "image/png", text);
async function publishCreator(p: Person, handle: string) {
  await p.get("/v1/auth/me");
  await sql`
    update creators set handle = ${handle}, bio = 'รีวิวสกินแคร์แบบใช้จริง เล่าให้เข้าใจง่าย', categories = '["beauty"]', status = 'published',
      platforms = '[{"platform":"tiktok","followers":12000,"avgViews":8000}]' where user_id = ${p.id}`;
  const [c] = await sql`select id from creators where user_id = ${p.id}`;
  return String(c.id);
}
const addService = async (p: Person) =>
  (
    await p.post("/v1/hub/services", {
      title: "รีวิวสินค้าลง TikTok 1 คลิป",
      description: "ถ่ายรีวิวสินค้าแนวตั้ง พร้อมซับไทย ตัดต่อให้เสร็จ ส่งร่างก่อนโพสต์",
      category: "beauty",
      platform: "tiktok",
      packages: [{ tier: "basic", name: "มาตรฐาน", price: 2000, days: 7, revisions: 2, deliverables: ["คลิปแนวตั้ง 1 คลิป"] }],
      publish: true,
    })
  ).body;
const openPayments = (mode: "closed" | "manual" | "auto" | "test") => {
  process.env.PROMPTPAY_ID = mode === "closed" || mode === "test" ? "" : "0812345678";
  process.env.PROMPTPAY_ACCOUNT_NAME = mode === "closed" || mode === "test" ? "" : "บริษัท ทดสอบ จำกัด";
  process.env.SLIP_VERIFY_KEY = mode === "auto" ? "key" : "";
  process.env.PAYMENTS_SIMULATED = mode === "test" ? "1" : "";
};
const bankSays = (amount: number, transRef = randomBytes(8).toString("hex"), extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: { success: true, data: { matchedAccount: { id: 1 }, rawSlip: { transRef, date: new Date().toISOString(), amount: { amount }, receiver: { account: { name: { th: "บริษัท ทดสอบ จำกัด" }, proxy: { account: "xxx-xxx-5678" } } } }, ...extra } },
});

try {
  await new Promise((r) => setTimeout(r, 400));
  const admin = await person("admin", "brand", { admin: true });
  const creator = await person("creator", "creator");
  const creator2 = await person("creator2", "creator");
  const brand = await person("brand", "brand");
  const stranger = await person("stranger", "brand");

  section("accounts");
  const me = await creator.get("/v1/auth/me");
  check("a new creator gets a profile and the sign-up credits", me.status === 200 && me.body.user.creatorId && me.body.user.credits === 100, me);
  check("GET /health", (await call(null, "GET", "/health")).status === 200);
  const creatorId = await publishCreator(creator, `c${run}`);
  const creatorId2 = await publishCreator(creator2, `d${run}`);
  const svc = await addService(creator);
  const serviceId = svc.service?.id ?? svc.id;
  check("a creator publishes a service", !!serviceId, svc);

  section("payments: closed");
  openPayments("closed");
  const cat = await brand.get("/v1/payments/catalog");
  check("the catalog says payments are closed", cat.status === 200 && cat.body.mode === "closed", cat.body?.mode);
  check("nothing can be bought while closed", (await brand.post("/v1/payments/checkout", { kind: "credits", itemId: cat.body.creditPacks[0].id })).status === 503);

  section("payments: an admin checks the slip");
  openPayments("manual");
  const pack = (await brand.get("/v1/payments/catalog")).body.creditPacks[0];
  const buy = await brand.post("/v1/payments/checkout", { kind: "credits", itemId: pack.id, amountThb: 1, creditsGrant: 99999 });
  const pay = buy.body.payment;
  check("price and credits come from the server", buy.status === 200 && pay.amountThb === pack.priceThb && pay.creditsGrant === pack.credits, buy.body);
  check("there is a PromptPay QR", /^000201/.test(pay.qrPayload) && pay.accountName, pay);
  check("pressing buy again reuses the open checkout", (await brand.post("/v1/payments/checkout", { kind: "credits", itemId: pack.id })).body.payment.id === pay.id);
  check("someone else cannot open it", (await stranger.get(`/v1/payments/${pay.id}`)).status === 404);
  check("the test button does nothing in real mode", (await brand.post(`/v1/payments/${pay.id}/test`)).status >= 400);
  check("a slip from another folder is refused", (await brand.post(`/v1/payments/${pay.id}/slip`, { slipUrl: await slip(stranger) })).status === 400);
  const before = await credits(brand);
  const slipPicture = "slip-picture-one";
  const sent = await brand.post(`/v1/payments/${pay.id}/slip`, { slipUrl: await slip(brand, slipPicture) });
  check("the slip waits for an admin and gives nothing yet", sent.body.payment?.status === "review" && (await credits(brand)) === before, sent.body);
  const pay2 = (await brand.post("/v1/payments/checkout", { kind: "credits", itemId: pack.id })).body.payment;
  check("the same picture cannot pay twice", (await brand.post(`/v1/payments/${pay2.id}/slip`, { slipUrl: await slip(brand, slipPicture) })).status === 409);
  check("only an admin sees the queue", (await brand.get("/v1/admin/money")).status === 403 && (await brand.post(`/v1/admin/money/payments/${pay.id}/confirm`)).status === 403);
  const queue = await admin.get("/v1/admin/money");
  const queued = queue.body.review?.find((x: any) => x.id === pay.id);
  check("the admin sees the slip", !!queued?.slipUrl && queued.user.id === brand.id, queue.body?.review);
  const slipFile = new URL(queued.slipUrl);
  check("the slip opens with its signed link only", (await openLink(queued.slipUrl)).status === 200 && (await app.request(slipFile.pathname)).status === 403);
  check("rejecting needs a reason", (await admin.post(`/v1/admin/money/payments/${pay.id}/reject`, { note: "" })).status === 400);
  check("rejecting tells the buyer why", (await admin.post(`/v1/admin/money/payments/${pay.id}/reject`, { note: "ยอดเงินไม่ตรง" })).body.payment?.status === "rejected" && (await brand.get(`/v1/payments/${pay.id}`)).body.payment.note === "ยอดเงินไม่ตรง");
  await brand.post(`/v1/payments/${pay.id}/slip`, { slipUrl: await slip(brand) });
  const noRef = await admin.post(`/v1/admin/money/payments/${pay.id}/confirm`);
  check("a slip nobody has read needs the number on it", noRef.status === 400 && String(noRef.body.error).includes("เลขอ้างอิง"), noRef.body);
  check("the admin is not shown a made-up number", !("slipRef" in ((await admin.get("/v1/admin/money")).body.review?.find((x: any) => x.id === pay.id) ?? { slipRef: 1 })));
  const typed = { bankRef: `0151 2000-${run}` };
  await Promise.all([admin.post(`/v1/admin/money/payments/${pay.id}/confirm`, typed), admin.post(`/v1/admin/money/payments/${pay.id}/confirm`, typed)]);
  check("confirming twice gives the credits once", (await credits(brand)) === before + pack.credits, { before, after: await credits(brand) });
  check("confirming without a slip needs the bank's number", (await admin.post(`/v1/admin/money/payments/${pay2.id}/confirm`)).status === 400);

  await brand.post(`/v1/payments/${pay2.id}/slip`, { slipUrl: await slip(brand, "another photo of the same transfer") });
  check("another photo of the same transfer cannot pay twice", (await admin.post(`/v1/admin/money/payments/${pay2.id}/confirm`, { bankRef: `01512000${run}`.toLowerCase() })).status === 409 && (await credits(brand)) === before + pack.credits);

  section("payments: the slip is checked with the bank");
  openPayments("auto");
  const p3 = (await brand.post("/v1/payments/checkout", { kind: "credits", itemId: pack.id })).body.payment;
  slipAnswer = bankSays(pack.priceThb - 1);
  check("a wrong amount is refused", (await brand.post(`/v1/payments/${p3.id}/slip`, { slipUrl: await slip(brand) })).status === 400);
  slipAnswer = { status: 404, body: { success: false, error: { code: "SLIP_NOT_FOUND" } } };
  check("a fake slip is refused", (await brand.post(`/v1/payments/${p3.id}/slip`, { slipUrl: await slip(brand) })).status === 400);
  const c0 = await credits(brand);
  slipAnswer = bankSays(pack.priceThb, "BANKREF-" + run);
  const okSlip = await brand.post(`/v1/payments/${p3.id}/slip`, { slipUrl: await slip(brand) });
  check("a good slip gives the credits at once", okSlip.body.payment?.status === "paid" && (await credits(brand)) === c0 + pack.credits, okSlip.body);
  const p4 = (await brand.post("/v1/payments/checkout", { kind: "credits", itemId: pack.id })).body.payment;
  check("the same bank transfer cannot pay for another thing", (await brand.post(`/v1/payments/${p4.id}/slip`, { slipUrl: await slip(brand) })).status === 409 && (await credits(brand)) === c0 + pack.credits);
  slipAnswer = { status: 500, body: {} };
  check("when the slip service is down, an admin decides", (await brand.post(`/v1/payments/${p4.id}/slip`, { slipUrl: await slip(brand) })).body.payment?.status === "review");
  check("the slip service was asked", slipCalls > 0);

  section("plans");
  const creditsBefore = await credits(creator);
  const buyNow = async (p: Person, kind: string, itemId = "") => {
    const o = await p.post("/v1/payments/checkout", { kind, itemId });
    if (o.status !== 200) return o;
    slipAnswer = bankSays(o.body.payment.amountThb);
    return p.post(`/v1/payments/${o.body.payment.id}/slip`, { slipUrl: await slip(p) });
  };
  const pro = await buyNow(creator, "pro_plan");
  const [pu] = await sql`select plan, plan_until from users where id = ${creator.id}`;
  check("Pro is on for 30 days with this month's credits", pro.body.payment?.status === "paid" && pu.plan === "pro" && Math.round((Date.parse(pu.plan_until) - Date.now()) / 86_400_000) === 30 && (await credits(creator)) === creditsBefore + 150, { pro: pro.body, c: await credits(creator) });
  await buyNow(creator, "pro_plan");
  const [pu2] = await sql`select plan_until from users where id = ${creator.id}`;
  check("renewing early adds 30 days and no extra credits now", Math.round((Date.parse(pu2.plan_until) - Date.now()) / 86_400_000) === 60 && (await credits(creator)) === creditsBefore + 150);
  const agency = await person("agency", "brand");
  await agency.put("/v1/employer/profile", { name: "เอเจนซีหนึ่ง" });
  const lateOrder = (await agency.post("/v1/payments/checkout", { kind: "employer_pro" })).body.payment;
  await buyNow(agency, "agency_plan");
  const agencyDays = async () => {
    const [e] = await sql`select plan, plan_until from employers where user_id = ${agency.id}`;
    return { plan: e.plan, days: Math.round((Date.parse(e.plan_until) - Date.now()) / 86_400_000) };
  };
  check("Agency is on for 30 days", (await agencyDays()).plan === "agency" && (await agencyDays()).days === 30, await agencyDays());
  const latePro = await admin.post(`/v1/admin/money/payments/${lateOrder.id}/confirm`, { bankRef: `LATEPRO${run}` });
  const kept = await agencyDays();
  check("a Pro transfer confirmed after Agency keeps Agency and adds its worth in days", latePro.body.payment?.status === "paid" && kept.plan === "agency" && kept.days > 30 && kept.days < 60, { late: latePro.body, kept });
  check("GET /employer/plan", (await brand.get("/v1/employer/plan")).status === 200, await brand.get("/v1/employer/plan"));

  section("an order, start to finish");
  const ord = await brand.post("/v1/market/orders", { serviceId, sparkAdsDays: 30, editableHandoff: true });
  const o = ord.body.order;
  check("the order is priced by the server", ord.status === 200 && o.price === 2000 && o.buyerFee === 115 && o.creatorFee === 100 && ord.body.payable === 2415, ord.body);
  check("a stranger cannot open it", (await stranger.get(`/v1/market/orders/${o.id}`)).status === 404);
  const act = (p: Person, action: string, body: object = {}) => p.post(`/v1/market/orders/${o.id}/actions`, { action, ...body });
  check("pressing pay does not start a real order", (await act(brand, "pay")).status === 402);
  const paid = await buyNow(brand, "order", o.id);
  check("money in, work starts", paid.body.payment?.status === "paid" && (await brand.get(`/v1/market/orders/${o.id}`)).body.order.status === "in_progress", paid.body);
  check("an order cannot be paid twice", (await brand.post("/v1/payments/checkout", { kind: "order", itemId: o.id })).status === 400);
  check("the buyer cannot send the draft", (await act(brand, "submit_draft", { link: "https://example.com/x" })).status === 403);
  check("a draft waits for the agreement", (await act(creator, "submit_draft", { link: "https://example.com/x" })).status === 400);
  check("the creator accepts the agreement", (await act(creator, "accept_terms")).body.order?.creatorAgreedAt);

  section("review room on an order");
  const clipUrl = await file(`edity/videos/${creator.id}/clip.mp4`, "video/mp4", "REAL CLIP");
  const vid = (await creator.post("/v1/hub/videos", { url: clipUrl, title: "ร่างเซรั่ม", duration: 20, width: 1080, height: 1920, projectJson: { assets: [], tracks: [], clips: [] } })).body.video;
  check("the clip is in the library with its project", vid?.hasProject === true && !("projectJson" in vid), vid);
  check("the list leaves the project out, the clip has it", !("projectJson" in (await creator.get("/v1/hub/videos")).body.items[0]) && !!(await creator.get(`/v1/hub/videos/${vid.id}`)).body.video.projectJson);
  check("another account cannot read the clip", (await stranger.get(`/v1/hub/videos/${vid.id}`)).status === 404);
  check("a link needs the watermarked copy", (await creator.post("/v1/reviews", { videoId: vid.id, orderId: o.id })).status === 400);
  const preview = await file(`edity/previews/${creator.id}/wm.mp4`, "video/mp4", "WATERMARKED");
  const rev = await creator.post("/v1/reviews", { videoId: vid.id, previewUrl: preview, orderId: o.id, note: "ร่างแรก" });
  const token = rev.body.review?.token;
  check("sending the link sends the draft", rev.status === 200 && (await brand.get(`/v1/market/orders/${o.id}`)).body.order.status === "draft_submitted", rev.body);
  const guestRoom = await call(null, "GET", `/v1/reviews/${token}`);
  check("a guest is asked to sign in and learns nothing", guestRoom.body.locked === "signin" && !guestRoom.body.review && !guestRoom.body.streamUrl, guestRoom.body);
  check("another account is refused", (await stranger.get(`/v1/reviews/${token}`)).body.locked === "forbidden");
  const buyerRoom = await brand.get(`/v1/reviews/${token}`);
  const leak = JSON.stringify(buyerRoom.body);
  check("the buyer sees the watermarked copy only", buyerRoom.body.role === "buyer" && buyerRoom.body.streamUrl.includes("/previews/") && !leak.includes("/videos/") && !buyerRoom.body.downloadUrl, buyerRoom.body);
  const stream = new URL(buyerRoom.body.streamUrl);
  check("the copy needs its signed link", (await openLink(buyerRoom.body.streamUrl)).status === 200 && (await app.request(stream.pathname)).status === 403);
  check("a pinned comment", (await brand.post(`/v1/reviews/${token}/comments`, { timeSec: 3.24, text: "ตัวหนังสือเล็กไป", tag: "caption" })).body.comment?.timeSec === 3.2);
  check("the creator cannot approve their own draft", (await creator.post(`/v1/reviews/${token}/approve`)).status === 403);
  const changes = await brand.post(`/v1/reviews/${token}/changes`);
  check("asking for changes uses one round", changes.body.order?.status === "revision_requested" && changes.body.order.revisionsLeft === 1, changes.body);
  const preview2 = await file(`edity/previews/${creator.id}/wm2.mp4`, "video/mp4", "WATERMARKED 2");
  const v2 = await creator.post(`/v1/reviews/${rev.body.review.id}/version`, { videoId: vid.id, previewUrl: preview2 });
  check("the next version is round 2 at the same address", v2.body.review?.round === 2 && v2.body.review.token === token, v2.body);
  const approved = await brand.post(`/v1/reviews/${token}/approve`);
  check("approving opens the real file", approved.body.order?.status === "draft_approved" && approved.body.downloadUrl?.includes("/videos/"), approved.body);
  check("a clip in a review link cannot be deleted", (await creator.del(`/v1/hub/videos/${vid.id}`)).status === 400);

  section("finishing the order");
  check("a post link finishes the creator's part", (await act(creator, "submit_post", { link: "https://www.tiktok.com/@x/video/1" })).body.order?.status === "posted");
  check("the Spark Ads code is kept", (await act(creator, "submit_spark_code", { sparkCode: "#abc" })).body.order?.sparkCode === "#abc");
  check("nothing is owed before the buyer confirms", !(await sql`select 1 from payouts where ref = ${`order:${o.id}`}`).length);
  await Promise.all([act(brand, "confirm_post"), act(brand, "confirm_post")]);
  const [owed] = await sql`select * from payouts where ref = ${`order:${o.id}`}`;
  check("the creator is owed once: 2000 - 100 + 200", owed?.net_thb === 2100 && owed.gross_thb === 2415 && owed.fee_thb === 315, owed);
  check("the creator sees it in finance", (await creator.get("/v1/hub/finance/summary")).body.payouts?.some((x: any) => x.netThb === 2100 && x.status === "pending"));
  check("paying out needs a reference", (await admin.post(`/v1/admin/money/payouts/${owed.id}/paid`, {})).status === 400);
  check("paying out with 3% withheld", (await admin.post(`/v1/admin/money/payouts/${owed.id}/paid`, { transferRef: "KTB123456", whtThb: 63 })).status === 200 && (await admin.post(`/v1/admin/money/payouts/${owed.id}/paid`, { transferRef: "KTB123456" })).status === 400);
  check("the buyer reviews the creator", (await brand.post(`/v1/market/orders/${o.id}/review`, { rating: 5, text: "งานดี ส่งตรงเวลา" })).status === 200);

  section("a dispute");
  const ord2 = (await brand.post("/v1/market/orders", { serviceId })).body.order;
  await buyNow(brand, "order", ord2.id);
  await brand.post(`/v1/market/orders/${ord2.id}/actions`, { action: "dispute", note: "ครีเอเตอร์ไม่ตอบข้อความเลยสามสัปดาห์" });
  const look = await admin.get(`/v1/admin/money/orders/${ord2.id}`);
  check("an admin can read the order behind it, without contact details", look.body.order?.id === ord2.id && look.body.order.messages.length > 0 && !("contact" in look.body), look.body);
  check("that look is logged", (await admin.get("/v1/admin/actions")).body.items?.some((a: any) => a.action === "order" && a.detail.order === ord2.id));
  check("nobody else can open it there", (await brand.get(`/v1/admin/money/orders/${ord2.id}`)).status === 403);
  check("an admin sees the dispute", (await admin.get("/v1/admin/money")).body.disputes?.some((d: any) => d.id === ord2.id));
  check("refunding needs a reason both sides read", (await admin.post(`/v1/admin/money/orders/${ord2.id}/settle`, { outcome: "refund", note: "" })).status === 400);
  await admin.post(`/v1/admin/money/orders/${ord2.id}/settle`, { outcome: "refund", note: "ครีเอเตอร์ไม่ส่งงานตามกำหนดและไม่ตอบกลับ" });
  const [rp] = await sql`select id, refund_thb, refunded_thb, amount_thb from payment_orders where refs @> jsonb_build_array(${ord2.id}::text) and status = 'paid'`;
  check("the buyer is owed the full amount back", rp?.refund_thb === rp?.amount_thb && rp.refunded_thb === 0, rp);
  check("no payout for a refunded order", !(await sql`select 1 from payouts where ref = ${`order:${ord2.id}`}`).length);
  check("the refund is marked done once", (await admin.post(`/v1/admin/money/payments/${rp.id}/refunded`, { ref: "BACK123" })).status === 200 && (await admin.post(`/v1/admin/money/payments/${rp.id}/refunded`, { ref: "BACK123" })).status === 400);

  section("a deal link for the creator's own client");
  const deal = (await creator.post("/v1/market/deals", { title: "รีวิวร้านกาแฟ", price: 3000, days: 5, clientName: "ร้านกาแฟ" })).body.deal;
  check("the client sees the deal without an account", (await call(null, "GET", `/v1/market/deals/${deal.token}`)).body.deal?.price === 3000);
  check("the creator cannot accept it", (await creator.post(`/v1/market/deals/${deal.token}/accept`)).status === 400);
  const client = await person("client", "brand");
  const dealOrder = await client.post(`/v1/market/deals/${deal.token}/accept`);
  check("a client the creator brought pays no fee; the creator pays 2%", dealOrder.body.order?.buyerFee === 0 && dealOrder.body.order.creatorFee === 60 && dealOrder.body.order.isByoc, dealOrder.body);
  check("nobody else can take the same deal", (await stranger.post(`/v1/market/deals/${deal.token}/accept`)).status === 400);

  section("a campaign for several creators");
  const camp = (await brand.post("/v1/employer/campaigns", { title: "รีวิวเซรั่มเดือนมกราคม", productName: "เซรั่ม", goal: "ugc_ads", budgetPerCreator: 1000, creatorsWanted: 3, publish: true, sparkAdsDays: 90, brandName: "แบรนด์ของคนอื่น", brief: { product: "เซรั่ม", sellingPoints: ["ซึมไว", "ไม่มีน้ำหอม"], bannedClaims: ["หายขาด"], mustShow: "เนื้อเซรั่มบนมือ", lengthSec: 30 } })).body.campaign;
  check("a campaign with a public post", !!camp?.id && !!camp.jobId, camp);
  const post = (await sql`select body, brand_name from jobs where id = ${camp.jobId}`)[0];
  check("the public post says what the brief says", ["ซึมไว", "ไม่มีน้ำหอม", "หายขาด", "เนื้อเซรั่มบนมือ", "30 วินาที"].every((x) => post.body.includes(x)), post);
  check("another brand's name on a campaign needs the Agency plan", post.brand_name !== "แบรนด์ของคนอื่น" && camp.brandName === post.brand_name, post);
  check("the campaign says its post takes applications", (await brand.get(`/v1/employer/campaigns/${camp.id}`)).body.campaign?.jobOpen === true);
  check("the free plan stops at 5 creators", (await brand.post("/v1/employer/campaigns", { title: "ใหญ่เกินแผน", goal: "ugc_ads", budgetPerCreator: 1000, creatorsWanted: 50 })).body.campaign?.creatorsWanted === 5);
  const [demo] = await sql`select id from creators where demo and user_id is null and status = 'published' limit 1`;
  const inv = await brand.post(`/v1/employer/campaigns/${camp.id}/invite`, { creatorIds: [creatorId, creatorId2, demo.id], note: "ชอบคลิปของคุณ" });
  check("three invitations", inv.body.invited === 3, inv.body);
  check("inviting again adds nobody", (await brand.post(`/v1/employer/campaigns/${camp.id}/invite`, { creatorIds: [creatorId] })).body.invited === 0);
  check("another employer cannot see it", (await stranger.get(`/v1/employer/campaigns/${camp.id}`)).status === 404);
  const invites = (await creator.get("/v1/hub/invites")).body.items;
  check("the creator sees the invitation and no account ids", invites?.length === 1 && !JSON.stringify(invites).includes(brand.id), invites);
  check("the invitation carries the whole brief", invites[0].campaign.brief?.bannedClaims?.[0] === "หายขาด" && invites[0].campaign.details.includes("ซึมไว") && invites[0].fixedPrice === false, invites[0]);
  const members = async () => (await brand.get(`/v1/employer/campaigns/${camp.id}`)).body.members as any[];
  const m1 = (await members()).find((m) => m.creator.id === creatorId);
  check("hiring before the answer is refused", (await brand.post(`/v1/employer/campaigns/${camp.id}/members/${m1.id}/hire`)).status === 400);
  check("someone else cannot answer", (await creator2.post(`/v1/hub/invites/${invites[0].id}`, { accept: true })).status === 404);
  await creator.post(`/v1/hub/invites/${invites[0].id}`, { accept: true, price: 1200 });
  const inv2 = (await creator2.get("/v1/hub/invites")).body.items[0];
  await creator2.post(`/v1/hub/invites/${inv2.id}`, { accept: true });
  const ids: string[] = [];
  for (const m of await members()) if (m.creator.id !== demo.id) ids.push((await brand.post(`/v1/employer/campaigns/${camp.id}/members/${m.id}/hire`)).body.order?.id);
  check("two orders from two hires", ids.filter(Boolean).length === 2, ids);
  const campPay = await brand.post("/v1/payments/checkout", { kind: "campaign", itemId: camp.id });
  check("one payment for the whole campaign: (1200 + 60) + (1000 + 50)", campPay.body.payment?.amountThb === 2310, campPay.body);
  slipAnswer = bankSays(2310);
  await brand.post(`/v1/payments/${campPay.body.payment.id}/slip`, { slipUrl: await slip(brand) });
  const st = await sql`select status, price, creator_fee, needs_post from orders where id in ${sql(ids)} order by price`;
  check("both orders started; fees 10% and 5% (Pro)", st.every((r) => r.status === "in_progress" && r.needs_post === false) && st[0].creator_fee === 100 && st[1].creator_fee === 60, st);
  check("the tracker shows the product on its way", (await brand.post(`/v1/market/orders/${ids[0]}/actions`, { action: "set_tracking", trackingNo: "TH123", carrier: "Flash" })).status === 200 && (await members()).some((m) => m.status === "shipped" && m.order.trackingNo === "TH123"));
  const hiredBy = ids[0] === (await sql`select id from orders where creator_id = ${creatorId} and campaign_id = ${camp.id}`)[0].id ? creator : creator2;
  await hiredBy.post(`/v1/market/orders/${ids[0]}/actions`, { action: "confirm_received" });
  check("the deadline starts when the product arrives", !!(await sql`select due_at from orders where id = ${ids[0]}`)[0].due_at);
  await hiredBy.post(`/v1/market/orders/${ids[0]}/actions`, { action: "submit_draft", link: "https://example.com/draft" });
  await brand.post(`/v1/market/orders/${ids[0]}/actions`, { action: "approve_draft" });
  check("an ad-only clip is finished when the draft is approved", (await sql`select status from orders where id = ${ids[0]}`)[0].status === "completed");

  section("a prepaid pack");
  await buyNow(brand, "ugc_pack", "starter5");
  const packs = (await brand.get("/v1/employer/packs")).body;
  const mine = packs.orders?.[0];
  check("the pack is there with 5 clips", mine?.clipsTotal === 5 && !("paymentId" in mine), packs.orders);
  const pc = (await brand.post("/v1/employer/campaigns", { title: "แคมเปญจากแพ็ก", productName: "เซรั่ม", packOrderId: mine.id, budgetPerCreator: 99999, sparkAdsDays: 365 })).body.campaign;
  check("the pack fixes the price and the ad rights", pc?.budgetPerCreator === 1500 && pc.sparkAdsDays === 30, pc);
  check("one pack, one campaign", (await brand.post("/v1/employer/campaigns", { title: "อีกแคมเปญ", packOrderId: mine.id })).status === 400);
  await brand.post(`/v1/employer/campaigns/${pc.id}/invite`, { creatorIds: [creatorId2] });
  const pinv = (await creator2.get("/v1/hub/invites")).body.items.find((x: any) => x.campaign.id === pc.id);
  await creator2.post(`/v1/hub/invites/${pinv.id}`, { accept: true, price: 9000 });
  const pm = (await brand.get(`/v1/employer/campaigns/${pc.id}`)).body.members[0];
  const hired = await brand.post(`/v1/employer/campaigns/${pc.id}/members/${pm.id}/hire`);
  check("hired at the pack's price, already paid", hired.body.order?.price === 1500 && hired.body.order.status === "in_progress" && hired.body.order.buyerFee === 0, hired.body);
  check("one clip used", (await brand.get("/v1/employer/packs")).body.orders[0].clipsUsed === 1);
  await creator2.post(`/v1/market/orders/${hired.body.order.id}/actions`, { action: "submit_draft", link: "https://example.com/d" });
  await brand.post(`/v1/market/orders/${hired.body.order.id}/actions`, { action: "approve_draft" });
  const [pp] = await sql`select gross_thb, net_thb from payouts where ref = ${`order:${hired.body.order.id}`}`;
  check("the creator gets 1500 - 10% out of the pack's 1980", pp?.net_thb === 1350 && pp.gross_thb === 1980, pp);

  const pcPost = (await brand.patch(`/v1/employer/campaigns/${pc.id}`, { publish: true })).body.campaign;
  const pjob = (await creator.get(`/v1/market/jobs/${pcPost.jobId}`)).body.job;
  check("the pack's post names the price", pjob?.fixedPrice === 1500, pjob);
  const pitch = "จะรีวิวแบบใช้จริงเจ็ดวัน เปิดด้วยเนื้อเซรั่มบนมือก่อนหนึ่งช็อต";
  check("an offer at another price is refused on a pack", (await creator.post(`/v1/market/jobs/${pcPost.jobId}/proposals`, { message: pitch, price: 9000, days: 5 })).status === 400);
  const offer = await creator.post(`/v1/market/jobs/${pcPost.jobId}/proposals`, { message: pitch, price: 1500, days: 99999 });
  check("days are kept within 90", offer.body.proposal?.days === 90, offer.body);

  section("terms that change after a yes, and the plan's limit");
  const c3 = (await brand.post("/v1/employer/campaigns", { title: "เปลี่ยนเงื่อนไขทีหลัง", productName: "เซรั่ม", goal: "awareness", budgetPerCreator: 1000, creatorsWanted: 5, publish: true })).body.campaign;
  const o3 = (await creator.post(`/v1/market/jobs/${c3.jobId}/proposals`, { message: pitch, price: 1000, days: 5 })).body.proposal;
  check("editing only the brief asks nobody again", (await brand.patch(`/v1/employer/campaigns/${c3.id}`, { title: "เปลี่ยนเงื่อนไขทีหลัง 2" })).body.askedAgain === 0);
  check("new terms ask again", (await brand.patch(`/v1/employer/campaigns/${c3.id}`, { sparkAdsDays: 365, agreementText: "ห้ามรับงานคู่แข่ง 1 ปี" })).body.askedAgain === 1);
  check("the old yes cannot be hired", (await brand.post(`/v1/market/jobs/${c3.jobId}/proposals/${o3.id}/accept`)).status === 400);
  const again = (await creator.get("/v1/hub/invites")).body.items.find((x: any) => x.campaign.id === c3.id);
  check("the creator sees the new terms and why", again?.status === "invited" && again.campaign.sparkAdsDays === 365 && again.note.includes("แก้เงื่อนไข"), again);
  await creator.post(`/v1/hub/invites/${again.id}`, { accept: true, price: 2500 });
  const hired3 = await brand.post(`/v1/market/jobs/${c3.jobId}/proposals/${o3.id}/accept`);
  check("hired at the new price and terms", hired3.body.order?.price === 2500 && hired3.body.order.sparkAdsDays === 365 && hired3.body.order.termsText.includes("ห้ามรับงานคู่แข่ง"), hired3.body);
  const crowd = await sql`select id from creators where demo and user_id is null and status = 'published' limit 5`;
  // four invited, and one more who applied to the public post: applying was never counted
  const asked = await brand.post(`/v1/employer/campaigns/${c3.id}/invite`, { creatorIds: crowd.slice(0, 4).map((x) => x.id) });
  check("four more are invited", asked.body.invited === 4, asked.body);
  await sql`insert into campaign_members (id, campaign_id, creator_id, status, message) values (${`cmem_x${run}`}, ${c3.id}, ${crowd[4].id}, 'applied', '')`;
  const codes: number[] = [];
  for (const m of (await brand.get(`/v1/employer/campaigns/${c3.id}`)).body.members.filter((m: any) => !m.orderId)) codes.push((await brand.post(`/v1/employer/campaigns/${c3.id}/members/${m.id}/hire`)).status);
  check("the free plan hires five, not six", codes.join() === "200,200,200,200,402", codes);

  section("a client's brand on an agency campaign");
  const ac = (await agency.post("/v1/employer/campaigns", { title: "งานของลูกค้า", brandName: "แบรนด์ลูกค้า", goal: "awareness", budgetPerCreator: 1000, publish: true })).body.campaign;
  const own = (await agency.post("/v1/employer/campaigns", { title: "งานของเอเจนซีเอง", goal: "awareness", budgetPerCreator: 1000, publish: true })).body.campaign;
  await agency.put("/v1/employer/profile", { name: "เอเจนซีชื่อใหม่" });
  const names = Object.fromEntries((await sql`select id, brand_name from jobs where id in ${sql([ac.jobId, own.jobId])}`).map((r) => [r.id, r.brand_name]));
  check("a rename leaves the client's name alone", names[ac.jobId] === "แบรนด์ลูกค้า" && names[own.jobId] === "เอเจนซีชื่อใหม่", names);

  section("a review link outside an order");
  const freeCreator = await person("free", "creator");
  await freeCreator.get("/v1/auth/me");
  const fclip = await file(`edity/videos/${freeCreator.id}/a.mp4`, "video/mp4", "REAL 2");
  const fv = (await freeCreator.post("/v1/hub/videos", { url: fclip, title: "คลิปทดลอง", duration: 10, width: 1080, height: 1920 })).body.video;
  const wm = () => file(`edity/previews/${freeCreator.id}/p.mp4`, "video/mp4", "WM");
  check("a short password is refused", (await freeCreator.post("/v1/reviews", { videoId: fv.id, previewUrl: await wm(), accessMode: "password", password: "123" })).status === 400);
  const link = (await freeCreator.post("/v1/reviews", { videoId: fv.id, previewUrl: await wm(), accessMode: "password", password: "kafae-2026", expiresDays: 7 })).body.review;
  check("the link is made", !!link?.token, link);
  check("a free account gets one link a month", (await freeCreator.post("/v1/reviews", { videoId: fv.id, previewUrl: await wm() })).status === 402);
  const locked = await call(null, "GET", `/v1/reviews/${link.token}`);
  check("locked: no clip, no title", locked.body.locked === "password" && !JSON.stringify(locked.body).includes("คลิปทดลอง"), locked.body);
  check("a wrong password", (await call(null, "POST", `/v1/reviews/${link.token}/unlock`, { password: "wrong-one" })).status === 403);
  const open = await call(null, "POST", `/v1/reviews/${link.token}/unlock`, { password: "kafae-2026" });
  check("the right password opens it and gives a pass", !!open.body.pass && !!open.body.room?.streamUrl, open.body);
  check("comments need the pass", (await call(null, "POST", `/v1/reviews/${link.token}/comments`, { text: "x", authorName: "ลูกค้า" })).status === 403);
  const withPass = { "x-review-pass": open.body.pass as string };
  check("with the pass a guest comments", (await call(null, "POST", `/v1/reviews/${link.token}/comments`, { text: "สวยแล้ว", authorName: "ลูกค้า", timeSec: 1 }, withPass)).status === 200);
  const guestOk = await call(null, "POST", `/v1/reviews/${link.token}/approve`, { name: "ลูกค้า" }, withPass);
  check("a guest's approval does not open the real file", !!guestOk.body.review?.approvedAt && !guestOk.body.downloadUrl, guestOk.body);
  await freeCreator.post(`/v1/reviews/${link.id}/release`);
  check("the owner releases it after being paid", !!(await call(null, "GET", `/v1/reviews/${link.token}`, undefined, withPass)).body.downloadUrl);
  await freeCreator.patch(`/v1/reviews/${link.id}`, { accessMode: "password", password: "new-password" });
  check("a new password ends old passes", (await call(null, "GET", `/v1/reviews/${link.token}`, undefined, withPass)).body.locked === "password");
  for (let i = 0; i < 16; i++) await call(null, "POST", `/v1/reviews/${link.token}/unlock`, { password: `guess-${i}` }, { ip: "10.9.9.9" });
  check("guessing is stopped", (await call(null, "POST", `/v1/reviews/${link.token}/unlock`, { password: "new-password" }, { ip: "10.9.9.9" })).status === 429);
  await sql`update review_links set expires_at = now() - interval '1 minute' where id = ${link.id}`;
  check("an ended link", (await call(null, "GET", `/v1/reviews/${link.token}`)).body.locked === "expired");

  section("media kit");
  const kit = await call(null, "GET", `/v1/mediakit/c${run}`);
  check("the public page has no account id or email", kit.status === 200 && !JSON.stringify(kit.body).includes(creator.id) && !JSON.stringify(kit.body).includes("@example.test"), kit.body);
  check("a draft profile is not public", (await call(null, "GET", `/v1/mediakit/${(await sql`select handle from creators where user_id = ${freeCreator.id}`)[0].handle}`)).status === 404);
  for (let i = 0; i < 3; i++) await call(null, "POST", `/v1/mediakit/c${run}/event`, { action: "view" });
  await brand.post(`/v1/mediakit/c${run}/event`, { action: "view" });
  const radar = (await creator.get("/v1/mediakit/hub/radar")).body;
  check("three visits from one person count once", radar.views30d === 2, radar);
  check("a brief inquiry arrives as a deal", (await call(null, "POST", `/v1/mediakit/c${run}/inquire`, { brandName: "แบรนด์ใหม่", contact: "line: newbrand", budget: 5000, message: "สนใจ 3 คลิป" })).status === 200);
  const planner = (await creator.get("/v1/hub/planner")).body;
  const lead = planner.items?.find((i: any) => i.brand === "แบรนด์ใหม่");
  check("at the first stage, with nothing assumed about tax", lead?.crmStage === "lead" && lead.whtPct === undefined && lead.pay === "none", lead);

  section("finance");
  const item = (await creator.post("/v1/hub/planner/items", { kind: "job", title: "งานตรง", brand: "ร้าน A", amount: 10000, pay: "waiting", status: "posted", whtPct: 3, postedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() })).body.item;
  check("a planner job", !!item?.id, item);
  let fin = (await creator.get("/v1/hub/finance/summary")).body;
  check("20 days unpaid is a reminder", fin.overdue15?.some((x: any) => x.id === item.id) && fin.pendingThb >= 10000, fin);
  await creator.patch(`/v1/hub/planner/items/${item.id}`, { pay: "paid" });
  fin = (await creator.get("/v1/hub/finance/summary")).body;
  check("paid: 10,000 gross, 300 withheld", fin.grossThb === 10000 && fin.whtThb === 300 && fin.netThb === 9700 && fin.byBrand.some((b: any) => b.brand === "ร้าน A" && b.avgPayDays === 20), fin);
  check("a Buddhist tax year is understood", (await creator.patch(`/v1/hub/planner/items/${item.id}`, { taxYear: 2568 })).body.item?.taxYear === 2025 && (await creator.get("/v1/hub/finance/summary?year=2025")).body.grossThb === 10000);
  const doc = await file(`edity/docs/${creator.id}/tawi.pdf`, "application/pdf");
  const withDoc = await creator.patch(`/v1/hub/planner/items/${item.id}`, { taxDocUrl: doc });
  check("a tax paper opens through a signed link", /[?&]sig=/.test(withDoc.body.item?.taxDocUrl ?? ""), withDoc.body);
  check("saving the signed link back keeps it", (await creator.patch(`/v1/hub/planner/items/${item.id}`, { taxDocUrl: withDoc.body.item.taxDocUrl, notes: "x" })).status === 200);
  check("someone else's paper cannot be attached", (await creator.patch(`/v1/hub/planner/items/${item.id}`, { taxDocUrl: await slip(brand) })).status === 400);
  check("a wrong tax id is refused", (await creator.put("/v1/hub/finance/tax-info", { fullName: "ทดสอบ", taxId: "123" })).status === 400);
  check("the free plan sees totals, not documents", (await freeCreator.get("/v1/hub/finance/summary")).body.byMonth?.length === 0);

  section("style packs and templates");
  const dna = { summary: "ตัดไว ซับใหญ่", pacing: "fast" };
  const style = await creator.post("/v1/me/memory/styles", { name: "สไตล์ไว", sourceName: "clip", dna });
  const styleId = style.body.styles?.find((s: any) => s.name === "สไตล์ไว")?.id;
  check("a style is saved", !!styleId, style.body);
  check("a price outside 99-299 is refused", (await creator.post("/v1/style-packs", { styleProfileId: styleId, title: "แพ็กไว", price: 50 })).status === 400);
  check("a paid pack must show a sample", (await creator.post("/v1/style-packs", { styleProfileId: styleId, title: "แพ็กไว", price: 149 })).status === 400);
  const sample = await file(`edity/images/${creator.id}/s.jpg`, "image/jpeg");
  const sp = (await creator.post("/v1/style-packs", { styleProfileId: styleId, title: "แพ็กไว", price: 149, sampleAfter: sample })).body.pack;
  const packClip = await file(`edity/videos/${creator.id}/pack.mp4`, "video/mp4", "PACK");
  const pv = (await creator.post("/v1/hub/videos", { url: packClip, title: "ตัวอย่างแพ็ก", duration: 8, width: 1080, height: 1920 })).body.video;
  await creator.patch(`/v1/style-packs/${sp.id}`, { sampleAfter: packClip });
  const keep = await creator.del(`/v1/hub/videos/${pv.id}`);
  check("a clip on show in a style pack cannot be deleted", keep.status === 400 && String(keep.body.error).includes("แพ็กไว"), keep.body);
  const feed = (await stranger.get("/v1/style-packs")).body.items.find((x: any) => x.id === sp.id);
  check("the feed does not give the style away", !!feed && !feed.dna && feed.owned === false, feed);
  check("a paid pack cannot be claimed", (await stranger.post(`/v1/style-packs/${sp.id}/claim`)).status === 400);
  await buyNow(stranger, "style_pack", sp.id);
  check("bought: in the buyer's styles, 25% to Edity", (await sql`select 1 from style_profiles where user_id = ${stranger.id} and pack_id = ${sp.id}`).length === 1 && (await sql`select net_thb from payouts where source = 'style_pack' and user_id = ${creator.id}`)[0]?.net_thb === 112);
  check("a pack people have is only taken off sale", (await creator.del(`/v1/style-packs/${sp.id}`)).body.deleted === false);
  const [tp] = await sql`
    insert into templates ${sql({ id: `tpl_${run}`, title: "เทมเพลตเสียเงิน", description: "", category: "product", tags: sql.json([]), aspect_ratio: "9:16", duration: 10, slot_count: 1, spec: sql.json({ music: "none", filterPreset: "none", slots: [{ label: "เปิดกล่อง", hint: "ถ่ายใกล้", duration: 2, transition: "none", motion: "punch-in" }], texts: [{ slot: 0, offset: 0.4, duration: 1.2, text: "ของมาแล้ว", preset: "pop", position: "top", animationIn: "pop", highlights: ["ของ"] }], sfx: [{ slot: 0, offset: 0.4, id: "whoosh" }], stickers: [] }), cover: "/x.jpg", author_id: creator2.id, author_name: "c2", author_handle: "c2", price: 99, uses: 0, saves: 0, source: "community", status: "published" } as never)} returning id`;
  const shown = (await stranger.get(`/v1/templates/${tp.id}`)).body.template;
  const paidFor = (await creator.get(`/v1/templates/${tp.id}`)).body.template;
  check("a paid template shows what to film, not how it is cut", shown.owned === false && shown.spec.slots[0].label === "เปิดกล่อง" && shown.spec.texts[0].text === "ของมาแล้ว" && shown.spec.sfx.length === 1 && !/punch-in|whoosh|0\.4|"pop"/.test(JSON.stringify(shown.spec)), shown.spec);
  check("nor in the list, to a visitor", (await call(null, "GET", "/v1/templates?sort=new")).body.items.filter((t: any) => t.id === tp.id && !/punch-in|whoosh/.test(JSON.stringify(t.spec))).length === 1);
  check("Pro sees all of it", paidFor.owned === true && paidFor.spec.sfx[0].id === "whoosh", paidFor.spec);
  check("a paid template needs Pro or credits", (await stranger.post(`/v1/templates/${tp.id}/use`)).status === 402 && (await creator.post(`/v1/templates/${tp.id}/use`)).status === 200);
  await stranger.get("/v1/auth/me");
  const sc = await credits(stranger);
  await Promise.all([stranger.post(`/v1/templates/${tp.id}/unlock-credits`), stranger.post(`/v1/templates/${tp.id}/unlock-credits`)]);
  check("unlocking twice costs 12 once", (await credits(stranger)) === sc - 12 && (await stranger.post(`/v1/templates/${tp.id}/use`)).status === 200, { sc, now: await credits(stranger) });
  check("the old free purchase is gone", (await stranger.post(`/v1/templates/${tp.id}/purchase`)).status === 404);
  for (let i = 0; i < 3; i++) await creator.post(`/v1/templates/${tp.id}/export`);
  await stranger.post(`/v1/templates/${tp.id}/export`);
  check("one Pro member counts once a month for royalties", (await sql`select count(*)::int as n from template_exports where template_id = ${tp.id}`)[0].n === 1);
  await sql`update template_exports set month = '2020-01' where template_id = ${tp.id}`;
  await sql`delete from payouts where ref like 'royalty:2020-01:%'`;
  // a second Pro member opens nine templates of one friend: worth one member, as the first
  const farmer = await person("farmer", "creator");
  for (let i = 0; i < 9; i++) {
    const tid = `tpl_f${i}_${run}`;
    await sql`insert into templates select (jsonb_populate_record(t, jsonb_build_object('id', ${tid}::text, 'author_id', ${stranger.id}::text))).* from templates t where id = ${tp.id}`;
    await sql`insert into template_exports (template_id, user_id, month) values (${tid}, ${farmer.id}, '2020-01')`;
  }
  const shares = (await admin.get("/v1/admin/money/royalties?month=2020-01")).body;
  check("royalties: each member counts the same, however many templates", shares.exports === 10 && shares.authors.length === 2 && shares.authors.every((a: any) => Math.abs(a.share - 0.5) < 1e-9), shares);
  check("a month's royalties are shared once", (await admin.post("/v1/admin/money/royalties", { month: "2020-01", poolThb: 300 })).status === 200 && (await admin.post("/v1/admin/money/royalties", { month: "2020-01", poolThb: 300 })).status === 400);

  section("invite a friend");
  const ref = (await creator.get("/v1/referrals/me", { origin: "http://localhost:3000" })).body;
  check("a link to this web app", ref.link === `http://localhost:3000/auth/sign-up?ref=${ref.code}`, ref);
  check("not with your own code", (await creator.post("/v1/referrals/claim", { code: ref.code })).status === 400);
  const old = await person("old", "brand", { ageDays: 40 });
  check("not for an old account", (await old.post("/v1/referrals/claim", { code: ref.code })).status === 400);
  const unverified = await person("unverified", "brand", { verified: false });
  check("nothing before the email is verified", (await unverified.post("/v1/referrals/claim", { code: ref.code })).body.rewardedCredits === 0);
  const r0 = await credits(creator);
  const friends = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((i) => person(`friend${i}`, "brand")));
  await Promise.all(friends.map((f) => f.post("/v1/referrals/claim", { code: ref.code })));
  check("seven friends at once pay for five", (await credits(creator)) === r0 + 250, { r0, now: await credits(creator) });

  section("see 15 seconds before paying");
  const broke = await person("broke", "creator");
  await broke.get("/v1/auth/me");
  check("not while there are credits", (await broke.post("/v1/ai/preview", {}, { "x-edity-run": "run_preview_1" })).status === 400);
  await sql`update users set credits = 0 where id = ${broke.id}`;
  check("offered at zero credits", (await broke.get("/v1/ai/preview")).body.available === true);
  check("a paid run is refused at zero", (await broke.post("/v1/ai/jobs", { kind: "plan", body: {} }, { "x-edity-run": "run_normal_1" })).status !== 200);
  check("the preview opens", (await broke.post("/v1/ai/preview", {}, { "x-edity-run": "run_preview_1" })).status === 200);
  check("once a month", (await broke.post("/v1/ai/preview", {}, { "x-edity-run": "run_preview_2" })).status === 402);
  const { allow, charge, Meter } = await import("../src/lib/credits");
  const { PREVIEW_MAX_USD } = await import("../src/lib/pricing");
  const brokeUser = { id: broke.id, credits: 0, status: "standard" } as never;
  const okRun = await allow(brokeUser, "run_preview_1").then(() => true, () => false);
  const meter = new Meter();
  meter.addUsd(PREVIEW_MAX_USD, "gemini-test");
  await charge(broke.id, { kind: "plan", meter, runId: "run_preview_1" });
  check("its calls are free", okRun && (await credits(broke)) === 0 && (await sql`select free from credit_ledger where run_id = 'run_preview_1' and user_id = ${broke.id}`)[0].free === true);
  check("and end at the cost limit", await allow(brokeUser, "run_preview_1").then(() => false, () => true));
  await sql`update credit_ledger set cost_usd = 0.01 where run_id = 'run_preview_1' and user_id = ${broke.id}`;
  const inTime = await allow(brokeUser, "run_preview_1").then(() => true, () => false);
  await sql`update preview_runs set created_at = now() - interval '3 hours' where run_id = 'run_preview_1'`;
  check("and after two hours, with no way round", inTime && (await allow(brokeUser, "run_preview_1").then(() => "open", (e) => e.status)) === 402);

  section("an edit that goes on after the app was closed");
  {
    const { startFakeAI } = await import("./fake-ai.mjs");
    const ai = startFakeAI(AI_PORT, { delay: 60 });
    process.env.GEMINI_API_KEY = "local-simulated";
    const { JOB_KEEP_DAYS } = await import("../src/ai/jobs");
    const maker = await person("maker", "creator");
    const other = await person("other", "creator");
    await Promise.all([maker.get("/v1/auth/me"), other.get("/v1/auth/me")]);
    const runId = `run_${run}_resume`;
    const at = (step: string, project = "prj_one", r = runId) => ({ "x-edity-run": r, "x-edity-step": step, "x-edity-project": project });
    const ask = { prompt: "ตัดช่วงเงียบ", context: {} };
    const jobsOf = async (p: Person, q = "") => (await p.get(`/v1/ai/jobs${q}`)).body as { jobs: any[]; keepDays: number; nextBefore?: string };
    const booked = async (p: Person) => Number((await sql`select count(*)::int as n from credit_ledger where user_id = ${p.id} and ref like 'job:%'`)[0].n);

    check("the status says an edit can go on", (await call(null, "GET", "/v1/ai/status")).body.resume === true);
    const preflight = await app.request("/v1/ai/refine", { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-method": "POST", "access-control-request-headers": "x-edity-step,x-edity-project" } });
    check("a browser may name the step", /x-edity-step/i.test(preflight.headers.get("access-control-allow-headers") ?? "") && /x-edity-project/i.test(preflight.headers.get("access-control-allow-headers") ?? ""));

    const before = await credits(maker);
    const one = await maker.post("/v1/ai/refine", ask, at("refine"));
    const paid = before - (await credits(maker));
    check("a step runs and is booked", one.status === 200 && !!one.body.brief?.refinedPrompt && (await booked(maker)) === 1 && paid > 0, { one, paid });
    const again = await maker.post("/v1/ai/refine", ask, at("refine"));
    check("asking again gives the same answer, not a second call", again.status === 200 && isDeepStrictEqual(again.body, one.body) && ai.state.calls.refine === 1, { again: again.status, calls: ai.state.calls });
    check("and costs nothing more", (await booked(maker)) === 1 && before - (await credits(maker)) === paid);

    const listed = (await jobsOf(maker)).jobs;
    const job = listed[0];
    check("my jobs", listed.length === 1 && job.kind === "refine" && job.status === "done" && job.runId === runId && job.step === "refine" && job.projectId === "prj_one" && job.credits === paid && job.free === false && job.resultPath === `/v1/ai/jobs/${job.id}`, listed);
    check("kept for a week", (await jobsOf(maker)).keepDays === 7 && Date.parse(job.expiresAt) - Date.parse(job.createdAt) === 7 * 86_400_000, job);
    check("without the result itself", !("result" in job));
    check("the reference opens it", isDeepStrictEqual((await maker.get(job.resultPath)).body.result, one.body));
    check("not for anyone else", (await jobsOf(other)).jobs.length === 0 && (await other.get(job.resultPath)).status === 404 && (await other.del(job.resultPath)).status === 404);
    check("not signed out", (await call(null, "GET", "/v1/ai/jobs")).status === 401);
    const theirs = await other.post("/v1/ai/refine", ask, at("refine"));
    check("the same names on another account are another job", theirs.status === 200 && ai.state.calls.refine === 2 && (await jobsOf(maker)).jobs.length === 1);

    const twice = await Promise.all([1, 2, 3].map(() => maker.post("/v1/ai/plan", { brief: {}, understanding: [], project: {} }, at("plan"))));
    const waits = twice.filter((r) => r.status === 409);
    check("the same step three times at once runs once", ai.state.calls.plan === 1 && twice.filter((r) => r.status === 200).length === 1 && waits.every((r) => r.body.code === "running" && /^job_/.test(r.body.id)), twice.map((r) => r.status));
    check("the others find it by its id", waits.length === 2 && (await maker.get(`/v1/ai/jobs/${waits[0].body.id}`)).body.status === "done" && (await booked(maker)) === 2);

    ai.state.fail.review = true;
    const costBefore = await credits(maker);
    const bad = await maker.post("/v1/ai/review", { brief: {}, understanding: [], script: {} }, at("review"));
    ai.state.fail.review = false;
    const failedJob = (await jobsOf(maker)).jobs[0];
    check("a failed step is listed and free", bad.status >= 400 && failedJob.status === "failed" && !!failedJob.error && failedJob.errorStatus === bad.status && failedJob.credits === 0 && !failedJob.resultPath && (await credits(maker)) === costBefore, { bad, failedJob });
    const good = await maker.post("/v1/ai/review", { brief: {}, understanding: [], script: { version: 1 } }, at("review"));
    check("and can be tried again", good.status === 200 && (await jobsOf(maker)).jobs[0].status === "done" && (await booked(maker)) === 3, good);
    check("a step without a run is not kept", (await maker.post("/v1/ai/refine", ask, { "x-edity-step": "refine" })).status === 200 && (await jobsOf(maker)).jobs.length === 4);

    // the queue: an app that was closed asks for its steps again
    const row = async (o: { kind?: string; step?: string | null; status?: string; age?: string; idle?: string; direct?: boolean; r?: string; project?: string }) => {
      const id = `job_${randomBytes(18).toString("base64url")}`;
      await sql`insert into ai_jobs (id, user_id, kind, status, run_id, step, project_id, direct, result, created_at, updated_at)
        values (${id}, ${maker.id}, ${o.kind ?? "analyze"}, ${o.status ?? "done"}, ${o.r ?? runId}, ${o.step ?? null}, ${o.project ?? "prj_two"}, ${!!o.direct}, ${sql.json({ analysis: id })}, now() - ${o.age ?? "0 seconds"}::interval, now() - ${o.idle ?? "0 seconds"}::interval)`;
      return id;
    };
    const queue = (step: string | undefined, kind = "analyze") => maker.post("/v1/ai/jobs", { kind, body: {}, step, projectId: "prj_two" }, { "x-edity-run": runId });
    const waiting = await row({ step: "analyze:a:0", status: "running" });
    const found = await queue("analyze:a:0");
    check("a queued step is found, even with the queue off", found.status === 200 && found.body.id === waiting && found.body.status === "running", found);
    check("a new one still needs the queue", (await queue("analyze:a:30")).status === 503 && (await queue(undefined)).status === 503);
    check("an odd step name is left out", (await queue("a b\nc")).status === 503);
    const held = (await sql`update users set credits = 0 where id = ${maker.id} returning credits`)[0];
    const zero = [await queue("analyze:a:0"), await maker.post("/v1/ai/refine", ask, at("refine")), await maker.post("/v1/ai/refine", ask, at("refine", "prj_one", `run_${run}_new_one`))];
    check("what was paid for is there with no credits left", held.credits === 0 && zero[0].body.id === waiting && zero[1].status === 200 && zero[2].status === 402, zero);
    await sql`update users set credits = 100 where id = ${maker.id}`;

    const stuck = await row({ kind: "synthesize", step: "synthesize", status: "queued" });
    const direct = await maker.post("/v1/ai/synthesize", { prompt: "", clarify: {}, answers: {} }, at("synthesize"));
    check("a job nobody picked up is taken over, not run twice", direct.status === 200 && (await maker.get(`/v1/ai/jobs/${stuck}`)).body.status === "failed" && (await booked(maker)) === 4, direct.status);

    const cut = await row({ step: "analyze:b:0", status: "running", direct: true, age: "11 minutes", idle: "11 minutes" });
    const slow = await row({ step: "analyze:b:30", status: "running", age: "11 minutes", idle: "11 minutes" });
    const lost = await row({ step: "analyze:b:60", status: "queued", age: "61 minutes", idle: "61 minutes" });
    const states = Object.fromEntries((await jobsOf(maker, "?project=prj_two")).jobs.map((j) => [j.id, j]));
    check("a job cut off with its server has failed", states[cut].status === "failed" && states[cut].errorStatus === 504 && states[slow].status === "running" && states[lost].status === "failed", [states[cut], states[slow], states[lost]]);

    const old = await row({ step: "analyze:c:0", age: "7 days 1 minute" });
    const almost = await row({ step: "analyze:c:30", age: "6 days 23 hours" });
    const handoff = await row({ kind: "upload", step: "upload:c", age: "47 hours" });
    const ids = (await jobsOf(maker, "?project=prj_two")).jobs.map((j) => j.id);
    check("a week later it is gone", !ids.includes(old) && (await maker.get(`/v1/ai/jobs/${old}`)).status === 404 && (await queue("analyze:c:0")).status === 503);
    check("not a day sooner", ids.includes(almost) && (await queue("analyze:c:30")).body.id === almost);
    check("a clip is handed over again after two days", ids.includes(handoff) && (await queue("upload:c", "upload")).status === 503);
    const fresh = await maker.post("/v1/ai/analyze", { file: { uri: "https://x/files/a", mimeType: "video/mp4" }, assetName: "a", start: 0, end: 8, duration: 8, silences: [], brief: {} }, at("analyze:c:0", "prj_two"));
    check("the step can be done anew then", fresh.status === 200 && fresh.body.analysis.transcript.length > 0, fresh);

    const pages: string[] = [];
    let next: string | undefined;
    do {
      const page = await jobsOf(maker, `?limit=3${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      pages.push(...page.jobs.map((j) => j.id));
      next = page.nextBefore;
    } while (next && pages.length < 100);
    const all = (await jobsOf(maker, "?limit=100")).jobs.map((j) => j.id);
    check("page by page, each job once", pages.length === all.length && pages.join() === all.join() && all.length > 8, { pages: pages.length, all: all.length });
    check("one edit only", (await jobsOf(maker, `?run=${runId}`)).jobs.every((j) => j.runId === runId) && (await jobsOf(maker, "?run=run_nothing_here")).jobs.length === 0);
    check("odd questions do no harm", (await maker.get("/v1/ai/jobs?before=x&limit=-4")).status === 200 && (await maker.get("/v1/ai/jobs?before=2026-01-01~")).status === 200);

    await row({ age: "8 days" });
    process.env.CRON_SECRET = "sweep-secret";
    const swept = await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
    process.env.CRON_SECRET = "";
    const [{ n: tooOld }] = await sql`select count(*)::int as n from ai_jobs where created_at < now() - make_interval(days => ${JOB_KEEP_DAYS})`;
    check("the daily sweep removes old results", swept.body.aiJobs >= 1 && tooOld === 0 && (await maker.get(`/v1/ai/jobs/${almost}`)).status === 200, swept.body);

    section("a clip handed to the AI");
    await sql`update users set credits = 200, credit_carry = 0 where id = ${maker.id}`;
    const clip17 = randomBytes(17 * 1048576);
    const staged = (await maker.post("/v1/uploads", { kind: "ai", name: "clip.mp4", contentType: "video/mp4", size: clip17.length })).body;
    for (const part of staged.parts.left) await fetch(part.url, { method: "PUT", body: clip17.subarray((part.n - 1) * staged.parts.partSize, part.n * staged.parts.partSize) });
    await maker.post("/v1/uploads/finish", { ticket: staged.parts.ticket });
    const handed = await maker.post("/v1/ai/upload", { blobUrl: staged.url, name: "clip.mp4", mimeType: "video/mp4" });
    check("goes from the store to Gemini, and is deleted", handed.status === 200 && handed.body.state === "ACTIVE" && (await inStore("edity/ai/")).length === 0, handed);
    check("only from the store's own folder for it", (await maker.post("/v1/ai/upload", { blobUrl: "https://example.com/a.mp4" })).status === 400 && (await maker.post("/v1/ai/upload", { blobUrl: await slip(maker) })).status === 400 && (await maker.post("/v1/ai/upload", { blobUrl: staged.url })).status === 404);

    section("pictures, templates and openings after the app was closed");
    const pictures = () => inStore(`edity/ai-made/${maker.id}/`);
    const png = (r: any) => Buffer.from(r?.image?.data ?? "", "base64").subarray(1, 4).toString() === "PNG";
    const place = (name: string, step: string) => ({ "x-edity-run": `run_${run}_${name}`, "x-edity-step": step });
    const draw = { mode: "generate", provider: "gemini", prompt: "หยดเซรั่มบนกระจก", look: "realistic", style: "mood-scene", aspect: "1:1", enhance: true };
    const lines0 = await booked(maker);
    const first = await maker.post("/v1/ai/image", draw, place("img", "image"));
    const cost = 200 - (await credits(maker));
    check("a picture is drawn and booked once", first.status === 200 && png(first.body) && cost > 0 && (await booked(maker)) === lines0 + 1, { status: first.status, cost });
    const same = await maker.post("/v1/ai/image", draw, place("img", "image"));
    check("asked for again it is the same picture, at no cost", same.status === 200 && isDeepStrictEqual(same.body, first.body) && ai.state.calls.image === 1 && 200 - (await credits(maker)) === cost, { calls: ai.state.calls });
    const drawnJob = (await jobsOf(maker, `?run=run_${run}_img`)).jobs[0];
    const raw = (await sql`select result from ai_jobs where id = ${drawnJob.id}`)[0].result as any;
    check("its file is in the store, not in the table", drawnJob.kind === "image" && !raw.image.data && raw.image.file.includes(`/ai-made/${maker.id}/`) && raw.image.credit.source === "gemini" && (await pictures()).length === 1, raw);
    const bare = new URL(raw.image.file);
    check("the file opens for nobody by its address", (await app.request(bare.pathname)).status === 403 && !JSON.stringify(first.body).includes("ai-made"));
    check("the job opens it for its owner only", isDeepStrictEqual((await maker.get(drawnJob.resultPath)).body.result, first.body) && (await other.get(drawnJob.resultPath)).status === 404);
    const plain = await maker.post("/v1/ai/image", draw);
    check("without a step it is drawn as before and not kept", plain.status === 200 && png(plain.body) && ai.state.calls.image === 2 && (await pictures()).length === 1);
    ai.state.delay.image = 400;
    const racing = maker.post("/v1/ai/image", draw, place("img2", "image"));
    await new Promise((r) => setTimeout(r, 250));
    const busyNow = await maker.post("/v1/ai/image", draw, place("img2", "image"));
    check("while it is being drawn the app is told which job to wait for", busyNow.status === 409 && busyNow.body.code === "running" && (await maker.get(`/v1/ai/jobs/${busyNow.body.id}`)).body.status === "running", busyNow);
    const spent = await credits(maker);
    await maker.del(`/v1/ai/jobs/${busyNow.body.id}`);
    check("a picture nobody wants any more is not charged and not kept", (await racing).status === 200 && (await credits(maker)) === spent && (await pictures()).length === 1);
    ai.state.delay.image = 60;
    ai.state.fail.image = true;
    const noPicture = await maker.post("/v1/ai/image", draw, place("img3", "image"));
    ai.state.fail.image = false;
    const nowPicture = await maker.post("/v1/ai/image", draw, place("img3", "image"));
    check("a picture that failed is free and can be tried again", noPicture.status === 422 && nowPicture.status === 200 && (await jobsOf(maker, `?run=run_${run}_img3`)).jobs.map((j) => `${j.status}:${j.credits > 0}`).join() === "done:true,failed:false", noPicture);

    const spoken = [{ from: 0, to: 2, text: "ของดีมาแล้ว" }, { from: 3, to: 5, text: "ใช้มาสองอาทิตย์" }, { from: 6, to: 8, text: "ใครสนใจบ้าง" }];
    const open3 = { title: "รีวิว", product: "เซรั่ม", durationSec: 12, lines: spoken };
    const atHooks = await credits(maker);
    const picks = await maker.post("/v1/ai-tools/hooks", open3, place("open", "hooks"));
    const picksAgain = await maker.post("/v1/ai-tools/hooks", open3, place("open", "hooks"));
    check("openings are picked and paid for once", picks.status === 200 && picks.body.picks.length === 3 && isDeepStrictEqual(picks.body, picksAgain.body) && ai.state.calls.hooks === 1 && atHooks - (await credits(maker)) === 8, { picks, left: await credits(maker) });
    check("a clip that is too short is refused before anything is kept", (await maker.post("/v1/ai-tools/hooks", { ...open3, durationSec: 3 }, place("open2", "hooks"))).status === 400 && (await jobsOf(maker, `?run=run_${run}_open2`)).jobs.length === 0);
    const spec = await maker.post("/v1/ai/template", { prompt: "รีวิวลิป", aspectRatio: "9:16", seconds: 15 }, place("tpl", "template"));
    check("a template too", spec.status === 200 && spec.body.spec.slots.length === 3 && isDeepStrictEqual((await maker.post("/v1/ai/template", { prompt: "รีวิวลิป" }, place("tpl", "template"))).body, spec.body) && ai.state.calls.template === 1, spec);
    await sql`update users set credits = 0 where id = ${maker.id}`;
    check("all of it opens with no credits left", (await Promise.all([maker.post("/v1/ai/image", draw, place("img", "image")), maker.post("/v1/ai-tools/hooks", open3, place("open", "hooks")), maker.post("/v1/ai/image", draw, place("img9", "image"))])).map((r) => r.status).join() === "200,200,402");

    await sql`update ai_jobs set created_at = now() - interval '8 days' where run_id = ${`run_${run}_img`}`;
    process.env.CRON_SECRET = "sweep-secret";
    await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
    process.env.CRON_SECRET = "";
    const left = await pictures();
    check("a week later the file goes with its row", left.length === 1 && !left[0].includes(drawnJob.id), left);
    for (const name of left) await r2.deleteObject(name);
    await sql`update users set credits = 100 where id = ${maker.id}`;
    const missing = await maker.post("/v1/ai/image", draw, place("img3", "image"));
    check("a picture whose file is gone counts as expired, not as running", missing.status === 410 && missing.body.code === "expired" && (await maker.get(`/v1/ai/jobs/${(await jobsOf(maker, `?run=run_${run}_img3`)).jobs[0].id}`)).status === 404, missing);
    process.env.GEMINI_API_KEY = "";
    ai.close();
  }

  section("the daily sweep");
  check("closed without a secret", (await call(null, "GET", "/v1/cron/sweep")).status === 503);
  process.env.CRON_SECRET = "sweep-secret";
  check("closed with a wrong one", (await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer nope" })).status === 401);
  const late = (await client.post("/v1/payments/checkout", { kind: "order", itemId: dealOrder.body.order.id })).body.payment;
  slipAnswer = bankSays(3000);
  await client.post(`/v1/payments/${late.id}/slip`, { slipUrl: await slip(client) });
  await creator.post(`/v1/market/orders/${dealOrder.body.order.id}/actions`, { action: "submit_draft", link: "https://example.com/z" });
  await sql`update orders set auto_at = now() - interval '1 hour' where id = ${dealOrder.body.order.id}`;
  await sql`insert into profile_views (creator_id, action, viewer_key, created_at) values (${creatorId}, 'view', 'old', now() - interval '401 days')`;
  const sweep = await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
  check("media kit visits are forgotten after 400 days", (await sql`select count(*)::int as n from profile_views where viewer_key = 'old'`)[0].n === 0);
  check("a quiet buyer approves after 72 hours", sweep.body.orders >= 1 && (await sql`select status from orders where id = ${dealOrder.body.order.id}`)[0].status === "draft_approved", sweep.body);

  section("admin numbers");
  const rv = await admin.get("/v1/admin/revenue?days=30");
  check("revenue adds up", rv.status === 200 && rv.body.income.totalThb === rv.body.income.packThb + rv.body.income.planThb + rv.body.income.marketThb && rv.body.income.heldThb > 0, rv.body?.income);
  check("the overview answers", (await admin.get("/v1/admin/overview?days=30")).status === 200);
  check("a non-admin gets nothing", (await creator.get("/v1/admin/revenue?days=30")).status === 403);

  section("every list answers");
  for (const [p, path] of [[creator, "/v1/hub/overview"], [creator, "/v1/hub/plan"], [creator, "/v1/reviews/mine"], [creator, "/v1/market/deals"], [creator, "/v1/market/orders"], [creator, "/v1/market/jobs"], [creator, "/v1/templates/mine"], [creator, "/v1/style-packs/mine"], [creator, "/v1/credits/history"], [creator, "/v1/payments"], [brand, "/v1/employer/overview"], [brand, "/v1/employer/campaigns"], [brand, "/v1/market/jobs/mine"], [brand, "/v1/market/creators"], [brand, `/v1/market/creators/${creatorId}`], [brand, `/v1/market/jobs/${camp.jobId}`], [admin, "/v1/admin/money"], [admin, "/v1/admin/money/royalties?month=2026-01"], [admin, "/v1/admin/actions"]] as [Person, string][]) {
    const r = await p.get(path);
    check(`GET ${path}`, r.status === 200, r);
  }

  section("phone apps: settings and words");
  openPayments("closed");
  const conf = (await call(null, "GET", "/v1/app/config?platform=ios&version=1.0")).body;
  check("settings with nothing set", conf.update === "none" && conf.features.payments === false && conf.features.digitalSales === false && conf.webOrigin === "https://www.edityaicreate.com" && !Object.keys(conf.google).length && conf.uploads.ready === true, conf);
  openPayments("manual");
  Object.assign(process.env, { APP_IOS_MIN: "1.9", APP_IOS_LATEST: "1.10.0", APP_DIGITAL_SALES: "0", APP_GOOGLE_IOS_CLIENT_ID: "ios-id" });
  const versions = await Promise.all(["1.8.9", "1.9.0", "1.10"].map(async (v) => (await call(null, "GET", `/v1/app/config?platform=ios&version=${v}`)).body));
  check("old versions must update, older ones may", versions.map((v) => v.update).join() === "required,offer,none", versions.map((v) => v.update));
  check("buying follows the checkout, digital goods their own switch", versions[0].features.payments === true && versions[0].features.digitalSales === false && versions[0].google.iosClientId === "ios-id" && !("webClientId" in versions[0].google), versions[0]);
  for (const k of ["APP_IOS_MIN", "APP_IOS_LATEST", "APP_DIGITAL_SALES", "APP_GOOGLE_IOS_CLIENT_ID"]) delete process.env[k];
  openPayments("manual");
  const mobileCheckout = (platform: string) => call(brand.token, "POST", "/v1/payments/checkout",
    { kind: "credits", itemId: pack.id }, { "x-edity-platform": platform });
  check("no digital checkout by default for app clients", (await mobileCheckout("ios")).status===403 && (await mobileCheckout("android")).status===403);
  check("cannot submit a digital slip via stale config", (await call(brand.token, "POST", "/v1/payments/"+pay.id+"/slip", {}, {"user-agent": "Edity/1.0 (iOS)"})).status===403);
  process.env.APP_DIGITAL_SALES = "1";
  check("explicit opt-in opens digital checkout", (await mobileCheckout("android")).status===200);
  const offers = async () => (await call(null,"GET","/v1/app/config?platform=android&version=1.0")).body.features.digitalSales;
  check("digital requires explicit flag and payments", await offers());
  openPayments("closed");
  check("checkout off overrides digital", !(await offers()));
  delete process.env.APP_DIGITAL_SALES;
  const words = await app.request("/v1/app/catalog");
  const wordList = (await words.json()) as any;
  check("the words and presets", wordList.labels.ORDER_STATUS.in_progress === "กำลังทำงาน" && wordList.library.music.length > 0 && wordList.library.sfx.every((s: any) => /^https:/.test(s.url)) && Object.keys(wordList.editor.fonts).length > 0, Object.keys(wordList));
  check("are not sent twice", (await app.request("/v1/app/catalog", { headers: { "if-none-match": words.headers.get("etag")! } })).status === 304);

  section("uploads go straight to the store");
  // the worked example of Amazon's own documentation: a signature we did not compute ourselves
  const example = r2.signature(
    { method: "GET", path: "/test.txt", headers: { host: "examplebucket.s3.amazonaws.com" }, body: "UNSIGNED-PAYLOAD", date: "20130524T000000Z", query: { "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request", "X-Amz-Date": "20130524T000000Z", "X-Amz-Expires": "86400", "X-Amz-SignedHeaders": "host" } },
    { secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" },
  );
  check("requests are signed as Amazon's example is", example.value === "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404", example);
  const target = (await creator.post("/v1/uploads", { kind: "video", name: "คลิป ของ ฉัน.mp4", contentType: "video/mp4", size: 9 })).body;
  const send = (body: string, headers = target.put.headers) => fetch(target.put.url, { method: "PUT", headers, body }).then((r) => r.status);
  check("a link takes no other size or type", (await send("TOO LONG A CLIP")) === 403 && (await send("APP CLIP!", { ...target.put.headers, "content-type": "text/html" })) === 403);
  check("the file goes where the API says", (await send("APP CLIP!")) === 200 && target.url.includes(`/v1/files/edity/videos/${creator.id}/`) && !target.parts, target);
  check("and is never written over", (await send("ANOTHER 1")) === 412);
  check("the library takes it", (await creator.post("/v1/hub/videos", { url: target.url, title: "จากแอป", duration: 3, width: 1080, height: 1920 })).body.video?.bytes === 9);
  const clip = new URL(target.url).pathname;
  const part = { headers: { range: "bytes=4-7" } };
  const through = await app.request(clip, part);
  check("a clip opens through the API, and can be read from the middle", through.status === 206 && (await through.text()) === "CLIP" && through.headers.get("content-type") === "video/mp4" && through.headers.get("content-range") === "bytes 4-7/9", through.status);
  ENV.r2.direct = true;
  const opened = await app.request(clip);
  const middle = await fetch(opened.headers.get("location")!, part);
  check("with R2_DIRECT it comes from the store itself", opened.status === 302 && middle.status === 206 && (await middle.text()) === "CLIP" && middle.headers.get("content-type") === "video/mp4", opened.headers.get("location"));
  ENV.r2.direct = false;

  const MB = 1048576;
  const bytes17 = randomBytes(17 * MB);
  const parted = (await creator.post("/v1/uploads", { kind: "video", name: "long.mov", contentType: "video/quicktime", size: bytes17.length })).body;
  const sendPart = (p: { n: number; url: string }, part = bytes17.subarray((p.n - 1) * parted.parts.partSize, p.n * parted.parts.partSize)) => fetch(p.url, { method: "PUT", body: part }).then((r) => r.status);
  const finish = (who = creator, ticket = parted.parts.ticket) => who.post("/v1/uploads/finish", { ticket });
  check("a large file goes in parts", !parted.put && parted.parts.left.map((p: { n: number }) => p.n).join() === "1,2,3" && parted.parts.partSize === 8 * MB, parted);
  check("which take no other size either", (await sendPart(parted.parts.left[2], bytes17.subarray(0, 8 * MB))) === 403);
  await Promise.all([sendPart(parted.parts.left[0]), sendPart(parted.parts.left[2])]);
  const missing = (await finish()).body;
  check("what is missing is named, with a new link", missing.left.length === 1 && missing.left[0].n === 2 && (await r2.headObject(new URL(parted.url).pathname.slice(10))) === null, missing);
  check("nobody else finishes it, nor with a changed ticket", (await finish(brand)).status === 400 && (await finish(creator, `x${parted.parts.ticket}`)).status === 400);
  await sendPart(missing.left[0]);
  // R2 may drop a part it has just listed, when an earlier try of it was cut off
  const real = globalThis.fetch;
  let dropped = false;
  globalThis.fetch = async (to, o) => {
    if (!String(to).includes("uploadId=")) return real(to, o);
    if (o?.method === "POST") return (dropped = true), new Response("<Error><Code>InvalidPart</Code></Error>", { status: 400 });
    const r = await real(to, o);
    return dropped && (o?.method ?? "GET") === "GET" ? new Response((await r.text()).replace(/<Part><PartNumber>2<[\s\S]*?<\/Part>/, "")) : r;
  };
  const refused = (await finish()).body;
  globalThis.fetch = real;
  check("a part the store dropped is asked for again", dropped && refused.left?.map((p: { n: number }) => p.n).join() === "2", refused);
  await sendPart(refused.left[0]);
  const joined = [await finish(), await finish()];
  check("then it is whole, also when asked twice", joined.every((r) => r.status === 200 && r.body.url === parted.url && !r.body.left.length), joined);
  const whole17 = await r2.getObject(new URL(parted.url).pathname.slice(10));
  check("byte for byte, with its type", Buffer.from(await whole17.arrayBuffer()).equals(bytes17) && whole17.headers.get("content-type") === "video/quicktime");

  const paper = await slip(creator);
  const oldAddress = paper.replace(/^.*\/v1\/files\//, "https://abc123.private.blob.vercel-storage.com/");
  check("private files open through a signed link only", (await app.request(new URL(paper).pathname)).status === 403);
  const papers = [paper, oldAddress].map((x) => viewableUrl(x, `edity/docs/${creator.id}`));
  check("a row from before the move opens the same file", papers[0] === papers[1] && (await openLink(papers[1])).status === 200, papers);
  check("a wrong type is refused", (await creator.post("/v1/uploads", { kind: "video", name: "a.exe", contentType: "application/x-msdownload", size: 9 })).status === 400);
  check("a file over the plan's limit too", (await creator.post("/v1/uploads", { kind: "video", name: "a.mp4", contentType: "video/mp4", size: 9e12 })).status === 413);
  check("and a visitor", (await call(null, "POST", "/v1/uploads", { kind: "video", name: "a.mp4", contentType: "video/mp4" })).status === 401);
  const big = await file(`edity/videos/${creator.id}/big.mp4`, "video/mp4", "BIG");
  const small = await file(`edity/videos/${creator.id}/small.mp4`, "video/mp4", "SMALL");
  const large = await creator.post("/v1/hub/videos", { url: big, title: "โปรเจกต์ใหญ่", projectJson: { assets: [], tracks: [], clips: [], pad: "x".repeat(1_000_001) } });
  const fits = await creator.post("/v1/hub/videos", { url: small, title: "โปรเจกต์เล็ก", projectJson: { assets: [], tracks: [], clips: [] } });
  check("small snapshot", fits.body.video.hasProject && !("projectSaved" in fits.body));
  check("reopen over a million characters", large.body.video.hasProject && (await creator.get(`/v1/hub/videos/${large.body.video.id}`)).body.video.projectJson.pad.length === 1_000_001);
  const huge = await creator.post("/v1/hub/videos", { url: big, title: "ทดสอบ", projectJson: { pad: "ก".repeat(1_200_000) } });
  check("oversize in UTF-8 is explicit", huge.status === 413 && huge.body.projectSaved === false && !huge.body.video);

  section("phone apps: the editor's work");
  const footage = { id: "ast_a", kind: "video", name: "a.mp4", duration: 20, width: 1080, height: 1920 };
  const plan = { segments: [{ assetId: "ast_a", from: 1, to: 5 }, { assetId: "ast_a", from: 8, to: 12 }], ops: [{ tool: "text", text: "ของมาแล้ว", start: 0, end: 2 }], title: "รีวิว", aspectRatio: "9:16" };
  const edit = (path: string, body: unknown) => creator.post(`/v1/edit${path}`, body);
  const cut = await edit("/compile", { project: { assets: [footage] }, script: plan, prompt: "รีวิวลิป" });
  const cutClips = cut.body.project?.clips ?? [];
  check("a plan becomes a project", cut.status === 200 && cutClips.filter((x: any) => x.type === "video").length === 2 && cutClips.some((x: any) => x.type === "text"), cut.body);
  // Keep a real two-track cut and vary only inert metadata. The original
  // threshold counted JS code units. The new boundary counts encoded bytes.
  const base = { ...cut.body.project, name: "ทดสอบ🎬", pad: "" };
  for (const limit of [999_999,1_000_000,1_000_001,3_500_000,3_500_001]) {
    const units = (p: unknown) => limit <= 1_000_001 ? JSON.stringify(p).length : Buffer.byteLength(JSON.stringify(p));
    const projectJson = { ...base, pad: "x".repeat(limit-units(base)) };
    const url = await file(`edity/videos/${creator.id}/size-${limit}.mp4`, "video/mp4", "TEST");
    const saved = await creator.post("/v1/hub/videos",{url,title:"ทดสอบ",projectJson});
    if(limit > 3_500_000) {
      check("one byte too many is rejected before insertion",saved.status===413 && !saved.body.video && saved.body.projectSaved===false);
      continue;
    }
    const uri = "/v1/hub/videos/"+saved.body.video?.id;
    const restored = (await creator.get(uri)).body.video?.projectJson;
    check("round trip "+limit, saved.body.video?.hasProject && restored && units(restored)===limit && restored.tracks.length>1 &&
      restored.clips.length===cutClips.length && restored.clips.every((x:any,i:number)=>x.id===cutClips[i].id && x.start===cutClips[i].start && x.duration===cutClips[i].duration && x.trackId===cutClips[i].trackId) &&
      restored.name===base.name && (await stranger.get(uri)).status===404,
      {status:saved.status, error:saved.body.error, units:restored && units(restored), tracks: restored?.tracks?.length, other:(await stranger.get(uri)).status});
    await call(creator.token,"DELETE",uri);
  }
  check("the same plan gives the same cut", JSON.stringify((await edit("/compile", { project: { assets: [footage] }, script: plan, prompt: "รีวิวลิป" })).body.stats) === JSON.stringify(cut.body.stats));
  const vc = cutClips.find((x: any) => x.type === "video");
  const patched = await edit("/apply", { project: cut.body.project, patches: [{ op: "update", why: "เบาลง", clipIds: [vc?.id], set: [{ field: "volume", value: "0.5" }] }] });
  check("a change asked for in words is applied", patched.body.project?.clips.find((x: any) => x.id === vc?.id)?.volume === 0.5, patched.body);
  check("the timeline as the AI reads it", (await edit("/timeline", { project: cut.body.project, playhead: 1 })).status === 200);
  // a text burned into the footage that the plan cuts out goes whole, though its times were read a little off
  const read = { assetId: "ast_a", duration: 20, transcript: [], existingText: [] as object[] };
  const pieces = async (segments: number[][], seen: object, ops: object[] = [], out: object[] = []) => {
    const script = { segments: segments.map(([from, to]) => ({ assetId: "ast_a", from, to })), ops, summary: "ตัดให้แล้ว", cutTexts: out.map((x) => ({ assetId: "ast_a", ...x })) };
    const { body } = await edit("/compile", { project: { assets: [footage] }, script, understanding: [{ ...read, ...seen }] });
    const r = body.project?.clips ?? [];
    const video = r.filter((x: any) => x.type === "video").map((x: any) => [x.trimStart, x.trimStart + x.duration].map((n) => Math.round(n * 100) / 100).join("-")).join(" ");
    return { video, text: r.filter((x: any) => x.type === "text").map((x: any) => Math.round(x.start * 100) / 100).join(" "), summary: body.script?.summary };
  };
  const label = (start: number, end: number, text = "ชื่อสินค้า") => ({ start, end, text, region: "top" });
  const line = (start: number, end: number) => ({ start, end, text: "เนื้อบางเบามาก" });
  const flash = await pieces([[0, 2], [3.85, 4.3], [4.3, 6.8]], { existingText: [label(0, 1.8, "ใช้มา 1 เดือน"), label(2.4, 3.8), label(4.4, 7, "ข้อดี")] }, [{ tool: "text", text: "ซึมไว", timeRef: "timeline", start: 3, end: 4 }]);
  check("what was left of a cut text goes too", flash.video === "0-1.9 4.3-6.8", flash);
  check("and what is timed on the cut follows the pictures", flash.text === "2.45", flash);
  const near = await pieces([[0, 5], [8.1, 12]], { existingText: [label(6, 8)], transcript: [line(1, 4.9), line(8.15, 11)] });
  check("but never a word that is kept", near.video === "0-5 8.1-12", near);
  const jump = await pieces([[0, 4], [4.8, 9]], { existingText: [label(2, 8)] });
  check("nor a text that is kept, cut or not", jump.video === "0-4 4.8-9", jump);
  const next = await pieces([[4, 9]], { existingText: [label(2, 4.1), label(4.2, 8, "ข้อดี")] });
  check("nor the start of the next one", next.video === "4.2-9", next);
  const only = await pieces([[3, 3.5]], { existingText: [label(2, 3.1)] });
  check("a cut is never left empty", only.video === "3-3.5", only);
  // the plan can also name a text that must go, and still keep its time by mistake
  const named = await pieces([[0, 2], [2.4, 4.05], [4.4, 7]], { existingText: [label(0, 1.8, "ใช้มา 1 เดือน"), label(2.4, 4), label(4.4, 7, "ข้อดี")] }, [], [label(2.4, 4)]);
  check("a text the plan names is cut out, kept or not", named.video === "0-1.9 4.4-7" && named.summary === "ตัดให้แล้ว", named);
  const between = await pieces([[0, 12]], { existingText: [label(4, 6)], transcript: [line(1, 3.9), line(6.1, 11)] }, [], [label(4, 6)]);
  check("up to the words on both sides", between.video === "0-3.98 6.02-12", between);
  const over = await pieces([[0, 12]], { existingText: [label(4, 6)], transcript: [line(3, 7)] }, [], [label(4, 6)]);
  check("words spoken over it stay, and the cut says so", over.video === "0-12" && over.summary.includes("ชื่อสินค้า"), over);
  const most = await pieces([[0, 6]], { existingText: [label(1, 6)] }, [], [label(1, 6)]);
  check("so does most of the clip", most.video === "0-6" && most.summary.includes("ชื่อสินค้า"), most);
  const quiet = { understanding: [{ ...read, silenceReview: [{ start: 4, end: 6, verdict: "keep", reason: "มีข้อความให้อ่าน" }] }], project: { assets: [footage] } };
  const gap = { segments: [{ assetId: "ast_a", from: 0, to: 4 }, { assetId: "ast_a", from: 6, to: 12 }], ops: [] };
  const held = (await edit("/check", { ...quiet, script: gap })).body.findings, let_go = (await edit("/check", { ...quiet, script: { ...gap, cutTexts: [{ assetId: "ast_a", ...label(4, 6) }] } })).body.findings;
  check("a pause to keep is asked back, unless a text in it must go", held.some((f: string) => f.includes("4.0–6.0")) && !let_go.some((f: string) => f.includes("4.0–6.0")), { held, let_go });
  const odd = await pieces([[0, 6]], {}, [], [{ start: "x" }, { start: 5, end: 2, text: "a" }]);
  check("a text with no time is passed over", odd.video === "0-6", odd);
  check("a plan is checked", Array.isArray((await edit("/check", { project: { assets: [footage] }, script: plan })).body.findings));
  check("a cut without AI", (await edit("/local", { prompt: "รีวิว 10 วิ", project: { assets: [footage] } })).body.script?.segments.length > 0);
  check("a plan with nothing in it", (await edit("/compile", { project: { assets: [footage] }, script: { segments: [] } })).status === 400);
  check("half a request", (await edit("/compile", {})).status === 400 && (await edit("/lemon8", [])).status === 400);
  check("over 4.4 MB", (await edit("/compile", { x: "a".repeat(4_500_000) })).status === 413);
  check("signed out", (await call(null, "POST", "/v1/edit/compile", {})).status === 401);

  section("phone apps: what waits for an answer");
  for (const [who, p] of [["creator", creator], ["employer", brand]] as [string, Person][]) {
    const [w, h, e] = await Promise.all(["/v1/me/waiting", "/v1/hub/overview", "/v1/employer/overview"].map(async (x) => (await p.get(x)).body));
    check(`the ${who}'s badges say what the two overviews say`, w.hub === h.ordersToDo && w.employerOrders === e.ordersToDo && w.employerOffers === e.proposalsNew && w.employer === e.ordersToDo + e.proposalsNew && w.invites === h.invitesNew && w.inquiries === h.inquiriesNew, { w, h, e });
  }
  check("nobody's, signed out", (await call(null, "GET", "/v1/me/waiting")).status === 401);

  if (process.env.EDITY_QA_PUSH === "1") {
    section("phone push: no external providers");
    const {drain} = await import("../src/lib/push");
    const {classify} = await import("../src/lib/push-provider");
    const {token: userToken} = creator;
    const secret = randomBytes(32).toString("base64");
    Object.assign(process.env, {PUSH_ENABLED:"1", PUSH_TOKEN_KEY:secret, PUSH_ENVIRONMENT:"sandbox",
      FCM_PROJECT_ID:"fixture",FCM_CLIENT_EMAIL:"fixture@example.test",FCM_PRIVATE_KEY:"fixture",
      APNS_KEY_ID:"fixture",APNS_TEAM_ID:"fixture",APNS_BUNDLE_ID:"com.edity.app",APNS_PRIVATE_KEY:"fixture"});
    const d1 = { platform:"android", fid: randomBytes(16).toString("base64url"), installation:randomBytes(24).toString("hex"), topics:["orders","messages"] };
    const d2 = { platform:"ios", token: randomBytes(32).toString("hex"), installation:randomBytes(24).toString("hex"), topics:["orders"] };
    const endpoint="/v1/me/devices";
    check("device registration requires login", (await call(null,"PUT",endpoint,d1)).status===401);
    check("reject unknown topics", (await creator.put(endpoint,{...d1,topics:["unknown"]})).status===400);
    const one = (await creator.put(endpoint,d1)).body.device;
    const two = (await creator.put(endpoint,d2)).body.device;
    check("each installation distinct",one && two && one!==two);
    check("idempotent registration",(await creator.put(endpoint,d1)).body.device===one);
    const deviceRows = await sql`select * from push_devices where user_id=${creator.id}`;
    check("two devices, no plaintext token",deviceRows.length===2 && !JSON.stringify(deviceRows).includes(d1.fid));
    const emit = (event:string, topic="orders") => sql`select public.edity_queue_push(${creator.id},${topic},${event},'/hub/deals')`;
    await emit("one"); await emit("one"); await emit("chat","messages");
    const sent:string[]=[];
    const ok = async (p: {token:string}) => {sent.push(p.token); return "accepted" as const;};
    await Promise.all([drain(ok),drain(ok)]);
    check("concurrent consumers, preferences, deduplication",sent.length===3 && sent.filter(t=>t===d2.token).length===1);
    await creator.put(endpoint,{...d1,topics:["messages"]});
    await emit("removed");
    await call(stranger.token,"DELETE",endpoint,d2);
    check("other user cannot unregister",(await drain(ok)).accepted===1);
    await emit("ios-only");
    const iosKey = process.env.APNS_PRIVATE_KEY;
    delete process.env.APNS_PRIVATE_KEY;
    check("disabled provider leaves jobs unclaimed", (await drain(ok)).accepted === 0);
    process.env.APNS_PRIVATE_KEY = iosKey;
    check("provider can resume backlog", (await drain(ok)).accepted === 1);
    await emit("switch","messages");
    const moved=await stranger.put(endpoint,d1);
    check("switch account clears pending jobs", moved.body.device!==one && (await drain(ok)).accepted===0);
    const replacement={...d1,fid:randomBytes(16).toString("base64url")};
    await creator.put(endpoint,d1); await creator.put(endpoint,replacement);
    await call(userToken,"DELETE",endpoint,d2);
    await emit("rotate");
    check("token rotation and logout",(await drain(ok)).accepted===1 && sent.at(-1)===replacement.fid);
    await emit("retry");
    check("transient errors wait before retry",(await drain(async()=>"retry")).retry===1 && (await drain(ok)).accepted===0);
    await sql`update push_outbox set due_at=now() where event_key='retry'`;
    check("expired token removed", (await drain(async()=>"invalid")).invalid===1 && !(await sql`select id from push_devices where user_id=${creator.id}`).length);
    const old = await person("revoked_push","brand");
    await old.put(endpoint,d2);
    await sql`delete from auth_sessions where user_id=${old.id}`;
    check("revoked sessions remove device",!(await sql`select id from push_devices where user_id=${old.id}`).length);
    check("FCM and APNs expiry",classify(404,"UNREGISTERED")==="invalid" && classify(410,"Unregistered")==="invalid" && classify(429,"")==="retry");
    check("cron needs its own credential", (await creator.get("/v1/cron/push")).status===401);
    await creator.put(endpoint,d1);
    const order=await brand.post("/v1/market/orders",{serviceId});
    const [job]=await sql`select o.* from push_outbox o join push_devices d on o.device_id=d.id where d.user_id=${creator.id} and o.outcome is null`;
    check("real order enqueues a safe route",job?.path==="/orders/"+order.body.order?.id);
    const allTopics = ["orders","messages","reviews","invites","payments","ai"];
    await creator.put(endpoint,{...d1,topics:allTopics});
    const ref = randomBytes(8).toString("hex");
    const chat = await brand.post("/v1/market/orders/"+order.body.order.id+"/messages",{text:"ทดสอบข้อความ"});
    await sql`insert into review_links(id,token,owner_id,title,video_url) values(${ref},${ref},${creator.id},'QA','https://example.test/qa')`;
    await sql`insert into review_comments(id,review_id,author_name,text) values(${ref},${ref},'QA','QA')`;
    await sql`insert into campaigns(id,employer_user_id,title) values(${ref},${brand.id},'QA')`;
    await sql`insert into campaign_members(id,campaign_id,creator_id,status) values(${ref},${ref},${creatorId},'invited')`;
    await sql`insert into payment_orders(id,user_id,kind,amount_thb) values(${ref},${creator.id},'credits',1)`;
    await sql`update payment_orders set status='expired' where id=${ref}`;
    await sql`insert into ai_jobs(id,user_id,kind) values(${ref},${creator.id},'qa')`;
    await sql`update ai_jobs set status='done' where id=${ref}`;
    const tasks = await sql`select o.topic,o.path from push_outbox o join push_devices d on d.id=o.device_id where d.user_id=${creator.id} and o.outcome is null`;
    check("all six triggers enqueue exactly one, without message content",chat.status===200 && tasks.length===6 && allTopics.every(t=>tasks.some(row=>row.topic===t)) && !JSON.stringify(tasks).includes(ref),{chat:chat.status,tasks});
    check("all six reach delivery stub", (await drain(ok)).accepted===6);
    await emit("blocked"); await creator.put(endpoint,{...d1,topics:["messages"]});
    check("deselect category cancels pending delivery", (await drain(ok)).accepted===0);
    const retire = (device:string, installation:string) => call(null,"POST",endpoint+"/retire",{device,installation});
    await retire(job.device_id,d2.installation);
    await retire(one,d1.installation);
    check("pending loss of network cannot remove another device or a new session",
      (await sql`select id from push_devices where id=${job.device_id}`).length===1);
    const retired = await retire(job.device_id,d1.installation);
    check("logout while offline can retire only the previous delivery on reconnect",
      retired.status===200 && !(await sql`select id from push_devices where id=${job.device_id}`).length);
    await call(userToken,"DELETE",endpoint,d1);
    delete process.env.PUSH_ENABLED;
  }

  section("report and block");
  {
    const alice = await person("alice", "creator");
    const bob = await person("bob", "creator");
    const aliceCr = await publishCreator(alice, `a${run}`);
    await publishCreator(bob, `b${run}`); // bob hires and sells: a block works in both directions
    const aliceSvc = (await addService(alice)).service.id;
    const bobSvc = (await addService(bob)).service.id;
    const jobBody = { title: "หาคนรีวิวเซรั่มตัวใหม่", body: "รีวิวเซรั่มหน้าใส ลง TikTok หนึ่งคลิป ส่งสินค้าให้", budgetMin: 1000, budgetMax: 2000, category: "beauty", platforms: ["tiktok"] };
    const job1 = (await bob.post("/v1/market/jobs", jobBody)).body.job;
    const job2 = (await bob.post("/v1/market/jobs", { ...jobBody, title: "หาคนรีวิวครีมกันแดด" })).body.job;
    const offer = (await alice.post(`/v1/market/jobs/${job1.id}/proposals`, { message: "ทำรีวิวสกินแคร์มาสามปี ถ่ายแสงธรรมชาติ ส่งร่างใน 3 วัน", price: 1500, days: 5 })).body.proposal;
    const paid = (await bob.post("/v1/market/orders", { serviceId: aliceSvc })).body.order;
    await sql`update orders set status = 'in_progress', contact_unlocked = true, due_at = now() + interval '7 days' where id = ${paid.id}`;
    const unpaidOrder = (await bob.post("/v1/market/orders", { serviceId: aliceSvc })).body.order;
    const said = await bob.post(`/v1/market/orders/${paid.id}/messages`, { text: `ข้อความแย่ ${run}` });
    const msg = said.body.order.messages.find((m: any) => m.text === `ข้อความแย่ ${run}`);
    const deal = (await alice.post("/v1/market/deals", { title: "รีวิวนอกแอป", price: 1500 })).body.deal;
    const camp2 = (await bob.post("/v1/employer/campaigns", { title: "แคมเปญเซรั่ม", budgetPerCreator: 1500 })).body.campaign;
    const camp3 = (await bob.post("/v1/employer/campaigns", { title: "แคมเปญครีม", budgetPerCreator: 1500 })).body.campaign;
    await bob.post(`/v1/employer/campaigns/${camp2.id}/invite`, { creatorIds: [aliceCr] });
    const invite = (await alice.get("/v1/hub/invites")).body.items[0];
    await bob.put(`/v1/employer/saved/${aliceCr}`, {});

    const report = (p: Person, b: unknown) => p.post("/v1/safety/reports", b);
    check("reporting needs an account", (await call(null, "POST", "/v1/safety/reports", { target: "job", id: job1.id, reason: "scam" })).status === 401);
    check("a report needs a reason and a known target", (await report(alice, { target: "job", id: job1.id })).status === 400 && (await report(alice, { target: "job", id: job1.id, reason: "toString" })).status === 400 && (await report(alice, { target: "wall", id: job1.id, reason: "scam" })).status === 400);
    const all = await Promise.all([
      report(alice, { target: "user", id: bob.id, orderId: paid.id, reason: "fake" }),
      report(bob, { target: "user", id: aliceCr, reason: "fake" }),
      report(alice, { target: "message", id: msg.id, orderId: paid.id, reason: "harassment", note: "ขู่ในแชต" }),
      report(alice, { target: "job", id: job1.id, reason: "scam" }),
      report(bob, { target: "service", id: aliceSvc, reason: "copyright" }),
    ]);
    check("a user, a message, a job and a service can be reported", all.every((r) => r.status === 200 && r.body.ok && r.body.blocked === false), all.map((r) => r.body));
    await sql`insert into reviews (id, order_id, service_id, creator_id, buyer_name, rating, scores, text) values (${`rev_${run}`}, ${paid.id}, ${aliceSvc}, ${aliceCr}, 'bob', 1, '{}', 'รีวิวแย่')`;
    check("and a review", (await report(alice, { target: "review", id: `rev_${run}`, reason: "other" })).status === 200);
    check("not your own things", (await report(bob, { target: "job", id: job1.id, reason: "scam" })).status === 400 && (await report(bob, { target: "message", id: msg.id, orderId: paid.id, reason: "scam" })).status === 400 && (await report(alice, { target: "user", id: aliceCr, reason: "scam" })).status === 400 && (await report(bob, { target: "review", id: `rev_${run}`, reason: "other" })).status === 400);
    check("nor a message from someone else's chat", (await report(stranger, { target: "message", id: msg.id, orderId: paid.id, reason: "scam" })).status === 404);
    const sample = (await sql`select id from creators where demo and user_id is null limit 1`)[0]?.id;
    if (sample) {
      const r = await report(alice, { target: "user", id: sample, reason: "fake", block: true });
      check("a sample profile can be reported, and has nobody to block", r.status === 200 && r.body.blocked === false && (await alice.post("/v1/safety/blocks", { id: sample })).status === 400, r.body);
    }
    await report(alice, { target: "job", id: job1.id, reason: "spam", note: "โพสต์ซ้ำ" });
    const mineOpen = await sql`select reason, note from reports where reporter_id = ${alice.id} and target = 'job'`;
    check("reporting again updates the open report", mineOpen.length === 1 && mineOpen[0].reason === "spam" && mineOpen[0].note === "โพสต์ซ้ำ", mineOpen);

    check("only an admin reads reports", (await alice.get("/v1/admin/reports")).status === 403 && (await call(null, "GET", "/v1/admin/reports")).status === 401);
    const q1 = (await admin.get("/v1/admin/reports?limit=100")).body;
    const rm = q1.items?.find((r: any) => r.target === "message" && r.reporter?.id === alice.id);
    check("the admin sees what was said, by whom, and how often they were reported", rm?.content.text === `ข้อความแย่ ${run}` && rm.reported.id === bob.id && rm.orderId === paid.id && rm.reason === "harassment" && rm.note === "ขู่ในแชต" && rm.aboutCount === 4 && rm.status === "open", rm);
    check("the queue counts and pages", q1.open === q1.total && (await admin.get("/v1/admin/reports?limit=1&offset=1")).body.items[0].id === q1.items[1].id);
    check("resolving needs an outcome, and an admin", (await admin.post(`/v1/admin/reports/${rm.id}/resolve`, {})).status === 400 && (await alice.post(`/v1/admin/reports/${rm.id}/resolve`, { outcome: "no_action" })).status === 403);
    const done = await admin.post(`/v1/admin/reports/${rm.id}/resolve`, { outcome: "action_taken", note: "เตือนแล้ว" });
    check("an admin resolves it", done.status === 200 && done.body.report.status === "resolved" && done.body.report.outcome === "action_taken" && done.body.report.resolvedBy === "admin" && !!done.body.report.resolvedAt, done.body);
    check("once", (await admin.post(`/v1/admin/reports/${rm.id}/resolve`, { outcome: "no_action" })).status === 400);
    const q2 = (await admin.get("/v1/admin/reports?limit=100")).body;
    check("and it moves to the resolved list and the log", q2.open === q1.open - 1 && !q2.items.some((r: any) => r.id === rm.id) && (await admin.get("/v1/admin/reports?status=resolved")).body.items[0].id === rm.id && (await admin.get("/v1/admin/actions")).body.items.some((a: any) => a.action === "report" && a.detail.report === rm.id));
    check("a resolved thing can be reported again", (await report(alice, { target: "message", id: msg.id, orderId: paid.id, reason: "harassment" })).status === 200 && (await sql`select 1 from reports where target_id = ${msg.id}`).length === 2);

    /** what `p` can find of the other one */
    const seen = async (p: Person, o: { service: string; creator: string; job?: string }) => {
      const has = async (path: string, key: string, id: string) => !!(await p.get(path)).body[key]?.some((x: any) => x.id === id);
      return {
        services: await has("/v1/market/services", "items", o.service),
        service: (await p.get(`/v1/market/services/${o.service}`)).status === 200,
        order: (await p.post("/v1/market/orders", { serviceId: o.service })).status === 200,
        creators: await has("/v1/market/creators", "items", o.creator),
        creator: (await p.get(`/v1/market/creators/${o.creator}`)).status === 200,
        kit: (await p.get(`/v1/mediakit/${o.creator}`)).status === 200,
        ...(o.job ? { jobs: await has("/v1/market/jobs", "items", o.job), job: (await p.get(`/v1/market/jobs/${o.job}`)).status === 200 } : {}),
      };
    };
    const bobCr = String((await sql`select id from creators where user_id = ${bob.id}`)[0].id);
    const sides = () => Promise.all([seen(alice, { service: bobSvc, creator: bobCr, job: job2.id }), seen(bob, { service: aliceSvc, creator: aliceCr })]);
    const everything = (v: object[], want: boolean) => v.every((x) => Object.values(x).every((y) => y === want));
    const open = await sides();
    check("before a block each finds the other", everything(open, true), open);
    const offersBefore = (await bob.get("/v1/market/jobs/mine")).body.posted.find((j: any) => j.id === job1.id).proposalCount;
    const toPay = async () => [(await bob.get("/v1/me/waiting")).body.employerOrders, (await bob.get("/v1/employer/overview")).body.ordersToDo];
    const toPayBefore = await toPay();
    check("and the offer is there", offersBefore === 1 && (await bob.get(`/v1/market/jobs/${job1.id}`)).body.proposals.length === 1 && (await bob.get("/v1/me/waiting")).body.employerOffers === 1 && (await alice.get("/v1/me/waiting")).body.invites === 1);

    check("blocking yourself is refused", (await alice.post("/v1/safety/blocks", { id: aliceCr })).status === 400);
    check("and someone who does not exist", (await alice.post("/v1/safety/blocks", { id: "nobody" })).status === 404 && (await alice.post("/v1/safety/blocks", {})).status === 404);
    const viaReport = await report(alice, { target: "job", id: job2.id, reason: "scam", block: true });
    check("a report can block at the same time", viaReport.body.blocked === true, viaReport.body);
    const list = (await alice.get("/v1/safety/blocks")).body;
    check("the list names them as they were known, without their account", list.total === 1 && list.items[0].name === job2.brandName && !JSON.stringify(list).includes(bob.id), list);
    check("blocking twice keeps one", (await alice.post("/v1/safety/blocks", { id: bob.id })).body.block?.id === list.items[0].id && (await alice.get("/v1/safety/blocks")).body.total === 1);
    check("the other side is not told", (await bob.get("/v1/safety/blocks")).body.total === 0);

    const closed = await sides();
    check("now neither finds the other: services, profile, page, jobs, new orders", everything(closed, false), closed);
    check("signed out, the public pages stay public", (await call(null, "GET", `/v1/market/services/${aliceSvc}`)).status === 200);
    check("offers are hidden from both", (await bob.get(`/v1/market/jobs/${job1.id}`)).body.proposals.length === 0 && (await bob.get("/v1/market/jobs/mine")).body.posted.find((j: any) => j.id === job1.id).proposalCount === 0 && !(await alice.get("/v1/market/jobs/mine")).body.offered.length);
    check("no new offer, and no hire from the old one", (await alice.post(`/v1/market/jobs/${job2.id}/proposals`, { message: "ขอยื่นข้อเสนอสำหรับงานนี้ครับ ทำได้ทันทีเลย", price: 1500, days: 5 })).status === 404 && (await bob.post(`/v1/market/jobs/${job1.id}/proposals/${offer.id}/accept`)).status === 404);
    check("invites are gone and new ones do not arrive", !(await alice.get("/v1/hub/invites")).body.items.length && (await alice.post(`/v1/hub/invites/${invite.id}`, { accept: true })).status === 404 && (await bob.post(`/v1/employer/campaigns/${camp3.id}/invite`, { creatorIds: [aliceCr] })).body.invited === 0);
    check("the campaign does not list them", !(await bob.get(`/v1/employer/campaigns/${camp2.id}`)).body.members.length && (await bob.get("/v1/employer/campaigns")).body.items.find((x: any) => x.id === camp2.id).memberCount === 0);
    check("the deal link does not open", (await bob.get(`/v1/market/deals/${deal.token}`)).status === 404 && (await bob.post(`/v1/market/deals/${deal.token}/accept`)).status === 404);
    check("the badges agree", (await bob.get("/v1/me/waiting")).body.employerOffers === 0 && (await bob.get("/v1/employer/overview")).body.proposalsNew === 0 && (await alice.get("/v1/me/waiting")).body.invites === 0 && (await alice.get("/v1/hub/overview")).body.invitesNew === 0);
    const toPayAfter = await toPay();
    check("an unpaid order that cannot go on waits for nobody", toPayBefore[0] >= 1 && toPayBefore[0] === toPayBefore[1] && toPayAfter.every((n) => n === 0), { toPayBefore, toPayAfter });
    check("saved people too", !(await bob.get("/v1/employer/saved")).body.items.length && (await bob.put(`/v1/employer/saved/${aliceCr}`, {})).status === 404);

    const [va, vb] = [await alice.get(`/v1/market/orders/${paid.id}`), await bob.get(`/v1/market/orders/${paid.id}`)];
    check("the chat is closed for both, and only the blocker can undo it", [va, vb].every((v) => v.body.order.chatClosed === true && !v.body.order.messages.length && !v.body.contact) && va.body.order.blockId === list.items[0].id && !("blockId" in vb.body.order), { a: va.body.order, b: vb.body.order });
    const inList = (await bob.get("/v1/market/orders")).body.items.find((x: any) => x.id === paid.id);
    check("in the list of orders as well", inList?.chatClosed === true && !inList.messages.length, inList);
    const tries = [await alice.post(`/v1/market/orders/${paid.id}/messages`, { text: "สวัสดี" }), await bob.post(`/v1/market/orders/${paid.id}/messages`, { text: "สวัสดี" })];
    check("no message goes either way", tries.every((r) => r.status === 403 && r.body.code === "blocked"), tries);
    await alice.post(`/v1/market/orders/${paid.id}/actions`, { action: "accept_terms" });
    const draft = await alice.post(`/v1/market/orders/${paid.id}/actions`, { action: "submit_draft", link: "https://example.com/draft" });
    check("work that is paid for goes on", draft.status === 200 && draft.body.order.status === "draft_submitted" && (await bob.post(`/v1/market/orders/${paid.id}/actions`, { action: "approve_draft" })).body.order.status === "draft_approved", draft.body);
    openPayments("manual");
    const payTry = await bob.post("/v1/payments/checkout", { kind: "order", itemId: unpaidOrder.id });
    check("an order that is not paid yet cannot start", payTry.status === 403 && (await bob.post(`/v1/market/orders/${unpaidOrder.id}/actions`, { action: "pay" })).status === 403, payTry.body);
    check("but can be cancelled", (await bob.post(`/v1/market/orders/${unpaidOrder.id}/actions`, { action: "cancel" })).body.order.status === "cancelled");
    check("the admin still sees the chat", (await admin.get(`/v1/admin/money/orders/${paid.id}`)).body.order.messages.some((m: any) => m.id === msg.id));

    check("only the blocker can unblock", (await bob.del(`/v1/safety/blocks/${list.items[0].id}`)).status === 404);
    await bob.post("/v1/safety/blocks", { id: aliceCr });
    await alice.del(`/v1/safety/blocks/${list.items[0].id}`);
    const half = await sides();
    check("with a block from each side, undoing one is not enough", everything(half, false), half);
    const bobs = (await bob.get("/v1/safety/blocks")).body.items[0];
    check("a creator is listed by their profile", bobs.name === "alice" && bobs.handle === `a${run}`, bobs);
    check("unblocked", (await bob.del(`/v1/safety/blocks/${bobs.id}`)).status === 200);
    const again = await sides();
    check("everything is back", everything(again, true), again);
    check("with the old messages and the offer", (await bob.get(`/v1/market/orders/${paid.id}`)).body.order.messages.some((m: any) => m.id === msg.id) && (await bob.get(`/v1/market/jobs/${job1.id}`)).body.proposals.length === 1 && (await alice.post(`/v1/market/orders/${paid.id}/messages`, { text: "คุยต่อได้" })).status === 200);
    await alice.post("/v1/safety/blocks", { id: bob.id });

    // what deleting an account leaves of all this
    await sql`update orders set status = 'cancelled' where ${bob.id} in (buyer_id) or creator_id = ${bobCr} or creator_id = ${aliceCr}`;
    const goneBob = await bob.post("/v1/me/delete", { confirm: "DELETE" });
    const about = await sql`select content from reports where reported_user_id = ${bob.id}`;
    check("deleting an account ends its blocks and takes its name out of reports", goneBob.status === 200 && (await alice.get("/v1/safety/blocks")).body.total === 0 && about.length >= 4 && !JSON.stringify(about).includes("bob"), { goneBob: goneBob.body, about });
    openPayments("closed");
  }

  section("taking reported content down, and putting it back");
  {
    openPayments("manual");
    const seller = await person("seller", "creator");
    const shop = await person("shop", "brand");
    const reader = await person("reader", "brand");
    const helper = await person("helper", "creator");
    const sellerCr = await publishCreator(seller, `s${run}`);
    const helperCr = await publishCreator(helper, `h${run}`);
    // big enough to be among the matches
    await sql`update creators set platforms = '[{"platform":"tiktok","followers":2000000,"avgViews":8000}]' where id = ${sellerCr}`;
    const svcA = (await addService(seller)).service.id;
    const svcB = (await addService(seller)).service.id;
    const report = async (p: Person, b: Record<string, unknown>) => p.post("/v1/safety/reports", { reason: "scam", ...b });
    const reports = async (status = "open") => (await admin.get(`/v1/admin/reports?status=${status}&limit=100`)).body.items as any[];
    const onQueue = async (id: string) => (await reports()).find((r) => (r.path ?? "").endsWith(id));
    const logged = async (action: string, reportId: string) => (await sql`select detail from admin_actions where action = ${action} and detail->>'report' = ${reportId}`).length;
    const hire = async () => (await shop.post("/v1/market/orders", { serviceId: svcA })).body.order;
    const orderOf = async (p: Person, id: string) => (await p.get(`/v1/market/orders/${id}`)).body.order;
    const listed = async (p: Person, id: string) => (await p.get("/v1/market/orders")).body.items.find((x: any) => x.id === id);

    /* ---- a service ---- */
    const paid = await hire();
    await sql`update orders set status = 'in_progress', contact_unlocked = true, due_at = now() + interval '7 days' where id = ${paid.id}`;
    const waiting = await hire();
    const dropped = await hire();
    await reader.put(`/v1/employer/saved/${sellerCr}`, {});
    await report(reader, { target: "service", id: svcA });
    await report(shop, { target: "service", id: svcA, reason: "fake" });
    const rs = await onQueue(svcA);
    check("a reported service stands until an admin decides", rs?.state === "shown" && !("removedAt" in rs), rs);
    const post = (p: Person, what: string, id = rs.id) => p.post(`/v1/admin/reports/${id}/${what}`);
    check("only an admin takes things down, puts them back or reads a chat", [await post(reader, "takedown"), await post(seller, "restore"), await reader.get(`/v1/admin/reports/${rs.id}/chat`)].every((r) => r.status === 403) && (await call(null, "POST", `/v1/admin/reports/${rs.id}/takedown`)).status === 401);

    /** where `p` finds the service: the lists, its page, the profile, the media kit, the numbers, and ordering it */
    const finds = async (p: Person | null) => {
      const get = async (path: string) => (await call(p?.token ?? null, "GET", path)).body;
      return {
        list: (await get("/v1/market/services")).items.some((x: any) => x.id === svcA),
        page: !!(await get(`/v1/market/services/${svcA}`)).service,
        more: (await get(`/v1/market/services/${svcB}`)).more.some((x: any) => x.id === svcA),
        profile: (await get(`/v1/market/creators/${sellerCr}`)).services.some((x: any) => x.id === svcA),
        card: (await get("/v1/market/creators")).items.find((x: any) => x.id === sellerCr).serviceCount === 2,
        kit: (await get(`/v1/mediakit/s${run}`)).services.some((x: any) => x.id === svcA),
        ...(p
          ? {
              saved: (await get("/v1/employer/saved")).items[0].serviceCount === 2,
              match: (await p.post("/v1/employer/match", { brief: "อยากได้คลิปรีวิวเซรั่มหน้าใสลง TikTok", category: "beauty", platform: "tiktok", followerMin: 1_500_000 })).body.results.find((x: any) => x.creator.id === sellerCr).creator.serviceCount === 2,
            }
          : {}),
      };
    };
    const every = (v: object, want: boolean) => Object.values(v).every((x) => x === want);
    const before = [await finds(reader), await finds(null)];
    check("before: everyone finds it", before.every((v) => every(v, true)), before);
    const toPay = async () => (await shop.get("/v1/me/waiting")).body.employerOrders;
    const toPayBefore = await toPay();
    const down = await post(admin, "takedown");
    check("an admin takes it down", down.status === 200 && down.body.report.state === "removed" && !!down.body.report.removedAt && down.body.report.status === "open", down.body);
    const twice = await post(admin, "takedown");
    check("twice changes nothing and is logged once", twice.body.report.removedAt === down.body.report.removedAt && (await logged("takedown", rs.id)) === 1, twice.body);
    const after = [await finds(reader), await finds(null)];
    check("now nobody finds it", after.every((v) => every(v, false)), after);
    check("nor orders it, nor reports it again", (await reader.post("/v1/market/orders", { serviceId: svcA })).status === 404 && (await report(helper, { target: "service", id: svcA })).status === 404);
    check("every report on it says so", (await reports()).filter((r) => (r.path ?? "").endsWith(svcA) && r.state === "removed").length === 2);
    const own = [(await seller.get(`/v1/market/services/${svcA}`)).body.service, (await seller.get(`/v1/market/creators/${sellerCr}`)).body.services.find((x: any) => x.id === svcA), (await seller.get("/v1/hub/services")).body.items.find((x: any) => x.id === svcA)];
    check("its owner still does, marked, with the status they chose", own.every((x) => !!x?.removedAt && x.status === "published"), own);
    const edits = [await seller.put(`/v1/hub/services/${svcA}`, { title: "รีวิวสินค้าอีกครั้งหนึ่ง" }), await seller.put(`/v1/hub/services/${svcA}`, { publish: true })];
    check("but cannot change it or put it on sale", edits.every((r) => r.status === 403 && r.body.code === "removed"), edits);
    check("it counts as neither on sale nor a draft", JSON.stringify((await seller.get("/v1/hub/overview")).body.services) === JSON.stringify({ published: 1, draft: 0 }));

    await seller.post(`/v1/market/orders/${paid.id}/actions`, { action: "accept_terms" });
    const draft = await seller.post(`/v1/market/orders/${paid.id}/actions`, { action: "submit_draft", link: "https://example.com/draft" });
    check("an order that is paid goes on to the end", draft.body.order?.status === "draft_submitted" && !("sourceRemoved" in draft.body.order) && (await shop.post(`/v1/market/orders/${paid.id}/actions`, { action: "approve_draft" })).body.order?.status === "draft_approved" && (await seller.post(`/v1/market/orders/${paid.id}/actions`, { action: "submit_post", link: "https://example.com/post" })).body.order?.status === "posted" && (await shop.post(`/v1/market/orders/${paid.id}/actions`, { action: "confirm_post" })).body.order?.status === "completed", draft.body);
    const pays = [await shop.post("/v1/payments/checkout", { kind: "order", itemId: waiting.id }), await shop.post(`/v1/market/orders/${waiting.id}/actions`, { action: "pay" })];
    check("one that is not paid yet cannot be", pays.every((r) => r.status === 403 && r.body.code === "removed"), pays);
    const stopped = [await orderOf(shop, waiting.id), await listed(shop, waiting.id), await orderOf(seller, waiting.id), await listed(seller, waiting.id)];
    check("and both sides see why", stopped.every((x) => x.sourceRemoved === true && x.status === "awaiting_payment"), stopped);
    check("it waits for nobody", toPayBefore === 2 && (await toPay()) === 0 && (await shop.get("/v1/employer/overview")).body.ordersToDo === 0, { toPayBefore, now: await toPay() });
    check("it can be cancelled", (await shop.post(`/v1/market/orders/${dropped.id}/actions`, { action: "cancel" })).body.order?.status === "cancelled");

    const done = await admin.post(`/v1/admin/reports/${rs.id}/resolve`, { outcome: "action_taken", note: "นำออกแล้ว" });
    check("the report is resolved on its own", done.body.report?.status === "resolved" && done.body.report.state === "removed", done.body);
    const back = await post(admin, "restore");
    check("a resolved report can still put it back", back.body.report?.state === "shown" && !("removedAt" in back.body.report) && back.body.report.status === "resolved" && (await logged("restore", rs.id)) === 1, back.body);
    const again = [await finds(reader), await finds(null)];
    check("and everyone finds it again", again.every((v) => every(v, true)), again);
    check("the unpaid order can be paid again", !("sourceRemoved" in (await orderOf(shop, waiting.id))) && (await shop.post("/v1/payments/checkout", { kind: "order", itemId: waiting.id })).status === 200 && (await toPay()) === 1);

    /* ---- a review ---- */
    const stars = async () => {
      const [p] = await sql`select rating, review_count from creators where id = ${sellerCr}`;
      const [s] = await sql`select rating, review_count from services where id = ${svcA}`;
      return [p.rating, p.review_count, s.rating, s.review_count].join(" ");
    };
    const second = await hire();
    await sql`update orders set status = 'completed' where id = ${second.id}`;
    const all = (n: number) => ({ response: n, service: n, skill: n, value: n });
    await shop.post(`/v1/market/orders/${paid.id}/review`, { scores: all(5), text: "ดีมาก" });
    await shop.post(`/v1/market/orders/${second.id}/review`, { scores: all(1), text: `รีวิวกลั่นแกล้ง ${run}` });
    const bad1 = (await seller.get(`/v1/market/creators/${sellerCr}`)).body.reviews.find((r: any) => r.rating === 1);
    check("two reviews count", (await stars()) === "3 2 3 2", await stars());
    await report(seller, { target: "review", id: bad1.id, reason: "fake" });
    const rr = (await reports()).find((r) => r.target === "review" && r.content.text.includes(run));
    const hidden = await post(admin, "takedown", rr.id);
    check("a review comes down, and its stars with it", hidden.body.report?.state === "removed" && (await stars()) === "5 1 5 1", { hidden: hidden.body, stars: await stars() });
    const reviewsFor = async (p: Person | null, path: string) => (await call(p?.token ?? null, "GET", path)).body.reviews.filter((r: any) => r.id === bad1.id);
    const paths = [`/v1/market/creators/${sellerCr}`, `/v1/market/services/${svcA}`];
    const read = await Promise.all(paths.flatMap((x) => [reviewsFor(null, x), reviewsFor(reader, x), reviewsFor(seller, x)]));
    check("nobody reads it, the creator neither", read.every((r) => !r.length) && !("review" in (await orderOf(seller, second.id))) && !("review" in (await listed(seller, second.id))), read);
    const wrote = await Promise.all(paths.map((x) => reviewsFor(shop, x)));
    check("whoever wrote it does, marked", wrote.every((r) => r.length === 1 && !!r[0].removedAt) && !!(await orderOf(shop, second.id)).review.removedAt && !!(await listed(shop, second.id)).review.removedAt, wrote);
    check("and cannot write another", (await shop.post(`/v1/market/orders/${second.id}/review`, { scores: all(1), text: "อีกรอบ" })).status === 400);
    const third = await hire();
    await sql`update orders set status = 'completed' where id = ${third.id}`;
    await shop.post(`/v1/market/orders/${third.id}/review`, { scores: all(3), text: "พอใช้" });
    await post(admin, "restore", rr.id);
    check("put back, it counts again beside newer ones", (await stars()) === "3 3 3 3" && (await reviewsFor(reader, paths[0])).length === 1 && !("removedAt" in (await orderOf(seller, second.id)).review), await stars());
    const [seeded] = await sql`select r.id, r.creator_id, r.rating, c.rating as avg, c.review_count as n from reviews r join creators c on c.id = r.creator_id where c.demo and c.review_count > 5 and r.removed_at is null limit 1`;
    if (seeded) {
      await report(reader, { target: "review", id: seeded.id, reason: "fake" });
      const ours = (await sql`select id from reports where target_id = ${seeded.id} and reporter_id = ${reader.id}`)[0].id;
      const numbers = async () => (await sql`select rating, review_count as n from creators where id = ${seeded.creator_id}`)[0];
      await post(admin, "takedown", ours);
      const less = await numbers();
      await post(admin, "restore", ours);
      const same = await numbers();
      check("a sample profile keeps the reviews it came with", less.n === seeded.n - 1 && same.n === seeded.n && Math.abs(same.rating - seeded.avg) < 0.11, { seeded, less, same });
    }

    /* ---- a message ---- */
    const say = async (p: Person, text: string) => (await p.post(`/v1/market/orders/${third.id}/messages`, { text })).body.order.messages.find((m: any) => m.text === text);
    for (let i = 0; i < 12; i++) await say(i % 2 ? seller : shop, `ก่อนหน้า ${i} ${run}`);
    const rude = await say(shop, `ข้อความข่มขู่ ${run}`);
    for (let i = 0; i < 3; i++) await say(seller, `หลังจากนั้น ${i} ${run}`);
    await report(seller, { target: "message", id: rude.id, orderId: third.id, reason: "harassment" });
    const rm = (await reports()).find((r) => r.target === "message" && r.content.text === rude.text);
    const chat = (await admin.get(`/v1/admin/reports/${rm.id}/chat`)).body;
    const at = chat.messages.findIndex((m: any) => m.id === rude.id);
    const whole = (await sql`select jsonb_array_length(messages) as n from orders where id = ${third.id}`)[0].n;
    check("the admin reads what was said around it", chat.messageId === rude.id && at === 10 && chat.messages.length === 14 && chat.later === 0 && chat.earlier === whole - 14 && chat.buyerName === "shop" && chat.creatorName === "seller" && chat.orderId === third.id, chat);
    check("every look is logged", (await admin.get(`/v1/admin/reports/${rm.id}/chat`)).status === 200 && (await logged("report_chat", rm.id)) === 2);
    check("there is no chat around a service", (await admin.get(`/v1/admin/reports/${rs.id}/chat`)).status === 400 && (await admin.get("/v1/admin/reports/nothing/chat")).status === 404);
    await post(admin, "takedown", rm.id);
    const inChat = async (p: Person) => [(await orderOf(p, third.id)).messages, (await listed(p, third.id)).messages].map((ms: any[]) => ms.find((m) => m.id === rude.id));
    const [theirs, mine] = [await inChat(seller), await inChat(shop)];
    check("a message comes down for the other side", theirs.every((m) => !m) && !JSON.stringify(await orderOf(seller, third.id)).includes(rude.text), theirs);
    check("and stays, marked, with whoever wrote it", mine.every((m) => m?.text === rude.text && !!m.removedAt), mine);
    check("the rest of the chat goes on", !!(await say(seller, `คุยต่อ ${run}`)) && (await orderOf(shop, third.id)).messages.length === whole + 1);
    const seenByAdmin = [(await admin.get(`/v1/admin/reports/${rm.id}/chat`)).body, (await admin.get(`/v1/admin/money/orders/${third.id}`)).body.order];
    check("the admin still sees it", seenByAdmin.every((x) => !!x.messages.find((m: any) => m.id === rude.id)?.removedAt));
    check("nobody reports it twice", (await report(seller, { target: "message", id: rude.id, orderId: third.id })).status === 404);
    await post(admin, "restore", rm.id);
    check("and it comes back where it was", (await inChat(seller)).every((m) => m?.text === rude.text && !("removedAt" in m)) && (await orderOf(seller, third.id)).messages.findIndex((m: any) => m.id === rude.id) === whole - 4);

    /* ---- a job post ---- */
    const jobBody = { title: "หาคนรีวิวเครื่องปั่น", body: "รีวิวเครื่องปั่นน้ำผลไม้ ลง TikTok หนึ่งคลิป ส่งสินค้าให้", budgetMin: 1000, budgetMax: 2000, category: "beauty", platforms: ["tiktok"] };
    const job = (await shop.post("/v1/market/jobs", jobBody)).body.job;
    const offerOf = async (p: Person) => (await p.post(`/v1/market/jobs/${job.id}/proposals`, { message: "ทำรีวิวของใช้ในบ้านมาสามปี ส่งร่างแรกภายในสามวัน", price: 1500, days: 5 })).body.proposal;
    const taken = await offerOf(seller);
    const open = await offerOf(helper);
    const hired = (await shop.post(`/v1/market/jobs/${job.id}/proposals/${taken.id}/accept`)).body.order;
    await sql`update orders set status = 'in_progress' where id = ${hired.id}`;
    await report(reader, { target: "job", id: job.id });
    const rj = await onQueue(job.id);
    const sees = async (p: Person | null) => {
      const get = (path: string) => call(p?.token ?? null, "GET", path);
      return [(await get("/v1/market/jobs")).body.items.some((x: any) => x.id === job.id), (await get(`/v1/market/jobs/${job.id}`)).status === 200];
    };
    const offers = async () => [(await shop.get("/v1/me/waiting")).body.employerOffers, (await shop.get("/v1/employer/overview")).body.proposalsNew, (await shop.get("/v1/employer/overview")).body.jobsOpen, (await helper.get("/v1/hub/overview")).body.proposalsWaiting, (await helper.get("/v1/market/jobs/mine")).body.offered.length].join(" ");
    check("before: the post is on the board with its offers", (await sees(reader)).every(Boolean) && (await sees(null)).every(Boolean) && (await offers()) === "1 1 1 1 1", await offers());
    await post(admin, "takedown", rj.id);
    check("a post comes off the board", [...(await sees(reader)), ...(await sees(null)), ...(await sees(helper))].every((x) => !x));
    check("with its offers and its numbers", (await offers()) === "0 0 0 0 0", await offers());
    const kept = [(await shop.get(`/v1/market/jobs/${job.id}`)).body, { job: (await shop.get("/v1/market/jobs/mine")).body.posted.find((j: any) => j.id === job.id) }];
    check("the poster still opens it, marked", kept.every((x) => !!x.job?.removedAt && x.job.status === "open") && kept[0].proposals.length === 2, kept);
    const late = await shop.post(`/v1/market/jobs/${job.id}/proposals/${open.id}/accept`);
    check("nobody is hired from it any more", late.status === 403 && late.body.code === "removed" && (await sql`select status from proposals where id = ${open.id}`)[0].status === "sent", late.body);
    check("no offer arrives and no promotion is sold", (await reader.post(`/v1/market/jobs/${job.id}/proposals`, {})).status >= 400 && (await shop.post("/v1/payments/checkout", { kind: "job_featured", itemId: job.id })).status === 400);
    const going = (await seller.get(`/v1/market/orders/${hired.id}`)).body;
    check("who was hired and paid keeps the order and its brief", going.order.status === "in_progress" && !("sourceRemoved" in going.order) && going.brief?.body === jobBody.body, going.brief);
    await post(admin, "restore", rj.id);
    check("put back, the post and its offers are there", (await sees(reader)).every(Boolean) && (await offers()) === "1 1 1 1 1" && (await shop.post(`/v1/market/jobs/${job.id}/proposals/${open.id}/accept`)).status === 200, await offers());

    /* ---- the post of a campaign ---- */
    const camp = (await shop.post("/v1/employer/campaigns", { title: "แคมเปญเครื่องปั่น", budgetPerCreator: 1500, publish: true })).body.campaign;
    await shop.post(`/v1/employer/campaigns/${camp.id}/invite`, { creatorIds: [sellerCr] });
    const asked = (await seller.get("/v1/hub/invites")).body.items.find((x: any) => x.campaign.title === camp.title);
    await helper.post(`/v1/market/jobs/${camp.jobId}/proposals`, { message: "ขอร่วมแคมเปญนี้ ถ่ายรีวิวเครื่องใช้ในครัวเป็นประจำอยู่แล้ว", price: 1500, days: 5 });
    await report(reader, { target: "job", id: camp.jobId });
    const rc = await onQueue(camp.jobId);
    await post(admin, "takedown", rc.id);
    const view = (await shop.get(`/v1/employer/campaigns/${camp.id}`)).body;
    const member = view.members.find((m: any) => m.creatorId === helperCr);
    check("the employer sees that the campaign's post is down", view.campaign.jobOpen === false && view.campaign.jobRemoved === true && !!member, view.campaign);
    const stops = [await shop.post(`/v1/employer/campaigns/${camp.id}/members/${member.id}/hire`), await shop.post(`/v1/employer/campaigns/${camp.id}/invite`, { creatorIds: [helperCr] }), await shop.patch(`/v1/employer/campaigns/${camp.id}`, { publish: true })];
    check("it hires, invites and opens nobody", stops.every((r) => r.status === 403 && r.body.code === "removed"), stops);
    check("its invitations are gone", !(await seller.get("/v1/hub/invites")).body.items.some((x: any) => x.id === asked.id) && (await seller.post(`/v1/hub/invites/${asked.id}`, { accept: true })).status === 404 && (await seller.get("/v1/me/waiting")).body.invites === 0 && (await seller.get("/v1/hub/overview")).body.invitesNew === 0);
    await shop.patch(`/v1/employer/campaigns/${camp.id}`, { brief: { sellingPoints: "ปั่นเร็ว" } });
    check("editing the campaign does not bring the post back", !!(await sql`select removed_at from jobs where id = ${camp.jobId}`)[0].removed_at && (await call(null, "GET", `/v1/market/jobs/${camp.jobId}`)).status === 404);
    await post(admin, "restore", rc.id);
    check("restoring does", (await shop.get(`/v1/employer/campaigns/${camp.id}`)).body.campaign.jobOpen === true && (await seller.get("/v1/hub/invites")).body.items.some((x: any) => x.id === asked.id) && (await shop.post(`/v1/employer/campaigns/${camp.id}/members/${member.id}/hire`)).status === 200);
    const unpaid = async () => (await shop.get(`/v1/employer/campaigns/${camp.id}`)).body.members.find((m: any) => m.id === member.id)?.order;
    const payable = await unpaid();
    await post(admin, "takedown", rc.id);
    const stuck = await unpaid();
    await post(admin, "restore", rc.id);
    check("a hire that is not paid yet is marked in the campaign while the post is down", payable?.status === "awaiting_payment" && !("stuck" in payable) && stuck?.stuck === true && !("stuck" in (await unpaid())), [payable, stuck]);

    /* ---- what cannot be taken down ---- */
    await report(reader, { target: "user", id: sellerCr, reason: "fake" });
    const ru = (await reports()).find((r) => r.target === "user" && r.reporter?.id === reader.id);
    check("a person is not content", !("state" in ru) && (await post(admin, "takedown", ru.id)).status === 400, ru);
    await report(reader, { target: "service", id: svcB });
    const rb = await onQueue(svcB);
    await seller.del(`/v1/hub/services/${svcB}`);
    check("what its owner deleted is gone", (await onQueue(svcB)).state === "gone" && (await post(admin, "takedown", rb.id)).status === 404 && (await post(admin, "restore", rb.id)).status === 404);
    check("nor a report that does not exist", (await post(admin, "takedown", "nothing")).status === 404);
    const acts = (await admin.get("/v1/admin/actions")).body.items.filter((a: any) => a.detail.report === rm.id);
    check("the log says who did what", ["takedown", "restore", "report_chat"].every((x) => acts.some((a: any) => a.action === x && a.detail.target === "message" && a.detail.order === third.id)), acts);
    openPayments("closed");
  }

  section("lists longer than one page");
  {
    const reader = await person("pager", "creator");
    const buyer = await person("pagerbuyer", "brand");
    const me = await publishCreator(reader, `p${run}`);
    const other = await publishCreator(await person("pagerother", "creator"), `q${run}`);
    const tag = `pg${run}`;
    /** follows nextCursor to the end; `between` runs after the first page, like somebody else using the app */
    const walk = async (who: Person | null, path: string, limit: number | "", between?: () => Promise<unknown>) => {
      const join = path.includes("?") ? "&" : "?";
      const items: any[] = [];
      const totals: number[] = [];
      let cursor: string | null = "";
      let pages = 0;
      let first: any;
      do {
        const r: Res = await call(who?.token ?? null, "GET", `${path}${join}${new URLSearchParams({ ...(limit ? { limit: String(limit) } : {}), ...(cursor ? { cursor } : {}) })}`);
        if (r.status !== 200 || !Array.isArray(r.body.items)) return { items, ids: items.map((x) => String(x.id)), totals, pages, first: r.body, failed: r as Res | undefined };
        first ??= r.body;
        items.push(...r.body.items);
        totals.push(r.body.total);
        cursor = r.body.nextCursor;
        if (++pages === 1) await between?.();
      } while (cursor && pages < 60);
      return { items, ids: items.map((x) => String(x.id)), totals, pages, first, failed: undefined as Res | undefined };
    };
    /** a list of more than `cap` rows: the old call still gets `cap` of them, and pages get all, each once, in the same order */
    const pages = async (name: string, who: Person | null, path: string, cap: number, expected: number, limit = 37) => {
      const old = (await call(who?.token ?? null, "GET", path)).body;
      check(`${name}: a call without a limit still gets ${cap}`, old?.items?.length === Math.min(cap, expected) && old.total === expected && (expected > cap ? typeof old.nextCursor === "string" : old.nextCursor === null), { n: old?.items?.length, total: old?.total, expected, error: old?.error });
      const all = await walk(who, path, limit);
      check(`${name}: pages reach all ${expected}`, !all.failed && all.items.length === expected && new Set(all.ids).size === expected, { n: all.items.length, unique: new Set(all.ids).size, failed: all.failed });
      check(`${name}: every page says how many there are`, all.totals.every((t) => t === expected), all.totals);
      const big = await walk(who, path, "");
      check(`${name}: the order does not depend on the page size`, JSON.stringify(big.ids) === JSON.stringify(all.ids) && JSON.stringify(old?.items?.map((x: any) => String(x.id))) === JSON.stringify(all.ids.slice(0, cap)), undefined);
      return all;
    };
    const count = async (q: Piece) => Number((await q)[0].n);
    // ties on purpose (seven rows share a moment), and moments a millisecond cannot tell apart
    const at = (n: Piece) => sql`now() - make_interval(hours => (${n} / 7)::int) + (${n} % 2) * interval '3 microseconds'`;
    const i = sql`i`;

    await sql`
      insert into jobs (id, owner_id, brand_name, title, body, category, platforms, budget_min, budget_max, deliverables, due, created_at, featured_until)
      select ${tag} || '_job_' || i, ${buyer.id}, 'แบรนด์', 'หาครีเอเตอร์รีวิวสินค้า ' || i, ${tag}, 'beauty', '["tiktok"]', 500, 900, '["คลิป 1 คลิป"]', '2027-01-31', ${at(i)}, case when i % 50 = 0 then now() + interval '1 day' end
      from generate_series(1, 330) i`;
    const jobCount = await count(sql`select count(*)::int as n from jobs where status = 'open' and removed_at is null`);
    const jobs = await pages("jobs", null, "/v1/market/jobs", 300, jobCount);
    check("jobs: promoted posts lead across pages", jobs.items.findIndex((j) => !j.featured) === jobs.items.filter((j) => j.featured).length, jobs.items.slice(0, 12).map((j) => j.featured));
    await pages("jobs, with a filter", null, `/v1/market/jobs?category=beauty&q=${tag}`, 300, 330, 100);
    // a post comes in on top and another goes while somebody scrolls
    const gone = jobs.ids[3];
    const busy = await walk(null, `/v1/market/jobs?q=${tag}`, 40, async () => {
      await sql`insert into jobs (id, owner_id, brand_name, title, body, category, due) values (${`${tag}_job_new`}, ${buyer.id}, 'แบรนด์', 'ประกาศที่เพิ่งมา', ${tag}, 'beauty', '2027-01-31')`;
      await sql`delete from jobs where id = ${gone}`;
    });
    check("jobs: nothing is skipped or repeated when posts come and go", busy.items.length === 330 && new Set(busy.ids).size === 330, { n: busy.items.length, unique: new Set(busy.ids).size });

    const pkg = (price: Piece) => sql`jsonb_build_array(jsonb_build_object('tier', 'basic', 'name', 'มาตรฐาน', 'price', ${price}, 'days', 7, 'revisions', 2, 'deliverables', '["คลิป"]'::jsonb))`;
    await sql`
      insert into services (id, creator_id, title, category, platforms, description, packages, rating, review_count, orders, status, created_at)
      select ${tag} || '_svc_' || i, ${other}, 'รีวิว ' || i, 'beauty', '["tiktok"]', ${tag}, ${pkg(sql`500 + (i % 9) * 100`)}, round((3 + (i % 20) * 0.1)::numeric, 1), i % 5, i % 13, 'published', ${at(i)}
      from generate_series(1, 320) i`;
    const svcCount = await count(sql`select count(*)::int as n from services s join creators c on c.id = s.creator_id where s.status = 'published' and s.removed_at is null and c.status = 'published'`);
    for (const sort of ["recommended", "rating", "orders", "price_asc", "price_desc"]) {
      const got = await pages(`services by ${sort}`, null, `/v1/market/services?sort=${sort}`, 300, svcCount, 61);
      const price = got.items.map((x) => x.startingPrice);
      if (sort === "price_asc") check("services: cheapest first across pages", price.every((x, n) => !n || x >= price[n - 1]));
      if (sort === "price_desc") check("services: dearest first across pages", price.every((x, n) => !n || x <= price[n - 1]));
    }

    await sql`
      insert into creators (id, handle, name, bio, city, categories, platforms, rating, review_count, completed_orders, response_hours, on_time_pct, verified, status, rate_from, availability, joined_at)
      select ${tag} || '_cr_' || i, ${tag} || 'cr' || i, 'ครีเอเตอร์ ' || i, ${tag}, 'กรุงเทพ', '["beauty"]', jsonb_build_array(jsonb_build_object('platform', 'tiktok', 'followers', (i % 11) * 1000, 'avgViews', 10)),
        round((3 + (i % 20) * 0.1)::numeric, 1), i % 5, i % 17, i % 6, 80 + i % 20, i % 4 = 0, 'published', (i % 6) * 250, case when i % 9 = 0 then 'closed' else 'open' end, ${at(i)}
      from generate_series(1, 230) i`;
    const crCount = await count(sql`select count(*)::int as n from creators where status = 'published'`);
    for (const sort of ["recommended", "followers", "rating", "new", "price_asc"]) await pages(`creators by ${sort}`, reader, `/v1/market/creators?sort=${sort}`, 200, crCount, 43);

    await sql`
      insert into reviews (id, order_id, creator_id, buyer_name, rating, scores, text, created_at)
      select ${tag} || '_rev_' || i, 'none', ${me}, 'ผู้ซื้อ ' || i, 5, '{"response":5,"service":5,"skill":5,"value":5}', 'ดี', ${at(i)} from generate_series(1, 70) i`;
    const revs = await pages("reviews", null, `/v1/market/creators/${me}/reviews`, 50, 70, 20);
    const profile = (await call(null, "GET", `/v1/market/creators/p${run}`)).body;
    check("reviews: a profile opens with the first page and says where it goes on", profile.reviews.length === 50 && profile.reviewsPage.total === 70 && JSON.stringify(profile.reviews.map((r: any) => r.id)) === JSON.stringify(revs.ids.slice(0, 50)), profile.reviewsPage);
    await sql`
      insert into reviews (id, order_id, creator_id, buyer_name, rating, scores, text, created_at)
      select ${tag} || '_rev_o' || i, 'none', ${other}, 'ผู้ซื้อ ' || i, 5, jsonb_build_object('response', case when i <= 50 then 5 else 1 end, 'service', 4, 'skill', 5, 'value', 3), 'ดี', ${at(i)} from generate_series(1, 80) i`;
    const shop = (await call(null, "GET", `/v1/market/services/${tag}_svc_1`)).body;
    check("reviews: a service shows averages over all of them, not over the page", shop.reviews.length === 50 && shop.reviewsPage.total === 80 && Math.abs(shop.reviewScores.response - 3.5) < 1e-9 && shop.reviewScores.service === 4 && shop.reviewScores.value === 3, shop.reviewScores);
    const rest = (await call(null, "GET", `/v1/market/creators/p${run}/reviews?cursor=${profile.reviewsPage.nextCursor}`)).body;
    check("reviews: the rest follow from there", rest.items.length === 20 && rest.nextCursor === null && rest.items[0].id === revs.ids[50], { n: rest.items?.length });

    await sql`
      insert into deal_invites (id, token, creator_id, title, price, expires_at, created_at)
      select ${tag} || '_deal_' || i, ${tag} || '_' || i, ${me}, 'ดีล ' || i, 900, now() + interval '5 days', ${at(i)} from generate_series(1, 64) i`;
    await pages("deal links", reader, "/v1/market/deals", 50, 64, 15);
    check("deal links: only their own", (await stranger.get("/v1/market/deals")).body.total === 0);

    await sql`
      insert into creator_videos (id, user_id, title, url, bytes, project_json, created_at)
      select ${tag} || '_vid_' || i, ${reader.id}, 'คลิป ' || i, 'https://example.test/' || i || '.mp4', 10, case when i % 3 = 0 then '{"v":1}'::jsonb end, ${at(i)} from generate_series(1, 320) i`;
    await pages("videos", reader, "/v1/hub/videos", 300, 320, 24);
    const made = await pages("videos with a project", reader, "/v1/hub/videos?project=1", 300, 106, 30);
    await sql`update creator_videos set parent_video_id = ${tag} || '_vid_300' where id in (${tag} || '_vid_1', ${tag} || '_vid_2')`;
    const family = (await reader.get(`/v1/hub/videos?family=${tag}_vid_300`)).body;
    check("videos: one clip with its versions", family.total === 3 && ["1", "2", "300"].every((n) => family.items.some((v: any) => v.id === `${tag}_vid_${n}`)), family.total);
    check("videos: a list never carries the project itself", made.items.every((v) => v.hasProject && !v.projectJson));

    await sql`
      insert into templates (id, title, description, category, tags, aspect_ratio, duration, slot_count, spec, cover, preview_video, author_id, author_name, author_handle, price, uses, source, status, created_at)
      select ${tag} || '_tpl_' || i, 'เทมเพลต ' || i, '', t.category, '[]', t.aspect_ratio, t.duration, t.slot_count, t.spec, t.cover, case when i % 4 = 0 then '/x.mp4' end, 'nobody', 'ใคร', 'who', (i % 3) * 20, i % 8, case when i % 5 = 0 then 'edity' else 'community' end, 'published', ${at(i)}
      from generate_series(1, 520) i, (select * from templates order by id limit 1) t`;
    const tplCount = await count(sql`select count(*)::int as n from templates where status = 'published'`);
    for (const sort of ["recommended", "popular", "new"]) await pages(`templates by ${sort}`, null, `/v1/templates?sort=${sort}`, 500, tplCount, 90);
    const paid = await count(sql`select count(*)::int as n from templates where status = 'published' and price > 0`);
    await pages("paid templates", null, "/v1/templates?sort=paid", 500, paid, 48);
    const unpaid = await pages("templates that need no buying, without an account", null, "/v1/templates?usable=1", 500, tplCount - paid, 70);
    check("templates: usable=1 sends none that is locked", unpaid.items.every((t) => t.price === 0 || t.owned));
    await sql`insert into template_purchases (user_id, template_id, price) values (${reader.id}, ${tag} || '_tpl_1', 0)`;
    check("templates: usable=1 keeps what was bought", (await reader.get("/v1/templates?usable=1&limit=1")).body.total === tplCount - paid + 1);
    await sql`delete from template_purchases where user_id = ${reader.id}`;

    await sql`
      insert into sounds (id, kind, title, label, category, duration, url, licence, created_at)
      select ${tag} || '_snd_' || i, case when i % 2 = 0 then 'music' else 'sfx' end, ${tag}, 'เสียง ' || (i % 40), 'cat' || (i % 3), 3, '/x.mp3', 'CC0', now() from generate_series(1, 430) i`;
    const sndCount = await count(sql`select count(*)::int as n from sounds where status = 'published'`);
    await pages("sounds", null, "/v1/sounds", 400, sndCount, 100);
    await pages("sounds of one kind, searched", null, `/v1/sounds?kind=music&q=${tag}`, 400, 215, 50);
    await sql`update sounds set category = 'luxury', author = 'ผู้แต่ง ' || id where id = ${tag} || '_snd_2'`;
    await sql`update sounds set category = 'chill' where id = ${tag} || '_snd_4'`;
    const bySound = async (q: string) => (await call(null, "GET", `/v1/sounds?kind=music&q=${encodeURIComponent(q)}`)).body;
    const lux = await bySound("หรู");
    check("sounds: the Thai name of a category and the author are searched", lux.items.some((s: any) => s.id === `${tag}_snd_2`) && (await bySound(`ผู้แต่ง ${tag}_snd_2`)).total === 1);
    check("sounds: says which categories there are, whatever was searched", lux.categories.includes("luxury") && lux.categories.includes("chill") && !lux.categories.includes("pop"), lux.categories);

    await sql`
      insert into credit_ledger (user_id, kind, run_id, amount, charged, balance, created_at)
      select ${reader.id}, case when i % 2 = 0 then 'plan' else 'analyze' end, case when i <= 60 then ${tag} || (i / 2) end, -1, -1, 0, now() - make_interval(mins => i / 4) from generate_series(1, 120) i`;
    const lines = await count(sql`select count(distinct coalesce(run_id, id::text))::int as n from credit_ledger where user_id = ${reader.id}`);
    const credit = await pages("credit history", reader, "/v1/credits/history", 40, lines, 11);
    check("credit history: one edit stays one line", credit.items.filter((e) => e.id === `${tag}5`).length === 1 && credit.items.find((e) => e.id === `${tag}5`).credits === -2, credit.items.find((e) => e.id === `${tag}5`));
    const oldHistory = (await reader.get("/v1/credits/history")).body;
    check("credit history: apps from before pages still find `entries`", oldHistory.entries.length === 40 && oldHistory.entries[0].id === oldHistory.items[0].id);

    await sql`
      insert into campaigns (id, employer_user_id, title, status, created_at)
      select ${tag} || '_cmp_' || i, ${buyer.id}, 'แคมเปญ ' || i, case when i % 4 = 0 then 'completed' else 'open' end, ${at(i)} from generate_series(1, 130) i`;
    const camps = await pages("campaigns", buyer, "/v1/employer/campaigns", 100, 130, 30);
    check("campaigns: closed ones come last across pages", camps.items.findIndex((x) => x.status === "completed") === 98, camps.items.findIndex((x) => x.status === "completed"));
    await pages("campaigns that take people", buyer, "/v1/employer/campaigns?open=1", 100, 98, 20);
    check("campaigns: the answer counts those still running", camps.first.running === 98, camps.first.running);

    await sql`
      insert into campaign_members (id, campaign_id, creator_id, status, created_at, updated_at)
      select ${tag} || '_mem_' || i, ${tag} || '_cmp_' || i, ${me}, case when i % 3 = 0 then 'invited' else 'applied' end, now(), ${at(i)} from generate_series(1, 130) i`;
    const unhired = await count(sql`select count(*)::int as n from campaign_members m join campaigns c on c.id = m.campaign_id where m.creator_id = ${me} and c.status <> 'completed'`);
    const asks = await pages("invitations", reader, "/v1/hub/invites", 100, unhired, 25);
    const invited = asks.items.filter((x) => x.status === "invited").length;
    check("invitations: the unanswered ones lead, and the answer counts them", invited > 0 && asks.items.slice(0, invited).every((x) => x.status === "invited") && asks.first.waiting === invited, asks.first.waiting);

    await sql`
      insert into ugc_pack_orders (id, employer_user_id, pack_id, clips_total, clips_used, price_thb, created_at)
      select ${tag} || '_pck_' || i, ${buyer.id}, 'starter5', 5, i % 6, 100, ${at(i)} from generate_series(1, 60) i`;
    const packs = (await buyer.get("/v1/employer/packs")).body;
    const packs2 = (await buyer.get(`/v1/employer/packs?cursor=${packs.nextCursor}`)).body;
    check("prepaid packs go on after the first 50", packs.orders.length === 50 && packs.total === 60 && packs2.orders.length === 10 && packs2.nextCursor === null && packs.packs.length > 0, { n: packs.orders?.length, total: packs.total });
    await sql`update ugc_pack_orders set campaign_id = (select id from campaigns where employer_user_id = ${buyer.id} limit 1) where employer_user_id = ${buyer.id} and id <> ${tag} || '_pck_60'`;
    check("prepaid packs: one without a brief comes first, however old", (await buyer.get("/v1/employer/packs?limit=1")).body.items[0].id === `${tag}_pck_60` && (await buyer.get("/v1/employer/packs")).body.orders[0].id === `${tag}_pck_60`);
    check("prepaid packs with clips left", (await buyer.get("/v1/employer/packs?open=1")).body.total === 50);

    await sql`
      insert into media_inquiries (id, creator_id, brand_name, contact, status, created_at)
      select ${tag} || '_inq_' || i, ${me}, 'แบรนด์ ' || i, 'x', case when i % 2 = 0 then 'new' else 'replied' end, ${at(i)} from generate_series(1, 75) i`;
    const inq = await pages("inquiries", reader, "/v1/mediakit/hub/inquiries", 50, 75, 20);
    const radar = (await reader.get("/v1/mediakit/hub/radar")).body;
    check("inquiries: the radar counts all that wait", radar.inquiriesNew === 37, radar.inquiriesNew);
    check("inquiries: the radar opens with the first page", radar.inquiries.length === 50 && radar.inquiriesPage.total === 75 && radar.inquiries[49].id === inq.ids[49] && !!radar.inquiriesPage.nextCursor);

    await sql`
      insert into payouts (id, user_id, source, ref, gross_thb, net_thb, created_at)
      select ${tag} || '_pay_' || i, ${reader.id}, 'order', ${tag} || ':' || i, 100, 90, ${at(i)} from generate_series(1, 115) i`;
    await pages("payouts", reader, "/v1/hub/finance/payouts", 100, 115, 40);
    const books = (await reader.get("/v1/hub/finance/summary")).body;
    check("payouts: the summary opens with the first page", books.payouts.length === 100 && books.payoutsPage.total === 115 && !!books.payoutsPage.nextCursor);
    // 104 were paid: 4 of them two hours before 2026 began in Thailand, which is still 2025 there
    await sql`update payouts set status = 'paid', wht_thb = 10, paid_at = case when split_part(id, '_', 3)::int <= 4 then '2025-12-31T15:00:00Z'::timestamptz else '2025-12-31T18:00:00Z'::timestamptz end where user_id = ${reader.id} and split_part(id, '_', 3)::int <= 104`;
    await pages("payouts of a year", reader, "/v1/hub/finance/payouts?year=2025", 100, 15, 10);
    const y26 = (await reader.get("/v1/hub/finance/summary?year=2026")).body, y25 = (await reader.get("/v1/hub/finance/summary?year=2025")).body;
    check("payouts: a year is the Thai year, with everything still owed", y26.payoutsPage.total === 111 && y25.payoutsPage.total === 15);
    check("payouts: the year's sum counts those not sent too", y26.fromEdityThb === 100 * 80 && y25.fromEdityThb === 4 * 80, [y26.fromEdityThb, y25.fromEdityThb]);

    await sql`
      insert into style_packs (id, author_id, author_name, author_handle, title, price, dna, sales, created_at)
      select ${tag} || '_stp_' || i, ${buyer.id}, 'ใคร', 'who', 'สไตล์ ' || i, 0, '{"summary":"สั้น"}', i % 6, ${at(i)} from generate_series(1, 125) i`;
    const packCount = await count(sql`select count(*)::int as n from style_packs where status = 'published'`);
    const styles = await pages("style packs", reader, "/v1/style-packs", 100, packCount, 30);
    const last = styles.ids[styles.ids.length - 1];
    check("a style pack from the last page opens by itself", (await reader.get(`/v1/style-packs/${last}`)).body.pack?.id === last && !("dna" in (await reader.get(`/v1/style-packs/${last}`)).body.pack));
    const notMine = (await buyer.get("/v1/style-packs?others=1")).body;
    const allOfThem = await count(sql`select count(*)::int as n from style_packs where status = 'published' and author_id <> ${buyer.id}`);
    check("style packs: others=1 leaves out one's own", notMine.total === allOfThem && notMine.total <= packCount - 125 && notMine.items.every((p: any) => p.authorId !== buyer.id), { total: notMine.total, allOfThem });
    await sql`update style_packs set price = 99 where id = ${last}`;
    const free = await count(sql`select count(*)::int as n from style_packs p where status = 'published' and (price <= 0 or author_id = ${reader.id} or exists (select 1 from style_pack_purchases b where b.pack_id = p.id and b.user_id = ${reader.id}))`);
    check("style packs: usable=1 leaves out what would have to be bought", (await reader.get("/v1/style-packs?usable=1&limit=5")).body.total === free && free < packCount);
    check("style packs: usable=1 without an account is what is free", (await call(null, "GET", "/v1/style-packs?usable=1&limit=5")).body.total === (await count(sql`select count(*)::int as n from style_packs where status = 'published' and price <= 0`)));
    check("a style pack that is not there", (await reader.get("/v1/style-packs/none")).status === 404);

    // orders: every step, on both sides, with the details that change whose move it is
    await sql`
      insert into orders (id, buyer_id, buyer_name, creator_id, creator_name, title, package_name, price, buyer_fee, creator_fee, days, revisions_allowed, status, created_at, events, messages,
        sends_product, tracking_no, product_received_at, terms_text, creator_agreed_at, spark_ads_days, spark_code, needs_post, editable_handoff)
      select ${tag} || '_ord_' || i, case when i % 3 = 0 then ${reader.id} else ${buyer.id} end, 'ผู้ซื้อ', case when i % 3 = 0 then ${other} else ${me} end, 'ผู้ทำ', 'งาน ' || i, 'แพ็ก', 1000, 50, 100, 7, 2,
        (array['awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested', 'draft_approved', 'posted', 'completed', 'cancelled', 'disputed', 'refunded'])[1 + (i * 7) % 10], ${at(i)},
        jsonb_build_array(jsonb_build_object('at', to_char(now() - make_interval(mins => (i * 37) % 900), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'status', 'in_progress', 'by', 'buyer')),
        (select coalesce(jsonb_agg(jsonb_build_object('id', 'm' || m, 'at', to_char(now() - make_interval(mins => 1000 - m), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'from', 'buyer', 'text', 'ข้อความ ' || m) order by m), '[]') from generate_series(1, i % 40) m),
        i % 4 = 0, case when i % 8 = 0 then 'TH1' else '' end, case when i % 16 = 0 then now() end, case when i % 5 = 0 then 'ข้อตกลง' else '' end, case when i % 10 = 0 then now() end,
        case when i % 6 = 0 then 30 else 0 end, case when i % 12 = 0 then 'code' else '' end, i % 7 <> 0, i % 9 = 0
      from generate_series(1, 240) i`;
    const orders = await pages("orders", reader, "/v1/market/orders", 200, 240, 33);
    // the rules as the screens have them (nextOf on the web, employerNext and creatorNext in the apps)
    const over = (o: any) => ["completed", "cancelled", "refunded"].includes(o.status);
    const theirs = (o: any) => {
      if (o.buyerId === reader.id) return ["in_progress", "revision_requested"].includes(o.status) && o.sendsProduct && !o.productReceivedAt ? !o.trackingNo : ["awaiting_payment", "draft_submitted", "posted"].includes(o.status);
      const code = !!o.sparkAdsDays && o.needsPost !== false && !o.sparkCode;
      if (o.status === "in_progress") return o.termsText && !o.creatorAgreedAt ? true : o.sendsProduct && !o.productReceivedAt ? !!o.trackingNo : true;
      return ["revision_requested", "draft_approved"].includes(o.status) || (o.status === "posted" && code) || (o.status === "completed" && (code || (!!o.editableHandoff && !o.hasProject)));
    };
    const set = (xs: any[]) => JSON.stringify(xs.map((o) => o.id).sort());
    const only: [string, (o: any) => boolean][] = [
      ["state=waiting", theirs],
      ["state=moving", (o) => !theirs(o) && !over(o)],
      ["state=done", (o) => !theirs(o) && over(o)],
      ["state=open", (o) => !over(o)],
      ["side=creator&state=drafting", (o) => o.buyerId !== reader.id && ["in_progress", "revision_requested"].includes(o.status)],
      ["state=finished", (o) => ["completed", "refunded"].includes(o.status)],
      ["side=buyer", (o) => o.buyerId === reader.id],
      ["side=creator&state=waiting", (o) => o.buyerId !== reader.id && theirs(o)],
      ["side=buyer&state=done", (o) => o.buyerId === reader.id && !theirs(o) && over(o)],
    ];
    for (const [query, want] of only) {
      const got = await walk(reader, `/v1/market/orders?${query}`, 17);
      check(`orders: ${query}`, set(got.items) === set(orders.items.filter(want)) && got.totals.every((t) => t === orders.items.filter(want).length) && got.items.length > 3, { got: got.items.length, want: orders.items.filter(want).length });
    }
    const n = orders.first.counts;
    const size = (want: (o: any) => boolean) => orders.items.filter(want).length;
    check("orders: the counts match the rows", n.waiting === size(theirs) && n.moving === size(only[1][1]) && n.done === size(only[2][1]) && n.buying === 80 && n.selling === 160, n);
    const bySide = (await reader.get("/v1/market/orders?side=buyer&limit=1")).body.counts;
    check("orders: the counts follow the side, not the state", bySide.waiting === size((o) => o.buyerId === reader.id && theirs(o)) && bySide.buying === 80 && bySide.selling === 160, bySide);
    const rank = (o: any) => (theirs(o) ? 0 : over(o) ? 2 : 1);
    const turn = await walk(reader, "/v1/market/orders?sort=turn", 33);
    check("orders by turn: what waits first, what is over last, newest first in each", turn.items.length === 240 && turn.items.every((o, x) => !x || rank(turn.items[x - 1]) < rank(o) || (rank(turn.items[x - 1]) === rank(o) && turn.items[x - 1].createdAt >= o.createdAt)));
    const lastAt = (o: any) => [o.createdAt, o.events.at(-1)?.at, o.messages.at(-1)?.at].filter(Boolean).sort().at(-1);
    const isDone = (o: any) => over(o) && !theirs(o);
    const active = await walk(reader, "/v1/market/orders?sort=activity", 33);
    check("orders by activity: the latest message or step first, what is over last", active.items.length === 240 && active.items.every((o, x) => !x || (isDone(active.items[x - 1]) ? 1 : 0) < (isDone(o) ? 1 : 0) || (isDone(active.items[x - 1]) === isDone(o) && lastAt(active.items[x - 1]) >= lastAt(o))));
    check("orders: a page carries the newest 30 messages of each, the old call all", active.items.find((o) => o.id === `${tag}_ord_39`).messages.length === 30 && active.items.find((o) => o.id === `${tag}_ord_39`).messages.at(-1).id === "m39" && (await walk(reader, "/v1/market/orders", "")).items.find((o) => o.id === `${tag}_ord_39`).messages.length === 39);

    // chat
    const room = `${tag}_ord_1`;
    await sql`
      update orders set status = 'in_progress', contact_unlocked = true,
        messages = (select jsonb_agg(jsonb_build_object('id', 'c' || m, 'at', to_char(now() - make_interval(mins => 1000 - m), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'from', 'buyer', 'text', 'ข้อความ ' || m) order by m) from generate_series(1, 130) m)
      where id = ${room}`;
    const whole = (await reader.get(`/v1/market/orders/${room}`)).body;
    check("chat: an app from before pages still gets every message", whole.order.messages.length === 130 && whole.messagesPage.nextCursor === null && whole.messagesPage.total === 130, whole.messagesPage);
    const open = (await reader.get(`/v1/market/orders/${room}?messages=40`)).body;
    check("chat: a room opens with the newest messages, oldest of them first", open.order.messages.length === 40 && open.order.messages[0].id === "c91" && open.order.messages[39].id === "c130" && open.messagesPage.total === 130, open.messagesPage);
    const sent = (await buyer.post(`/v1/market/orders/${room}/messages?messages=40`, { text: "ข้อความที่เพิ่งส่ง" })).body;
    check("chat: sending answers with the newest too", sent.order.messages.length === 40 && sent.order.messages[39].text === "ข้อความที่เพิ่งส่ง" && sent.messagesPage.total === 131, sent.messagesPage);
    let older: any[] = [];
    let next = open.messagesPage.nextCursor;
    let steps = 0;
    while (next && steps++ < 20) {
      const r = (await reader.get(`/v1/market/orders/${room}/messages?limit=25&cursor=${next}`)).body;
      older = [...r.items, ...older];
      next = r.nextCursor;
    }
    check("chat: older pages lead back to the first message, a new one in between changes nothing", older.length === 90 && older[0].id === "c1" && older[89].id === "c90" && steps === 4, { n: older.length, steps });
    check("chat: not for others", (await stranger.get(`/v1/market/orders/${room}/messages`)).status === 404 && (await call(null, "GET", `/v1/market/orders/${room}/messages`)).status === 401);

    await sql`
      insert into review_links (id, token, owner_id, video_id, order_id, video_url, title, created_at)
      select ${tag} || '_lnk_' || i, ${tag} || 'tk' || i, ${reader.id}, ${tag} || '_vid_' || (1 + i % 4), case when i % 10 = 0 then ${room} end, 'https://example.test/v.mp4', 'ลิงก์ ' || i, ${at(i)} from generate_series(1, 215) i`;
    await pages("review links", reader, "/v1/reviews/mine", 200, 215, 50);
    await pages("review links of one clip", reader, `/v1/reviews/mine?video=${tag}_vid_2`, 200, 54, 20);
    check("review links of one order", (await reader.get(`/v1/reviews/mine?order=${room}`)).body.total === 21);
    await sql`update review_links set allow_download = true where id = ${`${tag}_lnk_1`}`;
    check("review links that can take another round: not an order's, not handed over", (await reader.get("/v1/reviews/mine?open=1")).body.total === 193);

    // what a cursor may not be
    const jobCursor = (await call(null, "GET", "/v1/market/jobs?limit=2")).body.nextCursor;
    const craft = (...x: unknown[]) => Buffer.from(JSON.stringify(x)).toString("base64url");
    for (const [what, path] of [
      ["rubbish", "/v1/market/jobs?cursor=%00abc"],
      ["one of another list", `/v1/market/services?cursor=${jobCursor}`],
      ["one of another order", `/v1/market/services?sort=rating&cursor=${(await call(null, "GET", "/v1/market/services?limit=2")).body.nextCursor}`],
      ["a date that is none", `/v1/market/jobs?cursor=${craft("jobs", true, "2026-99-99T00:00:00Z", "x")}`],
      ["SQL in place of a date", `/v1/market/jobs?cursor=${craft("jobs", true, "now()); drop table jobs; --", "x")}`],
      ["a value of the wrong kind", `/v1/market/jobs?cursor=${craft("jobs", "yes", "2026-01-01T00:00:00Z", "x")}`],
      ["too few values", `/v1/market/jobs?cursor=${craft("jobs", true)}`],
    ]) {
      const r = await call(null, "GET", path);
      check(`a cursor that is ${what} is refused`, r.status === 400 && r.body.code === "cursor", r);
    }
    check("odd limits are brought into range", (await Promise.all(["0", "-5", "abc", "1e9", "2.9"].map((l) => call(null, "GET", `/v1/market/jobs?limit=${l}`)))).map((r) => r.body.items?.length).join() === "1,1,300,300,2");

    for (const [table, kind] of [["review_links", "lnk"], ["orders", "ord"], ["style_packs", "stp"], ["payouts", "pay"], ["media_inquiries", "inq"], ["ugc_pack_orders", "pck"], ["campaign_members", "mem"], ["campaigns", "cmp"], ["sounds", "snd"], ["templates", "tpl"], ["creator_videos", "vid"], ["deal_invites", "deal"], ["reviews", "rev"], ["creators", "cr"], ["services", "svc"], ["jobs", "job"]])
      await sql`delete from ${sql(table)} where id like ${`${tag}\\_${kind}\\_%`}`;
  }

  section("pages with a block, and with something taken down");
  {
    const ann = await person("pgann", "creator");
    const ben = await person("pgben", "creator");
    const eve = await person("pgeve", "creator");
    const annCr = await publishCreator(ann, `x${run}`);
    const benCr = await publishCreator(ben, `y${run}`);
    const eveCr = await publishCreator(eve, `z${run}`);
    const annSvc = (await addService(ann)).service.id;
    const benSvc = (await addService(ben)).service.id;
    const tag = `pb${run}`;
    const jobBody = { title: "หาคนรีวิวเซรั่มตัวใหม่", body: `รีวิวเซรั่มหน้าใส ลง TikTok หนึ่งคลิป ${tag}`, budgetMin: 1000, budgetMax: 2000, category: "beauty", platforms: ["tiktok"] };
    const job = (await ben.post("/v1/market/jobs", jobBody)).body.job;
    const campaign = (await ben.post("/v1/employer/campaigns", { title: "แคมเปญเซรั่ม", budgetPerCreator: 1500 })).body.campaign;
    await ben.post(`/v1/employer/campaigns/${campaign.id}/invite`, { creatorIds: [annCr] });

    /** every page of a list, three rows at a time */
    const walk = async (who: Person, path: string, limit = 3) => {
      const items: any[] = [];
      let cursor: string | null = "";
      let last: any;
      let n = 0;
      do {
        last = (await who.get(`${path}${path.includes("?") ? "&" : "?"}limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`)).body;
        items.push(...(last.items ?? []));
        cursor = last.nextCursor;
      } while (cursor && n++ < 300);
      return { items, ids: items.map((x) => x.id), total: last.total, counts: last.counts, waiting: last.waiting };
    };
    /** one order in each state, between ben who buys and ann who sells; the newest first has the highest number */
    const states = ["awaiting_payment", "in_progress", "draft_submitted", "completed", "cancelled", "posted"];
    const said = (n: number) => sql`(select jsonb_agg(jsonb_build_object('id', 'c' || m, 'at', to_char(now() - make_interval(mins => 1000 - m), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'from', case when m % 2 = 0 then 'buyer' else 'creator' end, 'text', 'ข้อความ ' || m) order by m) from generate_series(1, ${n}::int) m)`;
    for (const [i, status] of states.entries())
      await sql`
        insert into orders (id, buyer_id, buyer_name, creator_id, creator_name, service_id, title, package_name, price, buyer_fee, creator_fee, days, revisions_allowed, status, created_at, events, messages)
        values (${`${tag}_${i}`}, ${ben.id}, 'เบน', ${annCr}, 'แอน', ${annSvc}, ${`งาน ${status}`}, 'แพ็ก', 1000, 50, 100, 7, 2, ${status}, now() - make_interval(hours => ${10 - i}), '[]', ${said(i === 1 ? 70 : 5)})`;
    // and one conversation with somebody else, older than all of them
    await sql`
      insert into orders (id, buyer_id, buyer_name, creator_id, creator_name, title, package_name, price, buyer_fee, creator_fee, days, revisions_allowed, status, created_at, events, messages)
      values (${`${tag}_eve`}, ${ben.id}, 'เบน', ${eveCr}, 'อีฟ', 'งานของอีฟ', 'แพ็ก', 1000, 50, 100, 7, 2, 'in_progress', now() - interval '9 days', '[]', '[]')`;
    const room = `${tag}_1`;
    const review = (id: string, creator: string, order: string, score: number) => sql`
      insert into reviews (id, order_id, creator_id, buyer_name, rating, scores, text) values (${id}, ${order}, ${creator}, 'ผู้ซื้อ', ${score}, ${sql.json({ response: score, service: score, skill: score, value: score })}, 'ดี')`;
    await review(`${tag}_r_ben`, eveCr, `${tag}_eve`, 1);
    await review(`${tag}_r_old`, eveCr, "none", 5);

    const before = {
      services: (await walk(ann, "/v1/market/services", 50)).total,
      creators: (await walk(ann, "/v1/market/creators", 50)).total,
      jobs: (await walk(ann, `/v1/market/jobs?q=${tag}`)).total,
      invites: await walk(ann, "/v1/hub/invites?unhired=1"),
      orders: await walk(ben, "/v1/market/orders?sort=turn"),
      tab: await walk(ben, "/v1/market/orders?sort=activity&chats=1"),
      cursor: (await ann.get(`/v1/market/orders/${room}?messages=20`)).body.messagesPage.nextCursor,
    };
    check("before a block: everything is there", before.jobs === 1 && before.invites.total === 1 && before.invites.waiting === 1 && before.orders.total === 7 && !!before.cursor, before);
    check("the chat tab has every conversation while nobody is blocked", before.tab.total === 7 && before.tab.items.length === 7 && before.tab.counts.buying === 7, before.tab.counts);
    check("what waits for the buyer", before.orders.counts.waiting === 3, before.orders.counts); // pay, check the draft, confirm the post

    /* ---- one of them blocks the other ---- */
    const blockId = (await ann.post("/v1/safety/blocks", { id: ben.id })).body.block.id;
    for (const [who, me] of [["who blocked", ann], ["who was blocked", ben]] as const) {
      const rooms = [await me.get(`/v1/market/orders/${room}/messages`), await me.get(`/v1/market/orders/${room}/messages?limit=20&cursor=${before.cursor}`)];
      check(`${who}: pages of the chat are closed, also from a cursor they already had`, rooms.every((r) => r.status === 403 && r.body.code === "blocked" && !r.body.items), rooms);
      for (const q of ["", "?messages=40"]) {
        const o = (await me.get(`/v1/market/orders/${room}${q}`)).body;
        check(`${who}: the order ${q || "as old apps ask for it"} has no messages and no way to them`, o.order.chatClosed === true && o.order.messages.length === 0 && o.messagesPage.total === 0 && o.messagesPage.nextCursor === null, o.messagesPage);
      }
      for (const q of ["", "?limit=30", "?limit=2&sort=activity", "?limit=30&chats=1"]) {
        const mine = (await me.get(`/v1/market/orders${q}`)).body.items.filter((o: any) => o.creatorId === annCr);
        check(`${who}: the list ${q} carries no message either`, mine.length > 0 && mine.every((o: any) => o.chatClosed === true && o.messages.length === 0), mine.map((o: any) => [o.id, o.messages.length]));
      }
      const unpaid = `${tag}_0`;
      const waits = await walk(me, "/v1/market/orders?state=waiting");
      check(`${who}: an order nobody can pay waits for nobody`, !waits.ids.includes(unpaid) && waits.total === waits.items.length && waits.counts.waiting === waits.total, waits.counts);
      // three paid ones go on; the unpaid, the finished and the cancelled one are no conversation any more
      const tab = await walk(me, "/v1/market/orders?sort=activity&chats=1", 2);
      const running = [`${tag}_1`, `${tag}_2`, `${tag}_5`];
      const open = me === ben ? [`${tag}_eve`] : [];
      check(`${who}: the chat tab keeps the paid work, after every open chat`, tab.ids.length === open.length + 3 && JSON.stringify(tab.ids.slice(0, open.length)) === JSON.stringify(open) && running.every((x) => tab.ids.slice(open.length).includes(x)), tab.ids);
      check(`${who}: and its counts are those rows`, tab.total === tab.ids.length && tab.counts.buying + tab.counts.selling === tab.ids.length, tab.counts);
      const all = await walk(me, "/v1/market/orders?sort=turn");
      check(`${who}: the list of orders still has them all`, all.total === (me === ben ? 7 : 6) && all.ids.length === all.total && all.counts.waiting + all.counts.moving + all.counts.done === all.total, all.counts);
    }
    check("what waits for the buyer is one less", (await walk(ben, "/v1/market/orders?sort=turn")).counts.waiting === 2);
    const seen = { services: await walk(ann, "/v1/market/services", 50), creators: await walk(ann, "/v1/market/creators", 50), jobs: await walk(ann, `/v1/market/jobs?q=${tag}`), invites: await walk(ann, "/v1/hub/invites?unhired=1") };
    check("a block takes rows out of every page", !seen.services.ids.includes(benSvc) && !seen.creators.ids.includes(benCr) && !seen.jobs.ids.length && !seen.invites.ids.length);
    check("and out of every total", seen.services.total === before.services - 1 && seen.creators.total === before.creators - 1 && seen.jobs.total === 0 && seen.invites.total === 0 && seen.invites.waiting === 0 && seen.services.ids.length === seen.services.total && seen.creators.ids.length === seen.creators.total, { before, now: [seen.services.total, seen.creators.total] });
    check("reviews by page are closed between them", (await ann.get(`/v1/market/creators/${benCr}/reviews`)).status === 404 && (await ben.get(`/v1/market/creators/x${run}/reviews`)).status === 404 && (await eve.get(`/v1/market/creators/${benCr}/reviews`)).status === 200);
    const revs = (who: Person | null) => call(who?.token ?? null, "GET", `/v1/market/creators/${eveCr}/reviews?limit=5`).then((r) => r.body);
    const [forAnn, forEve] = [await revs(ann), await revs(eve)];
    check("a third person's reviews leave out the other side's, in rows and total", forAnn.items.map((r: any) => r.id).join() === `${tag}_r_old` && forAnn.total === 1 && forEve.total === 2, [forAnn.total, forEve.total]);
    const eveSvc = (await addService(eve)).service.id;
    const scores = async (who: Person | null) => (await call(who?.token ?? null, "GET", `/v1/market/services/${eveSvc}`)).body;
    check("and so do the averages", (await scores(ann)).reviewScores.skill === 5 && (await scores(ann)).reviewsPage.total === 1 && (await scores(null)).reviewScores.skill === 3);

    await ann.del(`/v1/safety/blocks/${blockId}`);
    const again = await ann.get(`/v1/market/orders/${room}/messages?limit=20&cursor=${before.cursor}`);
    check("unblocked: the chat opens where it was", again.status === 200 && again.body.items.length === 20 && again.body.total === 70 && (await walk(ben, "/v1/market/orders?chats=1")).total === 7, again.body);

    /* ---- an admin takes things down ---- */
    const take = (ids: string[], down = true) => sql`
      update orders set messages = (select jsonb_agg(case when m->>'id' in ${sql(ids)} then ${down ? sql`m || '{"removedAt":"2026-12-18T00:00:00.000Z"}'` : sql`m - 'removedAt'`} else m end order by n) from jsonb_array_elements(messages) with ordinality x(m, n))
      where id = ${room}`;
    // even ones are the buyer's. The first page of twenty starts at c51, and its cursor names it; c20 and c21 are pages further back
    await take(["c20", "c21", "c50", "c51", "c70"]);
    const opened = async (p: Person) => (await p.get(`/v1/market/orders/${room}?messages=20`)).body;
    const [seller, buyer] = [await opened(ann), await opened(ben)];
    const idsOf = (xs: any[]) => xs.map((m) => m.id);
    check("a message taken down leaves the other side's page, which stays full", !idsOf(seller.order.messages).includes("c70") && seller.order.messages.length === 20 && seller.messagesPage.total === 67, seller.messagesPage);
    check("its writer still has it, marked", buyer.order.messages.at(-1).id === "c70" && !!buyer.order.messages.at(-1).removedAt && buyer.messagesPage.total === 68, buyer.messagesPage);
    const old = (await ben.get(`/v1/market/orders/${room}/messages?limit=20&cursor=${before.cursor}`)).body;
    check("a cursor that names a message taken down since still finds its place", old.items?.length === 20 && old.items.at(-1).id === "c50" && old.items[0].id === "c31", old);
    const older = async (p: Person) => {
      const got: any[] = [];
      let cursor: string | null = (await opened(p)).messagesPage.nextCursor;
      while (cursor) {
        const r: Res = await p.get(`/v1/market/orders/${room}/messages?limit=7&cursor=${cursor}`);
        got.unshift(...r.body.items);
        cursor = r.body.nextCursor;
      }
      return [...idsOf(got), ...idsOf((await opened(p)).order.messages)];
    };
    const [sellerAll, buyerAll] = [await older(ann), await older(ben)];
    check("older pages leave it out for the other side, and skip or repeat nothing", sellerAll.length === 67 && new Set(sellerAll).size === 67 && !["c20", "c50", "c70"].some((x) => sellerAll.includes(x)) && ["c21", "c51"].every((x) => sellerAll.includes(x)) && buyerAll.length === 68 && new Set(buyerAll).size === 68 && ["c20", "c50", "c70"].every((x) => buyerAll.includes(x)) && !["c21", "c51"].some((x) => buyerAll.includes(x)), [sellerAll.length, buyerAll.length]);
    const inList = async (p: Person, q: string) => idsOf((await p.get(`/v1/market/orders${q}`)).body.items.find((o: any) => o.id === room).messages);
    check("nor is it in a list of orders", !(await inList(ann, "?limit=30")).includes("c70") && (await inList(ann, "?limit=30")).length === 30 && !(await inList(ann, "")).includes("c70") && (await inList(ben, "?limit=30")).includes("c70"));

    const lists = async () => ({ services: await walk(ben, "/v1/market/services", 50), jobs: await walk(ann, `/v1/market/jobs?q=${tag}`), turn: await walk(ben, "/v1/market/orders?sort=turn"), invites: await walk(ann, "/v1/hub/invites?unhired=1") });
    const up = await lists();
    await sql`update services set removed_at = now() where id = ${annSvc}`;
    await sql`update jobs set removed_at = now() where id = ${job.id}`;
    const down = await lists();
    check("a service and a job post taken down leave the pages and the totals", !down.services.ids.includes(annSvc) && down.services.total === up.services.total - 1 && down.services.ids.length === down.services.total && down.jobs.total === 0 && !down.jobs.ids.length, [up.services.total, down.services.total]);
    const stuck = down.turn.items.find((o) => o.id === `${tag}_0`);
    check("an unpaid order for it says so in the pages and waits for nobody", stuck.sourceRemoved === true && down.turn.counts.waiting === up.turn.counts.waiting - 1 && down.turn.counts.moving === up.turn.counts.moving + 1 && down.turn.items.every((o) => o.id === stuck.id || !("sourceRemoved" in o)), [up.turn.counts, down.turn.counts]);
    check("the chat tab keeps it: the two can still talk", (await walk(ben, "/v1/market/orders?chats=1")).ids.includes(stuck.id));
    await sql`update services set removed_at = null where id = ${annSvc}`;
    await sql`update jobs set removed_at = null where id = ${job.id}`;
    const back = await lists();
    check("put back, they return", back.services.total === up.services.total && back.jobs.total === 1 && back.turn.counts.waiting === up.turn.counts.waiting);

    await sql`update reviews set removed_at = now() where id = ${`${tag}_r_ben`}`;
    const [writer, others] = [await revs(ben), await revs(null)];
    check("a review taken down stays in the pages of its writer only", others.total === 1 && others.items.length === 1 && writer.total === 2 && writer.items.some((r: any) => r.id === `${tag}_r_ben` && r.removedAt), [writer.total, others.total]);
    check("and counts in no average, not even for its writer", (await scores(ben)).reviewScores.skill === 5 && (await scores(null)).reviewScores.skill === 5);

    await sql`delete from reviews where id like ${`${tag}\\_%`}`;
    await sql`delete from orders where id like ${`${tag}\\_%`}`;
  }

  section("job posts: pictures, who is hiring, and an offer without a letter");
  {
    const shop = await person("jshop", "brand");
    const maker = await person("jmaker", "creator");
    const makerCr = await publishCreator(maker, `j${run}`);
    const pic = (p: Person) => file(`edity/images/${p.id}/${randomBytes(4).toString("hex")}.png`, "image/png");
    const post = (images: unknown, o: object = {}) =>
      shop.post("/v1/market/jobs", { title: "หาคนรีวิวเซรั่มวิตามินซี", body: "ใช้จริง 7 วัน\nเล่าผลที่เห็น ห้ามเคลมเกินจริง", category: "beauty", platforms: ["tiktok"], deliverables: ["คลิป 1 คลิป"], budgetMin: 1000, budgetMax: 2000, brandName: "ร้านทดสอบ", images, ...o });
    const mine = await pic(shop);
    const made = await post([mine, mine]);
    check("a post keeps its own pictures, each once", made.status === 200 && made.body.job.images.length === 1, made.body);
    check("not somebody else's, not from outside, not five", (await Promise.all([post([await pic(maker)]), post(["https://evil.example/x.png"]), post(await Promise.all([1, 2, 3, 4, 5].map(() => pic(shop))))])).every((r) => r.status === 400));
    const jobId = made.body.job.id;
    await shop.put("/v1/employer/profile", { name: "ร้านทดสอบ", about: "ร้านสกินแคร์", logo: await pic(shop) });
    const card = async (p: Person | null) => (await call(p?.token ?? null, "GET", "/v1/market/jobs")).body.items.find((j: any) => j.id === jobId);
    const seen = await card(maker);
    check("the card says who is hiring", seen.employer?.name === "ร้านทดสอบ" && !!seen.employer.logo && seen.employer.verified === false && !("applied" in seen), seen);
    check("and is the same signed out", (await card(null)).employer?.id === seen.employer.id && (await card(null)).images.length === 1);
    const offer = await maker.post(`/v1/market/jobs/${jobId}/proposals`, { message: "", price: 1500, days: 5 });
    check("an offer needs no letter", offer.status === 200, offer.body);
    check("but a price and a number of days", (await maker.post(`/v1/market/jobs/${jobId}/proposals`, { message: "สนใจ", price: 0, days: 0 })).status === 400);
    check("the card and the page say it was sent", (await card(maker)).applied === true && (await maker.get(`/v1/market/jobs/${jobId}`)).body.job.applied === true && !("applied" in (await card(null))));
    const inbox = (await shop.get(`/v1/market/jobs/${jobId}`)).body.proposals[0];
    check("the poster sees the profile with it", inbox.creator.id === makerCr && inbox.creator.completedOrders === 0 && typeof inbox.creator.tagline === "string", inbox.creator);
    // a post of an agency's client carries neither its logo nor its badge
    await sql`update jobs set campaign_id = ${`cmp_${run}x`}, brand_name = 'แบรนด์ลูกค้า' where id = ${jobId}`;
    const client = await card(maker);
    check("a client's post does not wear the agency's logo", client.employer.id === seen.employer.id && !client.employer.logo && client.brandName === "แบรนด์ลูกค้า", client.employer);
    await sql`update jobs set campaign_id = null, brand_name = 'ร้านทดสอบ' where id = ${jobId}`;

    const { startFakeAI } = await import("./fake-ai.mjs" as string);
    const ai = startFakeAI(AI_PORT, { delay: 0 });
    process.env.GEMINI_API_KEY = "local-simulated";
    try {
      await sql`update users set credits = 500 where id = ${shop.id}`;
      const text = "ตามหาคนรีวิวเซรั่ม 3 คน\nงบคนละ 1,500 บาท ลง TikTok 1 คลิป มีส่งสินค้าให้";
      const ask = () => shop.post("/v1/ai-tools/job-from-text", { text }, { "x-edity-run": `run_${run}_jt`, "x-edity-step": "job" });
      const draft = await ask();
      const d = draft.body.draft;
      check("an old post becomes a draft", draft.status === 200 && d.budgetMin === 1500 && d.budgetMax === 1500 && d.creatorsWanted === 3 && d.platforms[0] === "tiktok" && d.sendsProduct === true && d.dealType === "paid", draft.body);
      check("what it did not say stays out", !("due" in d) && !("followerMin" in d), d);
      const paid = await credits(shop);
      const again = await ask();
      check("asked again it is the same answer, paid once", paid < 500 && (await credits(shop)) === paid && again.body.draft?.title === d.title && ai.state.calls.jobText === 1, { paid, again: again.body, calls: ai.state.calls });
      const bare = (await shop.post("/v1/ai-tools/job-from-text", { text: "หาครีเอเตอร์สายบิวตี้มาทำคอนเทนต์ด้วยกัน ทักมาได้เลย" })).body.draft;
      check("a post without a budget gets none", bare && !("budgetMin" in bare) && !("creatorsWanted" in bare) && !("sendsProduct" in bare), bare);
      check("too little text", (await shop.post("/v1/ai-tools/job-from-text", { text: "หาคน" })).status === 400);
    } finally {
      ai.close();
      process.env.GEMINI_API_KEY = "";
    }
  }

  section("templates and style packs taken down, and telling their owner");
  {
    openPayments("manual");
    const maker = await person("tmaker", "creator");
    const reader = await person("treader", "creator");
    const buyer = await person("tbuyer", "creator");
    await publishCreator(maker, `t${run}`);
    await sql`update users set credits = 1000 where id in ${sql([buyer.id, reader.id])}`;
    const [t0] = await sql`select id from templates where status = 'published' order by uses desc limit 1`;
    const tplId = `tpl_td${run}`;
    await sql`insert into templates select (jsonb_populate_record(t, ${sql.json({ id: tplId, author_id: maker.id, author_name: "tmaker", title: "เทมเพลตทดสอบ", price: 29, credit_price: 20, status: "published" })})).* from templates t where id = ${t0.id}`;
    const [p0] = await sql`select id from style_packs limit 1`;
    const packId = `sp_td${run}`;
    await sql`insert into style_packs select (jsonb_populate_record(p, ${sql.json({ id: packId, author_id: maker.id, author_name: "tmaker", title: "แพ็กทดสอบ", price_thb: 0, status: "published" })})).* from style_packs p where id = ${p0.id}`;
    check("someone opens it with credits", (await buyer.post(`/v1/templates/${tplId}/unlock-credits`)).status === 200);
    const has = async (p: Person | null) => ({ page: (await call(p?.token ?? null, "GET", `/v1/templates/${tplId}`)).status === 200, list: (await call(p?.token ?? null, "GET", "/v1/templates?limit=100")).body.items.some((x: any) => x.id === tplId), packs: (await call(p?.token ?? null, "GET", "/v1/style-packs?limit=100")).body.items.some((x: any) => x.id === packId), pack: (await call(p?.token ?? null, "GET", `/v1/style-packs/${packId}`)).status === 200 });
    check("before: everyone finds them", Object.values(await has(null)).every(Boolean), await has(null));
    await reader.post(`/v1/templates/${tplId}/save`);
    const tell = async (target: string, id: string) => (await reader.post("/v1/safety/reports", { target, id, reason: "fake", detail: "ลอกมา" })).status;
    check("both can be reported", (await tell("template", tplId)) === 200 && (await tell("style_pack", packId)) === 200);
    const queue = (await admin.get("/v1/admin/reports?status=open&limit=100")).body.items as any[];
    const rt = queue.find((x) => x.target === "template" && x.path?.endsWith(tplId));
    const rp = queue.find((x) => x.target === "style_pack" && x.content.title.startsWith("แพ็กทดสอบ"));
    check("the admin sees them standing", rt?.state === "shown" && rp?.state === "shown", { rt, rp });
    const notices = async (p: Person) => (await p.get("/v1/me/notices")).body;
    const waiting = async (p: Person) => (await p.get("/v1/me/waiting")).body.notices;
    check("nothing to tell yet", (await notices(maker)).items.length === 0 && (await waiting(maker)) === 0);
    const down = [await admin.post(`/v1/admin/reports/${rt.id}/takedown`), await admin.post(`/v1/admin/reports/${rp.id}/takedown`)];
    check("an admin takes them down", down.every((r) => r.body.report?.state === "removed"), down.map((r) => r.body));
    check("nobody finds them", Object.values(await has(null)).every((x) => !x) && Object.values(await has(reader)).every((x) => !x), await has(reader));
    check("who opened it keeps it, and so does its author", (await has(buyer)).page && (await has(maker)).page && !!(await maker.get(`/v1/templates/${tplId}`)).body.template.removedAt, [await buyer.get(`/v1/templates/${tplId}`), (await maker.get(`/v1/templates/${tplId}`)).body.template]);
    check("nobody opens or takes them any more", (await reader.post(`/v1/templates/${tplId}/unlock-credits`)).status === 404 && (await reader.post(`/v1/style-packs/${packId}/claim`)).status === 404 && (await reader.post("/v1/payments/checkout", { kind: "style_pack", itemId: packId })).status === 404);
    check("the author cannot change them", [await maker.patch(`/v1/templates/${tplId}`, { title: "ชื่อใหม่" }), await maker.patch(`/v1/style-packs/${packId}`, { title: "ชื่อใหม่" })].every((r) => r.status === 403 && r.body.code === "removed"));
    check("a saved one is off the saved list, and can be let go", !(await reader.get("/v1/templates/mine")).body.saved.some((x: any) => x.id === tplId) && (await reader.post(`/v1/templates/${tplId}/save`)).status === 200);
    const told = await notices(maker);
    check("the author is told, with the reason", told.total === 2 && (await waiting(maker)) === 2 && told.items.every((n: any) => n.kind === "takedown" && n.reason === "fake") && told.items.some((n: any) => n.target === "template" && n.title === "เทมเพลตทดสอบ" && n.path === `/templates/${tplId}`) && told.items.some((n: any) => n.target === "style_pack" && n.path === "/templates?tab=styles"), told);
    check("and nobody else", (await notices(reader)).total === 0);
    const nt = told.items.find((n: any) => n.target === "template");
    check("only they can put it away", (await reader.post(`/v1/me/notices/${nt.id}/read`)).status === 404 && (await maker.post(`/v1/me/notices/${nt.id}/read`)).status === 200 && (await waiting(maker)) === 1);
    await admin.post(`/v1/admin/reports/${rt.id}/restore`);
    await admin.post(`/v1/admin/reports/${rp.id}/restore`);
    const after = await notices(maker);
    check("put back: told when they had read it, and silent when they had not", after.total === 1 && after.items[0].kind === "restore" && after.items[0].target === "template" && !("reason" in after.items[0]), after);
    check("everyone finds them again", Object.values(await has(null)).every(Boolean));
    await maker.del(`/v1/templates/${tplId}`);
  }

  section("money that arrives after the service was taken down");
  {
    openPayments("manual");
    const seller = await person("lseller", "creator");
    const shop = await person("lshop", "brand");
    const admin2 = admin;
    await publishCreator(seller, `l${run}`);
    const svc = (await addService(seller)).service.id;
    const buy = async () => {
      const order = (await shop.post("/v1/market/orders", { serviceId: svc })).body.order;
      const pay = (await shop.post("/v1/payments/checkout", { kind: "order", itemId: order.id })).body.payment;
      await shop.post(`/v1/payments/${pay.id}/slip`, { slipUrl: await slip(shop) });
      return { order, pay };
    };
    const one = await buy();
    await sql`update services set removed_at = now() where id = ${svc}`;
    const done = await admin2.post(`/v1/admin/money/payments/${one.pay.id}/confirm`, { bankRef: `late1${run}` });
    const late = (await shop.get(`/v1/market/orders/${one.order.id}`)).body.order;
    check("the work does not start, and the order is closed", done.status === 200 && late.status === "cancelled" && late.messages.at(-1).text.includes("โอนเงินคืน"), { done: done.body, late: late.status });
    const due = (await admin2.get("/v1/admin/money")).body.recent.find((p: any) => p.id === one.pay.id);
    check("and the whole amount is due back", due?.refundThb === one.pay.amountThb && due.refundedThb === 0, due);
    await sql`update services set removed_at = null where id = ${svc}`;
    const two = await buy();
    await admin2.post(`/v1/admin/money/payments/${two.pay.id}/confirm`, { bankRef: `late2${run}` });
    check("without a takedown it starts as before", ["paid", "in_progress"].includes((await shop.get(`/v1/market/orders/${two.order.id}`)).body.order.status));
    const three = await buy();
    await seller.post("/v1/safety/blocks", { id: shop.id });
    await admin2.post(`/v1/admin/money/payments/${three.pay.id}/confirm`, { bankRef: `late3${run}` });
    check("nor after one side blocked the other", (await sql`select status from orders where id = ${three.order.id}`)[0].status === "cancelled", (await sql`select status from orders where id = ${three.order.id}`)[0]);
  }

  section("the last long lists");
  {
    const maker = await person("plong", "creator");
    const cr = await publishCreator(maker, `pl${run}`);
    const all = async (p: Person, path: string, first?: { items: any[]; nextCursor?: string }) => {
      const items: any[] = [...(first?.items ?? [])];
      let cursor = first?.nextCursor;
      let pages = first ? 1 : 0;
      while ((cursor || !pages) && pages < 50) {
        const r = (await p.get(`${path}${path.includes("?") ? "&" : "?"}${cursor ? `cursor=${encodeURIComponent(cursor)}` : ""}`)).body;
        items.push(...r.items);
        cursor = r.nextCursor;
        pages++;
      }
      return { items, pages };
    };
    const [o0] = await sql`select id from orders limit 1`;
    await sql`
      insert into orders select (jsonb_populate_record(o, jsonb_build_object('id', ${`ord_${run}_`} || n, 'creator_id', ${cr}::text, 'status', 'completed', 'created_at', now() - make_interval(mins => n), 'payment_id', null))).*
      from orders o, generate_series(1, 230) n where o.id = ${o0.id}`;
    const planner = (await maker.get("/v1/hub/planner")).body;
    const jobs = await all(maker, "/v1/hub/planner/orders", { items: planner.orders, nextCursor: planner.ordersPage.nextCursor });
    check("the planner's calendar goes past 200 jobs", planner.orders.length === 200 && planner.ordersPage.total === 230 && jobs.items.length === 230 && new Set(jobs.items.map((x) => x.id)).size === 230, { n: jobs.items.length, page: planner.ordersPage });
    await sql`delete from orders where id like ${`ord_${run}_%`}`;
    const [pay0] = await sql`select id from payment_orders where status = 'paid' limit 1`;
    await sql`
      insert into payment_orders select (jsonb_populate_record(p, jsonb_build_object('id', ${`pay_${run}_`} || n, 'user_id', ${maker.id}::text, 'status', case when n <= 70 then 'paid' else 'review' end, 'amount_thb', 10, 'refund_thb', 0, 'refunded_thb', 0, 'slip_ref', null, 'slip_hash', null, 'paid_at', now() - make_interval(mins => n), 'created_at', now() - make_interval(mins => n), 'slip_at', now() - make_interval(mins => n)))).*
      from payment_orders p, generate_series(1, 300) n where p.id = ${pay0.id}`;
    const first = (await maker.get("/v1/payments")).body;
    const pays = await all(maker, "/v1/payments");
    check("payments go past 50, and older apps still read them", first.payments.length === 50 && first.total === 300 && pays.items.length === 300, { n: pays.items.length, total: first.total });
    const money = (await admin.get("/v1/admin/money")).body;
    const review = await all(admin, "/v1/admin/money/list/review", { items: money.review, nextCursor: money.pages.review.nextCursor });
    const [sum] = await sql`select count(*)::int as n, sum(amount_thb)::int as thb from payment_orders where status = 'review'`;
    check("so does what waits for an admin, and the sum counts all of it", money.review.length === 200 && review.items.length === sum.n && money.pages.review.total === sum.n && money.totals.reviewThb === sum.thb, { n: review.items.length, sum, totals: money.totals });
    const times = review.items.map((x) => x.slipAt ?? x.createdAt);
    check("oldest slip first, all the way down", times.every((x, i) => !i || x >= times[i - 1]));
    for (const name of ["recent", "unpaid", "payouts", "disputes"]) {
      const list = await all(admin, `/v1/admin/money/list/${name}`, { items: money[name], nextCursor: money.pages[name].nextCursor });
      check(`the list "${name}" is whole`, list.items.length === money.pages[name].total && new Set(list.items.map((x) => x.id)).size === list.items.length, { n: list.items.length, page: money.pages[name] });
    }
    check("only those lists, and only for an admin", (await admin.get("/v1/admin/money/list/users")).status === 404 && (await maker.get("/v1/admin/money/list/review")).status === 403);
    await sql`delete from payment_orders where id like ${`pay_${run}_%`}`;
  }

  section("projects in the account");
  {
    const me = await person("sync", "creator");
    const other = await person("sync2", "creator");
    const asset = (id: string, source = "upload") => ({ id, kind: "video", name: `${id}.mp4`, url: source === "upload" ? "blob:http://x/1" : "https://cdn.example/a.mp4", duration: 10, source, thumbnail: "data:image/png;base64,AAAA", gemini: { uri: "x" } });
    const project = (id: string, o: object = {}) => ({ id, name: "งานแรก", aspectRatio: "9:16", fps: 30, background: "#000", tracks: [{ id: "t1", kind: "video" }], clips: [{ id: "c1", trackId: "t1", start: 2, duration: 6.5, assetId: "a1" }], assets: [asset("a1"), asset("a2"), asset("lib1", "library")], ...o });
    const put = (p: Person, id: string, o: Record<string, unknown> = {}) => p.put(`/v1/projects/${id}`, { baseVersion: 0, saveId: randomBytes(6).toString("hex"), device: "Chrome บน Mac", data: project(id), ...o });
    const keep = (p: Person, assetId: string, text: string, type = "video/mp4", owner = p) => file(`edity/projects/${owner.id}/${assetId}-${randomBytes(3).toString("hex")}.mp4`, type, text).then((url) => p.post("/v1/projects/files", { assetId, url, name: `${assetId}.mp4` }));
    const stored = async () => (await inStore(`edity/projects/${me.id}/`)).length;

    const a = await put(me, "p1", { saveId: "s1" });
    check("a project is saved", a.status === 200 && a.body.project.version === 1 && a.body.project.duration === 8.5 && a.body.project.files === 2 && a.body.missing.length === 0 && a.body.project.keepFiles === false, a.body);
    check("the same save again changes nothing", (await put(me, "p1", { saveId: "s1" })).body.project?.version === 1);
    const opened = (await me.get("/v1/projects/p1")).body;
    check("it opens elsewhere, without what belongs to one device", opened.data.assets[0].url === "" && !("thumbnail" in opened.data.assets[0]) && !("gemini" in opened.data.assets[0]) && opened.data.assets[2].url !== "" && opened.data.clips.length === 1 && opened.files.length === 0, opened);
    check("nobody else opens, changes or deletes it", (await other.get("/v1/projects/p1")).status === 404 && (await other.del("/v1/projects/p1")).status === 200 && (await me.get("/v1/projects/p1")).status === 200 && (await call(null, "GET", "/v1/projects")).status === 401);
    const b = await put(me, "p1", { baseVersion: 1, saveId: "s2", device: "iPhone", data: project("p1", { name: "แก้จากโทรศัพท์" }) });
    check("the next save is the next version", b.body.project?.version === 2 && b.body.project.name === "แก้จากโทรศัพท์" && b.body.project.device === "iPhone", b.body);
    check("asked with the version it is at, the timeline stays home", !("data" in (await me.get("/v1/projects/p1?have=2")).body) && !!(await me.get("/v1/projects/p1?have=1")).body.data);
    const clash = await put(me, "p1", { baseVersion: 1, saveId: "s3" });
    check("an older one is refused, with what is there", clash.status === 409 && clash.body.code === "conflict" && clash.body.project.version === 2 && clash.body.project.device === "iPhone" && clash.body.project.saveId === "s2", clash.body);
    check("broken ones are refused", (await Promise.all([put(me, "p9", { data: project("p8") }), put(me, "p9", { data: { id: "p9" } }), put(me, "p9", { data: null }), put(me, "p9", { data: project("p9", { aspectRatio: "7:1" }) })])).every((r) => r.status === 400));
    check("and one that is too large", (await put(me, "p9", { data: project("p9", { background: "x".repeat(3_600_000) }) })).status === 413);
    check("one that was deleted does not come back by itself", (await put(me, "p7", { baseVersion: 4 })).body.code === "deleted");

    await put(me, "p2");
    await put(me, "p3");
    const full = await put(me, "p4");
    check("the plan's number of projects", full.status === 402 && full.body.code === "plan", full.body);
    const list = (await me.get("/v1/projects")).body;
    check("the list, newest change first", list.max === 3 && list.total === 3 && list.items[0].id === "p3" && list.items[2].id === "p1" && !("data" in list.items[0]), list);

    const on = await put(me, "p1", { baseVersion: 2, keepFiles: true });
    check("keeping the files says which are missing", on.body.project?.keepFiles === true && on.body.missing.join() === "a1,a2", on.body);
    const k1 = await keep(me, "a1", "first file");
    check("a file is kept", k1.status === 200 && k1.body.file.bytes === 10 && /sig=/.test(k1.body.file.url), k1.body);
    const again = await keep(me, "a1", "second copy");
    check("the same one from another device is not kept twice", again.body.file?.bytes === 10 && (await stored()) === 1, again.body);
    check("only their own upload, and only media", (await keep(me, "a2", "x", "video/mp4", other)).status === 404 && (await keep(me, "a2", "x", "application/zip")).status === 400 && (await stored()) === 1);
    const now1 = (await me.get("/v1/projects/p1")).body;
    check("the project counts it and links to it", now1.project.filesKept === 1 && now1.files.length === 1 && now1.files[0].assetId === "a1");
    const link = new URL(now1.files[0].url);
    const got = await openLink(link.href);
    check("the link opens, and no other does", got.status === 200 && got.text === "first file" && (await app.request(link.pathname)).status >= 400);
    const state = (await me.get("/v1/auth/me")).body;
    const plan = (await me.get("/v1/payments/plan")).body?.storage ?? state.plan?.storage ?? state.storage;
    check("it counts against the plan's storage", !plan || plan.projectBytes === 10, plan);
    await sql`insert into creator_videos (id, user_id, title, url, bytes) values (${`vid_${run}`}, ${me.id}, 'ใหญ่', 'https://x.example/v', ${300 * 1024 ** 4})`;
    const noRoom = await keep(me, "a2", "no room");
    check("no room: refused, and the file is not left behind", noRoom.status === 413 && noRoom.body.code === "storage" && (await stored()) === 1, noRoom.body);
    await sql`delete from creator_videos where id = ${`vid_${run}`}`;
    const own = await me.post("/v1/uploads", { kind: "project", name: "a2.mp4", contentType: "video/mp4", size: 5, pathname: `edity/projects/${other.id}/a2.mp4` });
    check("uploads go to their own folder only", own.status === 200 && own.body.url.includes(`/edity/projects/${me.id}/a2-`), own);

    await put(me, "p2", { baseVersion: 1, keepFiles: true });
    const late = await me.del("/v1/projects/p1?version=2");
    check("a delete from before the last change takes nothing away", late.status === 409 && late.body.code === "conflict" && late.body.project.version === 3 && (await me.del("/v1/projects/p1")).status === 409 && !!(await me.get("/v1/projects/p1")).body.data, late.body);
    const as = (id: string) => ({ authorization: `Bearer ${me.token}`, "x-edity-account": id });
    const wrongPerson = [await call(null, "GET", "/v1/projects", undefined, as(other.id)), await call(null, "PUT", "/v1/projects/p5", { baseVersion: 0, saveId: "x", device: "", data: project("p5") }, as(other.id)), await call(null, "DELETE", "/v1/projects/p1?version=3", undefined, as(other.id)), await call(null, "POST", "/v1/uploads", { kind: "project", name: "a.mp4", contentType: "video/mp4", size: 10 }, as(other.id))];
    check("a device that still holds another account's projects is told, and nothing happens", wrongPerson.every((r) => r.status === 409 && r.body.code === "account") && (await call(null, "GET", "/v1/projects", undefined, as(me.id))).body.total === 3, wrongPerson.map((r) => r.body));
    await sql`insert into creator_videos (id, user_id, title, url, bytes, project_json) values (${`vid_${run}`}, ${me.id}, 'ตัดเสร็จ', 'https://x.example/v', 1, ${sql.json(project("p1") as never)}), (${`vid2_${run}`}, ${me.id}, 'คลิปเดี่ยว', 'https://x.example/w', 1, null)`;
    const gone1 = await me.del("/v1/projects/p1?version=3");
    check("the footage of clips in the library is named, so a device keeps it", gone1.status === 200 && [...gone1.body.inClips].sort().join() === "a1,a2", gone1.body);
    await sql`delete from creator_videos where user_id = ${me.id}`;
    check("deleted: a file another project uses stays", (await stored()) === 1 && (await me.get("/v1/projects/p1")).body.code === "deleted" && (await me.del("/v1/projects/p1")).status === 200);
    const off = await put(me, "p2", { baseVersion: 2, keepFiles: false });
    check("turned off, its files go", off.body.project?.keepFiles === false && (await stored()) === 0, off.body);
    const half = await put(me, "p6", { data: project("p6", { name: `${"ก".repeat(119)}\u{1F600}`, clips: [{ id: "c1", trackId: "t1", start: 0, duration: 1, text: "ดี\uD83D" }] }) });
    const read6 = (await me.get("/v1/projects/p6")).body;
    check("half an emoji does not stop a save", half.status === 200 && read6.project?.name === "ก".repeat(119) && read6.data?.clips[0].text === "ดี", half.body);
    await me.del("/v1/projects/p6?version=1");
    await put(me, "p2", { baseVersion: 3, keepFiles: true });
    await keep(me, "a1", "kept");
    await put(me, "p2", { baseVersion: 4, data: project("p2", { assets: [asset("a2")] }) });
    await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
    check("a file taken out of the timeline waits a day, for an undo", (await stored()) === 1);
    await sql`update project_media set created_at = now() - interval '2 days' where user_id = ${me.id}`;
    const swept = await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
    check("and then goes", swept.body.projectFiles === 1 && (await stored()) === 0, swept.body);
  }

  section("the numbers of their own channel");
  {
    const me = await person("chan", "creator");
    const other = await person("chan2", "creator");
    await publishCreator(me, `ch${run}`);
    const ch = async (p = me) => (await p.get("/v1/hub/channel")).body;
    const empty = await ch();
    check("nothing yet, and no keys", empty.source === "none" && empty.canConnect === false && empty.days.length === 0 && empty.profile.followers === 12000, empty);
    check("without keys it does not connect", (await me.post("/v1/hub/channel/connect")).status === 503);
    const typed = await me.put("/v1/hub/channel", { account: "https://www.tiktok.com/@My.Name?lang=th", followers: 1200, likes: 30_000 });
    check("typed in, with a link to the profile", typed.body.source === "manual" && typed.body.handle === "my.name" && typed.body.url === "https://www.tiktok.com/@my.name" && typed.body.latest.followers === 1200 && !("videos" in typed.body.latest), typed.body);
    check("changed the same day: one day, and what was left out stays", (await me.put("/v1/hub/channel", { followers: 1250 })).body.days.length === 1 && (await ch()).latest.followers === 1250 && (await ch()).latest.likes === 30_000);
    check("no other address, and no wrong number", [await me.put("/v1/hub/channel", { account: "https://evil.example/@a" }), await me.put("/v1/hub/channel", { followers: -4 }), await me.put("/v1/hub/channel/clips", { url: "https://www.youtube.com/watch?v=1" })].every((r) => r.status === 400));
    const { startFakeTikTok } = await import("./fake-tiktok.mjs" as string);
    const tt = startFakeTikTok(TIKTOK_PORT);
    const clip = await me.put("/v1/hub/channel/clips", { url: "https://www.tiktok.com/@my.name/video/7301234567890123456?is_from=1", views: 2000, likes: 150, comments: 30, shares: 20, postedAt: "2026-12-01" });
    check("a clip by its link, with its title and engagement", clip.body.clips[0].engagementPct === 10 && clip.body.clips[0].title === "ชื่อคลิปจาก TikTok" && clip.body.avgViews === 2000 && !clip.body.clips[0].url.includes("?"), clip.body);
    check("the same clip again is the same clip", (await me.put("/v1/hub/channel/clips", { url: "https://www.tiktok.com/@my.name/video/7301234567890123456", views: 4000 })).body.clips.length === 1 && (await ch()).clips[0].likes === 150);
    check("a short link too, and they can be taken out", (await me.put("/v1/hub/channel/clips", { url: "https://vt.tiktok.com/ZSabc123/" })).body.clips.length === 2 && (await me.del("/v1/hub/channel/clips/s_ZSabc123")).body.clips.length === 1);
    check("nobody else sees them", (await ch(other)).source === "none" && (await call(null, "GET", "/v1/hub/channel")).status === 401);

    Object.assign(process.env, { TIKTOK_CLIENT_KEY: "local", TIKTOK_CLIENT_SECRET: "local", TIKTOK_TOKEN_KEY: randomBytes(32).toString("base64") });
    try {
      const link = async (p: Person, client = "web") => new URL((await p.post("/v1/hub/channel/connect", { client })).body.url);
      const page = await link(me);
      check("with keys it does", (await ch()).canConnect && page.pathname === "/v2/auth/authorize/" && page.searchParams.get("redirect_uri") === "https://edity.example/hub/channel/connected" && page.searchParams.get("state")!.startsWith("web."), page.href);
      const state = page.searchParams.get("state")!;
      check("an answer only counts for who asked", (await other.post("/v1/hub/channel/connected", { code: "test-code", state })).status === 403 && (await me.post("/v1/hub/channel/connected", { code: "test-code", state: "web.1.x.y" })).status === 403);
      check("a code TikTok does not know", (await me.post("/v1/hub/channel/connected", { code: "nope", state })).status === 400);
      const on = await me.post("/v1/hub/channel/connected", { code: "test-code", state });
      check("connected: TikTok's numbers, the newest 50 clips at most", on.body.source === "tiktok" && on.body.handle === "edity.test" && on.body.latest.followers === 12_500 && on.body.clips.length === 45 && on.body.clips[0].views === 10_000 && !!on.body.syncedAt, { ...on.body, clips: on.body.clips?.length });
      check("the other channel's numbers are not in its history", on.body.days.length === 1 && on.body.days[0].source === "tiktok");
      const kept = JSON.stringify(await sql`select * from channels where user_id = ${me.id}`);
      check("the keys to it are not kept in the clear", !/act\.|rft\./.test(kept));
      check("numbers are not typed in beside TikTok's", (await me.put("/v1/hub/channel", { followers: 1 })).body.code === "connected" && (await me.del(`/v1/hub/channel/clips/${on.body.clips[0].id}`)).status === 400);
      const second = await link(other);
      check("one channel, one account", (await other.post("/v1/hub/channel/connected", { code: "test-code", state: second.searchParams.get("state") })).status === 400 && (await ch(other)).source === "none");
      const again = await link(me);
      await me.post("/v1/hub/channel/connected", { code: "test-code", state: again.searchParams.get("state") });

      tt.state.followers = 13_000;
      check("looked at soon after: as it was", (await ch()).latest.followers === 12_500);
      await sql`update channels set synced_at = now() - interval '7 hours', token_until = now() - interval '1 hour' where user_id = ${me.id}`;
      const asks = await Promise.all([ch(), ch(), ch()]);
      check("hours later: read again, and an old key is changed once", asks.every((x) => x.latest.followers === 13_000 && !x.expired) && tt.state.refreshes === 1, { refreshes: tt.state.refreshes, got: asks.map((x) => x.latest) });
      await sql`update channel_days set day = day - 1 where user_id = ${me.id}`;
      await sql`update channels set synced_at = now() - interval '1 day' where user_id = ${me.id}`;
      tt.state.followers = 13_400;
      const swept = await call(null, "GET", "/v1/cron/sweep", undefined, { authorization: "Bearer sweep-secret" });
      check("the daily reading adds a day", swept.body.channels === 1 && (await ch()).days.map((d: any) => d.followers).join() === "13000,13400", swept.body);
      tt.state.handle = "edity.new";
      const renamed = [await me.post("/v1/hub/channel/refresh"), await me.post("/v1/hub/channel/connected", { code: "test-code", state: (await link(me)).searchParams.get("state") })];
      check("a new name on TikTok, here or while connecting again: the history stays", renamed.every((r) => r.body.handle === "edity.new" && r.body.days.length === 2), renamed.map((r) => r.body.days));
      tt.state.down = true;
      check("TikTok does not answer: said so, and nothing is lost", (await me.post("/v1/hub/channel/refresh")).status === 502 && (await ch()).latest.followers === 13_400);
      tt.state.down = false;
      tt.state.revoked = true;
      const cut = await me.post("/v1/hub/channel/refresh");
      check("taken away on TikTok's side: connect again, the history stays", cut.status === 200 && cut.body.expired === true && cut.body.days.length === 2, cut.body);
      tt.state.scope = "user.info.basic";
      check("not every permission given", (await me.post("/v1/hub/channel/connected", { code: "test-code", state: (await link(me)).searchParams.get("state") })).body.code === "scope");
      tt.state.scope = "user.info.basic,user.info.profile,user.info.stats,video.list";
      await me.post("/v1/hub/channel/connected", { code: "test-code", state: (await link(me, "app")).searchParams.get("state") });
      const bye = await me.del("/v1/hub/channel");
      const rows = await sql`select (select count(*) from channel_days where user_id = ${me.id})::int + (select count(*) from channel_clips where user_id = ${me.id})::int + (select count(*) from channels where user_id = ${me.id})::int as n`;
      check("disconnected: handed back to TikTok, and nothing is kept", bye.body.source === "none" && tt.state.revoked && rows[0].n === 0, bye.body);
    } finally {
      tt.close();
      Object.assign(process.env, { TIKTOK_CLIENT_KEY: "", TIKTOK_CLIENT_SECRET: "", TIKTOK_TOKEN_KEY: "" });
    }
  }

  section("deleting an account");
  /** every row in the database that still holds this text */
  const traces = async (text: string) => {
    const out: string[] = [];
    for (const t of await sql`select tablename from pg_tables where schemaname = 'public'`) {
      const [{ n }] = await sql`select count(*)::int as n from ${sql(String(t.tablename))} t where position(${text} in t::text) > 0`;
      if (n) out.push(`${t.tablename} ${n}`);
    }
    return out;
  };
  const bye = (p: Person, body: unknown = { confirm: "DELETE" }) => p.post("/v1/me/delete", body);
  check("not without the word", (await bye(creator, {})).status === 400 && (await bye(creator, { confirm: "delete" })).status === 400);
  check("not signed out", (await call(null, "POST", "/v1/me/delete", { confirm: "DELETE" })).status === 401);
  const busy = [await bye(creator), await bye(brand)];
  check("not with work under way, on either side", busy.every((r) => r.status === 400 && r.body.code === "orders"), busy.map((r) => r.body));
  await sql`update orders set status = 'completed' where creator_id = ${creatorId} or buyer_id = ${brand.id}`;
  const unpaid = await bye(creator);
  check("not with money on the way", unpaid.status === 400 && unpaid.body.code === "money", unpaid.body);
  await sql`update payouts set status = 'paid' where user_id in ${sql([creator.id, brand.id])}`;
  await sql`update payment_orders set refunded_thb = refund_thb, status = case when status = 'review' then 'rejected' else status end where user_id in ${sql([creator.id, brand.id])}`;
  const beforeBye = (await sql`select (select count(*) from orders)::int as orders, (select count(*) from payment_orders)::int as payments, (select count(*) from payouts)::int as payouts, (select count(*) from reviews)::int as reviews`)[0];
  await sql`update users set name = ${`ชื่อจริง${run}`} where id = ${creator.id}`;
  await sql`update creators set name = ${`ชื่อจริง${run}`}, contact = ${sql.json({ phone: `08${run}` })}, tax_info = ${sql.json({ taxId: `tax${run}` })} where id = ${creatorId}`;
  await sql`update orders set creator_name = ${`ชื่อจริง${run}`} where creator_id = ${creatorId}`;
  await creator.put("/v1/hub/channel", { account: `@${`n${run}`}`, followers: 10 });
  await sql`insert into projects (user_id, id, name, aspect_ratio, data) values (${creator.id}, 'bye', ${`ชื่อจริง${run}`}, '9:16', ${sql.json({ name: `ชื่อจริง${run}` })})`;
  await sql`insert into project_media (user_id, asset_id, url, name, content_type, bytes) values (${creator.id}, 'a1', ${await file(`edity/projects/${creator.id}/a1.mp4`, "video/mp4")}, ${`ชื่อจริง${run}.mp4`}, 'video/mp4', 80)`;
  const ownClips = (await inStore(`edity/videos/${creator.id}/`)).length;
  const roomsOfBuyers = await sql`select r.video_url from review_links r join orders o on o.id = r.order_id where r.owner_id = ${creator.id}`;
  const gone = await bye(creator);
  check("deleted", gone.status === 200 && gone.body.ok === true, gone.body);
  check("signed out everywhere", (await creator.get("/v1/auth/me")).status === 401);
  for (const text of [creator.email, `ชื่อจริง${run}`, `08${run}`, `tax${run}`]) {
    const left = await traces(text);
    check(`nothing left of ${text.replace(run, "…")}`, !left.length, left);
  }
  const afterBye = (await sql`select (select count(*) from orders)::int as orders, (select count(*) from payment_orders)::int as payments, (select count(*) from payouts)::int as payouts, (select count(*) from reviews)::int as reviews`)[0];
  check("orders, payments, payouts and reviews stay", JSON.stringify(afterBye) === JSON.stringify(beforeBye), { beforeBye, afterBye });
  const left = await inStore(`edity/videos/${creator.id}/`);
  check("the clips are gone, but for those a buyer paid for", ownClips > 3 && left.length === new Set(roomsOfBuyers.map((r) => r.video_url)).size && roomsOfBuyers.length > 0, { ownClips, left });
  check("so are the projects and their files, and the channel's numbers", (await inStore(`edity/projects/${creator.id}/`)).length === 0 && !(await traces(`n${run}`)).length);
  check("and so are the pictures", (await inStore(`edity/images/${creator.id}/`)).length === 0);
  const theirs = await brand.get(`/v1/market/orders/${o.id}`);
  check("the buyer still opens the order", theirs.status === 200 && theirs.body.order.creatorName === "ผู้ใช้ที่ลบบัญชี", theirs.body);
  check("the profile and its services are not for sale", (await brand.get(`/v1/market/creators/${creatorId}`)).status === 404 && (await brand.post("/v1/market/orders", { serviceId })).status === 404);
  check("the buyer of the style keeps it", (await sql`select 1 from style_profiles where user_id = ${stranger.id} and pack_id = ${sp.id}`).length === 1);
  check("the admin's pages still open", (await Promise.all(["/v1/admin/money", "/v1/admin/overview?days=30", "/v1/admin/revenue?days=30", "/v1/admin/users"].map((x) => admin.get(x)))).every((r) => r.status === 200));
  // the same address signs up again
  const comeback = await person("comeback", "creator");
  await sql`update users set email = ${creator.email} where id = ${comeback.id}`;
  const back = (await comeback.get("/v1/auth/me")).body;
  check("the address signs up again, without a second welcome bonus", !!back.user?.creatorId && back.user.creatorId !== creatorId && back.user.credits === 0 && !("welcomeCredits" in back), back);
  check("nor an inviter's", (await comeback.post("/v1/referrals/claim", { code: (await stranger.get("/v1/referrals/me")).body.code })).status === 400);
  await sql`update employers set name = ${`ร้านจริง${run}`}, tax_id = ${`shop${run}`} where user_id = ${brand.id}`;
  await sql`update orders set buyer_name = ${`ร้านจริง${run}`} where buyer_id = ${brand.id}`;
  await sql`update campaigns set brand_name = ${`ร้านจริง${run}`} where employer_user_id = ${brand.id}`;
  const gone2 = await bye(brand);
  const left2 = [...(await traces(`ร้านจริง${run}`)), ...(await traces(`shop${run}`)), ...(await traces(brand.email))];
  check("an employer too", gone2.status === 200 && !left2.length, { gone2, left2 });
  check("their slips stay with the accounts", (await inStore(`edity/docs/${brand.id}/`)).length === new Set((await sql`select slip_url from payment_orders where user_id = ${brand.id} and slip_url is not null`).map((r) => r.slip_url)).size);
  check("their jobs are off the board", (await sql`select 1 from jobs where owner_id = ${brand.id} and status = 'open'`).length === 0);
  check("a second time", (await bye(brand)).status === 401);
} catch (e) {
  failed.push("the script stopped");
  console.error(e);
} finally {
  console.log(`\n${passed} passed, ${failed.length} failed`);
  store.kill();
  slipServer.close();
  await sql.end();
  process.exit(failed.length ? 1 : 0);
}

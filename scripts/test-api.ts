/**
 * Runs the whole API in this process against a database on this machine and checks what it does:
 * payments, orders, deals, campaigns, packs, review rooms, media kit, finance, style packs,
 * templates, referrals, admin money, the daily sweep, the phone apps' calls, deleting an account, and
 * who may see what.
 *
 *   docker run -d --name edity-pg -e POSTGRES_PASSWORD=local -p 54329:5432 postgres:17
 *   createdb, then run supabase/schema.sql and `npm run db:seed` on it
 *   DATABASE_URL=postgres://postgres:local@localhost:54329/<db> npm run test:api
 *
 * It writes test accounts, so it refuses any database that is not on localhost. No AI is called
 * (scripts/fake-ai.mjs answers in its place), and files go to scripts/fake-blob.mjs, never to the real store.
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
const BLOB_PORT = 8797;
const SLIP_PORT = 8796;
const AI_PORT = 8794;
Object.assign(process.env, {
  // .env never overrides what is already set, so nothing here can reach a real service
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_local_test",
  BLOB_ACCESS: "private",
  BLOB_PREFIX: "edity",
  VERCEL_BLOB_API_URL: `http://localhost:${BLOB_PORT}`,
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
  CRON_SECRET: "",
  VERCEL: "",
  CORS_ORIGINS: "http://localhost:3000",
});
const blobServer = spawn(process.execPath, ["scripts/fake-blob.mjs"], { env: { ...process.env, FAKE_BLOB_PORT: String(BLOB_PORT) }, stdio: "ignore" });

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
const { sql } = await import("../src/db/sql");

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
/** puts a file where the browser would have uploaded it; returns its blob URL */
async function file(pathname: string, type: string, text = randomBytes(40).toString("hex")): Promise<string> {
  const r = await fetch(`http://localhost:${BLOB_PORT}/?pathname=${encodeURIComponent(pathname)}`, { method: "PUT", headers: { "x-content-type": type }, body: text });
  return ((await r.json()) as { url: string }).url;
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
  check("the slip opens with its signed link only", (await app.request(slipFile.pathname + slipFile.search)).status === 200 && (await app.request(slipFile.pathname)).status === 403);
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
  check("the copy needs its signed link", (await app.request(stream.pathname + stream.search)).status === 200 && (await app.request(stream.pathname)).status === 403);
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

    section("pictures, templates and openings after the app was closed");
    await sql`update users set credits = 200, credit_carry = 0 where id = ${maker.id}`;
    const kept = async () => ((await (await fetch(`http://localhost:${BLOB_PORT}/?prefix=${encodeURIComponent(`edity/ai-made/${maker.id}/`)}`)).json()) as { blobs: { pathname: string; url: string }[] }).blobs;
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
    check("its file is in Blob, not in the table", drawnJob.kind === "image" && !raw.image.data && raw.image.file.includes(`/ai-made/${maker.id}/`) && raw.image.credit.source === "gemini" && (await kept()).length === 1, raw);
    const bare = new URL(raw.image.file);
    check("the file opens for nobody by its address", (await app.request(bare.pathname)).status === 403 && !JSON.stringify(first.body).includes("ai-made"));
    check("the job opens it for its owner only", isDeepStrictEqual((await maker.get(drawnJob.resultPath)).body.result, first.body) && (await other.get(drawnJob.resultPath)).status === 404);
    const plain = await maker.post("/v1/ai/image", draw);
    check("without a step it is drawn as before and not kept", plain.status === 200 && png(plain.body) && ai.state.calls.image === 2 && (await kept()).length === 1);
    ai.state.delay.image = 400;
    const racing = maker.post("/v1/ai/image", draw, place("img2", "image"));
    await new Promise((r) => setTimeout(r, 250));
    const busyNow = await maker.post("/v1/ai/image", draw, place("img2", "image"));
    check("while it is being drawn the app is told which job to wait for", busyNow.status === 409 && busyNow.body.code === "running" && (await maker.get(`/v1/ai/jobs/${busyNow.body.id}`)).body.status === "running", busyNow);
    const spent = await credits(maker);
    await maker.del(`/v1/ai/jobs/${busyNow.body.id}`);
    check("a picture nobody wants any more is not charged and not kept", (await racing).status === 200 && (await credits(maker)) === spent && (await kept()).length === 1);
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
    const left = await kept();
    check("a week later the file goes with its row", left.length === 1 && !left[0].pathname.includes(drawnJob.id), left);
    await fetch(`http://localhost:${BLOB_PORT}/delete`, { method: "POST", body: JSON.stringify({ urls: left.map((b) => b.url) }) });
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

  section("phone apps: one file, one request");
  const target = await creator.post("/v1/uploads", { kind: "video", name: "คลิป ของ ฉัน.mp4", contentType: "video/mp4", size: 9 });
  const put = await fetch(target.body.url, { method: target.body.method, headers: target.body.headers, body: "APP CLIP!" });
  const stored = ((await put.json()) as { url: string }).url;
  check("the app sends the file where it is told", target.status === 200 && put.status === 200 && stored.includes(`/edity/videos/${creator.id}/`), { target: target.body, stored });
  check("and the library takes it", (await creator.post("/v1/hub/videos", { url: stored, title: "จากแอป", duration: 3, width: 1080, height: 1920 })).body.video?.bytes === 9);
  check("a wrong type is refused", (await creator.post("/v1/uploads", { kind: "video", name: "a.exe", contentType: "application/x-msdownload" })).status === 400);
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
  const blobs = async (folder: string) => ((await (await fetch(`http://localhost:${BLOB_PORT}/?prefix=${encodeURIComponent(folder)}`)).json()) as { blobs: { pathname: string }[] }).blobs.map((b) => b.pathname);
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
  const ownClips = (await blobs(`edity/videos/${creator.id}/`)).length;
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
  const left = await blobs(`edity/videos/${creator.id}/`);
  check("the clips are gone, but for those a buyer paid for", ownClips > 3 && left.length === new Set(roomsOfBuyers.map((r) => r.video_url)).size && roomsOfBuyers.length > 0, { ownClips, left });
  check("and so are the pictures", (await blobs(`edity/images/${creator.id}/`)).length === 0);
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
  check("their slips stay with the accounts", (await blobs(`edity/docs/${brand.id}/`)).length === new Set((await sql`select slip_url from payment_orders where user_id = ${brand.id} and slip_url is not null`).map((r) => r.slip_url)).size);
  check("their jobs are off the board", (await sql`select 1 from jobs where owner_id = ${brand.id} and status = 'open'`).length === 0);
  check("a second time", (await bye(brand)).status === 401);
} catch (e) {
  failed.push("the script stopped");
  console.error(e);
} finally {
  console.log(`\n${passed} passed, ${failed.length} failed`);
  blobServer.kill();
  slipServer.close();
  await sql.end();
  process.exit(failed.length ? 1 : 0);
}

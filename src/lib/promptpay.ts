/**
 * How this server takes money: PromptPay QR codes into one account, and how a transfer slip is
 * checked. See PaymentMode in the shared types.
 *
 *   PROMPTPAY_ID            the account: 10-digit mobile number, 13-digit tax/national id, or 15-digit e-wallet
 *   PROMPTPAY_ACCOUNT_NAME  the name the buyer's bank app shows; they compare it before confirming
 *   SLIP_VERIFY_KEY         EasySlip API key (document.easyslip.com, v2). Without it an admin checks every slip
 *   PAYMENTS_SIMULATED=1    test mode: nothing is charged. Ignored on Vercel, so it can never be live
 */

const tlv = (tag: string, value: string) => `${tag}${String(value.length).padStart(2, "0")}${value}`;

/** CRC-16/CCITT-FALSE (polynomial 0x1021, initial value 0xFFFF), as the EMVCo QR spec asks */
export function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** digits of a usable PromptPay id, or null */
export function promptPayTarget(raw: string): { subTag: "01" | "02" | "03"; value: string; digits: string } | null {
  const digits = raw.replace(/\D/g, "");
  if (/^0\d{9}$/.test(digits)) return { subTag: "01", value: `0066${digits.slice(1)}`, digits };
  if (/^\d{13}$/.test(digits)) return { subTag: "02", value: digits, digits };
  if (/^\d{15}$/.test(digits)) return { subTag: "03", value: digits, digits };
  return null;
}

/** the text inside a PromptPay QR for `amountThb` (Bank of Thailand tag 29); null for an unusable id */
export function promptPayQr(id: string, amountThb: number): string | null {
  const target = promptPayTarget(id);
  if (!target || !(amountThb > 0)) return null;
  const body =
    tlv("00", "01") +
    tlv("01", "12") +
    tlv("29", tlv("00", "A000000677010111") + tlv(target.subTag, target.value)) +
    tlv("53", "764") +
    tlv("54", amountThb.toFixed(2)) +
    tlv("58", "TH") +
    "6304";
  return body + crc16Ccitt(body);
}

const env = (name: string) => process.env[name]?.split("#")[0].trim() || "";
const on = (name: string) => ["1", "true", "on"].includes(env(name).toLowerCase());

export interface PaymentConfig {
  mode: "auto" | "manual" | "test" | "closed";
  id: string;
  accountName: string;
  slipUrl: string;
  slipKey: string;
  /** why checkout is closed, for the admin console */
  missing: string[];
}

export function paymentConfig(): PaymentConfig {
  const id = env("PROMPTPAY_ID");
  const accountName = env("PROMPTPAY_ACCOUNT_NAME");
  const slipKey = env("SLIP_VERIFY_KEY");
  const missing = [...(promptPayTarget(id) ? [] : ["PROMPTPAY_ID"]), ...(accountName ? [] : ["PROMPTPAY_ACCOUNT_NAME"])];
  const base = { id, accountName, slipKey, slipUrl: env("SLIP_VERIFY_URL") || "https://api.easyslip.com/v2/verify/bank", missing };
  // VERCEL is set on every Vercel deployment, previews included
  if (on("PAYMENTS_SIMULATED") && !process.env.VERCEL) return { ...base, mode: "test" };
  if (missing.length) return { ...base, mode: "closed" };
  return { ...base, mode: slipKey ? "auto" : "manual" };
}

/** set when the company behind Edity is VAT-registered and can issue tax invoices itself */
export const taxInvoiceReady = () => on("COMPANY_VAT_REGISTERED");

/* ---------------- checking a slip with the bank ---------------- */

interface SlipParty {
  account?: { name?: { th?: string; en?: string }; bank?: { account?: string }; proxy?: { account?: string } };
}
interface SlipAnswer {
  success?: boolean;
  data?: {
    matchedAccount?: unknown;
    rawSlip?: { transRef?: string; date?: string; amount?: { amount?: number }; receiver?: SlipParty };
  };
  error?: { code?: string; message?: string };
}

export type SlipCheck =
  /** the bank says this money reached our account */
  | { result: "ok"; ref: string }
  /** a real transfer, but not provably to us: an admin looks at it */
  | { result: "unsure"; ref: string; why: string }
  /** not usable; the buyer can fix it and send again */
  | { result: "no"; message: string };

/** does a masked number such as "xxx-x-x5678-x" or "08xxxxxx89" fit `digits`? null = nothing visible to compare */
function maskFits(masked: string | undefined, digits: string): boolean | null {
  const m = (masked ?? "").replace(/[^0-9xX*]/g, "");
  if (m.length !== digits.length || (m.match(/\d/g) ?? []).length < 3) return null;
  return [...m].every((ch, i) => /[xX*]/.test(ch) || ch === digits[i]);
}

/** company and personal titles are written many ways; compare what is left */
const bareName = (s: string) =>
  s
    .toLowerCase()
    .replace(/บริษัท|จำกัด|\(มหาชน\)|บจก\.?|หจก\.?|นาย|นางสาว|นาง|น\.ส\.|co\.?,?\s*ltd\.?|company|limited|mr\.?|mrs\.?|ms\.?|miss/g, "")
    .replace(/[^a-z0-9ก-๛]/g, "");
function nameFits(got: (string | undefined)[], want: string): boolean {
  const w = bareName(want);
  // banks cut long names short, so a prefix is enough
  return got.some((g) => {
    const x = bareName(g ?? "");
    return x.length >= 4 && (w.startsWith(x) || x.startsWith(w));
  });
}

const DAY = 86_400_000;

export async function checkSlip(image: { bytes: Buffer; contentType: string }, amountThb: number, cfg: PaymentConfig, fetcher: typeof fetch = fetch): Promise<SlipCheck> {
  let res: Response;
  try {
    res = await fetcher(cfg.slipUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.slipKey}`, "content-type": "application/json" },
      body: JSON.stringify({ base64: `data:${image.contentType};base64,${image.bytes.toString("base64")}`, matchAccount: true, checkDuplicate: true }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    return { result: "unsure", ref: "", why: "ติดต่อระบบตรวจสลิปไม่ได้" };
  }
  const j = (await res.json().catch(() => ({}))) as SlipAnswer;
  const code = j.error?.code ?? "";
  if (!res.ok || !j.success) {
    if (code === "SLIP_PENDING") return { result: "no", message: "ธนาคารยังไม่ส่งข้อมูลการโอนนี้มา รอ 2-3 นาทีแล้วกดตรวจอีกครั้ง" };
    if (code === "SLIP_NOT_FOUND" || code === "VALIDATION_ERROR" || code === "IMAGE_SIZE_TOO_LARGE" || res.status === 400 || res.status === 404)
      return { result: "no", message: "อ่าน QR บนสลิปไม่ได้ ใช้รูปสลิปต้นฉบับจากแอปธนาคาร ไม่ครอบหรือถ่ายจากจอ" };
    // our key, quota or the service itself: not the buyer's problem
    console.error("[payments] slip service", res.status, code);
    return { result: "unsure", ref: "", why: `ระบบตรวจสลิปตอบกลับผิดปกติ (${code || res.status})` };
  }
  const slip = j.data?.rawSlip;
  const ref = String(slip?.transRef ?? "");
  if (!ref) return { result: "unsure", ref: "", why: "สลิปไม่มีเลขอ้างอิง" };
  const paid = Number(slip?.amount?.amount ?? 0);
  if (Math.round(paid * 100) !== Math.round(amountThb * 100))
    return { result: "no", message: `ยอดในสลิปคือ ฿${paid.toLocaleString()} แต่รายการนี้ ฿${amountThb.toLocaleString()} ตรวจว่าเลือกสลิปถูกใบ` };
  const at = Date.parse(String(slip?.date ?? ""));
  if (!Number.isFinite(at)) return { result: "unsure", ref, why: "สลิปไม่มีวันเวลาโอน" };
  if (at < Date.now() - DAY) return { result: "no", message: "สลิปนี้โอนเกิน 24 ชั่วโมงแล้ว ติดต่อทีม Edity พร้อมสลิปเพื่อให้ตรวจให้" };
  if (j.data?.matchedAccount) return { result: "ok", ref };
  const account = slip?.receiver?.account;
  const digits = promptPayTarget(cfg.id)?.digits ?? "";
  const number = maskFits(account?.proxy?.account, digits);
  const name = nameFits([account?.name?.th, account?.name?.en], cfg.accountName);
  if (number === false && !name) return { result: "no", message: "สลิปนี้ไม่ได้โอนเข้าบัญชีของ Edity" };
  if (number === true && name) return { result: "ok", ref };
  return { result: "unsure", ref, why: name ? "ชื่อบัญชีตรง แต่สลิปไม่แสดงเลขบัญชีให้เทียบ" : "ชื่อผู้รับในสลิปไม่ตรงกับที่ตั้งไว้" };
}

/** Separate from general checkout availability. The apps never assume opt-in. */
export function mobileDigitalSales() {
  return paymentConfig().mode !== "closed" &&
    ["1", "true", "on"].includes((process.env.APP_DIGITAL_SALES ?? "").trim().toLowerCase());
}

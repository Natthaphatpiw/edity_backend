import { createSign } from "node:crypto";
import { connect } from "node:http2";

export const alerts = {
  messages: "มีข้อความใหม่ในห้องงาน",
  orders: "สถานะงานของคุณเปลี่ยนแล้ว",
  reviews: "มีความคิดเห็นใหม่ในงานของคุณ",
  payments: "ตรวจสอบสถานะการชำระเงิน",
  invites: "มีคำเชิญเข้าร่วมงาน",
  ai: "มีความคืบหน้าจาก Edity",
};
export type Push = {
  id: string; device: string; token: string; platform: "android" | "ios";
  environment: "production" | "sandbox"; topic: keyof typeof alerts; path: string;
};
export type Result = "accepted" | "invalid" | "retry" | "failed";
const env = (name: string) => process.env[name]?.trim() || "";
export const environment = () => env("PUSH_ENVIRONMENT") === "production" ? "production" : "sandbox";
export function ready(platform: string) {
  if (env("PUSH_ENABLED") !== "1" || Buffer.from(env("PUSH_TOKEN_KEY"), "base64").length !== 32) return false;
  if (platform === "ios") return !!(env("APNS_KEY_ID") && env("APNS_TEAM_ID") && env("APNS_PRIVATE_KEY") && env("APNS_BUNDLE_ID"));
  return platform === "android" && !!(env("FCM_PROJECT_ID") && env("FCM_CLIENT_EMAIL") && env("FCM_PRIVATE_KEY"));
}
const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function jwt(header: object, payload: object, key: string, ec = false) {
  const value = encode(header) + "." + encode(payload);
  const signer = createSign("SHA256").update(value);
  const sig = signer.sign({ key: key.replaceAll("\\n", "\n"), dsaEncoding: ec ? "ieee-p1363" : "der" }, "base64url");
  return value + "." + sig;
}
let access: { value: string; expires: number } | undefined;
let apple: { value: string; expires: number } | undefined;
const seconds = () => Math.floor(Date.now() / 1000);

async function googleBearer(): Promise<string> {
  const now = seconds();
  if (access && access.expires > now) return access.value;
  const aud = "https://oauth2.googleapis.com/token";
  const assertion = jwt({ alg: "RS256", typ: "JWT" }, {
    iss: env("FCM_CLIENT_EMAIL"), scope: "https://www.googleapis.com/auth/firebase.messaging", aud, iat: now, exp: now + 3600,
  }, env("FCM_PRIVATE_KEY"));
  const response = await fetch(aud, { method: "POST", signal: AbortSignal.timeout(6000),
    body: new URLSearchParams({ assertion, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" }) });
  if (!response.ok) throw Error("FCM authorization unavailable");
  const data = await response.json() as {access_token: string; expires_in: number};
  access = {value: data.access_token, expires: now + data.expires_in - 90};
  return access.value;
}
const transient = (status: number) => status === 429 || status === 408 || status >= 500 || status === 401;
export function classify(status: number, reason: string): Result {
  if (status === 200) return "accepted";
  if (reason === "UNREGISTERED" || reason === "Unregistered" || reason === "BadDeviceToken") return "invalid";
  return transient(status) ? "retry" : "failed";
}

async function fcm(p: Push): Promise<Result> {
  const url = "https://fcm.googleapis.com/v1/projects/" + encodeURIComponent(env("FCM_PROJECT_ID")) + "/messages:send";
  // Data only. The app suppresses notifications for a previous account, even after offline logout.
  const response = await fetch(url, {
    method: "POST", signal: AbortSignal.timeout(7000),
    headers: { authorization: "Bearer " + await googleBearer(), "content-type": "application/json" },
    body: JSON.stringify({message: {fid: p.token, android: {priority: "HIGH", ttl: "1800s"},
      data: {id: p.id, device: p.device, topic: p.topic, path: p.path, body: alerts[p.topic]}}}),
  });
  if (response.status === 401) access = undefined;
  const data = await response.json().catch(() => null) as { error?: {details?: Array<{errorCode?: string}>} } | null;
  return classify(response.status, data?.error?.details?.find(x => x.errorCode)?.errorCode ?? "");
}

async function apns(p: Push): Promise<Result> {
  const now = seconds();
  if (!apple || apple.expires <= now) {
    apple = {value: jwt({alg: "ES256", kid: env("APNS_KEY_ID")}, {iss: env("APNS_TEAM_ID"), iat: now}, env("APNS_PRIVATE_KEY"), true), expires: now + 2700};
  }
  const bearer = apple.value;
  return new Promise((resolve) => {
    const client = connect(p.environment === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com");
    const done = (result: Result) => { resolve(result); client.destroy(); };
    client.setTimeout(7000, () => done("retry"));
    client.on("error", () => done("retry"));
    const stream = client.request({
      ":method": "POST", ":path": "/3/device/" + p.token, authorization: "bearer " + bearer,
      "apns-topic": env("APNS_BUNDLE_ID"), "apns-push-type": "alert", "apns-id": p.id,
      "apns-collapse-id": p.id, "apns-expiration": "0",
    });
    let status = 503, body = "";
    stream.on("response", h => { status = Number(h[":status"]); });
    stream.on("error", () => done("retry"));
    stream.on("data", b => { body += b; });
    stream.on("end", () => {
      let reason = "";
      try { reason = JSON.parse(body || "{}").reason ?? ""; } catch { /* transient response */ }
      if (reason === "ExpiredProviderToken") { apple = undefined; return done("retry"); }
      done(classify(status, reason));
    });
    stream.end(JSON.stringify({aps: {alert: {title: "Edity", body: alerts[p.topic]}, sound: "default"},
      device: p.device, id: p.id, topic: p.topic, path: p.path}));
  });
}
export async function deliver(p: Push): Promise<Result> {
  if (!ready(p.platform) || environment() !== p.environment) return "retry";
  return p.platform === "ios" ? apns(p) : fcm(p);
}

/**
 * Cloudflare R2 through its S3 API: signed requests (AWS Signature V4) and the little XML they answer.
 * What is kept where, and who may open it, is decided in blob.ts.
 *
 * Two ways to sign the same request: `call` puts the signature in a header, for this server's own
 * requests; `presign` puts it in the link, so a phone or a browser can do that one thing without a key.
 */
import { createHash, createHmac } from "node:crypto";
import { ENV } from "../env";

type Pairs = Record<string, string>;
type Method = "GET" | "PUT" | "POST" | "DELETE" | "HEAD";

const hash = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const mac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();
/** percent-encoding as the signature wants it: encodeURIComponent leaves five more characters alone */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sorted = (o: Pairs, key: (k: string) => string = (k) => k) => Object.entries(o).map(([k, v]) => [key(k), v] as const).sort(([a], [b]) => (a < b ? -1 : 1));

/** the signature over one request, with the names it covers */
export function signature(r: { method: string; path: string; query: Pairs; headers: Pairs; body: string; date: string }, key: { secret: string; region: string }) {
  const headers = sorted(r.headers, (k) => k.toLowerCase());
  const names = headers.map(([k]) => k).join(";");
  const query = sorted(r.query, enc).map(([k, v]) => `${k}=${enc(v)}`).join("&");
  const request = [r.method, r.path, query, ...headers.map(([k, v]) => `${k}:${v.trim()}`), "", names, r.body].join("\n");
  const scope = `${r.date.slice(0, 8)}/${key.region}/s3/aws4_request`;
  const signing = scope.split("/").reduce<string | Buffer>((k, part) => mac(k, part), `AWS4${key.secret}`);
  return { names, query, scope, value: mac(signing, ["AWS4-HMAC-SHA256", r.date, scope, hash(request)].join("\n")).toString("hex") };
}

const REGION = "auto";
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");
const address = (key: string) => new URL(ENV.r2.url + (key && `/${key.split("/").map(enc).join("/")}`));

/**
 * A link that does one thing with one file, for `seconds` from `at`. Every header in `headers` has to be sent
 * exactly as it is here, or the store refuses: that is how the size and type of an upload are held.
 * `host`: development only, the name an emulator knows this machine by.
 */
export function presign(method: Method, key: string, o: { seconds: number; at?: number; query?: Pairs; headers?: Pairs; host?: string }): string {
  const u = address(key);
  if (o.host && u.hostname === "localhost") u.hostname = o.host;
  const date = stamp(o.at ?? Date.now());
  const headers = { ...o.headers, host: u.host };
  const query: Pairs = {
    ...o.query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${ENV.r2.keyId}/${date.slice(0, 8)}/${REGION}/s3/aws4_request`,
    "X-Amz-Date": date,
    "X-Amz-Expires": String(o.seconds),
    "X-Amz-SignedHeaders": sorted(headers, (k) => k.toLowerCase()).map(([k]) => k).join(";"),
  };
  const s = signature({ method, path: u.pathname, query, headers, body: "UNSIGNED-PAYLOAD", date }, { secret: ENV.r2.secret, region: REGION });
  return `${u.origin}${u.pathname}?${s.query}&X-Amz-Signature=${s.value}`;
}

/** one request of this server; a network error or a 5xx is tried again twice */
async function call(method: Method, key: string, o: { query?: Pairs; headers?: Pairs; body?: string | Uint8Array } = {}): Promise<Response> {
  const u = address(key);
  for (let attempt = 0; ; attempt++) {
    const date = stamp(Date.now());
    const body = hash(o.body ?? "");
    const headers: Pairs = { ...o.headers, host: u.host, "x-amz-content-sha256": body, "x-amz-date": date };
    const s = signature({ method, path: u.pathname, query: o.query ?? {}, headers, body, date }, { secret: ENV.r2.secret, region: REGION });
    const { host: _, ...send } = headers;
    const r = await fetch(`${u.origin}${u.pathname}${s.query && `?${s.query}`}`, {
      method,
      headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${ENV.r2.keyId}/${s.scope}, SignedHeaders=${s.names}, Signature=${s.value}` },
      body: o.body as BodyInit | undefined,
    }).catch((e: unknown) => {
      if (attempt >= 2) throw e;
    });
    if (r && (r.status < 500 || attempt >= 2)) return r;
    await r?.body?.cancel();
    await new Promise((done) => setTimeout(done, 200 * 3 ** attempt));
  }
}

/** what the store said when it refused; its answer names the reason, never the key */
async function ok(r: Response, what: string): Promise<Response> {
  if (r.ok) return r;
  const code = /<Code>([^<]+)/.exec(await r.text().catch(() => ""))?.[1] ?? "";
  throw new Error(`R2 ${what}: HTTP ${r.status} ${code}`.trim());
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
const plain = (s = "") => s.replace(/&(?:quot|#34|#x22);/g, '"').replace(/&(?:apos|#39|#x27);/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const every = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);

/* ---------------- files ---------------- */

/** the answer as it comes: 200, 206, 404 or 416 */
export const getObject = (key: string, range?: string | null) => call("GET", key, { headers: range ? { range } : {} });

export async function headObject(key: string): Promise<{ size: number; contentType: string } | null> {
  const r = await call("HEAD", key);
  if (r.status === 404) return null;
  await ok(r, "head");
  return { size: Number(r.headers.get("content-length")), contentType: r.headers.get("content-type") ?? "" };
}

export async function putObject(key: string, body: Uint8Array, contentType: string) {
  await ok(await call("PUT", key, { body, headers: { "content-type": contentType } }), "put");
}

export async function deleteObject(key: string) {
  await ok(await call("DELETE", key), "delete");
}

/** every file whose name begins with `prefix` */
export async function listObjects(prefix: string): Promise<{ key: string; size: number }[]> {
  const found: { key: string; size: number }[] = [];
  let next: string | undefined;
  do {
    const query: Pairs = { "list-type": "2", prefix, ...(next ? { "continuation-token": next } : {}) };
    const xml = await (await ok(await call("GET", "", { query }), "list")).text();
    for (const f of every(xml, "Contents")) found.push({ key: plain(tag(f, "Key")), size: Number(tag(f, "Size")) });
    next = plain(tag(xml, "NextContinuationToken")) || undefined;
  } while (next);
  return found;
}

/* ---------------- uploads in parts ---------------- */

export type Part = { n: number; size: number; etag: string };

export async function startParts(key: string, contentType: string): Promise<string> {
  const xml = await (await ok(await call("POST", key, { query: { uploads: "" }, headers: { "content-type": contentType } }), "start parts")).text();
  const id = plain(tag(xml, "UploadId"));
  if (!id) throw new Error("R2 start parts: no upload id");
  return id;
}

/** the parts that are there, or null when the store does not know this upload (finished, or given up) */
export async function listParts(key: string, uploadId: string): Promise<Part[] | null> {
  const r = await call("GET", key, { query: { uploadId } });
  if (r.status === 404) return null;
  const xml = await (await ok(r, "list parts")).text();
  return every(xml, "Part").map((p) => ({ n: Number(tag(p, "PartNumber")), size: Number(tag(p, "Size")), etag: plain(tag(p, "ETag")) }));
}

/** false when the store no longer has one of these parts. R2 can drop one it has just listed, when an earlier try of it was cut off */
export async function joinParts(key: string, uploadId: string, parts: Part[]): Promise<boolean> {
  const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
  const r = await call("POST", key, { query: { uploadId }, body, headers: { "content-type": "application/xml" } });
  if (r.status === 400 && tag(await r.clone().text(), "Code") === "InvalidPart") return false;
  const xml = await (await ok(r, "join parts")).text();
  // S3 may begin its answer with 200 and fail afterwards
  if (xml.includes("<Error>")) throw new Error(`R2 join parts: ${tag(xml, "Code")}`);
  return true;
}

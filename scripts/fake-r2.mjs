// A stand-in for Cloudflare R2 on this machine, so uploads, review rooms and slips can be tried
// without touching the real bucket. It checks signatures, sizes and parts the way R2 does, and
// answers browsers by the same CORS rule (supabase/r2-cors.json).
// Set FAKE_R2_DIR to keep completed uploads on disk across restarts.
//
//   node scripts/fake-r2.mjs            listens on :8798
//   API:  R2_URL=http://localhost:8798/edity-local R2_ACCESS_KEY_ID=local R2_SECRET_ACCESS_KEY=local
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { LocalBlobFiles } from "./local-blob-files.mjs";

const PORT = Number(process.env.FAKE_R2_PORT || 8798);
const KEY = process.env.R2_ACCESS_KEY_ID || "local";
const SECRET = process.env.R2_SECRET_ACCESS_KEY || "local";
const files = process.env.FAKE_R2_DIR ? new LocalBlobFiles(process.env.FAKE_R2_DIR) : new Map();
const uploads = new Map();
const [cors] = JSON.parse(readFileSync(new URL("../supabase/r2-cors.json", import.meta.url), "utf8"));
const MIN_PART = 5 * 1024 * 1024;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const mac = (key, s) => createHmac("sha256", key).update(s).digest();
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const etagOf = (body) => `"${createHash("md5").update(body).digest("hex")}"`;

class Refused extends Error {
  constructor(status, code) {
    super(code);
    Object.assign(this, { status, code });
  }
}

/** the request is signed with our key, in its link or in a header, and is what was signed */
function checkSignature(req, body) {
  const [path, search = ""] = req.url.split("?");
  const query = search.split("&").filter(Boolean).map((p) => (p.includes("=") ? p : `${p}=`));
  const given = new URLSearchParams(search);
  const inLink = given.has("X-Amz-Signature");
  const auth = /Credential=([^,]+), ?SignedHeaders=([^,]+), ?Signature=(\w+)/.exec(req.headers.authorization ?? "");
  if (!inLink && !auth) throw new Refused(403, "AccessDenied");
  const [credential, names, value] = inLink ? ["X-Amz-Credential", "X-Amz-SignedHeaders", "X-Amz-Signature"].map((k) => given.get(k)) : auth.slice(1);
  const [id, ...scope] = credential.split("/");
  const date = inLink ? given.get("X-Amz-Date") : req.headers["x-amz-date"];
  const at = Date.parse(date.replace(/(....)(..)(..)T(..)(..)(..)Z/, "$1-$2-$3T$4:$5:$6Z"));
  const seconds = Number(given.get("X-Amz-Expires"));
  if (id !== KEY || scope[0] !== date.slice(0, 8) || scope.slice(1).join("/") !== "auto/s3/aws4_request") throw new Refused(403, "InvalidAccessKeyId");
  if (inLink && (seconds > 604_800 || Date.now() > at + seconds * 1000 || at > Date.now() + 900_000)) throw new Refused(403, "ExpiredRequest");
  if (!names.split(";").includes("host")) throw new Refused(403, "SignatureDoesNotMatch");
  const hash = inLink ? "UNSIGNED-PAYLOAD" : req.headers["x-amz-content-sha256"];
  if (!inLink && hash !== sha(body)) throw new Refused(400, "XAmzContentSHA256Mismatch");
  const request = [
    req.method,
    path,
    query.filter((p) => !p.startsWith("X-Amz-Signature=")).sort().join("&"),
    ...names.split(";").map((n) => `${n}:${(req.headers[n] ?? "").trim()}`),
    "",
    names,
    hash,
  ].join("\n");
  const key = scope.reduce((k, part) => mac(k, part), `AWS4${SECRET}`);
  const want = mac(key, ["AWS4-HMAC-SHA256", date, scope.join("/"), sha(request)].join("\n"));
  const got = Buffer.from(value, "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new Refused(403, "SignatureDoesNotMatch");
}

const readAll = async (req) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
};

async function handle(req, res) {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  if (req.headers.origin) res.setHeader("access-control-allow-origin", cors.AllowedOrigins[0]);
  if (req.method === "OPTIONS") {
    const asked = (req.headers["access-control-request-headers"] ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (!cors.AllowedMethods.includes(req.headers["access-control-request-method"]) || asked.some((h) => !cors.AllowedHeaders.includes(h))) throw new Refused(403, "CORSNotAllowed");
    res.setHeader("access-control-allow-methods", cors.AllowedMethods.join(", "));
    res.setHeader("access-control-allow-headers", asked.join(", "));
    return res.writeHead(204, { "access-control-max-age": cors.MaxAgeSeconds }).end();
  }
  const body = await readAll(req);
  checkSignature(req, body);
  const answer = (status, text = "", headers = {}) => res.writeHead(status, { "content-type": "application/xml", ...headers }).end(text);
  // /<bucket>/<key>
  const key = decodeURIComponent(u.pathname.split("/").slice(2).join("/"));
  const q = u.searchParams;
  const type = req.headers["content-type"] ?? "application/octet-stream";
  const store = (bytes, contentType) => files.set(key, { body: bytes, size: bytes.length, type: contentType, at: new Date().toISOString() });

  if (!key) {
    if (req.method !== "GET" || q.get("list-type") !== "2") throw new Refused(400, "InvalidRequest");
    const names = [...files.keys()].filter((k) => k.startsWith(q.get("prefix") ?? "")).sort();
    // short pages, so that reading on is tried too
    const from = Number(q.get("continuation-token") || 0);
    const next = from + 3 < names.length ? `<NextContinuationToken>${from + 3}</NextContinuationToken>` : "";
    return answer(200, `<ListBucketResult>${next}${names.slice(from, from + 3).map((k) => `<Contents><Key>${xml(k)}</Key><Size>${files.get(k).size}</Size></Contents>`).join("")}</ListBucketResult>`);
  }

  if (q.has("uploads") && req.method === "POST") {
    const id = randomBytes(24).toString("base64url");
    uploads.set(id, { key, type, parts: new Map() });
    return answer(200, `<InitiateMultipartUploadResult><Key>${xml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
  }
  if (q.has("uploadId")) {
    const up = uploads.get(q.get("uploadId"));
    if (!up || up.key !== key) throw new Refused(404, "NoSuchUpload");
    const parts = [...up.parts].sort(([a], [b]) => a - b);
    if (req.method === "PUT") {
      const etag = etagOf(body);
      up.parts.set(Number(q.get("partNumber")), { body, etag });
      return answer(200, "", { etag });
    }
    if (req.method === "GET")
      return answer(200, `<ListPartsResult>${parts.map(([n, p]) => `<Part><PartNumber>${n}</PartNumber><ETag>${xml(p.etag)}</ETag><Size>${p.body.length}</Size></Part>`).join("")}</ListPartsResult>`);
    if (req.method !== "POST") throw new Refused(405, "MethodNotAllowed");
    const named = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag>/g)];
    if (!named.length || named.some(([, n, etag]) => up.parts.get(Number(n))?.etag !== etag)) throw new Refused(400, "InvalidPart");
    const whole = parts.slice(0, -1);
    if (whole.some(([, p]) => p.body.length < MIN_PART)) throw new Refused(400, "EntityTooSmall");
    if (whole.some(([, p]) => p.body.length !== whole[0][1].body.length)) throw new Refused(400, "InvalidPart");
    store(Buffer.concat(parts.map(([, p]) => p.body)), up.type);
    uploads.delete(q.get("uploadId"));
    return answer(200, "<CompleteMultipartUploadResult></CompleteMultipartUploadResult>");
  }

  if (req.method === "PUT") {
    if (req.headers["if-none-match"] === "*" && files.has(key)) throw new Refused(412, "PreconditionFailed");
    store(body, type);
    return answer(200, "", { etag: etagOf(body) });
  }
  if (req.method === "DELETE") {
    files.delete(key);
    return answer(204);
  }
  const f = files.get(key);
  if (!f) throw new Refused(404, "NoSuchKey");
  const head = { "content-type": f.type, "accept-ranges": "bytes", "last-modified": new Date(f.at).toUTCString() };
  if (req.method === "HEAD") return res.writeHead(200, { ...head, "content-length": f.size }).end();
  if (req.method !== "GET") throw new Refused(405, "MethodNotAllowed");
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const from = m ? Number(m[1]) : 0;
  const to = m?.[2] ? Math.min(f.size - 1, Number(m[2])) : f.size - 1;
  if (m && (from >= f.size || to < from)) return answer(416, "", { "content-range": `bytes */${f.size}` });
  res.writeHead(m ? 206 : 200, { ...head, "content-length": to - from + 1, ...(m ? { "content-range": `bytes ${from}-${to}/${f.size}` } : {}) });
  if (!f.size) return res.end();
  if (!f.file) return res.end(f.body.subarray(from, to + 1));
  const stream = createReadStream(f.file, { start: from, end: to });
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) return res.destroy();
    res.writeHead(e.status ?? 500, { "content-type": "application/xml" }).end(`<Error><Code>${e.code ?? "InternalError"}</Code></Error>`);
  });
}).listen(PORT, "127.0.0.1", () => console.log(`fake R2 on http://localhost:${PORT}`));

// A stand-in for Vercel Blob on this machine, so uploads, review rooms and slips can be tried
// without touching the real store. Set FAKE_BLOB_DIR to keep completed uploads on disk across restarts.
//
//   node scripts/fake-blob.mjs            listens on :8798
//   API:  VERCEL_BLOB_API_URL=http://localhost:8798 BLOB_READ_WRITE_TOKEN=vercel_blob_rw_local_x BLOB_ACCESS=private
//   Web:  NEXT_PUBLIC_VERCEL_BLOB_API_URL=http://localhost:8798
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { LocalBlobFiles } from "./local-blob-files.mjs";

const PORT = Number(process.env.FAKE_BLOB_PORT || 8798);
const files = process.env.FAKE_BLOB_DIR ? new LocalBlobFiles(process.env.FAKE_BLOB_DIR) : new Map();
const parts = new Map();

const urlOf = (pathname) => `https://local.private.blob.vercel-storage.com/${pathname.split("/").map(encodeURIComponent).join("/")}`;
const pathOf = (u) => decodeURIComponent(new URL(u).pathname).slice(1);
const suffixed = (p) => p.replace(/(\.[a-z0-9]+)?$/i, (ext) => `-${randomBytes(9).toString("hex")}${ext}`);
/** like the real store: a client token says itself whether the name gets a suffix */
const wantsSuffix = (req) => {
  if (req.headers["x-add-random-suffix"] === "1") return true;
  const token = /^Bearer vercel_blob_client_[^_]+_(.+)$/.exec(req.headers.authorization ?? "")?.[1];
  try {
    return !!JSON.parse(Buffer.from(Buffer.from(token, "base64").toString().split(".")[1], "base64").toString()).addRandomSuffix;
  } catch {
    return false;
  }
};
const meta = (p) => {
  const f = files.get(p);
  return { url: urlOf(p), downloadUrl: urlOf(p), pathname: p, size: f.size, contentType: f.type, contentDisposition: "inline", cacheControl: "public, max-age=0", uploadedAt: f.at, etag: `"${f.size}"` };
};
const readAll = async (req) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
};

async function handle(req, res) {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  const origin = req.headers.origin;
  if (process.env.FAKE_BLOB_DIR && origin && !/^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2):3000$/.test(origin))
    return res.writeHead(403).end();
  res.setHeader("access-control-allow-origin", origin || "*");
  res.setHeader("access-control-allow-headers", "*, authorization");
  res.setHeader("access-control-allow-methods", "GET, PUT, POST, DELETE, OPTIONS");
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "OPTIONS") return res.writeHead(204).end();

  // reading a file: what https://<store>.private.blob.vercel-storage.com/<path> does
  if (req.method === "GET" && u.pathname.startsWith("/files/")) {
    const f = files.get(decodeURIComponent(u.pathname.slice(7)));
    if (!f) return res.writeHead(404).end();
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const total = f.size;
    const send = (start, end) => {
      if (!total) return res.end();
      if (!f.file) return res.end(f.body.subarray(start, end + 1));
      const stream = createReadStream(f.file, { start, end });
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy());
      return stream.pipe(res);
    };
    if (m && (Number(m[1]) >= total || (m[2] && Number(m[2]) < Number(m[1]))))
      return res.writeHead(416, { "content-range": `bytes */${total}` }).end();
    if (m && Number(m[1]) < total) {
      const from = Number(m[1]);
      const to = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      res.writeHead(206, { "content-type": f.type, "content-length": to - from + 1, "content-range": `bytes ${from}-${to}/${total}`, "accept-ranges": "bytes" });
      return send(from, to);
    }
    res.writeHead(200, { "content-type": f.type, "content-length": total, "accept-ranges": "bytes" });
    return send(0, total - 1);
  }
  const type = req.headers["x-content-type"] || req.headers["content-type"] || "application/octet-stream";
  const store = (pathname, body) => {
    const p = wantsSuffix(req) ? suffixed(pathname) : pathname;
    files.set(p, { body, size: body.length, type: String(type), at: new Date().toISOString() });
    return meta(p);
  };
  if (req.method === "POST" && u.pathname === "/delete") {
    for (const x of JSON.parse((await readAll(req)).toString()).urls ?? []) files.delete(pathOf(x));
    return json(200, {});
  }
  if (req.method === "POST" && u.pathname === "/mpu") {
    const action = req.headers["x-mpu-action"];
    const pathname = u.searchParams.get("pathname");
    if (action === "create") {
      const key = randomBytes(8).toString("hex");
      parts.set(key, { list: [], type: String(type) });
      return json(200, { uploadId: key, key });
    }
    const key = String(req.headers["x-mpu-upload-id"]);
    const up = parts.get(key);
    if (!up) return json(404, { error: { code: "not_found", message: "upload not found" } });
    const body = await readAll(req);
    if (action === "upload") {
      up.list[Number(req.headers["x-mpu-part-number"])] = body;
      return json(200, { etag: `"${body.length}"` });
    }
    const result = store(pathname, Buffer.concat(up.list.filter(Boolean)));
    parts.delete(key);
    return json(200, result);
  }
  if (req.method === "PUT") return json(200, store(u.searchParams.get("pathname") ?? pathOf(u.href), await readAll(req)));
  if (req.method === "GET" && u.searchParams.get("url")) {
    const p = pathOf(u.searchParams.get("url"));
    return files.has(p) ? json(200, meta(p)) : json(404, { error: { code: "not_found", message: "The requested blob does not exist" } });
  }
  if (req.method === "GET" && u.searchParams.has("prefix"))
    return json(200, { hasMore: false, blobs: [...files.keys()].filter((p) => p.startsWith(u.searchParams.get("prefix"))).map(meta) });
  json(404, { error: { code: "not_found", message: "unknown request" } });
}
const server = createServer((req, res) => {
  handle(req, res).catch(() => {
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end("local file operation failed");
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`fake blob store on http://localhost:${PORT}`));

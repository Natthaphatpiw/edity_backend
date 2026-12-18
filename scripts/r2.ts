/**
 * The move to Cloudflare R2, with the R2_* values of .env:
 *
 *   npm run r2 -- check          tries everything the app does with the bucket, on files of its own that it deletes
 *   npm run r2 -- copy           lists what Vercel Blob has and R2 does not (needs BLOB_READ_WRITE_TOKEN)
 *   npm run r2 -- copy --write   copies it, under the same names. Safe to run again; Blob is only read
 */
import { randomBytes } from "node:crypto";
import { list } from "@vercel/blob";
import { ENV } from "../src/env";
import { blobPath, blobReady, storeLink } from "../src/lib/blob";
import { deleteObject, getObject, headObject, joinParts, listObjects, listParts, presign, putObject, startParts } from "../src/lib/r2";

const MB = 1024 * 1024;
const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;

async function check() {
  let bad = 0;
  const say = (what: string, ok: boolean, got?: unknown) => {
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || got === undefined ? "" : `  (${String(got)})`}`);
  };
  const folder = blobPath(`.check-${randomBytes(6).toString("hex")}`);
  const status = (url: string, init?: RequestInit) => fetch(url, init).then(async (r) => (await r.arrayBuffer(), r.status));
  try {
    const key = `${folder}/คลิป 1.txt`;
    await putObject(key, Buffer.from("0123456789"), "text/plain");
    const head = await headObject(key);
    say("the key may write and read the bucket", head?.size === 10 && head.contentType === "text/plain", JSON.stringify(head));
    const some = await getObject(key, "bytes=2-4");
    say("files are read from the middle", some.status === 206 && (await some.text()) === "234", some.status);
    say("and listed", (await listObjects(`${folder}/`)).map((f) => f.key).join() === key);

    const link = storeLink(key);
    const opened = await fetch(link, { headers: { origin: "null", range: "bytes=0-1" } });
    say("a link signed up to 12 hours ago opens", opened.status === 206, opened.status);
    say("CORS: browsers may read (Origin: null)", opened.headers.get("access-control-allow-origin") === "*", opened.headers.get("access-control-allow-origin"));
    say("without a signature nothing opens", (await status(link.split("?")[0])) >= 400);

    const whole = `${folder}/whole.mp4`;
    const headers = { "content-type": "video/mp4", "if-none-match": "*" };
    const put = presign("PUT", whole, { seconds: 600, headers: { ...headers, "content-length": "5" } });
    const asked = await fetch(put, { method: "OPTIONS", headers: { origin: "https://www.edityaicreate.com", "access-control-request-method": "PUT", "access-control-request-headers": "content-type,if-none-match" } });
    say("CORS: browsers may upload", asked.ok && asked.headers.get("access-control-allow-origin") === "*", asked.status);
    say("a link takes no other size", (await status(put, { method: "PUT", headers, body: "123456" })) === 403);
    say("nor another type", (await status(put, { method: "PUT", headers: { ...headers, "content-type": "text/html" }, body: "12345" })) === 403);
    const first = await status(put, { method: "PUT", headers, body: "12345" });
    say("it takes the file it was made for", first === 200, first);
    const again = await status(put, { method: "PUT", headers, body: "54321" });
    say("and never writes over it", again === 412, again);

    const large = `${folder}/large.mp4`;
    const bytes = randomBytes(9 * MB);
    const id = await startParts(large, "video/mp4");
    const part = (n: number, length: number) => presign("PUT", large, { seconds: 600, query: { partNumber: String(n), uploadId: id }, headers: { "content-length": String(length) } });
    say("a part takes no other size", (await status(part(2, MB), { method: "PUT", body: bytes.subarray(0, 2 * MB) })) === 403);
    const sent = await Promise.all([status(part(1, 8 * MB), { method: "PUT", body: bytes.subarray(0, 8 * MB) }), status(part(2, MB), { method: "PUT", body: bytes.subarray(8 * MB) })]);
    say("large files go in parts", sent.join() === "200,200", sent);
    const there = (await listParts(large, id)) ?? [];
    say("the store tells which parts it has", there.map((p) => p.size).join() === `${8 * MB},${MB}`, there.map((p) => p.size));
    await joinParts(large, id, there);
    const back = await getObject(large);
    say("and joins them byte for byte", Buffer.from(await back.arrayBuffer()).equals(bytes) && back.headers.get("content-type") === "video/mp4");
    say("a finished upload is not known any more", (await listParts(large, id)) === null);
  } finally {
    for (const f of await listObjects(`${folder}/`)) await deleteObject(f.key);
    say("files are deleted", (await listObjects(`${folder}/`)).length === 0);
  }
  console.log(bad ? `\n${bad} failed` : "\nThe bucket does everything the app needs.");
  if (bad) process.exitCode = 1;
}

async function copy(write: boolean) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is not set");
  const have = new Map((await listObjects("")).map((f) => [f.key, f.size]));
  const todo: { pathname: string; url: string; size: number }[] = [];
  let files = 0;
  let cursor: string | undefined;
  do {
    const page = await list({ token, cursor, limit: 1000 });
    for (const b of page.blobs) {
      // clips on their way to the AI last minutes, and the access check is the old store's own
      if (b.pathname.includes("/ai/") || b.pathname.endsWith(".access-check")) continue;
      files++;
      if (have.get(b.pathname) !== b.size) todo.push(b);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  const total = todo.reduce((n, b) => n + b.size, 0);
  console.log(`Vercel Blob: ${files} files. Not in R2 yet: ${todo.length} (${mb(total)})`);
  if (!write || !todo.length) return;
  let failed = 0;
  for (const [i, b] of todo.entries()) {
    try {
      const r = await fetch(b.url, { headers: { authorization: `Bearer ${token}` } });
      const body = new Uint8Array(await r.arrayBuffer());
      if (!r.ok || body.length !== b.size) throw new Error(`read ${r.status}, ${body.length} of ${b.size} bytes`);
      await putObject(b.pathname, body, r.headers.get("content-type") ?? "application/octet-stream");
      if ((await headObject(b.pathname))?.size !== b.size) throw new Error("the copy has another size");
      console.log(`${i + 1}/${todo.length}  ${mb(b.size)}`);
    } catch (e) {
      failed++;
      console.error(`${i + 1}/${todo.length}  FAILED ${b.pathname.split("/").slice(0, 2).join("/")}/…: ${(e as Error).message}`);
    }
  }
  console.log(failed ? `${failed} failed: run it again` : `copied ${todo.length} files`);
  if (failed) process.exitCode = 1;
}

if (!blobReady()) throw new Error("R2_URL, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY must be set");
console.log(`bucket ${new URL(ENV.r2.url).pathname.slice(1)}, folder ${ENV.blobPrefix}/`);
const [what, flag] = process.argv.slice(2);
if (what === "check") await check();
else if (what === "copy") await copy(flag === "--write");
else throw new Error("say check or copy");

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalBlobFiles } from "./local-blob-files.mjs";

test("completed local uploads survive reopen, replace and delete without using client paths as filenames", () => {
  const path = "../sample/คลิป.mp4";
  const root = mkdtempSync(join(tmpdir(), "edity-local-"));
  const record = { type: "video/mp4", at: new Date().toISOString(), body: Buffer.from("sample") };
  try {
    const first = new LocalBlobFiles(root);
    first.set(path, record);
    const second = new LocalBlobFiles(root);
    const file = second.get(path);
    assert.deepEqual(readFileSync(file.file), record.body);
    assert.equal(file.type, record.type);
    assert.equal(file.at, record.at);
    assert.equal(file.size, record.body.length);
    assert.ok(readdirSync(root).every(name => !name.includes("sample")));
    second.set(path, { ...record, body: Buffer.from("new") });
    const last = new LocalBlobFiles(root);
    assert.equal(readFileSync(last.get(path).file, "utf8"), "new");
    assert.equal(readdirSync(root).length, 2);
    assert.equal(last.delete(path), true);
    assert.equal(new LocalBlobFiles(root).size, 0);
    assert.equal(readdirSync(root).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

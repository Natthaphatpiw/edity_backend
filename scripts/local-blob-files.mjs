// Disk-backed files for the optional local simulator. Keep user-supplied paths
// as metadata only. A completed upload becomes visible in a single rename.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class LocalBlobFiles extends Map {
  constructor(directory) {
    super();
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const { path, type, at, size, id } = JSON.parse(readFileSync(join(directory, name), "utf8"));
      if (this.name(path) !== join(directory, name) || !/^[a-f0-9-]{36}$/.test(id)) {
        throw new Error("Invalid local blob metadata");
      }
      super.set(path, { type, at, size, file: join(directory, id + ".blob") });
    }
  }

  name(path) {
    return join(this.directory, createHash("sha256").update(path).digest("hex") + ".json");
  }

  set(path, { body, type, at }) {
    const id = randomUUID();
    const size = body.length;
    const file = join(this.directory, id + ".blob");
    const temporary = file + ".part";
    const old = this.get(path);
    try {
      writeFileSync(file, body, { flag: "wx", mode: 0o600 });
      writeFileSync(temporary, JSON.stringify({ path, type, at, size, id }), { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.name(path));
    } catch (error) {
      rmSync(temporary, { force: true });
      rmSync(file, { force: true });
      throw error;
    }
    super.set(path, { type, at, size, file });
    if (old) rmSync(old.file, { force: true });
    return this;
  }

  delete(path) {
    const record = this.get(path);
    if (!record) return false;
    rmSync(this.name(path), { force: true });
    super.delete(path);
    rmSync(record.file, { force: true });
    return true;
  }
}

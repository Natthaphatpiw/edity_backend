/**
 * Sound library → storage + the `sounds` table.
 *
 *   npm run db:sounds -- --files <folder> --site ../etidy/public   copies the files into the web app
 *   npm run db:sounds -- --files <folder>                          uploads the files to Vercel Blob
 *   npm run db:sounds -- --files <folder> --check                  only checks the list and the files
 *
 * data/sounds.json lists every sound with its licence and where it came from; `file` in each entry
 * is relative to <folder>. Only public-domain (CC0) files are accepted.
 *
 * Where the files go:
 * - `--site <public folder>`: next to the web app's built-in sounds (library/online/<kind>/<id>), served
 *   by the web app itself. Needs no storage token; the files are committed with the web app.
 * - otherwise Vercel Blob (`${BLOB_PREFIX}/sounds/<kind>/<id>`), which needs BLOB_READ_WRITE_TOKEN.
 *   A private store's files are served by this API, so those rows keep the path `/v1/files/…`.
 * Either way a row keeps the URL, so moving a file later is one more run. Running it again is safe:
 * files keep their name and rows are updated in place.
 *
 * BLOB_PREFIX and DATABASE_URL must belong to the same environment. The API only serves library
 * sounds from its own prefix, so rows written for production need production's prefix:
 *   BLOB_PREFIX=edity npm run db:sounds -- --files <folder>
 * (a value given on the command line wins over .env). The run prints the folder and the database
 * host before it writes.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import "../src/env";
import { sql } from "../src/db/sql";
import { blobPath, blobReady, putLibraryFile } from "../src/lib/blob";
import { LIBRARY } from "../src/shared/library/catalog";
import { SOUND_CATEGORIES, type SoundKind } from "../src/shared/api/types";

interface Entry {
  id: string;
  kind: SoundKind;
  file: string;
  title: string;
  labelTh: string;
  category: string;
  tags: string[];
  duration: number;
  licence: string;
  author?: string;
  sourceName?: string;
  sourceUrl?: string;
}

const TYPES: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4" };
const MAX_BYTES = 12_000_000;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

function check(entries: Entry[], folder: string): string[] {
  const problems: string[] = [];
  const builtIn = new Set(LIBRARY.map((x) => x.id));
  const seen = new Set<string>();
  for (const e of entries) {
    const say = (m: string) => problems.push(`${e.id ?? "?"}: ${m}`);
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(e.id ?? "")) say("id must be lower-case letters, digits and dashes");
    if (seen.has(e.id)) say("listed twice");
    seen.add(e.id);
    if (builtIn.has(e.id)) say("same id as a built-in sound");
    if (e.kind !== "music" && e.kind !== "sfx") say(`unknown kind ${String(e.kind)}`);
    else if (!(e.category in SOUND_CATEGORIES[e.kind])) say(`unknown ${e.kind} category ${e.category}`);
    if (!/^CC0\b/i.test(e.licence ?? "")) say(`licence is "${e.licence}" — only CC0 files go in the library`);
    if (!e.sourceUrl) say("no source URL");
    if (!e.labelTh?.trim() || !e.title?.trim()) say("needs a title and a label");
    if (!(e.duration > 0)) say("needs a duration");
    const p = join(folder, e.file ?? "");
    if (!e.file || !existsSync(p)) say(`file not found: ${e.file}`);
    else if (!TYPES[extname(p).toLowerCase()]) say(`unsupported file type ${extname(p)}`);
    else if (statSync(p).size > MAX_BYTES) say(`file is larger than ${MAX_BYTES / 1e6} MB`);
  }
  return problems;
}

/**
 * A private store's files are read through this API (`/v1/files/…`). The row keeps only that path,
 * because the address of the API differs between this machine and production; GET /v1/sounds
 * puts the API's own address in front. A public store's blob URL is kept whole.
 */
const apiPath = (url: string) => (url.includes("/v1/files/") ? url.slice(url.indexOf("/v1/files/")) : url);

async function main() {
  const list = resolve(value("--list") ?? "data/sounds.json");
  const folder = resolve(value("--files") ?? ".");
  const doc = JSON.parse(readFileSync(list, "utf8")) as { sounds: Entry[] };
  const entries = doc.sounds;
  const problems = check(entries, folder);
  const count = (k: SoundKind) => entries.filter((e) => e.kind === k).length;
  console.log(`${entries.length} sounds in ${list} (${count("music")} music, ${count("sfx")} effects)`);
  if (problems.length) {
    console.error(problems.join("\n"));
    throw new Error(`${problems.length} problem(s): nothing was written`);
  }
  if (flag("--check")) return console.log("check passed: nothing was written");
  const site = value("--site") ? resolve(value("--site")!) : null;
  if (site && !existsSync(site)) throw new Error(`no such folder: ${site}`);
  if (!site && !blobReady()) throw new Error("BLOB_READ_WRITE_TOKEN is not set: pass --site <web app public folder> to keep the files with the web app instead");

  // the folder and the database must belong to the same environment: say both before writing
  const here = blobPath("sounds");
  const db = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? "").host;
    } catch {
      return "(DATABASE_URL not set)";
    }
  })();
  console.log(site ? `files → ${site}; rows → ${db}` : `files → Blob folder ${here}/; rows → ${db}`);

  await sql.file(resolve("supabase/migrations/2026-12-10-sounds.sql"));
  const have = new Map((await sql`select id, bytes, url from sounds`).map((r) => [r.id as string, r]));
  let uploaded = 0;
  for (const e of entries) {
    const p = join(folder, e.file);
    const body = readFileSync(p);
    const ext = extname(p).toLowerCase();
    const old = have.get(e.id);
    let url: string;
    if (site) {
      const rel = `library/online/${e.kind}/${e.id}${ext}`;
      const to = join(site, rel);
      if (!existsSync(to) || statSync(to).size !== body.length) {
        mkdirSync(join(site, "library", "online", e.kind), { recursive: true });
        copyFileSync(p, to);
        uploaded++;
      }
      url = `/${rel}`;
    } else {
      // a file that is already in Blob with the same size is not sent again. "Already there" means
      // under this run's BLOB_PREFIX: a row written with another prefix points at a folder the API
      // of this environment does not serve, so the file is stored again and the row moves to it
      const stored = old && Number(old.bytes) === body.length && (old.url as string).includes(`/${here}/`);
      url = stored ? (old.url as string) : apiPath(await putLibraryFile(`sounds/${e.kind}/${e.id}${ext}`, body, TYPES[ext]));
      if (!stored) uploaded++;
    }
    await sql`
      insert into sounds (id, kind, title, label, category, tags, duration, url, bytes, licence, author, source_name, source_url)
      values (${e.id}, ${e.kind}, ${e.title}, ${e.labelTh}, ${e.category}, ${sql.json(e.tags ?? [])}, ${e.duration}, ${url}, ${body.length},
              ${e.licence}, ${e.author ?? ""}, ${e.sourceName ?? ""}, ${e.sourceUrl ?? ""})
      on conflict (id) do update set
        kind = excluded.kind, title = excluded.title, label = excluded.label, category = excluded.category, tags = excluded.tags,
        duration = excluded.duration, url = excluded.url, bytes = excluded.bytes, licence = excluded.licence, author = excluded.author,
        source_name = excluded.source_name, source_url = excluded.source_url
    `;
  }
  const [{ n }] = await sql`select count(*)::int as n from sounds`;
  console.log(`${site ? "copied" : "uploaded"} ${uploaded} file(s), saved ${entries.length} row(s); the table now holds ${n}`);
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => sql.end());

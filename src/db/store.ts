/**
 * Tiny JSON-file store. Good enough for the demo and for local development;
 * every route goes through `db.data` + `db.save()`, so swapping in Postgres later
 * means replacing this module, not the routes.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ENV } from "../env";
import type {
  CreatorMemory,
  CreatorProfile,
  JobPost,
  Order,
  Proposal,
  Review,
  Service,
  Template,
  User,
} from "../shared/api/types";
import { seed } from "./seed";

export interface DB {
  version: number;
  users: User[];
  sessions: { token: string; userId: string; createdAt: string }[];
  memory: Record<string, CreatorMemory>;
  templates: Template[];
  savedTemplates: { userId: string; templateId: string }[];
  purchases: { userId: string; templateId: string; price: number; at: string }[];
  creators: CreatorProfile[];
  services: Service[];
  reviews: Review[];
  jobs: JobPost[];
  proposals: Proposal[];
  orders: Order[];
}

const DB_VERSION = 1;

function load(): DB {
  if (existsSync(ENV.dataFile)) {
    try {
      const d = JSON.parse(readFileSync(ENV.dataFile, "utf8")) as DB;
      if (d.version === DB_VERSION) return d;
      console.warn(`[db] ${ENV.dataFile} is version ${d.version}, expected ${DB_VERSION} — re-seeding`);
    } catch (e) {
      console.warn(`[db] could not read ${ENV.dataFile} — re-seeding`, e);
    }
  }
  const fresh: DB = { version: DB_VERSION, ...seed() };
  write(fresh);
  return fresh;
}

function write(d: DB) {
  mkdirSync(dirname(ENV.dataFile), { recursive: true });
  const tmp = `${ENV.dataFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(d));
  renameSync(tmp, ENV.dataFile);
}

let timer: NodeJS.Timeout | null = null;

export const db = {
  data: load(),
  /** debounced atomic write */
  save() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      write(db.data);
    }, 150);
  },
  flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    write(db.data);
  },
};

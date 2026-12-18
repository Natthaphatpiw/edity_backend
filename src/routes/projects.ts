/**
 * Editor projects kept in the account, so one started on the web goes on in the apps (/v1/projects).
 *
 *   GET    /          the account's projects, newest change first
 *   GET    /:id       one with its timeline, and links to the files that are kept. ?have=<version>
 *                     leaves the timeline out when that is the version it is at
 *   PUT    /:id       SaveProjectRequest → SavedProject
 *   DELETE /:id       the project, and the files no other project uses. ?version=<the one this device had>
 *   POST   /files     KeepFileRequest → ProjectFile: records a file that was just uploaded (kind "project")
 *
 * Only the timeline is kept for every project. The user's own footage is kept when they ask for it
 * (`keepFiles`), counts against their plan's storage, and is deleted with the last project that uses it.
 *
 * Two devices: a save says which version it was made from. When the account has a newer one it is
 * refused (409 "conflict") and nothing is merged: that device keeps its own as a copy. A delete says it
 * too, so one that was made without a line cannot take away what another device did since.
 *
 * Two accounts on one device: X-Edity-Account names the account the projects on the device belong to.
 * When somebody else is signed in by now, nothing is read or written (409 "account").
 */
import { Hono } from "hono";
import { sql, tx, type Q } from "../db/sql";
import { requireUser, type Env } from "../lib/auth";
import { blobPath, deleteBlob, statBlob, viewableUrl } from "../lib/blob";
import { bad, HttpError, int, notFound, str, toResponse } from "../lib/http";
import { asked, page } from "../lib/page";
import { planOf, storageUsed } from "../lib/plans";
import { ASPECT_SIZES, type AspectRatio, type MediaAsset, type Project } from "../shared/editor/types";
import type { CloudProject, CloudProjectDetail, CloudProjects, DeletedProject, KeepFileRequest, ProjectFile, SavedProject, SaveProjectRequest } from "../shared/api/types";

const MAX_BYTES = 3_500_000;
const MAX_THUMB = 60_000;
const ID = /^[\w-]{1,80}$/;

type Row = Record<string, unknown>;
const folderOf = (userId: string) => blobPath("projects", userId);

/** every column but the timeline; `p` is the table's alias */
const columns = sql`p.user_id, p.id, p.name, p.aspect_ratio, p.duration, p.thumb, p.version, p.save_id, p.device, p.keep_files, p.created_at, p.updated_at, p.asset_ids,
  (select count(*)::int from project_media m where m.user_id = p.user_id and m.asset_id = any(p.asset_ids)) as files_kept`;

const view = (r: Row): CloudProject => ({
  id: String(r.id),
  name: String(r.name),
  aspectRatio: r.aspect_ratio as AspectRatio,
  duration: Number(r.duration),
  ...(r.thumb ? { thumb: String(r.thumb) } : {}),
  version: Number(r.version),
  device: String(r.device),
  saveId: String(r.save_id),
  keepFiles: !!r.keep_files,
  files: (r.asset_ids as string[]).length,
  filesKept: Number(r.files_kept),
  createdAt: new Date(r.created_at as string).toISOString(),
  updatedAt: new Date(r.updated_at as string).toISOString(),
});

const fileView = (r: Row): ProjectFile => ({
  assetId: String(r.asset_id),
  name: String(r.name),
  contentType: String(r.content_type),
  bytes: Number(r.bytes),
  url: viewableUrl(String(r.url), folderOf(String(r.user_id))),
});

/** the user's own footage; library media and empty template slots are there on every device */
const ownFiles = (p: Project) => [...new Set(p.assets.filter((a) => a.source === "upload").map((a) => a.id))];

/** the timeline as it is kept: addresses, thumbnails and AI uploads belong to the device that made them */
function timelineFrom(v: unknown, id: string): Project {
  const p = v as Project;
  if (!p || typeof p !== "object" || !Array.isArray(p.tracks) || !Array.isArray(p.clips) || !Array.isArray(p.assets)) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
  if (p.id !== id || !Object.hasOwn(ASPECT_SIZES, String(p.aspectRatio))) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
  if (!p.assets.every((a) => a && typeof a === "object" && ID.test(String(a.id)))) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
  const assets = p.assets.map(({ thumbnail: _t, gemini: _g, ...a }): MediaAsset => (a.source === "upload" ? { ...a, url: "" } : a));
  const text = JSON.stringify({ ...p, name: str(p.name, 120), assets });
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new HttpError(413, "โปรเจกต์ใหญ่เกิน 3.5 MB จึงเก็บในบัญชีไม่ได้ แยกเป็นสองโปรเจกต์ก่อน");
  // Postgres keeps no null character and no half of an emoji inside JSON
  return JSON.parse(text, (_k, x) => (typeof x === "string" ? x.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "") : x)) as Project;
}

const lengthOf = (p: Project) => p.clips.reduce((m, c) => Math.max(m, (Number(c?.start) || 0) + (Number(c?.duration) || 0)), 0);

async function missingFiles(q: Q, userId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const have = new Set((await q`select asset_id from project_media where user_id = ${userId} and asset_id in ${q(ids)}`).map((r) => String(r.asset_id)));
  return ids.filter((x) => !have.has(x));
}

/** forgets the files among `ids` that no project with `keepFiles` uses any more; returns their addresses, to delete after the commit */
async function dropFiles(q: Q, userId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await q`
    delete from project_media m where m.user_id = ${userId} and m.asset_id in ${q(ids)}
      and not exists (select 1 from projects p where p.user_id = m.user_id and p.keep_files and m.asset_id = any(p.asset_ids))
    returning m.url`;
  return rows.map((r) => String(r.url));
}
const deleteFiles = async (userId: string, urls: string[]) => {
  for (const url of urls) await deleteBlob(url, folderOf(userId));
};

/** once a day: files whose clip was taken out of every project. A day's grace, because a file arrives before the save that uses it */
export async function sweepProjectFiles(): Promise<number> {
  const rows = await sql`
    delete from project_media m using (
      select user_id, asset_id from project_media x where created_at < now() - interval '1 day'
        and not exists (select 1 from projects p where p.user_id = x.user_id and p.keep_files and x.asset_id = any(p.asset_ids))
      limit 500) old
    where m.user_id = old.user_id and m.asset_id = old.asset_id returning m.user_id, m.url`;
  for (const r of rows) await deleteBlob(String(r.url), folderOf(String(r.user_id)));
  return rows.length;
}

/** the user's own footage that clips in their video library were cut from */
const inClips = async (userId: string) =>
  (await sql`select distinct jsonb_path_query(project_json, '$.assets[*] ? (@.source == "upload").id') #>> '{}' as id from creator_videos where user_id = ${userId} and project_json is not null`).map((r) => String(r.id));

export const projects = new Hono<Env>()
  .use("*", async (c, next) => {
    const meant = c.req.header("x-edity-account");
    const u = c.get("user");
    if (meant && u && meant !== u.id) return c.json({ error: "มีอีกบัญชีเข้าสู่ระบบในเครื่องนี้แล้ว โหลดหน้านี้ใหม่", code: "account" }, 409);
    await next();
  })

  .get("/", async (c) => {
    try {
      const u = requireUser(c);
      const { rows, ...more } = await page(asked(c), {
        name: "projects",
        max: 100,
        select: columns,
        from: sql`projects p`,
        where: sql`p.user_id = ${u.id}`,
        order: [
          { by: sql`p.updated_at`, type: "time", desc: true },
          { by: sql`p.id`, type: "text" },
        ],
      });
      c.header("cache-control", "no-store");
      return c.json({ items: rows.map(view), ...more, max: planOf(u).maxProjects ?? 0 } satisfies CloudProjects);
    } catch (e) {
      return toResponse(e);
    }
  })

  .post("/files", async (c) => {
    try {
      const u = requireUser(c);
      const b = (await c.req.json().catch(() => ({}))) as Partial<KeepFileRequest>;
      const assetId = str(b.assetId, 81);
      if (!ID.test(assetId)) throw bad("ไม่รู้ว่าเป็นไฟล์ไหนของโปรเจกต์");
      const url = str(b.url, 800);
      const meta = await statBlob(url);
      if (!meta?.pathname.startsWith(`${folderOf(u.id)}/`)) throw notFound("ไฟล์ที่อัปโหลด");
      const info = planOf(u);
      const made = await tx(async (q) => {
        // one at a time per account, so two uploads cannot both slip under the limit
        await q`select 1 from users where id = ${u.id} for update`;
        const [has] = await q`select * from project_media where user_id = ${u.id} and asset_id = ${assetId}`;
        if (has) return has;
        if (!/^(video|image|audio)\//.test(meta.contentType)) return null;
        if ((await storageUsed(u.id, q)).usedBytes + meta.size > info.storageBytes || meta.size > info.maxVideoBytes) return null;
        const [row] = await q`
          insert into project_media (user_id, asset_id, url, name, content_type, bytes)
          values (${u.id}, ${assetId}, ${url}, ${str(b.name, 200)}, ${meta.contentType}, ${meta.size}) returning *`;
        return row;
      });
      // refused, or another device was first: this copy is not needed
      if (made?.url !== url) await deleteBlob(url, folderOf(u.id));
      if (!made) {
        if (!/^(video|image|audio)\//.test(meta.contentType)) throw bad("เก็บได้เฉพาะวิดีโอ รูป และเสียง");
        throw new HttpError(413, "พื้นที่เก็บไฟล์ไม่พอสำหรับไฟล์นี้ ลบคลิปหรือโปรเจกต์เก่า หรือเพิ่มพื้นที่ด้วย Pro", "storage");
      }
      return c.json({ file: fileView(made) } satisfies { file: ProjectFile });
    } catch (e) {
      return toResponse(e);
    }
  })

  .get("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const have = int(c.req.query("have"), 0);
      const [r] = await sql`select ${columns}, case when p.version = ${have} then null else p.data end as data from projects p where p.user_id = ${u.id} and p.id = ${c.req.param("id")}`;
      if (!r) throw new HttpError(404, "โปรเจกต์นี้ถูกลบจากบัญชีแล้ว", "deleted");
      const ids = r.asset_ids as string[];
      const files = ids.length ? await sql`select * from project_media where user_id = ${u.id} and asset_id in ${sql(ids)}` : [];
      c.header("cache-control", "no-store");
      return c.json({ project: view(r), ...(r.data ? { data: r.data as Project } : {}), files: files.map(fileView) } satisfies CloudProjectDetail);
    } catch (e) {
      return toResponse(e);
    }
  })

  .put("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const projectId = c.req.param("id");
      if (!ID.test(projectId)) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
      const b = (await c.req.json().catch(() => null)) as Partial<SaveProjectRequest> | null;
      if (!b) throw bad("รูปแบบโปรเจกต์ไม่ถูกต้อง");
      const data = timelineFrom(b.data, projectId);
      const base = int(b.baseVersion, 0);
      const saveId = str(b.saveId, 80);
      const thumb = typeof b.thumb === "string" && b.thumb.length <= MAX_THUMB && /^data:image\/(jpeg|png|webp);base64,[\w+/=]+$/.test(b.thumb) ? b.thumb : undefined;
      const ids = ownFiles(data);
      const one = async (q: Q) => (await q`select ${columns} from projects p where p.user_id = ${u.id} and p.id = ${projectId}`)[0] as Row;
      const done = await tx(async (q) => {
        await q`select 1 from users where id = ${u.id} for update`;
        const cur = (await one(q)) as Row | undefined;
        let gone: string[] = [];
        // the same save once more: its answer got lost on the way
        if (!(cur && saveId && cur.save_id === saveId)) {
          if (!cur && base > 0) throw new HttpError(404, "โปรเจกต์นี้ถูกลบจากบัญชีแล้ว", "deleted");
          if (cur && cur.version !== base) return { conflict: view(cur) };
          const keep = b.keepFiles === undefined ? !!cur?.keep_files : !!b.keepFiles;
          if (!cur) {
            const max = planOf(u).maxProjects ?? 0;
            const [{ n }] = await q`select count(*)::int as n from projects where user_id = ${u.id}`;
            if (n >= max) throw new HttpError(402, `แพ็กเกจนี้เก็บโปรเจกต์ในบัญชีได้ ${max} โปรเจกต์ โปรเจกต์นี้ยังอยู่ในเครื่องนี้ตามเดิม`, "plan");
            await q`
              insert into projects (user_id, id, name, aspect_ratio, duration, thumb, data, asset_ids, save_id, device, keep_files)
              values (${u.id}, ${projectId}, ${data.name}, ${data.aspectRatio}, ${lengthOf(data)}, ${thumb ?? null}, ${q.json(data as never)}, ${ids}, ${saveId}, ${str(b.device, 60)}, ${keep})`;
          } else {
            await q`
              update projects set name = ${data.name}, aspect_ratio = ${data.aspectRatio}, duration = ${lengthOf(data)}, thumb = coalesce(${thumb ?? null}, thumb),
                data = ${q.json(data as never)}, asset_ids = ${ids}, version = version + 1, save_id = ${saveId}, device = ${str(b.device, 60)}, keep_files = ${keep}, updated_at = now()
              where user_id = ${u.id} and id = ${projectId}`;
            if (cur.keep_files && !keep) gone = await dropFiles(q, u.id, [...new Set([...(cur.asset_ids as string[]), ...ids])]);
          }
        }
        const row = await one(q);
        return { gone, saved: { project: view(row), missing: row.keep_files ? await missingFiles(q, u.id, row.asset_ids as string[]) : [] } satisfies SavedProject };
      });
      if (done.conflict) return c.json({ error: "มีรุ่นที่ใหม่กว่าจากอีกเครื่องหนึ่ง", code: "conflict", project: done.conflict }, 409);
      await deleteFiles(u.id, done.gone);
      return c.json(done.saved);
    } catch (e) {
      return toResponse(e);
    }
  })

  /** deleting what is gone already is fine: the other device did it first */
  .delete("/:id", async (c) => {
    try {
      const u = requireUser(c);
      const version = int(c.req.query("version"), -1);
      const done = await tx(async (q) => {
        await q`select 1 from users where id = ${u.id} for update`;
        const [cur] = await q`select ${columns} from projects p where p.user_id = ${u.id} and p.id = ${c.req.param("id")}`;
        if (!cur) return { gone: [] };
        if (cur.version !== version) return { conflict: view(cur) };
        await q`delete from projects where user_id = ${u.id} and id = ${c.req.param("id")}`;
        return { gone: await dropFiles(q, u.id, cur.asset_ids as string[]) };
      });
      if (done.conflict) return c.json({ error: "อีกเครื่องหนึ่งทำงานต่อในโปรเจกต์นี้แล้ว จึงยังไม่ลบ", code: "conflict", project: done.conflict }, 409);
      await deleteFiles(u.id, done.gone);
      return c.json({ ok: true, inClips: await inClips(u.id) } satisfies DeletedProject);
    } catch (e) {
      return toResponse(e);
    }
  });

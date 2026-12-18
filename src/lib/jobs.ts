/** Job posts as a reader gets them: who is hiring, whether it is promoted, and whether this creator already sent an offer. */
import type { Q } from "../db/sql";
import type { JobPost, User } from "../shared/api/types";
import { blobPath, servedUrl } from "./blob";
import { jobView } from "./campaigns";
import { bad } from "./http";
import { JOB_IMAGES_MAX } from "../shared/api/types";

export async function jobCards(q: Q, posts: JobPost[], viewer: User | null | undefined): Promise<JobPost[]> {
  if (!posts.length) return [];
  const employers = await q`select id, user_id, name, logo, kind, verified from employers where user_id in ${q([...new Set(posts.map((j) => j.ownerId))])}`;
  const by = new Map(employers.map((e) => [String(e.user_id), e]));
  const sent = viewer?.creatorId ? await q`select job_id from proposals where creator_id = ${viewer.creatorId} and job_id in ${q(posts.map((j) => j.id))}` : [];
  const applied = new Set(sent.map((p) => String(p.job_id)));
  return posts.map((j) => {
    const e = by.get(j.ownerId);
    return {
      ...jobView(j),
      ...(e
        ? {
            employer: {
              id: String(e.id),
              name: String(e.name),
              // an agency posts under its client's name: its own logo and badge would say something else
              ...(e.logo && !(j.campaignId && j.brandName !== e.name) ? { logo: String(e.logo) } : {}),
              kind: e.kind,
              verified: !!e.verified && !(j.campaignId && j.brandName !== e.name),
            },
          }
        : {}),
      ...(applied.has(j.id) ? { applied: true } : {}),
    } as JobPost;
  });
}

/** the pictures of a post: ones its owner uploaded (kind "image"), in their order */
export function jobImages(v: unknown, userId: string): string[] {
  const links = [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && !!x))];
  if (links.length > JOB_IMAGES_MAX) throw bad(`ใส่รูปได้ไม่เกิน ${JOB_IMAGES_MAX} รูป`);
  return links.map((x) => {
    const served = servedUrl(x.slice(0, 600), blobPath("images", userId));
    if (!served) throw bad("ใช้ได้เฉพาะรูปที่อัปโหลดผ่าน Edity");
    return served;
  });
}

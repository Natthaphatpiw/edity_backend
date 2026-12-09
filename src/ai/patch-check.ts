/**
 * Server-safe checks on a revise result (no editor imports), used by /api/ai/revise
 * to run one repair round when the model's patch doesn't match what it claims to do.
 */
import type { RevisePatch } from "../shared/ai/contracts";

/** problems the revise route asks the model to fix in one repair round */
export function patchProblems(request: string, r: { action: string; reply: string; patches: RevisePatch[] }): string[] {
  if (r.action !== "patch") return [];
  const out: string[] = [];
  r.patches.forEach((pt, i) => {
    if (pt.op !== "update" && pt.op !== "global") return;
    const set = (pt.set ?? []).filter((e) => e && e.field);
    if (!set.length) out.push(`patch #${i + 1} (${pt.op}) ไม่มี set — บอกว่าจะเปลี่ยนฟิลด์ไหนเป็นค่าอะไร`);
    const empty = set.filter((e) => !String(e.value ?? "").trim()).map((e) => e.field);
    if (empty.length) out.push(`patch #${i + 1} มี field ${empty.join(", ")} แต่ value ว่าง`);
  });
  const wantsMove = /ขยับ|ย้าย|ตรงกลาง|กลางจอ|ข้างบน|ด้านบน|ข้างล่าง|ด้านล่าง|ชิดซ้าย|ชิดขวา/.test(request);
  const moves = r.patches.some((pt) => pt.op === "add" || pt.set?.some((e) => e.field === "x" || e.field === "y"));
  if (wantsMove && !moves) out.push(`ผู้ใช้ขอให้ย้ายตำแหน่ง แต่ไม่มี set ไหนเปลี่ยน x/y`);
  return out;
}

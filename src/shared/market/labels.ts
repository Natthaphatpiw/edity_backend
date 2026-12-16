import type { CampaignGoal, OrderAction, OrderStatus } from "../api/types";

/** the small sign in front of a state (components/ui/Marks.tsx draws it) */
type MarkKind = "tick" | "now" | "wait" | "strike";

export const ORDER_STATUS: Record<OrderStatus, { label: string; mark: MarkKind; hint: string }> = {
  awaiting_payment: { label: "รอชำระเงิน", mark: "wait", hint: "ชำระเข้า Safe Pay แล้วครีเอเตอร์จึงเริ่มงาน" },
  in_progress: { label: "กำลังทำงาน", mark: "now", hint: "ครีเอเตอร์กำลังถ่ายและตัด" },
  draft_submitted: { label: "ส่งร่างแล้ว รอตรวจ", mark: "now", hint: "แบรนด์ตรวจร่าง อนุมัติหรือขอแก้" },
  revision_requested: { label: "ขอแก้ร่าง", mark: "now", hint: "ครีเอเตอร์แก้ตามที่ขอแล้วส่งใหม่" },
  draft_approved: { label: "อนุมัติร่างแล้ว รอโพสต์", mark: "now", hint: "ครีเอเตอร์ลงโพสต์จริงแล้วแนบลิงก์" },
  posted: { label: "โพสต์แล้ว รอยืนยัน", mark: "now", hint: "แบรนด์ยืนยันโพสต์ แล้ว Safe Pay ปล่อยเงิน" },
  completed: { label: "เสร็จสิ้น", mark: "tick", hint: "ปล่อยเงินให้ครีเอเตอร์แล้ว" },
  cancelled: { label: "ยกเลิก", mark: "strike", hint: "" },
  disputed: { label: "แจ้งปัญหา", mark: "strike", hint: "ทีม Edity กำลังตรวจสอบ" },
  refunded: { label: "คืนเงินแล้ว", mark: "strike", hint: "" },
};

/** the happy path, drawn as a timeline on the order page */
export const ORDER_PATH: OrderStatus[] = ["awaiting_payment", "in_progress", "draft_submitted", "draft_approved", "posted", "completed"];

export const ACTION_LABEL: Record<OrderAction, string> = {
  pay: "ชำระเงินเข้า Safe Pay",
  submit_draft: "ส่งร่างให้ตรวจ",
  request_revision: "ขอแก้ร่าง",
  approve_draft: "อนุมัติร่าง",
  submit_post: "แนบลิงก์โพสต์",
  confirm_post: "ยืนยันโพสต์และปล่อยเงิน",
  cancel: "ยกเลิกออเดอร์",
  dispute: "แจ้งปัญหา",
  set_tracking: "บันทึกเลขพัสดุ",
  confirm_received: "ยืนยันรับสินค้าแล้ว",
  submit_spark_code: "ส่งรหัส Spark Ads",
  handoff_project: "ส่งไฟล์โปรเจกต์ Edity",
  accept_terms: "ตกลงเงื่อนไขงาน",
};

export const LEVEL_LABEL = { new: "ครีเอเตอร์ใหม่", rising: "กำลังมาแรง", pro: "มือโปร" } as const;

export const CAPTION_MODE: Record<string, string> = {
  "selective-focus": "ขึ้นเฉพาะคำสำคัญ",
  "full-punchy": "ซับทุกประโยค จังหวะเร็ว",
  "full-clean": "ซับเต็ม เรียบ",
  none: "ไม่มีซับ",
};
export const MUSIC_MODE: Record<string, string> = { none: "ไม่ใส่เพลง", "subtle-bed": "เพลงเบา ๆ หลังเสียงพูด", upbeat: "เพลงจังหวะสนุก" };
export const PACING: Record<string, string> = { "jump-tight": "ตัดถี่ ไม่เว้นช่วง", natural: "จังหวะธรรมชาติ", montage: "ตัดแบบมอนทาจ" };

/* ---------------- Creator Hub and employers ---------------- */
export const AVAILABILITY = {
  open: { label: "รับงานอยู่", mark: "tick" as MarkKind },
  limited: { label: "รับได้อีกไม่กี่งาน", mark: "now" as MarkKind },
  closed: { label: "ปิดรับงานชั่วคราว", mark: "strike" as MarkKind },
} as const;

/** fields a creator profile needs before it can be published */
export const PROFILE_FIELD: Record<string, string> = {
  name: "ชื่อที่ใช้ในวงการ",
  bio: "แนะนำตัว (อย่างน้อย 40 ตัวอักษร)",
  categories: "หมวดที่ทำ",
  platforms: "ช่องทางที่ลงงาน",
};

export const SERVICE_STATUS = {
  published: { label: "เปิดขายอยู่", mark: "tick" as MarkKind },
  paused: { label: "ปิดการขายชั่วคราว", mark: "strike" as MarkKind },
  draft: { label: "ฉบับร่าง", mark: "wait" as MarkKind },
} as const;

export const PAY_STATUS = { none: "ไม่มีค่าตอบแทน", waiting: "รอรับเงิน", paid: "ได้รับแล้ว" } as const;
export const PLANNER_KIND = { content: "คลิปของตัวเอง", job: "งานจ้าง", income: "รายรับ" } as const;

/** bytes → "1.2 GB" / "340 MB" */
export function fileSize(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1).replace(/\.0$/, "")} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** the four kinds of work a brand can ask for, in the words a shop owner uses */
export const JOB_GOAL: Record<CampaignGoal, { label: string; sub: string }> = {
  organic: { label: "รีวิวลงช่องครีเอเตอร์", sub: "ครีเอเตอร์ลงคลิปในช่องของตัวเอง" },
  ugc_ads: { label: "คลิปไว้ยิงแอด", sub: "แบรนด์ได้ไฟล์คลิปไปใช้เอง ครีเอเตอร์ไม่ต้องลงโพสต์" },
  affiliate: { label: "ปักตะกร้า แบ่งค่าคอม", sub: "ครีเอเตอร์ได้ค่าคอมจากยอดขาย จะมีค่าจ้างเพิ่มด้วยหรือไม่ก็ได้" },
  barter: { label: "ส่งสินค้าแลกรีวิว", sub: "ให้สินค้าแทนค่าจ้าง" },
};

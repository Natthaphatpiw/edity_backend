# ตั้งค่า Supabase และ Vercel Blob

Backend เก็บข้อมูลทั้งหมดใน Supabase (Postgres) และเก็บไฟล์ (ปกเทมเพลต คลิปร่างที่แนบในออเดอร์) ใน Vercel Blob
ทำตามขั้นตอนนี้ครั้งเดียวต่อหนึ่งสภาพแวดล้อม (dev / production)

## 1. สร้างตารางใน Supabase

1. สร้างโปรเจกต์ใหม่ที่ [supabase.com](https://supabase.com/dashboard) เลือก region **Southeast Asia (Singapore)** ให้ใกล้ผู้ใช้ไทย จดรหัสผ่านฐานข้อมูลไว้
2. เมนูซ้าย **SQL Editor** → **New query** → วางทั้งไฟล์ [`schema.sql`](schema.sql) → **Run**
3. (ไม่บังคับ) เปิด query ใหม่ วางทั้งไฟล์ [`seed.sql`](seed.sql) → **Run** เพื่อใส่ข้อมูลตัวอย่าง ได้แก่ ครีเอเตอร์ 11 คน บริการ เทมเพลต และประกาศงาน ทุกโปรไฟล์ตัวอย่างมี `demo = true` และเว็บแสดงป้าย "ตัวอย่าง"

ทั้งสองไฟล์รันซ้ำได้โดยไม่เสียหาย (`create table if not exists`, `on conflict do nothing`)

> ถ้าตั้ง `DATABASE_URL` แล้ว จะใส่ข้อมูลตัวอย่างจากเครื่องด้วย `npm run db:seed` แทนการวาง `seed.sql` ก็ได้

### อัปเกรดฐานข้อมูลที่มีอยู่แล้ว (ระบบสมาชิก + เครดิต, v0.5)

ฐานข้อมูลที่สร้างไว้ก่อนมีระบบสมาชิกจริง ให้รัน [`migrations/2026-12-10-accounts-and-credits.sql`](migrations/2026-12-10-accounts-and-credits.sql) ใน **SQL Editor** หนึ่งครั้ง **ก่อน** deploy เว็บและ backend รุ่นใหม่ (รันซ้ำได้ ไม่ลบข้อมูลเดิม) จะได้คอลัมน์ใหม่ใน `users` (`status`, `credits`, …), ตารางของ Better Auth (`auth_sessions`, `auth_accounts`, `auth_verifications`, `auth_rate_limits`), `credit_ledger` และฟังก์ชัน `grant_credits`

จัดการผู้ใช้ด้วยมือ (รายละเอียดใน [`../docs/CREDITS.md`](../docs/CREDITS.md)):

```sql
-- ให้ใช้ AI ฟรี ไม่หักเครดิต (กลับเป็นปกติ: 'standard', พักการใช้ AI: 'suspended')
update users set status = 'trial' where email = 'someone@example.com';
-- เติมเครดิต (คืนค่ายอดใหม่ และมีบรรทัดในประวัติของผู้ใช้)
select public.grant_credits('someone@example.com', 300, 'เติมเครดิต 299 บาท');
```

### Creator Hub นายจ้าง และแพ็กเกจ (v0.6)

รัน [`migrations/2026-12-11-creator-hub.sql`](migrations/2026-12-11-creator-hub.sql) ใน **SQL Editor** หนึ่งครั้ง **ก่อน** deploy backend และเว็บรุ่นใหม่ (รันซ้ำได้ ไม่ลบข้อมูลเดิม) ได้คอลัมน์ใหม่ของ `users` (`plan`, `plan_until`, `plan_credits_at`), `creators` (`status`, `avatar`, `tagline`, `styles`, `deal_types`, `rate_from`, `availability`, `audience`, `contact`), `services.status`, คอลัมน์ใหม่ของ `jobs`, `creator_memory.enabled` และตารางใหม่ `employers`, `saved_creators`, `creator_videos`, `planner_items`

โปรไฟล์ครีเอเตอร์ที่มีอยู่แล้วและกรอกครบจะเป็น `published` ต่อไป ที่ยังไม่ครบจะเป็น `draft` (เจ้าของเห็นคนเดียว) จนกว่าจะกรอกครบใน Creator Hub

เปิดแพ็กเกจ Pro ให้ผู้ใช้ด้วยมือ (ยังไม่มีระบบชำระเงิน รายละเอียดใน [`../docs/CREDITS.md`](../docs/CREDITS.md)):

```sql
update users set plan = 'pro', plan_until = now() + interval '30 days' where email = 'someone@example.com';
```

### คลังเสียงและเทมเพลตของ Edity (v0.6)

ตาราง `sounds` (เพลงและเสียงเอฟเฟกต์ในตัวตัดต่อ) อยู่ใน [`migrations/2026-12-10-sounds.sql`](migrations/2026-12-10-sounds.sql) รันซ้ำได้ และสคริปต์ด้านล่างรันให้เองอยู่แล้ว

```bash
# บันทึกรายการเสียงลงตาราง sounds (รายการอยู่ใน data/sounds.json)
# อัปโหลดไฟล์ขึ้น Vercel Blob (ต้องมี BLOB_READ_WRITE_TOKEN ใน .env) ไฟล์ที่ขนาดเท่าเดิมจะไม่อัปโหลดซ้ำ
# BLOB_PREFIX ต้องเป็นของสภาพแวดล้อมเดียวกับ DATABASE_URL: ถ้า .env ชี้ฐานข้อมูล production
# แต่ BLOB_PREFIX เป็นของ dev ให้ระบุค่าของ production ตอนรัน (สคริปต์พิมพ์โฟลเดอร์และฐานข้อมูลให้ดูก่อนเขียน)
BLOB_PREFIX=edity npm run db:sounds -- --files <โฟลเดอร์ที่มีไฟล์เสียง>
# เพิ่มเทมเพลตของ Edity (src/db/templates-kol.ts และ templates-creator.ts) โดยไม่แตะข้อมูลตัวอย่างอื่น
npm run db:templates
```

ทั้งสองคำสั่งรันซ้ำได้: ไฟล์เสียงใช้ชื่อเดิม แถวเดิมถูกอัปเดตแทนการเพิ่มซ้ำ ส่วนเทมเพลตที่มีอยู่แล้วจะไม่ถูกแก้ (ใส่ `--sync` ถ้าต้องการเขียนทับดีไซน์ โดยคงยอดใช้และยอดบันทึกไว้)

### งาน AI ที่ทำต่อได้หลังปิดแอป (2026-12-18)

รัน [`migrations/2026-12-18-ai-job-resume.sql`](migrations/2026-12-18-ai-job-resume.sql) ใน **SQL Editor** หนึ่งครั้ง (รันซ้ำได้ ไม่ลบข้อมูลเดิม) ได้คอลัมน์ `run_id`, `step`, `project_id`, `direct` และดัชนีของตาราง `ai_jobs` ถ้ายังไม่รัน backend ใช้งานได้ตามเดิม แต่แอปจะยังไม่ทำงานต่อให้หลังปิดไป (`GET /v1/ai/status` ตอบ `resume: false`) ผลงาน AI เก็บไว้ 7 วัน

## 2. ต่อ backend เข้ากับฐานข้อมูล

1. ใน Supabase กดปุ่ม **Connect** แถบบน → แท็บ **Connection string** → เลือก **Transaction pooler** (พอร์ต 6543)
2. คัดลอก URI แล้วแทน `[YOUR-PASSWORD]` ด้วยรหัสผ่านฐานข้อมูล
3. ใส่ใน `.env` ของ backend:

   ```
   DATABASE_URL=postgresql://postgres.<project-ref>:<password>@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres
   ```

4. รัน `npm run dev` แล้วเปิด `http://localhost:8787/health` ต้องเห็น `"db": true`

ถ้ารหัสผ่านมีอักขระพิเศษ (`@ : / ? #`) ให้เข้ารหัสแบบ URL ก่อน เช่น `@` เป็น `%40`

## 3. ที่เก็บไฟล์ Vercel Blob

1. ที่ [vercel.com](https://vercel.com) → **Storage** → **Create** → **Blob** ตั้งชื่อ store (เช่น `edity-files`) เลือก access แบบ **Private** (แนะนำ: ร่างคลิปของแบรนด์ไม่หลุดเป็นลิงก์สาธารณะ) หรือ **Public** ก็ใช้ได้ backend ตรวจเองว่า store เป็นแบบไหน
2. เปิด store → แท็บ **.env.local** → คัดลอกค่า `BLOB_READ_WRITE_TOKEN`
3. ใส่ใน `.env` ของ backend (ไม่ใช่ของเว็บ):

   ```
   BLOB_READ_WRITE_TOKEN=vercel_blob_rw_...
   BLOB_PREFIX=edity-dev
   ```

   `BLOB_PREFIX` คือโฟลเดอร์ใน store ใช้ store เดียวกันได้ทั้ง dev และ production โดยตั้งคนละชื่อ

   store แบบ Private เปิดไฟล์ตรง ๆ ไม่ได้ backend จึงเปิดให้ผ่าน `/v1/files/...` แทน (ปกเทมเพลตเปิดได้ทุกคน ไฟล์ในออเดอร์ใช้ลิงก์ที่มีลายเซ็นและหมดอายุ) ลิงก์เหล่านี้ใช้โดเมน production ของ backend บน Vercel ให้เอง ถ้าใช้โดเมนของตัวเองให้ตั้ง `PUBLIC_URL`

เมื่อมี token แล้ว:

- ปกเทมเพลตที่สร้างใหม่ถูกอัปโหลดไป Blob แถวในตาราง `templates` เก็บแค่ URL
- ห้องออเดอร์มีปุ่ม "หรือแนบไฟล์คลิป" ไฟล์วิ่งจากเบราว์เซอร์ตรงไป Blob (ไม่ผ่าน backend) ขนาดไม่เกิน 500 MB

ถ้ายังไม่ใส่ token ระบบยังใช้งานได้: ปกเทมเพลตเก็บแบบ inline ในฐานข้อมูล (เหมาะกับเครื่อง dev เท่านั้น) และปุ่มแนบไฟล์จะถูกซ่อน

## ความปลอดภัย

- Backend ต่อฐานข้อมูลด้วย role `postgres` ผ่าน `DATABASE_URL` ทุกตารางเปิด Row Level Security ไว้โดยไม่มี policy คีย์ `anon` และ `authenticated` ของ Supabase จึงอ่านเขียนตารางเหล่านี้ไม่ได้เลย
- ห้ามใส่ `DATABASE_URL` หรือ `BLOB_READ_WRITE_TOKEN` ในเว็บ (`NEXT_PUBLIC_*`) และห้าม commit `.env`
- ตอน deploy backend ให้ตั้งตัวแปรชุดเดียวกันใน host (Railway, Fly, Render ฯลฯ)

## คำสั่งที่เกี่ยวข้อง

| คำสั่ง | ทำอะไร |
| --- | --- |
| `npm run db:seed` | ใส่ข้อมูลตัวอย่างผ่าน `DATABASE_URL` แถวที่มีอยู่แล้วไม่ถูกแตะ |
| `npm run db:seed:sql` | สร้าง `supabase/seed.sql` ใหม่จาก `src/db/seed.ts` |
| `npm run db:reset` | **ลบข้อมูลทุกตารางของ Edity** แล้วใส่ข้อมูลตัวอย่างใหม่ ใช้กับฐานข้อมูล dev เท่านั้น |

## แก้ schema ภายหลัง

`schema.sql` สร้างตารางที่ยังไม่มีเท่านั้น ไม่แก้คอลัมน์ของตารางที่มีอยู่แล้ว
เมื่อต้องเปลี่ยนโครงสร้าง ให้เขียนไฟล์ใหม่ใน `supabase/migrations/` (เช่น `002_add_avatar.sql`) ที่มีเฉพาะคำสั่ง `alter table …` แล้วรันใน SQL Editor ตามลำดับ

### รายงานและบล็อก

รัน [2026-12-18-report-block.sql](migrations/2026-12-18-report-block.sql) ใน **SQL Editor** หนึ่งครั้ง **ก่อน** deploy backend รุ่นที่มี `/v1/safety` (รันซ้ำได้ ไม่ลบข้อมูลเดิม) ได้ตาราง `blocks` และ `reports` ถ้า deploy ก่อนรัน รายการบริการ ครีเอเตอร์ งาน และออเดอร์ของคนที่เข้าสู่ระบบจะเปิดไม่ได้ ตรวจผลด้วย [verify-report-block.sql](checks/verify-report-block.sql) ต้องได้ `true` ทั้งสองแถว

### เอาเนื้อหาที่ถูกรายงานลง

รันต่อจากไฟล์ข้างบน: [2026-12-18-report-takedown.sql](migrations/2026-12-18-report-takedown.sql) หนึ่งครั้ง **ก่อน** deploy backend รุ่นที่มี `/v1/admin/reports/:id/takedown` (รันซ้ำได้ ไม่แก้แถวเดิม) เพิ่มคอลัมน์ `removed_at` ใน `services`, `jobs` และ `reviews` ถ้า deploy ก่อนรัน หน้าบริการ ครีเอเตอร์ และงานจะเปิดไม่ได้ทุกคน ตรวจผลด้วย [verify-report-takedown.sql](checks/verify-report-takedown.sql) ต้องได้ `true` ทั้งสามแถว

### การแจ้งเตือนมือถือ

ในฐาน QA ที่มี schema ถึง Creator OS แล้ว รัน [2026-12-16-mobile-push.sql](migrations/2026-12-16-mobile-push.sql) ใน SQL Editor แล้วรัน [verify-mobile-push.sql](checks/verify-mobile-push.sql) แยกอีกครั้ง ต้องได้ `true` ทั้งเจ็ดแถว ฐานใหม่ใช้ `schema.sql` ก่อน migration นี้ ฐานเดิมที่มีข้อมูลไม่ต้องใส่ seed เพิ่ม เก็บคีย์ไว้ฝั่ง server และเปิดส่งเมื่อเตรียมผู้ให้บริการตาม [Mobile API 7.1](../docs/MOBILE_API.md#71-push) แล้วเท่านั้น

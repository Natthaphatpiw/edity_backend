import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { sql, tx } from "../db/sql";
import { bad, HttpError, unauthorized } from "./http";
import { alerts, deliver, environment, ready, type Push, type Result } from "./push-provider";

const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const key = () => Buffer.from(process.env.PUSH_TOKEN_KEY ?? "", "base64");
function seal(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const result = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), result]).toString("base64");
}
function open(value: string) {
  const buf = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12,28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString();
}
export async function pushReady(platform: string) {
  if (!ready(platform)) return false;
  const [row] = await sql`select to_regclass('public.push_devices') is not null and to_regclass('public.push_outbox') is not null as ok`;
  return !!row.ok;
}
function installationId(value: unknown) {
  if (typeof value !== "string" || !/^[\w-]{32,128}$/.test(value)) throw bad("รหัสอุปกรณ์ไม่ถูกต้อง");
  return digest(value);
}
// A phone can lose connectivity while signing out. Its next launch can
// invalidate only the old delivery ID with the installation's random secret.
// No session, token, user data, or indication of the row's existence is returned.
export async function retire(body: Record<string, unknown>) {
  const install = installationId(body?.installation);
  if (typeof body.device !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.device))
    throw bad("รหัสการลงทะเบียนไม่ถูกต้อง");
  await sql`delete from push_devices where id=${body.device}::uuid and installation_hash=${install}`;
  return {ok:true};
}
export async function unregister(user: string, bearer: string, body: Record<string, unknown>) {
  const installation = installationId(body?.installation);
  await sql`delete from push_devices where user_id=${user} and installation_hash=${installation}
    and session_id in (select id from auth_sessions where token=${bearer} and user_id=${user})`;
  return {ok:true};
}
export async function register(user: string, bearer: string, body: Record<string, unknown>) {
  const install = installationId(body?.installation);
  const {platform, topics} = body;
  const token = platform === "android" ? body.fid : body.token;
  if ((platform !== "ios" && platform !== "android") || typeof token !== "string"
    || !(platform === "ios" ? /^(?:[0-9a-f]{2}){16,128}$/ : /^[\x21-\x7e]{1,4096}$/).test(token)) throw bad("ข้อมูลอุปกรณ์ไม่ถูกต้อง");
  if (!Array.isArray(topics) || topics.length > 6 || !topics.length || topics.some(v => typeof v !== "string" || !Object.hasOwn(alerts,v))) throw bad("เลือกประเภทการแจ้งเตือนอีกครั้ง");
  if (!await pushReady(platform)) throw new HttpError(503,"Push disabled");
  const hash = digest(token);
  return tx(async q => {
    const [s] = await q`select id from auth_sessions where token=${bearer} and user_id=${user} and expires_at>now() for share`;
    if (!s) throw unauthorized();
    await q`select pg_advisory_xact_lock(hashtextextended(${install},0))`;
    await q`select pg_advisory_xact_lock(hashtextextended(${hash},1))`;
    // Changing accounts creates a new delivery identity and cascades any unsent events.
    await q`delete from push_devices where (token_hash=${hash} or installation_hash=${install})
      and (installation_hash<>${install} or user_id<>${user} or session_id<>${s.id} or environment<>${environment()})`;
    const [row] = await q`insert into push_devices(installation_hash,token_hash,token_ciphertext,user_id,session_id,platform,environment,topics)
      values (${install},${hash},${seal(token)},${user},${s.id},${platform},${environment()},${q.array([...new Set(topics)] as string[])}::text[])
      on conflict(installation_hash) do update set token_hash=excluded.token_hash,token_ciphertext=excluded.token_ciphertext,
        topics=excluded.topics,platform=excluded.platform,refreshed_at=now() returning id,topics`;
    await q`update push_outbox set outcome='skipped' where device_id=${row.id} and outcome is null and not (topic=any(${q.array(row.topics)}::text[]))`;
    return {device:row.id, topics:row.topics};
  });
}

export async function drain(send: (p: Push)=>Promise<Result> = deliver) {
  const counts = {accepted:0, invalid:0, retry:0, failed:0, skipped:0};
  await sql`delete from push_devices d where refreshed_at<now()-interval '60 days'
    or not exists(select from auth_sessions s where s.id=d.session_id and s.user_id=d.user_id and expires_at>now())`;
  await sql`delete from push_outbox where created_at<now()-interval '7 days'`;
  await sql`update push_outbox set outcome='failed' where outcome is null and (created_at<now()-interval '1 day' or attempts>=5 and due_at<=now())`;
  const jobs = await sql`update push_outbox o set lease=gen_random_uuid(),due_at=now()+interval '2 minutes',attempts=attempts+1
    where o.id in (select q.id from push_outbox q join push_devices d on d.id=q.device_id
      where q.outcome is null and q.due_at<=now() and d.environment=${environment()}
        and ((d.platform='ios' and ${ready("ios")}) or (d.platform='android' and ${ready("android")}))
      order by q.due_at limit 20 for update of q skip locked) returning o.id,o.lease,o.attempts`;
  async function run(job: typeof jobs[number]) {
    const [r] = await sql`select o.topic,o.path,d.token_ciphertext,d.token_hash,d.environment,d.id,d.platform from push_outbox o
      join push_devices d on d.id=o.device_id join auth_sessions s on s.id=d.session_id and s.user_id=d.user_id
      where o.id=${job.id} and o.lease=${job.lease} and o.outcome is null and o.topic=any(d.topics) and s.expires_at>now()`;
    let result: Result | "skipped" = "skipped";
    if (r) {
      try { result = await send({id:job.id,device:r.id,platform:r.platform,environment:r.environment,token:open(r.token_ciphertext),topic:r.topic,path:r.path}); }
      catch { result = "retry"; }
    }
    if (result === "retry" && job.attempts>=5) result="failed";
    counts[result]++;
    if (result === "invalid") {
      // A token might have rotated during the provider call.
      await sql`delete from push_devices where id=${r.id} and token_hash=${r.token_hash}`;
      return;
    }
    await sql`update push_outbox set outcome=${result === "retry" ? null : result},lease=null,
        due_at=now()+make_interval(secs => ${60 * 2**(job.attempts-1) + Math.random()*10})
        where id=${job.id} and lease=${job.lease} and outcome is null`;
  }
  for (let i=0;i<jobs.length;i+=5) await Promise.all(jobs.slice(i,i+5).map(run));
  return counts;
}

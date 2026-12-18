/**
 * A stand-in for Gemini on this machine. It answers every stage with a valid, dull result, so the queue
 * and the apps can be tried from end to end without a key and without spending anything.
 *
 *   node scripts/fake-ai.mjs                     (FAKE_AI_PORT, default 8795)
 *   GEMINI_BASE_URL=http://localhost:8795 GEMINI_API_KEY=local-simulated npm run dev
 *
 * The API accepts GEMINI_BASE_URL only for an address on this machine (src/ai/provider-url.ts).
 *
 * Pictures come back as plain two-coloured squares, each in another colour ("image"); the words an art
 * director or a translator would write are the question itself ("words").
 *
 *   GET  /_calls                                 how often each stage was asked for
 *   POST /_control {"delay":{"plan":20000},"fail":{"review":true}}
 *        delay: milliseconds before a stage answers ("*" = every stage); fail: refuse a stage until set to false
 *   POST /_control {"reset":true}                forget the counts, delays and failures
 */
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";

/** the smallest value a schema allows */
function blank(schema) {
  if (schema.enum) return schema.enum[0];
  if (schema.type === "object") return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((k) => [k, blank(schema.properties[k])]));
  if (schema.type === "array") return [];
  if (schema.type === "number" || schema.type === "integer") return 0;
  return schema.type === "boolean" ? false : "";
}

/** which stage asks: each has its own answer schema */
function stageOf(schema, text) {
  const has = (k) => !!schema?.properties?.[k];
  if (has("refinedPrompt")) return "refine";
  if (has("transcript")) return "analyze";
  if (has("needs")) return "assess";
  if (has("questions")) return "clarify";
  if (has("summaryForPlanner")) return "synthesize";
  if (has("segments") && has("ops")) return text.includes("EditScript ฉบับร่าง:") ? "review" : "plan";
  if (has("patches")) return "revise";
  if (has("pictures")) return "pictures";
  if (has("bestStart")) return "overlays";
  if (has("textRoles")) return "style";
  if (has("picks")) return "hooks";
  if (has("creatorsWanted")) return "jobText";
  if (has("recommendedBudgetMin")) return "brief";
  return has("slots") ? "template" : "other";
}

const textOf = (input) => (typeof input === "string" ? input : (input ?? []).flatMap((s) => s.content ?? []).map((c) => c.text ?? "").join("\n"));
/** the JSON that follows `label` in a prompt */
function jsonAfter(text, label) {
  const at = text.lastIndexOf(label);
  if (at < 0) return null;
  const rest = text.slice(at + label.length).trimStart();
  for (let end = rest.length; end > 0; end = rest.lastIndexOf("\n", end - 1)) {
    try {
      return JSON.parse(rest.slice(0, end));
    } catch {
      /* the block ends on an earlier line */
    }
  }
  return null;
}

/** a PNG of one colour with a lighter disc, different for every `n` */
function drawn(n, side = 512) {
  const base = [[79, 140, 255], [255, 122, 89], [52, 168, 120], [176, 110, 220], [235, 170, 40]][n % 5];
  const rows = Buffer.alloc(side * (side * 3 + 1));
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const disc = (x - side / 2) ** 2 + (y - side / 2) ** 2 < (side / 4) ** 2;
      for (let c = 0; c < 3; c++) rows[y * (side * 3 + 1) + 1 + x * 3 + c] = disc ? Math.min(255, base[c] + 70) : base[c];
    }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

const LINES = ["สวัสดีค่ะ วันนี้มีของดีมาเล่า", "ตัวนี้ใช้มาสองอาทิตย์แล้ว", "เนื้อบางเบา ซึมไวมาก", "ใครสนใจดูรายละเอียดได้เลย"];

const answers = {
  refine: (v) => ({ ...v, refinedPrompt: "ตัดช่วงเงียบและคำพูดผิดออก ใส่ข้อความช่วงสำคัญ", audience: "คนทั่วไป", tone: "เป็นกันเอง", captions: { ...v.captions, enabled: true }, audio: { ...v.audio, music: "none" } }),
  analyze: (v, text) => {
    const [, from, to] = /ช่วงที่ต้องวิเคราะห์: ([\d.]+)s – ([\d.]+)s/.exec(text) ?? [0, 0, 10];
    const start = Number(from);
    const long = Number(to) - start;
    const n = Math.max(1, Math.min(LINES.length, Math.floor(long / 2)));
    const at = (i) => Math.round((start + (long * i) / n) * 100) / 100;
    return {
      ...v,
      summary: "เล่าถึงสินค้าตัวหนึ่งให้กล้องฟัง",
      transcript: LINES.slice(0, n).map((t, i) => ({ start: at(i), end: Math.max(at(i) + 0.4, at(i + 1) - 0.3), text: t })),
      scenes: [{ start, end: Number(to), description: "คนพูดกับกล้อง", shot: "talking-head", productVisible: true, faceRegion: "top", keepLeft: 200, keepRight: 800 }],
    };
  },
  assess: (v) => ({ ...v, videoInsightSummary: "คลิปเล่าเรื่องสินค้า", needs: [{ topic: "captions", reason: "ยังไม่รู้แบบข้อความ", plannerQuestionGoal: "เลือกแบบข้อความ", suggestedInputType: "choice", suggestedDefault: "เน้นคำสำคัญ" }] }),
  clarify: () => ({
    intro: "เลือกอีกนิดก่อนเริ่มตัด",
    questions: [
      { id: "q_captions", topic: "captions", question: "อยากได้ข้อความแบบไหน", hint: "มีผลกับตัวหนังสือในคลิป", inputType: "choice", options: [
        { id: "focus", label: "เน้นคำสำคัญ", desc: "ขึ้นเฉพาะช่วงสำคัญ", recommended: true },
        { id: "full", label: "ซับทั้งคลิป", desc: "ขึ้นทุกประโยค", recommended: false },
      ] },
    ],
  }),
  synthesize: (v) => ({ ...v, summaryForUser: "เน้นคำสำคัญ ตัดช่วงเงียบพอดี", summaryForPlanner: "เน้นคำสำคัญ", sfxIntensityPct: 0, pacingTightnessPct: 45 }),
  plan: (v, text) => {
    const seen = jsonAfter(text, "บันทึกวิดีโอ (VideoUnderstanding):");
    const clips = (Array.isArray(seen) ? seen : []).filter((a) => a?.assetId);
    const segments = clips.flatMap((a) => {
      const said = a.transcript ?? [];
      const end = Number(a.duration) || said.at(-1)?.end || 10;
      return [{ assetId: a.assetId, from: 0, to: Math.round(end * 100) / 100, speed: 1, transition: "none", why: "เก็บไว้ทั้งช่วง" }];
    });
    const first = segments[0];
    return {
      ...v,
      version: 1,
      summary: "เก็บทุกประโยคไว้ และขึ้นชื่อเรื่องช่วงต้น",
      aspectRatio: "9:16",
      filterPreset: "none",
      sourceVolume: 1,
      segments,
      ops: first ? [{ tool: "text", why: "ชื่อเรื่อง", timeRef: "source", assetId: first.assetId, start: 0.2, end: Math.min(2.5, first.to), text: "ของดีที่อยากบอกต่อ", position: "upper" }] : [],
    };
  },
  review: (v, text) => jsonAfter(text, "EditScript ฉบับร่าง:") ?? v,
  revise: () => ({ action: "patch", reply: "ปรับตัวหนังสือให้ใหญ่ขึ้นแล้ว", patches: [{ op: "update", why: "ตัวใหญ่ขึ้น", targetRole: "all-text", set: [{ field: "sizeMul", value: "1.2" }] }] }),
  pictures: (v, text) => ({ pictures: [...text.matchAll(/ภาพที่ (\d+)|รูปที่ (\d+)/g)].map((m) => Number(m[1] ?? m[2])).filter((n, i, a) => a.indexOf(n) === i).map((index) => ({ index, description: "ภาพสินค้า", shows: "สินค้าหนึ่งชิ้น", text: "", kind: "product", readsSmall: true, focusX: 50, focusY: 50 })) }),
  overlays: (v) => ({ ...v, description: "คลิปเสริม", shows: "ภาพสินค้าใกล้ ๆ", bestStart: 0, bestEnd: 3 }),
  style: (v) => v,
  hooks: (v, text) => {
    let lines = [];
    try {
      lines = JSON.parse(text).lines ?? [];
    } catch {
      /* no lines: words over the clip's own opening */
    }
    return { picks: ["ผลลัพธ์", "ปัญหา", "คำถาม"].map((label, i) => ({ label, reason: "ประโยคนี้บอกเรื่องได้ทันที", from: lines[i]?.from ?? 0, to: lines[i]?.to ?? 0, headline: (lines[i]?.text ?? "ของดีที่อยากบอกต่อ").slice(0, 32) })) };
  },
  jobText: (v, text) => {
    const post = jsonAfter(`\n${text}`, "\n")?.post ?? "";
    const baht = /(\d[\d,]*)\s*บาท/.exec(post);
    const people = /(\d+)\s*คน/.exec(post);
    return {
      ...v,
      title: post.split("\n")[0].slice(0, 80),
      body: post,
      category: "beauty",
      platforms: /tiktok/i.test(post) ? ["tiktok"] : [],
      deliverables: /คลิป/.test(post) ? ["คลิปรีวิว 1 คลิป"] : [],
      budgetMin: baht ? Number(baht[1].replaceAll(",", "")) : 0,
      budgetMax: baht ? Number(baht[1].replaceAll(",", "")) : 0,
      creatorsWanted: people ? Number(people[1]) : 0,
      dealType: baht ? "paid" : "",
      sendsProduct: /ส่งสินค้า/.test(post) ? "yes" : "unknown",
    };
  },
  brief: (v, text) => {
    const name = jsonAfter(`\n${text}`, "\n")?.productName ?? "สินค้า";
    return {
      ...v,
      title: `หาครีเอเตอร์รีวิว${name}`,
      body: `กำลังหาครีเอเตอร์รีวิว${name}\n\nถ่ายใช้จริงให้เห็นสินค้าชัด ๆ เล่าเหมือนบอกเพื่อน\nส่งสินค้าให้ลองก่อนถ่าย`,
      deliverables: ["คลิปแนวตั้ง 1 คลิป"],
      recommendedBudgetMin: 1200,
      recommendedBudgetMax: 2500,
      complianceWarnings: ["อย่าบอกว่าเห็นผลทันที"],
      hookSuggestions: ["ใช้มา 7 วันแล้วเป็นแบบนี้"],
      agreementText: "ไม่พูดเปรียบเทียบกับยี่ห้ออื่น",
    };
  },
  /** a tool no test reads yet: the right shape with nothing in it */
  other: (v) => v,
  template: (v, _text, schema) => ({
    ...v,
    title: "รีวิวของใหม่ 3 ช่วง",
    description: "เหมาะกับคลิปรีวิวสินค้าสั้น ๆ",
    slots: ["เปิดด้วยของ", "ใช้จริงให้ดู", "ชวนกดตะกร้า"].map((label) => ({ ...blank(schema.properties.slots.items), label, hint: "ถือใกล้กล้อง", duration: 4 })),
  }),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function startFakeAI(port, o = {}) {
  const base = `http://localhost:${port}`;
  const state = { calls: {}, delay: { "*": o.delay ?? 1500 }, fail: {} };
  const files = new Map();
  const uploads = new Map();
  const server = createServer(async (req, res) => {
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const parts = [];
    for await (const b of req) parts.push(b);
    const raw = Buffer.concat(parts);
    const url = new URL(req.url, base);
    const body = () => JSON.parse(raw.toString() || "{}");

    if (url.pathname === "/_calls") return json(200, state.calls);
    if (url.pathname === "/_control") {
      const b = body();
      if (b.reset) Object.assign(state, { calls: {}, delay: { "*": o.delay ?? 1500 }, fail: {} });
      Object.assign(state.delay, b.delay);
      Object.assign(state.fail, b.fail);
      return json(200, state);
    }
    if (url.pathname.startsWith("/upload/")) {
      const id = url.searchParams.get("upload_id");
      if (!id) {
        const key = randomBytes(8).toString("hex");
        const type = req.headers["x-goog-upload-header-content-type"];
        uploads.set(key, String(type || "video/mp4"));
        return json(200, {}, { "x-goog-upload-url": `${base}${url.pathname}?upload_id=${key}`, "x-goog-upload-status": "active" });
      }
      if (!String(req.headers["x-goog-upload-command"]).includes("finalize")) return json(200, {}, { "x-goog-upload-status": "active" });
      const name = `files/${id}`;
      const file = { name, uri: `${base}/v1beta/${name}`, mimeType: uploads.get(id) ?? "video/mp4", state: "ACTIVE" };
      files.set(name, file);
      state.calls.upload = (state.calls.upload ?? 0) + 1;
      return json(200, { file }, { "x-goog-upload-status": "final" });
    }
    const file = /\/(files\/[\w-]+)$/.exec(url.pathname);
    if (file) return files.has(file[1]) ? json(200, files.get(file[1])) : json(404, { error: { code: 404, message: "not found" } });

    if (/:generateContent$/.test(url.pathname) && req.method === "POST") {
      const b = body();
      const stage = b.generationConfig?.responseModalities?.includes("IMAGE") ? "image" : "words";
      state.calls[stage] = (state.calls[stage] ?? 0) + 1;
      console.log(`[fake-ai] ${stage} (${state.calls[stage]})`);
      await sleep(stage === "words" ? 0 : (state.delay[stage] ?? state.delay["*"]));
      if (state.fail[stage]) return json(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "simulated failure" } });
      const asked = b.contents?.[0]?.parts?.map((p) => p.text ?? "").join("").split("\n").at(-1) ?? "";
      const part = stage === "image" ? { inlineData: { mimeType: "image/png", data: drawn(state.calls.image - 1).toString("base64") } } : { text: asked };
      return json(200, { candidates: [{ finishReason: "STOP", content: { parts: [part] } }], usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 1_200 } });
    }
    if (/\/interactions$/.test(url.pathname) && req.method === "POST") {
      const b = body();
      const schema = (Array.isArray(b.response_format) ? b.response_format[0] : b.response_format)?.schema ?? {};
      const text = textOf(b.input);
      const stage = stageOf(schema, text);
      state.calls[stage] = (state.calls[stage] ?? 0) + 1;
      console.log(`[fake-ai] ${stage} (${state.calls[stage]})`);
      await sleep(state.delay[stage] ?? state.delay["*"]);
      // 400: the API tries its other models, then gives up without waiting
      if (state.fail[stage]) return json(400, { error: { code: 400, message: "simulated failure" } });
      const answer = answers[stage](blank(schema), text, schema);
      return json(200, {
        id: `int_${randomBytes(6).toString("hex")}`,
        object: "interaction",
        model: b.model,
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify(answer) }] }],
        usage: { total_input_tokens: 20_000, total_cached_tokens: 0, total_output_tokens: 3_000, total_thought_tokens: 1_000, total_tool_use_tokens: 0 },
      });
    }
    json(404, { error: { code: 404, message: `nothing at ${url.pathname}` } });
  });
  server.listen(port);
  return { state, close: () => server.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.FAKE_AI_PORT ?? 8795);
  startFakeAI(port, { delay: Number(process.env.FAKE_AI_DELAY_MS ?? 1500) });
  console.log(`simulated Gemini on http://localhost:${port}`);
}

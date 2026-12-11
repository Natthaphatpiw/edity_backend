/**
 * Measures where the speech really is in a voice recording, for the eval's ground truth.
 *
 *   npx tsx scripts/eval/speech-truth.ts <voice.wav> <script.txt> <out.truth.json>
 *
 * The script is the text given to macOS `say`, with `[[slnc N]]` between phrases. The WAV must be
 * 16-bit PCM. Output: every silence of 0.25 s or more (what the browser's signal pass would
 * measure), and each phrase with its real start and end.
 */
import { readFileSync, writeFileSync } from "node:fs";

const [wavPath, scriptPath, outPath] = process.argv.slice(2);
if (!wavPath || !scriptPath || !outPath) {
  console.error("usage: speech-truth.ts <voice.wav> <script.txt> <out.truth.json>");
  process.exit(2);
}

const wav = readFileSync(wavPath);
let pos = 12,
  rate = 22050,
  channels = 1,
  data: Buffer | null = null;
while (pos + 8 <= wav.length) {
  const id = wav.toString("latin1", pos, pos + 4);
  const len = wav.readUInt32LE(pos + 4);
  if (id === "fmt ") {
    channels = wav.readUInt16LE(pos + 10);
    rate = wav.readUInt32LE(pos + 12);
  } else if (id === "data") data = wav.subarray(pos + 8, Math.min(wav.length, pos + 8 + len));
  pos += 8 + len + (len % 2);
}
if (!data) throw new Error("no data chunk");

const WIN = 0.02;
const per = Math.round(rate * WIN) * channels;
const db: number[] = [];
for (let i = 0; i + per * 2 <= data.length; i += per * 2) {
  let sum = 0;
  for (let j = 0; j < per; j++) {
    const v = data.readInt16LE(i + j * 2) / 32768;
    sum += v * v;
  }
  db.push(10 * Math.log10(sum / per + 1e-12));
}
const total = db.length * WIN;
const THRESHOLD = -45;
const quiet: { start: number; end: number }[] = [];
for (let i = 0; i < db.length; ) {
  if (db[i] >= THRESHOLD) {
    i++;
    continue;
  }
  let j = i;
  while (j < db.length && db[j] < THRESHOLD) j++;
  quiet.push({ start: +(i * WIN).toFixed(3), end: +(j * WIN).toFixed(3) });
  i = j;
}
/** what the browser's signal pass reports: pauses of a quarter second or more */
const silences = quiet.filter((q) => q.end - q.start >= 0.25);

const phrases = readFileSync(scriptPath, "utf8")
  .split(/\[\[slnc \d+\]\]/)
  .map((s) => s.replace(/\s+/g, " ").trim())
  .filter(Boolean);
const wanted = [...readFileSync(scriptPath, "utf8").matchAll(/\[\[slnc (\d+)\]\]/g)].map((m) => Number(m[1]) / 1000);

// the pauses written into the script are the longest ones: take that many, in time order
const inner = quiet.filter((q) => q.start > 0.05 && q.end < total - 0.05);
const breaks = [...inner].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, phrases.length - 1).sort((a, b) => a.start - b.start);
if (breaks.length !== phrases.length - 1) throw new Error(`found ${breaks.length} pauses for ${phrases.length} phrases`);
const lead = quiet[0]?.start < 0.05 ? quiet[0].end : 0;
const tail = quiet.at(-1)!.end > total - 0.05 ? quiet.at(-1)!.start : total;
const speech = phrases.map((text, i) => ({
  start: +(i === 0 ? lead : breaks[i - 1].end).toFixed(2),
  end: +(i === phrases.length - 1 ? tail : breaks[i].start).toFixed(2),
  text,
  filler: /^(เอ่อ|อ่า|อืม)$/.test(text),
}));
writeFileSync(outPath, JSON.stringify({ duration: +total.toFixed(2), silences, speech }, null, 1));
console.log(`${speech.length} phrases, ${silences.length} silences in ${total.toFixed(1)} s`);
for (const [i, s] of speech.entries()) console.log(`${s.start.toFixed(2)}-${s.end.toFixed(2)}  ${s.filler ? "(filler) " : ""}${s.text}${i < breaks.length ? `   [pause ${(breaks[i].end - breaks[i].start).toFixed(2)} s, written ${wanted[i]}]` : ""}`);

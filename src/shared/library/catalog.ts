import durations from "./durations.json";
import sfxCatalogData from "./sfx-catalog.json";

export interface SfxMetadata {
  id: string;
  label: string;
  url: string;
  duration: number;
  category: "text_pop" | "highlight" | "product_reveal" | "beauty" | "transition" | "impact" | "comedy" | "ui";
  energy: "soft" | "medium" | "punchy";
  mood: string[];
  description: string;
  whenToUse: string[];
  avoidWhen: string[];
  recommendedVolume: number;
  tags: string[];
  source: string;
  /** Ready for vector DB embedding when scaling beyond the POC JSON catalog */
  searchText: string;
}

export interface LibraryItem {
  id: string;
  kind: "sfx" | "music";
  label: string;
  url: string;
  duration: number;
  /** what it sounds like + when an editor would use it — the AI planner reads this */
  use: string;
  tags: string[];
  /** SFX metadata (rich vector-ready fields) */
  meta?: SfxMetadata;
  /** music only */
  bpm?: number;
  energy?: "low" | "mid" | "high";
}

export const SFX_CATALOG_JSON: SfxMetadata[] = sfxCatalogData.sfx as SfxMetadata[];

export const SFX_LIBRARY: LibraryItem[] = SFX_CATALOG_JSON.map((m) => ({
  id: m.id,
  kind: "sfx",
  label: m.label,
  url: m.url,
  duration: m.duration,
  use: `${m.description} · ใช้ตอน: ${m.whenToUse.join(" / ")}`,
  tags: m.tags,
  meta: m,
}));

/** Backward-compatible & hallucination-safe aliases so SFX ops always resolve to real Pixabay audio. */
const SFX_ALIASES: Record<string, string> = {
  pop: "pop-clean",
  "pop-bubble": "pop-cute-2",
  bubble: "pop-cute-2",
  ding: "ding-crisp",
  sparkle: "tiktok-sparkle-chime",
  chime: "tiktok-sparkle-chime",
  boom: "tiktok-boom-bling",
  "tiktok-boom-sparkle": "tiktok-boom-bling",
  click: "click-ui",
  cash: "bell-clear",
  "cash-register": "bell-clear",
  shutter: "camera-flash",
  whoosh: "whoosh-snap",
  swoosh: "swoosh-smooth",
  "swoosh-up": "swoosh-smooth",
  riser: "zoom-whoosh",
  buzz: "shock-sting",
  scratch: "glitch-digital",
  "vinyl-scratch": "glitch-digital",
  "boing-funny": "point-bloop",
  "comic-bonk": "punch-hit",
  "bruh-fail": "bass-drop",
  tung: "punch-hit",
  heartbeat: "bass-drop",
};

const music = (
  id: keyof typeof durations.music,
  label: string,
  bpm: number,
  energy: "low" | "mid" | "high",
  use: string,
  tags: string[],
): LibraryItem => ({ id, kind: "music", label, url: `/library/music/${id}.wav`, duration: durations.music[id], bpm, energy, use, tags });

export const MUSIC_LIBRARY: LibraryItem[] = [
  music("upbeat-pop", "อัปบีต ป๊อปสดใส", 120, "high", "สดใส เร็ว วัยรุ่น รีวิวสนุก ขายของ แฟชั่น", ["teen", "fun", "sale", "fast"]),
  music("hype-trap", "แทร็ปมันส์", 140, "high", "มันส์ ดุดัน แกดเจ็ต สตรีท ทรานสิชันเยอะ", ["hype", "tech", "street"]),
  music("chill-lofi", "ชิลโลไฟ", 85, "mid", "ชิล อบอุ่น รีวิวจริงใจ vlog ชีวิตประจำวัน คาเฟ่", ["chill", "vlog", "honest", "cafe"]),
  music("luxury-ambient", "หรูหรา นุ่มลึก", 70, "low", "หรู นุ่ม ช้า น้ำหอม แบรนด์พรีเมียม สกินแคร์ระดับบน", ["luxury", "perfume", "premium", "calm"]),
];

export const LIBRARY: LibraryItem[] = [...SFX_LIBRARY, ...MUSIC_LIBRARY];

export function resolveSfxId(id: string): string {
  return SFX_ALIASES[id] ?? id;
}

export function findLibraryItem(id: string): LibraryItem | undefined {
  const direct = LIBRARY.find((x) => x.id === id);
  if (direct) return direct;
  const alias = SFX_ALIASES[id];
  return alias ? LIBRARY.find((x) => x.id === alias) : undefined;
}

/** Compact full JSON catalog passed into LLM2 & LLM3 prompts (POC; replaceable by vector search later). */
export function sfxCatalogPromptJson(): string {
  const payload = SFX_CATALOG_JSON.map((s) => ({
    id: s.id,
    label: s.label,
    duration: s.duration,
    category: s.category,
    energy: s.energy,
    mood: s.mood,
    description: s.description,
    whenToUse: s.whenToUse,
    avoidWhen: s.avoidWhen,
    recommendedVolume: s.recommendedVolume,
    tags: s.tags,
  }));
  return JSON.stringify(payload);
}

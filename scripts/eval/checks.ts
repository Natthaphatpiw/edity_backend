/**
 * Checks a machine can run on what the models return. No model judges another model here:
 * every number comes from arithmetic on the plan, on the timeline the real compiler builds from
 * it, or from comparing a style reading with the template spec the reference clip was rendered
 * from (so the "right answer" is known).
 */
import type { EditScript, PictureInfo, PlanOp, VideoUnderstanding } from "../../src/shared/ai/contracts";
import { roleOfPreset, type StyleDNA } from "../../src/shared/ai/reference";
import type { TemplateSpec } from "../../src/shared/ai/template-spec";
import type { Clip, ImageClip, MediaAsset, Project, TextClip } from "../../src/shared/editor/types";
import { ANIMATION_LABELS, EFFECT_LABELS, FILTER_PRESETS, TEXT_PRESETS, TRANSITION_LABELS } from "../../src/shared/editor/presets";
import { FONT_META } from "../../src/shared/editor/font-meta";
import { findLibraryItem } from "../../src/shared/library/catalog";
import { SAFE_ZONE } from "../../src/shared/ai/catalog";
import { mean, median, round } from "./lib";

/* ------------------------------------------------------------------ text matching */

const norm = (s: string) => (s || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
/** Dice coefficient on character pairs, 0..1 (works for Thai, which has no spaces) */
export function similar(a: string, b: string): number {
  const x = norm(a),
    y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) / Math.max(x.length, y.length) >= 0.5 ? 0.9 : 0.6;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const gx = grams(x),
    gy = grams(y);
  let hit = 0;
  for (const [g, n] of gx) hit += Math.min(n, gy.get(g) ?? 0);
  return (2 * hit) / Math.max(1, x.length - 1 + y.length - 1);
}

/* ------------------------------------------------------------------ the style reader, against the template spec */

/** sfx per minute a given intensity stands for, as the tool catalog tells the planner */
export const SFX_BANDS: { pct: [number, number]; perMin: [number, number] }[] = [
  { pct: [0, 5], perMin: [0, 0.5] },
  { pct: [6, 29], perMin: [2, 4] },
  { pct: [30, 59], perMin: [6, 10] },
  { pct: [60, 84], perMin: [11, 16] },
  { pct: [85, 100], perMin: [17, 40] },
];
export const bandOfRate = (perMin: number) => {
  let best = 0;
  for (let i = 0; i < SFX_BANDS.length; i++) if (perMin >= SFX_BANDS[i].perMin[0] - 1) best = i;
  return best;
};
export const bandOfPct = (pct: number) => SFX_BANDS.findIndex((b) => pct >= b.pct[0] && pct <= b.pct[1]);

export interface StyleTruth {
  duration: number;
  avgShot: number;
  texts: { at: number; text: string; preset: string; role: string; position: string; entrance: string }[];
  sfxPerMin: number;
  music: string;
  filter: string;
  transitions: string[];
  aspectRatio: string;
}

export function truthOf(spec: Omit<TemplateSpec, "stickers">): StyleTruth {
  const starts: number[] = [];
  let t = 0;
  for (const s of spec.slots) {
    starts.push(t);
    t += s.duration;
  }
  return {
    duration: t,
    avgShot: t / spec.slots.length,
    texts: spec.texts.map((x) => ({
      at: starts[x.slot] + x.offset,
      text: x.text,
      preset: x.preset,
      role: roleOfPreset(x.preset),
      position: x.position === "middle" ? "center" : x.position,
      entrance: x.animationIn,
    })),
    sfxPerMin: (spec.sfx.length / t) * 60,
    music: spec.music,
    filter: spec.filterPreset,
    transitions: [...new Set(spec.slots.map((s) => s.transition).filter((x) => x && x !== "none"))],
    aspectRatio: spec.aspectRatio,
  };
}

/**
 * What an entrance looks like at a glance. The editor's slides move 12% of the frame while
 * fading in over 0.35 s, so a slide and a fade differ in two or three frames at most.
 */
export function entranceKind(a: string): "soft" | "kinetic" | "reveal" | "none" {
  if (!a || a === "none") return "none";
  if (["pop", "bounce", "letter-pop", "word-pop", "swing", "drop"].includes(a)) return "kinetic";
  if (["typewriter", "wipe"].includes(a)) return "reveal";
  return "soft";
}

/** the entrance the compiler gives a text of this role: what was read, else the preset's own default */
export function appliedEntrance(dna: StyleDNA, role: string): string {
  const rs = dna.textRoles?.find((r) => r.role === role);
  if (rs && rs.animationIn && rs.animationIn !== "none") return rs.animationIn;
  const preset = rs?.preset ?? "";
  // mirrors defaultAnimIn in the web compiler
  if (preset === "corner-tag") return "none";
  if (["kol-hook-yellow", "keyword-pop", "verdict-yes", "verdict-no", "caption-punchy"].includes(preset)) return "pop";
  if (role === "caption") return "none";
  return "fade";
}

export interface StyleScore {
  /** share of the texts really on screen that the reading lists */
  textRecall: number;
  /** share of the listed texts that really are on screen */
  textPrecision: number;
  /** median seconds between when a text appears and when the reading says it does */
  timeErr: number;
  entranceAcc: number;
  /** same, but only soft / kinetic / reveal / none has to match (a slide read as a fade counts) */
  entranceKindAcc: number;
  /**
   * The kind of entrance a text of that role gets in the new clip: the role's animation as
   * read, or the editor's own default for that preset when the reading says "none" (the
   * compiler's rule).
   */
  appliedEntranceKindAcc: number;
  roleAcc: number;
  positionAcc: number;
  /** share of text roles whose editor preset is the one the clip was made with */
  presetAcc: number;
  /** |read shot length - true shot length| / true */
  shotErr: number;
  shotRead: number;
  shotTrue: number;
  /** sfx intensity lands in the band the true sfx rate belongs to (distance in bands, 0 = same) */
  sfxBandMiss: number;
  musicOk: boolean;
  filterOk: boolean;
  aspectOk: boolean;
  /** says there are illustrations when there are none */
  falseIllustrations: boolean;
  transitionsJaccard: number;
  observations: number;
}

export function scoreStyle(dna: StyleDNA, truth: StyleTruth, hasAudio: boolean): StyleScore {
  const obs = (dna.observations ?? []).filter((o) => o.kind === "text");
  const used = new Set<number>();
  const pairs: { t: StyleTruth["texts"][number]; o: (typeof obs)[number] }[] = [];
  for (const t of truth.texts) {
    let best = -1,
      bestScore = 0.55;
    obs.forEach((o, i) => {
      if (used.has(i)) return;
      // the same words can come up twice: prefer the sighting closest in time
      const s = similar(o.content, t.text) - Math.min(0.2, Math.abs(o.at - t.at) / 50);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      pairs.push({ t, o: obs[best] });
    }
  }
  const share = (n: number, d: number) => (d ? round(n / d) : 1);
  const roles = [...new Set(truth.texts.map((t) => t.role))];
  const presetHits = roles.filter((r) => {
    const read = dna.textRoles?.find((x) => x.role === r)?.preset;
    return !!read && truth.texts.some((t) => t.role === r && t.preset === read);
  }).length;
  const tr = new Set(dna.visual.transitions ?? []);
  const inter = truth.transitions.filter((x) => tr.has(x)).length;
  const union = new Set([...truth.transitions, ...tr]).size;
  return {
    textRecall: share(pairs.length, truth.texts.length),
    textPrecision: share(used.size, obs.length),
    timeErr: round(median(pairs.map((p) => Math.abs(p.o.at - p.t.at)))),
    entranceAcc: share(pairs.filter((p) => p.o.entrance === p.t.entrance).length, pairs.length),
    entranceKindAcc: share(pairs.filter((p) => entranceKind(p.o.entrance) === entranceKind(p.t.entrance)).length, pairs.length),
    appliedEntranceKindAcc: share(pairs.filter((p) => entranceKind(appliedEntrance(dna, p.t.role)) === entranceKind(p.t.entrance)).length, pairs.length),
    roleAcc: share(pairs.filter((p) => p.o.role === p.t.role).length, pairs.length),
    positionAcc: share(pairs.filter((p) => p.o.position === p.t.position).length, pairs.length),
    presetAcc: share(presetHits, roles.length),
    shotErr: round(Math.abs(dna.pacing.avgShotSeconds - truth.avgShot) / truth.avgShot),
    shotRead: round(dna.pacing.avgShotSeconds),
    shotTrue: round(truth.avgShot),
    sfxBandMiss: hasAudio ? Math.abs(bandOfPct(dna.audio.sfxIntensityPct) - bandOfRate(truth.sfxPerMin)) : 0,
    musicOk: !hasAudio || (truth.music === "none") === (dna.audio.musicMode === "none"),
    filterOk: dna.visual.filterPreset === truth.filter,
    aspectOk: dna.aspectRatio === truth.aspectRatio,
    falseIllustrations: !!dna.illustrations?.used,
    transitionsJaccard: union ? round(inter / union) : 1,
    observations: obs.length,
  };
}

/** how alike two readings of the same clip are, 0..1 */
export function styleAgreement(a: StyleDNA, b: StyleDNA) {
  const same = [
    a.captions.mode === b.captions.mode,
    a.stylePreset === b.stylePreset,
    a.pacing.cutStyle === b.pacing.cutStyle,
    a.audio.musicMode === b.audio.musicMode,
    a.visual.zoomPunchIns === b.visual.zoomPunchIns,
    a.visual.filterPreset === b.visual.filterPreset,
    a.text.font === b.text.font,
    !!a.illustrations?.used === !!b.illustrations?.used,
    a.aspectRatio === b.aspectRatio,
  ];
  const rolesA = new Map((a.textRoles ?? []).map((r) => [r.role, r]));
  const shared = (b.textRoles ?? []).filter((r) => rolesA.has(r.role));
  const roleFields = shared.flatMap((r) => {
    const x = rolesA.get(r.role)!;
    return [x.preset === r.preset, x.animationIn === r.animationIn, x.motion === r.motion, x.position === r.position];
  });
  return {
    traits: round(same.filter(Boolean).length / same.length),
    roleFields: roleFields.length ? round(roleFields.filter(Boolean).length / roleFields.length) : 1,
    rolesShared: round(shared.length / Math.max(1, new Set([...(a.textRoles ?? []), ...(b.textRoles ?? [])].map((r) => r.role)).size)),
    sfxPctDiff: Math.abs(a.audio.sfxIntensityPct - b.audio.sfxIntensityPct),
    shotDiff: round(Math.abs(a.pacing.avgShotSeconds - b.pacing.avgShotSeconds)),
  };
}

/* ------------------------------------------------------------------ the plan */

export interface Source {
  assetId: string;
  duration: number;
}

export interface PlanScore {
  /** the validator refused these (a repair round would be needed) */
  errors: number;
  /** values that do not exist in the toolbox (preset, font, animation, sound, effect, transition, filter) */
  invalidValues: number;
  /** segments or ops whose time is outside the source clip or the finished timeline */
  timesOutside: number;
  /** seconds of source footage kept more than once */
  reusedSeconds: number;
  /** cuts that land inside a spoken line (more than 0.15 s from either end of it) */
  midSpeechCuts: number;
  cuts: number;
  /** positions the model asked for outside the safe area (the compiler clamps them) */
  rawUnsafe: number;
  segments: number;
  ops: Record<string, number>;
  finalDuration: number;
  keptShare: number;
  /** on the compiled timeline */
  timeline: {
    /** two on-screen texts in the same spot at the same time */
    textCollisions: number;
    /** texts outside the safe area */
    unsafeTexts: number;
    /** captions shown too briefly to read (under 0.35 s or over 20 characters a second) */
    unreadableCaptions: number;
    captions: number;
    /** share of the timeline with a caption on screen */
    captionCoverage: number;
    /** other texts shown for under half a second */
    flashTexts: number;
    staticTexts: number;
    texts: number;
    /** two pictures overlapping on screen at the same time */
    pictureCollisions: number;
    pictures: number;
    sfxPerMin: number;
    avgShot: number;
    compileWarnings: number;
  };
}

export interface CompilerApi {
  validateScript: (s: EditScript, p: Project) => { script: EditScript; errors: string[]; warnings: string[] };
  compileScript: (p: Project, s: EditScript, u: VideoUnderstanding | null, style?: StyleDNA | null) => { project: Project; warnings: string[]; stats: { finalDuration: number; originalDuration: number } };
}

const overlap = (aS: number, aE: number, bS: number, bE: number) => Math.max(0, Math.min(aE, bE) - Math.max(aS, bS));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** raw values the toolbox does not have (the validator swaps or drops them quietly) */
export function invalidValues(s: EditScript): string[] {
  const bad: string[] = [];
  if (s.filterPreset && !FILTER_PRESETS[s.filterPreset]) bad.push(`filter ${s.filterPreset}`);
  for (const g of s.segments ?? []) if (g.transition && g.transition !== "none" && !TRANSITION_LABELS[g.transition]) bad.push(`transition ${g.transition}`);
  for (const o of s.ops ?? []) {
    if ((o.tool === "text" || o.tool === "captions") && o.preset && !TEXT_PRESETS[o.preset]) bad.push(`preset ${o.preset}`);
    if (o.font && !(o.font in FONT_META)) bad.push(`font ${o.font}`);
    if (o.animationIn && !ANIMATION_LABELS[o.animationIn]) bad.push(`animationIn ${o.animationIn}`);
    if (o.animationOut && !ANIMATION_LABELS[o.animationOut]) bad.push(`animationOut ${o.animationOut}`);
    if ((o.tool === "sfx" || o.tool === "music") && !findLibraryItem(o.soundId ?? "")) bad.push(`sound ${o.soundId}`);
    if (o.tool === "effect" && !EFFECT_LABELS[o.effect ?? ""]) bad.push(`effect ${o.effect}`);
  }
  return bad;
}

export function scorePlan(script: EditScript, project: Project, sources: Source[], understanding: VideoUnderstanding | null, style: StyleDNA | null, api: CompilerApi): { score: PlanScore; compiled: Project | null; details: string[] } {
  const details: string[] = [];
  const dur = new Map(sources.map((s) => [s.assetId, s.duration]));
  const segs = script.segments ?? [];
  const ops = script.ops ?? [];

  let timesOutside = 0;
  for (const g of segs) {
    const d = dur.get(g.assetId);
    if (d === undefined || !isNum(g.from) || !isNum(g.to) || g.from < -0.05 || g.to > d + 0.25 || g.to <= g.from) {
      timesOutside++;
      details.push(`segment ${g.from}-${g.to} outside ${d}`);
    }
  }
  const kept = segs.reduce((s, g) => s + Math.max(0, (g.to - g.from) / (g.speed || 1)), 0);
  for (const o of ops) {
    if (o.timeRef === "source") {
      const d = dur.get(o.assetId);
      if (d === undefined || o.start < -0.05 || o.start > d + 0.25 || (isNum(o.end) && o.end > d + 1)) {
        timesOutside++;
        details.push(`${o.tool} source ${o.start}-${o.end} outside ${d}`);
      }
    } else if (o.timeRef === "timeline") {
      if (o.start < -0.05 || o.start > kept + 0.5) {
        timesOutside++;
        details.push(`${o.tool} timeline ${o.start}-${o.end} outside ${round(kept)}`);
      }
    }
  }

  let reused = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) if (segs[i].assetId === segs[j].assetId) reused += overlap(segs[i].from, segs[i].to, segs[j].from, segs[j].to);

  // a cut is where one kept range ends and the next begins somewhere else
  let cuts = 0,
    midSpeech = 0;
  const lines = new Map((understanding ?? []).map((u) => [u.assetId, u.transcript ?? []]));
  const inside = (assetId: string, t: number) => (lines.get(assetId) ?? []).some((l) => t > l.start + 0.15 && t < l.end - 0.15);
  segs.forEach((g, i) => {
    const d = dur.get(g.assetId) ?? 0;
    const prev = segs[i - 1];
    if (g.from > 0.05 && !(prev && prev.assetId === g.assetId && Math.abs(prev.to - g.from) < 0.02)) {
      cuts++;
      if (inside(g.assetId, g.from)) {
        midSpeech++;
        details.push(`cut in at ${g.from} is inside a spoken line`);
      }
    }
    const next = segs[i + 1];
    if (g.to < d - 0.05 && !(next && next.assetId === g.assetId && Math.abs(next.from - g.to) < 0.02)) {
      cuts++;
      if (inside(g.assetId, g.to)) {
        midSpeech++;
        details.push(`cut out at ${g.to} is inside a spoken line`);
      }
    }
  });

  const rawUnsafe = ops.filter(
    (o) => (o.tool === "text" || o.tool === "sticker" || o.tool === "image") && o.position === "custom" && ((isNum(o.y) && (o.y < SAFE_ZONE.yMin * 100 || o.y > SAFE_ZONE.yMax * 100)) || (isNum(o.x) && (o.x < SAFE_ZONE.xMin * 100 || o.x > 94))),
  ).length;

  const bad = invalidValues(script);
  details.push(...bad.map((b) => `invalid ${b}`));
  const v = api.validateScript(script, project);
  details.push(...v.errors.map((e) => `validator: ${e}`));

  const count: Record<string, number> = {};
  for (const o of ops) count[o.tool] = (count[o.tool] ?? 0) + 1;

  const score: PlanScore = {
    errors: v.errors.length,
    invalidValues: bad.length,
    timesOutside,
    reusedSeconds: round(reused),
    midSpeechCuts: midSpeech,
    cuts,
    rawUnsafe,
    segments: segs.length,
    ops: count,
    finalDuration: 0,
    keptShare: 0,
    timeline: { textCollisions: 0, unsafeTexts: 0, unreadableCaptions: 0, captions: 0, captionCoverage: 0, flashTexts: 0, staticTexts: 0, texts: 0, pictureCollisions: 0, pictures: 0, sfxPerMin: 0, avgShot: 0, compileWarnings: 0 },
  };
  if (!v.script.segments.length) return { score, compiled: null, details };

  const out = api.compileScript(project, v.script, understanding, style);
  const p = out.project;
  const total = out.stats.finalDuration;
  score.finalDuration = round(total);
  score.keptShare = round(total / Math.max(0.1, sources.reduce((s, x) => s + x.duration, 0)));
  score.timeline = scoreTimeline(p, total, details);
  score.timeline.compileWarnings = out.warnings.length;
  return { score, compiled: p, details };
}

/** the part of a clip's box on screen, as fractions of the frame (pictures only) */
export function pictureBox(p: Project, c: Clip): { x0: number; x1: number; y0: number; y1: number } | null {
  if (c.type !== "image") return null;
  const a = p.assets.find((x) => x.id === c.assetId);
  const [fw, fh] = { "9:16": [1080, 1920], "3:4": [1080, 1440], "1:1": [1080, 1080], "4:5": [1080, 1350], "16:9": [1920, 1080] }[p.aspectRatio] ?? [1080, 1920];
  const crop = (c as { crop?: { left: number; right: number; top: number; bottom: number } }).crop ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const iw = (a?.width || 1000) * Math.max(0.05, 1 - crop.left - crop.right);
  const ih = (a?.height || 1000) * Math.max(0.05, 1 - crop.top - crop.bottom);
  const k = c.fit === "cover" ? Math.max(fw / iw, fh / ih) : Math.min(fw / iw, fh / ih);
  const w = Math.min(1, (iw * k * c.transform.scale) / fw),
    h = Math.min(1, (ih * k * c.transform.scale) / fh);
  return { x0: c.transform.x - w / 2, x1: c.transform.x + w / 2, y0: c.transform.y - h / 2, y1: c.transform.y + h / 2 };
}

export function scoreTimeline(p: Project, total: number, details: string[] = []): PlanScore["timeline"] {
  const main = p.tracks.find((t) => t.kind === "video")!;
  const end = (c: Clip) => c.start + c.duration;
  const texts = p.clips.filter((c): c is TextClip => c.type === "text");
  const caps = texts.filter((c) => c.role === "caption");
  const others = texts.filter((c) => c.role !== "caption");

  let textCollisions = 0;
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i],
        b = texts[j];
      if (overlap(a.start, end(a), b.start, end(b)) > 0.12 && Math.abs(a.transform.y - b.transform.y) < 0.1 && Math.abs(a.transform.x - b.transform.x) < 0.34) {
        textCollisions++;
        details.push(`texts collide at ${round(Math.max(a.start, b.start))}s: "${a.text.slice(0, 18)}" / "${b.text.slice(0, 18)}"`);
      }
    }
  const unsafeTexts = texts.filter((c) => c.transform.y < SAFE_ZONE.yMin - 0.001 || c.transform.y > SAFE_ZONE.yMax + 0.001 || c.transform.x < SAFE_ZONE.xMin - 0.001 || c.transform.x > 0.94).length;
  const unreadable = caps.filter((c) => c.duration < 0.35 || c.text.replace(/\s/g, "").length / c.duration > 20);
  unreadable.slice(0, 5).forEach((c) => details.push(`caption too fast: "${c.text}" for ${round(c.duration)}s`));
  // union of caption time
  const spans = caps.map((c) => [c.start, end(c)] as [number, number]).sort((a, b) => a[0] - b[0]);
  let covered = 0,
    cur = -1;
  for (const [s, e] of spans) {
    if (e <= cur) continue;
    covered += e - Math.max(s, cur);
    cur = e;
  }
  const pics = p.clips.filter((c) => c.type === "image");
  let pictureCollisions = 0;
  for (let i = 0; i < pics.length; i++)
    for (let j = i + 1; j < pics.length; j++) {
      const a = pics[i],
        b = pics[j];
      if (overlap(a.start, end(a), b.start, end(b)) < 0.12) continue;
      const A = pictureBox(p, a)!,
        B = pictureBox(p, b)!;
      if (Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) > 0.02 && Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0) > 0.02) {
        pictureCollisions++;
        details.push(`pictures overlap at ${round(Math.max(a.start, b.start))}s`);
      }
    }
  const mainClips = p.clips.filter((c) => c.trackId === main.id && c.type === "video");
  const sfx = p.clips.filter((c) => c.type === "audio" && c.role === "sfx").length;
  return {
    textCollisions,
    unsafeTexts,
    unreadableCaptions: unreadable.length,
    captions: caps.length,
    captionCoverage: round(covered / Math.max(0.1, total)),
    flashTexts: others.filter((c) => c.duration < 0.5).length,
    // on-screen text (not captions) that just appears, with no entrance at all
    staticTexts: others.filter((c) => !c.animationIn || c.animationIn.type === "none").length,
    texts: others.length,
    pictureCollisions,
    pictures: pics.length,
    sfxPerMin: round((sfx / Math.max(0.1, total)) * 60, 1),
    avgShot: round(total / Math.max(1, mainClips.length)),
    compileWarnings: 0,
  };
}

/* ------------------------------------------------------------------ does the plan carry the reference over? */

export interface TraitCheck {
  trait: string;
  ok: boolean;
  want: string;
  got: string;
}

export function scoreTraits(script: EditScript, dna: StyleDNA, tl: PlanScore["timeline"]): { share: number; checks: TraitCheck[] } {
  const ops = script.ops ?? [];
  const has = (tool: PlanOp["tool"]) => ops.some((o) => o.tool === tool);
  const blanket = ops.some((o) => o.tool === "captions" && !o.captionLines?.length);
  const checks: TraitCheck[] = [];
  const add = (trait: string, ok: boolean, want: string, got: string) => checks.push({ trait, ok, want, got });

  const mode = dna.captions.mode;
  if (mode === "none") add("captions", !has("captions"), "no captions", has("captions") ? "captions" : "none");
  else if (mode === "selective-focus") add("captions", !blanket && tl.captionCoverage < 0.6, "only chosen words", blanket ? "captions on every line" : `coverage ${tl.captionCoverage}`);
  else add("captions", has("captions") && tl.captionCoverage >= 0.5, "captions throughout", `coverage ${tl.captionCoverage}`);

  add("music", (dna.audio.musicMode === "none") === !has("music"), dna.audio.musicMode, has("music") ? "music" : "none");

  const want = bandOfPct(dna.audio.sfxIntensityPct);
  const got = bandOfRate(tl.sfxPerMin);
  add("sfx density", Math.abs(want - got) <= 1 && (want === 0) === (got === 0), `${dna.audio.sfxIntensityPct}% (band ${want})`, `${tl.sfxPerMin}/min (band ${got})`);

  add("filter", script.filterPreset === dna.visual.filterPreset, dna.visual.filterPreset, script.filterPreset);
  add("aspect", script.aspectRatio === dna.aspectRatio, dna.aspectRatio, script.aspectRatio);
  add("zoom", (dna.visual.zoomPunchIns === "none") === !has("zoom"), dna.visual.zoomPunchIns, has("zoom") ? "zooms" : "none");

  const planRoles = new Map<string, Set<string>>();
  for (const o of ops) {
    if (o.tool !== "text" && o.tool !== "captions") continue;
    const preset = o.preset || (o.tool === "captions" ? "caption-punchy" : "title-tiktok");
    const role = roleOfPreset(preset);
    planRoles.set(role, (planRoles.get(role) ?? new Set()).add(preset));
  }
  for (const r of dna.textRoles ?? []) {
    if (r.role === "caption" && mode === "none") continue;
    const used = planRoles.get(r.role);
    add(`text role ${r.role}`, !!used, "used", used ? [...used].join(",") : "missing");
    if (used) add(`preset for ${r.role}`, used.has(r.preset), r.preset, [...used].join(","));
  }
  if (dna.illustrations) add("illustrations", !!dna.illustrations.used === has("image"), dna.illustrations.used ? "pictures" : "none", has("image") ? "pictures" : "none");
  return { share: round(checks.filter((c) => c.ok).length / Math.max(1, checks.length)), checks };
}

/* ------------------------------------------------------------------ two runs of the same input */

export function planAgreement(a: EditScript, b: EditScript) {
  // time kept by both / time kept by either, on a 0.1 s grid
  const grid = (s: EditScript) => {
    const set = new Set<string>();
    for (const g of s.segments ?? []) for (let t = Math.round(g.from * 10); t < Math.round(g.to * 10); t++) set.add(`${g.assetId}:${t}`);
    return set;
  };
  const ga = grid(a),
    gb = grid(b);
  let both = 0;
  for (const k of ga) if (gb.has(k)) both++;
  const tools = [...new Set([...(a.ops ?? []), ...(b.ops ?? [])].map((o) => o.tool))];
  const n = (s: EditScript, t: string) => (s.ops ?? []).filter((o) => o.tool === t).length;
  const texts = (s: EditScript) => (s.ops ?? []).filter((o) => o.tool === "text" && o.text).map((o) => o.text!);
  const ta = texts(a),
    tb = texts(b);
  const matched = ta.filter((x) => tb.some((y) => similar(x, y) >= 0.7)).length;
  return {
    keptIoU: round(both / Math.max(1, ga.size + gb.size - both)),
    opCounts: round(mean(tools.map((t) => 1 - Math.abs(n(a, t) - n(b, t)) / Math.max(1, n(a, t), n(b, t))))),
    sameTexts: round((2 * matched) / Math.max(1, ta.length + tb.length)),
    sameFilter: a.filterPreset === b.filterPreset,
  };
}

/* ------------------------------------------------------------------ footage whose speech is known */

/** written by speech-truth.ts next to a clip: where each phrase and each pause really is */
export interface SpeechTruth {
  duration: number;
  silences: { start: number; end: number }[];
  speech: { start: number; end: number; text: string; filler: boolean }[];
}

/** how well the understanding stage heard a clip whose words and timing are known */
export function scoreUnderstanding(u: VideoUnderstanding[number], truth: SpeechTruth) {
  const said = truth.speech.filter((s) => !s.filler);
  const errs: number[] = [];
  let heard = 0;
  for (const s of said) {
    const lines = u.transcript.filter((l) => overlap(l.start, l.end, s.start, s.end) > Math.min(0.3, (l.end - l.start) / 2));
    if (!lines.length) continue;
    if (similar(lines.map((l) => l.text).join(""), s.text) >= 0.6) heard++;
    errs.push(Math.abs(Math.min(...lines.map((l) => l.start)) - s.start), Math.abs(Math.max(...lines.map((l) => l.end)) - s.end));
  }
  const fillers = truth.speech.filter((s) => s.filler);
  const marked = [...(u.fillers ?? []), ...(u.silenceReview ?? []).filter((x) => x.verdict !== "keep")];
  const pauses = truth.silences.filter((x) => x.end - x.start >= 0.5);
  return {
    /** share of the spoken phrases transcribed with the right words */
    phrasesHeard: round(heard / Math.max(1, said.length)),
    /** mean seconds between a phrase's real start/end and the transcript's */
    timingErr: round(mean(errs)),
    worstTimingErr: round(Math.max(0, ...errs)),
    /** share of the "er"/"um" the stage flagged as a filler or as a pause to cut */
    fillersFlagged: round(fillers.filter((f) => marked.some((m) => overlap(m.start, m.end, f.start, f.end) > 0.1)).length / Math.max(1, fillers.length)),
    /** seconds of transcript lines lying inside real pauses */
    wordsInSilence: round(u.transcript.reduce((s, l) => s + pauses.reduce((t, p) => t + overlap(l.start, l.end, p.start + 0.1, p.end - 0.1), 0), 0)),
    lines: u.transcript.length,
    longLines: u.transcript.filter((l) => l.end - l.start > 3.2).length,
  };
}

/** what a cut keeps and loses, against the real speech */
export function scoreCut(script: EditScript, assetId: string, truth: SpeechTruth) {
  const segs = (script.segments ?? []).filter((g) => g.assetId === assetId);
  const keptIn = (s: number, e: number) => {
    // union, so a range used twice (a hook) counts once
    const parts = segs.map((g) => [Math.max(s, g.from), Math.min(e, g.to)] as [number, number]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let sum = 0,
      cur = -Infinity;
    for (const [a, b] of parts) {
      if (b <= cur) continue;
      sum += b - Math.max(a, cur);
      cur = b;
    }
    return sum;
  };
  const said = truth.speech.filter((s) => !s.filler);
  const fillers = truth.speech.filter((s) => s.filler);
  const longPauses = truth.silences.filter((x) => x.end - x.start >= 0.8);
  const speechTotal = said.reduce((s, x) => s + (x.end - x.start), 0);
  let midSpeech = 0,
    edges = 0;
  for (const g of segs)
    for (const t of [g.from, g.to]) {
      if (t < 0.05 || t > truth.duration - 0.05) continue;
      edges++;
      if (said.some((s) => t > s.start + 0.15 && t < s.end - 0.15)) midSpeech++;
    }
  return {
    /** seconds of real speech (fillers aside) the cut throws away */
    speechLost: round(speechTotal - said.reduce((s, x) => s + keptIn(x.start, x.end), 0)),
    speechTotal: round(speechTotal),
    /** seconds of "er"/"um" still in the cut */
    fillerKept: round(fillers.reduce((s, x) => s + keptIn(x.start, x.end), 0)),
    fillerTotal: round(fillers.reduce((s, x) => s + (x.end - x.start), 0)),
    /** seconds of pauses of 0.8 s or more still in the cut */
    longPauseKept: round(longPauses.reduce((s, x) => s + keptIn(x.start, x.end), 0)),
    longPauseTotal: round(longPauses.reduce((s, x) => s + (x.end - x.start), 0)),
    /** cut points that land inside a phrase (more than 0.15 s from either end) */
    cutsInsideSpeech: midSpeech,
    cutPoints: edges,
  };
}


/* ------------------------------------------------------------------ the user's own pictures */

export interface PictureTruth {
  file: string;
  /** kinds a careful reader could give it */
  kinds: string[];
  /** fragments of the text drawn in the picture (empty = no text in it) */
  text: string[];
  readsSmall: boolean;
  /** the notes must name the subject: any of these words */
  says: string[];
  /** source seconds where the clip talks about what this picture shows (null = nothing in the clip is about it) */
  moment: { start: number; end: number } | null;
  /** a second moment that would also be right */
  alt?: { start: number; end: number };
}

const squash = (t: string) => t.replace(/\s+/g, "").toLowerCase();
const EMOJI = /\p{Extended_Pictographic}/u;

/** how well the picture reader's notes match what is really in the pictures */
export function scorePictureNotes(got: (PictureInfo & { id: string; read: boolean })[], truth: PictureTruth[]) {
  const pairs = truth.map((t, i) => ({ t, g: got[i] })).filter((x): x is { t: PictureTruth; g: PictureInfo & { id: string; read: boolean } } => !!x.g && x.g.read);
  const share = (xs: boolean[]) => (xs.length ? round(xs.filter(Boolean).length / xs.length) : 1);
  const withText = pairs.filter((x) => x.t.text.length);
  const fragments = withText.flatMap((x) => x.t.text.map((f) => squash(x.g.text).includes(squash(f))));
  return {
    read: `${pairs.length}/${truth.length}`,
    kindAcc: share(pairs.map((x) => x.t.kinds.includes(x.g.kind))),
    textRecall: share(fragments),
    inventedText: pairs.filter((x) => !x.t.text.length && x.g.text.trim().length > 0).length,
    readsSmallAcc: share(pairs.map((x) => x.g.readsSmall === x.t.readsSmall)),
    namesSubject: share(pairs.map((x) => x.t.says.some((w) => `${x.g.description} ${x.g.shows}`.includes(w)))),
    descriptionOk: share(pairs.map((x) => x.g.description.length > 0 && x.g.description.length <= 60 && !EMOJI.test(x.g.description))),
    // the two fruit pictures have their subject near the middle
    focusOk: share(pairs.filter((x) => !x.t.text.length).map((x) => Math.abs(x.g.focusX - 50) <= 20 && Math.abs(x.g.focusY - 55) <= 22)),
    kinds: pairs.map((x) => x.g.kind).join(","),
  };
}

const FACE_BANDS: Record<string, { x0: number; x1: number; y0: number; y1: number }> = {
  top: { x0: 0.25, x1: 0.75, y0: 0.12, y1: 0.42 },
  middle: { x0: 0.25, x1: 0.75, y0: 0.3, y1: 0.6 },
  bottom: { x0: 0.25, x1: 0.75, y0: 0.52, y1: 0.82 },
};
const boxOverlap = (a: { x0: number; x1: number; y0: number; y1: number }, b: { x0: number; x1: number; y0: number; y1: number }) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * The user's pictures in a plan.
 *   raw*      what the model planned on its own (before code settled it): the planner's own discipline
 *   the rest  what ends up in the compiled project: the promise the product makes
 */
export function scorePicturePlan(raw: EditScript, settled: EditScript, compiled: Project | null, assets: MediaAsset[], truth: PictureTruth[], understanding: VideoUnderstanding | null) {
  const ids = assets.map((a) => a.id);
  const rawOps = (raw.ops ?? []).filter((o) => o.tool === "image" && o.pictureId);
  const rawPlaced = new Set(rawOps.map((o) => o.pictureId!).filter((id) => ids.includes(id)));
  const rawSkipped = new Set((raw.skippedPictures ?? []).map((x) => x.pictureId).filter((id) => ids.includes(id) && !rawPlaced.has(id)));
  const span = (o: PlanOp) => [o.start, Math.max(o.end ?? o.start + 2, o.start + 0.5)] as const;
  let rawOverlaps = 0;
  for (let i = 0; i < rawOps.length; i++) for (let j = i + 1; j < rawOps.length; j++) if (rawOps[i].timeRef === rawOps[j].timeRef && overlap(...span(rawOps[i]), ...span(rawOps[j])) > 0.05) rawOverlaps++;
  const rawFoundClash = (raw.ops ?? []).filter((o) => o.tool === "image" && !o.pictureId && rawOps.some((m) => m.timeRef === o.timeRef && overlap(...span(o), ...span(m)) > 0.05)).length;
  const out = {
    rawPlaced: rawPlaced.size,
    rawSkipped: rawSkipped.size,
    rawForgotten: ids.length - rawPlaced.size - rawSkipped.size,
    rawUnknownIds: rawOps.filter((o) => !ids.includes(o.pictureId!)).length,
    rawDuplicates: rawOps.length - new Set(rawOps.map((o) => o.pictureId)).size,
    rawOverlaps,
    rawFoundClash,
    rawLayouts: rawOps.map((o) => `${truth[ids.indexOf(o.pictureId!)]?.file.split(".")[0] ?? "?"}:${o.layout ?? "-"}`).join(" "),
    placed: 0,
    skippedWithReason: (settled.skippedPictures ?? []).filter((x) => ids.includes(x.pictureId) && x.reason.trim()).length,
    usedOnce: false,
    onMoment: "0/0",
    startErr: 0,
    outside: 0,
    badLength: 0,
    overlapInTime: 0,
    onFace: 0,
    onCaptions: 0,
    onText: 0,
    offFrame: 0,
    where: [] as string[],
  };
  if (!compiled) return out;
  const main = compiled.tracks.find((t) => t.kind === "video")!;
  const mains = compiled.clips.filter((c) => c.trackId === main.id && c.type === "video") as (Clip & { assetId: string; trimStart: number; speed?: number })[];
  const total = Math.max(0, ...mains.map((c) => c.start + c.duration));
  /** source second → timeline second (null when that moment was cut away) */
  const toTimeline = (t: number) => {
    const c = mains.find((m) => t >= m.trimStart - 0.02 && t <= m.trimStart + m.duration * (m.speed ?? 1) + 0.02);
    return c ? c.start + (t - c.trimStart) / (c.speed ?? 1) : null;
  };
  const sourceAt = (t: number) => {
    const c = mains.find((m) => t >= m.start && t < m.start + m.duration);
    return c ? c.trimStart + (t - c.start) * (c.speed ?? 1) : null;
  };
  const clips = compiled.clips.filter((c): c is ImageClip => c.type === "image" && ids.includes(c.assetId));
  out.placed = new Set(clips.map((c) => c.assetId)).size;
  out.usedOnce = clips.length === out.placed && out.placed + out.skippedWithReason === ids.length;
  const texts = compiled.clips.filter((c): c is TextClip => c.type === "text");
  const errs: number[] = [];
  let hits = 0,
    withMoment = 0;
  for (const c of clips) {
    const t = truth[ids.indexOf(c.assetId)];
    const end = c.start + c.duration;
    if (c.start < -0.01 || end > total + 0.05) out.outside++;
    if (c.duration < 1.15 || c.duration > 6.05) out.badLength++;
    const box = pictureBox(compiled, c)!;
    const full = box.x1 - box.x0 > 0.88;
    const area = Math.max(1e-6, (box.x1 - box.x0) * (box.y1 - box.y0));
    if (!full && (box.x0 < 0.03 || box.x1 > 0.97 || box.y0 < 0.06 || box.y1 > 0.84)) out.offFrame++;
    if (!full) {
      const src = sourceAt((c.start + end) / 2);
      const scene = src === null ? undefined : understanding?.[0]?.scenes?.find((s) => src >= s.start && src < s.end);
      const face = scene && scene.faceRegion !== "none" ? FACE_BANDS[scene.faceRegion] : undefined;
      if (face && boxOverlap(box, face) / area > 0.12) out.onFace++;
      for (const x of texts) {
        if (overlap(c.start, end, x.start, x.start + x.duration) < 0.15) continue;
        const lines = x.text.split("\n");
        const w = Math.min(x.style.maxWidth, (Math.max(...lines.map((l) => l.replace(/[ัิ-ฺ็-๎]/g, "").length)) * x.style.size * 0.5) / 1080);
        const h = ((lines.length * x.style.size * x.style.lineHeight) / 1080) * (9 / 16);
        const tb = { x0: x.transform.x - w / 2, x1: x.transform.x + w / 2, y0: x.transform.y - h / 2, y1: x.transform.y + h / 2 };
        if (boxOverlap(box, tb) / area > 0.04) {
          if (x.role === "caption") out.onCaptions++;
          else out.onText++;
          break;
        }
      }
    }
    if (t?.moment) {
      withMoment++;
      const want = [t.moment, t.alt].filter((m): m is { start: number; end: number } => !!m).map((m) => ({ s: toTimeline(m.start), e: toTimeline(m.end) }));
      // on screen while those words are spoken (a picture may come in up to 0.6 s early or 1 s after they begin)
      const ok = want.some((m) => m.s !== null && c.start <= (m.e ?? m.s + 1) + 0.2 && end >= m.s - 0.1 && c.start >= m.s - 0.8);
      if (ok) hits++;
      const d = want.filter((m) => m.s !== null).map((m) => Math.abs(c.start - m.s!));
      if (d.length) errs.push(Math.min(...d));
    }
    out.where.push(`${t?.file.split(".")[0]} ${round(c.start, 1)}-${round(end, 1)}s x${round(c.transform.x)} y${round(c.transform.y)} w${round(box.x1 - box.x0)} h${round(box.y1 - box.y0)}${c.fit === "cover" ? " cover" : ""}${(c as { crop?: unknown }).crop ? " crop" : ""}`);
  }
  for (let i = 0; i < clips.length; i++) for (let j = i + 1; j < clips.length; j++) if (overlap(clips[i].start, clips[i].start + clips[i].duration, clips[j].start, clips[j].start + clips[j].duration) > 0.05) out.overlapInTime++;
  out.onMoment = `${hits}/${withMoment}`;
  out.startErr = round(mean(errs));
  return out;
}

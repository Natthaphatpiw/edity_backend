/** What the phone apps read before anything else: settings the owner can change, and the words and presets of the editor. No sign-in. */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { mobileDigitalSales, paymentConfig } from "../lib/promptpay";
import { toResponse } from "../lib/http";
import * as contracts from "../shared/ai/contracts";
import { TEMPLATE_CATEGORIES } from "../shared/ai/template-spec";
import * as api from "../shared/api/types";
import type { AppCatalog, AppSettings, LibrarySound } from "../shared/api/types";
import { FONT_META } from "../shared/editor/font-meta";
import * as presets from "../shared/editor/presets";
import { ASPECT_SIZES } from "../shared/editor/types";
import { MUSIC_LIBRARY, SFX_LIBRARY, type LibraryItem } from "../shared/library/catalog";
import * as market from "../shared/market/labels";
import * as words from "../shared/market/words";
import { uploadStatus } from "./uploads";

import { pushReady } from "../lib/push";

const env = (name: string) => process.env[name]?.trim() || "";
const site = (name: string, fallback: string) => (env(name) || fallback).replace(/\/+$/, "");
const WEB = "https://www.edityaicreate.com";

/* ---------------- settings ---------------- */

const parts = (v: string) => v.split(".").map((x) => parseInt(x, 10) || 0);
/** "1.10.0" is newer than "1.9" */
function older(v: string, than: string): boolean {
  const a = parts(v);
  const b = parts(than);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

async function settings(platform: string | undefined, version: string): Promise<AppSettings> {
  const os = platform === "ios" ? "APP_IOS" : platform === "android" ? "APP_ANDROID" : "";
  const known = !!os && /^\d/.test(version);
  const behind = (name: string) => known && /^\d/.test(env(name)) && older(version, env(name));
  const google = { webClientId: env("APP_GOOGLE_WEB_CLIENT_ID"), iosClientId: env("APP_GOOGLE_IOS_CLIENT_ID"), androidClientId: env("APP_GOOGLE_ANDROID_CLIENT_ID") };
  return {
    update: behind(`${os}_MIN`) ? "required" : behind(`${os}_LATEST`) ? "offer" : "none",
    storeUrl: os ? env(`${os}_URL`) : "",
    message: env("APP_MESSAGE"),
    webOrigin: site("APP_WEB_ORIGIN", WEB),
    authOrigin: site("APP_AUTH_ORIGIN", site("APP_WEB_ORIGIN", WEB)),
    supportUrl: env("APP_SUPPORT_URL"),
    google: Object.fromEntries(Object.entries(google).filter(([, id]) => id)),
    features: {
      // the switch of the checkout itself: no PromptPay account, nothing to buy
      payments: paymentConfig().mode !== "closed",
      digitalSales: mobileDigitalSales(),
      apple: ["1", "true", "on"].includes(env("APP_APPLE_SIGN_IN").toLowerCase()),
      push: await pushReady(platform ?? ""),
      styles: true,
    },
    uploads: uploadStatus(),
  };
}

/* ---------------- catalog ---------------- */

type Entry = string | Record<string, unknown>;
/** one list of words; a list of { label, hint } becomes two: ORDER_STATUS and ORDER_STATUS_HINT */
function wordsOf(lists: Record<string, Record<string, Entry>>): AppCatalog["labels"] {
  const out: AppCatalog["labels"] = {};
  for (const [name, list] of Object.entries(lists))
    for (const [key, v] of Object.entries(list))
      for (const [field, text] of typeof v === "string" ? [["label", v]] : Object.entries(v))
        if (typeof text === "string") (out[field === "label" ? name : `${name}_${String(field).toUpperCase()}`] ??= {})[key] = text;
  return out;
}

const labels = () => {
  const { ORDER_STATUS, ACTION_LABEL, LEVEL_LABEL, CAPTION_MODE, MUSIC_MODE, PACING, AVAILABILITY, PROFILE_FIELD, SERVICE_STATUS, PAY_STATUS, PLANNER_KIND, JOB_GOAL } = market;
  const { PLATFORMS, MARKET_CATEGORIES, DEAL_TYPES, CONTENT_STYLES, CRM_STAGES, PLANNER_STATUS, EMPLOYER_KINDS, PAYMENT_KINDS, REVIEW_TAGS, CAMPAIGN_GOALS, CAMPAIGN_MEMBER_STATUS, REPORT_TARGETS, REPORT_REASONS, SOUND_CATEGORIES } = api;
  return wordsOf({
    ...{ PLATFORMS, MARKET_CATEGORIES, DEAL_TYPES, CONTENT_STYLES, CRM_STAGES, PLANNER_STATUS, EMPLOYER_KINDS, PAYMENT_KINDS, REVIEW_TAGS, CAMPAIGN_GOALS, CAMPAIGN_MEMBER_STATUS, REPORT_TARGETS, REPORT_REASONS },
    ...{ MUSIC_CATEGORIES: SOUND_CATEGORIES.music, SFX_CATEGORIES: SOUND_CATEGORIES.sfx },
    ...{ ORDER_STATUS, ACTION_LABEL, LEVEL_LABEL, CAPTION_MODE, MUSIC_MODE, PACING, AVAILABILITY, PROFILE_FIELD, SERVICE_STATUS, PAY_STATUS, PLANNER_KIND, JOB_GOAL },
    ...{ TEMPLATE_CATEGORIES, STYLE_PRESETS: contracts.STYLE_PRESETS, IMAGE_LOOKS: contracts.IMAGE_LOOKS, LOOK_NAMES: contracts.LOOK_NAMES, IMAGE_STUDIO_STYLES: contracts.IMAGE_STUDIO_STYLES },
    ...words,
  });
};

const sound = ({ id, kind, label, url, duration, use, tags, bpm, energy }: LibraryItem): LibrarySound => ({
  ...{ id, kind, label, duration, use, tags, url: new URL(url, `${site("APP_WEB_ORIGIN", WEB)}/`).href },
  ...(bpm ? { bpm } : {}),
  ...(energy ? { energy } : {}),
});

let built: AppCatalog | null = null;
function catalog(): AppCatalog {
  if (built) return built;
  const content = {
    labels: labels(),
    fees: { ...api.FEES },
    editor: {
      aspects: ASPECT_SIZES,
      animations: presets.ANIMATION_LABELS,
      transitions: Object.fromEntries(APP_TRANSITIONS.map((k) => [k, presets.TRANSITION_LABELS[k]])),
      motions: presets.MOTION_LABELS,
      frames: presets.FRAME_LABELS,
      effects: presets.EFFECT_LABELS,
      fonts: Object.fromEntries(Object.entries(FONT_META).map(([key, f]) => [key, f.label])),
      filterPresets: presets.FILTER_PRESETS,
      textPresets: presets.TEXT_PRESETS,
      legacyPresets: presets.LEGACY_PRESETS,
    },
    library: { music: MUSIC_LIBRARY.map(sound), sfx: SFX_LIBRARY.map(sound) },
  };
  return (built = { version: createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16), ...content });
}

/**
 * The transitions the phone apps can draw today. The web editor has more (wipes, spin, circle, shake);
 * a phone shows those as a straight cut, so its picker does not offer them until the apps learn them.
 */
const APP_TRANSITIONS = ["none", "fade", "flash", "zoom", "slide-left", "slide-up", "whip", "blur", "dip-black"] as const;

export const appInfo = new Hono()
  .get("/config", async (c) => {
    try {
      c.header("cache-control", "no-store");
      return c.json(await settings(c.req.query("platform"), c.req.query("version") ?? ""));
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/catalog", (c) => {
    const all = catalog();
    const etag = `"${all.version}"`;
    c.header("etag", etag);
    c.header("cache-control", "public, max-age=300");
    // a proxy that compresses the answer marks the tag weak: W/"…"
    const known = (c.req.header("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
    return known.includes(etag) ? c.body(null, 304) : c.json(all);
  });

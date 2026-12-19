// The voices the editor can put on a sound. Only the names live here; making the sound is in bake.ts (browser).
import type { VoiceKind } from "./types";

export const VOICES: { id: VoiceKind; label: string; hint: string }[] = [
  { id: "high", label: "เสียงสูง", hint: "เสียงแหลมขึ้นแบบการ์ตูน" },
  { id: "low", label: "เสียงทุ้ม", hint: "เสียงต่ำลง หนักขึ้น" },
  { id: "robot", label: "หุ่นยนต์", hint: "เสียงสั่นแข็งแบบเครื่องจักร" },
  { id: "phone", label: "โทรศัพท์", hint: "เสียงแคบแบบปลายสาย" },
  { id: "echo", label: "ก้อง", hint: "มีเสียงสะท้อนตามหลัง" },
];

export const voiceLabel = (v: VoiceKind) => VOICES.find((x) => x.id === v)?.label ?? v;

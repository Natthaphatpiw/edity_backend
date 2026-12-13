import type { Template } from "../shared/api/types";

/**
 * What someone who has not opened a paid template may see: the shots to film, the words on screen
 * and the song, which is what its page shows. The timing, motion, text styles and effect points,
 * which are what Pro and credits pay for, come only from POST /v1/templates/:id/use.
 */
export function templateOutline(t: Template): Template {
  if (t.price === 0) return t;
  const { spec } = t;
  return {
    ...t,
    spec: {
      ...spec,
      slots: spec.slots.map((s) => ({ ...s, motion: "none" as const })),
      texts: spec.texts.map((x) => ({ ...x, offset: 0, duration: 0, preset: "", position: "middle" as const, animationIn: "", highlights: [] })),
      sfx: spec.sfx.map(() => ({ slot: 0, offset: 0, id: "" })),
      stickers: [],
    },
  } as Template;
}

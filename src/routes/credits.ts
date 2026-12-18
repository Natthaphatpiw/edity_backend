/** The signed-in creator's credits: balance, what typical work costs, and the history. */
import { Hono } from "hono";
import { requireUser, type Env } from "../lib/auth";
import { history, runOf, summary } from "../lib/credits";
import { toResponse } from "../lib/http";
import { asked } from "../lib/page";

export const credits = new Hono<Env>()
  /** `?run=<id>` (or the X-Edity-Run header) adds `runSpent`: what that edit has used so far */
  .get("/", async (c) => {
    try {
      const run = c.req.query("run");
      c.header("cache-control", "no-store");
      return c.json(await summary(requireUser(c), run && /^[\w-]{8,64}$/.test(run) ? run : runOf(c)));
    } catch (e) {
      return toResponse(e);
    }
  })
  .get("/history", async (c) => {
    try {
      c.header("cache-control", "no-store");
      const { items, ...more } = await history(requireUser(c).id, asked(c));
      // `entries` is what this list was called before it had pages: the apps already out there read it
      return c.json({ items, entries: items, ...more });
    } catch (e) {
      return toResponse(e);
    }
  });

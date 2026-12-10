/** The signed-in creator's credits: balance, what typical work costs, and the history. */
import { Hono } from "hono";
import { requireUser, type Env } from "../lib/auth";
import { history, runOf, summary } from "../lib/credits";
import { toResponse } from "../lib/http";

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
      return c.json({ entries: await history(requireUser(c).id) });
    } catch (e) {
      return toResponse(e);
    }
  });

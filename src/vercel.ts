/**
 * Vercel Function entry. scripts/build-vercel.mjs bundles this file (and every dependency)
 * into .vercel/output, so Vercel never compiles src/ file by file.
 * Environment variables come from the Vercel project settings, not .env.
 */
import "./env";
import { handle } from "@hono/node-server/vercel";
import { app } from "./app";

export default handle(app);

/**
 * Edity's own templates (src/db/templates-kol.ts, src/db/templates-creator.ts) → the `templates` table.
 *
 *   npm run db:templates            adds the ones that are missing; existing rows are left alone
 *   npm run db:templates -- --sync  also rewrites the design (spec, title, texts, cover paths) of the
 *                                   ones already there, keeping their use and save counts
 *
 * Unlike `db:seed` this touches nothing else: no sample users, creators or jobs.
 */
import "../src/env";
import { sql } from "../src/db/sql";
import { TEMPLATES, toRow } from "../src/db/tables";
import { seed } from "../src/db/seed";
import { KOL_TEMPLATES } from "../src/db/templates-kol";
import { CREATOR_TEMPLATES } from "../src/db/templates-creator";

async function main() {
  const ids = new Set([...KOL_TEMPLATES, ...CREATOR_TEMPLATES].map((t) => `tpl_${t.id}`));
  const rows = seed().templates.filter((t) => ids.has(t.id));
  if (rows.length !== ids.size) throw new Error("some templates are missing from the seed");
  const sync = process.argv.includes("--sync");
  let added = 0;
  let updated = 0;
  const t0 = Date.now();
  for (const [i, t] of rows.entries()) {
    // created now, not on the seed's fixed date, so they lead the "new" order; a second apart,
    // so the feed keeps the order they are written in
    // only what the seed sets: the counters (uses, pro_uses) and the credit price keep their column defaults or current values
    const row = Object.fromEntries(Object.entries(toRow(TEMPLATES, { ...t, createdAt: new Date(t0 - i * 1000).toISOString() })).filter(([, v]) => v !== null));
    const done = await sql`insert into templates ${sql(row)} on conflict (id) do nothing returning id`;
    if (done.length) added++;
    else if (sync) {
      const { id: _id, uses: _u, saves: _s, created_at: _c, ...design } = row;
      await sql`update templates set ${sql(design)} where id = ${t.id} and source = 'edity'`;
      updated++;
    }
  }
  const [{ n }] = await sql`select count(*)::int as n from templates`;
  console.log(`added ${added}, updated ${updated}, left alone ${rows.length - added - updated}; the table now holds ${n} templates`);
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => sql.end());

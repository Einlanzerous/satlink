// Measures the practices store's size after a year of daily scans and retention
// (docs/size-budget.md). Not part of either test tier; run by hand against the throwaway database:
//
//   DATABASE_URL_TEST=postgres://postgres@localhost:5432/satlink_test \
//     bun --preload ./test/db-guard.ts test/practices-size.ts [evidence-chars] [vacuum-every-days]
//
// The evidence length defaults to 120, a little over what the practice checks write. A vacuum runs
// every N days (default 1; 0 = never), to show what the budget owes to autovacuum.
import postgres from "postgres";
import { createDatabase } from "../src/db";
import { runMigrations } from "../src/lib/migrate";
import { PRACTICES } from "../src/practices/registry";
import repos from "../src/practices/repos.json" with { type: "json" };
import { pruneScans, writeScan } from "../src/practices/store";

const url = process.env.DATABASE_URL_TEST!;
const evidenceChars = Number(process.argv[2] ?? 120);
const vacuumEvery = Number(process.argv[3] ?? 1);
const DAYS = 365;
const start = Date.now() - DAYS * 86_400_000; // a year ending now: a scan may not be dated ahead of the clock

await runMigrations(url);
const sql = postgres(url, { max: 1 });
const { db, shutdown } = createDatabase(url, { pingTimeoutMs: 2000 });
await sql`truncate practice_cells, practice_scans restart identity`;

for (let d = 0; d < DAYS; d++) {
  const at = new Date(start + d * 86_400_000);
  const cells = repos.repos.flatMap((r) =>
    PRACTICES.map((p) => ({
      repo: r.name,
      practice: p.id,
      state: p.check.defined ? ("present" as const) : ("not_defined" as const),
      evidence: "e".repeat(evidenceChars),
      observedAt: at,
    })),
  );
  await writeScan(db, { startedAt: at, finishedAt: at, cells });
  await pruneScans(db); // the daily job, as it would run
  // What autovacuum does after a day's deletes: without it the dead rows of every pruned scan
  // would sit in the file and the number would measure bloat, not the data.
  if (vacuumEvery > 0 && d % vacuumEvery === 0) await sql`vacuum practice_cells, practice_scans`;
}

const sizes = await sql`
  select relname, pg_total_relation_size(oid) as bytes, (select count(*) from practice_cells) as cells, (select count(*) from practice_scans) as scans
  from pg_class where relname in ('practice_scans', 'practice_cells')`;
for (const s of sizes)
  console.log(`${s.relname}: ${s.bytes} bytes (${s.cells} cells, ${s.scans} scans stored)`);
console.log(`total: ${sizes.reduce((n, s) => n + Number(s.bytes), 0)} bytes after ${DAYS} days`);
await sql`truncate practice_cells, practice_scans restart identity`;
await sql.end();
await shutdown();

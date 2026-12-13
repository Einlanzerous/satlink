import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { createPrRoundsCollector } from "../../src/collector/collectors/pr-rounds";
import {
  PR_ROUNDS_METRIC as M,
  prRoundsSubject,
} from "../../src/collector/collectors/pr-rounds/metrics";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples, latestSample } from "../../src/store/samples";
import { clock } from "../../src/store/types";

// The collector's real output through the real store. Fixtures are the SWY-602 contract examples.

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

const realNow = clock.now;
const NOW = new Date("2026-12-06T16:30:00.000Z");
beforeAll(async () => {
  await runMigrations(url);
  clock.now = () => NOW;
});
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
});
afterAll(async () => {
  clock.now = realNow;
  await sql.end();
  await database.shutdown();
});

const FULL = JSON.parse(
  readFileSync(join(import.meta.dir, "../lib/fixtures/pr-rounds/rounds-openapi-7d.json"), "utf8"),
) as Record<string, unknown>;

describe("pr-rounds in the store", () => {
  test("both windows written at one instant are two series with their own values", async () => {
    const collector = createPrRoundsCollector({
      env: { SWITCHYARD_URL: "http://switchyard.test", SWITCHYARD_TOKEN: "t" },
      fetch: (async (input: string) => {
        const window = new URL(input).searchParams.get("window");
        const over = window === "30d" ? { prs: 24, passes_1: 17, tokens_p50: 500000 } : {};
        return new Response(JSON.stringify({ ...FULL, window, ...over }));
      }) as unknown as typeof fetch,
    });
    const result = await collector.collect({ signal: new AbortController().signal });
    if (!("samples" in result)) throw new Error(result.unavailable);

    const stored = await insertSamples(db, result.samples);
    expect(stored.inserted).toBe(result.samples.length);

    const latest = async (w: "7d" | "30d", metric: string) =>
      (await latestSample(db, prRoundsSubject(w), metric))?.value;
    expect(await latest("7d", M.prs)).toBe(14);
    expect(await latest("30d", M.prs)).toBe(24);
    expect(await latest("7d", M.tokensP50)).toBe(412000);
    expect(await latest("30d", M.tokensP50)).toBe(500000);
  });
});

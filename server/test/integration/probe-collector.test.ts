import { PROBE_METRIC, PROBE_STATE_CODES } from "@satlink/shared";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { createProbeCollector } from "../../src/collector/collectors/probe-docker/probe";
import { collectorTask } from "../../src/collector/run";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples, latestSample } from "../../src/store/samples";

// Only a real jsonb column shows what a label may not hold (SATL-150).
const url = process.env.DATABASE_URL_TEST!;
const database = createDatabase(url, { pingTimeoutMs: 2000 });

beforeAll(async () => {
  await runMigrations(url);
  await database.db.execute(sql`TRUNCATE samples`);
});

afterAll(async () => {
  await database.db.execute(sql`TRUNCATE samples`);
  await database.shutdown();
});

const SHA = "08679beff57e82e4749793b73bd7337bfeb796e8";
// Written as JSON escapes, so the wire bytes are what a service would really send.
const UNSTORABLE = {
  nul: String.raw`1\u0000`,
  "high-surrogate": String.raw`1\ud800`,
  "low-surrogate": String.raw`\udc00`,
};
const body = (version: string, sha: string) =>
  `{"status":"ok","version":"${version}","sha":"${sha}"}`;

describe("an identity string jsonb refuses (SATL-150)", () => {
  test("costs only itself: every target's samples are still written", async () => {
    const bodies: Record<string, string> = { good: body("1.4.0", SHA) };
    for (const [name, bad] of Object.entries(UNSTORABLE)) {
      bodies[`bad-version-${name}`] = body(bad, SHA);
      bodies[`bad-sha-${name}`] = body("1.4.0", bad);
    }
    // A surrogate pair and other control characters are storable, so they stay as sent.
    bodies.odd = body("1\\ud83d\\ude00\\u0001", SHA);
    const targets = Object.keys(bodies).map((name) => ({ name, url: `http://${name}:1/healthz` }));
    const collector = createProbeCollector(
      { PROBE_TARGETS: JSON.stringify(targets) },
      {
        fetch: async (u) =>
          new Response(bodies[new URL(u).hostname], {
            headers: { "content-type": "application/json" },
          }),
      },
    );

    const task = collectorTask(collector, {
      insertSamples: (b) => insertSamples(database.db, b),
      onTouched: () => {},
    });
    expect(await task.run(new AbortController().signal)).toMatchObject({
      status: "ok",
      // A state and a latency per target: nothing was dropped with the bad string.
      samplesWritten: targets.length * 2,
    });

    const labelsOf = async (subject: string) => {
      const row = await latestSample(database.db, subject, PROBE_METRIC.state);
      expect(row?.value, subject).toBe(PROBE_STATE_CODES.healthy);
      return row?.labels;
    };
    expect(await labelsOf("good")).toEqual({ version: "1.4.0", sha: SHA });
    expect(await labelsOf("odd")).toEqual({ version: "1\u{1F600}\u0001", sha: SHA });
    for (const name of Object.keys(UNSTORABLE)) {
      expect(await labelsOf(`bad-version-${name}`)).toEqual({ sha: SHA });
      expect(await labelsOf(`bad-sha-${name}`)).toEqual({ version: "1.4.0" });
    }
  });
});

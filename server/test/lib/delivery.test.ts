import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DELIVERY_STATE_CODES, deployAgeBand, type DeliveryBoard } from "@satlink/shared";
import { DeliveryMatrix, matrixToSamples } from "../../src/collector/collectors/ledger/matrix";
import { attentionPairs, buildDelivery, ledgerGate } from "../../src/delivery/build";
import type { DeliveryRun, StateRun } from "../../src/delivery/read";
import { collectorStatus } from "../support";

const NOW = new Date("2026-11-10T12:00:00.000Z");
const DAY = 86_400_000;

/** The collector's own samples of a fixture matrix, as the store would hand them back. */
function runOf(fixture: string): DeliveryRun {
  const matrix = DeliveryMatrix.parse(
    JSON.parse(readFileSync(join(import.meta.dir, "fixtures/ledger", fixture), "utf8")),
  );
  const result = matrixToSamples(matrix, NOW);
  if (!("samples" in result)) throw new Error(result.unavailable);
  return {
    ts: NOW,
    rows: result.samples.map((s) => ({
      subject: s.subject,
      metric: s.metric,
      value: s.value,
      labels: s.labels ?? null,
    })),
  };
}

const statuses = (over: Parameters<typeof collectorStatus>[1] = {}) =>
  new Map([["ledger", collectorStatus("ledger", { finishedAt: NOW, ...over })]]);

function build(run: DeliveryRun | null, runs = new Map<string, StateRun>()) {
  return buildDelivery(ledgerGate(statuses(), run), run, runs, NOW);
}

function boardOf(run: DeliveryRun, runs?: Map<string, StateRun>): DeliveryBoard {
  const { board } = build(run, runs);
  if (board.kind !== "value") throw new Error(board.kind);
  return board.value;
}

const pair = (service: string, env: string, state: keyof typeof DELIVERY_STATE_CODES) => ({
  subject: `${service}:${env}`,
  metric: "delivery_state",
  value: DELIVERY_STATE_CODES[state],
  labels: { service, env },
});
const of = (service: string, metric: string, value: number) => ({
  subject: service,
  metric,
  value,
  labels: { service },
});

describe("deploy age bands", () => {
  test("amber from 30 days and red from 90, both inclusive", () => {
    expect(deployAgeBand(30 * DAY - 1)).toBe("recent");
    expect(deployAgeBand(30 * DAY)).toBe("amber");
    expect(deployAgeBand(90 * DAY - 1)).toBe("amber");
    expect(deployAgeBand(90 * DAY)).toBe("red");
  });
});

describe("buildDelivery", () => {
  test("what the collector stored of a mixed matrix becomes rows, drift and attention", () => {
    const run = runOf("matrix-mixed.json");
    const board = boardOf(run);
    expect(board.services).toBe(board.rows.length);
    expect(board.comparable).toBeLessThan(board.services);
    // A service that cannot be compared is never in step.
    for (const row of board.rows) {
      const prodSeen = row.prod.kind === "state" && row.prod.version !== null;
      if (!prodSeen) expect(row.drift).toEqual({ kind: "not_comparable" });
    }
    expect(board.attention.map((a) => a.state)).toContain("claimed_not_confirmed");
    expect(attentionPairs(run).length).toBe(board.attention.length);
  });

  test("attention is worst first, rows follow it and then the longest wait", () => {
    const s = (ageDays: number) => Math.floor(NOW.getTime() / 1000) - ageDays * 86_400;
    const board = boardOf({
      ts: NOW,
      rows: [
        pair("calm", "prod", "observed"),
        pair("new-wait", "prod", "observed"),
        of("new-wait", "delivery_releases_ahead", 1),
        of("new-wait", "delivery_ahead_since_ts", s(1)),
        pair("old-wait", "prod", "observed"),
        pair("old-wait", "dev", "observed"),
        of("old-wait", "delivery_releases_ahead", 2),
        of("old-wait", "delivery_ahead_since_ts", s(6)),
        pair("undated", "prod", "observed"),
        of("undated", "delivery_releases_ahead", 1),
        pair("quiet", "prod", "stopped_reporting"),
        pair("broken", "prod", "failed"),
        pair("broken", "staging", "unreachable"),
      ],
    });
    expect(board.rows.map((r) => r.service)).toEqual([
      "broken",
      "quiet",
      "old-wait",
      "new-wait",
      "undated",
      "calm",
    ]);
    expect(board.attention.map((a) => `${a.service}:${a.env}`)).toEqual([
      "broken:prod",
      "broken:staging",
      "quiet:prod",
    ]);
    expect(board.longestWait?.service).toBe("old-wait");
    expect(board.undatedAhead).toBe(1);
    expect(board.ahead).toBe(3);
  });

  test("a pair with no record or a deploy with no sample is named, never filled in", () => {
    const [row] = boardOf({ ts: NOW, rows: [pair("solo", "prod", "not_probed")] }).rows;
    expect(row).toEqual({
      service: "solo",
      prod: { kind: "state", state: "not_probed", version: null },
      dev: { kind: "no_record" },
      drift: { kind: "not_comparable" },
      lastDeploy: { kind: "none" },
    });
  });

  test("a report dated ahead of the clock is not a deploy", () => {
    const later = NOW.getTime() / 1000 + 60;
    const [row] = boardOf({
      ts: NOW,
      rows: [pair("a", "prod", "observed"), of("a", "delivery_last_reported_deploy_ts", later)],
    }).rows;
    expect(row!.lastDeploy.kind).toBe("future");
  });

  test("an undated attention pair is at least as old as the run", () => {
    const [item] = boardOf({ ts: NOW, rows: [pair("a", "prod", "failed")] }).attention;
    expect(item!.since).toEqual({ at: NOW.toISOString(), exact: false });
  });

  test("an unreadable source hides the board and never reads as empty", () => {
    const run = runOf("matrix-mixed.json");
    const failed = ledgerGate(statuses({ run: "unavailable" }), run);
    expect(buildDelivery(failed, run, new Map(), NOW).board).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
      lastGoodAt: NOW.toISOString(),
    });
    expect(buildDelivery(ledgerGate(new Map(), run), run, new Map(), NOW).board).toMatchObject({
      kind: "not_wired",
    });
    expect(build(null).board).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });

  test("an unknown code or no environment keyed prod is unrecognised, not a board of dashes", () => {
    const unknown = { ...pair("a", "prod", "observed"), value: 99 };
    const elsewhere = pair("a", "production", "observed");
    for (const rows of [[unknown], [elsewhere]]) {
      expect(build({ ts: NOW, rows }).board).toMatchObject({
        kind: "unavailable",
        reason: "unrecognised_value",
      });
    }
  });
});

// The SYNTHETIC delivery board for screenshots and the mock API: invented service names, states and
// versions, nothing copied from a real ledger (see seed.ts).
import type {
  DeliveryBoard,
  DeliveryEnvCell,
  DeliveryResponse,
  DeliveryRow,
  DeliveryState,
} from "@satlink/shared";

export const DELIVERY_SCENARIOS = ["value", "quiet", "stale", "unavailable", "not_wired"] as const;
export type DeliveryScenario = (typeof DELIVERY_SCENARIOS)[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const cell = (state: DeliveryState, version: string | null = null): DeliveryEnvCell => ({
  kind: "state",
  state,
  version,
});

function board(now: Date): DeliveryBoard {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const reported = (ms: number) => ({ kind: "reported", at: ago(ms) }) as const;
  const unprobed = { dev: cell("not_probed"), drift: { kind: "not_comparable" } } as const;

  const rows: DeliveryRow[] = [
    {
      service: "svc-charlie",
      prod: cell("failed", "0.20.0"),
      dev: cell("observed", "0.21.0"),
      drift: { kind: "ahead", releases: 1, since: ago(3 * HOUR) },
      lastDeploy: reported(3 * HOUR),
    },
    {
      service: "svc-echo",
      prod: cell("observed", "1.30.0"),
      dev: cell("claimed_not_confirmed", "1.30.0"),
      drift: { kind: "in_step" },
      lastDeploy: reported(40 * 60_000),
    },
    {
      service: "svc-alpha",
      prod: cell("observed", "1.13.0"),
      dev: cell("observed", "1.14.0"),
      drift: { kind: "ahead", releases: 1, since: ago(6 * DAY + HOUR) },
      lastDeploy: reported(6 * DAY + HOUR),
    },
    {
      service: "svc-bravo",
      prod: cell("observed", "4.62.0"),
      dev: cell("observed", "4.64.0"),
      drift: { kind: "ahead", releases: 2, since: ago(DAY + 2 * HOUR) },
      lastDeploy: reported(21 * HOUR),
    },
    {
      service: "svc-delta",
      prod: cell("observed", "0.17.0"),
      ...unprobed,
      lastDeploy: reported(2 * HOUR),
    },
    {
      service: "svc-foxtrot",
      prod: cell("observed", "0.33.1"),
      ...unprobed,
      lastDeploy: reported(41 * DAY),
    },
    {
      service: "svc-golf",
      prod: cell("observed", "1.9.1"),
      ...unprobed,
      lastDeploy: reported(97 * DAY),
    },
    {
      service: "svc-hotel",
      prod: cell("never_observed"),
      dev: { kind: "no_record" },
      drift: { kind: "not_comparable" },
      lastDeploy: { kind: "none" },
    },
  ];

  return {
    services: rows.length,
    comparable: 4,
    ahead: 3,
    longestWait: { service: "svc-alpha", devVersion: "1.14.0", since: ago(6 * DAY + HOUR) },
    undatedAhead: 0,
    attention: [
      {
        service: "svc-charlie",
        env: "prod",
        state: "failed",
        version: "0.20.0",
        since: { at: ago(3 * HOUR), exact: true },
      },
      {
        service: "svc-echo",
        env: "dev",
        state: "claimed_not_confirmed",
        version: "1.30.0",
        since: { at: ago(40 * 60_000), exact: true },
      },
    ],
    rows,
  };
}

/** The same estate with nothing to attend to. */
function quiet(now: Date): DeliveryBoard {
  const full = board(now);
  const rows = full.rows.filter((r) => !full.attention.some((a) => a.service === r.service));
  return { ...full, services: rows.length, comparable: 2, ahead: 2, attention: [], rows };
}

export function syntheticDelivery(
  scenario: DeliveryScenario,
  now: Date = new Date(),
): DeliveryResponse {
  const generatedAt = now.toISOString();
  const asOf = new Date(now.getTime() - 60_000).toISOString();
  const value = (v: DeliveryBoard, stale = false): DeliveryResponse => ({
    generatedAt,
    board: { kind: "value", source: "ledger", asOf, stale, value: v },
  });
  switch (scenario) {
    case "value":
      return value(board(now));
    case "quiet":
      return value(quiet(now));
    case "stale":
      return value(board(now), true);
    case "unavailable":
      return {
        generatedAt,
        board: {
          kind: "unavailable",
          source: "ledger",
          reason: "collector_unavailable",
          asOf,
          stale: false,
          lastGoodAt: new Date(now.getTime() - HOUR).toISOString(),
        },
      };
    case "not_wired":
      return {
        generatedAt,
        board: { kind: "not_wired", ticket: "SATL-22", note: "collector ledger is not registered" },
      };
  }
}

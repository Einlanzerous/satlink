// The SYNTHETIC alerts board for screenshots and the mock API: invented service names and times,
// no real incident, destination or message. Nothing here was read from an estate.
import type { AlertEvent, AlertIncident, AlertsResponse, PostState } from "@satlink/shared";

export const ALERTS_SCENARIOS = [
  "configured",
  "not_configured",
  "empty",
  "detection_stopped",
  "unknown_signal",
] as const;
export type AlertsScenario = (typeof ALERTS_SCENARIOS)[number];

const MIN = 60_000;

const posted = (at: string): PostState => ({ kind: "posted", at });
const down = (subject: string, at: string, post: PostState, cause = "unhealthy"): AlertEvent => ({
  kind: "detected",
  at,
  text: `DOWN: ${subject} is failing: ${cause}. Failing since at least ${at.slice(0, 10)} ${at.slice(11, 16)} UTC.`,
  post,
});
const up = (subject: string, at: string, minutes: number, post: PostState): AlertEvent => ({
  kind: "resolved",
  at,
  text: `RECOVERED: ${subject} is healthy again. Down about ${minutes} min, ending ${at.slice(0, 10)} ${at.slice(11, 16)} UTC.`,
  post,
});

function incidents(now: Date): AlertIncident[] {
  const ago = (m: number) => new Date(now.getTime() - m * MIN).toISOString();
  return [
    {
      id: "00000000-0000-4000-8000-000000000001",
      subject: "svc-bravo",
      signal: "probe",
      state: "open",
      openedAt: ago(34),
      resolvedAt: null,
      events: [down("svc-bravo", ago(31), posted(ago(30)), "unhealthy (http-503)")],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      subject: "svc-delta",
      signal: "container",
      state: "resolved",
      openedAt: ago(200),
      resolvedAt: ago(150),
      events: [
        down("svc-delta", ago(197), posted(ago(196))),
        up("svc-delta", ago(150), 50, {
          kind: "owed",
          failures: 3,
          lastFailedAt: ago(2),
        }),
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      subject: "svc-echo",
      signal: "reach",
      state: "resolved",
      openedAt: ago(2_900),
      resolvedAt: ago(2_850),
      events: [
        down("svc-echo", ago(2_897), { kind: "gave_up", at: ago(1_457) }, "unreachable (timeout)"),
        up("svc-echo", ago(2_850), 50, posted(ago(2_849))),
      ],
    },
  ];
}

export function syntheticAlerts(scenario: AlertsScenario, now: Date = new Date()): AlertsResponse {
  const ago = (m: number) => new Date(now.getTime() - m * MIN).toISOString();
  const list = incidents(now);
  const base: AlertsResponse = {
    generatedAt: now.toISOString(),
    evaluator: {
      kind: "value",
      source: "alerts-evaluate",
      asOf: ago(0.3),
      stale: false,
      value: { open: 1 },
    },
    channels: {
      catenary: {
        kind: "configured",
        lastPostOkAt: ago(30),
        poster: {
          kind: "value",
          source: "alerts-post",
          asOf: ago(0.2),
          stale: false,
          value: { owed: 1 },
        },
      },
      directPush: {
        kind: "not_wired",
        ticket: "SATL-9",
        note: "Nothing reaches a phone except through Catenary.",
      },
      offBoxHeartbeat: {
        kind: "not_wired",
        ticket: "SATL-11",
        note: "Nothing outside this server notices when it goes quiet.",
      },
      switchyardFiling: {
        kind: "not_wired",
        ticket: "SATL-9",
        note: "Incidents do not file tickets.",
      },
    },
    rules: [
      {
        severity: "err",
        when: "One of the 24 watched services fails 3 checks in a row (its health probe, its reachability check, its container healthcheck or its container's run state).",
        goesTo: "Catenary, as a direct message from the satlink bot",
        how: "Posted once when it opens and once after 2 good checks in a row. A failed post is retried with the same message id for 24 hours. Nothing pages.",
      },
    ],
    incidents: list,
    moreIncidents: false,
  };
  switch (scenario) {
    case "configured":
      return base;
    case "not_configured":
      return {
        ...base,
        channels: { ...base.channels, catenary: { kind: "not_configured" } },
        incidents: list.map((i) => ({
          ...i,
          events: i.events.map((e) => ({
            ...e,
            post: { kind: "owed", failures: 0, lastFailedAt: null },
          })),
        })),
      };
    case "empty":
      return {
        ...base,
        evaluator: { ...base.evaluator, value: { open: 0 } } as AlertsResponse["evaluator"],
        channels: {
          ...base.channels,
          catenary: {
            kind: "configured",
            lastPostOkAt: null,
            poster: {
              kind: "value",
              source: "alerts-post",
              asOf: ago(0.2),
              stale: false,
              value: { owed: 0 },
            },
          },
        },
        incidents: [],
      };
    case "detection_stopped":
      return {
        ...base,
        evaluator: {
          kind: "unavailable",
          source: "alerts-evaluate",
          reason: "collector_stale",
          asOf: ago(17),
          stale: true,
        },
      };
    case "unknown_signal":
      return {
        ...base,
        incidents: list.map((i, n) => (n === 0 ? { ...i, signal: "from-a-newer-server" } : i)),
      };
  }
}

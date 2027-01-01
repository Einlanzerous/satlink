// The SYNTHETIC alerts board for screenshots and the mock API: invented service names and times,
// no real incident, destination or message. Nothing here was read from an estate.
import type {
  AlertEvent,
  AlertIncident,
  AlertsResponse,
  AlertWarning,
  PostState,
} from "@satlink/shared";

export const ALERTS_SCENARIOS = [
  "configured",
  "not_configured",
  "empty",
  "detection_stopped",
  "unknown_signal",
  "quiet",
  "warning",
  "warning_stale",
  "warning_no_reading",
] as const;
export type AlertsScenario = (typeof ALERTS_SCENARIOS)[number];

const MIN = 60_000;

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** The shape SATL-214 will post: state first, cause and local time, a link. Never a real host. */
const downNew = (
  id: string,
  subject: string,
  openedAt: string,
  at: string,
  post: PostState,
  cause: string,
): AlertEvent => ({
  kind: "detected",
  at,
  text: `🔴 ${subject} is DOWN\n${cause} · since ${hhmm(openedAt)}\nhttps://satlink.example/alerts#incident-${id}`,
  post,
});
const upNew = (
  id: string,
  subject: string,
  openedAt: string,
  at: string,
  minutes: number,
  post: PostState,
): AlertEvent => ({
  kind: "resolved",
  at,
  text: `🟢 ${subject} RECOVERED · down ${minutes} min\n${hhmm(openedAt)} → ${hhmm(at)}\nhttps://satlink.example/alerts#incident-${id}`,
  post,
});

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
      events: [
        downNew(
          "00000000-0000-4000-8000-000000000001",
          "svc-bravo",
          ago(34),
          ago(31),
          posted(ago(30)),
          "Unreachable (connect error)",
        ),
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      subject: "svc-delta",
      signal: "container",
      state: "resolved",
      openedAt: ago(200),
      resolvedAt: ago(150),
      events: [
        downNew(
          "00000000-0000-4000-8000-000000000002",
          "svc-delta",
          ago(200),
          ago(197),
          posted(ago(196)),
          "Container healthcheck unhealthy",
        ),
        upNew("00000000-0000-4000-8000-000000000002", "svc-delta", ago(200), ago(150), 50, {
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
    {
      id: "00000000-0000-4000-8000-000000000004",
      subject: "svc-alpha",
      signal: "container",
      state: "resolved",
      openedAt: ago(7_300),
      resolvedAt: ago(7_291),
      events: [
        down("svc-alpha", ago(7_297), posted(ago(7_296))),
        up("svc-alpha", ago(7_291), 9, posted(ago(7_290))),
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000005",
      subject: "svc-charlie",
      signal: "probe",
      state: "resolved",
      openedAt: ago(26_000),
      resolvedAt: ago(25_997),
      events: [
        down("svc-charlie", ago(25_999), posted(ago(25_998))),
        up("svc-charlie", ago(25_997), 3, posted(ago(25_996))),
      ],
    },
  ];
}

const WARN_PROBLEMS = [
  { setting: "DRYDOCK_BASE_URL", problem: "unreachable" as const },
  { setting: "DRYDOCK_READ_TOKEN", problem: "token_refused" as const },
];

/** Invented service and feature names, the shape of a real warning without any real value. */
function warnings(now: Date): AlertWarning[] {
  const ago = (m: number) => new Date(now.getTime() - m * MIN).toISOString();
  const opened = (at: string) =>
    `WARNING: svc-foxtrot is up, but its drydock feature reports a problem: DRYDOCK_BASE_URL unreachable, DRYDOCK_READ_TOKEN token_refused. Since at least ${at.slice(0, 10)} ${at.slice(11, 16)} UTC.`;
  return [
    {
      id: "00000000-0000-4000-8000-0000000000a1",
      service: "svc-foxtrot",
      feature: "drydock",
      state: "open",
      openedAt: ago(42),
      resolvedAt: null,
      ending: null,
      reading: {
        kind: "reading",
        asOf: ago(0.5),
        stale: false,
        state: "warn",
        problems: WARN_PROBLEMS,
        more: 1,
      },
      events: [
        {
          kind: "detected",
          at: ago(39),
          text: opened(ago(42)),
          post: posted(ago(38)),
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-0000000000a2",
      service: "svc-golf",
      feature: "drydock",
      state: "resolved",
      openedAt: ago(900),
      resolvedAt: ago(880),
      ending: "fixed",
      reading: null,
      events: [
        {
          kind: "detected",
          at: ago(897),
          text: opened(ago(900)).replace("svc-foxtrot", "svc-golf"),
          post: posted(ago(896)),
        },
        {
          kind: "resolved",
          at: ago(880),
          text: `CLEARED: svc-golf's drydock feature is fine again. Warned about 20 min, from ${ago(900).slice(0, 16).replace("T", " ")} UTC to ${ago(880).slice(0, 16).replace("T", " ")} UTC.`,
          post: posted(ago(879)),
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-0000000000a3",
      service: "svc-hotel",
      feature: "drydock",
      state: "resolved",
      openedAt: ago(3_000),
      resolvedAt: ago(2_990),
      ending: "retired",
      reading: null,
      events: [
        {
          kind: "detected",
          at: ago(2_997),
          text: opened(ago(3_000)).replace("svc-foxtrot", "svc-hotel"),
          post: posted(ago(2_996)),
        },
        {
          kind: "resolved",
          at: ago(2_990),
          text: "CLOSED: svc-hotel's drydock warning is no longer watched; it was not confirmed fixed.",
          post: posted(ago(2_989)),
        },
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
    summary: {
      watched: 48,
      recoveryChecks: 2,
      week: {
        since: ago(7 * 24 * 60),
        spans: list
          .filter((i) => Date.parse(i.resolvedAt ?? i.openedAt) > now.getTime() - 7 * 24 * 60 * MIN)
          .map((i) => ({ openedAt: i.openedAt, resolvedAt: i.resolvedAt })),
        truncated: false,
      },
    },
    rules: [
      {
        severity: "err",
        when: "One of the 24 watched services fails 3 checks in a row (its health probe, its reachability check, its container healthcheck or its container's run state).",
        goesTo: "Catenary, as a direct message from the satlink bot",
        how: "Posted once when it opens and once after 2 good checks in a row. A failed post is retried with the same message id for 24 hours. Nothing pages.",
      },
      {
        severity: "warn",
        when: "A service is up, but an optional feature it reports on (today Switchyard's Drydock) says it is misconfigured on 3 checks in a row. The service stays healthy everywhere else.",
        goesTo: "Catenary, as a direct message from the satlink bot",
        how: "Posted once as a warning and once after 2 good readings in a row. Kept apart from outages and not counted as an open alert. A service that stops saying neither opens nor clears it.",
      },
    ],
    incidents: list,
    moreIncidents: false,
    warnings: {
      incidents: [],
      more: false,
      watched: [
        {
          service: "svc-foxtrot",
          feature: "drydock",
          last: { kind: "reported", asOf: ago(0.5), stale: false, state: "ok" },
        },
      ],
    },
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
    case "quiet": {
      // Everything recovered: the healthy state of the strip, history still listed.
      const resolved = list.filter((i) => i.state === "resolved");
      return {
        ...base,
        evaluator: { ...base.evaluator, value: { open: 0 } } as AlertsResponse["evaluator"],
        incidents: resolved,
        summary: {
          ...base.summary,
          week: {
            ...base.summary.week,
            spans: resolved
              .filter((i) => Date.parse(i.resolvedAt!) > now.getTime() - 7 * 24 * 60 * MIN)
              .map((i) => ({ openedAt: i.openedAt, resolvedAt: i.resolvedAt })),
          },
        },
      };
    }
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
        summary: { ...base.summary, week: { ...base.summary.week, spans: [] } },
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
    case "warning":
      return {
        ...base,
        warnings: {
          incidents: warnings(now),
          more: false,
          watched: [
            {
              service: "svc-foxtrot",
              feature: "drydock",
              last: { kind: "reported", asOf: ago(0.5), stale: false, state: "warn" },
            },
          ],
        },
      };
    case "warning_stale": {
      const open = warnings(now)[0]!;
      return {
        ...base,
        warnings: {
          incidents: [
            {
              ...open,
              reading: {
                kind: "reading",
                asOf: ago(95),
                stale: true,
                state: "warn",
                problems: WARN_PROBLEMS,
                more: 1,
              },
            },
          ],
          more: false,
          watched: [
            {
              service: "svc-foxtrot",
              feature: "drydock",
              last: { kind: "reported", asOf: ago(95), stale: true, state: "warn" },
            },
          ],
        },
      };
    }
    case "warning_no_reading":
      return {
        ...base,
        warnings: {
          incidents: [{ ...warnings(now)[0]!, reading: { kind: "no_reading" } }],
          more: false,
          watched: [
            { service: "svc-foxtrot", feature: "drydock", last: { kind: "never_reported" } },
          ],
        },
      };
    case "unknown_signal":
      return {
        ...base,
        incidents: list.map((i, n) => (n === 0 ? { ...i, signal: "from-a-newer-server" } : i)),
      };
  }
}

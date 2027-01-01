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

// The post texts mirror server/src/alerts/judge.ts, features.ts and clock-text.ts (SATL-214,
// SATL-220): Chicago time, a short date, no link. Mirrored, not imported: the client never reaches
// into the server package. A change to those builders means a change here.
const ZONE = "America/Chicago";
const chicago = (iso: string, opts: Intl.DateTimeFormatOptions): Record<string, string> =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, ...opts })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
const localTime = (iso: string) => {
  const p = chicago(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${p.hour}:${p.minute}`;
};
const localDay = (iso: string) => {
  const p = chicago(iso, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${p.year}-${p.month}-${p.day}`;
};
const localStamp = (iso: string) => {
  const p = chicago(iso, { month: "short", day: "numeric" });
  return `${p.month} ${p.day} ${localTime(iso)}`;
};
const localSpan = (from: string, to: string) =>
  localDay(from) === localDay(to)
    ? `${localStamp(from)} → ${localTime(to)}`
    : `${localStamp(from)} → ${localStamp(to)}`;
const minutesBetween = (from: string, to: string) =>
  Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / MIN));

const posted = (at: string): PostState => ({
  kind: "posted",
  at,
  threadUrl: "https://catenary.example.com/#/c/00000000-0000-4000-8000-0000000000c1",
});
const down = (
  subject: string,
  openedAt: string,
  at: string,
  post: PostState,
  cause = "Unhealthy",
): AlertEvent => ({
  kind: "detected",
  at,
  text: `🔴 ${subject} is DOWN\n${cause} · since ${localStamp(openedAt)}`,
  post,
});
const up = (subject: string, openedAt: string, at: string, post: PostState): AlertEvent => ({
  kind: "resolved",
  at,
  text: `🟢 ${subject} RECOVERED · down ${minutesBetween(openedAt, at)} min\n${localSpan(openedAt, at)}`,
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
      events: [down("svc-bravo", ago(34), ago(31), posted(ago(30)), "Unreachable (connect error)")],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      subject: "svc-delta",
      signal: "container",
      state: "resolved",
      openedAt: ago(200),
      resolvedAt: ago(150),
      events: [
        down("svc-delta", ago(200), ago(197), posted(ago(196)), "Container healthcheck unhealthy"),
        up("svc-delta", ago(200), ago(150), {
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
        down(
          "svc-echo",
          ago(2_900),
          ago(2_897),
          { kind: "gave_up", at: ago(1_457) },
          "Unreachable (timeout)",
        ),
        up("svc-echo", ago(2_900), ago(2_850), posted(ago(2_849))),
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
        down("svc-alpha", ago(7_300), ago(7_297), posted(ago(7_296))),
        up("svc-alpha", ago(7_300), ago(7_291), posted(ago(7_290))),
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
        down("svc-charlie", ago(26_000), ago(25_999), posted(ago(25_998))),
        up("svc-charlie", ago(26_000), ago(25_997), posted(ago(25_996))),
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
  const opened = (service: string, at: string) =>
    `🟡 ${service} drydock warning\nDRYDOCK_BASE_URL unreachable, DRYDOCK_READ_TOKEN token_refused, and 1 more not named · since ${localStamp(at)}`;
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
          text: opened("svc-foxtrot", ago(42)),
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
          text: opened("svc-golf", ago(900)),
          post: posted(ago(896)),
        },
        {
          kind: "resolved",
          at: ago(880),
          text: `🟢 svc-golf drydock cleared · warned ${minutesBetween(ago(900), ago(880))} min
${localSpan(ago(900), ago(880))}`,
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
          text: opened("svc-hotel", ago(3_000)),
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

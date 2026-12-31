import type {
  AlertEvent,
  AlertIncident,
  AlertRule,
  AlertsResponse,
  AlertWarning,
  WarningReading,
  WatchedFeature,
  CatenaryChannel,
  FeatureProblem,
  NotWired,
  PostState,
} from "@satlink/shared";
import { formatDuration, formatTime } from "./format";
import { assertNever, describeReading, staleAsOf } from "./reading";

// The words and tones of the Alerts board, in one place so each union is interpreted once and a new
// kind stops compiling here (invariant 16).

export type Tone = "ok" | "info" | "warn" | "bad" | "neutral";

/** The reading a signal names. Anything else is said in words, never guessed at. */
const KNOWN_SIGNALS = {
  probe: "its health probe",
  reach: "its reachability check",
  container: "its container healthcheck",
  state: "its container's run state",
  migrated: "the earlier alert log (carried over)",
} as const;
type KnownSignal = keyof typeof KNOWN_SIGNALS;

const isKnown = (signal: string): signal is KnownSignal => Object.hasOwn(KNOWN_SIGNALS, signal);

/** How an incident was seen. A signal from a newer server is named as unknown, with its text bounded. */
export function signalText(signal: string): string {
  if (isKnown(signal)) return KNOWN_SIGNALS[signal];
  const shown = signal.length > 32 ? `${signal.slice(0, 32)}…` : signal;
  return `a signal this build does not know ("${shown}")`;
}

export interface PostMark {
  tone: Tone;
  label: string;
  detail: string;
}

/** What became of one message. Exhaustive: a new state is a compile error. */
export function postMark(post: PostState): PostMark {
  switch (post.kind) {
    case "posted":
      // Not green: that a message went out says nothing about the service's health.
      return { tone: "info", label: "Posted", detail: formatTime(post.at) };
    case "owed": {
      const tries =
        post.failures === 0
          ? "Not sent yet."
          : `${post.failures} ${post.failures === 1 ? "try" : "tries"} failed${
              post.lastFailedAt === null ? "" : `, the last at ${formatTime(post.lastFailedAt)}`
            }. Retrying.`;
      return { tone: "warn", label: "Not delivered", detail: tries };
    }
    case "gave_up":
      return {
        tone: "bad",
        label: "Never delivered",
        detail: `Retried for 24 hours and dropped at ${formatTime(post.at)}.`,
      };
    default:
      return assertNever(post);
  }
}

/** What the event was about, in the words of a person reading the log. */
export function eventLabel(kind: AlertEvent["kind"]): string {
  switch (kind) {
    case "detected":
      return "Down";
    case "resolved":
      return "Recovered";
    default:
      return assertNever(kind);
  }
}

/** How long an incident lasted or has lasted, from its own times. */
export function incidentDuration(i: AlertIncident, now: number): string {
  const end = i.resolvedAt === null ? now : Date.parse(i.resolvedAt);
  return formatDuration(Math.max(0, (end - Date.parse(i.openedAt)) / 1000));
}

export function incidentTitle(i: AlertIncident): string {
  switch (i.state) {
    case "open":
      return `Down since ${formatTime(i.openedAt)}, ${signalText(i.signal)}`;
    case "resolved":
      return `Down at ${formatTime(i.openedAt)}, ${signalText(i.signal)}`;
    default:
      return assertNever(i.state);
  }
}

export interface ChannelCard {
  id: string;
  name: string;
  tone: Tone;
  state: string;
  body: string;
  meta: string;
  /** Dashed edge: nothing was observed or nothing exists, so the chip is not a verdict. */
  unknown: boolean;
}

function notWiredCard(id: string, name: string, r: NotWired): ChannelCard {
  return {
    id,
    name,
    tone: "neutral",
    state: "Not wired",
    body: r.note,
    meta: `wired by ${r.ticket}`,
    unknown: true,
  };
}

const CATENARY = "Catenary direct message";
const CATENARY_BODY =
  "Each failure and each recovery is sent as a direct message from the satlink bot. Catenary has no push yet, so it is seen when a client is open.";

/** The Catenary card. Exhaustive over the channel kind and the poster's reading. */
export function catenaryCard(c: CatenaryChannel): ChannelCard {
  switch (c.kind) {
    case "not_configured":
      return {
        id: "catenary",
        name: CATENARY,
        tone: "neutral",
        state: "Not configured",
        body: "Incidents are recorded and listed here. Nothing is sent to Catenary until it is set up.",
        meta: "no messages sent",
        unknown: true,
      };
    case "configured": {
      const last =
        c.lastPostOkAt === null
          ? "no post has got through yet"
          : `last post: ${formatTime(c.lastPostOkAt)}`;
      const poster = c.poster;
      switch (poster.kind) {
        case "value": {
          const behind = poster.value.owed > 0;
          const stale = staleAsOf(poster);
          return {
            id: "catenary",
            name: CATENARY,
            tone: behind ? "warn" : "ok",
            state: behind ? "Behind" : "Ready",
            body: behind
              ? `${poster.value.owed} ${poster.value.owed === 1 ? "message is" : "messages are"} waiting to be delivered. ${CATENARY_BODY}`
              : CATENARY_BODY,
            meta: stale === null ? last : `${last} · stale, as of ${formatTime(stale)}`,
            unknown: false,
          };
        }
        case "unavailable": {
          const failing = poster.reason === "collector_error";
          return {
            id: "catenary",
            name: CATENARY,
            tone: failing ? "bad" : "neutral",
            state: failing ? "Failing" : "Unavailable",
            body: describeReading(poster).detail,
            meta: last,
            unknown: !failing,
          };
        }
        case "not_wired":
          return {
            id: "catenary",
            name: CATENARY,
            tone: "neutral",
            state: "Not wired",
            body: describeReading(poster).detail,
            meta: last,
            unknown: true,
          };
        default:
          return assertNever(poster);
      }
    }
    default:
      return assertNever(c);
  }
}

/** The four channel cards, in the design's order. */
export function channelCards(channels: AlertsResponse["channels"]): ChannelCard[] {
  return [
    catenaryCard(channels.catenary),
    notWiredCard("direct-push", "Direct push", channels.directPush),
    notWiredCard("switchyard", "Switchyard filing", channels.switchyardFiling),
    notWiredCard("heartbeat", "Off-box heartbeat", channels.offBoxHeartbeat),
  ];
}

/** The rule's severity chip. A Record over the union, so a second group is a compile error until worded. */
export const SEVERITY_CHIP: Record<AlertRule["severity"], { label: string; tone: Tone }> = {
  err: { label: "ERR", tone: "bad" },
  warn: { label: "WARN", tone: "warn" },
};

const PROBLEM_WORDS: Record<FeatureProblem["problem"], string> = {
  missing: "is missing",
  malformed: "is malformed",
  unreachable: "is unreachable",
  token_refused: "token was refused",
};

/** The problems of a reading in words: setting names and the four fixed words, nothing else. */
export function problemWords(r: Extract<WarningReading, { kind: "reading" }>): string {
  if (r.state === "ok") return "It now reports no problem.";
  const named = r.problems.map((p) => `${p.setting} ${PROBLEM_WORDS[p.problem]}`);
  if (named.length === 0) return "It reports a problem it did not name.";
  return `${named.join("; ")}${r.more > 0 ? `; and ${r.more} more not named` : ""}.`;
}

export interface WarningMark {
  tone: Tone;
  label: string;
  /** Said in words under the chip. */
  detail: string;
  /** Dashed edge: nothing confirms the state now, so the chip is not a verdict. */
  unknown: boolean;
}

/**
 * What an open warning's newest reading allows saying. A stale reading and no reading are each said
 * as such: neither is drawn as fine, and neither is dropped. Exhaustive over the reading kinds.
 */
export function warningMark(reading: WarningReading, now: number): WarningMark {
  switch (reading.kind) {
    case "reading": {
      const ago = formatDuration(Math.max(0, (now - Date.parse(reading.asOf)) / 1000));
      if (reading.stale) {
        return {
          tone: "warn",
          label: "Not confirmed",
          detail: `The last reading was ${ago} ago, at ${formatTime(reading.asOf)}. ${reading.state === "warn" ? "It reported a problem then." : "It reported no problem then."} Satlink has heard nothing since, so the warning stays open.`,
          unknown: true,
        };
      }
      return {
        tone: reading.state === "warn" ? "warn" : "ok",
        label: reading.state === "warn" ? "Warning" : "Reporting fine",
        detail:
          reading.state === "warn"
            ? `As of ${formatTime(reading.asOf)}.`
            : `As of ${formatTime(reading.asOf)}. It clears after 2 good readings in a row.`,
        unknown: false,
      };
    }
    case "no_reading":
      return {
        tone: "warn",
        label: "No reading",
        detail:
          "No reading of this feature is stored now, so the problems below are from when the warning opened.",
        unknown: true,
      };
    default:
      return assertNever(reading);
  }
}

/** How a resolved warning ended: a retired watch is never worded as a fix. */
export function endingText(ending: NonNullable<AlertWarning["ending"]>): string {
  switch (ending) {
    case "fixed":
      return "Cleared: the service reported the feature fine again.";
    case "retired":
      return "Closed: the watch was removed, so nothing confirmed a fix.";
    default:
      return assertNever(ending);
  }
}

/**
 * The chip of a resolved warning. Only a confirmed fix is green: a retired watch is neutral, since
 * nothing observed the feature fine. Taken from `ending` alone, never from the message text.
 */
export function endingMark(ending: NonNullable<AlertWarning["ending"]>): {
  tone: Tone;
  label: string;
} {
  switch (ending) {
    case "fixed":
      return { tone: "ok", label: "Resolved" };
    case "retired":
      return { tone: "neutral", label: "Closed" };
    default:
      return assertNever(ending);
  }
}

/** One listed feature's last word. Never drawn as fine unless it said so, recently. */
export function watchedMark(w: WatchedFeature, now: number): WarningMark {
  const last = w.last;
  switch (last.kind) {
    case "never_reported":
      return {
        tone: "neutral",
        label: "Never reported",
        detail: "No reading of this feature is stored. Satlink cannot tell whether it is fine.",
        unknown: true,
      };
    case "reported": {
      const ago = formatDuration(Math.max(0, (now - Date.parse(last.asOf)) / 1000));
      const said = last.state === "warn" ? "reported a problem" : "reported no problem";
      if (last.stale) {
        return {
          tone: "warn",
          label: "Not confirmed",
          detail: `Last ${said} ${ago} ago, at ${formatTime(last.asOf)}.`,
          unknown: true,
        };
      }
      return {
        tone: last.state === "warn" ? "warn" : "ok",
        label: last.state === "warn" ? "Warning" : "Fine",
        detail: `Last ${said} at ${formatTime(last.asOf)}.`,
        unknown: false,
      };
    }
    default:
      return assertNever(last);
  }
}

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
  restarts: "its container's restart count",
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
  /** The chip's words, glyph first: the glyph and the words carry it as well as the colour. */
  label: string;
  detail: string;
  /** Where the chip goes: the Catenary thread (SATL-221), or null for a chip that is only words. */
  href: string | null;
  /** The link's accessible name: it starts with the visible label and says what it opens. */
  hrefName: string | null;
}

/** Only a web link is followed: a value from the server is never put in an `href` unchecked. */
function webLink(raw: string | null): string | null {
  if (raw === null || !URL.canParse(raw)) return null;
  const { protocol } = new URL(raw);
  return protocol === "https:" || protocol === "http:" ? raw : null;
}

/** What became of one message. Exhaustive: a new state is a compile error. */
export function postMark(post: PostState): PostMark {
  switch (post.kind) {
    case "posted": {
      // Not green: that a message went out says nothing about the service's health. A link to the
      // thread, not to the message: Catenary has no permalink to one, so the name does not claim it.
      const label = `✓ Posted ${formatTime(post.at)}`;
      const href = webLink(post.threadUrl);
      return {
        tone: "info",
        label,
        detail: "",
        href,
        hrefName: href === null ? null : `${label}, opens the Catenary thread`,
      };
    }
    case "owed": {
      // Nothing has been tried yet (or nothing is configured to try): waiting, not failing.
      if (post.failures === 0) {
        return {
          tone: "warn",
          label: "Waiting to post",
          detail: "Not sent yet.",
          href: null,
          hrefName: null,
        };
      }
      return {
        tone: "bad",
        label: "✕ Not posted · retrying",
        detail: `${post.failures} ${post.failures === 1 ? "try" : "tries"} failed${
          post.lastFailedAt === null ? "" : `, the last at ${formatTime(post.lastFailedAt)}`
        }.`,
        href: null,
        hrefName: null,
      };
    }
    case "gave_up":
      return {
        tone: "bad",
        label: "✕ Never posted",
        detail: `Retried for 24 hours and dropped at ${formatTime(post.at)}.`,
        href: null,
        hrefName: null,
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
  "Each failure and each recovery is sent as a direct message from the satlink bot. It reaches the phone as a Catenary push.";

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

/** Everything the page draws about one incident, derived once so the card only lays it out. */
export interface StepView {
  kind: AlertEvent["kind"];
  /** "Down" or "Recovered"; the words always stand with the ▼/▲ marker. */
  label: string;
  marker: "▼" | "▲";
  at: string;
  post: PostMark;
  /** The exact text posted (or owed), as stored. */
  text: string;
}

export function stepView(e: AlertEvent): StepView {
  return {
    kind: e.kind,
    label: eventLabel(e.kind),
    marker: e.kind === "detected" ? "▼" : "▲",
    at: e.at,
    post: postMark(e.post),
    text: e.text,
  };
}

/** A posted text split into its first line and the rest, as Catenary lays out a multi-line message. */
export function previewLines(text: string): { head: string; rest: string[] } {
  const [head = "", ...rest] = text.split("\n").filter((l) => l.trim() !== "");
  return { head, rest };
}

const DAY_MS = 86_400_000;

/**
 * Resolved incidents older than this fold away; the newest resolved one always stays, so the page
 * never shows only an open incident and a toggle, and so does any incident with a post that was
 * not delivered.
 */
export const FULL_CARD_WINDOW_MS = DAY_MS;

export interface Split {
  /** Open incidents first (as the server orders them), then recent resolved ones. */
  full: AlertIncident[];
  older: AlertIncident[];
}

export function splitIncidents(incidents: readonly AlertIncident[], now: number): Split {
  const full: AlertIncident[] = [];
  const older: AlertIncident[] = [];
  let keptResolved = false;
  for (const i of incidents) {
    const recent = i.resolvedAt !== null && now - Date.parse(i.resolvedAt) <= FULL_CARD_WINDOW_MS;
    // A post that was not delivered keeps its card: a folded row has no room to say so.
    const undelivered = i.events.some((e) => e.post.kind !== "posted");
    if (i.state === "open" || recent || undelivered || !keptResolved) full.push(i);
    else older.push(i);
    if (i.state === "resolved") keptResolved = true;
  }
  return { full, older };
}

export interface TimeBar {
  /** Percent from the left edge of the window where the down span starts, and how wide it is. */
  left: number;
  width: number;
  /** The four labels under the bar: window start, down, up, window end. */
  ticks: { start: string; down: string; up: string; end: string };
  /** For a screen reader: the same facts in a sentence. */
  text: string;
}

/**
 * The time bar of a resolved incident: the down span, with as much healthy time on either side as
 * the span is long (at least 5 minutes), so a short blip and a long outage both read as a span.
 */
export function timeBar(i: AlertIncident): TimeBar | null {
  if (i.resolvedAt === null) return null;
  const from = Date.parse(i.openedAt);
  const to = Date.parse(i.resolvedAt);
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) return null;
  const pad = Math.max(to - from, 5 * 60_000);
  const start = from - pad;
  const end = to + pad;
  const pct = (t: number) => ((t - start) / (end - start)) * 100;
  const at = (t: number) => formatTime(new Date(t).toISOString());
  const ticks = { start: at(start), down: at(from), up: at(to), end: at(end) };
  return {
    left: pct(from),
    width: pct(to) - pct(from),
    ticks,
    text: `Timeline from ${ticks.start} to ${ticks.end}; down from ${ticks.down} to ${ticks.up}`,
  };
}

export interface SummaryTile {
  tone: Tone;
  /** The small caps label. */
  label: string;
  /** The big line. */
  headline: string;
  /** The line under it. */
  detail: string;
  /** Dashed edge: the figure is not known, so the tile is not a verdict. */
  unknown: boolean;
}

/** OPEN NOW: red only while an outage is open. Not known when detection is not running. */
export function openNowTile(r: AlertsResponse, now: number): SummaryTile {
  const e = r.evaluator;
  if (e.kind !== "value") {
    return {
      tone: "neutral",
      label: "Open now",
      headline: "Not known",
      detail: "Detection is not running, so open incidents cannot be counted.",
      unknown: true,
    };
  }
  const open = r.incidents.filter((i) => i.state === "open");
  if (e.value.open === 0) {
    return {
      tone: "ok",
      label: "Open now",
      headline: "Nothing down",
      detail: "No open incident.",
      unknown: false,
    };
  }
  const oldest = open.reduce<AlertIncident | null>(
    (a, i) => (a === null || i.openedAt < a.openedAt ? i : a),
    null,
  );
  const names = open.slice(0, 2).map((i) => i.subject);
  const more = e.value.open - names.length;
  const who = names.join(", ") + (more > 0 ? ` and ${more} more` : "");
  return {
    tone: "bad",
    label: "Open now",
    headline: `${e.value.open} down`,
    detail:
      oldest === null
        ? who
        : `${who}, for ${formatDuration((now - Date.parse(oldest.openedAt)) / 1000)}`,
    unknown: false,
  };
}

export interface WeekView {
  /** "3 incidents · 26 min down", "at least" when more happened than the page was sent. */
  headline: string;
  /** Seven days, oldest first: whether an outage overlapped that local day. */
  days: Array<{ label: string; down: boolean }>;
}

/** LAST 7 DAYS from the outage spans: how many, how long, and which local days had one. */
export function weekView(r: AlertsResponse, now: Date): WeekView {
  const { since, spans, truncated } = r.summary.week;
  const from = Date.parse(since);
  const to = now.getTime();
  let ms = 0;
  for (const s of spans) {
    const a = Math.max(Date.parse(s.openedAt), from);
    const b = Math.min(s.resolvedAt === null ? to : Date.parse(s.resolvedAt), to);
    if (b > a) ms += b - a;
  }
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, n) => {
    const d0 = new Date(start);
    d0.setDate(d0.getDate() - (6 - n));
    const d1 = new Date(d0);
    d1.setDate(d1.getDate() + 1);
    return {
      label: d0.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }),
      down: spans.some(
        (s) =>
          Date.parse(s.openedAt) < d1.getTime() &&
          (s.resolvedAt === null ? to : Date.parse(s.resolvedAt)) > d0.getTime(),
      ),
    };
  });
  const n = spans.length;
  const lead = truncated ? "At least " : "";
  const count = `${n} ${n === 1 ? "incident" : "incidents"}`;
  return {
    headline: n === 0 ? "No incidents" : `${lead}${count} · ${formatDuration(ms / 1000)} down`,
    days,
  };
}

/**
 * WATCHED: the services with no open incident, out of the watched list. "Clear", not "healthy":
 * the evaluator only knows of failures it judged, and a service it has no verdict for is not
 * thereby healthy. Not known when detection is not running.
 */
export function watchedTile(r: AlertsResponse): SummaryTile {
  const e = r.evaluator;
  if (e.kind !== "value") {
    return {
      tone: "neutral",
      label: "Watched",
      headline: "Not known",
      detail: "Detection is not running.",
      unknown: true,
    };
  }
  const total = r.summary.watched;
  const clear = Math.max(0, total - e.value.open);
  return {
    tone: "neutral",
    label: "Watched",
    headline: `${clear} of ${total} clear`,
    detail: `Detection running · last sweep ${formatTime(e.asOf)}`,
    unknown: false,
  };
}

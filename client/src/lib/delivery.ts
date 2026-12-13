import {
  DEPLOY_AGE_AMBER_DAYS,
  DEPLOY_AGE_RED_DAYS,
  deployAgeBand,
  type AttentionState,
  type DeliveryAttention,
  type DeliveryBoard,
  type DeliveryDeploy,
  type DeliveryDrift,
  type DeliveryEnvCell,
  type DeliveryState,
} from "@satlink/shared";
import { assertNever } from "./reading";

// The one place a delivery reading is interpreted (CLAUDE.md invariant 16). Every union ends in a
// `never` check or a Record, so a new kind or state does not compile until it is handled. Pure:
// ages are measured to the response's own `generatedAt`.

export type ChipTone = "ok" | "bad" | "warn" | "info" | "neutral";
export interface Chip {
  label: string;
  tone: ChipTone;
}

export const STATE_CHIPS: Record<DeliveryState, Chip> = {
  observed: { label: "seen", tone: "ok" },
  claimed_not_confirmed: { label: "not confirmed", tone: "warn" },
  in_flight: { label: "deploying", tone: "info" },
  stopped_reporting: { label: "gone quiet", tone: "warn" },
  failed: { label: "failed", tone: "bad" },
  rolled_back: { label: "rolled back", tone: "bad" },
  unreachable: { label: "unreachable", tone: "bad" },
  no_version: { label: "no version", tone: "neutral" },
  never_observed: { label: "never seen", tone: "neutral" },
  not_probed: { label: "not probed", tone: "neutral" },
};

/** The text of a value there is none of. Never a 0. */
export const DASH = "—";

export function cellView(cell: DeliveryEnvCell): { chip: Chip; version: string | null } {
  switch (cell.kind) {
    case "state":
      return { chip: STATE_CHIPS[cell.state], version: cell.version };
    case "no_record":
      return { chip: { label: "no record", tone: "neutral" }, version: null };
    default:
      return assertNever(cell);
  }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * An age in whole units, rounded DOWN: "30 d" is never said of 29.6 days, so the number and the
 * amber mark agree at the boundary.
 */
export function ageParts(ms: number): { n: number; unit: "min" | "h" | "d" } {
  const age = Math.max(0, ms);
  if (age >= DAY) return { n: Math.floor(age / DAY), unit: "d" };
  if (age >= HOUR) return { n: Math.floor(age / HOUR), unit: "h" };
  return { n: Math.floor(age / 60_000), unit: "min" };
}

export function ageText(ms: number): string {
  const { n, unit } = ageParts(ms);
  return `${n} ${unit}`;
}

export interface Figure {
  text: string;
  /** Not a measurement: drawn muted. */
  muted: boolean;
}

export function driftView(
  drift: DeliveryDrift,
  now: number,
): { releases: Figure; waiting: Figure } {
  const figure = (text: string, muted = false): Figure => ({ text, muted });
  switch (drift.kind) {
    case "ahead":
      return {
        releases: figure(String(drift.releases)),
        waiting:
          drift.since === null
            ? figure("not known", true)
            : figure(ageText(now - Date.parse(drift.since))),
      };
    case "in_step":
      return { releases: figure("0"), waiting: figure("none", true) };
    case "not_comparable":
      return { releases: figure(DASH, true), waiting: figure(DASH, true) };
    default:
      return assertNever(drift);
  }
}

export interface DeployView {
  /** The amber or red mark in front of an old one; null otherwise. */
  mark: { label: string; band: "amber" | "red" } | null;
  text: Figure;
}

export function deployView(deploy: DeliveryDeploy, now: number): DeployView {
  switch (deploy.kind) {
    case "reported": {
      const age = now - Date.parse(deploy.at);
      const band = deployAgeBand(age);
      const days = band === "red" ? DEPLOY_AGE_RED_DAYS : DEPLOY_AGE_AMBER_DAYS;
      return {
        mark: band === "recent" ? null : { label: `${days} d+`, band },
        text: { text: `${ageText(age)} ago`, muted: false },
      };
    }
    case "none":
      return { mark: null, text: { text: "no report", muted: true } };
    case "future":
      return { mark: null, text: { text: "dated ahead", muted: true } };
    default:
      return assertNever(deploy);
  }
}

/** What the ledger says of a pair that needs attention, in a sentence. */
const SENTENCES: Record<AttentionState, (version: string | null) => string> = {
  failed: () => "The last deploy report says it failed.",
  rolled_back: () => "The last deploy report says it was rolled back.",
  // The reported version is not in the samples, so only what the probe sees is named.
  claimed_not_confirmed: (v) =>
    `A deploy was reported; the probe has not confirmed it.${v === null ? "" : ` It last saw ${v}.`}`,
  unreachable: (v) => `The probe cannot reach it.${v === null ? "" : ` It last saw ${v}.`}`,
  stopped_reporting: () => "A deploy started and has not reported for 90 minutes or more.",
};

export const attentionSentence = (a: DeliveryAttention): string => SENTENCES[a.state](a.version);

export function sinceText(since: DeliveryAttention["since"], now: number): string {
  const age = ageText(now - Date.parse(since.at));
  return since.exact ? age : `at least ${age}`;
}

export interface Tile {
  /** The big figure, or words when there is none. */
  figure: string;
  unit: string;
  note: string;
  alert?: boolean;
}

const UNIT_WORDS = { min: "minute", h: "hour", d: "day" } as const;
const plural = (n: number, word: string) => `${word}${n === 1 ? "" : "s"}`;
/** "6 Dec", in local time like the boards' other dates. */
const dayMonth = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`;
};

export function aheadTile(board: DeliveryBoard): Tile {
  const note = `${board.services} ${plural(board.services, "service")} in the ledger`;
  return board.comparable === 0
    ? { figure: "not known", unit: "none comparable", note }
    : { figure: String(board.ahead), unit: `of ${board.comparable} comparable`, note };
}

export function waitTile(board: DeliveryBoard, now: number): Tile {
  const { longestWait, undatedAhead } = board;
  if (longestWait !== null) {
    const { n, unit } = ageParts(now - Date.parse(longestWait.since));
    const version = longestWait.devVersion === null ? "" : ` ${longestWait.devVersion}`;
    const undated = undatedAhead === 0 ? "" : ` · ${undatedAhead} more with no date`;
    return {
      figure: String(n),
      unit: plural(n, UNIT_WORDS[unit]),
      note: `${longestWait.service}${version} · since ${dayMonth(longestWait.since)}${undated}`,
    };
  }
  if (undatedAhead > 0) {
    return { figure: "not known", unit: "", note: `${undatedAhead} ahead with no first-seen date` };
  }
  return board.comparable === 0
    ? { figure: "not known", unit: "", note: "Dev and prod cannot be compared on any service" }
    : { figure: "none", unit: "waiting", note: "No comparable service has dev ahead" };
}

const COUNT_WORDS: Record<AttentionState, string> = {
  failed: "failed",
  rolled_back: "rolled back",
  unreachable: "unreachable",
  stopped_reporting: "gone quiet",
  claimed_not_confirmed: "claimed, not confirmed",
};

export function attentionTile(board: DeliveryBoard): Tile {
  const services = new Set(board.attention.map((a) => a.service)).size;
  const counts = new Map<AttentionState, number>();
  for (const a of board.attention) counts.set(a.state, (counts.get(a.state) ?? 0) + 1);
  return {
    figure: String(services),
    unit: plural(services, "service"),
    note:
      services === 0
        ? "Nothing failed, rolled back, unconfirmed, unreachable or gone quiet"
        : [...counts].map(([state, n]) => `${n} ${COUNT_WORDS[state]}`).join(" · "),
    alert: services > 0,
  };
}

/** Services whose newest succeeded report is under a day old. Reports are claims. */
export function deploysTile(board: DeliveryBoard, now: number): Tile {
  const reported = board.rows.flatMap((r) =>
    r.lastDeploy.kind === "reported"
      ? [{ service: r.service, age: now - Date.parse(r.lastDeploy.at) }]
      : [],
  );
  if (reported.length === 0) {
    return { figure: "not known", unit: "", note: "No service has a succeeded report to read" };
  }
  const day = reported.filter((r) => r.age < DAY).length;
  const newest = reported.reduce((a, b) => (b.age < a.age ? b : a));
  const unread = board.rows.length - reported.length;
  return {
    figure: String(day),
    unit: plural(day, "service"),
    note: `newest ${ageText(newest.age)} ago: ${newest.service}${unread === 0 ? "" : ` · ${unread} with no report`}`,
  };
}

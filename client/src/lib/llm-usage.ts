import type { LlmModelShare, LlmUsage, Reading, UnavailableReason } from "@satlink/shared";
import {
  formatCount,
  formatTokens,
  formatUsd,
  formatUtc,
  formatUtcClock,
  formatDuration,
  scaleLatency,
} from "./format";
import { assertNever, REASON_TEXT } from "./reading";

// The LLM usage card's words and numbers (SATL-102), interpreted in one place. Every reading kind
// and every reason class is handled here and ends in a `never` check or a Record over the union, so
// a new kind or class stops this compiling. The card (`LlmUsageCard.vue`) only draws what this says.

/** Sentences the design draws for the three causes it names, verbatim except where noted. */
export interface Cause {
  headline: string;
  body: string;
  /** Said when Satlink will simply try again; the producer-stale sentence has its own ending. */
  retry: string | null;
}

const TRIES_AGAIN = "Satlink tries again within about 30 minutes.";

/**
 * How each reason class is drawn. `cause`: the design's own sentence. `generic`: the Unavailable
 * chip with the class's own words and no cause sentence (the design draws no sentence for a refused
 * token, a redirect or an unset configuration). `not_run`: the Not wired frame (nothing has run).
 */
export type ReasonView = { how: "cause"; cause: Cause } | { how: "generic" } | { how: "not_run" };

const GENERIC: ReasonView = { how: "generic" };

export const REASON_VIEW: Record<UnavailableReason, ReasonView> = {
  switchyard_unreachable: {
    how: "cause",
    cause: {
      headline: "Switchyard isn't answering.",
      body: "The latest collector run couldn't reach it. Earlier figures are hidden.",
      retry: TRIES_AGAIN,
    },
  },
  producer_stale: {
    how: "cause",
    cause: {
      headline: "Switchyard's rollup is behind.",
      // Departure: the frame names when the sweep last finished, which an unavailable run does not
      // store (nothing is written when a source is unreadable), so the sentence cannot know it.
      body: "Its transcript sweep hasn't finished in over 60 minutes, so today's total would come up short. The tile returns when the sweep catches up.",
      retry: null,
    },
  },
  token_not_instance_wide: {
    how: "cause",
    cause: {
      // Departure: the frame says "only sees one project"; the collector knows the token is not
      // instance-wide, not how many projects it sees.
      headline: "The Switchyard token can't see the whole estate.",
      body: "LLM usage is an estate total and needs an instance-wide token; a narrower token would undercount. Replace the token in Satlink's vault entry.",
      retry: null,
    },
  },
  collector_not_run: { how: "not_run" },
  collector_unavailable: GENERIC,
  collector_error: GENERIC,
  no_samples: GENERIC,
  not_in_source: GENERIC,
  not_comparable: GENERIC,
  unrecognised_value: GENERIC,
  collector_stale: GENERIC,
  source_unreadable: GENERIC,
};

/** One figure as the card draws it: text or the words for why there is none. Never a number it was not given. */
export type Figure =
  { kind: "number"; text: string; unit: string | null } | { kind: "none"; text: string };

const none = (text: string): Figure => ({ kind: "none", text });

/**
 * One figure reading. A `value` is a number; anything else is its own words. `absent` is what a
 * window with nothing to measure says (the p95 of no calls), used only for `no_samples`.
 */
export function figure(
  r: Reading<number>,
  format: (n: number) => { text: string; unit: string | null },
  absent: string,
): Figure {
  switch (r.kind) {
    case "value":
      return { kind: "number", ...format(r.value) };
    case "not_wired":
      return none("Not wired");
    case "unavailable":
      return none(r.reason === "no_samples" ? absent : "Unavailable");
    default:
      return assertNever(r);
  }
}

export const asCount = (n: number) => ({ text: formatCount(n), unit: null });
export const asUsd = (n: number) => ({ text: formatUsd(n), unit: null });
export const asTokens = (n: number) => ({ text: formatTokens(n), unit: null });
export const asLatency = (ms: number) => {
  const l = scaleLatency(ms);
  return { text: l.value, unit: l.unit };
};

/** A slice of the 7 day strip. */
export interface Slice {
  name: string;
  /** Percent of the 7 day token total. */
  percent: number;
  unpriced: boolean;
  /** `other (n)`: how many models it holds. */
  folded: number | null;
}

/** How many models the strip names before folding the rest into `other (n)` (the design names three). */
export const NAMED_MODELS = 3;

/**
 * The strip's slices: the top three by tokens, any unpriced model (its tag must not disappear into
 * `other`) and the rest folded into one `other (n)`. Shares are over the whole total, so they add up
 * to 100 percent. No models, or a total of 0, is no split rather than 0 percent.
 */
export function slices(models: readonly LlmModelShare[]): Slice[] {
  const total = models.reduce((s, m) => s + m.tokens, 0);
  if (models.length === 0 || total <= 0) return [];
  const real = models.filter((m) => m.folded === undefined);
  const named = real.filter((m, i) => i < NAMED_MODELS || m.unpriced);
  const rest = models.filter((m) => !named.includes(m));
  const out: Slice[] = named.map((m) => ({
    name: m.name,
    percent: (m.tokens / total) * 100,
    unpriced: m.unpriced,
    folded: null,
  }));
  if (rest.length > 0) {
    const count = rest.reduce((n, m) => n + (m.folded ?? 1), 0);
    out.push({
      name: "other",
      percent: (rest.reduce((s, m) => s + m.tokens, 0) / total) * 100,
      unpriced: false,
      folded: count,
    });
  }
  return out;
}

/**
 * Departure (ruling 8): the frame says the model "has no list price in Switchyard's table". The
 * collector only knows Switchyard's own cost for it summed to $0, so the sentence says that and
 * "probably".
 */
export function unpricedNote(models: readonly LlmModelShare[]): string {
  const total = models.reduce((s, m) => s + m.tokens, 0);
  const named = models.filter((m) => m.unpriced);
  const hiddenIn = models.some((m) => m.containsUnpriced === true);
  const tokens = named.reduce((s, m) => s + m.tokens, 0);
  const share = total > 0 ? Math.round((tokens / total) * 100) : 0;
  const names = named.map((m) => m.name).join(", ");
  const who = names === "" ? "Some models in the fold" : named.length === 1 ? names : `${names}`;
  const verb = named.length === 1 ? "sums" : "sum";
  const extra = hiddenIn && names !== "" ? " Some folded models may be unpriced too." : "";
  const carried =
    named.length > 0
      ? `, so the ${share}% of this week's tokens ${named.length === 1 ? "it carries" : "they carry"} probably add $0`
      : ", so some of this week's tokens probably add $0";
  return `Switchyard's recorded cost for ${who} ${verb} to $0${carried}. Both spend figures are floors; the real list-price equivalent is higher. This is inferred from the cost, not a flag Switchyard sets.${extra}`;
}

/** The card, decided once. */
export type CardView =
  | { state: "value"; stale: boolean; usage: LlmUsage; asOf: StaleWords }
  | { state: "not_wired"; why: string }
  | { state: "unavailable"; view: ReasonView; reason: UnavailableReason; lastGood: string | null };

export interface StaleWords {
  /** "11:00 UTC": the producer hour the figures run to. */
  to: string;
  /** "4 h": how old that hour is. */
  age: string;
  /** "11:00 UTC": when the collector last completed a run. */
  lastRun: string;
}

const hourOf = (iso: string): string => {
  const d = new Date(iso);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
};

/** "11:00 UTC today, 4 h ago" or "3 Dec, 14:00 UTC, 2 d ago": when the newest good run wrote. */
function lastGoodWords(iso: string, now: Date): string {
  const when = formatUtc(iso, now);
  const age = formatDuration(Math.max(0, (now.getTime() - Date.parse(iso)) / 1000));
  return `${when.includes(",") ? when : `${when} today`}, ${age} ago`;
}

export function cardView(reading: Reading<LlmUsage>, generatedAt: string): CardView {
  const now = new Date(generatedAt);
  switch (reading.kind) {
    case "value": {
      const to = hourOf(reading.value.producerSweepAt);
      return {
        state: "value",
        stale: reading.stale,
        usage: reading.value,
        asOf: {
          to: `${formatUtcClock(to)} UTC`,
          age: formatDuration(Math.max(0, (now.getTime() - Date.parse(to)) / 1000)),
          lastRun: formatUtc(reading.value.lastRunAt, now),
        },
      };
    }
    case "not_wired":
      return { state: "not_wired", why: reading.note };
    case "unavailable": {
      const view = REASON_VIEW[reading.reason];
      if (view.how === "not_run") return { state: "not_wired", why: REASON_TEXT[reading.reason] };
      return {
        state: "unavailable",
        view,
        reason: reading.reason,
        lastGood: reading.lastGoodAt === undefined ? null : lastGoodWords(reading.lastGoodAt, now),
      };
    }
    default:
      return assertNever(reading);
  }
}

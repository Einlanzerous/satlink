import type { PracticeState, ServiceHealthState } from "@satlink/shared";

export type Tone = "ok" | "warn" | "bad" | "neutral";
export interface StateSpec {
  tone: Tone;
  glyph: string;
  label: string;
  /** Dashed edge: we did not observe a failure, we did not observe at all (or nothing is defined). */
  unknown?: true;
}

/** A practices cell the scan stored no entry for (a column added to the registry since). */
export type CellState = PracticeState | "not_in_scan";

// The mark is never the only signal: each state has its own glyph and label as well as a colour.
// Glyphs and tones for the first four practice states are the design's legend. Unreachable is amber
// and every state that is not an observation (unprobed, unreadable, not defined, not implemented,
// not in the scan) is neutral with a dashed edge: none may read as healthy or present, and none
// claims a failure that was not observed. `missing` is the only red practice state.
export const STATE_SPECS: Record<ServiceHealthState | CellState, StateSpec> = {
  healthy: { tone: "ok", glyph: "✓", label: "Healthy" },
  unhealthy: { tone: "bad", glyph: "✕", label: "Unhealthy" },
  unreachable: { tone: "warn", glyph: "!", label: "Unreachable" },
  unprobed: { tone: "neutral", glyph: "?", label: "Unprobed", unknown: true },
  present: { tone: "ok", glyph: "✓", label: "Present" },
  stale: { tone: "warn", glyph: "!", label: "Stale" },
  missing: { tone: "bad", glyph: "✕", label: "Missing" },
  not_applicable: { tone: "neutral", glyph: "–", label: "Not applicable" },
  unreadable: { tone: "neutral", glyph: "?", label: "Unreadable", unknown: true },
  not_defined: { tone: "neutral", glyph: "○", label: "Undefined", unknown: true },
  not_implemented: { tone: "neutral", glyph: "◇", label: "Not implemented", unknown: true },
  not_in_scan: { tone: "neutral", glyph: "⋯", label: "Not in this scan", unknown: true },
};

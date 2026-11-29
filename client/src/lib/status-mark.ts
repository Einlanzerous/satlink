import type { ProbedState, StatusReading } from "@satlink/shared";
import { assertNever, describeReading } from "./reading";
import { STATE_SPECS, type Tone } from "./state-spec";

export interface StatusMark {
  state: ProbedState | "unprobed" | "no_data";
  tone: Tone;
  /** Differs per state, so the colour is never the only signal. */
  glyph: string;
  label: string;
  /** Dashed edge: nothing was observed. */
  unknown: boolean;
  /** Fresh, healthy and without a cause: the one case whose words stay off screen. */
  quiet: boolean;
}

/** The mark beside a service's name. Exhaustive, so a new kind cannot fall through to green. */
export function statusMark(r: StatusReading): StatusMark {
  switch (r.kind) {
    case "value": {
      const { state, cause } = r.value;
      const { tone, glyph, label } = STATE_SPECS[state];
      const quiet = state === "healthy" && cause === null && !r.stale;
      return { state, tone, glyph, label, unknown: false, quiet };
    }
    case "unprobed": {
      const { tone, glyph, label } = STATE_SPECS.unprobed;
      return { state: "unprobed", tone, glyph, label, unknown: true, quiet: false };
    }
    case "unavailable":
    case "not_wired":
      // An empty dashed ring, the same look as a gap in the 24 h bars.
      return {
        state: "no_data",
        tone: "neutral",
        glyph: "",
        label: describeReading(r).label,
        unknown: true,
        quiet: false,
      };
    default:
      return assertNever(r);
  }
}

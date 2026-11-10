import type { BACKUP_RESULT, DiskForecastView } from "@satlink/shared";
import { assertNever } from "./reading";

export function describeForecast(f: DiskForecastView): string {
  switch (f.kind) {
    case "days_to_full":
      return `Full in about ${Math.round(f.days)} days at the current rate.`;
    case "not_filling":
      return "Not filling.";
    case "not_enough_history":
      return `Not enough history to forecast (${f.daysOfHistory} days so far).`;
    case "not_forecastable":
      return "Cannot be forecast.";
    default:
      return assertNever(f);
  }
}

type Tone = "ok" | "warn" | "bad" | "neutral";

/** Backup result names in words. A Record, so a new code is a compile error. */
export const BACKUP_TEXT: Record<keyof typeof BACKUP_RESULT, { label: string; tone: Tone }> = {
  ok: { label: "Succeeded", tone: "ok" },
  missed: { label: "Missed", tone: "bad" },
  attemptNotSucceeded: { label: "Last attempt did not succeed", tone: "warn" },
  neverRun: { label: "Never run", tone: "neutral" },
};

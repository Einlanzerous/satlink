import css from "../src/styles/tokens.css?raw";
import { describe, expect, test } from "vitest";

// Text must keep 4.5:1 (WCAG AA) in both themes, so stale or muted text is never the thing that
// becomes unreadable. Reads the real token file rather than a copy of its values.

function block(start: string): Record<string, string> {
  const from = css.indexOf(start);
  const body = css.slice(css.indexOf("{", from) + 1, css.indexOf("\n}", from));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]),
  );
}

const light = block(":root {");
const dark = { ...light, ...block(':root[data-theme="dark"]') };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const PAIRS: Array<[string, string]> = [
  ["text", "surface"],
  ["text-muted", "surface"],
  ["text-muted", "bg"],
  ["text-faint", "surface"],
  ["text-faint", "bg"],
  ["chip-ok-fg", "chip-ok-bg"],
  ["chip-info-fg", "chip-info-bg"],
  ["chip-warn-fg", "chip-warn-bg"],
  ["chip-bad-fg", "chip-bad-bg"],
  ["chip-neutral-fg", "chip-neutral-bg"],
  ["accent", "accent-soft"],
  // The sidebar mark is white artwork on the Satlink-blue tile in both themes (SATL-194).
  ["brand-mark-fg", "brand-mark-bg"],
];

describe("token contrast", () => {
  for (const [name, theme] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    for (const [fg, bg] of PAIRS) {
      test(`${name}: ${fg} on ${bg} is at least 4.5:1`, () => {
        expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

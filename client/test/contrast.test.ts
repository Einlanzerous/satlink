import css from "../src/styles/tokens.css?raw";
import cells from "../src/components/DayCells.vue?raw";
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

// A 24 h cell is a meaningful graphic, so it needs 3:1 (WCAG 1.4.11) on the card and on a hovered
// row (SATL-146). The fill's percentage is read from DayCells.vue so the two cannot drift.
describe("24 h cell contrast", () => {
  const mix = (fg: string, bg: string, pct: number) =>
    "#" +
    [1, 3, 5]
      .map((i) => {
        const a = parseInt(fg.slice(i, i + 2), 16);
        const b = parseInt(bg.slice(i, i + 2), 16);
        return Math.round((a * pct) / 100 + (b * (100 - pct)) / 100)
          .toString(16)
          .padStart(2, "0");
      })
      .join("");
  const pct = Number(/--text-faint\) (\d+)%, transparent/.exec(cells)?.[1]);

  test("the unprobed fill percentage was found", () => {
    expect(pct).toBeGreaterThan(0);
  });

  for (const [name, theme] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    for (const surface of ["surface", "surface-hover"]) {
      test(`${name}: unprobed fill on ${surface} is at least 3:1`, () => {
        const fill = mix(theme["text-faint"]!, theme[surface]!, pct);
        expect(contrast(fill, theme[surface]!)).toBeGreaterThanOrEqual(3);
      });
      test(`${name}: gap outline on ${surface} is at least 3:1`, () => {
        expect(contrast(theme["text-faint"]!, theme[surface]!)).toBeGreaterThanOrEqual(3);
      });
    }
  }
});

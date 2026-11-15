import { describe, expect, test } from "vitest";
import html from "../index.html?raw";

// The files Vite copies from client/public to the root of the build.
const publicFiles = Object.keys(import.meta.glob("../public/*", { query: "?url" })).map((k) =>
  k.replace("../public", ""),
);

// Vite copies client/public to the root of the build and leaves these hrefs as written, so the
// source shell is what the built one carries; each href must name a file that is really there.
const links = [...html.matchAll(/<link\s+rel="([^"]+)"[^>]*href="([^"]+)"/g)].map((m) => ({
  rel: m[1],
  href: m[2] ?? "",
}));

describe("favicon links", () => {
  test("the shell links the SVG icon, the PNG fallback and the touch icon", () => {
    expect(html).toContain('rel="icon" type="image/svg+xml" href="/satlink-mark.svg"');
    expect(html).toContain('rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"');
    expect(html).toContain('rel="icon" type="image/png" sizes="180x180" href="/touch-icon.png"');
    // iOS is not a target (owner decision, SATL-67): no apple-touch-icon link.
    expect(html).not.toContain("apple-touch-icon");
  });

  test("every icon href names a file in client/public", () => {
    const icons = links.filter((l) => l.rel === "icon");
    expect(icons).toHaveLength(3);
    for (const { href } of icons) expect(publicFiles).toContain(href);
  });
});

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
  test("the shell links the SVG icon, the PNG fallback and the apple touch icon", () => {
    expect(html).toContain('rel="icon" type="image/svg+xml" href="/satlink-mark.svg"');
    expect(html).toContain('rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"');
    expect(html).toContain('rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"');
  });

  test("every icon href names a file in client/public", () => {
    const icons = links.filter((l) => l.rel === "icon" || l.rel === "apple-touch-icon");
    expect(icons).toHaveLength(3);
    for (const { href } of icons) expect(publicFiles).toContain(href);
  });
});

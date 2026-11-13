import { realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";

export type StaticOptions = {
  /** The built client (`client/dist`). Injected: it is gitignored, so tests build their own. */
  root: string;
};

const NOT_FOUND = { error: "not found" } as const;

// Vite names bundles under /assets/ by content hash, so they never change under one name.
const IMMUTABLE = "public, max-age=31536000, immutable";
// The shell names those bundles, so it must be re-read to pick up a new build.
const REVALIDATE = "no-cache";

/**
 * Serve the built client from the one process, under one host (SATL-16 ruling 1). Register it
 * LAST, after `/healthz` and the `/api` routes (and the `/api` JSON 404 in app.ts), so a mistyped API
 * path is never answered with the SPA's HTML.
 *
 * A path that names a file is served as that file; a path whose last segment has no extension is a
 * client route and gets `index.html`; a missing file (it has an extension) is a plain 404, so a
 * stale bundle name is not silently answered with markup. Only GET and HEAD are served.
 */
export function mountStatic(app: Hono, opts: StaticOptions): void {
  const root = resolve(opts.root);
  // Resolved once per request, not at mount: the directory may be built after the process starts.

  app.on(["GET", "HEAD"], "*", async (c) => {
    const path = decode(new URL(c.req.url).pathname);
    if (path === null) return c.json(NOT_FOUND, 404);
    const file = await readable(root, path);
    if (file !== null) {
      // Classed by where the file really is, not by the request text: `/assets/..%2findex.html`
      // names the shell and must not be cached for a year.
      const hashed = relative(await realpath(root), file).startsWith(`assets${sep}`);
      return send(c, file, hashed ? IMMUTABLE : REVALIDATE);
    }
    const last = path.slice(path.lastIndexOf("/") + 1);
    if (last.includes(".")) return c.json(NOT_FOUND, 404);
    const index = await readable(root, "/index.html");
    // An unbuilt client is an unreadable client, not a missing route: say so.
    if (index === null) return c.json({ error: "client_unavailable" }, 503);
    return send(c, index, REVALIDATE);
  });
}

function decode(pathname: string): string | null {
  try {
    const p = decodeURIComponent(pathname);
    return p.includes("\0") || p.includes("\\") ? null : p;
  } catch {
    return null;
  }
}

/**
 * The real path of a regular file under `root`, or null. Never a path that leaves `root`, by name
 * or through a symlink: both the request and the root are resolved before they are compared.
 */
async function readable(root: string, path: string): Promise<string | null> {
  const target = resolve(root, `.${path}`);
  if (target !== root && !target.startsWith(root + sep)) return null;
  try {
    const real = await realpath(target);
    const realRoot = await realpath(root);
    if (!real.startsWith(realRoot + sep)) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}

function send(c: Context, file: string, cacheControl: string): Response {
  const f = Bun.file(file);
  return new Response(c.req.method === "HEAD" ? null : f, {
    headers: {
      "Content-Type": f.type,
      "Content-Length": String(f.size),
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

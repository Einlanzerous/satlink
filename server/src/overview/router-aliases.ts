import { z } from "zod";
import targets from "../collector/collectors/probe-docker/targets.json";
import table from "./router-aliases.json";

/** Router name (before the `@provider`) to the probe target it feeds. */
export type RouterAliases = ReadonlyMap<string, string>;

const Row = z.strictObject({
  router: z
    .string()
    .min(1)
    .regex(/^[^@]+$/, "a router name has no @provider suffix"),
  service: z.string().min(1),
  // Required so the table explains itself: a mapping with no reason is the guess it replaces.
  reason: z.string().min(1),
});

/** Throws on a malformed table or a router listed twice: the table is checked in, so a bad one is a build bug. */
export function parseRouterAliases(
  raw: unknown,
  /** Probe target names: an alias keyed by one would override the exact-name join, so it is refused. */
  targets: readonly string[] = [],
): RouterAliases {
  const rows = z.array(Row).parse(raw);
  const out = new Map<string, string>();
  for (const r of rows) {
    if (out.has(r.router)) throw new Error(`router-aliases: duplicate router ${r.router}`);
    if (targets.includes(r.router)) {
      throw new Error(
        `router-aliases: ${r.router} is a target's own name; the exact join attributes it`,
      );
    }
    out.set(r.router, r.service);
  }
  return out;
}

export const ROUTER_ALIASES: RouterAliases = parseRouterAliases(
  table,
  targets.map((t) => t.name),
);

/** Routers that feed any of `names`: those named so, plus the aliased ones. */
export function routersFeeding(names: readonly string[], aliases: RouterAliases): string[] {
  const wanted = new Set(names);
  return [...new Set([...names, ...[...aliases].filter(([, s]) => wanted.has(s)).map(([r]) => r)])];
}

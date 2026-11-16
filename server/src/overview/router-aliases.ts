import { z } from "zod";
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
export function parseRouterAliases(raw: unknown): RouterAliases {
  const rows = z.array(Row).parse(raw);
  const out = new Map<string, string>();
  for (const r of rows) {
    if (out.has(r.router)) throw new Error(`router-aliases: duplicate router ${r.router}`);
    out.set(r.router, r.service);
  }
  return out;
}

export const ROUTER_ALIASES: RouterAliases = parseRouterAliases(table);

/** Routers that feed any of `names`: those named so, plus the aliased ones. */
export function routersFeeding(names: readonly string[], aliases: RouterAliases): string[] {
  const wanted = new Set(names);
  return [...new Set([...names, ...[...aliases].filter(([, s]) => wanted.has(s)).map(([r]) => r)])];
}

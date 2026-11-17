import { z } from "zod";
import targets from "../collector/collectors/probe-docker/targets.json";
import table from "./router-aliases.json";

/** Router name (before the `@provider`) to the probe target it feeds. */
export type RouterAliases = ReadonlyMap<string, string>;

/**
 * Router name to the config backend it must forward to, for routers that deliberately feed no
 * probe target (a deny/blackhole backend, or a real backend nobody probes). Never a target.
 */
export type IntentionalRouters = ReadonlyMap<string, string>;

const router = z
  .string()
  .min(1)
  .regex(/^[^@]+$/, "a router name has no @provider suffix");

const MappedRow = z.strictObject({
  router,
  service: z.string().min(1),
  // Required so the table explains itself: a mapping with no reason is the guess it replaces.
  reason: z.string().min(1),
});

const IntentionalRow = z.strictObject({
  router,
  /** The config backend the router must forward to; the verifier checks it against the edge. */
  intentional: z.string().min(1),
  reason: z.string().min(1),
});

const Row = z.union([MappedRow, IntentionalRow]);

export interface RouterTable {
  aliases: RouterAliases;
  intentional: IntentionalRouters;
}

/** Throws on a malformed table, a router listed twice, or a row that breaks a target rule: the table is checked in, so a bad one is a build bug. */
export function parseRouterTable(
  raw: unknown,
  /** Probe target names: a row keyed by one would override the exact-name join, so it is refused. */
  targets: readonly string[] = [],
): RouterTable {
  const aliases = new Map<string, string>();
  const intentional = new Map<string, string>();
  for (const item of z.array(z.unknown()).parse(raw)) {
    if (typeof item === "object" && item !== null && "service" in item && "intentional" in item) {
      throw new Error("router-aliases: a row is either mapped (service) or intentional, not both");
    }
    const r = Row.parse(item);
    if (aliases.has(r.router) || intentional.has(r.router)) {
      throw new Error(`router-aliases: duplicate router ${r.router}`);
    }
    if (targets.includes(r.router)) {
      throw new Error(
        `router-aliases: ${r.router} is a target's own name; the exact join attributes it`,
      );
    }
    if ("intentional" in r) {
      if (targets.includes(r.intentional)) {
        throw new Error(
          `router-aliases: ${r.router} is intentional toward ${r.intentional}, which is a target; that is an alias, not an exemption`,
        );
      }
      intentional.set(r.router, r.intentional);
    } else {
      aliases.set(r.router, r.service);
    }
  }
  return { aliases, intentional };
}

/** The mapped rows only; `parseRouterTable` also validates and returns the intentional ones. */
export function parseRouterAliases(raw: unknown, targets: readonly string[] = []): RouterAliases {
  return parseRouterTable(raw, targets).aliases;
}

const parsed = parseRouterTable(
  table,
  targets.map((t) => t.name),
);
export const ROUTER_ALIASES: RouterAliases = parsed.aliases;
export const INTENTIONAL_ROUTERS: IntentionalRouters = parsed.intentional;

/** Routers that feed any of `names`: those named so, plus the aliased ones. */
export function routersFeeding(names: readonly string[], aliases: RouterAliases): string[] {
  const wanted = new Set(names);
  return [...new Set([...names, ...[...aliases].filter(([, s]) => wanted.has(s)).map(([r]) => r)])];
}

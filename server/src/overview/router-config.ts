import type { RouterAliases } from "./router-aliases.js";

/** A router of Traefik's file-provider config and the backend service it forwards to. */
export interface ConfigRouter {
  name: string;
  service: string | null;
}

// A line scan, like probe-docker/targets.ts: the file is the estate's and a YAML parser would be
// the only new dependency. Router names sit at 4 spaces under `routers:`, their keys at 6.
// Blank and comment lines never end a section. A router entry this scan cannot read (a name
// outside [A-Za-z0-9_-], quoted or dotted) throws rather than letting its `service:` line attach
// to the router before it: a check that silently misattributes is worse than none.
export function readConfigRouters(yaml: string): ConfigRouter[] {
  const out: ConfigRouter[] = [];
  let inRouters = false;
  for (const line of yaml.split("\n")) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (/^ {2}\S/.test(line)) inRouters = /^ {2}routers:\s*$/.test(line);
    if (!inRouters) continue;
    if (/^ {4}\S/.test(line)) {
      const name = /^ {4}([A-Za-z0-9_-]+):\s*(#.*)?$/.exec(line);
      if (!name) throw new Error(`unreadable router entry: ${JSON.stringify(line.trim())}`);
      out.push({ name: name[1]!, service: null });
    }
    const service = /^ {6}service:\s*"?([A-Za-z0-9_-]+)"?(?:@\w+)?\s*(?:#.*)?$/.exec(line);
    if (service && out.length > 0) out[out.length - 1]!.service = service[1]!;
  }
  return out;
}

export interface AliasCheck {
  /** Aliases whose router is not in the config: the table has drifted from the edge. */
  stale: string[];
  /** Aliases whose service differs from the one the router forwards to. */
  wrongService: string[];
  /** Config routers that feed no target (info: these are the honestly unattributed ones). */
  unattributed: string[];
}

export function checkAliases(
  routers: readonly ConfigRouter[],
  aliases: RouterAliases,
  targets: readonly string[],
): AliasCheck {
  const byName = new Map(routers.map((r) => [r.name, r]));
  const known = new Set(targets);
  const stale: string[] = [];
  const wrongService: string[] = [];
  for (const [router, service] of aliases) {
    const found = byName.get(router);
    if (!found) stale.push(router);
    else if (found.service !== service) wrongService.push(router);
  }
  return {
    stale,
    wrongService,
    unattributed: routers
      .filter((r) => !known.has(aliases.get(r.name) ?? r.name))
      .map((r) => r.name),
  };
}

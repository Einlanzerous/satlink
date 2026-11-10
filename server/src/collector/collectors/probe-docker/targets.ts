import { z } from "zod";

import { repoForImage } from "../../../practices/repo-scope.js";

/**
 * One service to probe. `url` is the full health URL on the Docker network; null means
 * the service is registered without a contract endpoint, which the collector stores as
 * `unprobed` rather than leaving it out (absence is a value).
 */
export interface ProbeTarget {
  name: string;
  url: string | null;
}

const TargetList = z.array(
  z.strictObject({ name: z.string().min(1), url: z.url({ protocol: /^https?$/ }).nullable() }),
);

/** Parse the PROBE_TARGETS override: a JSON array of `{name, url}`. Throws a generic message. */
export function parseTargetOverride(raw: string): ProbeTarget[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("PROBE_TARGETS is not valid JSON");
  }
  const parsed = TargetList.safeParse(json);
  if (!parsed.success) throw new Error("PROBE_TARGETS must be an array of {name, url|null}");
  const names = parsed.data.map((t) => t.name);
  if (new Set(names).size !== names.length) throw new Error("PROBE_TARGETS has a duplicate name");
  return parsed.data;
}

/** A derived target also carries the host-published port, used only by the evidence run. */
export interface DerivedTarget extends ProbeTarget {
  hostPort: number | null;
}

// The only path the estate contract defines. A healthcheck on /readyz or `/` proves the
// container answers, not that /healthz exists, so it does not make a target probable.
const CONTRACT_PATH = "/healthz";

interface Block {
  name: string;
  image: string | null;
  oneShot: boolean;
  ports: string[];
  healthcheck: string;
}

// A line scan, like practices/repo-scope.ts: the file is ours and a YAML parser would be
// the only new dependency. Keys sit at fixed indents; a healthcheck is read as raw text.
function readBlocks(compose: string): Block[] {
  const blocks: Block[] = [];
  let inServices = false;
  let cur: Block | null = null;
  let section: "ports" | "healthcheck" | null = null;
  for (const line of compose.split("\n")) {
    if (/^\S/.test(line)) {
      inServices = /^services:\s*$/.test(line);
      cur = null;
      section = null;
      continue;
    }
    if (!inServices) continue;
    const svc = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (svc) {
      cur = { name: svc[1]!, image: null, oneShot: false, ports: [], healthcheck: "" };
      blocks.push(cur);
      section = null;
      continue;
    }
    if (!cur) continue;
    const key = /^ {4}([a-z_]+):(.*)$/.exec(line);
    if (key) {
      section = key[1] === "ports" ? "ports" : key[1] === "healthcheck" ? "healthcheck" : null;
      if (key[1] === "image")
        cur.image = key[2]!
          .trim()
          .split(/\s/)[0]!
          .replace(/[:@].*$/, "");
      if (key[1] === "restart" && /^\s*["']no["']/.test(key[2]!)) cur.oneShot = true;
      continue;
    }
    if (section === "ports") {
      const port = /^ {6}- ["']?([^"'\s#]+)/.exec(line);
      if (port) cur.ports.push(port[1]!);
    } else if (section === "healthcheck") cur.healthcheck += `${line}\n`;
  }
  return blocks;
}

// The port a healthcheck dials for /healthz: an http URL, or the bash /dev/tcp form.
function healthPort(healthcheck: string): number | null {
  const url = /http:\/\/[A-Za-z0-9.-]+:(\d+)(\/[^\s"'|]*)/.exec(healthcheck);
  if (url) return url[2] === CONTRACT_PATH ? Number(url[1]) : null;
  const tcp = /\/dev\/tcp\/[0-9.]+\/(\d+)[\s\S]*?GET (\/\S*) HTTP/.exec(healthcheck);
  return tcp && tcp[2] === CONTRACT_PATH ? Number(tcp[1]) : null;
}

// The host port published for a container port. `${VAR:-4005}` resolves to its default,
// a bare `${VAR}` has no value here and so no port.
function publishedPort(ports: string[], containerPort: number): number | null {
  for (const raw of ports) {
    const parts = raw
      .replace(/\$\{[A-Z0-9_]+:-(\d+)\}/g, "$1")
      .split(":")
      .slice(-2);
    if (parts.length === 2 && Number(parts[1]) === containerPort && /^\d+$/.test(parts[0]!)) {
      return Number(parts[0]);
    }
  }
  return null;
}

/**
 * The probe target list from compose text: first-party services only (image repo in
 * `repoNames`, the practices board's list), no one-shot containers. A service with a
 * healthcheck on exactly /healthz is probed there, on the port that check dials; any
 * other service is registered with `url: null` (unprobed).
 */
export function deriveTargets(compose: string, repoNames: ReadonlySet<string>): DerivedTarget[] {
  const out: DerivedTarget[] = [];
  for (const b of readBlocks(compose)) {
    const repo = b.image ? repoForImage(b.image) : null;
    if (!repo || !repoNames.has(repo) || b.oneShot) continue;
    const port = healthPort(b.healthcheck);
    out.push({
      name: b.name,
      url: port === null ? null : `http://${b.name}:${port}${CONTRACT_PATH}`,
      hostPort: port === null ? null : publishedPort(b.ports, port),
    });
  }
  return out;
}

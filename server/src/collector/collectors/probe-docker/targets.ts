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

/**
 * A derived target also carries the host-published port (read only by the evidence run) and
 * `basis`, why it is probed or why not, so a reader of targets.json need not guess.
 */
export interface DerivedTarget extends ProbeTarget {
  hostPort: number | null;
  basis: string;
}

// The only path the estate contract defines. A healthcheck on /readyz or `/` proves the
// container answers, not that /healthz exists, so it does not make a target probable.
const CONTRACT_PATH = "/healthz";

// The one repo this project ships. Its compose block has no healthcheck (the image's own
// HEALTHCHECK checks the body, and an override would not) and no published port, so the
// generic derive cannot probe it. A named exception, not a rule: it needs BOTH the satlink
// image and the service name `satlink`, so a worker or second instance on the same image
// stays an ordinary candidate.
export const SELF_REPO = "satlink";

// A service names the port that serves /healthz where compose does not otherwise show it
// (SATL-128): a worker with no published port, or a `${VAR}` port a text scan cannot resolve.
// `readBlocks` matches this key in mapping form; any other form is ignored, never guessed at.
const HEALTHZ_PORT_LABEL = "construct.healthz-port";

// A service's owner states why it is not probed (SATL-135), with the label construct-server's
// healthcheck-coverage script reads. The reason becomes the target's `basis`. Only a quoted,
// one-line value with no `$` is read, in mapping or list form. Any other form stops derivation:
// ignoring it would probe a service its owner said not to.
const UNPROBED_LABEL = "construct.unprobed";
// The value inside double quotes (only \" and \\ escapes) or single quotes ('' is a quote).
const DOUBLE = String.raw`(?:[^"\\$]|\\["\\])*`;
const SINGLE = String.raw`(?:[^'$]|'')*`;
const END = String.raw`(?:\s+#.*)?\s*$`;
const UNPROBED_MAPPING = new RegExp(
  String.raw`^ {6}(["']?)construct\.unprobed\1: +(?:"(${DOUBLE})"|'(${SINGLE})')${END}`,
);
const UNPROBED_LIST = new RegExp(
  String.raw`^ {6}- +(?:"construct\.unprobed=(${DOUBLE})"|'construct\.unprobed=(${SINGLE})')${END}`,
);
// The label named as a key, in a form the two above may not read.
const UNPROBED_LINE = /^\s*(?:- *)?["']?construct\.unprobed(?![\w.-])/;
const UNPROBED_INLINE = /[{[,]\s*["']?construct\.unprobed(?![\w.-])/;

// The estate wiki (SATL-98): a third-party nginx image serving a generated static site, so no
// first-party rule reaches it. Its compose block has no port or healthcheck, which is why the
// port and path are fixed here and checked against compose by verify-router-aliases.ts. A named
// exception needing BOTH the nginx image and the service name `wiki`, so another nginx service
// stays a non-candidate. Its /healthz answers the contract (construct-server SERV-343), with
// version "static" (a static site has no semver; the probe only needs a string).
export const WIKI_SERVICE = "wiki";
export const WIKI_IMAGE = "nginx";
export const WIKI_PORT = 80;

export interface Block {
  name: string;
  image: string | null;
  /** The `volumes:` entries, raw, so the drift check can find the mounted nginx conf. */
  volumes: string[];
  oneShot: boolean;
  ports: string[];
  healthcheck: string;
  /** The `PORT=<n>` entry of `environment:`, when it is a plain number. */
  envPort: number | null;
  /** The `construct.healthz-port` entry of mapping-form `labels:`, when it is a valid port. */
  labelPort: number | null;
  /** The `construct.unprobed` reason, trimmed; null when absent or blank. */
  unprobedReason: string | null;
  /** The label is there in a form this scan does not read, so its reason is unknown. */
  unprobedUnreadable: boolean;
  /** Compose network keys. No `networks:` entry is compose's `default`; `network_mode` is none. */
  networks: string[];
  networkMode: boolean;
}

// A line scan, like practices/repo-scope.ts: the file is ours and a YAML parser would be
// the only new dependency. Keys sit at fixed indents; a healthcheck is read as raw text.
export function readBlocks(compose: string): Block[] {
  const blocks: Block[] = [];
  let inServices = false;
  let cur: Block | null = null;
  let section: "ports" | "healthcheck" | "environment" | "volumes" | "networks" | "labels" | null =
    null;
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
      cur = {
        name: svc[1]!,
        image: null,
        volumes: [],
        oneShot: false,
        ports: [],
        healthcheck: "",
        envPort: null,
        labelPort: null,
        unprobedReason: null,
        unprobedUnreadable: false,
        networks: [],
        networkMode: false,
      };
      blocks.push(cur);
      section = null;
      continue;
    }
    if (!cur) continue;
    const key = /^ {4}([a-z_]+):(.*)$/.exec(line);
    if (key) {
      section =
        key[1] === "ports" ||
        key[1] === "healthcheck" ||
        key[1] === "environment" ||
        key[1] === "volumes" ||
        key[1] === "networks" ||
        key[1] === "labels"
          ? key[1]
          : null;
      if (key[1] === "image")
        cur.image = key[2]!
          .trim()
          .split(/\s/)[0]!
          .replace(/[:@].*$/, "");
      if (key[1] === "labels" && UNPROBED_INLINE.test(key[2]!)) cur.unprobedUnreadable = true;
      if (key[1] === "network_mode") cur.networkMode = true;
      if (key[1] === "restart" && /^\s*["']no["']/.test(key[2]!)) cur.oneShot = true;
      continue;
    }
    if (section === "ports") {
      const port = /^ {6}- ["']?([^"'\s#]+)/.exec(line);
      if (port) cur.ports.push(port[1]!);
    } else if (section === "volumes") {
      const vol = /^ {6}- ["']?([^"'\s#]+)/.exec(line);
      if (vol) cur.volumes.push(vol[1]!);
    } else if (section === "networks") {
      // Both the list form and the mapping form, whose nested keys (aliases) sit deeper.
      const net = /^ {6}(?:- ["']?([A-Za-z0-9_-]+)|([A-Za-z0-9_-]+):)/.exec(line);
      if (net) cur.networks.push((net[1] ?? net[2])!);
    } else if (section === "environment") {
      const env = /^ {6}- ["']?PORT=(\d+)["']?\s*(?:#.*)?$/.exec(line);
      if (env) cur.envPort = Number(env[1]);
    } else if (section === "labels") {
      const label = /^ {6}construct\.healthz-port: *(["']?)(\d+)\1\s*(?:#.*)?$/.exec(line);
      const port = Number(label?.[2]);
      if (port >= 1 && port <= 65_535) cur.labelPort = port;
      readUnprobedLine(cur, line);
    } else if (section === "healthcheck") cur.healthcheck += `${line}\n`;
  }
  for (const b of blocks) {
    if (b.networks.length === 0 && !b.networkMode) b.networks.push("default");
  }
  return blocks;
}

function readUnprobedLine(block: Block, line: string): void {
  const mapping = UNPROBED_MAPPING.exec(line);
  const list = mapping ? null : UNPROBED_LIST.exec(line);
  const double = mapping?.[2] ?? list?.[1];
  const single = mapping?.[3] ?? list?.[2];
  if (double === undefined && single === undefined) {
    if (UNPROBED_LINE.test(line)) block.unprobedUnreadable = true;
    return;
  }
  const reason = double?.replace(/\\(["\\])/g, "$1") ?? single!.replaceAll("''", "'");
  // Blank is no reason, as the coverage script judges it.
  block.unprobedReason = reason.trim() || null;
}

// The port and path a healthcheck dials: an http URL, or the bash /dev/tcp form.
function healthTarget(healthcheck: string): { port: number; path: string } | null {
  const url = /http:\/\/[A-Za-z0-9.-]+:(\d+)(\/[^\s"'|]*)/.exec(healthcheck);
  if (url) return { port: Number(url[1]), path: url[2]! };
  const tcp = /\/dev\/tcp\/[0-9.]+\/(\d+)[\s\S]*?GET (\/\S*) HTTP/.exec(healthcheck);
  return tcp ? { port: Number(tcp[1]), path: tcp[2]! } : null;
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

/** What compose says about one first-party service, before any live check. */
export interface Candidate {
  name: string;
  /** The labelled port, else the one its healthcheck dials, else the first published one. */
  port: number | null;
  hostPort: number | null;
  /** The path its compose healthcheck dials, when that is an HTTP one. */
  healthPath: string | null;
  /** Where `port` came from, so a self row's basis does not claim more than the code did. */
  portSource: "label" | "healthcheck" | "published" | "environment" | null;
  networks: string[];
  /** Why its owner says not to probe it (`construct.unprobed`); null when it does not. */
  unprobedReason: string | null;
  /** True only for the service named SELF_REPO on the SELF_REPO image (see SELF_REPO). */
  self: boolean;
  /** True only for the service named WIKI_SERVICE on the WIKI_IMAGE image (see WIKI_SERVICE). */
  wiki: boolean;
}

/**
 * Candidates from compose text: first-party services only (image repo in `repoNames`, the
 * practices board's list), no one-shot containers, plus the one named wiki exception.
 * Throws when a candidate's `construct.unprobed` label cannot be read.
 */
export function readCandidates(compose: string, repoNames: ReadonlySet<string>): Candidate[] {
  const out: Candidate[] = [];
  const candidate = (b: Block, rest: Omit<Candidate, "name" | "networks" | "unprobedReason">) => {
    if (b.unprobedUnreadable) {
      throw new Error(
        `compose service ${b.name}: ${UNPROBED_LABEL} must be a quoted one-line reason without $`,
      );
    }
    out.push({ name: b.name, networks: b.networks, unprobedReason: b.unprobedReason, ...rest });
  };
  for (const b of readBlocks(compose)) {
    // Evaluated before the first-party filter, which would drop the nginx image.
    if (b.name === WIKI_SERVICE && b.image === WIKI_IMAGE && !b.oneShot) {
      candidate(b, {
        port: WIKI_PORT,
        hostPort: null,
        healthPath: null,
        portSource: null,
        self: false,
        wiki: true,
      });
      continue;
    }
    const repo = b.image ? repoForImage(b.image) : null;
    if (!repo || !repoNames.has(repo) || b.oneShot) continue;
    const hc = healthTarget(b.healthcheck);
    const firstPublished = /:(\d+)$/.exec(
      (b.ports[0] ?? "").replace(/\$\{[A-Z0-9_]+:-(\d+)\}/g, "$1"),
    );
    const self = repo === SELF_REPO && b.name === SELF_REPO;
    const published = firstPublished ? Number(firstPublished[1]) : null;
    // The label is a statement about /healthz; every other source is inferred from something
    // that may serve a different listener, so it wins.
    const portSource: Candidate["portSource"] =
      b.labelPort !== null
        ? "label"
        : hc
          ? "healthcheck"
          : published !== null
            ? "published"
            : self && b.envPort !== null
              ? "environment"
              : null;
    const port = b.labelPort ?? hc?.port ?? published ?? (self ? b.envPort : null);
    candidate(b, {
      port,
      hostPort: port === null ? null : publishedPort(b.ports, port),
      healthPath: hc?.path ?? null,
      portSource,
      self,
      wiki: false,
    });
  }
  return out;
}

/** Whether derivation should GET this candidate: only when compose alone does not settle it. */
export function needsLiveCheck(c: Candidate): boolean {
  return (
    c.unprobedReason === null &&
    c.portSource !== "label" &&
    c.healthPath !== CONTRACT_PATH &&
    c.hostPort !== null
  );
}

/** What a read-only GET of /healthz at derivation time found. */
export type Verification = "contract" | "other" | "unreachable";

/** The networks Satlink's own block joins: the only ones a probe can cross. */
export function satlinkNetworks(compose: string): ReadonlySet<string> {
  const self = readBlocks(compose).find((b) => b.name === SELF_REPO);
  if (!self || self.networks.length === 0) {
    throw new Error("compose has no satlink service on a network, so reachability is unknown");
  }
  return new Set(self.networks);
}

/**
 * The target for a candidate. A `construct.unprobed` label wins over everything: no URL, and
 * the label's reason is the basis. Then a `construct.healthz-port` label, then compose's own
 * healthcheck on exactly /healthz, settles it; failing that, a service is probed when
 * `verified` says it answered the contract at derivation. Anything else is registered
 * `unprobed` with the reason recorded. Unreachable at derivation means unprobed, so re-derive
 * when a service gains the contract.
 */
export function toTarget(
  c: Candidate,
  verified: Verification | null,
  reachable: ReadonlySet<string>,
): DerivedTarget {
  const target = (url: string | null, basis: string): DerivedTarget => ({
    name: c.name,
    url,
    hostPort: url === null ? null : c.hostPort,
    basis,
  });
  if (c.unprobedReason !== null) return target(null, c.unprobedReason);
  // A URL Satlink cannot dial would read `unreachable` forever, which is a claim about the
  // service. Checked first: no other source makes such a target probable.
  if (c.port !== null && !c.networks.some((n) => reachable.has(n))) {
    return target(null, "shares no Docker network with satlink");
  }
  // Never dialed at derivation (no host port): the contract is answered per probe, and an
  // empty bundle reads unhealthy there, which is what registering it is for.
  if (c.wiki) {
    return target(
      `http://${c.name}:${c.port}${CONTRACT_PATH}`,
      "wiki: port and path fixed in derive code, not verified at derivation",
    );
  }
  if (c.port === null)
    return target(null, c.self ? "self: no PORT in compose" : "no HTTP port in compose");
  const url = `http://${c.name}:${c.port}${CONTRACT_PATH}`;
  // Declared by the service's owner, so a service that is down while deriving stays probed.
  if (c.portSource === "label") {
    return target(url, `port from ${HEALTHZ_PORT_LABEL} label, not verified at derivation`);
  }
  if (c.healthPath === CONTRACT_PATH) return target(url, "compose healthcheck on /healthz");
  // Our own code, whose /healthz is invariant 6, and a service with no host port to dial. This
  // proves the contract answered at asOf, never liveness: only an outside observer can.
  if (c.self) {
    const from = { healthcheck: "healthcheck", published: "published port", environment: "PORT" };
    return target(
      url,
      `self: port from compose ${from[c.portSource!]}, not verified at derivation`,
    );
  }
  if (verified === "contract") return target(url, "contract verified at derivation");
  if (c.hostPort === null) return target(null, "no published port to verify");
  // Say why: a healthcheck on another path means the service may never have had a /healthz,
  // which a bare "did not answer" would leave a reader to guess. The path is compose's text.
  if (verified === "other")
    return target(
      null,
      c.healthPath === null
        ? "/healthz did not answer the contract at derivation"
        : `compose healthcheck dials ${c.healthPath}, not /healthz; /healthz did not answer the contract at derivation`,
    );
  return target(null, "unreachable at derivation");
}

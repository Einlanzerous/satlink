/** Router names longer than this are not attributed: the samples primary key is a btree
 * entry and Postgres refuses an index row over ~2.7 kB, which would fail the whole batch
 * and wedge the collector on one line. */
export const MAX_ROUTER_NAME_CHARS = 255;

const TIME_KEY = '"time":"';

/**
 * The log time of a line without parsing it. Traefik writes JSON keys sorted, so `time` is
 * at the end; the last occurrence is the real key because a quote inside a string value is
 * escaped (`\"`) and cannot form `"time":"`. Lets the backfill skip the weeks older than the
 * store's write horizon without a JSON.parse per line. Null means: parse the line properly.
 */
export function quickLineTime(line: string): number | null {
  const at = line.lastIndexOf(TIME_KEY);
  if (at < 0) return null;
  const from = at + TIME_KEY.length;
  const end = line.indexOf('"', from);
  if (end < 0) return null;
  const ms = Date.parse(line.slice(from, end));
  return Number.isNaN(ms) ? null : ms;
}

export type ParsedLine =
  | { kind: "request"; time: number; router: string; ms: number; upgrade: boolean; status: number }
  // A valid line no router handled (an unmatched 404): nothing to attribute it to.
  | { kind: "unrouted"; time: number }
  | { kind: "oversized_name"; time: number }
  | { kind: "malformed" };

/**
 * One access-log line, reduced to the four things the rollup keeps. Paths, hosts, client
 * addresses and any `request_*` header field are never read out of the object, so they
 * cannot reach a sample, a label or a log.
 *
 * WebSocket upgrades: Traefik logs a hijacked connection with DownstreamStatus 0 (observed
 * on every Catenary socket in the real log; 101 is what a non-hijacked upgrade response
 * would carry), and its Duration is the connection's lifetime, not a latency. A logged
 * `request_Upgrade: websocket` header (SATL-24 may add it) also marks one.
 */
export function parseLine(line: string, quickTime: number | null): ParsedLine {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return { kind: "malformed" };
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return { kind: "malformed" };
  const r = o as Record<string, unknown>;
  const time = quickTime ?? (typeof r.time === "string" ? Date.parse(r.time) : NaN);
  const status = r.DownstreamStatus;
  const duration = r.Duration;
  if (
    typeof status !== "number" ||
    !Number.isInteger(status) ||
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration < 0 ||
    Number.isNaN(time)
  ) {
    return { kind: "malformed" };
  }
  const router = r.RouterName;
  if (router === undefined || router === null || router === "") return { kind: "unrouted", time };
  if (typeof router !== "string") return { kind: "malformed" };
  if (router.length > MAX_ROUTER_NAME_CHARS) return { kind: "oversized_name", time };
  const upgradeHeader = r["request_Upgrade"];
  const upgrade =
    status === 101 ||
    status === 0 ||
    (typeof upgradeHeader === "string" && upgradeHeader.toLowerCase() === "websocket");
  return { kind: "request", time, router, ms: duration / 1e6, status, upgrade };
}

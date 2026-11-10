/** Router names longer than this are not attributed: the samples primary key is a btree
 * entry and Postgres refuses an index row over ~2.7 kB, which would fail the whole batch
 * and wedge the collector on one line. */
export const MAX_ROUTER_NAME_CHARS = 255;

/** A status-0 request this long is a hijacked (WebSocket) connection, not an abort. */
export const WEBSOCKET_MIN_MS = 1000;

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
  | {
      kind: "request";
      time: number;
      router: string;
      ms: number;
      status: number;
      upgrade: boolean;
      /** Status 0 and too short to be a socket: the client gave up before an answer. */
      aborted: boolean;
    }
  // A valid line no router handled (an unmatched 404): nothing to attribute it to.
  | { kind: "unrouted"; time: number }
  | { kind: "oversized_name"; time: number }
  | { kind: "malformed" };

/**
 * One access-log line, reduced to the four things the rollup keeps. Paths, hosts, client
 * addresses and any `request_*` header field are never read out of the object, so they
 * cannot reach a sample, a label or a log.
 *
 * WebSocket upgrades. A logged `request_Upgrade` header is authoritative when present
 * (SATL-24 may add it). Without it: status 101, or status 0 lasting at least
 * WEBSOCKET_MIN_MS. Traefik logs a hijacked connection with status 0, and a hijacked
 * connection's Duration is its lifetime (the real log: 833 of 852 status-0 lines last over a
 * minute, all on one router). Status 0 under that threshold is a client that left before
 * an answer (aborted handshakes): not a WebSocket, so it stays a request, is not a 5xx
 * and has no latency worth reporting.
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
  const ms = duration / 1e6;
  const header = r["request_Upgrade"];
  const upgrade =
    typeof header === "string"
      ? header.toLowerCase() === "websocket"
      : status === 101 || (status === 0 && ms >= WEBSOCKET_MIN_MS);
  return { kind: "request", time, router, ms, status, upgrade, aborted: status === 0 && !upgrade };
}

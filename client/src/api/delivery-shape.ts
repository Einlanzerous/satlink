import { ATTENTION_STATES, DELIVERY_STATE_CODES, type DeliveryResponse } from "@satlink/shared";
import { bool, list, num, reading, rec, str } from "./overview-shape";

// A structural check of exactly what the Delivery board dereferences (same stance as
// overview-shape.ts): a body it would crash on or draw a blank figure from is refused.

const nullableStr = (x: unknown): boolean => x === null || str(x);
// A time the board does arithmetic on: an unreadable one would print as NaN.
const time = (x: unknown): boolean => str(x) && !Number.isNaN(Date.parse(x));
const state = (x: unknown): boolean => str(x) && Object.hasOwn(DELIVERY_STATE_CODES, x);

const cell = (c: unknown): boolean =>
  rec(c) &&
  (c.kind === "no_record" || (c.kind === "state" && state(c.state) && nullableStr(c.version)));

const drift = (d: unknown): boolean =>
  rec(d) &&
  (d.kind === "in_step" ||
    d.kind === "not_comparable" ||
    (d.kind === "ahead" && num(d.releases) && (d.since === null || time(d.since))));

const deploy = (d: unknown): boolean =>
  rec(d) && (d.kind === "none" || ((d.kind === "reported" || d.kind === "future") && time(d.at)));

const row = (r: unknown): boolean =>
  rec(r) && str(r.service) && cell(r.prod) && cell(r.dev) && drift(r.drift) && deploy(r.lastDeploy);

const attention = (a: unknown): boolean =>
  rec(a) &&
  str(a.service) &&
  str(a.env) &&
  ATTENTION_STATES.some((s) => s === a.state) &&
  nullableStr(a.version) &&
  rec(a.since) &&
  time(a.since.at) &&
  bool(a.since.exact);

const board = (v: unknown): boolean =>
  rec(v) &&
  num(v.services) &&
  num(v.comparable) &&
  num(v.ahead) &&
  num(v.undatedAhead) &&
  (v.longestWait === null ||
    (rec(v.longestWait) &&
      str(v.longestWait.service) &&
      nullableStr(v.longestWait.devVersion) &&
      time(v.longestWait.since))) &&
  list(v.attention, attention) &&
  list(v.rows, row);

export function isDelivery(body: unknown): body is DeliveryResponse {
  return rec(body) && time(body.generatedAt) && reading(body.board, board);
}

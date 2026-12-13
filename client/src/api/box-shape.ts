import { BOX_TEMP_LINES, type BoxRange, type BoxResponse } from "@satlink/shared";
import { bool, list, num, rec, reading, str, type Rec } from "./overview-shape";

// The box board's boundary check, in the style of overview-shape.ts: it refuses a body the board
// would crash on or misdraw. The views still switch on `kind` exhaustively.

const point = (p: unknown): boolean =>
  rec(p) &&
  str(p.at) &&
  (p.kind === "unavailable" || (p.kind === "value" && num(p.mean) && num(p.max)));

const series = (v: unknown): v is Rec =>
  rec(v) && list(v.points, point) && (v.since === null || str(v.since));
const capacity = (v: unknown): boolean => series(v) && num(v.totalBytes);

const sensor = (r: unknown): boolean =>
  rec(r) &&
  str(r.id) &&
  str(r.label) &&
  ["cpu", "gpu", "drive", "board", "nic", "other"].includes(r.source as string) &&
  num(r.celsius) &&
  num(r.max24h) &&
  str(r.asOf) &&
  bool(r.stale);

const container = (c: unknown): boolean =>
  rec(c) &&
  str(c.name) &&
  num(c.usedBytes) &&
  (c.limitBytes === null || num(c.limitBytes)) &&
  rec(c.change7d) &&
  (c.change7d.kind === "unavailable" || (c.change7d.kind === "value" && num(c.change7d.bytes))) &&
  list(c.trend, (p) => p === null || num(p));

const growth = (g: unknown): boolean =>
  rec(g) && (g.kind === "unavailable" || (g.kind === "value" && num(g.bytes) && str(g.from)));

const mem = (v: unknown): boolean => rec(v) && num(v.usedBytes) && num(v.totalBytes);
const hottest = (v: unknown): boolean => rec(v) && str(v.label) && num(v.celsius);

export function isBox(body: unknown, range: BoxRange): body is BoxResponse {
  if (!rec(body) || body.range !== range) return false;
  if (!str(body.generatedAt) || !str(body.from) || !str(body.to)) return false;
  const { now, charts, sensors, diskGrowth } = body;
  return (
    rec(now) &&
    reading(now.cpuPercent, num) &&
    reading(now.load, (v) => rec(v) && num(v.load1) && num(v.load5) && num(v.load15)) &&
    reading(now.uptime, (v) => rec(v) && num(v.seconds) && str(v.bootedAt)) &&
    reading(now.gpuBusyPercent, num) &&
    reading(now.gpuPowerW, num) &&
    reading(now.gpuFanRpm, num) &&
    reading(now.hottest, hottest) &&
    reading(now.drive, hottest) &&
    reading(body.memory, mem) &&
    reading(body.gpu, (v) => rec(v) && list(v.cards, (c) => rec(c) && str(c.card) && mem(c))) &&
    reading(
      body.backup,
      (v) => rec(v) && list(v.destinations, (d) => rec(d) && str(d.destination) && str(d.result)),
    ) &&
    list(
      body.disks,
      (d) =>
        rec(d) &&
        str(d.mount) &&
        reading(d.reading, (v) => rec(v) && mem(v) && rec(v.forecast) && str(v.forecast.kind)),
    ) &&
    rec(diskGrowth) &&
    Object.values(diskGrowth).every(growth) &&
    rec(charts) &&
    reading(charts.cpu, series) &&
    reading(charts.memory, capacity) &&
    reading(
      charts.gpu,
      (v) => rec(v) && list(v.cards, (c) => rec(c) && str(c.card) && capacity(c)),
    ) &&
    list(
      charts.temps,
      (t) => rec(t) && BOX_TEMP_LINES.some((l) => l === t.line) && reading(t.reading, series),
    ) &&
    reading(body.containers, (v) => rec(v) && list(v.rows, container)) &&
    rec(sensors) &&
    reading(sensors.board, (v) => list(v, sensor)) &&
    reading(sensors.gpu, (v) => list(v, sensor)) &&
    [body.network, body.diskIo, body.storageUse].every((r) => reading(r))
  );
}

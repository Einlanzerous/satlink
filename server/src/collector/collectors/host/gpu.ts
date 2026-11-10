import { execFile } from "node:child_process";
import { HOST_METRIC } from "@satlink/shared";
import { clock } from "../../../store/types.js";
import type { SampleInput } from "../../../store/samples.js";
import type { Collector } from "../../types.js";

export interface GpuReading {
  /** `host:gpu` for card0 from either source, `host:gpu:cardN` for N > 0 (see parseRocmSmi). */
  subject: string;
  used: number;
  total: number;
}
export type GpuParse = { readings: GpuReading[] } | { unreadable: string };

const BYTES = /^\d+$/;

/**
 * `rocm-smi --showmeminfo vram --json`: `{"card0": {"VRAM Total Memory (B)": "<bytes>",
 * "VRAM Total Used Memory (B)": "<bytes>"}}`. Values are decimal strings. Only `cardN`
 * keys are read (newer builds add a `system` key); a card missing either field is skipped
 * and, if none is left, the whole read is unreadable rather than zero. card0 is the subject
 * `host:gpu`, the one Aperture (which shells out to rocm-smi) also writes, so a fallback
 * continues the same series instead of starting a second; other cards are `host:gpu:cardN`.
 */
export function parseRocmSmi(stdout: string): GpuParse {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return { unreadable: "rocm-smi output is not JSON" };
  }
  if (typeof doc !== "object" || doc === null)
    return { unreadable: "rocm-smi output is not an object" };
  const readings: GpuReading[] = [];
  for (const [key, val] of Object.entries(doc)) {
    if (!/^card\d+$/.test(key) || typeof val !== "object" || val === null) continue;
    const rec = val as Record<string, unknown>;
    const total = rec["VRAM Total Memory (B)"];
    const used = rec["VRAM Total Used Memory (B)"];
    if (typeof total !== "string" || typeof used !== "string") continue;
    if (!BYTES.test(total) || !BYTES.test(used)) continue;
    const t = Number(total);
    const u = Number(used);
    if (t === 0 || u > t) continue;
    readings.push({ subject: key === "card0" ? "host:gpu" : `host:gpu:${key}`, used: u, total: t });
  }
  if (readings.length === 0) return { unreadable: "rocm-smi reported no card with VRAM figures" };
  return { readings };
}

/**
 * Aperture's `GET /api/system/resources`: `gpu` is null when the metric is disabled,
 * and `{available, vramUsed, vramTotal, ...}` (bytes) otherwise; `available: false`
 * means Aperture has no adapter or its own probe failed.
 */
export function parseApertureResources(body: unknown): GpuParse {
  const gpu = (body as { gpu?: unknown } | null)?.gpu;
  if (typeof gpu !== "object" || gpu === null)
    return { unreadable: "aperture reports no gpu block" };
  const g = gpu as Record<string, unknown>;
  if (g.available !== true) return { unreadable: "aperture reports the gpu as unavailable" };
  const used = g.vramUsed;
  const total = g.vramTotal;
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(total)) {
    return { unreadable: "aperture gpu block lacks integer vramUsed/vramTotal" };
  }
  if ((total as number) <= 0 || (used as number) < 0 || (used as number) > (total as number)) {
    return { unreadable: "aperture gpu vram figures are out of range" };
  }
  return { readings: [{ subject: "host:gpu", used: used as number, total: total as number }] };
}

export type RunRocmSmi = (signal: AbortSignal) => Promise<string>;
export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

const SOURCE_TIMEOUT_MS = 4_000;

const defaultRunRocmSmi =
  (bin: string): RunRocmSmi =>
  (signal) =>
    new Promise((resolve, reject) => {
      execFile(
        bin,
        ["--showmeminfo", "vram", "--json"],
        { timeout: SOURCE_TIMEOUT_MS, killSignal: "SIGKILL", signal, maxBuffer: 1 << 20 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
    });

const defaultFetchJson: FetchJson = async (url, signal) => {
  // GET only; redirects are refused so a base URL cannot bounce the read elsewhere.
  const res = await fetch(url, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(SOURCE_TIMEOUT_MS)]),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export interface GpuDeps {
  rocmSmiBin: string;
  /** Base URL of Aperture (no trailing path); unset means the fallback is not configured. */
  apertureUrl: string | undefined;
  runRocmSmi?: RunRocmSmi;
  fetchJson?: FetchJson;
  now?: () => Date;
}

/**
 * Sources in order: rocm-smi (ground truth for VRAM, docs/comfyui.md in construct-server),
 * then Aperture. A rocm-smi that is present but unreadable falls through too, and every
 * failure is named in the `unavailable` reason so a dead source is not hidden by a working
 * one's silence.
 */
export function createGpuCollector(deps: GpuDeps): Collector {
  const run = deps.runRocmSmi ?? defaultRunRocmSmi(deps.rocmSmiBin);
  const getJson = deps.fetchJson ?? defaultFetchJson;
  const now = deps.now ?? clock.now;
  return {
    name: "host-gpu",
    intervalMs: 60_000,
    timeoutMs: 10_000,
    async collect({ signal }) {
      const why: string[] = [];
      let readings: GpuReading[] | undefined;
      try {
        const p = parseRocmSmi(await run(signal));
        if ("readings" in p) readings = p.readings;
        else why.push(p.unreadable);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        why.push(
          `rocm-smi: ${code === "ENOENT" ? "not installed" : ((err as Error).message ?? "failed")}`,
        );
      }
      if (!readings) {
        if (!deps.apertureUrl) {
          why.push("aperture fallback not configured");
        } else {
          try {
            const url = `${deps.apertureUrl.replace(/\/+$/, "")}/api/system/resources`;
            const p = parseApertureResources(await getJson(url, signal));
            if ("readings" in p) readings = p.readings;
            else why.push(p.unreadable);
          } catch (err) {
            why.push(`aperture: ${(err as Error).message}`);
          }
        }
      }
      if (!readings) return { unavailable: why.join("; ") };
      const ts = now();
      const samples: SampleInput[] = readings.flatMap((r) => [
        { subject: r.subject, metric: HOST_METRIC.gpuMemUsedBytes, ts, value: r.used },
        { subject: r.subject, metric: HOST_METRIC.gpuMemTotalBytes, ts, value: r.total },
      ]);
      return { samples };
    },
  };
}

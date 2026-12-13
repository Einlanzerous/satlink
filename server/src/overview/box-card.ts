import { BACKUP_RESULT, CONTAINER_MEMORY_METRIC, HOST_METRIC, type BoxCard } from "@satlink/shared";
import { forecastDiskFull } from "../forecast.js";
import { STALE_AFTER_INTERVALS } from "../collector/status.js";
import { COLLECTOR, noSamples, provenance, type Gate } from "./gate.js";
import { unrecognised } from "./readings.js";
import { latestKey } from "./shape.js";
import type { LatestSample, Snapshot } from "./types.js";

// The box's readings, shared by the Overview's card and The box page (SATL-142) so the two cannot
// disagree about what a disk, a GPU card or a backup sample means. Pure.

export type BoxSnapshot = Pick<Snapshot, "now" | "latest" | "mounts" | "diskDaily">;

/** The newest good sample of one of the box's collectors, for a failing run's "last good". */
export function boxLastGood(s: Pick<Snapshot, "latest" | "mounts">, name: string): Date | null {
  const newestOf = (match: (r: { subject: string; metric: string }) => boolean) => {
    let best: Date | null = null;
    for (const r of s.latest.values()) if (match(r) && (best === null || r.ts > best)) best = r.ts;
    return best;
  };
  if (name === COLLECTOR.containerMemory) {
    return newestOf((r) => r.metric === CONTAINER_MEMORY_METRIC.usageBytes);
  }
  if (name === COLLECTOR.memory) return newestOf((r) => r.subject === "host:memory");
  if (name === COLLECTOR.gpu) return newestOf((r) => r.subject.startsWith("host:gpu"));
  if (name === COLLECTOR.backup) return newestOf((r) => r.subject.startsWith("backup:"));
  const mount = s.mounts.find((m) => COLLECTOR.disk(m) === name);
  return mount === undefined ? null : newestOf((r) => r.subject === `host:${mount}`);
}

export function buildBoxCard(s: BoxSnapshot, gate: (name: string) => Gate): BoxCard {
  const sample = (subject: string, metric: string): LatestSample | undefined =>
    s.latest.get(latestKey(subject, metric));
  const pair = (subject: string, usedMetric: string, totalMetric: string) => {
    const used = sample(subject, usedMetric);
    const total = sample(subject, totalMetric);
    return used && total ? { used, total } : null;
  };

  // Absent, or not a positive integer, is "not known": the client then cannot dedupe the drive.
  const deviceIdOf = (mount: string): number | null => {
    const v = sample(`host:${mount}`, HOST_METRIC.diskDeviceId)?.value;
    return v !== undefined && Number.isSafeInteger(v) && v > 0 ? v : null;
  };

  const disks: BoxCard["disks"] = s.mounts.map((mount) => {
    const g = gate(COLLECTOR.disk(mount));
    if (!g.open) return { mount, reading: g.reading };
    const p = pair(`host:${mount}`, HOST_METRIC.diskUsedBytes, HOST_METRIC.diskTotalBytes);
    if (!p) return { mount, reading: noSamples(g) };
    if (!(p.total.value > 0)) return { mount, reading: unrecognised(g) };
    return {
      mount,
      reading: {
        kind: "value",
        ...provenance(g, p.used.ts, s.now),
        value: {
          mount,
          usedBytes: p.used.value,
          totalBytes: p.total.value,
          usedFraction: p.used.value / p.total.value,
          deviceId: deviceIdOf(mount),
          forecast: forecastDiskFull(s.diskDaily.get(mount) ?? [], p.total.value, s.now),
        },
      },
    };
  });

  const memG = gate(COLLECTOR.memory);
  const memP = memG.open
    ? pair("host:memory", HOST_METRIC.memUsedBytes, HOST_METRIC.memTotalBytes)
    : null;
  const memory: BoxCard["memory"] = !memG.open
    ? memG.reading
    : !memP
      ? noSamples(memG)
      : {
          kind: "value",
          ...provenance(memG, memP.used.ts, s.now),
          value: { usedBytes: memP.used.value, totalBytes: memP.total.value },
        };

  const gpuG = gate(COLLECTOR.gpu);
  let gpu: BoxCard["gpu"];
  if (!gpuG.open) gpu = gpuG.reading;
  else {
    const cards = [...s.latest.values()]
      .filter(
        (r) =>
          r.metric === HOST_METRIC.gpuMemUsedBytes && /^host:gpu(?::card\d+)?$/.test(r.subject),
      )
      .flatMap((used) => {
        const total = sample(used.subject, HOST_METRIC.gpuMemTotalBytes);
        return total
          ? [
              {
                card:
                  used.subject === "host:gpu" ? "card0" : used.subject.slice("host:gpu:".length),
                used,
                total,
              },
            ]
          : [];
      })
      .sort((a, b) => a.card.localeCompare(b.card));
    // The oldest card sets the age: a fresh card must not make a stale one look current.
    const oldest = cards.reduce<Date | null>(
      (o, c) => (o === null || c.used.ts < o ? c.used.ts : o),
      null,
    );
    gpu =
      oldest === null
        ? noSamples(gpuG)
        : {
            kind: "value",
            ...provenance(gpuG, oldest, s.now),
            value: {
              cards: cards.map((c) => ({
                card: c.card,
                usedBytes: c.used.value,
                totalBytes: c.total.value,
              })),
            },
          };
  }

  const backupG = gate(COLLECTOR.backup);
  const resultName = new Map(
    Object.entries(BACKUP_RESULT).map(([name, code]) => [code as number, name]),
  );
  let backup: BoxCard["backup"];
  if (!backupG.open) backup = backupG.reading;
  else {
    const dests = [...s.latest.values()].filter(
      (r) => r.metric === HOST_METRIC.backupResult && r.subject.startsWith("backup:"),
    );
    const named = dests.map((r) => ({
      r,
      name: resultName.get(r.value) as keyof typeof BACKUP_RESULT | undefined,
    }));
    if (dests.length === 0) backup = noSamples(backupG);
    else if (named.some((d) => d.name === undefined)) backup = unrecognised(backupG);
    else {
      const oldest = dests.reduce((o, r) => (r.ts < o ? r.ts : o), dests[0]!.ts);
      backup = {
        kind: "value",
        ...provenance(backupG, oldest, s.now),
        value: {
          destinations: named
            .map(({ r, name }) => {
              const last = sample(r.subject, HOST_METRIC.backupLastSuccessEpochS);
              return {
                destination: r.subject.slice("backup:".length),
                result: name!,
                lastSuccessAt: last ? new Date(last.value * 1000).toISOString() : null,
                ageS: last ? Math.max(0, Math.floor(s.now.getTime() / 1000 - last.value)) : null,
              };
            })
            .sort((a, b) => a.destination.localeCompare(b.destination)),
        },
      };
    }
  }

  // Per-container memory (SATL-45). The store keeps a series per container name for a day, so a
  // container that was stopped or removed would otherwise stay on the card: only series within
  // two intervals of the newest one are listed (the collector writes every container at once).
  const cmG = gate(COLLECTOR.containerMemory);
  let containerMemory: BoxCard["containerMemory"];
  if (!cmG.open) containerMemory = cmG.reading;
  else {
    const all = [...s.latest.values()].filter(
      (r) => r.metric === CONTAINER_MEMORY_METRIC.usageBytes,
    );
    const newestTs = all.reduce<Date | null>((n, r) => (n === null || r.ts > n ? r.ts : n), null);
    const current =
      newestTs === null
        ? []
        : all.filter(
            (r) => newestTs.getTime() - r.ts.getTime() <= STALE_AFTER_INTERVALS * cmG.intervalMs,
          );
    if (current.length === 0) containerMemory = noSamples(cmG);
    else {
      const oldest = current.reduce((o, r) => (r.ts < o ? r.ts : o), current[0]!.ts);
      containerMemory = {
        kind: "value",
        ...provenance(cmG, oldest, s.now),
        value: {
          containers: current
            .map((r) => {
              const limit = sample(r.subject, CONTAINER_MEMORY_METRIC.limitBytes);
              // A limit sample from another run (the container gained or lost its limit since) is
              // not this reading's limit: it must share the usage sample's instant.
              const sameRun = limit !== undefined && limit.ts.getTime() === r.ts.getTime();
              return {
                name: r.subject,
                usedBytes: r.value,
                limitBytes: sameRun && limit.value > 0 ? limit.value : null,
              };
            })
            .sort((a, b) => b.usedBytes - a.usedBytes || a.name.localeCompare(b.name)),
        },
      };
    }
  }

  return { disks, memory, gpu, backup, containerMemory };
}

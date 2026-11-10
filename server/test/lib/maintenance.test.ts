import { afterEach, describe, expect, test } from "bun:test";
import {
  maintenanceTasks,
  RETENTION_TASK,
  ROLLUP_TASK,
  TouchedHours,
  type MaintenanceStore,
} from "../../src/collector/maintenance";
import { clock } from "../../src/store/types";

const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});
const setNow = (iso: string) => {
  clock.now = () => new Date(iso);
};
const hour = (iso: string) => new Date(iso);
const signal = () => new AbortController().signal;

function fakeStore(over: Partial<MaintenanceStore> = {}) {
  const calls: string[] = [];
  const store: MaintenanceStore = {
    rollupHour: async (h) => {
      calls.push(`roll ${h.toISOString()}`);
      return 1;
    },
    applyRetention: async () => {
      calls.push("retention");
      return { deletedSamples: 0, trimmedRuns: 0, skippedHours: [] };
    },
    latestRolledHour: async () => hour("2026-06-01T00:00:00Z"),
    newestSampleTs: async () => clock.now(),
    ...over,
  };
  return { store, calls };
}

function tasks(store: MaintenanceStore, touched = new TouchedHours(), collectorLagMs = 0) {
  const [rollup, retention] = maintenanceTasks({ store, touched, collectorLagMs });
  expect(rollup!.name).toBe(ROLLUP_TASK);
  expect(retention!.name).toBe(RETENTION_TASK);
  return { rollup: rollup!, retention: retention!, touched };
}

describe("rollup job", () => {
  test("rolls hour H no earlier than H + 1h + collector interval + max run time", async () => {
    // Lag 10 min: hour 02:00 is rollable from 03:10, not before.
    const { store, calls } = fakeStore({
      latestRolledHour: async () => hour("2026-06-01T02:00:00Z"),
    });
    const { rollup } = tasks(store, new TouchedHours(), 10 * 60_000);
    setNow("2026-06-01T03:09:59Z");
    await rollup.run(signal());
    expect(calls).toEqual([]);
    setNow("2026-06-01T03:10:00Z");
    await rollup.run(signal());
    expect(calls).toEqual(["roll 2026-06-01T02:00:00.000Z"]);
  });

  test("catches up every missed hour in order after downtime, then does not repeat them", async () => {
    const { store, calls } = fakeStore({
      latestRolledHour: async () => hour("2026-06-01T00:00:00Z"),
    });
    const { rollup } = tasks(store);
    setNow("2026-06-01T04:30:00Z");
    await rollup.run(signal());
    expect(calls).toEqual([
      "roll 2026-06-01T00:00:00.000Z",
      "roll 2026-06-01T01:00:00.000Z",
      "roll 2026-06-01T02:00:00.000Z",
      "roll 2026-06-01T03:00:00.000Z",
    ]);
    calls.length = 0;
    await rollup.run(signal());
    expect(calls).toEqual([]);
  });

  test("with no rollups at all it starts at the write horizon, never further back", async () => {
    const { store, calls } = fakeStore({ latestRolledHour: async () => null });
    const { rollup } = tasks(store);
    setNow("2026-06-30T10:30:00Z");
    await rollup.run(signal());
    // Horizon is 29 days back, hour-floored: 2026-06-01T10:00 through 2026-06-30T09:00.
    expect(calls[0]).toBe("roll 2026-06-01T10:00:00.000Z");
    expect(calls.at(-1)).toBe("roll 2026-06-30T09:00:00.000Z");
    expect(calls).toHaveLength(29 * 24);
  });

  test("re-rolls a touched hour that was already rolled, and only that one", async () => {
    const { store, calls } = fakeStore({
      latestRolledHour: async () => hour("2026-06-01T03:00:00Z"),
    });
    const touched = new TouchedHours();
    const { rollup } = tasks(store, touched);
    setNow("2026-06-01T05:30:00Z"); // rolls 03:00, 04:00; next hour is 05:00
    await rollup.run(signal());
    calls.length = 0;

    touched.add([
      hour("2026-06-01T03:00:00Z"), // rolled already: re-roll
      hour("2026-06-01T05:00:00Z"), // not rolled yet: the regular pass will get it
    ]);
    await rollup.run(signal());
    expect(calls).toEqual(["roll 2026-06-01T03:00:00.000Z"]);
    expect(touched.pending()).toEqual([]);
    calls.length = 0;
    await rollup.run(signal());
    expect(calls).toEqual([]); // drained: not re-rolled again
  });

  test("a failed roll resumes at the same hour and keeps its touched hours", async () => {
    let failing = true;
    const { store, calls } = fakeStore({
      latestRolledHour: async () => hour("2026-06-01T00:00:00Z"),
      rollupHour: async (h) => {
        calls.push(`roll ${h.toISOString()}`);
        if (failing && h.getUTCHours() === 1) throw new Error("db blip");
        return 1;
      },
    });
    const touched = new TouchedHours();
    touched.add([hour("2026-06-01T00:00:00Z")]);
    const { rollup } = tasks(store, touched);
    setNow("2026-06-01T03:30:00Z");
    await expect(rollup.run(signal())).rejects.toThrow("db blip");
    failing = false;
    calls.length = 0;
    await rollup.run(signal());
    expect(calls[0]).toBe("roll 2026-06-01T01:00:00.000Z");
    expect(calls).toContain("roll 2026-06-01T02:00:00.000Z");
  });

  test("stops between hours when aborted", async () => {
    const { store, calls } = fakeStore();
    const { rollup } = tasks(store);
    setNow("2026-06-01T05:30:00Z");
    const c = new AbortController();
    c.abort(new Error("stopping"));
    await expect(rollup.run(c.signal)).rejects.toThrow("stopping");
    expect(calls).toEqual([]);
  });
});

describe("retention job: clock guard", () => {
  test("refuses to prune when the clock is ahead of the data, touching nothing", async () => {
    const { store, calls } = fakeStore({
      newestSampleTs: async () => hour("2026-06-01T12:20:00Z"),
    });
    setNow("2026-07-31T12:30:00Z"); // 60 days fast
    await expect(tasks(store).retention.run(signal())).rejects.toThrow(
      "clock ahead of data: refusing to prune live hours",
    );
    expect(calls).toEqual([]);
  });

  test("an empty table has nothing to guard", async () => {
    const { store, calls } = fakeStore({ newestSampleTs: async () => null });
    await tasks(store).retention.run(signal());
    expect(calls).toEqual(["retention"]);
  });
});

describe("retention job: the ordering contract", () => {
  const stuck = [hour("2026-04-01T00:00:00Z"), hour("2026-04-01T01:00:00Z")];

  test("rolls every skipped hour BEFORE the second retention pass", async () => {
    let pass = 0;
    const { store, calls } = fakeStore({
      applyRetention: async () => {
        pass += 1;
        calls.push(`retention#${pass}`);
        return pass === 1
          ? { deletedSamples: 0, trimmedRuns: 2, skippedHours: stuck }
          : { deletedSamples: 120, trimmedRuns: 0, skippedHours: [] };
      },
    });
    const { retention } = tasks(store);
    const out = await retention.run(signal());
    expect(calls).toEqual([
      "retention#1",
      "roll 2026-04-01T00:00:00.000Z",
      "roll 2026-04-01T01:00:00.000Z",
      "retention#2",
    ]);
    expect(out).toMatchObject({ status: "ok" });
    expect(out.status === "ok" && out.note).toContain("deleted 120");
  });

  test("a clean first pass is not followed by pointless rolls or a second pass", async () => {
    const { store, calls } = fakeStore();
    await tasks(store).retention.run(signal());
    expect(calls).toEqual(["retention"]);
  });

  test("hours that stay unprunable after re-rolling are an error, not a quiet ok", async () => {
    const { store } = fakeStore({
      applyRetention: async () => ({ deletedSamples: 0, trimmedRuns: 0, skippedHours: stuck }),
    });
    await expect(tasks(store).retention.run(signal())).rejects.toThrow(
      "2 hour(s) past retention still hold raw rows",
    );
  });
});

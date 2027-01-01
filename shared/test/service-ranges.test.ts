import { expect, test } from "bun:test";
import {
  DEFAULT_SERVICE_RANGE,
  SERVICE_CHART_SETTLE_MS,
  SERVICE_RANGES,
  SERVICE_RANGE_SPECS,
} from "../src/services";

test("each preset is a whole number of minute-aligned buckets and the default is one of them", () => {
  expect(SERVICE_RANGES).toEqual(["1h", "3h", "24h", "3d"]);
  expect(SERVICE_RANGES).toContain(DEFAULT_SERVICE_RANGE);
  const spans = SERVICE_RANGES.map((r) => {
    const { bucketSeconds, buckets } = SERVICE_RANGE_SPECS[r];
    expect(bucketSeconds % 60).toBe(0);
    // A bucket divides the hour or is a whole number of hours, so the epoch grid never splits an hour.
    expect(3600 % bucketSeconds === 0 || bucketSeconds % 3600 === 0).toBe(true);
    return bucketSeconds * buckets;
  });
  expect(spans).toEqual([3600, 3 * 3600, 24 * 3600, 3 * 86_400]);
});

test("the 24 h preset uses 15-minute buckets, the operator's ruling 3", () => {
  expect(SERVICE_RANGE_SPECS["24h"]).toEqual({ bucketSeconds: 900, buckets: 96 });
});

test("the settle line is five minutes", () => {
  expect(SERVICE_CHART_SETTLE_MS).toBe(300_000);
});

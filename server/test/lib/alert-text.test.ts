import { describe, expect, test } from "bun:test";

import { localSpan, localTime } from "../../src/alerts/clock-text";
import { downMessage, recoveredMessage } from "../../src/alerts/judge";

const W = { subject: "traefik", sources: ["container" as const] };
const z = (iso: string) => new Date(iso);

describe("local clock text", () => {
  test("Chicago local time whatever the host zone", () => {
    const was = process.env.TZ;
    try {
      for (const tz of ["UTC", "Asia/Tokyo", "America/Chicago"]) {
        process.env.TZ = tz;
        expect(localTime(z("2026-12-31T20:27:00Z"))).toBe("14:27");
        expect(localTime(z("2026-07-01T19:27:00Z"))).toBe("14:27");
      }
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });

  test("midnight is 00:xx, never 24:xx", () => {
    expect(localTime(z("2026-12-31T06:05:00Z"))).toBe("00:05");
    expect(localTime(z("2026-12-31T05:59:00Z"))).toBe("23:59");
  });

  test("a span inside one local day states the date once", () => {
    expect(localSpan(z("2026-12-31T20:27:00Z"), z("2026-12-31T20:38:00Z"))).toBe(
      "Dec 31 14:27 → 14:38",
    );
  });

  test("a span across local midnight carries both dates", () => {
    expect(localSpan(z("2026-12-31T05:50:00Z"), z("2026-12-31T06:10:00Z"))).toBe(
      "Dec 30 23:50 → Dec 31 00:10",
    );
    // 23:00 UTC is the same local day in winter; what counts is the local date, not the UTC one.
    expect(localSpan(z("2026-12-31T05:50:00Z"), z("2026-12-31T05:58:00Z"))).toBe(
      "Dec 30 23:50 → 23:58",
    );
  });
});

describe("the outage texts", () => {
  test("DOWN is the state line then the cause and start", () => {
    expect(downMessage(W, z("2026-12-31T20:27:00Z"), "Container healthcheck unhealthy")).toBe(
      "🔴 traefik is DOWN\nContainer healthcheck unhealthy · since Dec 31 14:27",
    );
  });

  test("RECOVERED says how long and when, in plain text with no link or markup", () => {
    const m = recoveredMessage(W, z("2026-12-31T20:27:00Z"), z("2026-12-31T20:38:14Z"));
    expect(m).toBe("🟢 traefik RECOVERED · down 11 min\nDec 31 14:27 → 14:38");
    expect(m).not.toMatch(/\*\*|\]\(|https?:/);
  });

  test("across the fall-back change the duration is the true one", () => {
    // 2026-11-01: 01:30 CDT (06:30Z) to 01:10 CST (07:10Z) is 40 real minutes, and reads 01:30 → 01:10.
    const m = recoveredMessage(W, z("2026-11-01T06:30:00Z"), z("2026-11-01T07:10:00Z"));
    expect(m).toStartWith("🟢 traefik RECOVERED · down 40 min");
  });

  test("a sub-minute outage says 1 min, not 0", () => {
    expect(recoveredMessage(W, z("2026-12-31T20:27:00Z"), z("2026-12-31T20:27:10Z"))).toContain(
      "down 1 min",
    );
  });
});

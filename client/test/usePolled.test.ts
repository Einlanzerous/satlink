import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import type { ApiError, ApiResult } from "../src/api/client";
import { POLL_INTERVAL_MS, usePolled } from "../src/composables/usePolled";
import { PRACTICES_POLL_MS } from "../src/lib/practices";

interface Call {
  key: string;
  signal: AbortSignal;
  resolve: (r: ApiResult<string>) => void;
}

// A read the test settles by hand, so an answer can arrive late, or never.
function setup(
  interval: number = POLL_INTERVAL_MS,
  reader?: (signal: AbortSignal) => Promise<ApiResult<string>>,
) {
  const key = ref("a");
  const calls: Call[] = [];
  const read = (signal: AbortSignal) =>
    new Promise<ApiResult<string>>((resolve) => calls.push({ key: key.value, signal, resolve }));
  let polled!: ReturnType<typeof usePolled<string>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        polled = usePolled(reader ?? read, key, interval);
        return () => h("div");
      },
    }),
  );
  mounted.push(wrapper);
  return { key, calls, polled, wrapper };
}

const ok = (data: string): ApiResult<string> => ({ ok: true, data });

const fail = (error: ApiError = "network"): ApiResult<string> => ({
  ok: false,
  error,
  detail: { path: "/thing" },
});

const reload = vi.fn();
const mounted: Array<{ unmount(): void }> = [];
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  reload.mockReset();
});

/** Settles the newest read. */
async function settle(calls: Call[], result: ApiResult<string>) {
  calls.at(-1)!.resolve(result);
  await vi.advanceTimersByTimeAsync(0);
}

/** Asserts that the next read starts exactly `delay` ms from now. */
async function nextReadAfter(calls: Call[], delay: number) {
  const before = calls.length;
  await vi.advanceTimersByTimeAsync(delay - 1);
  expect(calls).toHaveLength(before);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toHaveLength(before + 1);
}

/** A reader holding good data, with the next read already started. */
async function withData(interval = POLL_INTERVAL_MS) {
  const s = setup(interval);
  await settle(s.calls, ok("A"));
  await vi.advanceTimersByTimeAsync(interval);
  return s;
}

const hide = (hidden: boolean) => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  document.dispatchEvent(new Event("visibilitychange"));
};
const online = () => window.dispatchEvent(new Event("online"));

describe("usePolled", () => {
  test("an answer for the old key that arrives late is dropped", async () => {
    const { key, calls, polled } = setup();
    key.value = "b";
    await nextTick();
    expect(calls.map((c) => c.key)).toEqual(["a", "b"]);

    calls[1]!.resolve(ok("B"));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]!.resolve(ok("A"));
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBe("B");
  });

  test("a late failure for the old key is not surfaced as an error", async () => {
    const { key, calls, polled } = setup();
    key.value = "b";
    await nextTick();
    calls[1]!.resolve(ok("B"));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]!.resolve({ ok: false, error: "network" });
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.error.value).toBeNull();
    expect(polled.data.value).toBe("B");
  });

  test("a key change aborts the old request and starts the new one at once", async () => {
    const { key, calls, polled } = setup();
    expect(calls).toHaveLength(1); // never settles
    key.value = "b";
    await nextTick();
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls).toHaveLength(2);
    calls[1]!.resolve(ok("B"));
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBe("B");
    expect(polled.loading.value).toBe(false);
  });

  test("an answer after unmount does nothing", async () => {
    const { calls, polled, wrapper } = setup();
    wrapper.unmount();
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.resolve(ok("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBeNull();
    expect(polled.updatedAt.value).toBeNull();
  });

  test("polls of the same key never overlap", async () => {
    const { calls } = setup();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve(ok("A"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(calls).toHaveLength(2);
  });
});

describe("retries", () => {
  test.each([POLL_INTERVAL_MS, PRACTICES_POLL_MS])(
    "a %i ms reader retries after 2, 5, 10 and then every 30 s, and a success waits the interval",
    async (interval) => {
      const { calls } = setup(interval);
      for (const delay of [2_000, 5_000, 10_000, 30_000, 30_000]) {
        await settle(calls, fail());
        await nextReadAfter(calls, delay);
      }
      await settle(calls, ok("A"));
      await nextReadAfter(calls, interval);
      await settle(calls, fail());
      await nextReadAfter(calls, 2_000);
    },
  );

  test("a read that throws is a failed read, and polling goes on", async () => {
    const read = vi.fn().mockRejectedValue(new Error("boom"));
    const { polled } = setup(POLL_INTERVAL_MS, read);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(polled.error.value).toBe("invalid");
  });

  test("a hidden tab holds no timer, and a read settling while hidden starts none", async () => {
    const { calls } = setup();
    hide(true);
    await settle(calls, fail());
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
    expect(calls).toHaveLength(1);
    hide(false);
    expect(calls).toHaveLength(2);
  });
});

describe("the threshold", () => {
  test("three failures change nothing shown; the fourth flags, keeping the data", async () => {
    const { calls, polled } = await withData();
    const since = polled.updatedAt.value;
    for (const delay of [2_000, 5_000, 10_000]) {
      await settle(calls, fail());
      expect(polled.notice.value).toBe("none");
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(warn).not.toHaveBeenCalled();
    await settle(calls, fail("server"));
    expect(polled.notice.value).toBe("flagged");
    expect(polled.flaggedError.value).toBe("server");
    expect(polled.data.value).toBe("A");
    expect(polled.updatedAt.value).toBe(since);
  });

  test("the counted failures add up together, and the words follow the latest", async () => {
    const { calls, polled } = setup();
    for (const error of ["network", "server", "invalid", "not_found"] as const) {
      expect(polled.notice.value).toBe("none");
      await settle(calls, fail(error));
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(polled.notice.value).toBe("flagged");
    expect(polled.flaggedError.value).toBe("not_found");
    await settle(calls, fail("network"));
    expect(polled.flaggedError.value).toBe("network");
  });

  test("a success resets the count", async () => {
    const { calls, polled } = setup();
    for (const result of [fail(), fail(), fail(), ok("A"), fail(), fail(), fail()]) {
      await settle(calls, result);
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(polled.notice.value).toBe("none");
  });

  test("a key change resets the count, the notice and the data", async () => {
    const { key, calls, polled } = setup();
    await settle(calls, ok("A"));
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      await settle(calls, fail());
    }
    expect(polled.notice.value).toBe("flagged");
    key.value = "b";
    await nextTick();
    expect(polled.notice.value).toBe("none");
    expect(polled.data.value).toBeNull();
    expect(polled.updatedAt.value).toBeNull();
    for (let i = 0; i < 3; i++) {
      await settle(calls, fail());
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(polled.notice.value).toBe("none");
  });

  test("config is flagged on the first read", async () => {
    const { calls, polled } = setup();
    await settle(calls, fail("config"));
    expect(polled.notice.value).toBe("flagged");
    expect(polled.flaggedError.value).toBe("config");
  });

  test("each rise warns once, with no body or header", async () => {
    const { calls } = setup();
    for (let i = 0; i < 6; i++) {
      await settle(calls, {
        ok: false,
        error: "server",
        detail: { path: "/thing", status: 503, responseType: "basic" },
      });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([
      "[satlink] reads flagged",
      {
        path: "/thing",
        error: "server",
        status: 503,
        responseType: "basic",
        failures: 4,
        online: navigator.onLine,
      },
    ]);
  });
});

describe("back online or back to the tab", () => {
  test.each([
    ["online", online],
    ["visible", () => hide(false)],
  ])("%s reads at once", async (_, trigger) => {
    const { calls } = setup();
    await settle(calls, fail());
    trigger();
    expect(calls).toHaveLength(2);
  });

  test("a read in flight is replaced once, keeping the data and counting no failure", async () => {
    const { calls, polled } = await withData();
    for (let i = 0; i < 3; i++) {
      await settle(calls, fail());
      await vi.advanceTimersByTimeAsync(30_000);
    }
    const hanging = calls.length;
    online();
    expect(calls).toHaveLength(hanging + 1);
    expect(calls[hanging - 1]!.signal.aborted).toBe(true);
    // The aborted read answering late is dropped.
    calls[hanging - 1]!.resolve(fail());
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.notice.value).toBe("none");
    expect(polled.data.value).toBe("A");
    // A second trigger before anything settles leaves the replacement running.
    hide(false);
    online();
    expect(calls).toHaveLength(hanging + 1);
    expect(calls.at(-1)!.signal.aborted).toBe(false);
    // Once one settles, a read can be replaced again.
    await settle(calls, ok("B"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    const next = calls.length;
    online();
    expect(calls).toHaveLength(next + 1);
  });

  test("offline flags nothing, and online while hidden reads nothing", async () => {
    const { calls, polled } = await withData();
    await settle(calls, ok("A"));
    window.dispatchEvent(new Event("offline"));
    expect(polled.notice.value).toBe("none");
    hide(true);
    const before = calls.length;
    online();
    expect(calls).toHaveLength(before);
  });
});

describe("a refusal", () => {
  test("drops the data at once, and nothing but a success lifts it", async () => {
    const { calls, polled } = await withData();
    await settle(calls, fail("unauthorized"));
    for (const next of [fail(), fail("server"), fail("signin"), fail("signin"), fail("config")]) {
      expect(polled.notice.value).toBe("refused");
      expect(polled.data.value).toBeNull();
      expect(polled.updatedAt.value).toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      await settle(calls, next);
    }
    expect(polled.notice.value).toBe("refused");
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    await settle(calls, ok("B"));
    expect(polled.notice.value).toBe("none");
    expect(polled.data.value).toBe("B");
  });

  test("retries on the failure delays", async () => {
    const { calls } = setup(PRACTICES_POLL_MS);
    for (const delay of [2_000, 5_000, 10_000, 30_000]) {
      await settle(calls, fail("unauthorized"));
      await nextReadAfter(calls, delay);
    }
  });
});

describe("a lapsed sign-in", () => {
  test("is confirmed by a second read 2 s later, then polls at the interval and reloads once", async () => {
    const { calls, polled } = await withData(PRACTICES_POLL_MS);
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("none");
    expect(reload).not.toHaveBeenCalled();
    await nextReadAfter(calls, 2_000);
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("signin");
    expect(polled.data.value).toBe("A");
    expect(reload).toHaveBeenCalledTimes(1);
    await nextReadAfter(calls, PRACTICES_POLL_MS);
    await settle(calls, fail("signin"));
    expect(reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
    await settle(calls, ok("B"));
    expect(polled.notice.value).toBe("none");
  });

  test("another result in between starts the pair again", async () => {
    const { calls, polled } = setup();
    for (const next of [fail("signin"), fail("network"), fail("signin")]) {
      await settle(calls, next);
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(polled.notice.value).toBe("none");
    expect(reload).not.toHaveBeenCalled();
  });

  test("does not add to the failure count, nor reset it", async () => {
    const { calls, polled } = setup();
    for (const next of [fail(), fail(), fail(), fail("signin")]) {
      await settle(calls, next);
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(polled.notice.value).toBe("none");
    await settle(calls, fail());
    expect(polled.notice.value).toBe("flagged");
  });

  test("outranks the flag and is not lowered by a later failure", async () => {
    const { calls, polled } = setup();
    for (let i = 0; i < 4; i++) {
      await settle(calls, fail());
      await vi.advanceTimersByTimeAsync(30_000);
    }
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("flagged");
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("signin");
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
      await settle(calls, fail());
    }
    expect(polled.notice.value).toBe("signin");
  });
});

describe("old data", () => {
  test.each([POLL_INTERVAL_MS, PRACTICES_POLL_MS])(
    "a %i ms reader flags the first failure only past the interval plus 5 minutes",
    async (interval) => {
      for (const [past, error, expected] of [
        [0, "network", "none"],
        [1, "network", "flagged"],
        [0, "signin", "none"],
        [1, "signin", "flagged"],
      ] as const) {
        const { calls, polled, wrapper } = setup(interval);
        await settle(calls, ok("A"));
        hide(true);
        vi.setSystemTime(polled.updatedAt.value!.getTime() + interval + 5 * 60_000 + past);
        hide(false);
        await settle(calls, fail(error));
        expect(polled.notice.value, `${error} ${past}`).toBe(expected);
        expect(polled.data.value).toBe("A");
        wrapper.unmount();
      }
    },
  );

  test("a confirmed sign-in replaces the old-data flag", async () => {
    const { calls, polled } = await withData();
    vi.setSystemTime(Date.now() + 3_600_000);
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("flagged");
    expect(polled.flaggedError.value).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    await settle(calls, fail("signin"));
    expect(polled.notice.value).toBe("signin");
  });
});

describe("reread", () => {
  test("aborts the read in flight and reads at once, keeping data, updatedAt, the failure counts and the notice", async () => {
    const { calls, polled } = setup();
    calls[0]!.resolve(ok("A"));
    await vi.advanceTimersByTimeAsync(0);
    const since = polled.updatedAt.value;
    // four failed polls: flagged
    for (const delay of [0, 2_000, 5_000, 10_000]) {
      await vi.advanceTimersByTimeAsync(delay === 0 ? POLL_INTERVAL_MS : delay);
      calls.at(-1)!.resolve(fail("server"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(polled.notice.value).toBe("flagged");
    await vi.advanceTimersByTimeAsync(20_000);
    const open = calls.at(-1)!;
    const before = calls.length;
    polled.reread();
    expect(open.signal.aborted).toBe(true);
    expect(calls).toHaveLength(before + 1);
    // everything the view holds is kept while the new read is open
    expect(polled.data.value).toBe("A");
    expect(polled.updatedAt.value).toBe(since);
    expect(polled.notice.value).toBe("flagged");
    expect(polled.flaggedError.value).toBe("server");
    // the aborted read's late answer is dropped; the new read's is taken
    open.resolve(ok("LATE"));
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBe("A");
    calls.at(-1)!.resolve(ok("B"));
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBe("B");
    expect(polled.notice.value).toBe("none");
  });

  test("a failed reread counts as one more failure, a change of key still drops the data", async () => {
    const { key, calls, polled } = setup();
    calls[0]!.resolve(ok("A"));
    await vi.advanceTimersByTimeAsync(0);
    polled.reread();
    calls.at(-1)!.resolve(fail());
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.data.value).toBe("A");
    expect(polled.notice.value).toBe("none");
    key.value = "b";
    await nextTick();
    expect(polled.data.value).toBeNull();
    expect(polled.updatedAt.value).toBeNull();
  });
});

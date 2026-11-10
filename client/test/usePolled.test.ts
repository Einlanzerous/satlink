import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import type { ApiResult } from "../src/api/client";
import { POLL_INTERVAL_MS, usePolled } from "../src/composables/usePolled";

interface Call {
  key: string;
  signal: AbortSignal;
  resolve: (r: ApiResult<string>) => void;
}

// A read the test settles by hand, so an answer can arrive late, or never.
function setup() {
  const key = ref("a");
  const calls: Call[] = [];
  const read = (signal: AbortSignal) =>
    new Promise<ApiResult<string>>((resolve) => calls.push({ key: key.value, signal, resolve }));
  let polled!: ReturnType<typeof usePolled<string>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        polled = usePolled(read, key);
        return () => h("div");
      },
    }),
  );
  return { key, calls, polled, wrapper };
}

const ok = (data: string): ApiResult<string> => ({ ok: true, data });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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

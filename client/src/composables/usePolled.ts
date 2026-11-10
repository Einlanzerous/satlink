import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import type { ApiError, ApiResult } from "../api/client";

export const POLL_INTERVAL_MS = 30_000;

/**
 * Keeps one read fresh. A failed refresh keeps the last good `data` and sets `error`, so the
 * view can mark it stale instead of blanking. `key` changing (the env toggle) drops the data,
 * because the old key's answer is not the new key's, and ABORTS the request still running for
 * the old key so the new one starts at once instead of waiting behind it. Polls of the same key
 * never overlap. Polling pauses while the tab is hidden and refreshes when it returns. An answer
 * that arrives after the key moved on, or after unmount, is dropped. The Service board
 * (SATL-47) reuses this.
 */
export function usePolled<T>(
  read: (signal: AbortSignal) => Promise<ApiResult<T>>,
  key: Ref<string>,
  intervalMs: number = POLL_INTERVAL_MS,
) {
  const data = ref<T | null>(null) as Ref<T | null>;
  const error = ref<ApiError | null>(null);
  const loading = ref(true);
  /** When `data` was last fetched successfully (local clock). */
  const updatedAt = ref<Date | null>(null);

  let timer: ReturnType<typeof setInterval> | undefined;
  // Bumped whenever an answer in flight stops mattering (key change, unmount).
  let generation = 0;
  let inFlight = false;
  let controller: AbortController | null = null;

  async function refresh(): Promise<void> {
    if (inFlight) return;
    inFlight = true;
    const mine = generation;
    const own = new AbortController();
    controller = own;
    try {
      const result = await read(own.signal);
      if (mine === generation) {
        if (result.ok) {
          data.value = result.data;
          error.value = null;
          updatedAt.value = new Date();
        } else {
          error.value = result.error;
        }
        loading.value = false;
      }
    } finally {
      // A superseded request must not release the slot its replacement now holds.
      if (mine === generation) inFlight = false;
    }
  }

  function supersede() {
    generation++;
    controller?.abort();
    controller = null;
    inFlight = false;
  }

  function start() {
    stop();
    timer = setInterval(() => void refresh(), intervalMs);
  }
  function stop() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }
  function onVisibility() {
    if (document.hidden) {
      stop();
    } else {
      void refresh();
      start();
    }
  }

  watch(key, () => {
    supersede();
    data.value = null;
    error.value = null;
    updatedAt.value = null;
    loading.value = true;
    void refresh();
  });

  onMounted(() => {
    document.addEventListener("visibilitychange", onVisibility);
    void refresh();
    if (!document.hidden) start();
  });
  onBeforeUnmount(() => {
    document.removeEventListener("visibilitychange", onVisibility);
    stop();
    supersede();
  });

  return { data, error, loading, updatedAt, refresh };
}

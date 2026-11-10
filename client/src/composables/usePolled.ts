import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import type { ApiError, ApiResult } from "../api/client";

export const POLL_INTERVAL_MS = 30_000;

/**
 * Keeps one read fresh. A failed refresh keeps the last good `data` and sets `error`, so the
 * view can mark it stale instead of blanking; `key` changing (the env toggle) drops the data,
 * because the old key's answer is not the new key's. Polling pauses while the tab is hidden and
 * refreshes at once when it returns. A response that arrives after the key moved on is dropped.
 * The Service board (SATL-47) reuses this.
 */
export function usePolled<T>(
  read: () => Promise<ApiResult<T>>,
  key: Ref<string>,
  intervalMs: number = POLL_INTERVAL_MS,
) {
  const data = ref<T | null>(null) as Ref<T | null>;
  const error = ref<ApiError | null>(null);
  const loading = ref(true);
  /** When `data` was last fetched successfully (local clock). */
  const updatedAt = ref<Date | null>(null);

  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  let inFlight = false;

  async function refresh(): Promise<void> {
    if (inFlight) return;
    inFlight = true;
    const mine = generation;
    try {
      const result = await read();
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
      inFlight = false;
    }
    // The key moved while this was running: its replacement was skipped as in-flight.
    if (mine !== generation) void refresh();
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
    generation++;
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
  });

  return { data, error, loading, updatedAt, refresh };
}

import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import type { ApiError, ApiResult, FailureDetail } from "../api/client";
import { FAILURE_THRESHOLD, OLD_DATA_GRACE_MS, retryDelay } from "../lib/connection";
import { reloadForSignIn } from "../lib/signin-reload";

export const POLL_INTERVAL_MS = 30_000;

/**
 * What a view says about the reads, from nothing to the strongest. A later failure never lowers it;
 * only a success or a key change clears it.
 */
export type Notice = "none" | "flagged" | "signin" | "refused";

const RANK: Record<Notice, number> = { none: 0, flagged: 1, signin: 2, refused: 3 };

// How each failure is weighed: `counted` towards the threshold, `immediate` (retrying cannot change
// it), `refused` (invariant 16), or `signin` (confirmed by a second one in a row).
const WEIGHT: Record<ApiError, "counted" | "immediate" | "refused" | "signin"> = {
  server: "counted",
  network: "counted",
  invalid: "counted",
  not_found: "counted",
  config: "immediate",
  unauthorized: "refused",
  signin: "signin",
};

/**
 * Keeps one read fresh. A success waits `intervalMs` for the next read; a failure retries sooner,
 * with backoff (lib/connection.ts), and `notice` says what the view shows about it: nothing until
 * the threshold, unless the failure is one that is shown at once or the data is already old. A
 * flagged refresh keeps the last good `data`; a refusal drops it. `key` changing (the env toggle)
 * drops the data, because the old key's answer is not the new key's, and ABORTS the request still
 * running for the old key so the new one starts at once instead of waiting behind it. Reads of the
 * same key never overlap. A hidden tab holds no timer; returning to it, or the browser coming back
 * online, reads at once. An answer that arrives after the key moved on, after it was replaced, or
 * after unmount, is dropped. `reread()` reads at once without touching the key or any state.
 */
export function usePolled<T>(
  read: (signal: AbortSignal) => Promise<ApiResult<T>>,
  key: Ref<string>,
  intervalMs: number = POLL_INTERVAL_MS,
) {
  const data = ref<T | null>(null) as Ref<T | null>;
  /** The last settled read's error. Views draw from `notice`, not from this. */
  const error = ref<ApiError | null>(null);
  const loading = ref(true);
  /** When `data` was last fetched successfully (local clock). */
  const updatedAt = ref<Date | null>(null);
  const notice = ref<Notice>("none");
  /** The latest failure that is worded when flagged: a counted one, or `config`. */
  const flaggedError = ref<ApiError | null>(null);
  /** When the last read settled, so a view can tell whether `updatedAt` is still today. */
  const checkedAt = ref(new Date());

  let timer: ReturnType<typeof setTimeout> | undefined;
  // Bumped whenever an answer in flight stops mattering (key change, replacement, unmount).
  let generation = 0;
  let inFlight = false;
  let controller: AbortController | null = null;
  let mounted = true;
  // A read is replaced at most once until one settles, so a flapping link over hanging reads still
  // reaches a failure.
  let replaced = false;
  let counted = 0; // towards the threshold
  let misses = 0; // every failed read but `signin`: picks the retry delay
  let signins = 0; // `signin` reads in a row

  function resetCounts() {
    counted = 0;
    misses = 0;
    signins = 0;
    flaggedError.value = null;
  }

  function raise(next: Notice, failure: ApiError, detail: FailureDetail | undefined) {
    if (RANK[next] <= RANK[notice.value]) return;
    notice.value = next;
    if (next === "refused") return;
    // Enough to name an unexplained failure from the console: no body, header or cookie.
    console.warn(`[satlink] reads ${next}`, {
      path: detail?.path,
      error: failure,
      status: detail?.status,
      responseType: detail?.responseType,
      failures: counted,
      online: navigator.onLine,
    });
    if (next === "signin" && detail !== undefined) reloadForSignIn(detail.path);
  }

  /** Records one settled read and returns the wait before the next. */
  function settle(result: ApiResult<T>): number {
    const now = new Date();
    checkedAt.value = now;
    loading.value = false;
    if (result.ok) {
      resetCounts();
      data.value = result.data;
      error.value = null;
      updatedAt.value = now;
      notice.value = "none";
      return intervalMs;
    }
    const failure = result.error;
    error.value = failure;
    const weight = WEIGHT[failure];
    signins = weight === "signin" ? signins + 1 : 0;
    if (weight !== "signin") misses++;
    if (weight === "refused") {
      data.value = null;
      updatedAt.value = null;
      raise("refused", failure, result.detail);
    } else if (weight !== "signin") {
      if (weight === "counted") counted++;
      flaggedError.value = failure;
      if (weight === "immediate" || counted >= FAILURE_THRESHOLD) {
        raise("flagged", failure, result.detail);
      }
    }
    const last = updatedAt.value;
    if (last !== null && now.getTime() - last.getTime() > intervalMs + OLD_DATA_GRACE_MS) {
      raise("flagged", failure, result.detail);
    }
    if (weight !== "signin") return retryDelay(misses);
    if (signins < 2) return retryDelay(1);
    raise("signin", failure, result.detail);
    return intervalMs;
  }

  function stop() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  function schedule(delay: number) {
    stop();
    if (mounted && !document.hidden) timer = setTimeout(() => void refresh(), delay);
  }

  async function refresh(): Promise<void> {
    if (inFlight) return;
    stop();
    inFlight = true;
    const mine = generation;
    const own = new AbortController();
    controller = own;
    // A read that throws is a failed read: it must not end the polling.
    const result = await read(own.signal).catch((): ApiResult<T> => ({
      ok: false,
      error: "invalid",
    }));
    // A superseded request must not release the slot its replacement now holds.
    if (mine !== generation) return;
    inFlight = false;
    replaced = false;
    schedule(settle(result));
  }

  function supersede() {
    generation++;
    controller?.abort();
    controller = null;
    inFlight = false;
  }

  // Back in view, or back online: read now. A read already in flight may be hanging on the old
  // connection, so it is replaced, keeping the data and counting as no failure.
  function wake() {
    if (document.hidden) return;
    if (inFlight) {
      if (replaced) return;
      replaced = true;
      supersede();
    }
    void refresh();
  }
  function onVisibility() {
    if (document.hidden) stop();
    else wake();
  }

  // Read now, for a change that is not a new key: the read in flight is aborted and its answer
  // dropped, and what the view holds (data, when it was fetched, the failure counts, the notice) is
  // kept. The service chart's range is one: choosing 3 h must not blank the page, and a failing
  // read for it keeps the last good answer on screen under the note, as any failing poll does.
  function reread() {
    supersede();
    replaced = false;
    void refresh();
  }

  watch(key, () => {
    supersede();
    replaced = false;
    resetCounts();
    data.value = null;
    error.value = null;
    updatedAt.value = null;
    notice.value = "none";
    loading.value = true;
    void refresh();
  });

  onMounted(() => {
    document.addEventListener("visibilitychange", onVisibility);
    // `online` is only a hint to try now: `offline` and `navigator.onLine` flag nothing.
    window.addEventListener("online", wake);
    void refresh();
  });
  onBeforeUnmount(() => {
    mounted = false;
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", wake);
    stop();
    supersede();
  });

  return { data, error, loading, updatedAt, notice, flaggedError, checkedAt, refresh, reread };
}

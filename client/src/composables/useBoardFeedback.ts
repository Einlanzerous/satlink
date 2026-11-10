import { computed, onBeforeUnmount, onErrorCaptured, ref, watch, type Ref } from "vue";
import type { ApiError } from "../api/client";

// Words for a failure, never the raw error. `unauthorized` has its own form (ConnectForm).
export const ERROR_TEXT: Record<Exclude<ApiError, "unauthorized">, string> = {
  server: "The Satlink server reported an error.",
  network: "The Satlink server could not be reached.",
  invalid: "The Satlink server sent an answer this board cannot read.",
  not_found: "The Satlink server does not know this one.",
  config:
    "The API address is not allowed: sending the token over plain http to a non-local host would expose it. Use https or a local address (VITE_API_BASE).",
};

// One short polite message when refreshing starts working again after a failure; the failure
// itself is the stale note in the same live region. Not repeated on every poll.
const RECOVERED_SHOWN_MS = 8_000;

/**
 * What the Overview and Service boards share about a failing read: the words for it, the
 * "render failed" belt for the boundary check in api/*-shape.ts (a part that still throws while
 * rendering says the answer is unreadable instead of leaving half a page) and the one-off
 * "updates have resumed" note. `reset` is the key that drops the data (the env), which also
 * drops the recovered note.
 */
export function useBoardFeedback<T>(
  data: Ref<T | null>,
  error: Ref<ApiError | null>,
  reset: Ref<unknown>,
) {
  const renderFailed = ref(false);
  onErrorCaptured(() => {
    renderFailed.value = true;
    return false;
  });
  watch(data, () => (renderFailed.value = false));

  const failure = computed(() =>
    renderFailed.value
      ? ERROR_TEXT.invalid
      : error.value === null || error.value === "unauthorized"
        ? null
        : ERROR_TEXT[error.value],
  );

  const recovered = ref(false);
  let recoveredTimer: ReturnType<typeof setTimeout> | undefined;
  watch(error, (now, before) => {
    clearTimeout(recoveredTimer);
    recovered.value = false;
    if (now === null && before !== null && before !== "unauthorized" && data.value !== null) {
      recovered.value = true;
      recoveredTimer = setTimeout(() => (recovered.value = false), RECOVERED_SHOWN_MS);
    }
  });
  watch(reset, () => {
    clearTimeout(recoveredTimer);
    recovered.value = false;
  });
  onBeforeUnmount(() => clearTimeout(recoveredTimer));

  return { renderFailed, failure, recovered };
}

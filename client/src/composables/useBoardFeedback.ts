import { computed, onBeforeUnmount, onErrorCaptured, ref, watch, type Ref } from "vue";
import type { ApiError } from "../api/client";
import { ERROR_TEXT, UNCONFIRMED_TEXT } from "../lib/api-errors";
import { assertNever } from "../lib/reading";
import type { Notice } from "./usePolled";

// One short polite message when refreshing starts working again after a flagged failure; the
// failure itself is the connection note in the same live region. Not repeated on every poll.
const RECOVERED_SHOWN_MS = 8_000;

/**
 * What the boards share about a failing read: the words for the notice, the "render failed" belt
 * for the boundary check in api/*-shape.ts (a part that still throws while rendering says the
 * answer is unreadable instead of leaving half a page) and the one-off "updates have resumed"
 * note. `reset` is the key that drops the data (the env), which also drops the recovered note.
 */
export function useBoardFeedback<T>(
  polled: { data: Ref<T | null>; notice: Ref<Notice>; flaggedError: Ref<ApiError | null> },
  reset: Ref<unknown>,
) {
  const { data, notice, flaggedError } = polled;
  const renderFailed = ref(false);
  onErrorCaptured(() => {
    renderFailed.value = true;
    return false;
  });
  watch(data, () => (renderFailed.value = false));

  function noticeText(shown: Notice): string | null {
    // A refusal is drawn by AccessDenied, never as a note over data.
    switch (shown) {
      case "none":
      case "refused":
        return null;
      case "signin":
        return ERROR_TEXT.signin;
      case "flagged": {
        const error = flaggedError.value;
        return error === null || error === "unauthorized" ? UNCONFIRMED_TEXT : ERROR_TEXT[error];
      }
      default:
        return assertNever(shown);
    }
  }
  // The sign-in words stay whatever else goes wrong: they name the way out.
  const failure = computed(() =>
    renderFailed.value && notice.value !== "signin" ? ERROR_TEXT.invalid : noticeText(notice.value),
  );

  const recovered = ref(false);
  let recoveredTimer: ReturnType<typeof setTimeout> | undefined;
  watch(notice, (now, before) => {
    clearTimeout(recoveredTimer);
    recovered.value = false;
    if (now === "none" && (before === "flagged" || before === "signin") && data.value !== null) {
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

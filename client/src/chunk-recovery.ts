import { shallowRef, type Ref } from "vue";
import { isNavigationFailure, NavigationFailureType, type Router } from "vue-router";
import { getVersion, type ApiError } from "./api/client";
import { FAILURE_THRESHOLD, retryDelay } from "./lib/connection";

// A board's chunk or stylesheet that will not load is left to a full page load, which fetches the
// new index and drops the failed <link> that would otherwise draw a board unstyled. Loading afresh
// with the server out of reach would swap the app for the browser's error page, so the server is
// asked first and the navigation held until it answers.

const RELOADED = "satlink:chunk-reload:";

// Chrome and Firefox word a failed script import differently; the third is Vite's preload helper
// failing on a stylesheet, before it imports anything.
const CHUNK_FAILED =
  /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

/** Installs the recovery. The answer is why a held navigation is still held, once worth saying. */
export function installChunkRecovery(router: Router): {
  stalled: Readonly<Ref<ApiError | null>>;
  /** The path whose one load has been spent and whose files failed again, or null. */
  blocked: Readonly<Ref<string | null>>;
} {
  const stalled = shallowRef<ApiError | null>(null);
  const blocked = shallowRef<string | null>(null);
  // Set by the first failure, for the life of the document.
  let broken = false;
  /** The path the reader chose last: a failure for any other is not worth holding. */
  let chosen: string | null = null;
  let held: string | null = null;
  let failures = 0;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function release() {
    clearTimeout(timer);
    window.removeEventListener("online", ask);
    held = null;
    failures = 0;
    stalled.value = null;
  }

  async function ask(): Promise<void> {
    if (asking || held === null) return;
    asking = true;
    clearTimeout(timer);
    const answer = await getVersion();
    asking = false;
    const target = held;
    if (target === null) return;
    // Only silence and a 5xx hold: any other answer, a redirect included, means a load will
    // reach something.
    if (!answer.ok && (answer.error === "network" || answer.error === "server")) {
      failures++;
      if (failures >= FAILURE_THRESHOLD) stalled.value = answer.error;
      timer = setTimeout(() => void ask(), retryDelay(failures));
      return;
    }
    release();
    // The window.name flag survives the load and stops a chunk that stays broken looping.
    window.name = RELOADED + target;
    location.assign(target);
  }

  function hold(path: string) {
    // This path already had its one load and has not rendered since.
    // Said in words: the reader's own "Reload page" is the only way to try it again, so it cannot loop.
    if (window.name === RELOADED + path) {
      release();
      blocked.value = path;
      return;
    }
    if (held === null) window.addEventListener("online", ask);
    held = path;
    void ask();
  }

  router.beforeEach((to) => {
    chosen = to.fullPath;
    blocked.value = null;
    // The failed stylesheet is still in this document, so an in-page retry could draw an
    // unstyled board: every later navigation is a full load too.
    if (!broken) return true;
    hold(to.fullPath);
    return false;
  });
  router.onError((error, to) => {
    if (!CHUNK_FAILED.test(String(error?.message))) return;
    broken = true;
    if (to.fullPath === chosen) hold(to.fullPath);
  });
  router.afterEach((to, _from, failure) => {
    if (failure === undefined) {
      if (window.name === RELOADED + to.fullPath) window.name = "";
      // The reader is on another page now.
      release();
      blocked.value = null;
    } else if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
      // Choosing the page already shown replaces the held target with nothing to load.
      chosen = to.fullPath;
      release();
      blocked.value = null;
    }
  });

  return { stalled, blocked };
}

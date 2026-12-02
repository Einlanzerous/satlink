// The one place that reloads the page by itself, when the sign-in appears to have lapsed. Two
// limits, kept in sessionStorage so they outlive the reload: a path that caused one cannot cause
// another until it has been read successfully, and a tab reloads at most once per 10 minutes. If
// the record cannot be read or written, nothing reloads and the reader gets the button.

const KEY = "satlink:signin-reload";
export const RELOAD_SPACING_MS = 10 * 60_000;

interface ReloadRecord {
  /** When this tab last reloaded by itself (epoch ms). */
  at: number;
  /** API paths (no query) that caused a reload and have not succeeded since. */
  paths: string[];
}

/** Throws when storage is unusable or holds something this module did not write. */
function load(): ReloadRecord | null {
  const raw = window.sessionStorage.getItem(KEY);
  if (raw === null) return null;
  const value = JSON.parse(raw) as Partial<ReloadRecord> | null;
  if (typeof value?.at !== "number" || !Array.isArray(value.paths)) {
    throw new Error("unreadable reload record");
  }
  return { at: value.at, paths: value.paths };
}

function save(record: ReloadRecord): void {
  window.sessionStorage.setItem(KEY, JSON.stringify(record));
}

/** Reloads the page for a confirmed lapse found on `path`, if the limits allow it. */
export function reloadForSignIn(path: string): void {
  try {
    const record = load();
    const now = Date.now();
    if (record !== null) {
      if (record.paths.includes(path) || now - record.at < RELOAD_SPACING_MS) return;
    }
    // Written before the reload: a reload that left no record could repeat for ever.
    save({ at: now, paths: [...(record?.paths ?? []), path] });
  } catch {
    return;
  }
  window.location.reload();
}

/** A successful read of `path` lets it cause a reload again. The 10 minute spacing stays. */
export function signInRecovered(path: string): void {
  try {
    const record = load();
    if (record === null || !record.paths.includes(path)) return;
    save({ at: record.at, paths: record.paths.filter((p) => p !== path) });
  } catch {
    // Unusable storage never reloads, so there is no latch to release.
  }
}

import type { ApiError } from "../api/client";

/** Words for a failed read, never the raw error. `unauthorized` has its own form (AccessDenied). */
export const ERROR_TEXT: Record<Exclude<ApiError, "unauthorized">, string> = {
  server: "The Satlink server reported an error.",
  network: "The Satlink server could not be reached.",
  invalid: "The Satlink server sent an answer this board cannot read.",
  // A 404 on a fixed route (the Overview, Practices) is a server that does not speak the contract,
  // worded as such; the Service board draws its own "unknown service" state for it.
  not_found: "The Satlink server sent an answer this board cannot read.",
  config:
    "The API address is not allowed: calling a non-local host over plain http would expose the session. Use https or a local address (VITE_API_BASE).",
  // "Appears": another redirect, such as a captive portal's, looks the same to the page.
  signin: "Your sign-in appears to have ended. Reload the page to sign in again.",
};

/** Old data flagged before any failure has been counted: the one read so far proves nothing more. */
export const UNCONFIRMED_TEXT = "The latest read did not succeed.";

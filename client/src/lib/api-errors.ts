import type { ApiError } from "../api/client";

/** Words for a failed read, never the raw error. `unauthorized` has its own form (ConnectForm). */
export const ERROR_TEXT: Record<Exclude<ApiError, "unauthorized">, string> = {
  server: "The Satlink server reported an error.",
  network: "The Satlink server could not be reached.",
  invalid: "The Satlink server sent an answer this board cannot read.",
  // A 404 on a fixed route (the Overview, Practices) is a server that does not speak the contract,
  // worded as such; the Service board draws its own "unknown service" state for it.
  not_found: "The Satlink server sent an answer this board cannot read.",
  config:
    "The API address is not allowed: sending the token over plain http to a non-local host would expose it. Use https or a local address (VITE_API_BASE).",
};

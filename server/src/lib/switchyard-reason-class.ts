import type { UnavailableReason } from "@satlink/shared";
import type { SwitchyardFailureKind } from "./switchyard-client";

/** The API class of a failed Switchyard read, shared by the collectors that classify one. */
export const SWITCHYARD_KIND_CLASS: Record<SwitchyardFailureKind, UnavailableReason> = {
  // Switchyard did not give a usable answer: its own fault or the path to it.
  timeout: "switchyard_unreachable",
  network: "switchyard_unreachable",
  http_status: "switchyard_unreachable",
  oversize: "switchyard_unreachable",
  not_json: "switchyard_unreachable",
  shape: "switchyard_unreachable",
  // Configuration or credential problems have no sentence in the design: the generic class.
  url_unset: "collector_unavailable",
  token_unset: "collector_unavailable",
  refused: "collector_unavailable",
  redirect: "collector_unavailable",
};

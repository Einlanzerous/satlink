import type { Env } from "../../../env.js";
import type { Collector } from "../../types.js";
import { createArgosyCollector } from "./argosy.js";
import { createLyceumCollector } from "./lyceum.js";

/**
 * Two collectors, not one (SATL-32): different sources, different credentials, different
 * failures. Each has its own timer chain, so Lyceum being down never delays or blanks Argosy's
 * number (CLAUDE.md invariant 12).
 */
export function createActiveUsersCollectors(deps: { env: Env }): Collector[] {
  return [createArgosyCollector(deps), createLyceumCollector(deps)];
}

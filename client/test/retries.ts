import { flushPromises } from "@vue/test-utils";
import { vi } from "vitest";
import { FAILURE_THRESHOLD, retryDelay } from "../src/lib/connection";

/** After one failed read, runs the retries that reach the threshold. Needs fake timers. */
export async function toThreshold(): Promise<void> {
  for (let n = 1; n < FAILURE_THRESHOLD; n++) await vi.advanceTimersByTimeAsync(retryDelay(n));
  await flushPromises();
}

/** Every `unavailable` reason this collector adds to the Switchyard client's own. Closed. */
export const PR_ROUNDS_REASON = {
  routeNotFound: "route not found",
  notInstanceWide: "token is not instance-wide",
  noObservation: "no pr-review observation recorded",
  observationStale: "newest pr-review observation is older than 72h",
  observationAhead: "newest pr-review observation is ahead of the store clock",
  countsDisagree: "counts disagree",
} as const;

// Read-time helpers over the delivery samples (SATL-22). Pure: no database, no clock of its
// own (`now` is passed in), so the answers are tested as known cases.

/**
 * One service's dev-versus-prod position, as the collector stores it.
 *
 * "Ahead" is Switchyard's call, not ours: its matrix derives `releases_ahead` from the ledger's
 * own ordering. Satlink never parses or compares version strings, because a `v` prefix, a digest
 * standing in for a version or a tag scheme change would make a comparison here quietly wrong.
 */
export interface AheadInput {
  /** Both environments have an observation. Without both, ahead is unknowable. */
  comparable: boolean;
  /** Distinct dev versions after prod's, from the matrix drift. 0 when there is no drift. */
  releasesAhead: number;
  /** Epoch seconds the oldest un-promoted dev version was first seen. */
  aheadSinceTs: number | null;
}

export interface AheadSummary {
  /** Services dev is ahead of prod on. A service that is not comparable is never counted. */
  ahead: number;
  /** Services the question could be asked of; `ahead` of `comparable`, the rest are unknown. */
  comparable: number;
  /** Age in seconds of the oldest ahead dev version, null when none (or none dated). */
  oldestAgeS: number | null;
}

export function summarizeAhead(services: readonly AheadInput[], nowTs: number): AheadSummary {
  let ahead = 0;
  let comparable = 0;
  let oldest: number | null = null;
  for (const s of services) {
    if (!s.comparable) continue;
    comparable += 1;
    if (s.releasesAhead <= 0) continue;
    ahead += 1;
    if (s.aheadSinceTs !== null && (oldest === null || s.aheadSinceTs < oldest)) {
      oldest = s.aheadSinceTs;
    }
  }
  // A clock-skewed future date is an age of zero, not a negative one.
  return { ahead, comparable, oldestAgeS: oldest === null ? null : Math.max(0, nowTs - oldest) };
}

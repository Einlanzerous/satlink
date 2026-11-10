// Semver: release-please is configured and the manifest carries a bare semver version.
//
// The v-prefix test is close to vacuous: a release-please manifest never carries one, so
// until the observed version arrives this mostly asks "are both files there".
// The version actually running (Switchyard's delivery matrix) is a later enrichment
// (SATL-22); nothing here calls Switchyard.
import type { CheckFn } from "../scan.js";

const CONFIG = "release-please-config.json";
const MANIFEST = ".release-please-manifest.json";
const BARE_SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

// Both files absent is `missing`; exactly one, or a manifest whose version is not bare
// semver (a `v` prefix is what the practice exists to catch), is `stale`: the setup
// exists and is wrong. Anything unread makes the cell `unreadable`, never a guess from
// the half that was read.
export const checkSemver: CheckFn = async (repo, reader) => {
  const [config, manifest] = await Promise.all([
    reader.readFile(repo.name, CONFIG),
    reader.readFile(repo.name, MANIFEST),
  ]);
  if (config.state !== "present" || manifest.state !== "present") {
    const unread = [config, manifest].filter((r) => r.state === "unreadable");
    if (unread.length > 0) {
      return { state: "unreadable", evidence: unread.map((r) => r.evidence).join("; ") };
    }
    if (config.state === "missing" && manifest.state === "missing") {
      return { state: "missing", evidence: `neither ${CONFIG} nor ${MANIFEST} exists` };
    }
    const absent = config.state === "missing" ? CONFIG : MANIFEST;
    return { state: "stale", evidence: `${absent} does not exist but its pair does` };
  }
  try {
    JSON.parse(config.content);
  } catch {
    return { state: "stale", evidence: `${CONFIG} is not valid JSON` };
  }
  let versions: unknown;
  try {
    versions = JSON.parse(manifest.content);
  } catch {
    return { state: "stale", evidence: `${MANIFEST} is not valid JSON` };
  }
  if (typeof versions !== "object" || versions === null || Array.isArray(versions)) {
    return { state: "stale", evidence: `${MANIFEST} is not an object of package versions` };
  }
  const entries = Object.entries(versions);
  if (entries.length === 0) return { state: "stale", evidence: `${MANIFEST} lists no packages` };
  const bad = entries.filter(([, v]) => typeof v !== "string" || !BARE_SEMVER.test(v));
  return bad.length === 0
    ? {
        state: "present",
        evidence: `both release-please files present; the v-prefix test is vacuous until the observed version from the delivery matrix arrives (SATL-22)`,
      }
    : {
        state: "stale",
        evidence: `${bad.length} of ${entries.length} manifest version(s) are not bare semver (a v prefix?)`,
      };
};

// Wiki map: docs/architecture.archify.json exists and is renderable.
//
// "Valid" is construct-server's scripts/architecture-map-check.sh, restricted to the
// rules that need only the file itself: the script's other half (every cited path and
// line range exists at the pinned commit) needs a checkout at that commit, which a
// contents read cannot give. The stronger signal is that script's CI conclusion, the
// "Check the architecture map" check run on the default branch; reading it is a later
// enrichment and is not done here. Keep MAX_SOURCES in step with the script. This is a
// port of a rule another repo owns; SATL-44 replaces the ported rules with the owners'
// own results.
import type { CheckFn } from "../scan.js";

const PATH = "docs/architecture.archify.json";
const MAX_SOURCES = 3;
const SOURCE_KEYS = new Set(["path", "line", "end_line", "label"]);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isLine = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 999_999_999;

// First problem found, or null. Mirrors the script's messages in spirit, not in words.
export function mapProblem(doc: unknown, repoName: string): string | null {
  if (!isObject(doc)) return "the top level is not an object";
  const repository = isObject(doc.meta) ? doc.meta.repository : undefined;
  const url = isObject(repository) ? repository.url : undefined;
  const revision = isObject(repository) ? repository.revision : undefined;
  if (typeof url !== "string" || typeof revision !== "string") {
    return "meta.repository needs a url and a revision";
  }
  if (!/^[a-f0-9]{40}$/i.test(revision)) return "meta.repository.revision is not a 40-hex SHA";
  const normalised = url.toLowerCase().replace(/(\.git\/?|\/)$/, "");
  if (!normalised.endsWith(`einlanzerous/${repoName.toLowerCase()}`)) {
    return "meta.repository.url names another repository";
  }
  // The script's jq iterates an object's values the same as an array's elements, so both
  // are read; any other type makes jq fail, which here is a refusal.
  const raw = doc.components ?? [];
  if (typeof raw !== "object" || raw === null) return "components is not an array";
  const components = Object.values(raw);
  let cited = 0;
  for (const [i, c] of components.entries()) {
    if (!isObject(c) || typeof c.id !== "string" || c.id === "") {
      return `component #${i} has no string id`;
    }
    if (c.sources === undefined) continue;
    cited++;
    if (!Array.isArray(c.sources) || c.sources.length === 0) {
      return `component ${c.id}: sources is not a non-empty array`;
    }
    if (c.sources.length > MAX_SOURCES) {
      return `component ${c.id} cites more than ${MAX_SOURCES} sources`;
    }
    for (const s of c.sources) {
      if (!isObject(s) || Object.keys(s).some((k) => !SOURCE_KEYS.has(k))) {
        return `component ${c.id} has a malformed source`;
      }
      if (typeof s.path !== "string" || s.path === "")
        return `component ${c.id}: source has no path`;
      for (const k of ["line", "end_line"]) {
        if (s[k] !== undefined && !isLine(s[k]))
          return `component ${c.id}: ${k} is not a positive integer`;
      }
      if (s.end_line !== undefined && s.line === undefined) {
        return `component ${c.id}: end_line without line`;
      }
      if (typeof s.line === "number" && typeof s.end_line === "number" && s.end_line < s.line) {
        return `component ${c.id}: range ends before it starts`;
      }
    }
  }
  // archify refuses a map that pins a revision and cites nothing.
  if (cited === 0) return "no component carries sources[]";
  return null;
}

// An existing map archify would refuse is `stale`: the repo has done the work and the
// fix is to repair the file, not to add one.
export const checkWikiMap: CheckFn = async (repo, reader) => {
  const file = await reader.readFile(repo.name, PATH);
  if (file.state !== "present") return file;
  let doc: unknown;
  try {
    doc = JSON.parse(file.content);
  } catch {
    return { state: "stale", evidence: `${PATH} is not valid JSON` };
  }
  const problem = mapProblem(doc, repo.name);
  return problem
    ? { state: "stale", evidence: `${PATH} would not render: ${problem}` }
    : {
        state: "present",
        evidence: `${PATH} is well-formed (pin and path checks at the pinned commit are CI's, not read here)`,
      };
};

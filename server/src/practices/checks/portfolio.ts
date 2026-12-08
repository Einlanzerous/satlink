// Portfolio: the repo has a system on the public portfolio site.
//
// Reads src/data/systems.ts from the portfolio repo's default branch. The file is
// TypeScript, so it is scanned, never executed or imported: a data file in another
// repo must not run in the scanner.
import type { GithubReader } from "../github.js";
import type { CheckFn } from "../scan.js";

const SOURCE_REPO = "portfolio";
const SOURCE_PATH = "src/data/systems.ts";

// Repo name -> the portfolio's system name, only where they differ. Everything else is
// matched on the repo name itself, case-insensitively (Switchyard / switchyard). The
// portfolio names systems for people ("Construct Server", "CTA Watch"), repos are slugs.
const SYSTEM_NAME_FOR_REPO: Record<string, string> = {
  "construct-server": "Construct Server",
  "project-eidolon": "Project Eidolon",
  "cta-watch": "CTA Watch",
  cook_book: "Commonplace",
};

export interface PortfolioSystem {
  name: string;
  pending: boolean;
}

// The top-level objects of `export const systems ... = [ ... ]`, each reduced to its own
// `name` and `pending` properties. A single pass tracks strings, comments and nesting
// so a feature's nested `{ title: ... }` or a `name:` inside a string cannot be mistaken
// for the system's own. Returns null when the array is not found: a changed shape is
// "cannot read", not "no systems".
export function parseSystems(source: string): PortfolioSystem[] | null {
  const decl = /export\s+const\s+systems\b[^=]*=\s*\[/.exec(source);
  if (!decl) return null;
  const systems: PortfolioSystem[] = [];
  let depth = 0; // 0 = directly inside the systems array, 1 = a system's own properties
  let own = "";
  // Strings are swapped for a token so that text inside one (a blurb that says
  // "name: x") can never read as a property.
  let strings: string[] = [];
  for (let i = decl.index + decl[0].length; i < source.length; i++) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") {
      i = source.indexOf("\n", i);
      if (i < 0) return null;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
      if (j >= source.length) return null;
      if (depth === 1) own += ` \uE000${strings.push(source.slice(i + 1, j))} `;
      i = j;
      continue;
    }
    if (c === "{" || c === "[" || c === "(") {
      if (depth === 0 && c === "{") {
        own = "";
        strings = [];
      }
      // A nested value is dropped but leaves a marker, so a property's value is never
      // mistaken for missing and the property list stays checkable below.
      if (depth === 1) own += " \uE001 ";
      depth++;
      continue;
    }
    if (c === "}" || c === "]" || c === ")") {
      if (depth === 0) {
        // The closing `]` of the array itself.
        return c === "]" ? systems : null;
      }
      depth--;
      if (depth === 0 && c === "}") {
        const entry = interpret(own, strings);
        if (!entry) return null;
        systems.push(entry);
      }
      continue;
    }
    if (depth === 1) own += c;
  }
  return null;
}

// A system's own properties must each be `identifier: string | nested value | number |
// boolean`. Anything else (a quoted key, a concatenation, a call, a spread) is a
// construct this scanner does not interpret, and a silent guess about `name` or
// `pending` would put a wrong verdict on the board: fail closed with null instead.
function interpret(own: string, strings: string[]): PortfolioSystem | null {
  let name: string | undefined;
  let pending = false;
  for (const part of own.split(",")) {
    if (part.trim() === "") continue;
    const m =
      /^\s*([A-Za-z_]\w*)\s*:\s*(\uE000\s*(\d+)|\uE001|-?\d+(?:\.\d+)?|true|false)\s*$/.exec(part);
    if (!m) return null;
    const [, key, value, stringIndex] = m;
    if (key === "name") {
      if (stringIndex === undefined) return null;
      name = strings[Number(stringIndex) - 1];
    }
    if (key === "pending") {
      if (value !== "true" && value !== "false") return null;
      pending = value === "true";
    }
  }
  return name === undefined ? null : { name, pending };
}

// `systems.ts` is the same for every repo in a scan, so it is read once per reader.
const cache = new WeakMap<GithubReader, ReturnType<GithubReader["readFile"]>>();

// `pending` is the site's own flag for a system it lists as "coming" without a page
// yet: listed but not finished, so `stale`.
export const checkPortfolio: CheckFn = async (repo, reader) => {
  let read = cache.get(reader);
  if (!read) {
    read = reader.readFile(SOURCE_REPO, SOURCE_PATH);
    cache.set(reader, read);
  }
  const file = await read;
  if (file.state !== "present") {
    // Not cached, so one failed read does not decide every repo's cell. And a missing
    // source file is a broken check, not a verdict on this repo: never `missing`.
    cache.delete(reader);
    return { state: "unreadable", evidence: file.evidence };
  }
  const systems = parseSystems(file.content);
  if (!systems || systems.length === 0) {
    return {
      state: "unreadable",
      evidence: `${SOURCE_REPO}:${SOURCE_PATH} has no systems array this scanner can read`,
    };
  }
  const want = (SYSTEM_NAME_FOR_REPO[repo.name] ?? repo.name).toLowerCase();
  const entry = systems.find((s) => s.name.toLowerCase() === want);
  if (!entry)
    return { state: "missing", evidence: `no system named for ${repo.name} on the portfolio` };
  return entry.pending
    ? { state: "stale", evidence: "listed on the portfolio, still marked pending" }
    : { state: "present", evidence: "listed on the portfolio" };
};

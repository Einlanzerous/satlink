// Base image: every first-party Dockerfile builds FROM a tag that names a release cycle.
//
// Only the "not floating" rule is evaluated here. Whether a pinned cycle is past
// end-of-life belongs to construct-server's scripts/check-base-images.sh and
// docs/base-images.md, the single definition of that rule; this check does not
// re-implement it and its evidence says so. Follow-up: a `--json` mode on that script,
// after which this check should read its findings and the cycle-precision table below
// goes away (it copies the script's per-product precision, which the script reads from
// endoflife.date).
import type { CheckFn } from "../scan.js";

// Dockerfile paths, as construct-server's --estate mode finds them.
const DOCKERFILE = /(^|\/)(Dockerfile[^/]*|[^/]+\.Dockerfile|Containerfile[^/]*)$/;
const VENDORED = /(^|\/)(node_modules|vendor)\//;

// Dotted components in a release cycle's name, per image repo (alpine 3.23 is 2, node 24
// is 1). An image not listed cannot be judged: it is unreadable, not assumed pinned.
const CYCLE_PRECISION: Record<string, number> = {
  alpine: 2,
  node: 1,
  golang: 2,
  nginx: 2,
  ubuntu: 2,
  "oven/bun": 2,
  postgres: 1,
  redis: 2,
  python: 2,
  debian: 1,
};
// A Debian codename names its release, so it is as precise as a version.
const DEBIAN_CODENAMES = new Set(["buster", "bullseye", "bookworm", "trixie", "forky"]);

type Finding = { kind: "pinned" | "floating" | "unjudged"; ref: string };

// Reads FROM lines. ARG defaults are substituted the way a bare `docker build` would;
// a reference that stays unresolved is unjudged. Earlier build stages and `scratch`
// name no external image.
export function judgeDockerfile(text: string): Finding[] {
  const args = new Map<string, string>();
  const stages = new Set<string>();
  const out: Finding[] = [];
  for (const line of text.split(/\r?\n/)) {
    const arg = /^\s*ARG\s+([A-Za-z_]\w*)=(.*)$/.exec(line);
    if (arg) {
      args.set(
        arg[1]!,
        arg[2]!
          .replace(/\s+#.*$/, "")
          .replace(/["']/g, "")
          .trim(),
      );
      continue;
    }
    const from = /^\s*FROM\s+(.*)$/i.exec(line);
    if (!from) continue;
    const tokens = from[1]!.trim().split(/\s+/);
    let ref = tokens.find((t) => !t.startsWith("--")) ?? "";
    const asAt = tokens.findIndex((t) => t.toLowerCase() === "as");
    const alias = asAt >= 0 ? tokens[asAt + 1] : undefined;
    ref = ref.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (m, name: string) => args.get(name) ?? m);
    const external = ref !== "" && ref !== "scratch" && !stages.has(ref);
    if (alias) stages.add(alias);
    if (!external) continue;
    out.push({ ...judgeRef(ref), ref });
  }
  return out;
}

function judgeRef(ref: string): Pick<Finding, "kind"> {
  if (ref.includes("$")) return { kind: "unjudged" };
  const digest = ref.includes("@sha256:");
  const noDigest = ref.split("@")[0]!;
  const last = noDigest.split("/").pop()!;
  const colon = last.includes(":") ? noDigest.lastIndexOf(":") : -1;
  const tag = colon >= 0 ? noDigest.slice(colon + 1) : "";
  const image = (colon >= 0 ? noDigest.slice(0, colon) : noDigest)
    .replace(/^docker\.io\//, "")
    .replace(/^library\//, "");
  // Distroless names the Debian release in the image, so any tag of it is cycle-precise.
  if (/^gcr\.io\/distroless\/.*-debian\d+$/.test(image)) return { kind: "pinned" };
  const precision = CYCLE_PRECISION[image];
  if (precision === undefined) return { kind: "unjudged" };
  if (image === "debian" && DEBIAN_CODENAMES.has(tag.split("-")[0]!)) return { kind: "pinned" };
  const version = /^v?(\d+(?:\.\d+)*)/.exec(tag)?.[1];
  if (version !== undefined && version.split(".").length >= precision) return { kind: "pinned" };
  // A digest pins the bytes but names no cycle, so the floating rule is satisfied.
  return digest ? { kind: "pinned" } : { kind: "floating" };
}

const NOTE = "EOL status is not evaluated here (check-base-images.sh owns it)";

export const checkBaseImage: CheckFn = async (repo, reader) => {
  const tree = await reader.readApi(repo.name, "git/trees/HEAD?recursive=1");
  if (tree.state !== "present") return tree;
  const body = tree.body as { tree?: unknown; truncated?: unknown } | null;
  // A truncated listing may hide a Dockerfile: that is an unread repo, not a clean one.
  if (!Array.isArray(body?.tree) || body.truncated === true) {
    return {
      state: "unreadable",
      evidence: `${repo.name}: the file tree was truncated or malformed`,
    };
  }
  const paths = (body.tree as { type?: unknown; path?: unknown }[])
    .filter((e) => e.type === "blob" && typeof e.path === "string")
    .map((e) => e.path as string)
    .filter((p) => DOCKERFILE.test(p) && !VENDORED.test(p));
  if (paths.length === 0) return { state: "not_applicable", evidence: "no Dockerfile in the repo" };

  const findings: Finding[] = [];
  const unread: string[] = [];
  for (const path of paths) {
    const file = await reader.readFile(repo.name, path);
    if (file.state !== "present") unread.push(file.evidence);
    else findings.push(...judgeDockerfile(file.content));
  }
  const floating = findings.filter((f) => f.kind === "floating").length;
  const unjudged = findings.filter((f) => f.kind === "unjudged").length;
  const tally = `${paths.length} Dockerfile(s), ${findings.length} FROM line(s)`;
  // A floating tag is a finding whatever else went unread; only a clean-looking result
  // needs every file read and every image judged.
  if (floating > 0) {
    return { state: "stale", evidence: `${tally}: ${floating} floating tag(s). ${NOTE}` };
  }
  if (unread.length > 0 || unjudged > 0) {
    return {
      state: "unreadable",
      evidence: `${tally}: ${unread.length} file(s) unread, ${unjudged} image(s) not judgeable. ${NOTE}`,
    };
  }
  if (findings.length === 0) {
    return { state: "unreadable", evidence: `${tally}: no FROM line could be read. ${NOTE}` };
  }
  return { state: "present", evidence: `${tally}: all tags name a release cycle. ${NOTE}` };
};

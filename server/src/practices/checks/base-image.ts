// Base image: every first-party Dockerfile builds FROM a tag that names a release cycle.
//
// Narrow on purpose. construct-server's scripts/check-base-images.sh and
// docs/base-images.md own the rule (floating, end-of-life, codenames, digests), and this
// file must not grow a second copy of it. It decides only the unambiguous cases:
//   stale       no tag, `latest`, a known floating alias, or a bare major (`alpine:3`)
//   present     an explicit cycle its table can prove (`alpine:3.23`, `node:24-alpine`)
//   unreadable  anything else (`ubuntu:noble`, `node:jod-alpine`, a digest with no cycle,
//               `node:99`, an unknown image): undecidable here, never present, never stale
// End-of-life is not evaluated at all. Follow-ups: SERV-294 (a `--json` mode for the
// script, in construct-server) and SATL-44 (replace the ported rules here with the
// owners' results; the table below then goes away).
import type { CheckFn } from "../scan.js";

// Dockerfile paths, as construct-server's --estate mode finds them.
const DOCKERFILE = /(^|\/)(Dockerfile[^/]*|[^/]+\.Dockerfile|Containerfile[^/]*)$/;
const VENDORED = /(^|\/)(node_modules|vendor)\//;

// Per image repo: how many dotted components a release cycle has, and what a cycle of
// that many looks like, so `node:99` is not mistaken for a real cycle. Images not listed
// are undecidable.
const CYCLES: Record<string, { precision: number; shape: RegExp }> = {
  alpine: { precision: 2, shape: /^3\.\d+$/ },
  node: { precision: 1, shape: /^(1\d|2\d)$/ },
  golang: { precision: 2, shape: /^1\.\d{1,2}$/ },
  nginx: { precision: 2, shape: /^1\.\d{1,2}$/ },
  ubuntu: { precision: 2, shape: /^\d\d\.(04|10)$/ },
  "oven/bun": { precision: 2, shape: /^1\.\d{1,2}$/ },
  postgres: { precision: 1, shape: /^(9|1\d|2\d)$/ },
  redis: { precision: 2, shape: /^\d\.\d{1,2}$/ },
  python: { precision: 2, shape: /^3\.\d{1,2}$/ },
  debian: { precision: 1, shape: /^\d{1,2}$/ },
};
// Tags that name no version at all, whatever the image.
const FLOATING_ALIASES = new Set([
  "latest",
  "alpine",
  "slim",
  "stable",
  "mainline",
  "lts",
  "edge",
  "current",
]);
// A Debian codename names its release, so it is as precise as a version. Only Debian's:
// other images' codenames (ubuntu:noble, node:jod) are the script's to resolve.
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
  const noDigest = ref.split("@")[0]!;
  const last = noDigest.split("/").pop()!;
  const colon = last.includes(":") ? noDigest.lastIndexOf(":") : -1;
  const tag = colon >= 0 ? noDigest.slice(colon + 1) : "";
  const image = (colon >= 0 ? noDigest.slice(0, colon) : noDigest)
    .replace(/^docker\.io\//, "")
    .replace(/^library\//, "");
  // Distroless names the Debian release in the image, so any tag of it is cycle-precise.
  if (/^gcr\.io\/distroless\/.*-debian\d+$/.test(image)) return { kind: "pinned" };
  const cycles = CYCLES[image];
  if (cycles === undefined) return { kind: "unjudged" };
  const digest = ref.includes("@sha256:");
  if (tag === "") return { kind: digest ? "unjudged" : "floating" };
  if (!digest && FLOATING_ALIASES.has(tag)) return { kind: "floating" };
  if (image === "debian" && DEBIAN_CODENAMES.has(tag.split("-")[0]!)) return { kind: "pinned" };
  const version = /^v?(\d+(?:\.\d+)*)/.exec(tag)?.[1];
  if (version === undefined) return { kind: "unjudged" };
  const parts = version.split(".");
  if (parts.length < cycles.precision) return { kind: digest ? "unjudged" : "floating" };
  return cycles.shape.test(parts.slice(0, cycles.precision).join("."))
    ? { kind: "pinned" }
    : { kind: "unjudged" };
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
      evidence: `${tally}: ${unread.length} file(s) unread, ${unjudged} image(s) undecidable here; check-base-images.sh owns the rule. ${NOTE}`,
    };
  }
  if (findings.length === 0) {
    return { state: "unreadable", evidence: `${tally}: no FROM line could be read. ${NOTE}` };
  }
  return { state: "present", evidence: `${tally}: all tags name a release cycle. ${NOTE}` };
};

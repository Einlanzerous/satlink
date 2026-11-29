// Which repos the practices board covers. Pure derivation: `derive-repos.ts`
// feeds it the compose file and the ~/projects listing and checks the result
// against GitHub; the output is committed as `repos.json`.

export const REPO_KINDS = ["service", "host", "site", "library"] as const;
export type RepoKind = (typeof REPO_KINDS)[number];

export interface RepoEntry {
  name: string;
  kind: RepoKind;
  /** Why the repo is on the board: the compose service(s) or the extras reason. */
  derivation: string[];
}

export const GITHUB_OWNER = "Einlanzerous";

const IMAGE_PREFIX = `ghcr.io/${GITHUB_OWNER.toLowerCase()}/`;

// Images whose name is not their source repo. Same table, same reason as
// construct-server's wiki generator (`IMAGE_REPO_ALIASES`): estate-asr is built
// from chronicle's `asr/` subtree, and deriving the repo from the image path
// would invent a repo that does not exist.
const IMAGE_REPO_ALIASES: Record<string, string> = { "estate-asr": "chronicle" };

// Repos with no first-party image in compose. Everything else is derived, so
// adding a service to compose does not mean editing this list.
const EXTRA_REPOS: readonly { name: string; kind: RepoKind; why: string }[] = [
  {
    name: "construct-server",
    kind: "host",
    why: "the stack definition itself; no image of its own",
  },
  { name: "signet", kind: "host", why: "a host daemon deployed outside compose" },
  { name: "portfolio", kind: "site", why: "a static site deployed outside compose" },
];

// Checkouts that are not repos: worktrees, rewrite backups, archives and
// one-off branches of a real repo that live next to it in ~/projects.
export const EXCLUDED_NAME_PATTERNS = [
  "*-wt*",
  "*-wt-*",
  "*-pre-rewrite*",
  "*-archive",
  "purser-prsr-*",
  "cs-router-split",
  "catenary-e6*",
  "cta-watch-serv-*",
  "arcus-aokana-unpack",
] as const;

const EXCLUDED_RES = EXCLUDED_NAME_PATTERNS.map(
  (p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`),
);

export function isRepoCopy(name: string): boolean {
  return EXCLUDED_RES.some((re) => re.test(name));
}

export interface ComposeService {
  service: string;
  image: string | null;
  built: boolean;
}

// A line scan rather than a YAML parse: the file is ours, the three keys we need
// sit at fixed indents, and a parser would be the only new dependency. YAML
// anchors, merge keys and multi-line `image:` values are not supported, so the
// scan throws rather than quietly yielding too few services.
export function readComposeServices(compose: string): ComposeService[] {
  const out: ComposeService[] = [];
  let inServices = false;
  let current: ComposeService | null = null;
  for (const line of compose.split("\n")) {
    if (/^services:/.test(line) && !/^services:\s*$/.test(line)) {
      throw new Error("compose `services:` has trailing content this scan cannot read");
    }
    if (/^\S/.test(line)) {
      inServices = /^services:\s*$/.test(line);
      current = null;
      continue;
    }
    if (!inServices) continue;
    const svc = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (svc) {
      current = { service: svc[1]!, image: null, built: false };
      out.push(current);
      continue;
    }
    if (!current) continue;
    const image = /^ {4}image:\s*(\S+)/.exec(line);
    if (image) current.image = image[1]!.replace(/[:@].*$/, "").replace(/^["']|["']$/g, "");
    if (/^ {4}build:/.test(line)) current.built = true;
  }
  if (out.length === 0) throw new Error("no compose services found; is this the right file?");
  return out;
}

/** The repo a first-party image is built from, or null for a third-party image. */
export function repoForImage(image: string): string | null {
  if (!image.toLowerCase().startsWith(IMAGE_PREFIX)) return null;
  const [first] = image.slice(IMAGE_PREFIX.length).split("/");
  if (!first) return null;
  return IMAGE_REPO_ALIASES[first] ?? first;
}

export interface Derivation {
  repos: RepoEntry[];
  /** ~/projects entries that are not repos, with the pattern-based reason. */
  excluded: string[];
  /** ~/projects entries that are neither on the board nor a copy: a human decides. */
  unlisted: string[];
  /** Compose services built from a local `build:` context: no repo of their own. */
  localBuilds: string[];
}

const COMPOSE_DERIVATION = /^compose service (\S+) runs /;

/** The compose services a repo entry was derived from; an `extra:` line names none. */
export function composeServicesOf(derivation: readonly string[]): string[] {
  return derivation.flatMap((line) => COMPOSE_DERIVATION.exec(line)?.[1] ?? []);
}

export function deriveRepos(compose: string, projectEntries: readonly string[]): Derivation {
  const byRepo = new Map<string, string[]>();
  const localBuilds: string[] = [];
  for (const { service, image, built } of readComposeServices(compose)) {
    const repo = image ? repoForImage(image) : null;
    if (repo)
      byRepo.set(repo, [...(byRepo.get(repo) ?? []), `compose service ${service} runs ${image}`]);
    else if (built && !image) localBuilds.push(service);
  }
  const repos: RepoEntry[] = [...byRepo].map(([name, derivation]) => ({
    name,
    kind: "service",
    derivation,
  }));
  for (const extra of EXTRA_REPOS) {
    if (byRepo.has(extra.name))
      throw new Error(`extra ${extra.name} is already derived from compose`);
    repos.push({ name: extra.name, kind: extra.kind, derivation: [`extra: ${extra.why}`] });
  }
  repos.sort((a, b) => a.name.localeCompare(b.name));
  const leaked = repos.filter((r) => isRepoCopy(r.name));
  if (leaked.length > 0)
    throw new Error(`a repo name matches an exclusion: ${leaked.map((r) => r.name)}`);

  const names = new Set(repos.map((r) => r.name));
  const excluded = projectEntries.filter(isRepoCopy).sort();
  const unlisted = projectEntries.filter((e) => !isRepoCopy(e) && !names.has(e)).sort();
  return { repos, excluded, unlisted, localBuilds: localBuilds.sort() };
}

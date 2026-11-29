import { describe, expect, test } from "bun:test";

import repos from "../../src/practices/repos.json";
import {
  composeServicesOf,
  deriveRepos,
  EXCLUDED_NAME_PATTERNS,
  isRepoCopy,
  readComposeServices,
  repoForImage,
  REPO_KINDS,
} from "../../src/practices/repo-scope.js";

const COMPOSE = `
name: x
services:
  ollama:
    image: ollama/ollama:rocm@sha256:abc
  switchyard:
    image: ghcr.io/einlanzerous/switchyard/backend:\${SWITCHYARD_TAG:-latest}
  switchyard-mcp:
    image: ghcr.io/einlanzerous/switchyard/mcp:\${SWITCHYARD_TAG:-latest}
  asr:
    image: ghcr.io/einlanzerous/estate-asr:\${ASR_TAG:-latest}
  guard:
    build:
      context: ./services/guard
volumes:
  switchyard:
`;

describe("repo scoping", () => {
  test("reads compose services, images and local builds", () => {
    const s = readComposeServices(COMPOSE);
    expect(s.map((x) => x.service)).toEqual([
      "ollama",
      "switchyard",
      "switchyard-mcp",
      "asr",
      "guard",
    ]);
    expect(s[1]!.image).toBe("ghcr.io/einlanzerous/switchyard/backend");
    expect(s[4]).toMatchObject({ image: null, built: true });
  });

  test("fails loudly instead of yielding zero services", () => {
    expect(() => readComposeServices("name: x\n")).toThrow("no compose services");
    expect(() => readComposeServices("services: {}\n")).toThrow("trailing content");
    expect(() => deriveRepos("services:\nvolumes:\n", [])).toThrow("no compose services");
  });

  test("maps first-party images to repos and ignores third-party ones", () => {
    expect(repoForImage("ghcr.io/einlanzerous/switchyard/mcp")).toBe("switchyard");
    expect(repoForImage("ghcr.io/einlanzerous/estate-asr")).toBe("chronicle");
    expect(repoForImage("ollama/ollama")).toBeNull();
    expect(repoForImage("ghcr.io/goauthentik/server")).toBeNull();
  });

  test("derives one repo per first-party repo, plus extras, minus copies", () => {
    const d = deriveRepos(COMPOSE, [
      "switchyard",
      "switchyard-wt-x",
      "cta-watch",
      "sextant-archive",
    ]);
    const names = d.repos.map((r) => r.name);
    expect(names).toContain("switchyard");
    expect(names).toContain("chronicle");
    expect(names).toContain("signet");
    expect(names).not.toContain("ollama");
    expect(d.repos.find((r) => r.name === "switchyard")!.derivation).toHaveLength(2);
    expect(d.excluded).toEqual(["sextant-archive", "switchyard-wt-x"]);
    expect(d.unlisted).toEqual(["cta-watch"]);
    expect(d.localBuilds).toEqual(["guard"]);
  });

  test("every exclusion pattern from the ticket excludes its example", () => {
    const examples = [
      "argosy-wt-argy-273",
      "plimsoll-wt",
      "sextant-pre-rewrite-2026-10-17.bundle",
      "sextant-archive",
      "purser-prsr-50",
      "cs-router-split",
      "catenary-e6",
      "catenary-e6-web",
      "cta-watch-serv-251",
      "arcus-aokana-unpack",
    ];
    for (const e of examples) expect(isRepoCopy(e)).toBe(true);
    for (const real of ["purser", "catenary", "cta-watch", "sextant", "switchyard"]) {
      expect(isRepoCopy(real)).toBe(false);
    }
    expect(EXCLUDED_NAME_PATTERNS).toHaveLength(9);
  });
});

describe("repos.json fixture", () => {
  test("records each compose service against exactly one repo", () => {
    const services = repos.repos.flatMap((r) => composeServicesOf(r.derivation));
    expect(new Set(services).size).toBe(services.length);
    // Every compose derivation line is one the join can read.
    const lines = repos.repos.flatMap((r) => r.derivation).filter((l) => !l.startsWith("extra:"));
    expect(services).toHaveLength(lines.length);
    const repoOf = (s: string) =>
      repos.repos.find((r) => composeServicesOf(r.derivation).includes(s))?.name;
    expect(repoOf("asr")).toBe("chronicle");
    expect(repoOf("eidolon")).toBe("project-eidolon");
  });

  test("is well formed, unique, and free of worktree copies", () => {
    const names = repos.repos.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    expect(repos.count).toBe(names.length);
    for (const r of repos.repos) {
      expect(isRepoCopy(r.name)).toBe(false);
      expect(REPO_KINDS as readonly string[]).toContain(r.kind);
      expect(r.derivation.length).toBeGreaterThan(0);
      expect(r.github).toEqual({ exists: true, archived: false });
    }
    expect(repos.excluded.every(isRepoCopy)).toBe(true);
  });
});

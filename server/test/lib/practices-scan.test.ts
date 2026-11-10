import { describe, expect, test } from "bun:test";

import type { GithubReader } from "../../src/practices/github.js";
import { PRACTICE_IDS, PRACTICES } from "../../src/practices/registry.js";
import type { RepoEntry } from "../../src/practices/repo-scope.js";
import { countsByState, scanCell, type CheckFn } from "../../src/practices/scan";

const reader: GithubReader = {
  readFile: async () => ({ state: "unreadable", evidence: "stub" }),
  readApi: async () => ({ state: "unreadable", evidence: "stub" }),
};
const service: RepoEntry = { name: "demo", kind: "service", derivation: [] };
const site: RepoEntry = { name: "demo-site", kind: "site", derivation: [] };
const byId = (id: string) => PRACTICES.find((p) => p.id === id)!;

describe("registry", () => {
  test("has the eight design columns, once each, in board order", () => {
    expect(PRACTICES.map((p) => p.column)).toEqual([
      "PR",
      "Plan",
      "Dispatch",
      "Runner",
      "Wiki",
      "Portfolio",
      "Semver",
      "Base image",
    ]);
    expect(PRACTICES.map((p) => p.id)).toEqual([...PRACTICE_IDS]);
  });

  test("only Plan and Dispatch are undefined, and they carry no fix", () => {
    const undef = PRACTICES.filter((p) => !p.check.defined).map((p) => p.id);
    expect(undef).toEqual(["plan", "dispatch"]);
    for (const p of PRACTICES) expect(p.fix === null).toBe(!p.check.defined);
  });
});

describe("scanCell", () => {
  test("an undefined practice is not_defined, even with a check registered for it", async () => {
    const checks = { anything: (async () => ({ state: "missing", evidence: "x" })) as CheckFn };
    for (const id of ["plan", "dispatch"]) {
      const r = await scanCell(service, byId(id), { reader, checks });
      expect(r.state).toBe("not_defined");
    }
  });

  test("a defined practice with no check function is not_implemented, never missing", async () => {
    const r = await scanCell(service, byId("pr"), { reader, checks: {} });
    expect(r.state).toBe("not_implemented");
  });

  test("a repo kind outside appliesTo is not_applicable without reading", async () => {
    let called = false;
    const checks = {
      "portfolio-entry": (async () => {
        called = true;
        return { state: "present", evidence: "x" };
      }) as CheckFn,
    };
    const r = await scanCell(site, byId("portfolio"), { reader, checks });
    expect(r.state).toBe("not_applicable");
    expect(called).toBe(false);
  });

  test("a registered check runs with the repo and reader", async () => {
    const checks = {
      "pr-reviewer": (async (repo) => ({ state: "present", evidence: repo.name })) as CheckFn,
    };
    expect(await scanCell(service, byId("pr"), { reader, checks })).toEqual({
      state: "present",
      evidence: "demo",
    });
  });

  test("a throwing check is unreadable, not missing", async () => {
    const checks = {
      "pr-reviewer": (async () => {
        throw new Error("boom");
      }) as CheckFn,
    };
    const r = await scanCell(service, byId("pr"), { reader, checks });
    expect(r.state).toBe("unreadable");
    expect(r.evidence).not.toContain("boom");
  });
});

describe("countsByState", () => {
  test("keeps not_defined and not_implemented out of missing", () => {
    const counts = countsByState([
      { state: "missing" },
      { state: "not_defined" },
      { state: "not_defined" },
      { state: "not_implemented" },
      { state: "unreadable" },
    ]);
    expect(counts).toEqual({
      present: 0,
      stale: 0,
      missing: 1,
      not_applicable: 0,
      unreadable: 1,
      not_defined: 2,
      not_implemented: 1,
    });
  });
});

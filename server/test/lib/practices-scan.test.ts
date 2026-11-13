import { describe, expect, test } from "bun:test";

import type { GithubReader } from "../../src/practices/github.js";
import {
  PRACTICE_IDS,
  PRACTICES,
  type Practice,
  type PracticeId,
} from "../../src/practices/registry.js";
import type { RepoEntry } from "../../src/practices/repo-scope.js";
import { countsByState, scanCell, type CheckFn } from "../../src/practices/scan";

const reader: GithubReader = {
  readFile: async () => ({ state: "unreadable", evidence: "stub" }),
  readApi: async () => ({ state: "unreadable", evidence: "stub" }),
  readRepo: async () => ({ state: "unreadable", evidence: "stub" }),
};
const service: RepoEntry = { name: "demo", kind: "service", derivation: [] };
const site: RepoEntry = { name: "demo-site", kind: "site", derivation: [] };
const byId = (id: string) => PRACTICES.find((p) => p.id === id)!;

describe("registry", () => {
  test("has the seven design columns, once each, in board order", () => {
    expect(PRACTICES.map((p) => p.column)).toEqual([
      "PR",
      "Plan doctrine",
      "Runner",
      "Wiki",
      "Portfolio",
      "Semver",
      "Base image",
    ]);
    expect(PRACTICES.map((p) => p.id)).toEqual([...PRACTICE_IDS]);
  });

  test("Dispatch is cut: the column is gone until Switchyard holds a dispatch project list (SATL-33)", () => {
    expect(PRACTICES.map((p) => p.id as string)).not.toContain("dispatch");
    expect(PRACTICES.map((p) => p.column)).not.toContain("Dispatch");
  });

  test("a practice carries a fix exactly when it is defined", () => {
    for (const p of PRACTICES) expect(p.fix === null).toBe(!p.check.defined);
  });
});

describe("scanCell", () => {
  test("an undefined practice is not_defined, even with a check registered for it", async () => {
    const checks = { anything: (async () => ({ state: "missing", evidence: "x" })) as CheckFn };
    // Made up, so the test does not depend on which real practices are undecided.
    const undecided: Practice = {
      id: "pilot" as PracticeId,
      column: "Pilot",
      appliesTo: ["service"],
      check: { defined: false, decidedBy: "SATL-0" },
      fix: null,
    };
    const r = await scanCell(service, undecided, { reader, checks });
    expect(r).toEqual({ state: "not_defined", evidence: "Pilot is undecided (SATL-0)" });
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

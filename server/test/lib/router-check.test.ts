import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { routerCheck, type RouterCheckConfig, type Run } from "../../src/host/router-check";

const cfg: RouterCheckConfig = {
  dataDir: "/nonexistent/router-check",
  routersFile: "/edge/routers.yml",
  repo: "owner/repo",
  repoUrl: "https://example.test/repo.git",
  bun: "bun",
  gh: "gh",
  retryMs: 0,
};

/** Records every command; `fails` names the ones that exit non-zero. */
function fake(fails: (cmd: string) => boolean = () => false, openIssues = "") {
  const calls: string[] = [];
  const run: Run = (cmd) => {
    const line = cmd.join(" ");
    calls.push(line);
    return { ok: !fails(line), stdout: line.startsWith("gh issue list") ? openIssues : "" };
  };
  const issueCalls = () => calls.filter((c) => /^gh issue (create|comment|close)/.test(c));
  return { run, calls, issueCalls };
}

describe("router-check", () => {
  test("a clean run exits 0, hands the one routers path to both scripts, touches no issue", async () => {
    const f = fake();
    expect(await routerCheck(cfg, f.run)).toBe(0);
    expect(f.calls.filter((c) => c.endsWith(cfg.routersFile))).toEqual([
      "bun run --cwd server guard:routers-file /edge/routers.yml",
      "bun run --cwd server verify:router-aliases /edge/routers.yml",
    ]);
    expect(f.issueCalls()).toEqual([]);
  });

  test("a clean run closes every open drift issue", async () => {
    const f = fake(undefined, "7\n9\n");
    expect(await routerCheck(cfg, f.run)).toBe(0);
    expect(f.issueCalls().map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual([
      "gh issue close 7",
      "gh issue close 9",
    ]);
  });

  test.each([
    [" clone ", "could not be fetched"],
    ["bun install", "`bun install` failed"],
    ["guard:routers-file", "missing, unreadable"],
    ["verify:router-aliases", "no longer matches"],
  ])("a failure at %s exits 1 and opens an issue naming it", async (step, cause) => {
    const f = fake((c) => c.includes(step));
    expect(await routerCheck(cfg, f.run)).toBe(1);
    expect(f.issueCalls()).toHaveLength(1);
    expect(f.issueCalls()[0]).toStartWith("gh issue create --label router-alias-drift");
    expect(f.issueCalls()[0]).toContain(cause);
    // the repo is public: the issue carries no path or output from the host
    expect(f.issueCalls()[0]).not.toContain(cfg.routersFile);
  });

  test("an unreadable routers file is not also judged for drift", async () => {
    const f = fake((c) => c.includes("guard:routers-file"));
    await routerCheck(cfg, f.run);
    expect(f.calls.some((c) => c.includes("verify:router-aliases"))).toBe(false);
  });

  test("a second failure comments on the open issue", async () => {
    const f = fake((c) => c.includes("verify:router-aliases"), "7\n");
    expect(await routerCheck(cfg, f.run)).toBe(1);
    expect(f.issueCalls()).toHaveLength(1);
    expect(f.issueCalls()[0]).toStartWith("gh issue comment 7");
  });

  test("the fetch is tried three times before the run fails", async () => {
    const f = fake((c) => c.includes(" clone "));
    await routerCheck(cfg, f.run);
    expect(f.calls.filter((c) => c.includes(" clone "))).toHaveLength(3);
  });

  test("GitHub being unreachable fails a run whose check passed", async () => {
    const f = fake((c) => c.startsWith("gh issue list"));
    expect(await routerCheck(cfg, f.run)).toBe(1);
  });
});

describe("router-check install.sh", () => {
  const root = join(import.meta.dir, "../../..");
  const tmp = mkdtempSync(join(tmpdir(), "satlink-router-check-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const install = (env: Record<string, string>) =>
    Bun.spawnSync(["bash", join(root, "host/router-check/install.sh"), "--no-enable"], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: tmp,
        BUN: process.execPath,
        ROUTER_CHECK_DIR: join(tmp, "data"),
        SATLINK_UNIT_DIR: join(tmp, "units"),
        ...env,
      },
    });

  test("renders the units with no placeholder left, and bundles one program", () => {
    const r = install({ GH: "true" });
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    const unit = (n: string) => readFileSync(join(tmp, "units", n), "utf8");
    const service = unit("satlink-router-check.service");
    expect(service).not.toMatch(/@[A-Z]+@/);
    expect(service).toContain(
      `ExecStart=${process.execPath} ${tmp}/data/router-check.js ${tmp}/data\n`,
    );
    expect(unit("satlink-router-check.timer")).toMatch(/^Persistent=true$/m);
    const program = Bun.spawnSync([process.execPath, join(tmp, "data/router-check.js")]);
    expect(program.stderr.toString()).toContain("usage: router-check");
  });

  test("a gh that is not logged in is refused", () => {
    const r = install({ GH: "false" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("gh is not logged in");
  });
});

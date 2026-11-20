import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import targets from "../../src/collector/collectors/probe-docker/targets.json";
import { INTENTIONAL_ROUTERS, ROUTER_ALIASES } from "../../src/overview/router-aliases";
import { guardRoutersFile } from "../../src/overview/routers-file-guard";

// The router names come from the checked-in table and the forwarding lines are synthesized here:
// this is never a copy of the estate's file. Checks the verifier as the workflow runs it (exit
// code and stderr); the decision logic itself is covered by checkAliases in router-aliases.test.ts.
const VERIFIER = join(import.meta.dir, "../../src/overview/verify-router-aliases.ts");

function synthetic(): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of targets) m.set(t.name, t.name);
  for (const [router, service] of ROUTER_ALIASES) m.set(router, service);
  for (const [router, backend] of INTENTIONAL_ROUTERS) m.set(router, backend);
  return m;
}

function render(m: ReadonlyMap<string, string>): string {
  const rows = [...m].map(
    ([router, service]) =>
      `    ${router}:\n      rule: "Host(\`${router}.example.test\`)"\n      service: ${service}\n`,
  );
  return `http:\n  routers:\n${rows.join("")}  services:\n    x:\n      loadBalancer: {}\n`;
}

async function verify(content: string) {
  const dir = mkdtempSync(join(tmpdir(), "router-aliases-"));
  const file = join(dir, "routers.yml");
  writeFileSync(file, content);
  const p = Bun.spawn([process.execPath, VERIFIER, file], { stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  return { code, stderr };
}

describe("verify-router-aliases CLI against a synthetic routers file", () => {
  test("a file matching the table exits 0", async () => {
    const r = await verify(render(synthetic()));
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });

  test("a row's router removed exits 1 with stale row", async () => {
    const m = synthetic();
    const [router] = [...ROUTER_ALIASES.keys()];
    m.delete(router!);
    const r = await verify(render(m));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`stale row: ${router}`);
  });

  test("a router repointed exits 1 with wrong declaration", async () => {
    const m = synthetic();
    const [router] = [...ROUTER_ALIASES.keys()];
    m.set(router!, "somewhere-else");
    const r = await verify(render(m));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`wrong declaration: ${router}`);
  });

  test("an extra router exits 1 with unmapped", async () => {
    const m = synthetic();
    m.set("stray-synthetic", "stray-synthetic");
    const r = await verify(render(m));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unmapped: stray-synthetic");
  });

  test("an empty file exits 1", async () => {
    const r = await verify("");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("no routers found");
  });
});

describe("guardRoutersFile", () => {
  const read = (text: string) => () => text;
  const fail = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };

  test("ok reports the router count", () => {
    expect(guardRoutersFile("/x", read(render(synthetic())))).toEqual({
      ok: true,
      routers: synthetic().size,
    });
  });

  test("missing and unreadable name the cause", () => {
    expect(guardRoutersFile("/x", fail("ENOENT"))).toEqual({
      ok: false,
      cause: "routers file is missing: /x",
    });
    const denied = guardRoutersFile("/x", fail("EACCES"));
    expect(!denied.ok && denied.cause).toContain("not readable");
  });

  test("empty and whitespace-only are named as empty", () => {
    for (const t of ["", " \n\n"]) {
      const r = guardRoutersFile("/x", read(t));
      expect(!r.ok && r.cause).toContain("empty");
    }
  });

  test("unparseable and router-less text are refused", () => {
    const torn = guardRoutersFile("/x", read("  routers:\n    a.b:\n      service: x\n"));
    expect(!torn.ok && torn.cause).toContain("does not parse");
    const none = guardRoutersFile("/x", read("http:\n  services: {}\n"));
    expect(!none.ok && none.cause).toContain("no routers");
  });
});

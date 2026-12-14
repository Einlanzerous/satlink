import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import targets from "../../src/collector/collectors/probe-docker/targets.json";
import { INTENTIONAL_ROUTERS, ROUTER_ALIASES } from "../../src/overview/router-aliases";
import { guardRoutersFile } from "../../src/overview/routers-file-guard";

// The router names come from the checked-in table and the forwarding lines are synthesized here:
// this is never a copy of the estate's file. Checks the verifier as the host timer runs it (exit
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

// A synthetic estate root: the wiki block and conf are written here, never copied from the estate.
const WIKI_COMPOSE = `services:
  wiki:
    image: nginx:1.30-alpine
    volumes:
      - ./config/wiki/nginx.conf:/etc/nginx/conf.d/default.conf:ro
`;
const WIKI_CONF = "server {\n    listen 80;\n}\n";

async function verify(
  content: string,
  opts: { compose?: string | null; conf?: string | null } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "router-aliases-"));
  const file = join(dir, "routers.yml");
  writeFileSync(file, content);
  const compose = join(dir, "docker-compose.yml");
  if (opts.compose !== null) writeFileSync(compose, opts.compose ?? WIKI_COMPOSE);
  mkdirSync(join(dir, "config/wiki"), { recursive: true });
  if (opts.conf !== null)
    writeFileSync(join(dir, "config/wiki/nginx.conf"), opts.conf ?? WIKI_CONF);
  const p = Bun.spawn([process.execPath, VERIFIER, file, compose], {
    stdout: "pipe",
    stderr: "pipe",
  });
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

  test("a wiki block and conf matching derive code exit 0", async () => {
    const r = await verify(render(synthetic()));
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain("wiki drift");
  });

  test("a conf listening on another port exits 1 with wiki drift", async () => {
    const r = await verify(render(synthetic()), { conf: "server {\n    listen 8080;\n}\n" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("wiki drift: nginx conf listens on 8080");
  });

  test("a renamed wiki service, a changed image, an unreadable conf and a missing compose all exit 1", async () => {
    const renamed = await verify(render(synthetic()), {
      compose: WIKI_COMPOSE.replace("  wiki:", "  docs:"),
    });
    expect(renamed.code).toBe(1);
    expect(renamed.stderr).toContain("no service named wiki");
    const image = await verify(render(synthetic()), {
      compose: WIKI_COMPOSE.replace("nginx:1.30-alpine", "caddy:2"),
    });
    expect(image.code).toBe(1);
    expect(image.stderr).toContain("image is caddy");
    const noConf = await verify(render(synthetic()), { conf: null });
    expect(noConf.code).toBe(1);
    expect(noConf.stderr).toContain("could not be read");
    const noCompose = await verify(render(synthetic()), { compose: null });
    expect(noCompose.code).toBe(1);
    expect(noCompose.stderr).toContain("compose file is not readable");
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

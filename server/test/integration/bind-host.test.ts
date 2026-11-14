import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { ACCESS_ENV } from "../access-fixture";

// Starts the real entry point (src/index.ts) as a process, so what is checked is the socket the
// kernel holds, not a parse of the env. It migrates and serves, hence the integration tier.
const ENTRY = fileURLToPath(new URL("../../src/index.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../..", import.meta.url));

type Child = ReturnType<typeof Bun.spawn>;
const children: Child[] = [];
afterEach(async () => {
  for (const c of children.splice(0)) {
    c.kill("SIGTERM");
    await c.exited;
  }
});

function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = s.port!;
  void s.stop(true);
  return port;
}

async function start(host: string | undefined, port: number): Promise<Child> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...ACCESS_ENV,
    DATABASE_URL: process.env.DATABASE_URL_TEST,
    PORT: String(port),
    HOST: host,
  };
  if (host === undefined) delete env.HOST;
  const child = Bun.spawn(["bun", ENTRY], {
    cwd: SERVER_DIR,
    env: env as Record<string, string>,
    stdout: "ignore",
    stderr: "ignore",
  });
  children.push(child);
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.status > 0) return child;
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error("server did not come up");
}

/** The local address of the one listening IPv4 socket on `port`, as the kernel reports it (Linux). */
function listeningAddress(port: number): string {
  const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
  for (const line of readFileSync("/proc/net/tcp", "utf8").split("\n").slice(1)) {
    const [, local, , state] = line.trim().split(/\s+/);
    if (state === "0A" && local?.endsWith(`:${hexPort}`)) {
      const hex = local.split(":")[0]!;
      // Little-endian bytes.
      return [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(".");
    }
  }
  throw new Error(`nothing listening on ${port}`);
}

function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return undefined;
}

async function reachable(host: string, port: number): Promise<boolean> {
  try {
    await fetch(`http://${host}:${port}/healthz`, { signal: AbortSignal.timeout(2_000) });
    return true;
  } catch {
    return false;
  }
}

describe("HOST binds the listening socket (SATL-46)", () => {
  test("HOST=127.0.0.1 listens on loopback only", async () => {
    const port = freePort();
    await start("127.0.0.1", port);
    expect(listeningAddress(port)).toBe("127.0.0.1");
    expect(await reachable("127.0.0.1", port)).toBe(true);
    const lan = lanAddress();
    if (lan !== undefined) expect(await reachable(lan, port)).toBe(false);
  }, 30_000);

  test("unset HOST still binds every interface", async () => {
    const port = freePort();
    await start(undefined, port);
    expect(listeningAddress(port)).toBe("0.0.0.0");
    expect(await reachable("127.0.0.1", port)).toBe(true);
    const lan = lanAddress();
    if (lan !== undefined) expect(await reachable(lan, port)).toBe(true);
  }, 30_000);

  test("a blank HOST binds every interface", async () => {
    const port = freePort();
    await start("", port);
    expect(listeningAddress(port)).toBe("0.0.0.0");
  }, 30_000);
});

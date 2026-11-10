import { expect, test } from "bun:test";

// Unit tier, so no database: this spawns the integration runner with the test
// database variables set up to be refused and asserts it refuses rather than
// falling back or quietly running against DATABASE_URL.
async function runIntegrationGuard(vars: Record<string, string>) {
  const { DATABASE_URL_TEST: _dropped, ...env } = process.env;
  const proc = Bun.spawn(["bun", "test", "--preload", "./test/db-guard.ts", "test/integration/"], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...env, ...vars },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { stderr, code };
}

// The guard is a preload, so a one-line script is enough to see whether it throws.
async function runPreloadOnly(vars: Record<string, string>) {
  const { DATABASE_URL_TEST: _dropped, ...env } = process.env;
  const proc = Bun.spawn(["bun", "--preload", "./test/db-guard.ts", "-e", "console.log('ran')"], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...env, ...vars },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

test("integration tier refuses a database whose name does not end in _test", async () => {
  const { stderr, code } = await runIntegrationGuard({
    DATABASE_URL: "postgres://prod-like/satlink",
    DATABASE_URL_TEST: "postgres://u@127.0.0.1:5432/livedb",
  });

  expect(code).not.toBe(0);
  expect(stderr).toContain("must name a throwaway database ending in _test");
});

test("the guard lets a _test database through", async () => {
  const { stdout, code } = await runPreloadOnly({
    DATABASE_URL: "postgres://prod-like/satlink",
    DATABASE_URL_TEST: "postgres://u@127.0.0.1:5432/satlink_test",
  });

  expect(code).toBe(0);
  expect(stdout).toContain("ran");
});

test("integration tier refuses to run without DATABASE_URL_TEST", async () => {
  const { stderr, code } = await runIntegrationGuard({
    DATABASE_URL: "postgres://prod-like/satlink",
  });

  expect(code).not.toBe(0);
  expect(stderr).toContain("DATABASE_URL_TEST is not set");
});

test("integration tier refuses when DATABASE_URL_TEST equals DATABASE_URL", async () => {
  const same = "postgres://prod-like/satlink";
  const { stderr, code } = await runIntegrationGuard({
    DATABASE_URL: same,
    DATABASE_URL_TEST: same,
  });

  expect(code).not.toBe(0);
  expect(stderr).toContain("DATABASE_URL_TEST must not equal DATABASE_URL");
});

test("the guard refuses a _test database on another machine", async () => {
  const { stderr, code } = await runIntegrationGuard({
    DATABASE_URL: "postgres://prod-like/satlink",
    DATABASE_URL_TEST: "postgres://u@db.internal.example:5432/satlink_test",
  });

  expect(code).not.toBe(0);
  expect(stderr).toContain("DATABASE_URL_TEST must point at this machine");
});

test("the guard lets localhost and ::1 through, and a lookalike host is not loopback", async () => {
  for (const host of ["localhost", "[::1]"]) {
    const { code } = await runPreloadOnly({
      DATABASE_URL: "postgres://prod-like/satlink",
      DATABASE_URL_TEST: `postgres://u@${host}:5432/satlink_test`,
    });
    expect(code).toBe(0);
  }
  const { code, stderr } = await runPreloadOnly({
    DATABASE_URL: "postgres://prod-like/satlink",
    DATABASE_URL_TEST: "postgres://u@localhost.evil.example:5432/satlink_test",
  });
  expect(code).not.toBe(0);
  expect(stderr).toContain("must point at this machine");
});

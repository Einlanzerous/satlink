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

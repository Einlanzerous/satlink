import { expect, test } from "bun:test";

// Unit tier, so no database: this spawns the integration runner with the test
// database variable removed and asserts it refuses rather than falling back.
test("integration tier refuses to run without DATABASE_URL_TEST", async () => {
  const { DATABASE_URL_TEST: _dropped, ...env } = process.env;
  const proc = Bun.spawn(["bun", "test", "--preload", "./test/db-guard.ts", "test/integration/"], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...env, DATABASE_URL: "postgres://prod-like/satlink" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

  expect(code).not.toBe(0);
  expect(stderr).toContain("DATABASE_URL_TEST is not set");
});

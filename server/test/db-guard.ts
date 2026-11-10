// Preloaded by `test:integration` only. The directory is the tier: `test/lib` runs
// with no database and no env, `test/integration` gets one, and this file is what
// makes "gets one" a hard requirement. These tests truncate tables, so there is
// deliberately no fallback to DATABASE_URL: a missing DATABASE_URL_TEST is a refusal,
// never a quiet run against whatever database the shell happens to point at.
const url = process.env.DATABASE_URL_TEST;

if (!url) {
  throw new Error(
    "DATABASE_URL_TEST is not set. Integration tests refuse to run without it " +
      "and never fall back to DATABASE_URL.",
  );
}
if (url === process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL_TEST must not equal DATABASE_URL.");
}

// Refuse by NAME before anything runs. The migrator and these tests write to
// whatever this points at, so "is it a throwaway?" cannot be left to an assertion
// that fires after the first write (a database named livedb got a
// drizzle.__drizzle_migrations table that way).
let name: string;
try {
  name = new URL(url).pathname.slice(1);
} catch {
  throw new Error("DATABASE_URL_TEST is not a valid URL.");
}
// The name alone proves nothing about WHERE: a foreign server with a *_test database would pass
// and be truncated. The tests are only ever for a database on this machine.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const host = new URL(url).hostname;
if (!LOOPBACK_HOSTS.has(host)) {
  throw new Error(
    "DATABASE_URL_TEST must point at this machine (localhost, 127.0.0.1 or ::1), " +
      `not "${host}".`,
  );
}
if (!/_test$/.test(name)) {
  throw new Error(
    `DATABASE_URL_TEST must name a throwaway database ending in _test (got "${name}").`,
  );
}

// Redirect the app-side pool before any test module is evaluated.
process.env.DATABASE_URL = url;

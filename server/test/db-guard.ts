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

// Redirect the app-side pool before any test module is evaluated.
process.env.DATABASE_URL = url;

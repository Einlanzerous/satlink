// Records the plan-doctrine corpus (SATL-53): writes the synthetic cases under
// `lib/fixtures/practices/doctrine-corpus/` and, for EVERY case directory there (the real
// REVIEW.md files fetched from public repositories included), runs switchyard's real
// `.github/scripts/plan-review/doctrine.sh` over it and stores what it said in `expected.json`.
// Not part of either test tier; run by hand:
//
//   bun test/record-doctrine.ts <path to a switchyard checkout>
//
// `practices-doctrine.test.ts` then asserts the TypeScript port agrees with every recording.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const switchyard = process.argv[2];
if (!switchyard) throw new Error("usage: bun test/record-doctrine.ts <switchyard checkout>");
const script = join(switchyard, ".github/scripts/plan-review/doctrine.sh");
const corpus = join(import.meta.dir, "lib/fixtures/practices/doctrine-corpus");

const POINTER = "Plan doctrine: see [the doc](docs/plan-review.md).\n";
const SYNTHETIC: Record<string, Record<string, string>> = {
  "syn-inline": {
    "REVIEW.md": "# Review\n\n## Reviewing a plan\n\nCheck the migration.\n\n## Other\n\nx\n",
  },
  "syn-last-section": {
    "REVIEW.md": "# Review\n\n## Reviewing a plan\n\nLast section, no trailing newline.",
  },
  "syn-no-heading": { "REVIEW.md": "# Review\n\n## Something else\n\nBody.\n" },
  "syn-h3-only": { "REVIEW.md": "# Review\n\n### Reviewing a plan\n\nBody.\n" },
  "syn-trailing-space": { "REVIEW.md": "## Reviewing a plan \n\nBody.\n" },
  "syn-crlf-heading": { "REVIEW.md": "## Reviewing a plan\r\n\r\nBody.\r\n" },
  "syn-lowercase": { "REVIEW.md": "## reviewing a plan\n\nBody.\n" },
  "syn-empty-file": { "REVIEW.md": "" },
  "syn-empty-body": { "REVIEW.md": "## Reviewing a plan\n## Next\n\nBody.\n" },
  "syn-empty-body-eof": { "REVIEW.md": "## Reviewing a plan\n" },
  "syn-blank-only": { "REVIEW.md": "## Reviewing a plan\n\n   \n\t\n## Next\n" },
  "syn-pointer-present": {
    "REVIEW.md": `## Reviewing a plan\n\n${POINTER}`,
    "docs/plan-review.md": "# Plan review\n\nChecks.\n",
  },
  "syn-pointer-present-empty-target": {
    "REVIEW.md": `## Reviewing a plan\n\n${POINTER}`,
    "docs/plan-review.md": "",
  },
  "syn-pointer-absent": { "REVIEW.md": `## Reviewing a plan\n\n${POINTER}` },
  "syn-pointer-fragment": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](docs/plan-review.md#checks).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-dot-slash": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](./docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-two-lines": {
    "REVIEW.md": "## Reviewing a plan\n\nSee the plan doctrine\nin [it](docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-two-links": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [a](docs/a.md) and [b](docs/b.md).\n",
    "docs/a.md": "x\n",
    "docs/b.md": "x\n",
  },
  "syn-pointer-two-paragraphs": {
    "REVIEW.md": "## Reviewing a plan\n\nIntro.\n\nSee [it](docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-absolute": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](/docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-url": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](https://example.com/plan-review.md).\n",
  },
  "syn-pointer-not-md": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](docs/plan-review.txt).\n",
    "docs/plan-review.txt": "x\n",
  },
  "syn-pointer-empty-target": { "REVIEW.md": "## Reviewing a plan\n\nSee [it]().\n" },
  "syn-pointer-double-slash": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](docs//plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-pointer-uppercase-ext": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](docs/plan-review.MD).\n",
    "docs/plan-review.MD": "x\n",
  },
  "syn-pointer-nested-parens": {
    "REVIEW.md": "## Reviewing a plan\n\nSee [it](docs/a_(b).md).\n",
    "docs/a_(b.md": "x\n",
  },
  "syn-code-span-link": {
    "REVIEW.md": "## Reviewing a plan\n\nUse `[x](y)` and [it](docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-tab-indent": {
    "REVIEW.md": "## Reviewing a plan\n\n\tSee [it](docs/plan-review.md).\n",
    "docs/plan-review.md": "x\n",
  },
  "syn-nbsp-body": { "REVIEW.md": "## Reviewing a plan\n\u00a0\n## Next\n" },
  "syn-fenced-heading": {
    "REVIEW.md": "## Reviewing a plan\n\n```\n## Not a heading\n```\nmore\n",
  },
  "syn-second-heading": {
    "REVIEW.md": "## Reviewing a plan\n\nFirst.\n\n## Reviewing a plan\n\nSecond.\n",
  },
  "syn-heading-after-text": { "REVIEW.md": "Intro text.\n\n## Reviewing a plan\nNo blank line.\n" },
};

for (const [name, files] of Object.entries(SYNTHETIC)) {
  rmSync(join(corpus, name), { recursive: true, force: true });
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(corpus, name, path)), { recursive: true });
    writeFileSync(join(corpus, name, path), body);
  }
}

const revision = (await Bun.$`git -C ${switchyard} rev-parse HEAD`.text()).trim();
for (const name of readdirSync(corpus).sort()) {
  const dir = join(corpus, name);
  if (!statSync(dir).isDirectory()) continue;
  const run = Bun.spawnSync(["bash", script, dir]);
  const stderr = run.stderr.toString();
  const stdout = run.stdout.toString();
  const doctrine = /doctrine=(found|missing)/.exec(stderr)?.[1];
  if (run.exitCode !== 0 || !doctrine) throw new Error(`${name}: doctrine.sh said ${stderr}`);
  // The title names the followed pointer: `... → <target>)`.
  const followed =
    /^## This repository's plan doctrine \(REVIEW\.md § Reviewing a plan → (.*)\)$/m.exec(
      stdout,
    )?.[1] ?? null;
  writeFileSync(
    join(dir, "expected.json"),
    JSON.stringify(
      { doctrine, followed, recordedFrom: `switchyard ${revision.slice(0, 7)} doctrine.sh` },
      null,
      2,
    ) + "\n",
  );
  console.log(name, doctrine, followed ?? "");
}

// The daily router-alias check, run by a systemd user timer on the estate host (SATL-188):
//   bun router-check.js <data dir>
// It checks main's router-aliases.json against the routers file the running Traefik mounts, so it
// reads the host and cannot be a hosted CI job, and the public repo has no runner on the host.
// The checked code follows main in a clone of its own under <data dir>; this file is what
// host/router-check/install.sh bundled, and changes only when that is re-run.
//
// A failure opens (or comments on) the one open issue labelled router-alias-drift through the
// host's own `gh` login, a clean run closes it, and the unit is left failed either way it goes
// wrong. .github/workflows/router-alias-notify.yml turns a new issue into a notification.
import { existsSync } from "node:fs";
import { join } from "node:path";

export const LABEL = "router-alias-drift";

export interface RouterCheckConfig {
  dataDir: string;
  routersFile: string;
  repo: string;
  repoUrl: string;
  bun: string;
  gh: string;
  /** Wait between fetch attempts: a run caught up at boot can beat the network. */
  retryMs: number;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
}

/** `capture` returns stdout; otherwise it goes to the journal. stderr always does. */
export type Run = (cmd: string[], opts?: { cwd?: string; capture?: boolean }) => RunResult;

export type Failure = "checkout" | "dependencies" | "routers-file" | "drift";

// The repo is public, so an issue carries one of these fixed sentences and never the check's
// output, which names the estate's routers.
const CAUSES: Record<Failure, string> = {
  checkout: "main could not be fetched into the check's clone.",
  dependencies: "`bun install` failed in the check's clone.",
  "routers-file": "the routers file is missing, unreadable, empty or unparseable.",
  drift: "router-aliases.json or the wiki block no longer matches the edge.",
};

export const spawn: Run = (cmd, opts = {}) => {
  try {
    const p = Bun.spawnSync(cmd, {
      cwd: opts.cwd,
      stdout: opts.capture ? "pipe" : "inherit",
      stderr: "inherit",
    });
    return { ok: p.exitCode === 0, stdout: p.stdout?.toString() ?? "" };
  } catch {
    console.error(`router-check: could not start ${cmd[0]}`);
    return { ok: false, stdout: "" };
  }
};

async function sync(cfg: RouterCheckConfig, run: Run, checkout: string): Promise<boolean> {
  // The login `gh` already holds, so a private repo needs no credential of its own.
  const git = [
    "git",
    "-c",
    "credential.helper=",
    "-c",
    `credential.helper=!${cfg.gh} auth git-credential`,
  ];
  for (let attempt = 1; ; attempt++) {
    const ok = existsSync(join(checkout, ".git"))
      ? run([...git, "-C", checkout, "fetch", "--depth=1", cfg.repoUrl, "main"]).ok &&
        run([...git, "-C", checkout, "checkout", "--force", "--detach", "FETCH_HEAD"]).ok
      : run([...git, "clone", "--depth=1", "--branch=main", cfg.repoUrl, checkout]).ok;
    if (ok || attempt === 3) return ok;
    await Bun.sleep(cfg.retryMs);
  }
}

export async function check(cfg: RouterCheckConfig, run: Run): Promise<Failure | null> {
  const checkout = join(cfg.dataDir, "checkout");
  if (!(await sync(cfg, run, checkout))) return "checkout";
  const at = { cwd: checkout };
  if (!run([cfg.bun, "install", "--frozen-lockfile"], at).ok) return "dependencies";
  const script = (name: string) =>
    run([cfg.bun, "run", "--cwd", "server", name, cfg.routersFile], at).ok;
  if (!script("guard:routers-file")) return "routers-file";
  return script("verify:router-aliases") ? null : "drift";
}

/** False when GitHub could not be told, which leaves only the failed unit. */
export function report(cfg: RouterCheckConfig, run: Run, failure: Failure | null): boolean {
  const gh = (...args: string[]) => run([cfg.gh, ...args, "-R", cfg.repo], { capture: true });
  const list = gh(
    "issue",
    "list",
    "--label",
    LABEL,
    "--state",
    "open",
    "--json",
    "number",
    "--jq",
    ".[].number",
  );
  if (!list.ok) return false;
  const open = list.stdout.split("\n").filter((n) => n !== "");

  if (failure === null) {
    return open
      .map(
        (n) =>
          gh("issue", "close", n, "--comment", "The router-alias check on the host passes again.")
            .ok,
      )
      .every(Boolean);
  }

  const body = [
    `The router-alias check on the host failed: ${CAUSES[failure]}`,
    "Detail, on the host: `journalctl --user -u satlink-router-check -n 50`",
    "Re-run after a fix: `systemctl --user start satlink-router-check.service`",
  ].join("\n\n");
  if (open[0] !== undefined) return gh("issue", "comment", open[0], "--body", body).ok;
  const label = gh(
    "label",
    "create",
    LABEL,
    "--force",
    "--color",
    "B60205",
    "--description",
    "router-aliases.json no longer matches the edge routers file",
  );
  return (
    label.ok &&
    gh("issue", "create", "--label", LABEL, "--title", "Router alias drift", "--body", body).ok
  );
}

/** The exit code: 0 only when the check passed and GitHub says so too. */
export async function routerCheck(cfg: RouterCheckConfig, run: Run = spawn): Promise<number> {
  const failure = await check(cfg, run);
  if (failure !== null) console.error(`router-check: failed: ${CAUSES[failure]}`);
  const reported = report(cfg, run, failure);
  if (!reported) console.error("router-check: could not update the GitHub issue (gh auth status)");
  if (failure === null && reported) console.log("router-check: passed");
  return failure === null && reported ? 0 : 1;
}

if (import.meta.main) {
  const dataDir = process.argv[2];
  if (dataDir === undefined || !dataDir.startsWith("/")) {
    console.error("usage: router-check <absolute data dir>");
    process.exit(2);
  }
  process.exit(
    await routerCheck({
      dataDir,
      // Overridable to force a red run; the default is the file the running Traefik mounts, not
      // the ~/construct-server dev checkout, which lags it.
      routersFile:
        process.env.ROUTERS_FILE ?? "/opt/construct-server/config/traefik/dynamic/routers.yml",
      repo: "Einlanzerous/satlink",
      repoUrl: "https://github.com/Einlanzerous/satlink.git",
      bun: process.execPath,
      gh: process.env.GH ?? "gh",
      retryMs: 30_000,
    }),
  );
}

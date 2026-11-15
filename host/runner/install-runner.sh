#!/usr/bin/env bash
# install-runner.sh — add the self-hosted runner `satlink-runner` for Einlanzerous/satlink (SATL-89).
#
# GitHub-hosted jobs stopped starting when the account's payments failed; every other estate repo runs
# on a repo-level runner under ~/runners/<repo>/. This is the "Adding another pooled runner" recipe of
# ~/runners/POOL-README.md as one script, in the shape of construct-server's journald-logging-rollout.sh:
# a markdown record per run, PASS / FAIL / PAUSE lines, no secrets, dry-run by default.
#
#   host/runner/install-runner.sh [flags] [phase]
#
#   prepare   (--apply) copy an existing runner dir WITHOUT its credentials, repoint bin/ and externals/ at
#             the new dir's own copies, register against the repo, normalise .path
#   service   print the ONE sudo command the owner runs, then (--apply) wait for the runner to show online
#   verify    READ-ONLY, always executes: the API lists the runner online, labels are the plain pool
#             labels (never `e2e`), the unit carries a per-runner BUN_INSTALL_CACHE_DIR
#   all       prepare, service (default)
#
# MODE. Dry-run is the default: prepare and service only PRINT their plan. preflight and verify only read,
# so they run in either mode. --apply really does it. The script never runs sudo: the service install is
# the single printed command (see `service`).
#
# Flags: --apply          really run
#        --wait SECS      service: how long to wait for the runner to come online after the sudo command
#                         (default 300, 0 = check once)
#        --record F       record file (default ~/.cache/satlink-runner/runner-<utc>.md)
#
# SECRETS. The registration token comes from `gh api -X POST .../registration-token`, is held in one
# unexported shell variable and handed to config.sh through the ACTIONS_RUNNER_INPUT_TOKEN variable of that
# one child, so it is in no argv, no record, no stdout and no file but the runner's own .credentials. The
# output of config.sh is not echoed. No `set -x`.
#
# Overrides (tests and unusual hosts): RUNNERS_ROOT, SOURCE_RUNNER (the dir copied, default switchyard),
# NODE_PATH_SCRIPT, GH, SYSTEMCTL, RUNNER_USER, REPO_SLUG, RUNNER_NAME.
set -euo pipefail
set +a +x +v
unset BASH_XTRACEFD
PS4='+ '

REPO_SLUG="${REPO_SLUG:-Einlanzerous/satlink}"
RUNNER_NAME="${RUNNER_NAME:-satlink-runner}"
RUNNERS_ROOT="${RUNNERS_ROOT:-$HOME/runners}"
SOURCE_RUNNER="${SOURCE_RUNNER:-switchyard}"
NODE_PATH_SCRIPT="${NODE_PATH_SCRIPT:-/opt/construct-server/scripts/runner-node-path.sh}"
GH="${GH:-gh}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
RUNNER_USER="${RUNNER_USER:-$(id -un)}"
TARGET="$RUNNERS_ROOT/$RUNNER_NAME"
TEMPLATE="$RUNNERS_ROOT/pool-service.template"
UNIT="actions.runner.${REPO_SLUG//\//-}.${RUNNER_NAME}.service"

APPLY=0
WAIT=300
RECORD=""
PHASE=all

while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --wait) shift; WAIT="${1:?--wait needs seconds}" ;;
    --record) shift; RECORD="${1:?--record needs a file}" ;;
    prepare|service|verify|all) PHASE="$1" ;;
    -h|--help) sed -n '2,/^set -euo/{/^set -euo/!p;}' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ "$WAIT" =~ ^[0-9]+$ ]] || { echo "--wait must be a number of seconds" >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo "run as the host user, not root: only the printed service command needs sudo" >&2; exit 2; }

[ -n "$RECORD" ] || RECORD="$HOME/.cache/satlink-runner/runner-$(date -u +%Y%m%dT%H%M%SZ).md"
mkdir -p "$(dirname "$RECORD")"
: >"$RECORD"

ts() { date -u +%H:%M:%SZ; }
rec() { printf '%s\n' "$*" >>"$RECORD"; }
say() { printf '%s\n' "$*"; rec "$*"; }
FAILS=0
pass() { say "- $(ts) PASS: $*"; }
fail() { say "- $(ts) FAIL: $*"; FAILS=$((FAILS + 1)); }
plan() { say "- $(ts) PLAN: $*"; }
pause() { say "- $(ts) PAUSE: $*"; }
mutating() { [ "$APPLY" -eq 1 ]; }

# The runner entry from the API as `name status labels`, empty when absent. Never prints a token.
api_runner() {
  "$GH" api "repos/$REPO_SLUG/actions/runners" --paginate \
    --jq ".runners[] | select(.name == \"$RUNNER_NAME\") | \"\\(.status) \\([.labels[].name] | join(\",\"))\"" 2>/dev/null || true
}

preflight() {
  say "## preflight (read-only)"
  command -v "$GH" >/dev/null 2>&1 && pass "gh found" || { fail "gh not found"; return; }
  "$GH" api "repos/$REPO_SLUG" --jq .full_name >/dev/null 2>&1 \
    && pass "gh can read $REPO_SLUG" || fail "gh cannot read $REPO_SLUG (gh auth status)"
  [ -f "$RUNNERS_ROOT/$SOURCE_RUNNER/config.sh" ] \
    && pass "source runner $SOURCE_RUNNER has config.sh" || fail "source runner dir $RUNNERS_ROOT/$SOURCE_RUNNER has no config.sh"
  [ -L "$RUNNERS_ROOT/$SOURCE_RUNNER/bin" ] \
    && pass "source bin is a versioned symlink" || fail "source bin is not a symlink; cannot tell which bin.<ver> to repoint"
  [ -f "$TEMPLATE" ] && pass "unit template present" || fail "missing $TEMPLATE"
  [ -x "$NODE_PATH_SCRIPT" ] && pass "runner-node-path.sh present" || fail "missing $NODE_PATH_SCRIPT"
  command -v rsync >/dev/null 2>&1 && pass "rsync present" || fail "rsync missing"
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
    && pass "docker reachable as $(id -un) (the integration and image jobs need it)" || fail "docker not reachable as $(id -un)"
  if [ -e "$TARGET/.runner" ]; then pass "target already configured ($TARGET/.runner): prepare will skip it"
  elif [ -e "$TARGET" ]; then say "- $(ts) NOTE: $TARGET exists without .runner; it will be reused"
  else say "- $(ts) NOTE: $TARGET does not exist yet"; fi
  local r; r="$(api_runner)"
  if [ -n "$r" ]; then say "- $(ts) NOTE: GitHub already lists $RUNNER_NAME (${r%% *})"; else say "- $(ts) NOTE: GitHub lists no $RUNNER_NAME yet"; fi
}

prepare() {
  say "## prepare"
  local src="$RUNNERS_ROOT/$SOURCE_RUNNER" binver extver
  if [ -e "$TARGET/.runner" ]; then pass "$RUNNER_NAME already registered here; nothing to copy or register"; fix_path; return; fi
  binver="$(basename "$(readlink "$src/bin")")"; extver="$(basename "$(readlink "$src/externals")")"
  if ! mutating; then
    plan "rsync $src/ -> $TARGET/ excluding .credentials*, .runner*, .service, .env, .path, _work/, _diag/"
    plan "ln -sfn $TARGET/$binver $TARGET/bin; ln -sfn $TARGET/$extver $TARGET/externals"
    plan "gh api -X POST repos/$REPO_SLUG/actions/runners/registration-token (token never printed), then config.sh --unattended --name $RUNNER_NAME --work _work (no --labels)"
    plan "$NODE_PATH_SCRIPT --fix (rewrites every ~/runners/*/.path, which is the point)"
    return
  fi
  if rsync -a --exclude='.credentials*' --exclude='.runner*' --exclude='.service' --exclude='.env' \
        --exclude='.path' --exclude='_work/' --exclude='_diag/' "$src/" "$TARGET/"; then
    pass "copied $SOURCE_RUNNER to $TARGET without credentials"
  else fail "rsync failed"; return; fi
  ln -sfn "$TARGET/$binver" "$TARGET/bin"; ln -sfn "$TARGET/$extver" "$TARGET/externals"
  if [ "$(readlink "$TARGET/bin")" = "$TARGET/$binver" ] && [ -e "$TARGET/bin/Runner.Listener" -o -d "$TARGET/bin" ]; then
    pass "bin and externals point into $TARGET"
  else fail "bin/externals symlinks not repointed"; return; fi
  ls "$TARGET"/.credentials* >/dev/null 2>&1 && { fail "credentials leaked into $TARGET"; return; }

  local token=""
  token="$("$GH" api -X POST "repos/$REPO_SLUG/actions/runners/registration-token" --jq .token 2>/dev/null || true)"
  if [ -z "$token" ]; then fail "no registration token (gh needs admin on $REPO_SLUG)"; return; fi
  pass "registration token obtained (not printed)"
  if ( cd "$TARGET" && ACTIONS_RUNNER_INPUT_TOKEN="$token" ./config.sh --unattended \
        --url "https://github.com/$REPO_SLUG" --name "$RUNNER_NAME" --work _work >/dev/null 2>&1 ); then
    pass "config.sh registered $RUNNER_NAME"
  else token=""; fail "config.sh failed (output suppressed: it may echo the token)"; return; fi
  token=""
  fix_path
}

fix_path() {
  if ! mutating; then plan "normalise $TARGET/.path via runner-node-path.sh --fix"; return; fi
  # --fix also exits non-zero for unrelated runners awaiting a restart; our own .path is what we judge.
  "$NODE_PATH_SCRIPT" --fix >/dev/null 2>&1 || true
  if [ -f "$TARGET/.path" ] && ! grep -q 'fnm_multishells' "$TARGET/.path"; then
    pass ".path has no per-shell fnm entry"
  else fail "$TARGET/.path missing or still names an fnm multishell directory"; fi
}

service() {
  say "## service"
  if ! mutating && [ ! -d "$TARGET" ]; then say "- dry-run: $TARGET does not exist yet, so its runsvc.sh is not checked"
  elif [ -x "$TARGET/runsvc.sh" ]; then pass "runsvc.sh present (the unit's ExecStart)"
  else fail "$TARGET/runsvc.sh missing or not executable: the unit exits 203/EXEC; copy it from $SOURCE_RUNNER"; fi
  if "$SYSTEMCTL" cat "$UNIT" >/dev/null 2>&1; then
    pass "unit $UNIT already installed"
  else
    say ""
    say "Run this ONE command yourself (needs sudo; this script never runs sudo):"
    say ""
    say "  sudo env GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE=$TEMPLATE bash -c 'cd $TARGET && ./svc.sh install $RUNNER_USER && ./svc.sh start'"
    say ""
    if ! mutating; then plan "then wait for $RUNNER_NAME to show online"; return; fi
    pause "waiting up to ${WAIT}s for the runner to come online after you run it"
  fi
  mutating || return 0
  local waited=0 r
  while :; do
    r="$(api_runner)"; [ "${r%% *}" = online ] && break
    [ "$waited" -ge "$WAIT" ] && break
    sleep 5; waited=$((waited + 5))
  done
}

verify() {
  say "## verify (read-only)"
  local r status labels
  r="$(api_runner)"; status="${r%% *}"; labels="${r#* }"
  if [ "$status" = online ]; then pass "GitHub lists $RUNNER_NAME online"
  else fail "GitHub does not list $RUNNER_NAME online (${status:-absent}); gh api repos/$REPO_SLUG/actions/runners"; fi
  if [ -n "$r" ]; then
    case ",$labels," in *,e2e,*) fail "runner carries e2e; only switchyard's may (POOL-README)" ;; *) pass "no e2e label" ;; esac
    case ",$labels," in *,self-hosted,*) pass "carries the self-hosted label the workflows select" ;; *) fail "missing self-hosted label" ;; esac
  fi
  # The unit's ExecStart is $TARGET/runsvc.sh. svc.sh install does not create it here (bin/ has no
  # runsvc.sh), so it must come from the copy; without it the unit exits 203/EXEC.
  if ! mutating && [ ! -d "$TARGET" ]; then say "- dry-run: $TARGET does not exist yet, so its runsvc.sh is not checked"
  elif [ -x "$TARGET/runsvc.sh" ]; then pass "runsvc.sh present (the unit's ExecStart)"
  else fail "$TARGET/runsvc.sh missing or not executable: the unit exits 203/EXEC; copy it from $SOURCE_RUNNER"; fi
  if "$SYSTEMCTL" cat "$UNIT" 2>/dev/null | grep -q "BUN_INSTALL_CACHE_DIR=$TARGET/bun-cache"; then
    pass "unit sets a per-runner BUN_INSTALL_CACHE_DIR"
  else fail "unit $UNIT missing or lacks BUN_INSTALL_CACHE_DIR=$TARGET/bun-cache (installed without the pool template?)"; fi
}

rec "# SATL-89 runner install: $PHASE"
rec ""
rec "- started $(ts) as $(id -un) on $(hostname), repo $REPO_SLUG, runner $RUNNER_NAME, target $TARGET"
rec "- mode: $([ "$APPLY" -eq 1 ] && echo '--apply (live)' || echo 'DRY-RUN (read-only phases still execute)')"
rec ""
if [ "$PHASE" != verify ]; then
  preflight
  # A failed precondition must not leave a half-copied runner dir behind.
  if mutating && [ "$FAILS" -gt 0 ]; then say "RESULT: $FAILS FAIL in preflight, nothing changed"; exit 1; fi
fi
case "$PHASE" in
  prepare) prepare ;;
  service) service ;;
  verify) verify ;;
  all) prepare; service; if mutating; then verify; else say "## verify"; plan "read-only checks run after --apply"; fi ;;
esac
say ""
say "record: $RECORD"
if [ "$FAILS" -gt 0 ]; then say "RESULT: $FAILS FAIL"; exit 1; fi
say "RESULT: ok$([ "$APPLY" -eq 1 ] || echo ' (dry-run: nothing changed)')"

#!/usr/bin/env bash
# test-install-runner.sh — run install-runner.sh against fake binaries (gh, docker, systemctl, sudo) and a
# scratch ~/runners. Nothing real is touched. The fake token is a canary: it must never reach stdout, the
# record, any argv or the copied tree. Proves: dry-run changes nothing and asks for no token; apply copies
# without credentials and repoints the symlinks; config.sh gets the token by env only; sudo is never run
# and the one sudo command is printed; verify passes online and fails offline / on e2e / without the unit
# cache line; a failed preflight changes nothing; a rerun is idempotent.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install-runner.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
BIN="$T/bin"; F="$T/fake"; RR="$T/runners"; mkdir -p "$BIN" "$F" "$RR" "$T/home"
CALLS="$T/calls.log"; : >"$CALLS"
FAILS=0
ok()   { echo "  ok    $1"; }
bad()  { echo "  FAIL  $1"; FAILS=$((FAILS + 1)); }
expect() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
CANARY='TOKEN-CANARY-91f0aa7c'

# source runner dir, as the real one is laid out
S="$RR/switchyard"; mkdir -p "$S/bin.1.0" "$S/externals.1.0" "$S/_work/x" "$S/_diag"
ln -s "$S/bin.1.0" "$S/bin"; ln -s "$S/externals.1.0" "$S/externals"
echo secret >"$S/.credentials"; echo '{}' >"$S/.runner"; echo svc >"$S/.service"; echo /run/user/1/fnm_multishells/9/bin:/usr/bin >"$S/.path"
touch "$S/bin.1.0/Runner.Listener"
printf '#!/bin/bash\n./bin/RunnerService.js\n' >"$S/runsvc.sh"; chmod +x "$S/runsvc.sh"
cat >"$S/config.sh" <<'EOS'
#!/usr/bin/env bash
echo "config.sh $*" >>"$CALLS_LOG"
[ "${ACTIONS_RUNNER_INPUT_TOKEN:-}" = "$EXPECT_TOKEN" ] || { echo "no token in env" >&2; exit 3; }
echo '{"agentName":"satlink-runner"}' >.runner; echo "echo $ACTIONS_RUNNER_INPUT_TOKEN" >/dev/null
echo "/run/user/1/fnm_multishells/9/bin:/usr/bin" >.path   # what the real config.sh does
echo "registered with $ACTIONS_RUNNER_INPUT_TOKEN"        # noisy on purpose: must be swallowed
EOS
chmod +x "$S/config.sh"
: >"$RR/pool-service.template"
cat >"$T/nodepath.sh" <<'EOS'
#!/usr/bin/env bash
echo "nodepath $*" >>"$CALLS_LOG"
for p in "$RUNNERS_ROOT"/*/.path; do [ -f "$p" ] && echo "/home/x/fnm/default/bin:/usr/bin" >"$p"; done
exit 1   # the real one exits 1 when ANY runner awaits a restart: must not sink our run
EOS
chmod +x "$T/nodepath.sh"

mk() { printf '#!/usr/bin/env bash\necho "$(basename "$0") $*" >>"$CALLS_LOG"\n%s\n' "$2" >"$BIN/$1"; chmod +x "$BIN/$1"; }
mk gh 'case "$*" in
  *registration-token*) [ -e "$FAKE/no_token" ] && exit 1; echo "'$CANARY'" ;;
  *actions/runners*) [ -e "$FAKE/offline" ] && { echo "offline self-hosted,Linux,X64"; exit 0; }
      [ -e "$FAKE/absent" ] && exit 0
      [ -e "$FAKE/has_e2e" ] && { echo "online self-hosted,Linux,X64,e2e"; exit 0; }
      [ -e "$RUNNERS_ROOT/satlink-runner/.runner" ] || [ -e "$FAKE/registered" ] && echo "online self-hosted,Linux,X64" ;;
  *) echo Einlanzerous/satlink ;;
esac'
mk docker 'exit 0'
mk sudo 'echo SUDO-WAS-RUN >>"$FAKE/sudo_ran"; exit 0'
UNIT_TEXT='Environment=BUN_INSTALL_CACHE_DIR='"$RR"'/satlink-runner/bun-cache'
mk systemctl '[ -e "$FAKE/unit" ] || exit 1; [ -e "$FAKE/unit_nocache" ] || echo "'"$UNIT_TEXT"'"; exit 0'

export CALLS_LOG="$CALLS" FAKE="$F" EXPECT_TOKEN="$CANARY" RUNNERS_ROOT="$RR" HOME="$T/home"
export PATH="$BIN:$PATH" NODE_PATH_SCRIPT="$T/nodepath.sh"
run() { "$SRC" --record "$T/rec.md" "$@" >"$T/out.txt" 2>&1; }

echo "dry-run"
run && rc=0 || rc=$?
expect "exits 0" '[ "$rc" = 0 ]'
expect "creates nothing" '[ ! -e "$RR/satlink-runner" ]'
expect "asks for no token" '! grep -q registration-token "$CALLS"'
expect "prints the one sudo command" '[ "$(grep -c "^  sudo env GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE=.*svc.sh install .* && ./svc.sh start" "$T/out.txt")" = 1 ]'

echo "preflight failure under --apply changes nothing"
mv "$RR/pool-service.template" "$T/tpl"
run --apply && rc=0 || rc=$?
expect "exits 1" '[ "$rc" = 1 ]'
expect "no target dir" '[ ! -e "$RR/satlink-runner" ]'
mv "$T/tpl" "$RR/pool-service.template"

echo "apply, unit not installed, runner never comes online"
touch "$F/absent"
run --apply --wait 0 && rc=0 || rc=$?
expect "fails (not online)" '[ "$rc" = 1 ] && grep -q "FAIL: GitHub does not list" "$T/out.txt"'
expect "credentials not copied" '[ ! -e "$RR/satlink-runner/.credentials" ] && [ ! -e "$RR/satlink-runner/_work/x" ]'
expect "bin points into the new dir" '[ "$(readlink "$RR/satlink-runner/bin")" = "$RR/satlink-runner/bin.1.0" ] && [ "$(readlink "$RR/satlink-runner/externals")" = "$RR/satlink-runner/externals.1.0" ]'
expect "runsvc.sh copied and executable (the unit's ExecStart; svc.sh install does not create it)" '[ -x "$RR/satlink-runner/runsvc.sh" ]'
expect "source dir untouched" '[ "$(readlink "$S/bin")" = "$S/bin.1.0" ] && [ -e "$S/.credentials" ]'
expect "config.sh got no --token, no --labels" '! grep -E "config.sh.*(--token|--labels)" "$CALLS"'
expect ".path normalised despite nodepath exiting 1" '! grep -q fnm_multishells "$RR/satlink-runner/.path"'
expect "token not in stdout/record" '! grep -rq "$CANARY" "$T/out.txt" "$T/rec.md"'
expect "token not in any argv" '! grep -q "$CANARY" "$CALLS"'
expect "token not in the copied tree" '! grep -rq "$CANARY" "$RR/satlink-runner"'
expect "sudo never run" '[ ! -e "$F/sudo_ran" ] && ! grep -q "^sudo" "$CALLS"'
expect "unit missing reported" 'grep -q "FAIL: unit" "$T/out.txt"'

echo "rerun with the unit installed and the runner online: idempotent"
rm -f "$F/absent"; touch "$F/unit"; : >"$CALLS"
run --apply --wait 0 && rc=0 || rc=$?
expect "exits 0" '[ "$rc" = 0 ]'
expect "no second registration" '! grep -q "registration-token\|config.sh" "$CALLS"'
expect "verify passes" 'grep -q "PASS: GitHub lists satlink-runner online" "$T/out.txt" && grep -q "PASS: unit sets a per-runner BUN_INSTALL_CACHE_DIR" "$T/out.txt"'

echo "verify failure modes"
touch "$F/offline"; run verify && rc=0 || rc=$?
expect "offline fails" '[ "$rc" = 1 ] && grep -q "FAIL: GitHub does not list" "$T/out.txt"'
rm "$F/offline"; touch "$F/has_e2e"; run verify && rc=0 || rc=$?
expect "e2e label fails" '[ "$rc" = 1 ] && grep -q "FAIL: runner carries e2e" "$T/out.txt"'
rm "$F/has_e2e"; touch "$F/unit_nocache"; run verify && rc=0 || rc=$?
expect "unit without cache dir fails" '[ "$rc" = 1 ] && grep -q "FAIL: unit" "$T/out.txt"'
rm "$F/unit_nocache"; mv "$RR/satlink-runner/runsvc.sh" "$T/runsvc.keep"; run verify && rc=0 || rc=$?
expect "missing runsvc.sh fails (unit would exit 203/EXEC)" '[ "$rc" = 1 ] && grep -q "FAIL: .*runsvc.sh" "$T/out.txt"'
mv "$T/runsvc.keep" "$RR/satlink-runner/runsvc.sh"; run verify && rc=0 || rc=$?
expect "all good passes" '[ "$rc" = 0 ]'

echo "registration token refused"
rm -rf "$RR/satlink-runner" "$F/unit"; touch "$F/no_token"
run prepare --apply && rc=0 || rc=$?
expect "fails and runs no config.sh" '[ "$rc" = 1 ] && grep -q "FAIL: no registration token" "$T/out.txt"'

echo
[ "$FAILS" = 0 ] && echo "all passed" || { echo "$FAILS failed"; exit 1; }

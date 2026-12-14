#!/usr/bin/env bash
# Install the daily router-alias check as a systemd USER unit and timer (SATL-188). No sudo, and it
# refuses to run as root.
#
#   host/router-check/install.sh [--no-enable]
#
# Run it from a satlink checkout of main. It bundles src/host/router-check.ts into ONE file under
# ~/.local/share/satlink-router-check, renders the unit pair into ~/.config/systemd/user, enables
# the timer and runs the check once. The check itself follows main in a clone of its own next to
# that file, so only a change to router-check.ts or the units needs a re-run.
#
# It needs a `gh` login that can read the repo and write its issues; it uses the one this user has.
#
# Overrides (tests and unusual hosts): BUN, GH, ROUTER_CHECK_DIR, SATLINK_UNIT_DIR, SYSTEMCTL,
# LOGINCTL.
set -euo pipefail

die() { echo "install.sh: $*" >&2; exit 1; }

enable=1
for arg in "$@"; do
  case "$arg" in
    --no-enable) enable=0 ;;
    *) die "unknown argument: $arg" ;;
  esac
done

[ "$(id -u)" -ne 0 ] || die "run as the host user, not root: this is a user unit and needs no sudo"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bun="${BUN:-$HOME/.bun/bin/bun}"
[ -x "$bun" ] || die "bun not found at $bun (set BUN)"
command -v git >/dev/null 2>&1 || die "git is not on PATH"
gh="$(command -v "${GH:-gh}" || true)"
[ -n "$gh" ] || die "gh is not on PATH (set GH)"
"$gh" auth status >/dev/null 2>&1 || die "gh is not logged in: gh auth login"

data_dir="${ROUTER_CHECK_DIR:-$HOME/.local/share/satlink-router-check}"
unit_dir="${SATLINK_UNIT_DIR:-$HOME/.config/systemd/user}"
systemctl_cmd="${SYSTEMCTL:-systemctl --user}"
loginctl_cmd="${LOGINCTL:-loginctl}"
program="$data_dir/router-check.js"
unit_path="/usr/bin:/bin:/usr/local/bin:$(dirname "$bun"):$(dirname "$gh")"

mkdir -p "$data_dir" "$unit_dir"
[ -e "$repo/node_modules/@satlink/shared" ] || (cd "$repo" && "$bun" install --frozen-lockfile)
(cd "$repo" && "$bun" build server/src/host/router-check.ts --target bun --outfile "$program") >/dev/null
chmod 0644 "$program"

render() {
  sed -e "s|@BUN@|$bun|g" -e "s|@GH@|$gh|g" -e "s|@PROGRAM@|$program|g" \
    -e "s|@DATA@|$data_dir|g" -e "s|@PATH@|$unit_path|g" "$1" > "$2"
}
render "$repo/host/router-check/satlink-router-check.service.in" "$unit_dir/satlink-router-check.service"
render "$repo/host/router-check/satlink-router-check.timer.in" "$unit_dir/satlink-router-check.timer"
echo "rendered units into $unit_dir; program: $program"

if [ "$enable" -eq 0 ]; then
  echo "--no-enable: units not enabled"
  exit 0
fi

$systemctl_cmd daemon-reload
$systemctl_cmd enable --now satlink-router-check.timer

linger="$($loginctl_cmd show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
if [ "$linger" != "yes" ]; then
  echo "WARNING: Linger is '${linger:-unknown}': the timer stops at logout and does not start at boot." >&2
  echo "         Run once, with sudo: sudo loginctl enable-linger $(id -un)" >&2
fi

echo "running the check once (the first run clones the repo)..."
$systemctl_cmd start satlink-router-check.service ||
  die "installed, but the first run failed: journalctl --user -u satlink-router-check -n 50"
echo "done: the check passed. Next run: systemctl --user list-timers satlink-router-check.timer"

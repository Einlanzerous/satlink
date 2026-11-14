#!/usr/bin/env bash
# Install the Satlink Docker state exporter as a systemd USER unit and timer (SATL-57, SATL-16 ruling 6
# option 0). No sudo, and it refuses to run as root.
#
#   SATLINK_TAG=0.2 host/docker-state/install.sh [--no-enable]
#
# Run it from a satlink checkout AT THE TAG that SATLINK_TAG pins in construct-server, so the
# projection and the collector come from one release: `X.Y.Z` must be the tag vX.Y.Z, and `X.Y` the
# highest vX.Y.* tag (what the image's :X.Y tag points at). Anything else is refused. Re-run it after
# a release that changes the projection; v1 has no auto-update, and a stopped or out-of-date timer
# shows as `unavailable` on the Docker panel after 90 s.
#
# What it does: bundles src/host/docker-state-export.ts into ONE file under ~/.local/share, creates the
# output directory (0755, owned by you) the compose bind mount points at, renders the unit pair into
# ~/.config/systemd/user and enables the timer. `--no-enable` stops after rendering (no systemctl).
#
# Overrides (tests and unusual hosts): BUN, SATLINK_DATA_DIR, SATLINK_UNIT_DIR, SYSTEMCTL, LOGINCTL.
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
tag="${SATLINK_TAG:-}"
[ -n "$tag" ] || die "SATLINK_TAG is required: the tag construct-server pins (e.g. 0.2 or 0.2.1)"

# --- the checkout must be at the pinned tag ---------------------------------
git -C "$repo" rev-parse --git-dir >/dev/null 2>&1 || die "not a git checkout: $repo"
if [[ "$tag" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  want="v$tag"
elif [[ "$tag" =~ ^[0-9]+\.[0-9]+$ ]]; then
  # Release tags only: a prerelease (v0.2.2-rc1) is never what the image's :X.Y points at. No
  # `| head`: under pipefail a closed pipe would end the script silently.
  want="$(git -C "$repo" tag -l "v$tag.*" | grep -E "^v${tag//./\\.}\\.[0-9]+\$" | sort -V | tail -n 1 || true)"
  [ -n "$want" ] || die "no tag v$tag.* in this checkout (git fetch --tags)"
else
  die "SATLINK_TAG must look like X.Y or X.Y.Z, got: $tag"
fi
head_sha="$(git -C "$repo" rev-parse HEAD)"
want_sha="$(git -C "$repo" rev-parse --verify --quiet "refs/tags/$want^{commit}" || true)"
[ -n "$want_sha" ] || die "tag $want is not in this checkout (git fetch --tags)"
[ "$head_sha" = "$want_sha" ] || die "checkout is not at $want (HEAD ${head_sha:0:12}, tag ${want_sha:0:12}): git checkout $want"
[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ] || die "checkout has local changes"

# --- prerequisites -----------------------------------------------------------
bun="${BUN:-$HOME/.bun/bin/bun}"
[ -x "$bun" ] || die "bun not found at $bun (set BUN)"
command -v docker >/dev/null 2>&1 || die "docker is not on PATH"
docker version --format '{{.Server.Version}}' >/dev/null 2>&1 || die "this user cannot talk to docker (is it in the docker group?)"

data_dir="${SATLINK_DATA_DIR:-$HOME/.local/share/satlink-docker-state}"
unit_dir="${SATLINK_UNIT_DIR:-$HOME/.config/systemd/user}"
systemctl_cmd="${SYSTEMCTL:-systemctl --user}"
loginctl_cmd="${LOGINCTL:-loginctl}"
out_dir="$data_dir/state"
export_file="$data_dir/docker-state-export.js"
out_file="$out_dir/docker-state.json"
unit_path="/usr/bin:/bin:/usr/local/bin:$(dirname "$bun")"

# --- bundle (one file: the projection and the collector's own extractContainer) ----
[ -e "$repo/node_modules/@satlink/shared" ] || (cd "$repo" && "$bun" install --frozen-lockfile)
# chmod only what this script made: an overridden data dir may be an existing directory.
[ -d "$data_dir" ] || { mkdir -p "$data_dir"; chmod 0755 "$data_dir"; }
[ -d "$out_dir" ] || { mkdir -p "$out_dir"; chmod 0755 "$out_dir"; }
mkdir -p "$unit_dir"
(cd "$repo" && "$bun" build server/src/host/docker-state-export.ts --target bun --outfile "$export_file") >/dev/null
chmod 0644 "$export_file"

# --- render the units --------------------------------------------------------
render() {
  sed -e "s|@BUN@|$bun|g" -e "s|@EXPORT@|$export_file|g" -e "s|@OUT@|$out_file|g" -e "s|@PATH@|$unit_path|g" "$1" > "$2"
}
render "$repo/host/docker-state/satlink-docker-state.service.in" "$unit_dir/satlink-docker-state.service"
render "$repo/host/docker-state/satlink-docker-state.timer.in" "$unit_dir/satlink-docker-state.timer"

echo "rendered units into $unit_dir (tag $want, ${head_sha:0:12})"
echo "output file: $out_file"
echo "compose bind source (the directory): $out_dir"

if [ "$enable" -eq 0 ]; then
  echo "--no-enable: units not enabled"
  exit 0
fi

# --- enable and run once -----------------------------------------------------
$systemctl_cmd daemon-reload
$systemctl_cmd enable --now satlink-docker-state.timer
# One run now, so the file exists before the first tick; a failure here is the install's failure.
$systemctl_cmd start satlink-docker-state.service

echo "timer: $($systemctl_cmd is-active satlink-docker-state.timer)"
linger="$($loginctl_cmd show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
if [ "$linger" != "yes" ]; then
  echo "WARNING: Linger is '${linger:-unknown}': the timer stops at logout and does not start at boot." >&2
  echo "         Run once, with sudo: sudo loginctl enable-linger $(id -un)" >&2
fi
echo "done. Check: systemctl --user list-timers satlink-docker-state.timer"

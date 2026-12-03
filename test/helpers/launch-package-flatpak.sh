#!/usr/bin/env bash
set -euo pipefail

# Called by package-smoke.cjs with an invocation-owned directory and an existing runtime installation.
WORK="$1" BUNDLE="$2" ID="$3" ARCH="$4" BRANCH="$5" RUNTIMES="$6"
export HOME="$WORK/home" FLATPAK_USER_DIR="$WORK/installation" FLATPAK_SYSTEM_DIR="$RUNTIMES"
export FLATPAK_CONFIG_DIR="$WORK/flatpak-config" FLATPAK_SYSTEM_CACHE_DIR="$WORK/system-cache"
export XDG_CONFIG_HOME="$WORK/flatpak-config" XDG_DATA_HOME="$WORK/flatpak-data" XDG_CACHE_HOME="$WORK/flatpak-cache"
# D-Bus also needs short Unix-socket paths; do not carry a /proc alias into Flatpak's PID namespace.
export TMPDIR="$XDG_RUNTIME_DIR"
mkdir -p "$HOME" "$FLATPAK_CONFIG_DIR" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$FLATPAK_SYSTEM_CACHE_DIR" "$TMPDIR"
CONFIG="$HOME/.var/app/$ID/config" DATA="$HOME/.var/app/$ID/data" CACHE="$HOME/.var/app/$ID/cache"
mkdir -p "$CONFIG" "$DATA" "$CACHE"
child=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$child" ]]; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  if mountpoint -q "$XDG_RUNTIME_DIR/doc"; then
    if command -v fusermount3 >/dev/null; then fusermount3 -uz "$XDG_RUNTIME_DIR/doc" || status=1
    else fusermount -uz "$XDG_RUNTIME_DIR/doc" || status=1; fi
  fi
  if mountpoint -q "$XDG_RUNTIME_DIR/doc"; then status=1; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# --no-deps prevents any runtime installation or updates. The discovered installation is read-only input.
flatpak install --user --bundle --no-deps --no-related --noninteractive "$BUNDLE"
DEPLOY="$(flatpak info --user --arch="$ARCH" --show-location "$ID" "$BRANCH")"
case "$DEPLOY" in "$WORK/installation/"*) ;; *) echo 'non-private Flatpak deployment' >&2; exit 1 ;; esac
printf '%s\n' "$DEPLOY" > "$WORK/deployment.txt"
dbus-run-session -- flatpak run --user --arch="$ARCH" --branch="$BRANCH" --die-with-parent \
  --filesystem="$WORK" --env=HOME="$HOME" \
  --env=NODE_ENV=test --env=SPECSHELL_E2E_URL="$SPECSHELL_E2E_URL" \
  --env=XDG_SESSION_TYPE=x11 --env=WAYLAND_DISPLAY= \
  --env=XDG_CONFIG_HOME="$CONFIG" --env=XDG_DATA_HOME="$DATA" --env=XDG_CACHE_HOME="$CACHE" "$ID" &
child=$!
wait "$child"
child=""

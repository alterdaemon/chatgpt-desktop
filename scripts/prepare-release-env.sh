#!/usr/bin/env bash
# Provision only disposable GitHub-hosted jobs; never run this setup locally.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || {
  echo 'Release setup is restricted to GitHub-hosted Linux runners.' >&2
  exit 1
}
[[ $# == 1 && ( $1 == test || $1 == build ) ]] || { echo 'Usage: prepare-release-env.sh test|build' >&2; exit 1; }
stage=$1
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == "refs/tags/v$(node -p 'require("./package.json").version')" ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
operating_system=$(cat /etc/os-release)
[[ $operating_system =~ (^|$'\n')ID=\"?debian\"?($|$'\n') && $operating_system =~ (^|$'\n')VERSION_ID=\"?13\"?($|$'\n') && $(id -u) != 0 ]] || {
  echo 'Release setup requires a non-root user in the Debian 13 job container.' >&2
  exit 1
}
packages=(python3 xvfb xauth xdotool dbus dbus-x11 libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libcups2t64 libxss1 libxtst6 libatk-bridge2.0-0t64)
if [[ $stage == build ]]; then packages+=(gh binutils file flatpak flatpak-builder desktop-file-utils appstream appstream-compose librsvg2-common); fi
sudo -n apt-get update
sudo -n apt-get install -y --no-install-recommends "${packages[@]}"
# Bare Debian images have no init process to start the container's system bus.
sudo -n mkdir -p /run/dbus
sudo -n dbus-uuidgen --ensure
sudo -n dbus-daemon --system --fork
npm ci --ignore-scripts
npx --no-install install-electron --no
# Constrain privileged helper setup to the private, invocation-owned checkout.
chmod 700 "$GITHUB_WORKSPACE"
node - <<'JS'
const path = require('node:path');
require('./test/helpers/package-smoke.cjs').prepareCiSandbox(process.cwd(), path.dirname(require('electron')));
JS
if [[ $stage == build ]]; then npm run setup:flatpak; fi
node scripts/release-preflight.cjs "$stage"

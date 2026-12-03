#!/usr/bin/env bash
# Provision only disposable GitHub-hosted jobs; never run this setup locally.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]] || {
  echo 'Release setup is restricted to GitHub-hosted Linux runners.' >&2
  exit 1
}
[[ $# == 1 && ( $1 == test || $1 == build ) ]] || { echo 'Usage: prepare-release-env.sh test|build' >&2; exit 1; }
stage=$1
# Temporary main exception is test-only; build still requires the release tag.
[[ $GITHUB_EVENT_NAME == push && ( $GITHUB_REF == "refs/tags/v$(node -p 'require("./package.json").version')" || ( $stage == test && $GITHUB_REF == refs/heads/main ) ) ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
packages=(xvfb xauth xdotool dbus-x11 libgtk-3-0t64 libnss3 libasound2t64 libgbm1)
if [[ $stage == build ]]; then packages+=(flatpak flatpak-builder desktop-file-utils appstream); fi
sudo -n apt-get update
sudo -n apt-get install -y --no-install-recommends "${packages[@]}"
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

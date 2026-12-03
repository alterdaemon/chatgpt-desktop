#!/usr/bin/env bash
# The same prepared dependencies serve the two isolated tag-job checkouts.
set -euo pipefail
. /etc/os-release
[[ $ID == debian && $(node --version) == v24.* ]]
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == "refs/tags/v$(node -p 'require("./package.json").version')" ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
for tool in xvfb-run flatpak flatpak-builder xdotool cmp; do command -v "$tool"; done
test -d "$SPECSHELL_NODE_MODULES"
test -d "$SPECSHELL_LIVE_PROFILE"
cmp -s "$SPECSHELL_NODE_MODULES/../package-lock.json" package-lock.json || {
  echo 'Prepared dependency lockfile differs from the release tag.' >&2
  exit 1
}
test ! -e node_modules
ln -s "$SPECSHELL_NODE_MODULES" node_modules
node - <<'JS'
const assert = require('node:assert/strict');
const lock = require('./package-lock.json');
for (const name of Object.keys(require('./package.json').devDependencies)) {
  assert.equal(require(name + '/package.json').version, lock.packages['node_modules/' + name].version);
}
JS

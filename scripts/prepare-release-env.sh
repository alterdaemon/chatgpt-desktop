#!/usr/bin/env bash
# The same prepared dependencies serve the two isolated tag-job checkouts.
set -euo pipefail
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == "refs/tags/v$(node -p 'require("./package.json").version')" ]]
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
test -d "$SPECSHELL_NODE_MODULES"
test -d "$SPECSHELL_LIVE_PROFILE"
bash_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
node "$bash_directory/release-preflight.cjs"
test ! -e node_modules
ln -s "$SPECSHELL_NODE_MODULES" node_modules

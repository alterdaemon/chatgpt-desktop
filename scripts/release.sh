#!/usr/bin/env bash
# One tag-triggered Actions workflow owns tests, builds and publication.
set +x
set -Eeuo pipefail
unset GH_DEBUG
[[ $# == 0 ]] || { echo 'Usage: ./scripts/release.sh' >&2; exit 1; }
[[ -z ${GH_TOKEN:-} && -z ${GITHUB_TOKEN:-} ]] || { echo 'Use keyring-backed gh authorization, not token environment variables.' >&2; exit 1; }
auth=$(gh auth status 2>&1)
[[ $auth == *'(keyring)'* ]] || { echo 'gh must use the Secret Service keyring.' >&2; exit 1; }
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$ROOT"
python3 - <<'PY'
import json, re, subprocess, time
from pathlib import Path

def run(*args):
    return subprocess.check_output(args, text=True).strip()
def git(*args):
    return run('git', *args)
def gh(*args):
    return run('gh', *args)
assert not git('status', '--porcelain', '--untracked-files=all'), 'Commit the release candidate first'
repo = json.loads(gh('repo', 'view', '--json', 'nameWithOwner'))['nameWithOwner']
assert re.fullmatch(r'[\w.-]+/[\w.-]+', repo)
assert git('remote', 'get-url', 'origin').removesuffix('.git') in ('https://github.com/' + repo, 'git@github.com:' + repo), 'origin differs from the selected repository'
version = json.loads(Path('package.json').read_text())['version']
assert re.fullmatch(r'\d+\.\d+\.\d+', version)
tag, sha = 'v' + version, git('rev-parse', 'HEAD')
assert not git('ls-remote', 'origin', 'refs/tags/' + tag), 'Release tag already exists; never move it or retry implicitly'
local = git('tag', '--list', tag)
if local:
    assert git('rev-parse', tag + '^{}') == sha, 'Existing local tag differs'
runners = json.loads(gh('api', f'repos/{repo}/actions/runners'))['runners']
assert sum(r['status'] == 'online' and not r['busy'] and any(label['name'] == 'specshell-release' for label in r['labels']) for r in runners) >= 2, 'Prepare the two guarded one-job runners before pushing the tag'
branch = git('branch', '--show-current')
assert branch == json.loads(gh('repo', 'view', repo, '--json', 'defaultBranchRef'))['defaultBranchRef']['name']
git('push', 'origin', branch)
if not local:
    git('tag', tag, sha)
git('push', 'origin', 'refs/tags/' + tag)
run_id = None
for _ in range(30):
    runs = json.loads(gh('run', 'list', '--repo', repo, '--workflow', 'release.yml', '--commit', sha,
                         '--branch', tag, '--event', 'push', '--json', 'databaseId'))
    assert len(runs) <= 1, 'Expected exactly one tag workflow; inspect before proceeding'
    if runs:
        run_id = str(runs[0]['databaseId'])
        break
    time.sleep(2)
assert run_id, 'Tag workflow not visible; inspect the push, never dispatch a main-branch substitute'
try:
    subprocess.run(['gh', 'run', 'watch', run_id, '--repo', repo, '--exit-status', '--interval', '10'], check=True)
except subprocess.CalledProcessError:
    subprocess.run(['gh', 'run', 'view', run_id, '--repo', repo, '--log-failed'])
    raise SystemExit('Release failed; no automatic retry was performed')
print(gh('release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'))
PY

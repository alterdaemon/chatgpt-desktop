#!/usr/bin/env bash
# One tag-triggered Actions workflow owns tests, builds and publication.
set +x
set -Eeuo pipefail
unset GH_DEBUG
[[ $# == 0 || ( $# == 1 && $1 == --recover ) ]] || { echo 'Usage: ./scripts/release.sh [--recover]' >&2; exit 1; }
[[ -z ${GH_TOKEN:-} && -z ${GITHUB_TOKEN:-} ]] || { echo 'Use keyring-backed gh authorization, not token environment variables.' >&2; exit 1; }
auth=$(gh auth status 2>&1)
[[ $auth == *'(keyring)'* ]] || { echo 'gh must use the Secret Service keyring.' >&2; exit 1; }
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$ROOT"
python3 - "$@" <<'PY'
import json, re, subprocess, sys, time
from pathlib import Path

def run(*args):
    return subprocess.check_output(args, text=True).strip()
def git(*args):
    return run('git', *args)
def gh(*args):
    return run('gh', *args)
def remote_tag():
    refs = dict(line.split()[::-1] for line in git('ls-remote', 'origin', ref, ref + '^{}').splitlines())
    return (refs[ref], refs.get(ref + '^{}', refs[ref])) if ref in refs else None
def unpublished(allow_draft=False):
    pages = json.loads(gh('api', '--paginate', '--slurp', f'repos/{repo}/releases?per_page=100'))
    releases = [release for page in pages for release in page if release['tag_name'] == tag]
    assert not any(not release['draft'] or release.get('published_at') or release.get('immutable') for release in releases), \
        'This version has been published as stable or prerelease; it cannot be recreated or recovered'
    assert allow_draft or not releases, 'An existing draft requires explicit inspection and resolution before retargeting; no draft was changed'
def recovery_runs():
    pages = json.loads(gh('api', '--paginate', '--slurp',
                         f'repos/{repo}/actions/workflows/release.yml/runs?branch={tag}&event=push&per_page=100'))
    runs = [item for page in pages for item in page['workflow_runs']]
    assert all(item['head_branch'] == tag and item['event'] == 'push' for item in runs), 'Unexpected workflow identity; inspect before recovery'
    active = [str(item['id']) for item in runs if item['status'] != 'completed']
    assert not active, 'Wait for or explicitly stop active release run(s) before recovery: ' + ', '.join(active)
    return runs
def observe_new_run(previous_ids=()):
    for _ in range(30):
        runs = json.loads(gh('run', 'list', '--repo', repo, '--workflow', 'release.yml', '--commit', sha,
                            '--branch', tag, '--event', 'push', '--json', 'databaseId,headSha,headBranch,event'))
        assert all((item['headSha'], item['headBranch'], item['event']) == (sha, tag, 'push') for item in runs), \
            'Tag workflow does not match the candidate'
        runs = [item for item in runs if str(item['databaseId']) not in previous_ids]
        assert len(runs) <= 1, 'Expected exactly one new tag workflow; inspect before proceeding'
        if runs:
            return str(runs[0]['databaseId'])
        time.sleep(2)
    raise AssertionError('Tag workflow not visible; inspect the push, never dispatch a main-branch substitute')

assert not git('status', '--porcelain', '--untracked-files=all'), 'Commit the release candidate first'
repo = json.loads(gh('repo', 'view', '--json', 'nameWithOwner'))['nameWithOwner']
assert re.fullmatch(r'[\w.-]+/[\w.-]+', repo)
assert git('remote', 'get-url', 'origin').removesuffix('.git') in ('https://github.com/' + repo, 'git@github.com:' + repo), 'origin differs from the selected repository'
version = json.loads(Path('package.json').read_text())['version']
assert re.fullmatch(r'\d+\.\d+\.\d+', version)
tag, sha = 'v' + version, git('rev-parse', 'HEAD')
ref = 'refs/tags/' + tag
recover = sys.argv[1:] == ['--recover']
remote = remote_tag()
assert recover or not remote, 'Release tag already exists; inspect the failure and explicitly use --recover for an unpublished version'
assert not recover or remote, 'Recovery requires an existing remote release tag; use normal release for a new tag'
local = git('tag', '--list', tag)
local_object = git('rev-parse', ref) if local else None
if local and recover:
    assert local_object == remote[0] or git('rev-parse', ref + '^{}') == sha, 'Existing local tag conflicts with the remote tag and corrected candidate; inspect it without overwriting'
elif local:
    assert git('rev-parse', ref + '^{}') == sha, 'Existing local tag differs'
branch = git('branch', '--show-current')
assert branch == json.loads(gh('repo', 'view', repo, '--json', 'defaultBranchRef'))['defaultBranchRef']['name']
if recover:
    runs = recovery_runs()
    unpublished(allow_draft=remote[1] == sha)
    if remote[1] == sha:
        matches = [item for item in runs if item['head_sha'] == sha]
        assert matches, 'Recovery needs an existing workflow for this tag/SHA; inspect its runs'
        previous = max(matches, key=lambda item: (item['created_at'], item['id']))
        assert previous['conclusion'] in ('failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required'), \
            'The existing workflow has no failed attempt to recover; inspect it without rerunning successful jobs'
        assert remote_tag() == remote, 'Remote tag changed during recovery; inspect before trying again'
        run_id = str(previous['id'])
        print(f'Recovering {tag} at unchanged commit {sha}: failed jobs in run {run_id} only', flush=True)
        gh('run', 'rerun', run_id, '--repo', repo, '--failed')
        for _ in range(30):
            current = json.loads(gh('api', f'repos/{repo}/actions/runs/{run_id}'))
            assert (current['head_sha'], current['head_branch'], current['event']) == (sha, tag, 'push'), 'Rerun identity changed; inspect it'
            if current['run_attempt'] > previous['run_attempt']:
                assert current['run_attempt'] == previous['run_attempt'] + 1, 'Another rerun appeared; inspect before proceeding'
                break
            time.sleep(2)
        else:
            raise AssertionError('Authorized rerun is not visible yet; inspect the run, do not retry blindly')
    else:
        assert remote_tag() == remote, 'Remote tag changed during recovery; inspect before trying again'
        print(f'Recovering {tag}: old remote tag object {remote[0]}; corrected commit {sha}', flush=True)
        git('push', '--no-follow-tags', '--atomic', '--force-with-lease=' + ref + ':' + remote[0],
            'origin', sha + ':refs/heads/' + branch, sha + ':' + ref)
        # Compare-and-swap only an owned old local tag; never overwrite a concurrent local change.
        if local_object == remote[0]:
            git('update-ref', ref, sha, local_object)
        run_id = observe_new_run({str(item['id']) for item in runs})
else:
    unpublished()
    git('push', '--no-follow-tags', 'origin', branch)
    if not local:
        git('tag', tag, sha)
    git('push', '--no-follow-tags', 'origin', ref)
    run_id = observe_new_run()
try:
    subprocess.run(['gh', 'run', 'watch', run_id, '--repo', repo, '--exit-status', '--interval', '10'], check=True)
except subprocess.CalledProcessError:
    subprocess.run(['gh', 'run', 'view', run_id, '--repo', repo, '--log-failed'])
    raise SystemExit('Release failed; no automatic retry was performed')
print(gh('release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'))
PY

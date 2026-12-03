#!/usr/bin/env bash
# Publication only. Required local acceptance/build/package checks happen once, before this command.
set +x
set -Eeuo pipefail
unset GH_DEBUG
[[ $# == 0 ]] || { echo 'Usage: BUILD_EXEC="<prepared-container command ending in bash -c>" ./scripts/release.sh' >&2; exit 1; }
[[ -z ${GH_TOKEN:-} && -z ${GITHUB_TOKEN:-} ]] || { echo 'Use keyring-backed gh authorization, not token environment variables.' >&2; exit 1; }
auth=$(gh auth status 2>&1)
[[ $auth == *'(keyring)'* ]] || { echo 'gh must use the Secret Service keyring.' >&2; exit 1; }
read -r -a executor <<< "${BUILD_EXEC:-bash -c}"
[[ ${executor[-2]##*/} == bash && ${executor[-1]} == -c ]] || { echo 'BUILD_EXEC must end in bash -c.' >&2; exit 1; }
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
python3 - "$ROOT" "${executor[@]}" <<'PY'
import datetime, json, os, re, subprocess, sys, time
from pathlib import Path

root, executor = Path(sys.argv[1]), sys.argv[2:]
os.chdir(root)
def run(*args, input=None):
    return subprocess.check_output(args, input=input, text=True).strip()
def git(*args):
    return run('git', *args)
def gh(*args, input=None):
    return run('gh', *args, input=input)
assert not git('status', '--porcelain', '--untracked-files=all'), 'Commit the release candidate first'
repo = json.loads(gh('repo', 'view', '--json', 'nameWithOwner'))['nameWithOwner']
assert re.fullmatch(r'[\w.-]+/[\w.-]+', repo)
branch = git('branch', '--show-current')
assert branch == json.loads(gh('repo', 'view', repo, '--json', 'defaultBranchRef'))['defaultBranchRef']['name'], 'Release from the default branch'
assert git('remote', 'get-url', 'origin').removesuffix('.git') in ('https://github.com/' + repo, 'git@github.com:' + repo), 'origin differs from the selected repository'
pkg = json.loads(Path('package.json').read_text())
assert re.fullmatch(r'\d+\.\d+\.\d+', pkg['version'])
tag, head = 'v' + pkg['version'], git('rev-parse', 'HEAD')
remote = git('ls-remote', 'origin', 'refs/tags/' + tag)
local = git('tag', '--list', tag)
local_sha = git('rev-parse', tag + '^{}') if local else None
sha = local_sha or head
if remote:
    sha = json.loads(gh('api', f'repos/{repo}/commits/{tag}'))['sha']
if local:
    assert local_sha == sha, 'Local and remote release tags differ; refusing to move either'
if remote or local:
    # Recover an unpublished immutable tag only when its app/build inputs are unchanged.
    inputs = list(dict.fromkeys(pkg['build']['files'] + ['package.json', 'package-lock.json', 'build', 'packaging/appimage', 'packaging/flatpak/release']))
    git('diff', '--exit-code', sha, head, '--', *inputs)
releases = sum(json.loads(gh('api', '--paginate', '--slurp', f'repos/{repo}/releases')), [])
previous = sorted((r for r in releases if not r['draft'] and not r['prerelease'] and r['tag_name'] != tag),
                  key=lambda r: r['published_at'], reverse=True)[0]['tag_name']
context = dict(repository=repo, commit=sha, previousTag=previous, changelog=git('show', sha + ':CHANGELOG.md'))
# Only non-secret source context reaches the container. This helper reads/hashes existing files.
command = 'set -eu\ncd "$1"\nexec node scripts/release-metadata.cjs'
manifest_text = run(*executor, command, 'release-metadata', str(root), input=json.dumps(context))
manifest = json.loads(manifest_text)
assert (manifest['repository'], manifest['commit'], manifest['tag']) == (repo, sha, tag)
files = [str(root / 'dist' / asset['name']) for asset in manifest['assets']]
assert len(files) == 6 and all(Path(name).is_file() for name in files), 'Expected three checked packages and matching checksum files'
existing = next((r for r in releases if r['tag_name'] == tag), None)
if existing:
    assert existing['body'].strip() == manifest['notes'].strip(), 'Existing release notes differ; refusing replacement'
    assert {a['name']: (a['size'], a['digest']) for a in existing['assets']} == {a['name']: (a['size'], a['digest']) for a in manifest['assets']}, 'Existing release assets differ; refusing replacement'
git('push', 'origin', branch)
if not remote:
    if not local:
        git('tag', tag, sha)
    git('push', 'origin', 'refs/tags/' + tag)
if not existing:
    gh('release', 'create', tag, *files, '--repo', repo, '--verify-tag', '--draft', '--title', tag, '--notes-file', '-', input=manifest['notes'])
Path('dist/release-metadata.json').write_text(manifest_text + '\n')
started = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
payload = dict(tag=tag, commit=sha, manifest=manifest_text)
gh('workflow', 'run', 'release.yml', '--repo', repo, '--ref', branch, '--json', input=json.dumps(payload))
run_id = None
for _ in range(30):
    runs = json.loads(gh('run', 'list', '--repo', repo, '--workflow', 'release.yml', '--commit', head,
                         '--branch', branch, '--event', 'workflow_dispatch', '--json', 'databaseId,createdAt'))
    matching = [r for r in runs if r['createdAt'] >= started]
    assert len(matching) <= 1, 'Ambiguous publication runs; inspect before proceeding'
    if matching:
        run_id = str(matching[0]['databaseId'])
        break
    time.sleep(2)  # Observe workflow registration, never rerun publication.
assert run_id, 'Publication run not visible; the draft and uploads are preserved'
try:
    subprocess.run(['gh', 'run', 'watch', run_id, '--repo', repo, '--exit-status', '--interval', '10'], check=True)
except subprocess.CalledProcessError:
    subprocess.run(['gh', 'run', 'view', run_id, '--repo', repo, '--log-failed'])
    raise SystemExit('Publication failed; no automatic retry or asset replacement was performed')
print(gh('release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'))
PY

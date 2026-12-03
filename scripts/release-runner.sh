#!/usr/bin/env bash
# One-job, commit-guarded runners. RUNNER_EXEC supplies the prepared build environment.
set +x
set -Eeuo pipefail
unset GH_DEBUG

RUNNER_VERSION=2.338.2
RUNNER_SHA256=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
RUNNER_LABEL=specshell-trusted-linux
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
STATE_DIR="$(dirname -- "$ROOT")/internal/release-runner"

die() { printf 'release-runner: %s\n' "$*" >&2; exit 1; }
remote() { "${executor[@]}" $'set +x\n'"$1" release-runner "${@:2}"; }

write_hook() {
  local destination=$1 repository=$2 approved_ref=$3 commit=$4
  {
    printf '#!/usr/bin/env bash\nset -eu\n'
    printf 'readonly repository=%q approved_ref=%q commit=%q\n' "$repository" "$approved_ref" "$commit"
    cat <<'HOOK'
if [[ ${GITHUB_REPOSITORY-} != "$repository" || ${GITHUB_EVENT_NAME-} != push ||
      ${GITHUB_REF-} != "$approved_ref" || ${GITHUB_SHA-} != "$commit" ]]; then
  echo "Release runner rejected an unapproved repository, event, ref or commit." >&2
  exit 1
fi
HOOK
  } > "$destination"
  chmod 700 "$destination"
}

owned_rows() {
  gh api "repos/$repository/actions/runners?per_page=100" --paginate \
    --jq ".runners[] | select(.name | startswith(\"$prefix\")) | [.id, .busy, .status] | @tsv"
}

routing_value() {
  gh variable list --repo "$repository" --json name,value \
    --jq '.[] | select(.name == "SPECSHELL_TRUSTED_RUNNER") | .value'
}

down() {
  local rows attempt id busy status routing policy staging
  routing=$(routing_value) || return 1
  rows=$(owned_rows) || return 1
  staging=$(remote 'if [[ -d $1 ]]; then echo present; else echo absent; fi' "$STATE_DIR") || return 1
  if [[ $staging == absent ]]; then
    if [[ -z $routing && -z $rows ]]; then echo "No owned runner resources to remove."; return; fi
    echo "Runner resources exist without this environment's staging directory; refusing to assume ownership." >&2
    return 1
  fi
  [[ -z $routing || $routing == '["specshell-trusted-linux"]' ]] || {
    echo "Routing was changed outside this harness; refusing to overwrite it." >&2; return 1;
  }
  policy=$(gh api "repos/$repository/actions/permissions/fork-pr-contributor-approval" --jq .approval_policy) || return 1
  [[ $policy == all_external_contributors || $policy == first_time_contributors ]] || {
    echo "The approval policy changed outside this harness; refusing to overwrite it." >&2; return 1;
  }
  for ((attempt=0; attempt<30; attempt++)); do
    rows=$(owned_rows) || return 1
    if ! grep -q $'\ttrue\t' <<< "$rows"; then break; fi
    sleep 2
  done
  if grep -q $'\ttrue\t' <<< "$rows"; then
    echo "An owned runner is still busy; leave approval restrictions in place." >&2; return 1
  fi
  remote '
    set -eu
    state=$1
    [[ -d $state ]] || exit 0
    for process in /proc/[0-9]*; do
      [[ -r $process/comm ]] || continue
      read -r name < "$process/comm" || continue
      [[ $name == Runner.Listener ]] || continue
      cwd=$(readlink "$process/cwd" 2>/dev/null) || continue
      if [[ $cwd == "$state"/runner-* ]]; then kill -TERM "${process##*/}" 2>/dev/null || true; fi
    done
    for ((attempt=0; attempt<50; attempt++)); do
      alive=false
      for process in /proc/[0-9]*; do
        [[ -r $process/comm ]] || continue
        read -r name < "$process/comm" || continue
        [[ $name == Runner.Listener ]] || continue
        cwd=$(readlink "$process/cwd" 2>/dev/null) || continue
        if [[ $cwd == "$state"/runner-* ]]; then alive=true; fi
      done
      if ! $alive; then exit 0; fi
      sleep 0.2
    done
    echo "An owned listener did not stop; preserving its directory." >&2
    exit 1
  ' "$STATE_DIR" || return 1
  while IFS=$'\t' read -r id busy status; do
    [[ -n $id ]] || continue
    gh api -X DELETE "repos/$repository/actions/runners/$id" >/dev/null || return 1
  done <<< "$rows"
  if [[ -n $routing ]]; then gh variable delete SPECSHELL_TRUSTED_RUNNER --repo "$repository" || return 1; fi
  gh api -X PUT "repos/$repository/actions/permissions/fork-pr-contributor-approval" \
    -f approval_policy=first_time_contributors >/dev/null || return 1
  remote '
    set -eu
    state=$1
    [[ -d $state ]] || exit 0
    shopt -s nullglob dotglob
    for entry in "$state"/*; do
      name=${entry##*/}
      [[ $name == actions-runner.tar.gz || $name =~ ^runner-[0-9]+$ ]] || {
        echo "Unexpected files in runner staging; refusing cleanup." >&2; exit 1;
      }
    done
    rm -r -- "$state"
  ' "$STATE_DIR" || return 1
  rows=$(owned_rows) || return 1
  routing=$(routing_value) || return 1
  [[ -z $rows && -z $routing ]] || die 'Runner teardown is incomplete.'
  [[ $(gh api "repos/$repository/actions/permissions/fork-pr-contributor-approval" --jq .approval_policy) == first_time_contributors ]] || die 'Approval policy was not restored.'
  echo "Release runners removed; routing cleared and normal approval policy restored."
}

up() {
  local digest policy routing token index online attempt setup
  digest=$(gh api "repos/actions/runner/releases/tags/v$RUNNER_VERSION" \
    --jq ".assets[] | select(.name == \"actions-runner-linux-x64-$RUNNER_VERSION.tar.gz\") | .digest")
  [[ $digest == "sha256:$RUNNER_SHA256" ]] || die "GitHub's published runner digest does not match the pin."
  [[ -z $(owned_rows) ]] || die "Owned runners already exist; run down before provisioning again."
  routing=$(routing_value)
  [[ -z $routing ]] || die "SPECSHELL_TRUSTED_RUNNER already exists; refusing to overwrite it."
  policy=$(gh api "repos/$repository/actions/permissions/fork-pr-contributor-approval" --jq .approval_policy)
  [[ $policy == first_time_contributors ]] || die "The approval policy is not the expected normal policy."
  remote '
    set -eu
    state=$1
    [[ ! -e $state ]] || { echo "Runner staging already exists; refusing to overwrite it." >&2; exit 1; }
    . /etc/os-release
    [[ $ID == debian && $(uname -m) == x86_64 && $(node --version) == v24.* ]] || {
      echo "Expected the prepared Debian x86_64 / Node 24 build environment." >&2; exit 1;
    }
    npm --version >/dev/null
    for tool in curl tar sha256sum xvfb-run; do command -v "$tool" >/dev/null; done
    mkdir -p "$(dirname "$state")"
  ' "$STATE_DIR"
  # Only install destructive rollback after this operation owns a new directory.
  remote 'set -eu; mkdir -m 700 -- "$1"' "$STATE_DIR"
  trap 'trap - ERR INT TERM HUP; echo "Provisioning interrupted; removing owned resources." >&2; down || echo "Cleanup is incomplete; rerun down." >&2; exit 1' ERR INT TERM HUP
  gh api -X PUT "repos/$repository/actions/permissions/fork-pr-contributor-approval" \
    -f approval_policy=all_external_contributors >/dev/null
  remote '
    set -eu
    state=$1 version=$2 digest=$3
    curl --fail --location --silent --show-error \
      "https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-x64-$version.tar.gz" \
      --output "$state/actions-runner.tar.gz"
    printf "%s  %s\n" "$digest" "$state/actions-runner.tar.gz" | sha256sum --check --status
  ' "$STATE_DIR" "$RUNNER_VERSION" "$RUNNER_SHA256"
  setup="$(declare -f write_hook)"$'\n'$(cat <<'SETUP'
set -eu
state=$1 repository=$2 ref=$3 sha=$4 index=$5 name=$6 label=$7
read -r token
directory="$state/runner-$index"
mkdir -m 700 "$directory"
tar --extract --gzip --file "$state/actions-runner.tar.gz" --directory "$directory" --no-same-owner
write_hook "$directory/job-started.sh" "$repository" "$ref" "$sha"
cd "$directory"
if ! ./config.sh --unattended --ephemeral --disableupdate --url "https://github.com/$repository" \
  --token "$token" --name "$name" --labels "$label" --work _work >/dev/null 2>&1; then
  unset token
  echo "Runner registration failed; no token was recorded by the harness." >&2
  exit 1
fi
unset token
SETUP
)
  for ((index=1; index<=jobs; index++)); do
    token=$(gh api -X POST "repos/$repository/actions/runners/registration-token" --jq .token)
    printf '%s\n' "$token" | remote "$setup" "$STATE_DIR" "$repository" "$approved_ref" "$commit" \
      "$index" "$prefix${commit:0:12}-$index" "$RUNNER_LABEL"
    unset token
  done
  gh variable set SPECSHELL_TRUSTED_RUNNER --repo "$repository" --body '["specshell-trusted-linux"]'
  remote '
    set -eu
    state=$1 jobs=$2
    for ((index=1; index<=jobs; index++)); do
      directory="$state/runner-$index"
      mkdir -m 700 "$directory/npm-cache" "$directory/tool-cache" "$directory/tmp"
      nohup bash -c '\''
        set -eu
        directory=$1 state=$2
        cd "$directory"
        exec 9< "$directory/tmp"
        export TMPDIR="/proc/$$/fd/9"
        export NPM_CONFIG_CACHE="$directory/npm-cache"
        export RUNNER_TOOL_CACHE="$directory/tool-cache"
        export AGENT_TOOLSDIRECTORY="$directory/tool-cache"
        export ACTIONS_RUNNER_HOOK_JOB_STARTED="$directory/job-started.sh"
        export PLAYWRIGHT_NO_COPY_PROMPT=1
        status=0
        ./run.sh || status=$?
        exit "$status"
      '\'' release-runner "$directory" "$state" >"$directory/listener.log" 2>&1 </dev/null &
    done
  ' "$STATE_DIR" "$jobs"
  for ((attempt=0; attempt<45; attempt++)); do
    online=$(owned_rows | awk '$3 == "online" { count++ } END { print count+0 }')
    if [[ $online -eq $jobs ]]; then
      trap - ERR INT TERM HUP
      printf '%s guarded one-job runner(s) online. Run down after the approved jobs finish.\n' "$jobs"
      return
    fi
    sleep 2
  done
  echo "Listeners did not become ready; removing the guarded resources." >&2
  return 1
}

release() (
  set -Eeuo pipefail
  cd "$ROOT"
  [[ -z $(git status --porcelain --untracked-files=all) ]] || die 'Commit the release candidate first.'
  local branch version tag remote_url remote_refs run_id= status
  local dispatch=none lookup_failed=false run_completed=false
  branch=$(git branch --show-current)
  [[ -n $branch && $branch == "$(gh repo view "$repository" --json defaultBranchRef --jq .defaultBranchRef.name)" ]] || die 'Release from the repository default branch.'
  remote_url=$(git remote get-url origin)
  [[ ${remote_url%.git} == "https://github.com/$repository" || ${remote_url%.git} == "git@github.com:$repository" ]] || die 'origin does not match the selected repository.'
  version=$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'Expected a stable semantic version.'
  commit=$(git rev-parse HEAD)
  tag="v$version" approved_ref="refs/tags/v$version"
  remote_refs=$(git ls-remote origin "$approved_ref")
  [[ -z $remote_refs ]] || die 'Release tag already exists remotely; never retarget it.'
  if git show-ref --verify --quiet "$approved_ref"; then
    [[ $(git rev-parse "$approved_ref^{commit}") == "$commit" ]] || die 'Local release tag points elsewhere.'
  fi
  up
  find_release_run() {
    local attempt candidate head
    for ((attempt=0; attempt<30; attempt++)); do
      if ! candidate=$(gh run list --repo "$repository" --workflow release.yml --commit "$commit" --branch "$tag" --event push --json databaseId \
        --jq 'if length == 1 then .[0].databaseId elif length == 0 then empty else error("Ambiguous release workflow runs") end'); then
        lookup_failed=true; return 1
      fi
      if [[ -n $candidate ]]; then
        if [[ ! $candidate =~ ^[0-9]+$ ]] ||
          ! head=$(gh run view "$candidate" --repo "$repository" --json headSha --jq .headSha) || [[ $head != "$commit" ]]; then
          lookup_failed=true; return 1
        fi
        run_id=$candidate
        return 0
      fi
      sleep 2
    done
    lookup_failed=true
    return 1
  }
  preserve_release() {
    printf '%s; preserving runners, routing and approval restrictions.\n' "$1" >&2
    printf 'Inspect git ls-remote origin %q and gh run list --repo %q --workflow release.yml --commit %q --branch %q --event push.\n' "$approved_ref" "$repository" "$commit" "$tag" >&2
    printf 'Confirm dispatch and cancel/wait for the exact run before running release-runner.sh down --repo %q. Do not push or rerun automatically.\n' "$repository" >&2
  }
  cleanup_release() {
    status=$?
    trap - EXIT INT TERM HUP
    local run_status remote_commit
    if [[ $dispatch != none && $run_completed != true ]]; then
      if [[ $dispatch != accepted ]]; then
        if ! remote_refs=$(git ls-remote origin "$approved_ref" "$approved_ref^{}"); then
          preserve_release 'Cannot establish whether the tag push was accepted'; exit 1
        fi
        if ! remote_commit=$(awk -v ref="$approved_ref" '$2 == ref { direct=$1 } $2 == ref "^{}" { peeled=$1 } END { print peeled ? peeled : direct }' <<< "$remote_refs"); then
          preserve_release 'Cannot resolve the remote tag commit'; exit 1
        fi
        if [[ $remote_commit == "$commit" ]]; then
          dispatch=accepted
        elif [[ -z $remote_refs && $dispatch == failed ]]; then
          dispatch=unaccepted
        else
          preserve_release 'Tag dispatch is uncertain or the remote tag does not match'; exit 1
        fi
      fi
      if [[ $dispatch == accepted ]]; then
        if [[ -z $run_id ]] && { [[ $lookup_failed == true ]] || ! find_release_run; }; then
          preserve_release 'Cannot resolve exactly one approved Release run'; exit 1
        fi
        if ! run_status=$(gh run view "$run_id" --repo "$repository" --json status --jq .status); then
          preserve_release 'Cannot read the approved Release run status'; exit 1
        fi
        case $run_status in
          completed) ;;
          queued|in_progress|requested|waiting|pending)
            if gh run cancel "$run_id" --repo "$repository"; then
              gh run watch "$run_id" --repo "$repository" --interval 10 >/dev/null || true
            fi
            # Cancellation can lose a race with completion; only a terminal read permits teardown.
            if ! run_status=$(gh run view "$run_id" --repo "$repository" --json status --jq .status) || [[ $run_status != completed ]]; then
              preserve_release 'The approved Release run is not confirmed complete'; exit 1
            fi;;
          *) preserve_release 'The approved Release run returned an unknown status'; exit 1;;
        esac
      fi
    fi
    down || status=1
    exit "$status"
  }
  trap cleanup_release EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  git push origin "$branch"
  if ! git show-ref --verify --quiet "$approved_ref"; then git tag "$tag" "$commit"; fi
  dispatch=pending
  if git push origin "$approved_ref"; then
    dispatch=accepted
  else
    status=$?; dispatch=failed; exit "$status"
  fi
  # Observe workflow registration; never rerun a failed workflow automatically.
  find_release_run || die 'Release workflow could not be resolved safely; inspect the tag event.'
  if ! gh run watch "$run_id" --repo "$repository" --exit-status --interval 10; then
    gh run view "$run_id" --repo "$repository" --log-failed >&2 || true
    exit 1
  fi
  run_completed=true
  gh release view "$tag" --repo "$repository" --json url --jq .url
)

main() {
  local action=${1:-} ref= repository= commit= jobs=1 flag auth
  [[ $action == up || $action == down || $action == release ]] || die 'Usage: release-runner.sh release [--repo owner/name] | up --repo owner/name --ref tag --sha commit [--jobs 1] | down [--repo owner/name]'
  shift
  [[ -n ${RUNNER_EXEC:-} ]] || die 'RUNNER_EXEC is required: an argument prefix ending in bash -c for the prepared build environment.'
  read -r -a executor <<< "$RUNNER_EXEC"
  ((${#executor[@]} >= 2)) || die 'RUNNER_EXEC must end in bash -c.'
  [[ ${executor[-2]##*/} == bash && ${executor[-1]} == -c ]] || die 'RUNNER_EXEC must end in bash -c.'
  while (($#)); do
    flag=$1; shift
    (($#)) || die "Missing value for $flag."
    [[ $action != release || ( $flag != --ref && $flag != --sha ) ]] || die 'release derives its ref and SHA; omit --ref and --sha.'
    case $flag in
      --repo) repository=$1;; --ref) ref=$1;; --sha) commit=${1,,};; --jobs) jobs=$1;;
      *) die "Unknown option: $flag";;
    esac
    shift
  done
  [[ -z ${GH_TOKEN:-} && -z ${GITHUB_TOKEN:-} ]] || die 'Use keyring-backed gh authorization, not token environment variables.'
  auth=$(gh auth status 2>&1) || die 'gh authorization is unavailable.'
  [[ $auth == *'(keyring)'* ]] || die 'gh must use the Secret Service keyring.'
  repository=${repository:-$(cd "$ROOT" && gh repo view --json nameWithOwner --jq .nameWithOwner)}
  [[ $repository =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die 'Invalid repository.'
  local prefix="specshell-release-${repository//\//-}-" approved_ref=
  if [[ $action == down ]]; then down; return; fi
  if [[ $action == release ]]; then release; return; fi
  [[ $commit =~ ^[0-9a-f]{40}$ && $jobs =~ ^([1-9]|1[0-9]|20)$ && -n $ref ]] || die 'up requires a full commit SHA, ref and 1-20 jobs.'
  case $ref in
    refs/heads/*|refs/tags/*) approved_ref=$ref;;
    v[0-9]*.[0-9]*.[0-9]*) approved_ref="refs/tags/$ref";;
    *) die 'Only explicit release-tag refs are supported.';;
  esac
  [[ $approved_ref == refs/tags/v* ]] || die 'Only release-tag pushes need a guarded runner.'
  [[ $approved_ref != *$'\n'* && $approved_ref != *$'\r'* ]] || die 'Invalid ref.'
  up
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi

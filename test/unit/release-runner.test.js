const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const internal = path.resolve(root, "../internal");
const harness = path.join(root, "scripts/release-runner.sh");
const sha = "a".repeat(40);
const ref = "refs/tags/v7.8.9";
const runnerQuery = '.runners[] | select(.name | startswith("specshell-release-owner-repo-")) | [.id, .busy, .status] | @tsv';
const releaseLookup = ["gh", "run", "list", "--repo", "owner/repo", "--workflow", "release.yml", "--commit", sha,
  "--branch", "v7.8.9", "--event", "push", "--json", "databaseId", "--jq",
  'if length == 1 then .[0].databaseId elif length == 0 then empty else error("Ambiguous release workflow runs") end'];

function shell(t, body, environment = {}) {
  fs.mkdirSync(internal, { recursive: true });
  const directory = fs.mkdtempSync(path.join(internal, "release-runner-unit-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ version: "7.8.9" }));
  const script = path.join(directory, "test.sh");
  fs.writeFileSync(script, String.raw`
source "$HARNESS"
ROOT=$CASE_ROOT
STATE_DIR="$CASE_ROOT/state"
record() { printf '%s\t' "$@" >> "$CASE_ROOT/calls"; printf '\n' >> "$CASE_ROOT/calls"; }
unexpected() { printf 'Unexpected mocked command: %s\n' "$*" >&2; return 98; }
fixture_gh() { unexpected gh "$@"; }
fixture_git() { unexpected git "$@"; }
gh() {
  record gh "$@"
  case "$1 $2" in
    'auth status') printf '(keyring)\n';;
    'repo view')
      if [[ $* == *defaultBranchRef* ]]; then echo main; else echo owner/repo; fi;;
    *) fixture_gh "$@";;
  esac
}
git() { record git "$@"; fixture_git "$@"; }
remote() { record remote unexpected; unexpected remote; }
sleep() { record sleep "$@"; }
${body}
`);
  const result = spawnSync("bash", ["--noprofile", "--norc", script], { cwd: root, encoding: "utf8", timeout: 10000,
    env: { ...process.env, GH_TOKEN: "", GITHUB_TOKEN: "", BASH_ENV: "", RUNNER_EXEC: "bash -c",
      HARNESS: harness, CASE_ROOT: directory, SHA: sha, DIRTY: "0", EXISTING_TAG: "0", WATCH_STATUS: "0",
      RELEASE_CASE: "normal", RUN_STATUS: "completed", ...environment } });
  assert.ifError(result.error);
  const calls = fs.existsSync(path.join(directory, "calls"))
    ? fs.readFileSync(path.join(directory, "calls"), "utf8").split("\n").filter(Boolean).map(line => line.split("\t").slice(0, -1)) : [];
  return { ...result, calls, directory, read: name => fs.readFileSync(path.join(directory, name), "utf8") };
}

// Only fixture data is returned: no gh/git executable or downloaded runner is invoked.
const provisioning = String.raw`
fixture_gh() {
  case "$1 $2" in
    api\ repos/actions/runner/releases/tags/*) printf 'sha256:%s\n' "$RUNNER_SHA256";;
    'api repos/owner/repo/actions/runners?per_page=100')
      if [[ -f $ROOT/rows ]]; then cat "$ROOT/rows"; fi;;
    'variable list') if [[ -f $ROOT/routing ]]; then cat "$ROOT/routing"; fi;;
    'variable set') printf '%s\n' "$7" > "$ROOT/routing";;
    'variable delete') rm -- "$ROOT/routing";;
    'api repos/owner/repo/actions/permissions/fork-pr-contributor-approval')
      if [[ -f $ROOT/policy ]]; then cat "$ROOT/policy"; else echo first_time_contributors; fi;;
    'api -X')
      case "$3 $4" in
        'PUT repos/owner/repo/actions/permissions/fork-pr-contributor-approval') printf '%s\n' "$6" | cut -d= -f2- > "$ROOT/policy";;
        'POST repos/owner/repo/actions/runners/registration-token') echo unused-fixture-value;;
        DELETE\ repos/owner/repo/actions/runners/*)
          awk -v id="$(basename "$4")" '$1 != id' "$ROOT/rows" > "$ROOT/rows.next"
          mv -- "$ROOT/rows.next" "$ROOT/rows";;
        *) unexpected gh "$@";;
      esac;;
    *) unexpected gh "$@";;
  esac
}
`;

test("the actual pre-job hook accepts only the approved repository, push, tag and SHA", t => {
  const result = shell(t, 'write_hook "$ROOT/job-started.sh" owner/repo refs/tags/v7.8.9 "$SHA"');
  assert.equal(result.status, 0, result.stderr);
  const hook = path.join(result.directory, "job-started.sh");
  assert.equal(fs.statSync(hook).mode & 0o777, 0o700);
  const approved = { GITHUB_REPOSITORY: "owner/repo", GITHUB_EVENT_NAME: "push", GITHUB_REF: ref, GITHUB_SHA: sha };
  const attempts = [{}, { GITHUB_REPOSITORY: "foreign/repo" }, { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/main" }, { GITHUB_REF: "refs/tags/v7.8.8" }, { GITHUB_SHA: "b".repeat(40) },
    ...Object.keys(approved).map(key => ({ [key]: "" }))];
  for (const [index, overrides] of attempts.entries()) {
    const run = spawnSync("bash", [hook], { encoding: "utf8", env: { ...process.env, BASH_ENV: "", ...approved, ...overrides } });
    assert.equal(run.status, index === 0 ? 0 : 1, JSON.stringify(overrides));
  }
});

test("up defaults to one ephemeral runner with private per-runner npm and Node tool caches", t => {
  const result = shell(t, provisioning + String.raw`
remote() {
  case "$1" in
    *'npm --version'*) record remote preflight;;
    *'mkdir -m 700 --'*) record remote create; mkdir -m 700 -- "$2";;
    *'curl --fail'*) record remote download;;
    *'read -r token'*)
      record remote setup "$6" "$7"
      printf '%s' "$1" > "$ROOT/setup-command"
      cat >/dev/null
      mkdir -m 700 -- "$2/runner-$6"
      cat > "$2/runner-$6/run.sh" <<'RUN'
#!/usr/bin/env bash
printf '%s\n' "$NPM_CONFIG_CACHE" "$RUNNER_TOOL_CACHE" "$AGENT_TOOLSDIRECTORY" "$TMPDIR" "$ACTIONS_RUNNER_HOOK_JOB_STARTED" > "$CASE_ROOT/cache-env"
RUN
      chmod 700 "$2/runner-$6/run.sh";;
    *'export RUNNER_TOOL_CACHE='*)
      record remote listeners "$3"
      command=$1; shift
      bash -c "$command"$'\nwait' release-runner "$@"
      printf '42\tfalse\tonline\n' > "$ROOT/rows";;
    *) unexpected remote;;
  esac
}
main up --repo owner/repo --ref refs/tags/v7.8.9 --sha "$SHA"
`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.filter(call => call[0] === "remote" && call[1] === "setup"),
    [["remote", "setup", "1", `specshell-release-owner-repo-${sha.slice(0, 12)}-1`]]);
  assert.deepEqual(result.calls.filter(call => call[0] === "remote" && call[1] === "listeners"), [["remote", "listeners", "1"]]);
  assert.equal(result.calls.filter(call => call.includes("repos/owner/repo/actions/runners/registration-token")).length, 1);
  assert.match(result.read("setup-command"), /\.\/config\.sh --unattended --ephemeral --disableupdate/);
  assert.ok(result.read("setup-command").includes('write_hook "$directory/job-started.sh" "$repository" "$ref" "$sha"'));
  const directory = path.join(result.directory, "state/runner-1");
  const values = result.read("cache-env").trimEnd().split("\n");
  assert.deepEqual(values.slice(0, 3), [path.join(directory, "npm-cache"), path.join(directory, "tool-cache"), path.join(directory, "tool-cache")]);
  assert.match(values[3], /^\/proc\/\d+\/fd\/9$/);
  assert.equal(values[4], path.join(directory, "job-started.sh"));
  for (const cache of ["npm-cache", "tool-cache", "tmp"]) assert.equal(fs.statSync(path.join(directory, cache)).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(path.join(result.directory, "state/tool-cache")), false);
});

test("branch refs are rejected before provisioning", t => {
  const result = shell(t, 'main up --repo owner/repo --ref refs/heads/main --sha "$SHA"');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Only release-tag pushes/);
  assert.deepEqual(result.calls, [["gh", "auth", "status"]]);
});

test("an actual remote npm preflight failure stops before state creation or registration", t => {
  const result = shell(t, provisioning + String.raw`
node() { echo v24.0.0; }
uname() { echo x86_64; }
npm() { echo 'fixture npm failure' >&2; return 37; }
export -f node uname npm
printf 'ID=debian\n' > "$ROOT/os-release"
remote() {
  record remote preflight
  [[ $1 == *'npm --version'* && $1 == *'. /etc/os-release'* ]] || { unexpected remote; return 98; }
  # Substitute only the OS-file input in this test's copy, retaining the actual preflight checks.
  command=$(printf '%s' "$1" | sed 's@\. /etc/os-release@. "$CASE_ROOT/os-release"@'); shift
  bash -c "$command" release-runner "$@"
}
main up --repo owner/repo --ref refs/tags/v7.8.9 --sha "$SHA"
`);
  assert.equal(result.status, 37, result.stderr);
  assert.match(result.stderr, /fixture npm failure/);
  assert.equal(result.calls.filter(call => call[0] === "remote").length, 1);
  assert.equal(result.calls.some(call => call.includes("POST") || call.includes("PUT")), false);
  assert.equal(fs.existsSync(path.join(result.directory, "state")), false);
});

const releasing = String.raw`
fixture_git() {
  case "$1" in
    status) if [[ $DIRTY == 1 ]]; then echo ' M main.js'; fi;;
    branch) echo main;;
    remote) echo https://github.com/owner/repo.git;;
    rev-parse) echo "$SHA";;
    ls-remote)
      if [[ -f $ROOT/tag-attempted && $RELEASE_CASE == dispatch-error ]]; then return 41; fi
      if [[ $EXISTING_TAG == 1 ]]; then printf '%s\trefs/tags/v7.8.9\n' "$SHA"
      elif [[ -f $ROOT/dispatched ]]; then cat "$ROOT/dispatched"; fi;;
    show-ref) return 1;;
    push)
      if [[ $3 == refs/tags/v7.8.9 ]]; then
        : > "$ROOT/tag-attempted"
        case $RELEASE_CASE in
          push-rejected|dispatch-error) return 17;;
          interrupt-unaccepted) kill -TERM "$BASHPID";;
          dispatch-mismatch) printf '%040d\trefs/tags/v7.8.9\n' 0 > "$ROOT/dispatched"; return 17;;
          annotated-interrupt) printf '%040d\trefs/tags/v7.8.9\n%s\trefs/tags/v7.8.9^{}\n' 0 "$SHA" > "$ROOT/dispatched";;
          *) printf '%s\trefs/tags/v7.8.9\n' "$SHA" > "$ROOT/dispatched";;
        esac
        case $RELEASE_CASE in
          interrupt|annotated-interrupt|status-error|cancel-race|cancel-error|watch-error) kill -TERM "$BASHPID";;
          push-response-error) return 17;;
        esac
      fi;;
    tag) :;;
    *) unexpected git "$@";;
  esac
}
fixture_gh() {
  case "$1 $2" in
    'run list')
      case $RELEASE_CASE in
        lookup-error) return 41;;
        missing-run) :;;
        ambiguous-run) printf '1234\n5678\n';;
        *) echo 1234;;
      esac;;
    'run view')
      case "$*" in
        *'--json headSha'*) if [[ $RELEASE_CASE == head-mismatch ]]; then printf '%040d\n' 0; else echo "$SHA"; fi;;
        *'--json status'*)
          if [[ $RELEASE_CASE == status-error ]]; then return 41
          elif [[ -f $ROOT/run-completed ]]; then echo completed
          else echo "$RUN_STATUS"; fi;;
        *'--log-failed'*) echo 'fixture workflow failed' >&2;;
        *) unexpected gh "$@";;
      esac;;
    'run cancel')
      case $RELEASE_CASE in
        cancel-error) return 41;;
        cancel-race) : > "$ROOT/run-completed"; return 9;;
        *) : > "$ROOT/cancel-requested";;
      esac;;
    'run watch')
      if [[ $* == *--exit-status* ]]; then return "$WATCH_STATUS"
      elif [[ $RELEASE_CASE == watch-error ]]; then return 41
      else : > "$ROOT/run-completed"; fi;;
    'release view') echo https://github.com/owner/repo/releases/tag/v7.8.9;;
    *) unexpected gh "$@";;
  esac
}
up() { record up "$repository" "$approved_ref" "$commit" "$jobs"; }
down() { record down; }
main release --repo owner/repo
`;

for (const watchStatus of [0, 19]) test(`release derives its candidate, watches one workflow and tears down (workflow exit ${watchStatus})`, t => {
  const result = shell(t, releasing, { WATCH_STATUS: String(watchStatus) });
  assert.equal(result.status, watchStatus === 0 ? 0 : 1, result.stderr);
  assert.deepEqual(result.calls.filter(call => call[0] === "up"), [["up", "owner/repo", ref, sha, "1"]]);
  assert.deepEqual(result.calls.filter(call => call[0] === "git" && call[1] === "tag"), [["git", "tag", "v7.8.9", sha]]);
  assert.deepEqual(result.calls.filter(call => call[0] === "git" && call[1] === "push"),
    [["git", "push", "origin", "main"], ["git", "push", "origin", ref]]);
  assert.deepEqual(result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "list"),
    [releaseLookup]);
  assert.deepEqual(result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "watch"),
    [["gh", "run", "watch", "1234", "--repo", "owner/repo", "--exit-status", "--interval", "10"]]);
  assert.equal(result.calls.some(call => call.includes("rerun") || call.includes("cancel")), false);
  assert.deepEqual(result.calls.at(-1), ["down"]);
  assert.equal(result.calls.filter(call => call[0] === "down").length, 1);
  assert.equal(result.calls.some(call => call[0] === "gh" && call[1] === "release"), watchStatus === 0);
});

for (const [mode, runStatus] of [["interrupt", "queued"], ["interrupt", "in_progress"],
  ["annotated-interrupt", "queued"], ["push-response-error", "queued"]]) test(`release resolves and cancels its ${runStatus} run before teardown (${mode})`, t => {
  const result = shell(t, releasing, { RELEASE_CASE: mode, RUN_STATUS: runStatus });
  assert.equal(result.status, mode === "push-response-error" ? 17 : 143, result.stderr);
  assert.deepEqual(result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "list"), [releaseLookup]);
  assert.deepEqual(result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "cancel"),
    [["gh", "run", "cancel", "1234", "--repo", "owner/repo"]]);
  assert.deepEqual(result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "watch"),
    [["gh", "run", "watch", "1234", "--repo", "owner/repo", "--interval", "10"]]);
  const cancel = result.calls.findIndex(call => call.includes("cancel"));
  const wait = result.calls.findIndex(call => call.includes("watch"));
  assert.ok(cancel > 0 && wait > cancel && result.calls.findIndex(call => call[0] === "down") > wait);
  assert.deepEqual(result.calls.at(-1), ["down"]);
  assert.deepEqual(result.calls.filter(call => call[0] === "git" && call[1] === "ls-remote").at(-1),
    ["git", "ls-remote", "origin", ref, `${ref}^{}`]);
  assert.equal(result.calls.filter(call => call[0] === "git" && call[1] === "push" && call[3] === ref).length, 1);
  assert.equal(result.calls.some(call => call.includes("rerun")), false);
});

for (const mode of ["lookup-error", "missing-run", "ambiguous-run", "head-mismatch", "dispatch-error", "dispatch-mismatch",
  "interrupt-unaccepted", "status-error", "cancel-error", "watch-error"]) test(`release preserves guarded resources when dispatch/run state is uncertain (${mode})`, t => {
  const result = shell(t, releasing, { RELEASE_CASE: mode, RUN_STATUS: "in_progress" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /preserving runners, routing and approval restrictions/);
  assert.match(result.stderr, /gh run list --repo owner\/repo --workflow release\.yml --commit a{40} --branch v7\.8\.9 --event push/);
  assert.match(result.stderr, /cancel\/wait for the exact run before running release-runner\.sh down --repo owner\/repo/);
  assert.equal(result.calls.some(call => call[0] === "down" || call.includes("rerun")), false);
  assert.equal(result.calls.filter(call => call[0] === "git" && call[1] === "push" && call[3] === ref).length, 1);
  const lookups = result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "list");
  assert.equal(lookups.length, mode === "missing-run" ? 30 : ["dispatch-error", "dispatch-mismatch", "interrupt-unaccepted"].includes(mode) ? 0 : 1);
  for (const lookup of lookups) assert.deepEqual(lookup, releaseLookup);
  const cancellations = result.calls.filter(call => call[0] === "gh" && call[1] === "run" && call[2] === "cancel");
  assert.equal(cancellations.length, ["cancel-error", "watch-error"].includes(mode) ? 1 : 0);
});

test("a failed tag push confirmed absent tears down without cancelling another workflow", t => {
  const result = shell(t, releasing, { RELEASE_CASE: "push-rejected" });
  assert.equal(result.status, 17, result.stderr);
  assert.deepEqual(result.calls.at(-1), ["down"]);
  assert.equal(result.calls.filter(call => call[0] === "down").length, 1);
  assert.equal(result.calls.some(call => call[0] === "gh" && call[1] === "run"), false);
  assert.equal(result.calls.filter(call => call[0] === "git" && call[1] === "push" && call[3] === ref).length, 1);
});

test("completion racing a failed cancellation permits teardown only after a terminal status read", t => {
  const result = shell(t, releasing, { RELEASE_CASE: "cancel-race", RUN_STATUS: "in_progress" });
  assert.equal(result.status, 143, result.stderr);
  assert.equal(result.calls.filter(call => call.includes("cancel")).length, 1);
  assert.equal(result.calls.filter(call => call.includes(".status")).length, 2);
  assert.equal(result.calls.some(call => call.includes("watch") || call.includes("rerun")), false);
  assert.deepEqual(result.calls.at(-1), ["down"]);
});

for (const option of ["--ref", "--sha"]) test(`release refuses an explicit ignored ${option} before provisioning`, t => {
  const result = shell(t, `main release --repo owner/repo ${option} unused`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release derives its ref and SHA/);
  assert.deepEqual(result.calls, []);
});

for (const [environment, message] of [[{ DIRTY: "1" }, /Commit the release candidate/],
  [{ EXISTING_TAG: "1" }, /Release tag already exists remotely/]]) test(`release refuses ${environment.DIRTY ? "a dirty tree" : "an existing remote tag"} without provisioning`, t => {
  const result = shell(t, releasing, environment);
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
  assert.equal(result.calls.some(call => ["up", "down", "remote"].includes(call[0])), false);
  assert.equal(result.calls.some(call => call[0] === "git" && ["push", "tag"].includes(call[1])), false);
});

for (const interrupt of [false, true]) test(`provisioning ${interrupt ? "interrupt" : "failure"} preserves a busy runner and restricted resources`, t => {
  const result = shell(t, provisioning + String.raw`
remote() {
  case "$1" in
    *'npm --version'*) :;;
    *'mkdir -m 700 --'*) mkdir -m 700 -- "$2";;
    *'curl --fail'*)
      printf '42\ttrue\tonline\n' > "$ROOT/rows"
      if [[ $INTERRUPT == 1 ]]; then kill -TERM "$BASHPID"; else return 71; fi;;
    *'echo present; else echo absent'*) echo present;;
    *) record remote forbidden-cleanup; unexpected remote;;
  esac
}
main up --repo owner/repo --ref refs/tags/v7.8.9 --sha "$SHA"
`, { INTERRUPT: interrupt ? "1" : "0" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /An owned runner is still busy/);
  assert.match(result.stderr, /Cleanup is incomplete/);
  assert.equal(result.read("rows"), "42\ttrue\tonline\n");
  assert.equal(result.read("policy"), "all_external_contributors\n");
  assert.equal(fs.existsSync(path.join(result.directory, "state")), true);
  assert.equal(result.calls.some(call => call.includes("DELETE") || call.includes("forbidden-cleanup")), false);
  for (const call of result.calls.filter(call => call.includes("repos/owner/repo/actions/runners?per_page=100"))) assert.equal(call.at(-1), runnerQuery);
});

test("down refuses to claim remote resources without this environment's staging directory", t => {
  const result = shell(t, provisioning + String.raw`
printf '42\tfalse\tonline\n' > "$ROOT/rows"
remote() {
  [[ $1 == *'echo present; else echo absent'* ]] || { unexpected remote; return 98; }
  echo absent
}
main down --repo owner/repo
`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to assume ownership/);
  assert.equal(result.read("rows"), "42\tfalse\tonline\n");
  assert.equal(result.calls.some(call => call.includes("DELETE") || call.includes("PUT") || call.includes("delete")), false);
});

test("down limits API deletion and listener cleanup to owned runners, preserving foreign resources", t => {
  const result = shell(t, provisioning + String.raw`
mkdir -m 700 "$STATE_DIR" "$STATE_DIR/runner-1" "$ROOT/foreign-runner"
echo keep > "$ROOT/foreign-runner/marker"
printf '42\tfalse\tonline\n' > "$ROOT/rows"
printf 'all_external_contributors\n' > "$ROOT/policy"
printf '["specshell-trusted-linux"]\n' > "$ROOT/routing"
remote() {
  case "$1" in
    *'echo present; else echo absent'*) echo present;;
    *'for process in /proc/'*) printf '%s' "$1" > "$ROOT/stop-command";;
    *'shopt -s nullglob dotglob'*) command=$1; shift; bash -c "$command" release-runner "$@";;
    *) unexpected remote;;
  esac
}
main down --repo owner/repo
`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.filter(call => call.includes("DELETE")), [["gh", "api", "-X", "DELETE", "repos/owner/repo/actions/runners/42"]]);
  for (const call of result.calls.filter(call => call.includes("repos/owner/repo/actions/runners?per_page=100"))) assert.equal(call.at(-1), runnerQuery);
  assert.match(result.read("stop-command"), /\[\[ \$cwd == "\$state"\/runner-\* \]\]/);
  assert.equal(result.read("foreign-runner/marker"), "keep\n");
  assert.equal(fs.existsSync(path.join(result.directory, "state")), false);
  assert.equal(fs.existsSync(path.join(result.directory, "routing")), false);
  assert.equal(result.read("policy"), "first_time_contributors\n");
});

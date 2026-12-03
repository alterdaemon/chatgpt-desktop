const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "../.."), sha = "a".repeat(40), oldSha = "b".repeat(40), oldObject = "c".repeat(40);
const tag = "v8.4.2", ref = "refs/tags/" + tag;
const failedRun = (head = sha) => ({ id: 42, head_sha: head, head_branch: tag, event: "push",
  status: "completed", conclusion: "failure", run_attempt: 2, created_at: "2026-12-02T00:00:00Z" });
const recovery = (options = {}) => ({ recover: true, remote: { object: sha, commit: sha }, runs: [failedRun()], ...options });

function workspace(t, prefix) {
  const internal = path.resolve(root, "../internal");
  fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, prefix));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  return work;
}

const mockTool = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const file=process.env.STATE,state=JSON.parse(fs.readFileSync(file,'utf8'));
const tool=path.basename(process.argv[1]),args=process.argv.slice(2);
state.calls.push({tool,args});
let result='';
const fail=code=>{fs.writeFileSync(file,JSON.stringify(state));process.exit(code);};
if(tool==='git') {
  if(args[0]==='status') result=state.dirty?' M main.js':'';
  else if(args[0]==='branch') result=state.branch||'main';
  else if(args[0]==='remote') result=state.origin||'https://github.com/owner/repo.git';
  else if(args[0]==='rev-parse') result=args[1]==='HEAD'?state.head:args[1].endsWith('^{}')?state.local.commit:state.local.object;
  else if(args[0]==='ls-remote') {
    state.lookups=(state.lookups||0)+1;
    const remote=state.lookups>1&&state.concurrentRemote?state.concurrentRemote:state.remote;
    if(remote) result=remote.object+'\\t${ref}'+(remote.object!==remote.commit?'\\n'+remote.commit+'\\t${ref}^{}':'');
  }
  else if(args[0]==='tag'&&args[1]==='--list') result=state.local?'${tag}':'';
  else if(!['push','tag','update-ref'].includes(args[0])) fail(98);
} else if(tool==='gh') {
  if(args[0]==='auth') result=state.noKeyring?'(file)':'(keyring)';
  else if(args[0]==='repo') result=JSON.stringify(args.includes('nameWithOwner')?{nameWithOwner:'owner/repo'}:{defaultBranchRef:{name:'main'}});
  else if(args[0]==='api') {
    const endpoint=args.at(-1);
    if(endpoint.includes('/releases?')) result=JSON.stringify([state.releases||[]]);
    else if(endpoint.includes('/actions/workflows/')) {
      if(state.releasesAfterRuns) state.releases=state.releasesAfterRuns;
      result=JSON.stringify([{workflow_runs:state.runs||[]}]);
    }
    else if(endpoint.includes('/actions/runs/')) {
      const previous=state.runs.find(run=>String(run.id)===endpoint.split('/').at(-1));
      result=JSON.stringify({...previous,run_attempt:previous.run_attempt+1});
    } else fail(98);
  }
  else if(args[0]==='run'&&args[1]==='list') {
    const responses=state.newRunResponses;
    const index=state.runLists||0; state.runLists=index+1;
    result=JSON.stringify(responses?responses[Math.min(index,responses.length-1)]:state.newRuns||[{databaseId:43,headSha:state.head,headBranch:'${tag}',event:'push'}]);
  }
  else if(args[0]==='run'&&args[1]==='watch') {if(state.workflowFailure) fail(19);}
  else if(args[0]==='run'&&args[1]==='rerun') {if(state.rerunFailure) fail(20);}
  else if(args[0]==='run'&&args.includes('--log-failed')) result='Known failure';
  else if(args[0]==='release'&&args[1]==='view') result='https://github.com/owner/repo/releases/tag/${tag}';
  else fail(98);
} else fail(99);
fs.writeFileSync(file,JSON.stringify(state));process.stdout.write(result);
`;

function invoke(work, source, options = {}, env = {}) {
  const state = path.join(work, "state.json");
  fs.writeFileSync(state, JSON.stringify({ head: sha, calls: [], ...options }));
  const result = spawnSync("bash", [path.join(source, "scripts/release.sh"), ...(options.recover ? ["--recover"] : [])], {
    cwd: source, encoding: "utf8", timeout: 10000,
    env: { ...process.env, PATH: path.join(work, "bin") + path.delimiter + process.env.PATH,
      GH_TOKEN: "", GITHUB_TOKEN: "", STATE: state, ...env },
  });
  assert.ifError(result.error);
  return { ...result, state: JSON.parse(fs.readFileSync(state, "utf8")) };
}

function release(t, options = {}) {
  const work = workspace(t, "release-command-");
  for (const name of ["scripts", "bin"]) fs.mkdirSync(path.join(work, name));
  fs.copyFileSync(path.join(root, "scripts/release.sh"), path.join(work, "scripts/release.sh"));
  fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ version: "8.4.2" }));
  for (const name of ["gh", "git"]) fs.writeFileSync(path.join(work, "bin", name), mockTool, { mode: 0o755 });
  return invoke(work, work, options);
}

const pushes = result => result.state.calls.filter(call => call.tool === "git" && call.args[0] === "push").map(call => call.args);
const reruns = result => result.state.calls.filter(call => call.tool === "gh" && call.args[1] === "rerun").map(call => call.args);
function noWrites(result) {
  assert.notEqual(result.status, 0);
  assert.deepEqual(pushes(result), []);
  assert.deepEqual(reruns(result), []);
  assert(!result.state.calls.some(call => call.tool === "git" &&
    (call.args[0] === "update-ref" || (call.args[0] === "tag" && call.args[1] !== "--list"))));
  assert(!result.state.calls.some(call => call.tool === "gh" && ["delete", "edit", "create", "cancel"].includes(call.args[1])));
}

for (const local of [null, { object: oldObject, commit: sha }]) test(`one tag push starts Actions without local tests/builds (${local ? "existing local tag" : "new tag"})`, t => {
  const result = release(t, { local });
  assert.equal(result.status, 0, result.stderr);
  const calls = result.state.calls;
  assert.deepEqual(pushes(result), [
    ["push", "--no-follow-tags", "origin", "main"], ["push", "--no-follow-tags", "origin", ref],
  ]);
  const lookup = calls.find(call => call.tool === "gh" && call.args[0] === "run" && call.args[1] === "list").args;
  assert.equal(lookup[lookup.indexOf("--branch") + 1], tag);
  assert.equal(lookup[lookup.indexOf("--commit") + 1], sha);
  assert.equal(lookup[lookup.indexOf("--event") + 1], "push");
  assert.equal(calls.filter(call => call.tool === "git" && call.args[0] === "tag" && call.args[1] !== "--list").length, local ? 0 : 1);
  assert(!calls.some(call => call.args.includes("workflow") || call.args.includes("rerun") || call.args.includes("--force")));
  assert(!calls.some(call => call.tool === "gh" && call.args.some(arg => arg.includes("actions/runners") || arg.includes("registration-token"))));
});

for (const remote of [{ object: sha, commit: sha }, { object: oldObject, commit: sha }]) test(`explicit unchanged-SHA recovery reruns failed jobs without moving refs (${remote.object === sha ? "lightweight" : "annotated"})`, t => {
  const result = release(t, recovery({ remote, local: remote }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(pushes(result), []);
  assert.deepEqual(reruns(result), [["run", "rerun", "42", "--repo", "owner/repo", "--failed"]]);
  assert(!result.state.calls.some(call => call.tool === "git" && call.args[0] === "update-ref"));
  assert(!result.state.calls.some(call => call.tool === "gh" && call.args[1] === "list"));
  assert(result.state.calls.some(call => call.tool === "gh" && call.args[1] === "watch" && call.args[2] === "42"));
});

test("unchanged-SHA recovery preserves an unpublished draft for independent publisher verification", t => {
  const draft = { tag_name: tag, draft: true, published_at: null, immutable: false,
    body: "existing notes", assets: [{ id: 123, name: "existing.AppImage" }] };
  const result = release(t, recovery({ releases: [draft] }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(reruns(result), [["run", "rerun", "42", "--repo", "owner/repo", "--failed"]]);
  assert.deepEqual(pushes(result), []);
  assert.deepEqual(result.state.releases, [draft]);
  assert(!result.state.calls.some(call => call.tool === "gh" &&
    ((call.args[0] === "release" && call.args[1] !== "view") || call.args.includes("--method") || call.args.includes("-X"))));
});

test("unchanged-SHA recovery selects the latest matching failed run without rerunning older successes", t => {
  const older = { ...failedRun(), id: 41, conclusion: "success", created_at: "2026-12-01T00:00:00Z" };
  const latest = { ...failedRun(), id: 44, created_at: "2026-12-03T00:00:00Z" };
  const result = release(t, recovery({ runs: [older, latest, failedRun(oldSha)] }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(reruns(result), [["run", "rerun", "44", "--repo", "owner/repo", "--failed"]]);
  assert.deepEqual(pushes(result), []);
  assert.deepEqual(result.state.calls.filter(call => call.tool === "gh" && call.args[1] === "watch").map(call => call.args[2]), ["44"]);
});

test("recovery checks publication after superseded runs become terminal and refuses a newly published version", t => {
  const result = release(t, recovery({ remote: { object: oldObject, commit: oldSha },
    runs: [{ ...failedRun(oldSha), conclusion: "success" }],
    releasesAfterRuns: [{ tag_name: tag, draft: false, prerelease: false }] }));
  noWrites(result);
  assert.match(result.stderr, /This version has been published/);
  const calls = result.state.calls;
  const runsRead = calls.findIndex(call => call.tool === "gh" && call.args.some(arg => arg.includes("/actions/workflows/")));
  const releaseRead = calls.findIndex(call => call.tool === "gh" && call.args.some(arg => arg.includes("/releases?")));
  assert(runsRead >= 0 && releaseRead > runsRead);
});

test("explicit corrected-source recovery records and atomically leases the old tag, then watches only the new SHA", t => {
  const remote = { object: oldObject, commit: oldSha };
  const result = release(t, recovery({ remote, local: remote, runs: [failedRun(oldSha)] }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`old remote tag object ${oldObject}; corrected commit ${sha}`));
  assert.deepEqual(pushes(result), [["push", "--no-follow-tags", "--atomic", `--force-with-lease=${ref}:${oldObject}`,
    "origin", sha + ":refs/heads/main", sha + ":" + ref]]);
  assert.deepEqual(reruns(result), []);
  assert(result.state.calls.some(call => call.tool === "git" && JSON.stringify(call.args) === JSON.stringify(["update-ref", ref, sha, oldObject])));
  const lookup = result.state.calls.find(call => call.tool === "gh" && call.args[1] === "list").args;
  assert.equal(lookup[lookup.indexOf("--commit") + 1], sha);
  assert(result.state.calls.some(call => call.tool === "gh" && call.args[1] === "watch" && call.args[2] === "43"));
});

test("retargeting back to an earlier candidate waits for a new run instead of watching its old exact-SHA workflow", t => {
  const earlier = { ...failedRun(), id: 41, created_at: "2026-12-01T00:00:00Z" };
  const oldObservation = { databaseId: 41, headSha: sha, headBranch: tag, event: "push" };
  const newObservation = { databaseId: 43, headSha: sha, headBranch: tag, event: "push" };
  const result = release(t, recovery({ remote: { object: oldObject, commit: oldSha },
    runs: [earlier, failedRun(oldSha)], newRunResponses: [[oldObservation], [oldObservation, newObservation]] }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(pushes(result).length, 1);
  assert.deepEqual(reruns(result), []);
  assert.equal(result.state.runLists, 2);
  assert.deepEqual(result.state.calls.filter(call => call.tool === "gh" && call.args[1] === "watch").map(call => call.args[2]), ["43"]);
});

for (const local of [null, { object: "e".repeat(40), commit: sha }]) test(`corrected-source recovery preserves a separately prepared local tag (${local ? "candidate annotation" : "absent"})`, t => {
  const result = release(t, recovery({ remote: { object: oldObject, commit: oldSha }, local, runs: [failedRun(oldSha)] }));
  assert.equal(result.status, 0, result.stderr);
  assert(!result.state.calls.some(call => call.tool === "git" && call.args[0] === "update-ref"));
});

const unsafe = [
  ["dirty worktree", { dirty: true }],
  ["wrong branch", { branch: "other" }],
  ["wrong origin", { origin: "https://github.com/other/repo.git" }],
  ["non-keyring authorization", { noKeyring: true }],
  ["existing remote tag without recovery authorization", { remote: { object: sha, commit: sha } }],
  ["conflicting local tag", { local: { object: oldObject, commit: oldSha } }],
  ["recovery without a remote tag", recovery({ remote: null })],
  ["conflicting recovery local tag", recovery({ local: { object: oldObject, commit: oldSha } })],
  ["published stable", recovery({ releases: [{ tag_name: tag, draft: false, prerelease: false }] })],
  ["published prerelease", recovery({ releases: [{ tag_name: tag, draft: false, prerelease: true }] })],
  ["previously published draft", recovery({ releases: [{ tag_name: tag, draft: true, published_at: "2026-12-01T00:00:00Z" }] })],
  ["immutable draft", recovery({ releases: [{ tag_name: tag, draft: true, immutable: true }] })],
  ["deleted tag for published stable", { releases: [{ tag_name: tag, draft: false, prerelease: false }] }],
  ["deleted tag for published prerelease", { releases: [{ tag_name: tag, draft: false, prerelease: true }] }],
  ["deleted tag with previous publication evidence", { releases: [{ tag_name: tag, draft: true, published_at: "2026-12-01T00:00:00Z" }] }],
  ["deleted tag with immutable release evidence", { releases: [{ tag_name: tag, draft: true, immutable: true }] }],
  ["new tag with unresolved draft", { releases: [{ tag_name: tag, draft: true, published_at: null }] }],
  ["source-fix conflicting draft", recovery({ remote: { object: oldObject, commit: oldSha }, runs: [failedRun(oldSha)],
    releases: [{ tag_name: tag, draft: true, published_at: null, assets: [{ name: "old.AppImage" }] }] })],
  ["active run", recovery({ runs: [{ ...failedRun(), status: "in_progress", conclusion: null }] })],
  ["active superseded run", recovery({ remote: { object: oldObject, commit: oldSha }, runs: [failedRun(oldSha),
    { ...failedRun("d".repeat(40)), id: 41, status: "queued", conclusion: null }] })],
  ["successful workflow", recovery({ runs: [{ ...failedRun(), conclusion: "success" }] })],
  ["missing exact-SHA workflow", recovery({ runs: [failedRun(oldSha)] })],
  ["latest matching workflow succeeded after an older failure", recovery({ runs: [failedRun(),
    { ...failedRun(), id: 44, conclusion: "success", created_at: "2026-12-03T00:00:00Z" }] })],
  ["unexpected workflow tag", recovery({ runs: [{ ...failedRun(), head_branch: "main" }] })],
  ["concurrent unchanged-SHA tag movement", recovery({ concurrentRemote: { object: oldObject, commit: oldSha } })],
  ["concurrent corrected-source tag movement", recovery({ remote: { object: oldObject, commit: oldSha }, runs: [failedRun(oldSha)],
    concurrentRemote: { object: "d".repeat(40), commit: oldSha } })],
];
for (const [name, options] of unsafe) test(`unsafe release input stops before any write (${name})`, t => noWrites(release(t, options)));

for (const recover of [false, true]) test(`a failed workflow preserves diagnostics without implicit retry (${recover ? "authorized rerun" : "new push"})`, t => {
  const result = release(t, { ...(recover ? recovery() : {}), workflowFailure: true });
  assert.notEqual(result.status, 0);
  assert(result.state.calls.some(call => call.args.includes("--log-failed")));
  assert.equal(reruns(result).length, recover ? 1 : 0);
  assert.equal(pushes(result).length, recover ? 0 : 2);
  assert(!result.state.calls.some(call => call.args[0] === "workflow" || call.args[1] === "cancel"));
});

test("a failed rerun request is not retried", t => {
  const result = release(t, recovery({ rerunFailure: true }));
  assert.notEqual(result.status, 0);
  assert.equal(reruns(result).length, 1);
  assert.deepEqual(pushes(result), []);
});

test("a new workflow with a mismatched SHA is not watched", t => {
  const result = release(t, { newRuns: [{ databaseId: 43, headSha: oldSha, headBranch: tag, event: "push" }] });
  assert.notEqual(result.status, 0);
  assert(!result.state.calls.some(call => call.tool === "gh" && call.args[1] === "watch"));
  assert.deepEqual(reruns(result), []);
});

function realRelease(t, { recover = false, race = false, rejectBranch = false } = {}) {
  const work = workspace(t, "release-real-git-");
  const source = path.join(work, "source"), remote = path.join(work, "remote.git"), bin = path.join(work, "bin"), hooks = path.join(work, "hooks");
  for (const directory of [source, bin, hooks, path.join(source, "scripts")]) fs.mkdirSync(directory, { recursive: true });
  const location = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" });
  assert.equal(location.status, 0, location.stderr);
  const realGit = location.stdout.trim();
  const git = (...args) => {
    const result = spawnSync(realGit, args, { cwd: source, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
  };
  git("init", "-b", "main"); git("init", "--bare", remote);
  git("--git-dir", remote, "config", "core.hooksPath", hooks);
  for (const [key, value] of [["user.name", "Fixture"], ["user.email", "fixture@example.invalid"], ["commit.gpgSign", "false"],
    ["tag.gpgSign", "false"], ["core.hooksPath", hooks], ["push.followTags", "true"]]) git("config", key, value);
  fs.copyFileSync(path.join(root, "scripts/release.sh"), path.join(source, "scripts/release.sh"));
  fs.writeFileSync(path.join(source, "package.json"), '{"version":"8.4.2"}');
  git("add", "."); git("commit", "-m", "test: create release fixture");
  git("tag", "-a", "v8.4.1", "-m", "unapproved reachable tag");
  git("remote", "add", "origin", "https://github.com/owner/repo.git");
  git("config", `url.${remote}.insteadOf`, "https://github.com/owner/repo.git");
  const previousSha = git("rev-parse", "HEAD");
  let previousObject;
  if (recover) {
    git("push", "--no-follow-tags", "origin", "main");
    git("tag", "-a", tag, "-m", "failed candidate");
    git("push", "--no-follow-tags", "origin", ref);
    previousObject = git("rev-parse", ref);
    fs.writeFileSync(path.join(source, "candidate.txt"), "corrected source\n");
    git("add", "candidate.txt"); git("commit", "-m", "fix: repair unpublished candidate");
  }
  if (rejectBranch) fs.writeFileSync(path.join(hooks, "update"), '#!/usr/bin/env bash\n[[ $1 != refs/heads/main ]]\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "git"), `#!/usr/bin/env bash
if [[ $* == "remote get-url origin" ]]; then
  printf '%s\\n' https://github.com/owner/repo.git
  exit 0
fi
if [[ $RACE == yes && $1 == push && " $* " == *' --atomic '* ]]; then
  "$REAL_GIT" --git-dir "$REMOTE" -c user.name=Concurrent -c user.email=concurrent@example.invalid -c tag.gpgSign=false tag -f -a ${tag} "$OLD_SHA" -m 'concurrent replacement' >/dev/null
fi
exec "$REAL_GIT" "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "gh"), mockTool, { mode: 0o755 });
  const head = git("rev-parse", "HEAD");
  const result = invoke(work, source, { recover, head, runs: [failedRun(previousSha)] },
    { REAL_GIT: realGit, REMOTE: remote, RACE: race ? "yes" : "no", OLD_SHA: previousSha });
  return { result, git, remote, previousSha, previousObject, head };
}

test("real Git push.followTags cannot publish another reachable annotated release tag", t => {
  const { result, git, remote, head } = realRelease(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/tags"), ref);
  assert.equal(git("--git-dir", remote, "rev-parse", "refs/heads/main"), head);
});

test("real Git recovery atomically replaces the annotated tag and branch without following unrelated tags", t => {
  const { result, git, remote, head, previousObject } = realRelease(t, { recover: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`old remote tag object ${previousObject}; corrected commit ${head}`));
  assert.equal(git("--git-dir", remote, "rev-parse", ref), head);
  assert.equal(git("--git-dir", remote, "rev-parse", "refs/heads/main"), head);
  assert.equal(git("rev-parse", ref), head);
  assert.equal(git("--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/tags"), ref);
});

test("real Git exact-old-value lease rejects a concurrent tag replacement without pushing the branch", t => {
  const { result, git, remote, previousSha, previousObject } = realRelease(t, { recover: true, race: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stale info/);
  assert.equal(git("--git-dir", remote, "rev-parse", "refs/heads/main"), previousSha);
  assert.notEqual(git("--git-dir", remote, "rev-parse", ref), previousObject);
  assert.equal(git("--git-dir", remote, "rev-parse", ref + "^{}"), previousSha);
  assert.equal(git("rev-parse", ref), previousObject);
  assert(!result.state.calls.some(call => call.tool === "gh" && ["watch", "rerun"].includes(call.args[1])));
});

test("real Git atomic push leaves the tag untouched when the server rejects the branch", t => {
  const { result, git, remote, previousSha, previousObject } = realRelease(t, { recover: true, rejectBranch: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hook declined|atomic push failure/);
  assert.equal(git("--git-dir", remote, "rev-parse", "refs/heads/main"), previousSha);
  assert.equal(git("--git-dir", remote, "rev-parse", ref), previousObject);
  assert.equal(git("rev-parse", ref), previousObject);
  assert(!result.state.calls.some(call => call.tool === "gh" && ["watch", "rerun"].includes(call.args[1])));
});

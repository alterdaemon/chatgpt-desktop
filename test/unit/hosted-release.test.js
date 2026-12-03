const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const vm = require("node:vm");
const yaml = require("js-yaml");
const root = path.resolve(__dirname, "../.."), sha = "a".repeat(40);

function prepare(t, stage, fault = "") {
  const internal = path.resolve(root, "../internal"); fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "hosted-release-unit-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const bin = path.join(work, "bin"), log = path.join(work, "calls"); fs.mkdirSync(bin);
  const mock = `#!/usr/bin/env bash
name=$(basename "$0")
printf '%s' "$name" >> "$CALLS"
printf ' <%s>' "$@" >> "$CALLS"
printf '\\n' >> "$CALLS"
case "$name" in
  cat) if [[ $FAULT == os ]]; then printf 'ID=ubuntu\\nVERSION_ID="24.04"\\n'; else printf 'ID=debian\\nVERSION_ID="13"\\n'; fi;;
  id) if [[ $FAULT == root ]]; then echo 0; else echo 1001; fi;;
  node) if [[ "+$1" == +-p ]]; then printf '%s\\n' 8.4.2; fi;;
  git) printf '%s\\n' "\${FAKE_SHA}";;
  npm) if [[ \${FAULT} == install && $1 == ci ]]; then exit 23; fi;;
  sudo) if [[ \${FAULT} == bus && $2 == dbus-daemon ]]; then exit 41; fi;;
esac
`;
  for (const name of ["sudo", "npm", "npx", "node", "git", "cat", "id"]) fs.writeFileSync(path.join(bin, name), mock, { mode: 0o755 });
  const result = spawnSync("bash", [path.join(root, "scripts/prepare-release-env.sh"), stage], { cwd: work, encoding: "utf8", timeout: 10000,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CALLS: log, FAULT: fault,
      GITHUB_ACTIONS: fault === "local" ? "false" : "true", RUNNER_ENVIRONMENT: fault === "self-hosted" ? "self-hosted" : "github-hosted",
      RUNNER_OS: "Linux", GITHUB_EVENT_NAME: "push", GITHUB_REF: fault === "main" ? "refs/heads/main" : fault === "tag" ? "refs/tags/v9.0.0" : "refs/tags/v8.4.2",
      GITHUB_SHA: sha, FAKE_SHA: fault === "commit" ? "b".repeat(40) : sha, GITHUB_WORKSPACE: work } });
  assert.ifError(result.error);
  return { ...result, calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [] };
}

for (const stage of ["test", "build"]) test(`hosted ${stage} preparation installs locked tools once and performs only its required setup`, t => {
  const result = prepare(t, stage);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.filter(call => call === "npm <ci> <--ignore-scripts>").length, 1);
  assert.equal(result.calls.filter(call => call === "npx <--no-install> <install-electron> <--no>").length, 1);
  assert(result.calls.includes(`node <scripts/release-preflight.cjs> <${stage}>`));
  assert(result.calls.includes("node <->"));
  assert.equal(result.calls.includes("npm <run> <setup:flatpak>"), stage === "build");
  const apt = result.calls.find(call => call.includes("<apt-get> <install>"));
  assert(apt.includes("<xvfb>") && apt.includes("<xauth>"));
  assert(apt.includes("<python3>") && apt.includes("<libcups2t64>"));
  assert(apt.includes("<dbus>"), "dbus-x11 alone omits the system bus configuration with --no-install-recommends");
  for (const tool of ["gh", "appstream-compose", "binutils"]) assert.equal(apt.includes(`<${tool}>`), stage === "build");
  const bus = result.calls.indexOf("sudo <-n> <dbus-daemon> <--system> <--fork>");
  assert(bus > result.calls.indexOf(apt) && bus < result.calls.indexOf("npm <ci> <--ignore-scripts>"));
  assert(result.calls.includes("sudo <-n> <mkdir> <-p> </run/dbus>"));
  assert(result.calls.includes("sudo <-n> <dbus-uuidgen> <--ensure>"));
  assert.equal(apt.includes("<flatpak>"), stage === "build");
  assert.equal(apt.includes("<librsvg2-common>"), stage === "build", "Build setup must explicitly install the SVG decoder even with --no-install-recommends");
  assert(!result.calls.some(call => /<test(?::|>)|<build(?::|>)|runner-control|registration-token/.test(call) && !call.startsWith("node <scripts/release-preflight.cjs>")));
});

for (const fault of ["local", "self-hosted", "tag", "commit", "os", "root"]) test(`hosted setup rejects ${fault} context before privileged setup or dependency installation`, t => {
  const result = prepare(t, "test", fault);
  assert.notEqual(result.status, 0);
  assert(!result.calls.some(call => /^(sudo|npm|npx) /.test(call)));
});

test("remote test/build jobs bootstrap privileged Debian 13 then keep all project commands non-root", () => {
  const { jobs } = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8"));
  for (const name of ["test", "build"]) {
    const job = jobs[name];
    assert.equal(job["runs-on"], "ubuntu-24.04");
    assert.deepEqual(job.container, { image: "debian:13", options: "--privileged --init" },
      "The privileged job container must reap orphaned Electron/Flatpak children instead of leaving zombie process groups");
    assert.equal(job.permissions.contents, "read");
    assert.equal(job.defaults.run.shell, "runuser -u ci -- bash --noprofile --norc -e -o pipefail {0}");
    const bootstrap = job.steps[0], handoff = job.steps.findIndex(step => /Hand checkout/.test(step.name));
    assert.equal(bootstrap.shell, "bash");
    assert.match(bootstrap.run, /apt-get install .*ca-certificates git tar gzip xz-utils zstd sudo util-linux passwd/);
    assert.match(bootstrap.run, /stat -c %u "\$RUNNER_TEMP"/);
    assert.match(bootstrap.run, /useradd .*--home-dir "\$HOME" --no-create-home/);
    assert.match(job.steps[handoff].run, /chown -R ci:ci "\$GITHUB_WORKSPACE" "\$HOME" "\$RUNNER_TEMP" "\$GITHUB_WORKSPACE\/\.\.\/internal"/);
    assert.equal(handoff, 3, "Checkout and setup-node must finish before ownership handoff");
    assert(job.steps[1].uses.startsWith("actions/checkout@"));
    assert(job.steps[2].uses.startsWith("actions/setup-node@"));
    for (const step of job.steps.slice(handoff + 1).filter(step => step.run)) {
      assert.equal(step.shell, undefined, "Preparation, checks, builds and metadata must retain the non-root default");
      assert.doesNotMatch(step.run, /chown -R|--no-sandbox/);
    }
  }
  assert.equal(jobs.publish.container, undefined);
  assert.equal(jobs.publish.defaults, undefined);
});

test("ordinary main pushes cannot provision either hosted test or build scope", t => {
  for (const stage of ["test", "build"]) {
    const result = prepare(t, stage, "main");
    assert.notEqual(result.status, 0);
    assert(!result.calls.some(call => /^(sudo|npm|npx) /.test(call)));
  }
});

test("dependency installation failure stops once without downloading Electron or retrying", t => {
  const result = prepare(t, "test", "install");
  assert.equal(result.status, 23);
  assert.equal(result.calls.filter(call => call.startsWith("npm <ci>")).length, 1);
  assert(!result.calls.some(call => call.startsWith("npx ") || call.includes("release-preflight.cjs")));
});

test("system bus startup failure stops before dependency downloads without retrying", t => {
  const result = prepare(t, "test", "bus");
  assert.equal(result.status, 41);
  assert.equal(result.calls.filter(call => call === "sudo <-n> <dbus-daemon> <--system> <--fork>").length, 1);
  assert(!result.calls.some(call => /^(npm|npx) /.test(call)));
});

test("the actual fixture condition collects an independent result after unit failure, never after failed setup or cancellation", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const testJob = workflow.slice(workflow.indexOf("  test:"), workflow.indexOf("  build:"));
  assert.match(testJob, /- name: Prepare hosted test environment\n        id: prepare\n        run: bash scripts\/prepare-release-env\.sh test/);
  const condition = testJob.match(/- name: Fixture smoke check\n        if: \$\{\{ (.+) \}\}/)?.[1];
  assert(condition, "Fixture smoke needs an explicit dependency-aware condition");
  for (const prepare of ["success", "failure", "skipped", "cancelled"]) {
    for (const unit of ["success", "failure", "skipped"]) {
      for (const cancelled of [false, true]) {
        const selected = vm.runInNewContext(condition, { cancelled: () => cancelled,
          steps: { prepare: { outcome: prepare }, unit: { outcome: unit } } });
        assert.equal(selected, prepare === "success" && !cancelled, JSON.stringify({ prepare, unit, cancelled }));
      }
    }
  }
  assert.doesNotMatch(testJob, /continue-on-error:/, "Neither check may hide its failure");
  assert.match(workflow, /^  build:\n    needs: test$/m);
  assert.match(workflow, /^  publish:\n    needs: build$/m);
  const upload = workflow.slice(workflow.indexOf("      - name: Upload built release outputs"), workflow.indexOf("  publish:"));
  assert.doesNotMatch(upload, /if:.*(?:always|failure|!cancelled)/, "Partial outputs must never become release artifacts");
  assert.match(upload, /if-no-files-found: error/);
});

test("hosted metadata derives its preceding stable tag from API records, not maintainer-local inputs", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const code = workflow.match(/gh api[^\n]*\| node -e '\n([\s\S]*?)^          ' \| node scripts\/release-metadata\.cjs/m)?.[1];
  assert(code, "Hosted metadata context code must be present");
  const command = workflow.slice(workflow.indexOf("      - name: Record checked package hashes"), workflow.indexOf("      - name: Upload built release outputs"));
  assert.match(command, /gh api --paginate "repos\/\$GITHUB_REPOSITORY\/releases" --jq "\.\[\] \| @json"/);
  assert.doesNotMatch(command, /--slurp/, "Debian's packaged gh must not need the newer --slurp option");
  const tag = "v" + require("../../package.json").version;
  const releases = [
    { tag_name: "v1.0.0", published_at: "2024-01-01", draft: false, prerelease: false, body: "notes\nwith a newline" },
    { tag_name: tag, published_at: "2026-01-01", draft: false, prerelease: false },
    { tag_name: "v99.0.0", published_at: "2026-01-02", draft: false, prerelease: true },
    { tag_name: "v1.1.0", published_at: "2025-01-01", draft: false, prerelease: false },
  ];
  const result = spawnSync(process.execPath, ["-e", code], { cwd: root, encoding: "utf8", input: releases.map(release => JSON.stringify(release)).join("\r\n") + "\r\n",
    env: { ...process.env, GITHUB_REPOSITORY: "example/project", GITHUB_SHA: sha, GITHUB_REF_NAME: tag, SPECSHELL_PREVIOUS_TAG: "v50.0.0" } });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout);
  assert.equal(context.previousTag, "v1.1.0"); assert.equal(context.commit, sha);
  assert.equal(context.repository, "example/project");
  assert.equal(context.changelog, fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"));
});

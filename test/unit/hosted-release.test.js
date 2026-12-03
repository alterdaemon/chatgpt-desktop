const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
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
  node) if [[ "+$1" == +-p ]]; then printf '%s\\n' 8.4.2; fi;;
  git) printf '%s\\n' "\${FAKE_SHA}";;
  npm) if [[ \${FAULT} == install && $1 == ci ]]; then exit 23; fi;;
esac
`;
  for (const name of ["sudo", "npm", "npx", "node", "git"]) fs.writeFileSync(path.join(bin, name), mock, { mode: 0o755 });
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
  assert.equal(apt.includes("<flatpak>"), stage === "build");
  assert(!result.calls.some(call => /<test(?::|>)|<build(?::|>)|runner-control|registration-token/.test(call) && !call.startsWith("node <scripts/release-preflight.cjs>")));
});

for (const fault of ["local", "self-hosted", "tag", "commit"]) test(`hosted setup rejects ${fault} context before privileged setup or dependency installation`, t => {
  const result = prepare(t, "test", fault);
  assert.notEqual(result.status, 0);
  assert(!result.calls.some(call => /^(sudo|npm|npx) /.test(call)));
});

test("the one-off main preparation accepts test scope but rejects build before provisioning", t => {
  const smoke = prepare(t, "test", "main");
  assert.equal(smoke.status, 0, smoke.stderr);
  const build = prepare(t, "build", "main");
  assert.notEqual(build.status, 0);
  assert(!build.calls.some(call => /^(sudo|npm|npx) /.test(call)));
});

test("dependency installation failure stops once without downloading Electron or retrying", t => {
  const result = prepare(t, "test", "install");
  assert.equal(result.status, 23);
  assert.equal(result.calls.filter(call => call.startsWith("npm <ci>")).length, 1);
  assert(!result.calls.some(call => call.startsWith("npx ") || call.includes("release-preflight.cjs")));
});

test("hosted metadata derives its preceding stable tag from API records, not maintainer-local inputs", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const code = workflow.match(/gh api[^\n]*\| node -e '\n([\s\S]*?)^          ' \| node scripts\/release-metadata\.cjs/m)?.[1];
  assert(code, "Hosted metadata context code must be present");
  const tag = "v" + require("../../package.json").version;
  const releases = [[
    { tag_name: "v1.0.0", published_at: "2024-01-01", draft: false, prerelease: false },
    { tag_name: tag, published_at: "2026-01-01", draft: false, prerelease: false },
    { tag_name: "v99.0.0", published_at: "2026-01-02", draft: false, prerelease: true },
  ]];
  const result = spawnSync(process.execPath, ["-e", code], { cwd: root, encoding: "utf8", input: JSON.stringify(releases),
    env: { ...process.env, GITHUB_REPOSITORY: "example/project", GITHUB_SHA: sha, GITHUB_REF_NAME: tag, SPECSHELL_PREVIOUS_TAG: "v50.0.0" } });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout);
  assert.equal(context.previousTag, "v1.0.0"); assert.equal(context.commit, sha);
  assert.equal(context.repository, "example/project");
  assert.equal(context.changelog, fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"));
});

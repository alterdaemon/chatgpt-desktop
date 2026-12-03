const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");

test("public package identity distinguishes product, author and organization", () => {
  const pkg = require("../../package.json");
  const lock = require("../../package-lock.json");
  assert.equal(pkg.name, "specshell");
  assert.equal(pkg.productName, "specShell");
  assert.equal(pkg.build.productName, pkg.productName);
  assert.equal(pkg.build.linux.executableName, "specshell");
  assert.equal(pkg.build.linux.syncDesktopName, true);
  assert.equal(pkg.description, "Unofficial desktop client for ChatGPT");
  assert.equal(pkg.homepage, "https://github.com/specArchitect/specShell");
  assert.equal(pkg.build.appId, "io.github.specarchitect.specshell");
  assert.equal(pkg.desktopName, `${pkg.build.appId}.desktop`);
  assert.equal(pkg.author.name, "alter.daemon");
  assert.equal(pkg.author.url, "https://github.com/alterdaemon");
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(pkg.build.electronFuses, {
    runAsNode: false, enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false, onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false, enableCookieEncryption: true,
  });
});

test("current application resources contain only specShell-owned names", () => {
  for (const name of [
    "README.md", "main.js", "app-logic.js", "preload.js", "package.json", "package-lock.json",
    "page-modules/sidebar-usage.js", "page-modules/vimium-navigation.js",
    "diagnostics/rendering/main.js", "diagnostics/rendering/preload.js", "diagnostics/rendering/build.js",
    "resources/examples/README.md", "resources/examples/styles/custom.css",
    "packaging/flatpak/release/io.github.specarchitect.specshell.metainfo.xml",
    "scripts/release-runner.sh", "scripts/release-metadata.cjs", ".github/workflows/release.yml",
  ]) {
    assert.doesNotMatch(read(name), /chatgpt-desktop|chatgptDesktop|CHATGPT_DESKTOP|__chatgptRenderDiagnostics|ChatGPT Desktop|CHATGPT_TRUSTED_RUNNER|chatgpt-trusted-linux|chatgpt-release-/, name);
  }
});

test("specShell identity is established before the native agent is read", () => {
  const source = read("main.js");
  const boundary = source.indexOf("function getConfigRoot()");
  assert.ok(boundary > 0);
  const events = [];
  const switches = [];
  let name = "unconfigured";
  const app = {
    setName(value) { name = value; events.push("name"); },
    commandLine: { appendSwitch(name, value) { switches.push([name, value]); } },
    get userAgentFallback() {
      assert.equal(name, "specShell");
      events.push("native-agent");
      return "runtime-native-agent";
    },
  };
  vm.runInNewContext(source.slice(0, boundary), {
    process: { env: {} },
    require(module) { return module === "electron" ? { app } : require(module.startsWith(".") ? path.resolve(root, module) : module); },
  });
  assert.deepEqual(events, ["name", "native-agent"]);
  assert.deepEqual(switches.find(([name]) => name === "class"), ["class", "io.github.specarchitect.specshell"]);
  const warm = read("test/helpers/warm-login-main.js");
  assert.ok(warm.indexOf('app.setName("specShell")') < warm.indexOf("await app.whenReady()"));
  assert.match(warm, /app\.setPath\("userData", path\.join\(dataRoot, "specshell"\)\)/);
});

test("one automatic release workflow starts only for release-tag pushes", () => {
  assert.equal(fs.existsSync(path.join(root, ".github/workflows/test.yml")), false);
  const workflow = read(".github/workflows/release.yml");
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.equal(triggers?.trimEnd(), '  push:\n    tags:\n      - "v*"');
  assert.match(workflow, /^concurrency:\n  group: release-\$\{\{ github\.ref \}\}\n  cancel-in-progress: false$/m);
});

test("release publication remains gated by the complete test suite and build", () => {
  const workflow = read(".github/workflows/release.yml");
  const testJob = workflow.match(/^  test:\n([\s\S]*?)(?=^  build:)/m)?.[1];
  assert.ok(testJob);
  assert.match(testJob, /^        run: npm test$/m);
  assert.equal(require("../../package.json").scripts.test, "npm run test:unit && npm run test:integration && npm run test:live");
  assert.match(workflow, /^  build:\n    needs: test$/m);
  assert.match(workflow, /^  publish:\n    needs: build$/m);
  assert.equal((workflow.match(/run: npm test$/gm) || []).length, 1);
  const buildJob = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  publish:"));
  assert.match(buildJob, /run: npm run test:packages/);
  assert(buildJob.indexOf("run: npm run test:packages") < buildJob.indexOf("Upload release artifacts"));
  assert.doesNotMatch(buildJob, /secrets\./);
  const publisher = workflow.slice(workflow.indexOf("  publish:"));
  assert.doesNotMatch(publisher, /actions\/checkout|run: npm|run: node|generate_release_notes/);
  assert.match(publisher, /'--verify-tag', '--draft'/);
  for (const match of workflow.matchAll(/uses: ([^\s]+)/g)) assert.match(match[1], /@[a-f0-9]{40}$/);
});

test("trusted-runner routing recognizes only release-tag pushes in the approved repository", () => {
  const expression = read(".github/workflows/release.yml").match(/runs-on: \$\{\{ fromJSON\((.*)\) \}\}/)?.[1];
  assert.ok(expression);
  const github = { event_name: "push", repository: "specArchitect/specShell", ref: "refs/tags/v8.4.2" };
  const route = (changes = {}, value = '["guarded"]') => JSON.parse(vm.runInNewContext(expression, {
    github: { ...github, ...changes }, vars: { SPECSHELL_TRUSTED_RUNNER: value },
    startsWith: (input, prefix) => input.startsWith(prefix),
  }));
  assert.deepEqual(route(), ["guarded"]);
  assert.deepEqual(route({ ref: "refs/tags/v8.4.3" }), ["guarded"]);
  for (const changes of [
    { event_name: "pull_request" }, { repository: "other/specShell" },
    { ref: "refs/heads/main" }, { ref: "refs/heads/other" },
  ]) assert.deepEqual(route(changes), ["ubuntu-latest"]);
  assert.deepEqual(route({}, ""), ["ubuntu-latest"]);
});

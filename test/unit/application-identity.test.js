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
    "scripts/release.sh", "scripts/release-metadata.cjs", "scripts/prepare-release-env.sh", ".github/workflows/release.yml",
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

test("the temporary main smoke cannot start release builds or publication", () => {
  assert.equal(fs.existsSync(path.join(root, ".github/workflows/test.yml")), false);
  const workflow = read(".github/workflows/release.yml");
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.equal(triggers.trim(), 'push:\n    # One operator-authorized hosted smoke; removed after this run.\n    branches:\n      - main\n    tags:\n      - "v*"');
  assert.doesNotMatch(triggers, /workflow_dispatch|pull_request|workflow_run/);
  assert.match(workflow, /^    if: github\.repository == 'specArchitect\/specShell' && \(startsWith\(github\.ref, 'refs\/tags\/v'\) \|\| github\.ref == 'refs\/heads\/main'\)$/m);
  assert.match(workflow, /^  build:\n    needs: test\n    if: startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
  assert.match(workflow, /^  publish:\n    needs: build\n    if: startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
  assert.match(workflow, /^concurrency:\n  group: release-\$\{\{ github\.ref \}\}\n  cancel-in-progress: false$/m);
});

test("one test-to-build-to-publish workflow uses quick smoke checks without replaying local suites", () => {
  const workflow = read(".github/workflows/release.yml");
  const command = read("scripts/release.sh");
  assert.deepEqual([...workflow.slice(workflow.indexOf("jobs:")).matchAll(/^  (\w+):$/gm)].map(match => match[1]), ["test", "build", "publish"]);
  assert.equal(require("../../package.json").scripts.test, "npm run test:unit && npm run test:integration && npm run test:live");
  for (const entry of ["npm run test:unit", "npm run build:linux", "npm run build:flatpak:release"]) {
    assert.equal(workflow.split(`run: ${entry}\n`).length - 1, 1);
  }
  assert.match(workflow, /^  build:\n    needs: test$/m);
  assert.match(workflow, /^  publish:\n    needs: build$/m);
  assert.match(workflow, /run: npm run test:integration -- test\/integration\/app\.electron\.spec\.js --grep "uses the isolated fixture while retaining the production window security model"/);
  assert.doesNotMatch(workflow, /run: npm test\s*$|npm run test:live|npm run test:packages|run: npm run test:integration\s*$|CHATGPT_TEST_|SPECSHELL_LIVE_PROFILE|secrets\.|npm run validate:flatpak:release/m);
  assert.doesNotMatch(command, /npm test|npm run|install-electron|workflow.*run|registration-token|actions\/runners/);
  assert.match(command, /'--event', 'push'/);
  for (const match of workflow.matchAll(/uses: ([^\s]+)/g)) assert.match(match[1], /@[a-f0-9]{40}$/);
});

test("every release job is GitHub-hosted and has no maintainer-resource or local-runner dependency", () => {
  const workflow = read(".github/workflows/release.yml");
  assert.deepEqual([...workflow.matchAll(/^    runs-on: (.+)$/gm)].map(match => match[1]), ["ubuntu-24.04", "ubuntu-24.04", "ubuntu-24.04"]);
  for (const filename of [".github/workflows/release.yml", "scripts/prepare-release-env.sh", "scripts/release-preflight.cjs", "scripts/release.sh"]) {
    assert.doesNotMatch(read(filename), /self-hosted|specshell-release|SPECSHELL_NODE_MODULES|SPECSHELL_PREVIOUS_TAG|host\.containers\.internal|podman|runner-control|registration-token|actions\/runners/, filename);
  }
  assert.equal((workflow.match(/node-version-file: \.node-version/g) || []).length, 2);
  assert.match(workflow, /prepare-release-env\.sh test/);
  assert.match(workflow, /prepare-release-env\.sh build/);
});

test("account-bound specs stay in the local live project, including newly added live-prefixed specs", () => {
  const config = require("../../playwright.config.js");
  assert.equal(config.projects.find(project => project.name === "integration").testIgnore, "**/live-*.spec.js");
  assert.equal(config.projects.find(project => project.name === "live").testMatch, "**/live-*.spec.js");
});

test("the write-enabled publisher receives only source identity and data, never account credentials or repository code", () => {
  const workflow = read(".github/workflows/release.yml");
  const publisher = workflow.slice(workflow.indexOf("  publish:"));
  assert.equal((workflow.match(/contents: write/g) || []).length, 1);
  assert.doesNotMatch(publisher, /CHATGPT_TEST_|secrets\.|actions\/checkout|run: npm|run: node/);
  assert.match(publisher, /actions\/download-artifact/);
  assert.match(publisher, /Existing|existing/);
  assert.match(read("scripts/release.sh"), /Secret Service keyring/);
});

test("tests and build badges report the real tag workflow rather than publication-only runs", () => {
  const readme = read("README.md");
  for (const label of ["tests", "build"]) assert.match(readme, new RegExp(`release\\.yml\\?[^)\\s]*label=${label}[^)\\s]*`));
  assert.doesNotMatch(readme, /label=publication|\[!\[Publication\]/);
});

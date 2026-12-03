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
    "scripts/release.sh", "scripts/release-metadata.cjs", ".github/workflows/release.yml",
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

test("publication is explicitly dispatched without automatic tag or branch work", () => {
  assert.equal(fs.existsSync(path.join(root, ".github/workflows/test.yml")), false);
  const workflow = read(".github/workflows/release.yml");
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.match(triggers, /^  workflow_dispatch:/m);
  assert.doesNotMatch(triggers, /^  (?:push|pull_request|workflow_run):/m);
  assert.match(workflow, /^concurrency:\n  group: publish-\$\{\{ inputs\.tag \}\}\n  cancel-in-progress: false$/m);
});

test("publication uploads verified files without repeating local tests, builds or setup", () => {
  const workflow = read(".github/workflows/release.yml");
  const command = read("scripts/release.sh");
  assert.deepEqual([...workflow.slice(workflow.indexOf("jobs:")).matchAll(/^  (\w+):$/gm)].map(match => match[1]), ["publish"]);
  assert.equal(require("../../package.json").scripts.test, "npm run test:unit && npm run test:integration && npm run test:live");
  assert.doesNotMatch(workflow, /\b(?:npm|npx|apt-get|xvfb|playwright|flatpak-builder)\b|\buses:/);
  assert.doesNotMatch(command, /npm test|npm run|install-electron|registration-token|SPECSHELL_TRUSTED_RUNNER/);
  assert.match(command, /exec node scripts\/release-metadata\.cjs/);
  assert.match(command, /'--verify-tag', '--draft'/);
});

test("the write-enabled publisher receives only source identity and data, never account credentials or repository code", () => {
  const workflow = read(".github/workflows/release.yml");
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /if: github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(workflow, /RELEASE_COMMIT: \$\{\{ inputs\.commit \}\}/);
  assert.match(workflow, /RELEASE_MANIFEST: \$\{\{ inputs\.manifest \}\}/);
  assert.doesNotMatch(workflow, /CHATGPT_TEST_|secrets\.|actions\/checkout|download-artifact/);
  assert.match(read("scripts/release.sh"), /Secret Service keyring/);
});

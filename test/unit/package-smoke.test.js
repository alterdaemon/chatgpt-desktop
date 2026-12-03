const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { artifactName, discoverRuntime, inspectArtifact, manifestValue, packageEntrypoint, packageNames, prepareCiSandbox, removeRuntime, runSmoke,
  runtimeInstallation, settingsPath, stopChild, verifyAppImageLauncher, verifyDefaults } = require("../helpers/package-smoke.cjs");

const root = path.resolve(__dirname, "../..");
const pkg = require("../../package.json");
const internal = path.resolve(root, "../internal");
function temporary(t) {
  fs.mkdirSync(internal, { recursive: true });
  const directory = fs.mkdtempSync(path.join(internal, "package-smoke-unit-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const hosted = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" };

test("sandbox preparation never modifies local files or accepts self-hosted Actions", () => {
  const fail = () => assert.fail("must not inspect or modify local sandbox files");
  for (const environment of [{}, { CI: "true" }, { GITHUB_ACTIONS: "false" }]) {
    assert.equal(prepareCiSandbox("/foreign", "/foreign/app", { environment, run: fail, lstat: fail }), false);
  }
  for (const RUNNER_ENVIRONMENT of ["self-hosted", undefined]) {
    assert.throws(() => prepareCiSandbox("/foreign", "/foreign/app", {
      environment: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT }, run: fail, lstat: fail,
    }), /GitHub-hosted/);
  }
});

test("hosted sandbox preparation confines sudo to a private regular helper and verifies exact root ownership/mode", t => {
  const directory = temporary(t), payload = path.join(directory, "payload"), helper = path.join(payload, "chrome-sandbox");
  fs.mkdirSync(payload, { mode: 0o755 }); fs.writeFileSync(helper, "sandbox helper", { mode: 0o755 });
  const calls = []; let prepared = false;
  const options = { environment: hosted, run: (command, args) => {
    calls.push([command, args]); if (args.includes("chmod")) prepared = true;
  }, lstat: filename => {
    const stat = fs.lstatSync(filename);
    return filename === helper && prepared ? Object.assign(stat, { uid: 0, gid: 0, mode: 0o104755 }) : stat;
  } };
  assert.equal(prepareCiSandbox(directory, payload, options), true);
  assert.deepEqual(calls, [
    ["sudo", ["-n", "chown", "root:root", "--", fs.realpathSync(helper)]],
    ["sudo", ["-n", "chmod", "4755", "--", fs.realpathSync(helper)]],
  ]);
  prepared = false;
  assert.throws(() => prepareCiSandbox(directory, payload, { ...options, lstat: filename => {
    const stat = options.lstat(filename); if (filename === helper && prepared) stat.mode = 0o100755; return stat;
  } }), /mode 4755/);
});

test("hosted sandbox preparation rejects outside paths, symlinks, hardlinks and foreign ownership before sudo", t => {
  const directory = temporary(t), payload = path.join(directory, "payload"), helper = path.join(payload, "chrome-sandbox");
  const foreign = temporary(t), other = path.join(foreign, "chrome-sandbox");
  fs.mkdirSync(payload, { mode: 0o755 }); fs.writeFileSync(other, "foreign sandbox");
  const options = { environment: hosted, run: () => assert.fail("unsafe sudo call") };
  assert.throws(() => prepareCiSandbox(directory, foreign, options), /confined/);
  fs.symlinkSync(foreign, path.join(directory, "linked"));
  assert.throws(() => prepareCiSandbox(directory, path.join(directory, "linked"), options), /only directories/);
  fs.symlinkSync(other, helper);
  assert.throws(() => prepareCiSandbox(directory, payload, options), /regular single-link/);
  fs.unlinkSync(helper); fs.linkSync(other, helper);
  assert.throws(() => prepareCiSandbox(directory, payload, options), /regular single-link/);
  fs.unlinkSync(helper); fs.writeFileSync(helper, "owned sandbox", { mode: 0o755 });
  assert.throws(() => prepareCiSandbox(directory, payload, { ...options, lstat: filename => {
    const stat = fs.lstatSync(filename); if (filename === helper) stat.uid = process.getuid() + 1; return stat;
  } }), /must be owned/);
  fs.chmodSync(directory, 0o755);
  assert.throws(() => prepareCiSandbox(directory, payload, options), /private invocation-owned/);
});

test("failed hosted sandbox ownership setup stops without chmod or an unsandboxed fallback", t => {
  const directory = temporary(t), payload = path.join(directory, "payload"); fs.mkdirSync(payload, { mode: 0o755 });
  fs.writeFileSync(path.join(payload, "chrome-sandbox"), "sandbox", { mode: 0o755 });
  const calls = [];
  assert.throws(() => prepareCiSandbox(directory, payload, { environment: hosted, run: (command, args) => {
    calls.push([command, args]); throw Error("sudo denied");
  } }), /sudo denied/);
  assert.equal(calls.length, 1); assert(calls[0][1].includes("chown"));
});

test("importing the smoke helper does not launch tools, make scratch files or print reports", () => {
  const script = `
    const fail = () => { throw new Error("import side effect"); };
    const fs = require("node:fs"), child = require("node:child_process");
    for (const key of ["mkdirSync", "mkdtempSync", "writeFileSync", "rmSync", "chmodSync"]) fs[key] = fail;
    for (const key of ["spawn", "spawnSync", "execFileSync"]) child[key] = fail;
    require("./test/helpers/package-smoke.cjs");`;
  const result = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
});

test("x64 artifact selection uses package metadata and the format-specific architecture", () => {
  const sample = { name: "other-client", version: "7.8.9", productName: "Other Client",
    build: { linux: { artifactName: "${name}_${version}_${arch}.${ext}" } } };
  assert.deepEqual(packageNames(sample), ["other-client_7.8.9_x86_64.AppImage", "other-client_7.8.9_amd64.deb", "other-client_7.8.9_x86_64.flatpak"]);
  sample.build.deb = { artifactName: "${productName}-${version}.${ext}" };
  assert.equal(artifactName(sample, "deb"), "Other Client-7.8.9.deb");
  assert.throws(() => artifactName(sample, "unknown"), /PACKAGE_KIND/);
  sample.build.deb.artifactName = "../outside.deb";
  assert.throws(() => packageNames(sample), /basename/);
  sample.build.deb.artifactName = "${unexpected}.deb";
  assert.throws(() => packageNames(sample), /artifactName field/);
});

test("runtime discovery reuses actual user or system deployment locations without modifying them", () => {
  const manifest = 'runtime: org.example.Platform\nruntime-version: "99.01"\nbranch: stable\n';
  const calls = [];
  const run = (command, args) => {
    calls.push([command, args]);
    if (args.includes("--user")) throw new Error("not installed");
    return "/custom/system/runtime/org.example.Platform/x86_64/99.01/commit\n";
  };
  assert.equal(discoverRuntime(manifest, "x86_64", run), "/custom/system");
  assert.deepEqual(calls, [
    ["flatpak", ["info", "--user", "--arch=x86_64", "--show-location", "org.example.Platform", "99.01"]],
    ["flatpak", ["info", "--system", "--arch=x86_64", "--show-location", "org.example.Platform", "99.01"]],
  ]);
  assert.equal(discoverRuntime(manifest, "x86_64", () => "/custom/user/runtime/org.example.Platform/x86_64/99.01/commit"), "/custom/user");
  assert.throws(() => discoverRuntime(manifest, "x86_64", () => { throw new Error("missing"); }), /not installed/);
  assert.throws(() => runtimeInstallation("/wrong/runtime/path", "org.example.Platform", "x86_64", "99.01"), /deployment path/);
  assert.equal(manifestValue(manifest, "runtime-version"), "99.01");
  assert.throws(() => manifestValue(manifest, "app-id"), /missing release manifest/);
});

test("default checks bind all seven independent shortcuts and keep show/hide separate", () => {
  const settings = { shortcuts: { newWindow: "Control+N", settings: "Control+,", home: "Alt+Q", codex: "Alt+X",
    projects: "Alt+P", schedule: "Alt+S", temporary: "Control+T" },
    showShortcut: "CommandOrControl+Shift+Space", spellCheckEnabled: false, zoomFactor: 1,
    vimiumNavigationEnabled: true, userAgentMode: "browser", trustedNavigationHosts: [] };
  verifyDefaults(settings);
  for (const action of Object.keys(settings.shortcuts)) {
    const changed = structuredClone(settings); changed.shortcuts[action] = "Control+F12";
    assert.throws(() => verifyDefaults(changed), /local shortcut defaults/, action);
  }
  assert.throws(() => verifyDefaults({ ...settings, showShortcut: "Control+Space" }), /separate global/);
  for (const [key, changed] of Object.entries({ spellCheckEnabled: true, zoomFactor: 2,
    vimiumNavigationEnabled: false, userAgentMode: "native", trustedNavigationHosts: ["example.com"] })) {
    assert.throws(() => verifyDefaults({ ...settings, [key]: changed }), new RegExp(key));
  }
  assert.equal(settingsPath("/owned", "deb", pkg), `/owned/config/${pkg.name}/settings.json`);
  assert.equal(settingsPath("/owned", "flatpak", pkg), `/owned/home/.var/app/${pkg.build.appId}/config/${pkg.name}/settings.json`);
});

test("artifact evidence hashes bytes and rejects empty files, directories and symlinks", async t => {
  const directory = temporary(t), artifact = path.join(directory, "package.deb");
  fs.writeFileSync(artifact, "package bytes");
  assert.deepEqual(await inspectArtifact(artifact), { size: 13, sha256: crypto.createHash("sha256").update("package bytes").digest("hex") });
  await assert.rejects(inspectArtifact(directory), /regular file/);
  fs.symlinkSync(artifact, path.join(directory, "link"));
  await assert.rejects(inspectArtifact(path.join(directory, "link")), /regular file/);
  fs.writeFileSync(artifact, "");
  await assert.rejects(inspectArtifact(artifact), /nonempty/);
});

test("the actual packaged AppRun fails closed and its desktop entry cannot disable sandboxing", t => {
  const directory = temporary(t), payload = path.join(directory, "payload"); fs.mkdirSync(payload);
  fs.copyFileSync(path.join(root, "packaging/appimage/AppRun"), path.join(payload, "AppRun"));
  fs.chmodSync(path.join(payload, "AppRun"), 0o755);
  const desktop = path.join(payload, "application.desktop"); fs.writeFileSync(desktop, "[Desktop Entry]\nExec=AppRun %U\n");
  verifyAppImageLauncher(root, payload, pkg);
  fs.writeFileSync(desktop, "[Desktop Entry]\nExec=AppRun --no-sandbox %U\n");
  assert.throws(() => verifyAppImageLauncher(root, payload, pkg), /sandbox-disabling/);
});

test("extracted package launch selects shipped AppRun/APPDIR rather than a second extraction or raw AppImage payload", () => {
  assert.deepEqual(packageEntrypoint("appimage", "/owned/squashfs-root", pkg), {
    command: "/owned/squashfs-root/AppRun", environment: { APPDIR: "/owned/squashfs-root" },
  });
  assert.deepEqual(packageEntrypoint("deb", "/owned/extracted/application", pkg), {
    command: path.join("/owned/extracted/application", pkg.build.linux.executableName), environment: {},
  });
  assert.throws(() => packageEntrypoint("flatpak", "/installed/application", pkg), /extracted AppImage or Debian/);
});

test("package failures still report all selected artifacts and remove only owned scratch", async t => {
  const inputs = temporary(t), sentinel = path.join(inputs, "keep"); fs.writeFileSync(sentinel, "pre-existing");
  for (const name of packageNames(pkg)) fs.writeFileSync(path.join(inputs, name), "artifact");
  const workspaces = [], outputs = [];
  const results = await runSmoke({ environment: { PACKAGE_DIRECTORY: inputs }, output: result => {
    assert(!fs.existsSync(workspaces.at(-1)), "output is emitted after package scratch cleanup"); outputs.push(result);
  }, check: async ({ directory, kind, checks }) => {
    workspaces.push(directory); fs.mkdirSync(path.join(directory, "profile"));
    checks.fakeCheck = true;
    if (kind === "appimage") throw new Error("intentional launch failure");
  } });
  assert.deepEqual(results.map(result => result.passed), [false, true, true]);
  assert.equal(results[0].failure, "intentional launch failure");
  assert.deepEqual(outputs, results);
  assert(results.every(result => result.size === 8 && /^[a-f0-9]{64}$/.test(result.sha256)));
  for (const directory of workspaces) assert(!fs.existsSync(path.dirname(directory)));
  assert.equal(fs.readFileSync(sentinel, "utf8"), "pre-existing");
  for (const name of packageNames(pkg)) assert.equal(fs.readFileSync(path.join(inputs, name), "utf8"), "artifact");
});

test("missing artifacts are failed evidence, and invalid package selection launches nothing", async t => {
  const inputs = temporary(t), results = [];
  const check = () => { throw new Error("check must not run"); };
  await runSmoke({ environment: { PACKAGE_DIRECTORY: inputs, PACKAGE_KIND: "deb" }, check, output: result => results.push(result) });
  assert.equal(results.length, 1); assert.equal(results[0].passed, false);
  assert.equal(results[0].size, null); assert.equal(results[0].sha256, null);
  assert.match(results[0].failure, /ENOENT/);
  await assert.rejects(runSmoke({ environment: { PACKAGE_KIND: "invalid" }, check }), /PACKAGE_KIND/);
});

test("unsafe cleanup retains and reports owned scratch instead of deleting it", async t => {
  const inputs = temporary(t); fs.writeFileSync(path.join(inputs, artifactName(pkg, "deb")), "artifact");
  const [result] = await runSmoke({ environment: { PACKAGE_DIRECTORY: inputs, PACKAGE_KIND: "deb" }, output: () => {},
    check: async ({ directory }) => {
      fs.writeFileSync(path.join(directory, "keep-until-stopped"), "owned");
      const error = new Error("process cleanup refused"); error.preserveScratch = true; throw error;
    } });
  t.after(() => fs.rmSync(path.dirname(result.retainedScratch), { recursive: true, force: true }));
  assert.equal(result.passed, false); assert.match(result.failure, /cleanup refused/);
  assert.equal(fs.readFileSync(path.join(result.retainedScratch, "keep-until-stopped"), "utf8"), "owned");
});

test("runtime cleanup removes owned files only after its document portal is unmounted", t => {
  const directory = temporary(t), doc = path.join(directory, "doc"); fs.mkdirSync(doc);
  let mounted = true;
  const probe = () => ({ status: mounted ? 0 : 32 });
  assert.throws(() => removeRuntime(directory, probe, () => { throw new Error("unmount refused"); }), /unmount refused/);
  assert(fs.existsSync(doc));
  removeRuntime(directory, probe, (command, args) => {
    assert.equal(command, "fusermount3"); assert.deepEqual(args, ["-uz", doc]); mounted = false;
  });
  assert(!fs.existsSync(directory));
});

test("cleanup targets the invocation's process group, including an exited launcher's helpers", async () => {
  const calls = [];
  let live = true;
  const kill = (pid, signal) => {
    calls.push([pid, signal]);
    if (!live) { const error = new Error("gone"); error.code = "ESRCH"; throw error; }
    if (signal === "SIGKILL") live = false;
  };
  await stopChild({ pid: 12345, exitCode: 0 }, kill, async () => {});
  assert(calls.every(([pid]) => pid === -12345));
  assert(calls.some(([, signal]) => signal === "SIGTERM")); assert(calls.some(([, signal]) => signal === "SIGKILL"));
  await assert.rejects(stopChild({ pid: 12345 }, () => { const error = new Error("denied"); error.code = "EPERM"; throw error; }), /denied/);
});

for (const installExit of [0, 17]) test(`private Flatpak helper uses only its owned deployment (install exit ${installExit})`, t => {
  const directory = temporary(t), bin = path.join(directory, "bin"), work = path.join(directory, "work");
  fs.mkdirSync(bin); fs.mkdirSync(work);
  const tools = {
    flatpak: '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\ncase "$1" in\ninstall) exit "$INSTALL_EXIT" ;;\ninfo) printf "%s/app/%s/%s/%s/commit\\n" "$FLATPAK_USER_DIR" "$TEST_ID" "$TEST_ARCH" "$TEST_BRANCH" ;;\nrun) printf "%s\\n" "$@" > "$RUN_ARGS" ;;\n*) exit 99 ;;\nesac\n',
    "dbus-run-session": '#!/bin/sh\nshift\nexec "$@"\n',
    mountpoint: "#!/bin/sh\nexit 1\n",
  };
  for (const [name, source] of Object.entries(tools)) fs.writeFileSync(path.join(bin, name), source, { mode: 0o755 });
  const calls = path.join(directory, "calls"), runArgs = path.join(directory, "run-args");
  const runtime = path.join(directory, "runtime"); fs.mkdirSync(runtime);
  const result = spawnSync("bash", [path.join(root, "test/helpers/launch-package-flatpak.sh"), work, "/input.flatpak",
    pkg.build.appId, "x86_64", "stable", "/existing/runtimes"], { encoding: "utf8", env: { ...process.env,
    PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: runtime, SPECSHELL_E2E_URL: "http://127.0.0.1:1234/",
    CALLS: calls, RUN_ARGS: runArgs, INSTALL_EXIT: String(installExit), TEST_ID: pkg.build.appId, TEST_ARCH: "x86_64", TEST_BRANCH: "stable" } });
  assert.equal(result.status, installExit, result.stderr);
  const commands = fs.readFileSync(calls, "utf8").trim().split("\n");
  assert.equal(commands[0], "install --user --bundle --no-deps --no-related --noninteractive /input.flatpak");
  assert(commands.every(command => !command.includes("--system") && !command.startsWith("uninstall")));
  if (installExit) { assert.equal(commands.length, 1); assert(!fs.existsSync(runArgs)); }
  else {
    const args = fs.readFileSync(runArgs, "utf8").split("\n");
    assert(args.includes(`--env=XDG_CONFIG_HOME=${path.join(work, "home/.var/app", pkg.build.appId, "config")}`));
    assert(args.includes("--die-with-parent")); assert(!args.some(arg => arg.includes("--no-sandbox")));
    assert(fs.readFileSync(path.join(work, "deployment.txt"), "utf8").startsWith(path.join(work, "installation/app") + "/"));
  }
});

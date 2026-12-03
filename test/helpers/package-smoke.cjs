// Check the built packages against loopback content, never a signed-in profile.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn, spawnSync, execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "../..");
const KINDS = ["appimage", "deb", "flatpak"];
// Deliberately independent of app-logic.js: a changed default must fail this check.
const EXPECTED_SHORTCUTS = Object.freeze({
  newWindow: "Control+N", settings: "Control+,", home: "Alt+Q", codex: "Alt+X",
  projects: "Alt+P", schedule: "Alt+S", temporary: "Control+T",
});
const execute = (command, args, options = {}) => execFileSync(command, args, {
  encoding: "utf8", timeout: 120000, ...options,
});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function manifestValue(text, key) {
  const value = text.match(new RegExp(`^${key}:\\s*["']?([^\\s"']+)["']?\\s*$`, "m"))?.[1];
  assert(value, `missing release manifest field: ${key}`);
  return value;
}

function artifactName(pkg, kind) {
  assert(KINDS.includes(kind), "PACKAGE_KIND must be appimage, deb or flatpak");
  assert.equal(process.arch, "x64", "package smoke supports the project's x64 releases only");
  const values = { name: pkg.name, productName: pkg.build.productName || pkg.productName,
    version: pkg.version, arch: kind === "deb" ? "amd64" : "x86_64",
    ext: { appimage: "AppImage", deb: "deb", flatpak: "flatpak" }[kind] };
  const template = pkg.build[kind === "appimage" ? "appImage" : kind]?.artifactName || pkg.build.linux.artifactName;
  assert.equal(typeof template, "string", "missing package artifactName");
  const name = template.replace(/\$\{([^}]+)\}/g, (_, key) => {
    assert(Object.hasOwn(values, key), `unsupported artifactName field: ${key}`);
    return values[key];
  });
  assert(name && name !== "." && name !== ".." && !/[\\/\0]/.test(name), "artifactName must be a basename");
  return name;
}

function packageNames(pkg) {
  return KINDS.map(kind => artifactName(pkg, kind));
}

function runtimeInstallation(location, runtime, architecture, branch) {
  const deployment = path.resolve(location.trim());
  const installation = path.resolve(deployment, "../../../../..");
  const expected = path.join(installation, "runtime", runtime, architecture, branch);
  assert.equal(path.dirname(deployment), expected, "unexpected Flatpak runtime deployment path");
  return installation;
}

function discoverRuntime(manifest, architecture, run = execute) {
  const runtime = manifestValue(manifest, "runtime");
  const branch = manifestValue(manifest, "runtime-version");
  for (const scope of ["--user", "--system"]) {
    let location;
    try { location = run("flatpak", ["info", scope, `--arch=${architecture}`, "--show-location", runtime, branch]); }
    catch { continue; }
    return runtimeInstallation(location, runtime, architecture, branch);
  }
  throw new Error(`Flatpak runtime ${runtime}/${architecture}/${branch} is not installed (user or system)`);
}

function settingsPath(directory, kind, pkg) {
  const config = kind === "flatpak"
    ? path.join(directory, "home", ".var", "app", pkg.build.appId, "config")
    : path.join(directory, "config");
  return path.join(config, pkg.name, "settings.json");
}

function verifyDefaults(settings) {
  assert.deepEqual(settings.shortcuts, EXPECTED_SHORTCUTS, "packaged local shortcut defaults");
  assert.equal(settings.showShortcut, "CommandOrControl+Shift+Space", "separate global show/hide shortcut");
  for (const [key, expected] of Object.entries({ spellCheckEnabled: false, zoomFactor: 1,
    vimiumNavigationEnabled: true, userAgentMode: "browser", trustedNavigationHosts: [] })) {
    assert.deepEqual(settings[key], expected, `packaged default: ${key}`);
  }
}

function verifyPayload(root, directory, pkg) {
  const asar = require(path.join(root, "node_modules/@electron/asar"));
  const archive = path.join(directory, "resources/app.asar");
  const metadata = JSON.parse(asar.extractFile(archive, "package.json"));
  for (const key of ["name", "version", "productName"]) assert.equal(metadata[key], pkg[key], `packaged ${key}`);
  for (const file of pkg.build.files.filter(file => file !== "package.json")) {
    assert.equal(typeof file, "string", "package smoke requires explicit build.files entries");
    assert(!path.isAbsolute(file) && !file.split("/").includes("..") && !/[?*{}]/.test(file), "unsafe build.files entry");
    assert(asar.extractFile(archive, file).equals(fs.readFileSync(path.join(root, file))), `stale packaged file: ${file}`);
  }
}

function verifyAppImageLauncher(root, directory, pkg) {
  const launcher = path.join(directory, "AppRun");
  const source = pkg.build.linux.extraFiles.find(entry => entry.to === "AppRun")?.from;
  assert(source, "missing maintained AppRun packaging input");
  assert(fs.readFileSync(launcher).equals(fs.readFileSync(path.join(root, source))), "stale packaged AppRun");
  assert(fs.statSync(launcher).mode & 0o111, "packaged AppRun is not executable");
  assert.doesNotMatch(fs.readFileSync(launcher, "utf8"), /--no-sandbox|disable[-\w]*sandbox|\bunshare\b/i);
  const desktops = fs.readdirSync(directory).filter(name => name.endsWith(".desktop"));
  assert.equal(desktops.length, 1, "expected one AppImage desktop entry");
  const desktop = fs.readFileSync(path.join(directory, desktops[0]), "utf8");
  assert.match(desktop, /^Exec=AppRun(?:\s+%[uUfF])?\s*$/m, "desktop must invoke AppRun without sandbox-disabling arguments");
  assert.doesNotMatch(desktop, /--no-sandbox|disable[-\w]*sandbox/i);

  // Exercise the shipped launcher with a failing payload: it must not retry unsandboxed.
  const probe = path.join(path.dirname(directory), "launcher-probe");
  fs.mkdirSync(probe);
  const argumentsFile = path.join(probe, "arguments");
  fs.writeFileSync(path.join(probe, pkg.build.linux.executableName),
    '#!/bin/sh\nprintf "%s\\n" "$@" >> "$PROBE_ARGUMENTS"\nexit 42\n', { mode: 0o755 });
  const result = spawnSync(launcher, ["package-smoke-probe"], {
    env: { ...process.env, APPDIR: probe, PROBE_ARGUMENTS: argumentsFile }, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 42, "packaged AppRun must preserve sandbox/payload failure");
  assert.equal(fs.readFileSync(argumentsFile, "utf8"), "package-smoke-probe\n", "AppRun must not retry or append arguments");
}

function packageEntrypoint(kind, payload, pkg) {
  assert(["appimage", "deb"].includes(kind), "expected an extracted AppImage or Debian payload");
  return { command: path.join(payload, kind === "appimage" ? "AppRun" : pkg.build.linux.executableName),
    environment: kind === "appimage" ? { APPDIR: payload } : {} };
}

function prepareCiSandbox(directory, payload, { environment = process.env, run = execute, lstat = fs.lstatSync } = {}) {
  if (environment.GITHUB_ACTIONS !== "true") return false;
  const owned = path.resolve(directory);
  const helper = path.resolve(payload, "chrome-sandbox");
  const relative = path.relative(owned, helper);
  assert(relative && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`),
    "sandbox helper must be confined to invocation-owned extraction");
  const rootStat = lstat(owned);
  assert(rootStat.isDirectory() && rootStat.uid === process.getuid() && !(rootStat.mode & 0o077),
    "sandbox extraction root must be a private invocation-owned directory");
  // Reject symlinked directories/files and hardlinks before any privileged operation.
  let current = owned;
  for (const component of relative.split(path.sep)) {
    current = path.join(current, component);
    const stat = lstat(current);
    assert(current === helper ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(),
      "sandbox path must contain only directories and a regular, single-link helper");
    assert(stat.uid === process.getuid() && !(stat.mode & 0o022), "sandbox path must be owned and not group/world writable");
  }
  const canonical = fs.realpathSync(helper);
  assert(canonical.startsWith(fs.realpathSync(owned) + path.sep), "sandbox helper escapes extraction");
  run("sudo", ["-n", "chown", "root:root", "--", canonical]);
  run("sudo", ["-n", "chmod", "4755", "--", canonical]);
  const secured = lstat(helper);
  assert.equal(fs.realpathSync(helper), canonical, "sandbox helper path changed during setup");
  assert(secured.isFile() && secured.nlink === 1 && secured.uid === 0 && secured.gid === 0 &&
    (secured.mode & 0o7777) === 0o4755, "CI sandbox helper must be a root-owned regular file with mode 4755");
  return true;
}

async function until(predicate, child, label, signal, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("package smoke interrupted");
    const result = predicate();
    if (result) return result;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`early exit: ${label}`);
    await delay(50);
  }
  throw new Error(`timed out: ${label}`);
}

async function stopChild(child, kill = process.kill.bind(process), pause = delay) {
  if (!child?.pid) return;
  // Signal the group even after the launcher exits, to include any remaining helpers.
  const alive = () => { try { kill(-child.pid, 0); return true; } catch (error) { if (error.code !== "ESRCH") throw error; return false; } };
  if (!alive()) return;
  try { kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  for (let attempt = 0; attempt < 50 && alive(); attempt++) await pause(100);
  if (alive()) {
    try { kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    for (let attempt = 0; attempt < 20 && alive(); attempt++) await pause(50);
    assert(!alive(), "package process group survived cleanup");
  }
}

function removeRuntime(directory, probe = spawnSync, unmount = execute) {
  const documentMount = path.join(directory, "doc");
  if (fs.existsSync(documentMount)) {
    const mounted = () => {
      const result = probe("mountpoint", ["-q", documentMount]);
      if (result.error) throw result.error;
      assert([0, 32].includes(result.status), "cannot inspect private document portal mount");
      return result.status === 0;
    };
    if (mounted()) {
      try { unmount("fusermount3", ["-uz", documentMount]); }
      catch (error) { if (error.code !== "ENOENT") throw error; unmount("fusermount", ["-uz", documentMount]); }
      assert(!mounted(), "private document portal remains mounted");
    }
  }
  fs.rmSync(directory, { recursive: true, force: true });
}

async function fixtureServer(root) {
  const reports = new Map();
  const script = `(() => {
    for (const name of Object.keys(window.__pins)) window.__setPinned(name, false);
    window.__menuFormat = 'compact'; window.__menuDelay = 150;
    const id = Math.random().toString(36).slice(2);
    document.title = 'package-smoke-' + id;
    const report = () => fetch('/report', { method:'POST', body:JSON.stringify({
      id, title:document.title, heading:document.querySelector('#view h1')?.textContent,
      counts:window.__actionCounts, pins:window.__pins, flashed:window.__menuFlashed === true,
      masked:window.__menuMaskObserved === true,
      filter:getComputedStyle(document.getElementById('navigation-menu')).filter,
      font:getComputedStyle(document.body).font, scale:window.devicePixelRatio,
      noNode:typeof require === 'undefined' && typeof process === 'undefined',
      modules:Boolean(window.__specShellVimiumNavigation?.isEnabled() && window.__specShellSidebarUsage)
    }) }).finally(() => setTimeout(report, 100));
    report();
  })();`;
  const fixture = fs.readFileSync(path.join(root, "test/fixtures/chat-actions-fixture.html"), "utf8")
    .replace("</body>", `<script>${script}</script></body>`);
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/report") {
      response.writeHead(200, { "content-type": "text/html" }); response.end(fixture); return;
    }
    let body = "";
    request.on("data", data => { body += data; if (body.length > 65536) request.destroy(); });
    request.on("end", () => {
      try { const report = JSON.parse(body); reports.set(report.id, report); response.end("ok"); }
      catch { response.writeHead(400); response.end(); }
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { reports, url: `http://127.0.0.1:${server.address().port}/`,
    close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

async function checkPackage({ root, pkg, manifest, kind, artifact, directory, signal, checks }) {
  const fixture = await fixtureServer(root);
  const { reports } = fixture;
  const logPath = path.join(directory, "launch.log");
  let child, runtime, tempDescriptor, log, failure;
  try {
    log = fs.openSync(logPath, "w");
    const tmp = path.join(directory, "tmp"); fs.mkdirSync(tmp);
    tempDescriptor = fs.openSync(tmp, "r");
    const env = { ...process.env, NODE_ENV: "test", SPECSHELL_E2E_URL: fixture.url,
      XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "", TMPDIR: `/proc/${process.pid}/fd/${tempDescriptor}`,
      XDG_CONFIG_HOME: path.join(directory, "config"), XDG_DATA_HOME: path.join(directory, "data"),
      XDG_CACHE_HOME: path.join(directory, "cache") };
    // Never inherit Electron/Chromium overrides that bypass the package entrypoint or sandbox.
    for (const key of ["APPDIR", "APPIMAGE", "APPIMAGE_EXTRACT_AND_RUN", "ELECTRON_RUN_AS_NODE", "ELECTRON_DISABLE_SANDBOX", "NODE_OPTIONS"]) delete env[key];
    let command = artifact, args = [], payload;
    if (kind === "appimage") {
      execute(artifact, ["--appimage-extract"], { cwd: directory, stdio: "ignore", env });
      payload = path.join(directory, "squashfs-root");
      verifyPayload(root, payload, pkg); checks.sourceMatches = true;
      verifyAppImageLauncher(root, payload, pkg); checks.launcherSandbox = true;
    } else if (kind === "deb") {
      const extracted = path.join(directory, "extracted");
      execute("dpkg-deb", ["-x", artifact, extracted]);
      payload = path.join(extracted, "opt", pkg.build.productName || pkg.productName);
      verifyPayload(root, payload, pkg); checks.sourceMatches = true;
    } else {
      const architecture = execute("flatpak", ["--default-arch"]).trim();
      assert.equal(architecture, "x86_64", "package smoke supports the project's x64 releases only");
      const installation = discoverRuntime(manifest, architecture);
      // Flatpak/portal Unix sockets need a short pathname; only this tool-required directory is outside internal/.
      fs.mkdirSync("/tmp/opencode", { recursive: true });
      runtime = fs.mkdtempSync("/tmp/opencode/package-smoke-");
      fs.chmodSync(runtime, 0o700);
      env.XDG_RUNTIME_DIR = runtime;
      command = "bash";
      args = [path.join(root, "test/helpers/launch-package-flatpak.sh"), directory, artifact,
        pkg.build.appId, architecture, manifestValue(manifest, "branch"), installation];
    }
    if (payload) {
      const entrypoint = packageEntrypoint(kind, payload, pkg);
      command = entrypoint.command; Object.assign(env, entrypoint.environment);
      if (prepareCiSandbox(directory, payload)) checks.ciSandbox = true;
    }
    child = spawn(command, args, { env, detached: true, stdio: ["ignore", log, log] });
    let spawnError;
    child.once("error", error => { spawnError = error; });
    const ready = () => { if (spawnError) throw spawnError; return [...reports.values()].find(report => report.modules && report.noNode); };
    const primary = await until(ready, child, "primary window", signal, 120000);
    checks.noNode = true; checks.modules = true;
    if (kind === "flatpak") {
      const deployment = fs.readFileSync(path.join(directory, "deployment.txt"), "utf8").trim();
      assert(deployment.startsWith(path.join(directory, "installation") + path.sep), "non-private Flatpak deployment");
      verifyPayload(root, path.join(deployment, "files/lib", pkg.build.appId), pkg); checks.sourceMatches = true;
    }
    verifyDefaults(JSON.parse(fs.readFileSync(settingsPath(directory, kind, pkg), "utf8")));
    checks.defaults = true; checks.showShortcutDefault = true;
    const key = (report, chord) => {
      const window = execute("xdotool", ["search", "--onlyvisible", "--name", `^${report.title}$`]).trim();
      assert(/^\d+$/.test(window), "expected exactly one package window");
      execute("xdotool", ["windowfocus", "--sync", window]);
      execute("xdotool", ["key", "--clearmodifiers", chord]);
    };
    key(primary, "ctrl+n");
    const extra = await until(() => reports.size === 2 && [...reports.values()].find(report => report.id !== primary.id && report.modules && report.noNode), child, "new window binding", signal);
    checks.shortcutBindings = ["newWindow"];
    for (const [chord, name, heading] of [["alt+q", "home", "Home"], ["alt+x", "codex", "Codex"],
      ["alt+p", "projects", "Projects"], ["alt+s", "schedule", "Schedules"]]) {
      key(reports.get(extra.id), chord);
      const report = await until(() => { const r = reports.get(extra.id); return r.counts[name] === 1 && r.heading === heading && r.filter === "none" && r; }, child, name, signal);
      assert.equal(report.counts.projectsHeading, 0); assert.equal(report.flashed, false); assert.equal(report.masked, true);
      assert(Object.values(report.pins).every(pin => pin === false));
      checks.shortcutBindings.push(name);
    }
    checks.noMenuFlash = true;
    key(reports.get(extra.id), "alt+q");
    await until(() => reports.get(extra.id).heading === "Home", child, "return home", signal);
    key(reports.get(extra.id), "ctrl+t");
    await until(() => reports.get(extra.id).heading === "Temporary chat" && reports.get(extra.id).counts.temporary === 1, child, "temporary binding", signal);
    checks.shortcutBindings.push("temporary");
    const beforeSettings = reports.get(extra.id);
    key(beforeSettings, "ctrl+comma");
    const settings = await until(() => reports.get(extra.id).heading === "Settings" && reports.get(extra.id), child, "settings binding", signal);
    assert.equal(settings.font, beforeSettings.font); assert.equal(settings.scale, beforeSettings.scale);
    assert.equal(reports.size, 2, "settings must preserve the document");
    checks.shortcutBindings.push("settings"); checks.settingsDocumentPreserved = true;
    assert.deepEqual([...checks.shortcutBindings].sort(), Object.keys(EXPECTED_SHORTCUTS).sort());
    assert(Object.values(reports.get(primary.id).counts).every(count => count === 0), "shortcuts changed the other window");
    assert.equal(settings.noNode, true); assert.equal(settings.modules, true);
    key(settings, "ctrl+q");
    await until(() => child.exitCode !== null || child.signalCode !== null, child, "quit", signal);
    assert.equal(child.exitCode, 0); assert.equal(child.signalCode, null); checks.quit = true;
  } catch (error) {
    failure = error;
    if (log !== undefined) {
      const tail = fs.readFileSync(logPath, "utf8").trim().slice(-3000);
      if (tail) console.error(`${kind} launch log:\n${tail}`);
    }
    throw error;
  } finally {
    // Attempt every independent cleanup even when another cleanup fails.
    const cleanups = await Promise.allSettled([stopChild(child), fixture.close()]);
    for (const descriptor of [log, tempDescriptor]) if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch (error) { cleanups.push({ status: "rejected", reason: error }); }
    }
    // Never delete files underneath surviving processes or a mounted portal.
    if (runtime && cleanups[0].status === "fulfilled") {
      try { removeRuntime(runtime); } catch (error) { cleanups.push({ status: "rejected", reason: error }); }
    }
    const failures = cleanups.filter(result => result.status === "rejected");
    if (failures.length) {
      const error = new AggregateError(failures.map(result => result.reason),
        [failure?.message, `package cleanup failed: ${failures.map(result => result.reason.message).join("; ")}`].filter(Boolean).join("; "));
      error.preserveScratch = true;
      if (runtime && fs.existsSync(runtime)) error.retainedRuntime = runtime;
      throw error;
    }
  }
}

async function inspectArtifact(filename) {
  const stat = fs.lstatSync(filename);
  assert(stat.isFile() && stat.size > 0, "package artifact must be a nonempty regular file");
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return { size: stat.size, sha256: hash.digest("hex") };
}

async function runSmoke({ root = ROOT, environment = process.env, check = checkPackage,
  output = result => console.log(JSON.stringify(result)), signal } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const manifest = fs.readFileSync(path.join(root, "packaging/flatpak/release", `${pkg.build.appId}.yml`), "utf8");
  assert.equal(manifestValue(manifest, "app-id"), pkg.build.appId);
  const kinds = environment.PACKAGE_KIND ? [environment.PACKAGE_KIND] : KINDS;
  for (const kind of kinds) assert(KINDS.includes(kind), "PACKAGE_KIND must be appimage, deb or flatpak");
  const inputs = path.resolve(root, environment.PACKAGE_DIRECTORY || "dist");
  const internal = path.resolve(root, "../internal"); fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "package-smoke-")); fs.chmodSync(work, 0o700);
  const results = [];
  let retainedScratch = false;
  try {
    for (const kind of kinds) {
      if (signal?.aborted) break;
      const result = { kind, artifact: artifactName(pkg, kind), size: null, sha256: null, passed: false, checks: {} };
      const directory = path.join(work, kind); fs.mkdirSync(directory, { mode: 0o700 });
      try {
        const artifact = path.join(inputs, result.artifact);
        Object.assign(result, await inspectArtifact(artifact));
        if (signal?.aborted) throw new Error("package smoke interrupted");
        await check({ root, pkg, manifest, kind, artifact, directory, checks: result.checks, signal });
        result.passed = true;
      } catch (error) {
        result.failure = error.message;
        if (error.preserveScratch) {
          retainedScratch = true; result.retainedScratch = directory;
          if (error.retainedRuntime) result.retainedRuntime = error.retainedRuntime;
        }
      }
      finally {
        try { if (!result.retainedScratch) fs.rmSync(directory, { recursive: true, force: true }); }
        catch (error) { result.passed = false; result.failure = [result.failure, `scratch cleanup: ${error.message}`].filter(Boolean).join("; "); }
        results.push(result); output(result);
      }
    }
  } finally { if (!retainedScratch) fs.rmSync(work, { recursive: true, force: true }); }
  return results;
}

if (require.main === module) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt);
  runSmoke({ signal: controller.signal }).then(results => {
    if (controller.signal.aborted || results.some(result => !result.passed)) process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => {
    process.off("SIGINT", interrupt); process.off("SIGTERM", interrupt);
  });
}

module.exports = { EXPECTED_SHORTCUTS, artifactName, discoverRuntime, inspectArtifact, manifestValue, removeRuntime,
  packageEntrypoint, packageNames, prepareCiSandbox, runSmoke, runtimeInstallation, settingsPath, stopChild, verifyAppImageLauncher, verifyDefaults };

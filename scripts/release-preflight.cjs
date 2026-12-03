// Offline readiness checks for local development and disposable hosted tag jobs.
if (process.type === "renderer") {
  require("electron").ipcRenderer.send("release-preflight-ready", {
    sandboxed: process.sandboxed === true, isolated: process.contextIsolated === true,
  });
} else {
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const path = require("node:path");
  const { spawn, spawnSync } = require("node:child_process");
  const { manifestValue, stopChild } = require("../test/helpers/package-smoke.cjs");
  const root = path.resolve(__dirname, "..");

  function execute(command, args) {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000 });
    assert(!result.error && result.status === 0, `${command} ${args.join(" ")} failed: ${result.error?.message || result.stderr?.trim() || result.status}`);
    return result.stdout.trim();
  }

  function checkEnvironment({ directory = root, dependencies = path.join(directory, "node_modules"), stage = "build",
    nodeVersion = process.versions.node, operatingSystem = fs.readFileSync("/etc/os-release", "utf8"), run = execute } = {}) {
    assert(["test", "build"].includes(stage), "Preflight stage must be test or build");
    const debian = /^ID="?debian"?$/m.test(operatingSystem);
    const hostedUbuntu = /^ID="?ubuntu"?$/m.test(operatingSystem) && /^VERSION_ID="?24\.04"?$/m.test(operatingSystem);
    assert(debian || hostedUbuntu, "Release preflight requires local Debian or hosted Ubuntu 24.04");
    assert.equal(nodeVersion, fs.readFileSync(path.join(directory, ".node-version"), "utf8").trim(), "Node version differs from .node-version");
    const read = name => fs.readFileSync(path.join(directory, name));
    assert(read("package-lock.json").equals(fs.readFileSync(path.join(dependencies, "..", "package-lock.json"))), "Prepared dependency lockfile differs from the release checkout");
    const lock = JSON.parse(read("package-lock.json"));
    const pkg = JSON.parse(read("package.json"));
    for (const name of Object.keys(pkg.devDependencies)) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(dependencies, name, "package.json"))).version,
        lock.packages[`node_modules/${name}`].version, `Prepared dependency differs: ${name}`);
    }
    for (const tool of ["xvfb-run", "xdotool", "dbus-send"]) run("bash", ["-c", `command -v ${tool}`]);
    run("dbus-send", ["--system", "--print-reply", "--reply-timeout=5000", "--dest=org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.GetId"]);
    const versions = { node: nodeVersion, npm: run("npm", ["--version"]), stage };
    if (stage === "test") return versions;
    const manifest = read("packaging/flatpak/release/io.github.specarchitect.specshell.yml").toString();
    const architecture = run("flatpak", ["--default-arch"]);
    assert.equal(architecture, "x86_64", "Release preflight supports the project's x64 packages");
    const branch = manifestValue(manifest, "runtime-version");
    for (const [name, version, scopes] of [
      [manifestValue(manifest, "runtime"), branch, ["--user", "--system"]],
      [manifestValue(manifest, "sdk"), branch, ["--user", "--system"]],
      [manifestValue(manifest, "base"), manifestValue(manifest, "base-version"), ["--user"]],
    ]) {
      const installed = scopes.some(scope => {
        try { return Boolean(run("flatpak", ["info", scope, "--show-location", `${name}/${architecture}/${version}`])); }
        catch { return false; }
      });
      assert(installed, `Missing Flatpak prerequisite: ${name}/${architecture}/${version}${scopes.length === 1 ? " (user installation required)" : ""}`);
    }
    return { ...versions, flatpak: run("flatpak", ["--version"]), flatpakBuilder: run("flatpak-builder", ["--version"]), runtimeBranch: branch };
  }

  async function checkDisplay({ directory = root, dependencies = path.join(directory, "node_modules"),
    launch = spawn, stop = stopChild } = {}) {
    const internal = path.resolve(directory, "../internal"); fs.mkdirSync(internal, { recursive: true });
    const work = fs.mkdtempSync(path.join(internal, "release-preflight-")); fs.chmodSync(work, 0o700);
    let child, descriptor, interrupt;
    try {
      descriptor = fs.openSync(work, "r");
      const environment = { ...process.env, TMPDIR: `/proc/${process.pid}/fd/${descriptor}`,
        XDG_CONFIG_HOME: path.join(work, "config"), XDG_DATA_HOME: path.join(work, "data"), XDG_CACHE_HOME: path.join(work, "cache"),
        XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "" };
      for (const key of ["ELECTRON_RUN_AS_NODE", "ELECTRON_DISABLE_SANDBOX", "NODE_OPTIONS"]) {
        assert(!environment[key], `Unset ${key} before release verification`);
      }
      const electron = require(path.join(dependencies, "electron"));
      await new Promise((resolve, reject) => {
        let output = "", errors = "", finished = false;
        child = launch("xvfb-run", ["-a", electron, __filename], { env: environment, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        const finish = error => {
          if (finished) return;
          finished = true; clearTimeout(timer);
          if (error) reject(error); else resolve();
        };
        const timer = setTimeout(() => finish(new Error(`Display/sandbox preflight did not finish${errors ? ": " + errors : ""}`)), 30000);
        interrupt = () => finish(new Error("Display/sandbox preflight interrupted"));
        process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt);
        child.stdout.on("data", bytes => { output = (output + bytes).slice(-4096); });
        child.stderr.on("data", bytes => { errors = (errors + bytes).slice(-4096); });
        child.once("error", finish);
        child.once("close", code => {
          finish(code === 0 && output.includes("RELEASE_PREFLIGHT_READY") ? undefined : new Error(`Display/sandbox preflight failed: ${errors || code}`));
        });
      });
    } finally {
      try { await stop(child); }
      finally {
        if (interrupt) { process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt); }
        if (descriptor !== undefined) fs.closeSync(descriptor);
      }
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  async function probeRenderer() {
    const { app, BrowserWindow, ipcMain } = require("electron");
    app.setName("specShellPreflight");
    app.setPath("userData", path.join(process.env.XDG_DATA_HOME, "preflight"));
    app.enableSandbox();
    try {
      await app.whenReady();
      let window;
      const ready = new Promise(resolve => ipcMain.once("release-preflight-ready", (event, report) => {
        if (event.sender === window.webContents) resolve(report);
      }));
      window = new BrowserWindow({ show: false, webPreferences: {
        contextIsolation: true, nodeIntegration: false, sandbox: true, preload: __filename,
      } });
      await window.loadURL("data:text/html,<title>Release preflight</title>");
      assert.deepEqual(await ready, { sandboxed: true, isolated: true });
      assert.equal(await window.webContents.executeJavaScript("typeof process"), "undefined");
      console.log("RELEASE_PREFLIGHT_READY");
      app.quit();
    } catch (error) { console.error(error.message); app.exit(1); }
  }

  module.exports = { checkEnvironment, checkDisplay };
  if (require.main === module || (process.versions.electron && path.resolve(process.argv[1] || "") === __filename)) {
    if (process.versions.electron) probeRenderer();
    else (async () => {
      assert(process.argv.length === 2 || process.argv.length === 3, "Usage: release-preflight.cjs [test|build]");
      const versions = checkEnvironment({ stage: process.argv[2] || "build" });
      await checkDisplay();
      console.log(`Release preflight passed: ${JSON.stringify(versions)}; D-Bus/display/sandbox ready`);
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}

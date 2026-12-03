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

  function execute(command, args, options = {}) {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000, ...options });
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    const failure = [result.error?.message, output].filter(Boolean).join("\n") || result.status;
    assert(!result.error && result.status === 0, `${command} ${args.join(" ")} failed: ${failure}`);
    return result.stdout.trim();
  }

  function checkAppStream(directory, run) {
    const internal = path.resolve(directory, "../internal"); fs.mkdirSync(internal, { recursive: true });
    const work = fs.mkdtempSync(path.join(internal, "appstream-preflight-")); fs.chmodSync(work, 0o700);
    const app = "io.github.specarchitect.specshell", files = path.join(work, "files");
    const copy = (source, target) => {
      const destination = path.join(files, "share", target);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(directory, source), destination);
    };
    try {
      copy(`packaging/flatpak/release/${app}.metainfo.xml`, `metainfo/${app}.metainfo.xml`);
      copy(`packaging/flatpak/release/${app}.desktop`, `applications/${app}.desktop`);
      copy("build/icons/icon.svg", `icons/hicolor/scalable/apps/${app}.svg`);
      for (const size of [16, 24, 32, 48, 64, 96, 128, 256, 512]) {
        copy(`build/icons/${size}x${size}.png`, `icons/hicolor/${size}x${size}/apps/${app}.png`);
      }
      run("appstreamcli", ["compose", "--no-net", "--print-report=full", "--prefix=/", "--origin=specshell-preflight",
        `--components=${app}`, `--result-root=${path.join(work, "result")}`, files],
      { env: { ...process.env, TMPDIR: work } });
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }

  function checkEnvironment({ directory = root, dependencies = path.join(directory, "node_modules"), stage = "build",
    nodeVersion = process.versions.node, operatingSystem = fs.readFileSync("/etc/os-release", "utf8"), run = execute } = {}) {
    assert(["test", "build"].includes(stage), "Preflight stage must be test or build");
    const debian = /^ID="?debian"?$/m.test(operatingSystem);
    const hostedUbuntu = /^ID="?ubuntu"?$/m.test(operatingSystem) && /^VERSION_ID="?24\.04"?$/m.test(operatingSystem);
    assert(debian || hostedUbuntu, "Release preflight requires local Debian or hosted Ubuntu 24.04");
    const passed = new Set(), failures = [], findings = [];
    function probe(name, requires, action) {
      const missing = requires.filter(prerequisite => !passed.has(prerequisite));
      if (missing.length) {
        findings.push(`BLOCKED ${name}: requires ${missing.join(", ")}`);
        return;
      }
      try {
        const value = action(); passed.add(name); return value;
      } catch (error) {
        const failure = new Error(`${name}: ${error.message}`);
        failures.push(failure); findings.push(`FAIL ${failure.message}`);
      }
    }
    probe("Node version", [], () => assert.equal(nodeVersion, fs.readFileSync(path.join(directory, ".node-version"), "utf8").trim(), "Node version differs from .node-version"));
    const read = name => fs.readFileSync(path.join(directory, name));
    const pkg = probe("package.json", [], () => {
      const value = JSON.parse(read("package.json"));
      assert(value?.devDependencies && typeof value.devDependencies === "object" && !Array.isArray(value.devDependencies), "Missing dependency declarations");
      return value;
    });
    const lock = probe("package-lock.json", [], () => {
      const value = JSON.parse(read("package-lock.json")); assert(value?.packages, "Missing locked packages"); return value;
    });
    probe("Prepared lockfile", ["package-lock.json"], () => assert(read("package-lock.json").equals(fs.readFileSync(path.join(dependencies, "..", "package-lock.json"))), "Prepared dependency lockfile differs from the release checkout"));
    const installed = [];
    if (passed.has("package.json") && passed.has("package-lock.json")) {
      for (const name of Object.keys(pkg.devDependencies)) {
        installed.push(`Dependency ${name}`);
        probe(`Dependency ${name}`, [], () => assert.equal(JSON.parse(fs.readFileSync(path.join(dependencies, name, "package.json"))).version,
          lock.packages[`node_modules/${name}`].version, `Prepared dependency differs: ${name}`));
      }
    } else findings.push("BLOCKED Installed dependency versions: requires package.json and package-lock.json");
    for (const tool of ["xvfb-run", "xdotool", "dbus-send", ...(stage === "build" ? ["flatpak", "flatpak-builder", "appstreamcli"] : [])]) {
      probe(tool, [], () => run("bash", ["-c", `command -v ${tool}`]));
    }
    probe("System D-Bus", ["dbus-send"], () => run("dbus-send", ["--system", "--print-reply", "--reply-timeout=5000", "--dest=org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.GetId"]));
    probe("Environment overrides", [], () => {
      const overrides = ["ELECTRON_RUN_AS_NODE", "ELECTRON_DISABLE_SANDBOX", "NODE_OPTIONS"].filter(key => process.env[key]);
      assert.equal(overrides.length, 0, `Unset ${overrides.join(", ")} before release verification`);
    });
    const versions = { node: nodeVersion, npm: probe("npm", [], () => run("npm", ["--version"])), stage };
    if (stage === "build") {
      versions.appstream = probe("AppStream version", ["appstreamcli"], () => run("appstreamcli", ["--version"]));
      probe("AppStream composition", ["appstreamcli"], () => checkAppStream(directory, run));
      const manifest = probe("Flatpak manifest", [], () => read("packaging/flatpak/release/io.github.specarchitect.specshell.yml").toString());
      const architecture = probe("Flatpak architecture", ["flatpak"], () => {
        const value = run("flatpak", ["--default-arch"]);
        assert.equal(value, "x86_64", "Release preflight supports the project's x64 packages"); return value;
      });
      const fields = {};
      for (const key of ["runtime", "runtime-version", "sdk", "base", "base-version"]) {
        fields[key] = probe(`Flatpak ${key}`, ["Flatpak manifest"], () => manifestValue(manifest, key));
      }
      for (const [key, versionKey, scopes] of [["runtime", "runtime-version", ["--user", "--system"]],
        ["sdk", "runtime-version", ["--user", "--system"]], ["base", "base-version", ["--user"]]]) {
        probe(`Installed Flatpak ${key}`, ["Flatpak architecture", `Flatpak ${key}`, `Flatpak ${versionKey}`], () => {
          const reference = `${fields[key]}/${architecture}/${fields[versionKey]}`;
          const available = scopes.some(scope => {
            try { return Boolean(run("flatpak", ["info", scope, "--show-location", reference])); }
            catch { return false; }
          });
          assert(available, `Missing Flatpak prerequisite: ${reference}${scopes.length === 1 ? " (user installation required)" : ""}`);
        });
      }
      versions.flatpak = probe("Flatpak version", ["flatpak"], () => run("flatpak", ["--version"]));
      versions.flatpakBuilder = probe("Flatpak builder version", ["flatpak-builder"], () => run("flatpak-builder", ["--version"]));
      versions.runtimeBranch = fields["runtime-version"];
    }
    if (failures.length) {
      const error = new AggregateError(failures, `Release preflight failed:\n${findings.join("\n")}`);
      error.displayReady = ["Node version", "package.json", "package-lock.json", "Prepared lockfile", ...installed,
        "xvfb-run", "System D-Bus", "Environment overrides"].every(name => passed.has(name));
      throw error;
    }
    return versions;
  }

  async function checkPreflight({ display = checkDisplay, ...options } = {}) {
    let versions, failure;
    try { versions = checkEnvironment(options); }
    catch (error) { if (!(error instanceof AggregateError)) throw error; failure = error; }
    if (!failure || failure.displayReady) {
      try { await display(options); }
      catch (error) {
        if (!failure) failure = new AggregateError([], "Release preflight failed:");
        failure.errors.push(error); failure.message += `\nFAIL Display/sandbox: ${error.message}`;
      }
    } else failure.message += "\nBLOCKED Display/sandbox: requires matching Node/dependencies, xvfb-run, system D-Bus and safe environment overrides";
    if (failure) throw failure;
    return versions;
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
        fs.rmSync(work, { recursive: true, force: true });
      }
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

  module.exports = { checkEnvironment, checkDisplay, checkPreflight, execute };
  if (require.main === module || (process.versions.electron && path.resolve(process.argv[1] || "") === __filename)) {
    if (process.versions.electron) probeRenderer();
    else (async () => {
      assert(process.argv.length === 2 || process.argv.length === 3, "Usage: release-preflight.cjs [test|build]");
      const versions = await checkPreflight({ stage: process.argv[2] || "build" });
      console.log(`Release preflight passed: ${JSON.stringify(versions)}; D-Bus/display/sandbox ready`);
    })().catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}

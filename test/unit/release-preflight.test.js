const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const vm = require("node:vm");
const { checkEnvironment, checkDisplay, checkPreflight, execute } = require("../../scripts/release-preflight.cjs");
const root = path.resolve(__dirname, "../..");

function fixture(t) {
  const internal = path.resolve(root, "../internal"); fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "preflight-unit-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const directory = path.join(work, "checkout"), dependencies = path.join(work, "prepared/node_modules");
  fs.mkdirSync(path.join(directory, "packaging/flatpak/release"), { recursive: true });
  fs.mkdirSync(path.join(dependencies, "sample"), { recursive: true });
  fs.mkdirSync(path.join(dependencies, "electron"));
  fs.writeFileSync(path.join(dependencies, "sample/package.json"), JSON.stringify({ version: "1.2.3" }));
  fs.writeFileSync(path.join(dependencies, "electron/index.js"), 'module.exports = "/prepared/electron";');
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ devDependencies: { sample: "^1.2.3" } }));
  fs.writeFileSync(path.join(directory, ".node-version"), process.versions.node + "\n");
  const lock = { packages: { "node_modules/sample": { version: "1.2.3" }, "node_modules/transitive": { version: "1.0.0" } } };
  for (const parent of [directory, path.dirname(dependencies)]) fs.writeFileSync(path.join(parent, "package-lock.json"), JSON.stringify(lock));
  fs.writeFileSync(path.join(directory, "packaging/flatpak/release/io.github.specarchitect.specshell.yml"),
    'runtime: org.example.Platform\nruntime-version: "99.01"\nsdk: org.example.Sdk\nbase: org.example.BaseApp\nbase-version: "99.02"\n');
  for (const name of ["io.github.specarchitect.specshell.metainfo.xml", "io.github.specarchitect.specshell.desktop"]) {
    fs.copyFileSync(path.join(root, "packaging/flatpak/release", name), path.join(directory, "packaging/flatpak/release", name));
  }
  fs.mkdirSync(path.join(directory, "build/icons"), { recursive: true });
  for (const name of ["icon.svg", ...[16,24,32,48,64,96,128,256,512].map(size => `${size}x${size}.png`)]) {
    fs.copyFileSync(path.join(root, "build/icons", name), path.join(directory, "build/icons", name));
  }
  const calls = [];
  const run = (command, args) => {
    calls.push([command, args]);
    if (command === "flatpak" && args[0] === "--default-arch") return "x86_64";
    if (command === "flatpak" && args[0] === "info") return "/prepared/deployment";
    return "prepared-tool-version";
  };
  return { directory, dependencies, operatingSystem: 'ID=debian\nVERSION_ID="13"\n', run, calls };
}

test("importing the shared preflight performs no checks, launches or scratch creation", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const fail=()=>{throw Error('import side effect')};
    const fs=require('node:fs'),child=require('node:child_process');
    for(const key of ['mkdirSync','mkdtempSync','writeFileSync','rmSync']) fs[key]=fail;
    for(const key of ['spawn','spawnSync']) child[key]=fail;
    require('./scripts/release-preflight.cjs');`], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
});

test("failed readiness commands preserve both stdout explanations and stderr diagnostics", () => {
  assert.throws(() => execute(process.execPath, ["-e", 'process.stdout.write("composition explanation"); process.stderr.write("decoder diagnostic"); process.exit(23)']), error => {
    assert.match(error.message, /composition explanation/); assert.match(error.message, /decoder diagnostic/); return true;
  });
});

test("timed-out readiness commands retain the execution error and both captured streams", () => {
  assert.throws(() => execute(process.execPath, ["-e", 'console.log("stdout before timeout"); console.error("stderr before timeout"); setInterval(() => {}, 1000)'], { timeout: 1000 }), error => {
    assert.match(error.message, /ETIMEDOUT/);
    assert.match(error.message, /stdout before timeout/); assert.match(error.message, /stderr before timeout/); return true;
  });
});

test("preflight checks declared dependencies, real D-Bus readiness and manifest-derived runtime references without installs", t => {
  const input = fixture(t), result = checkEnvironment(input);
  assert.equal(result.node, process.versions.node); assert.equal(result.runtimeBranch, "99.01");
  assert(input.calls.some(([command, args]) => command === "dbus-send" && args.includes("org.freedesktop.DBus.GetId")));
  assert.deepEqual(input.calls.filter(([command, args]) => command === "flatpak" && args[0] === "info").map(([, args]) => args.at(-1)),
    ["org.example.Platform/x86_64/99.01", "org.example.Sdk/x86_64/99.01", "org.example.BaseApp/x86_64/99.02"]);
  assert(!input.calls.some(([, args]) => args.includes("install") || args.includes("update")));
});

for (const fault of ["node", "system", "lock", "dependency"]) test(`environment drift fails while safe independent checks finish (${fault})`, t => {
  const input = fixture(t);
  if (fault === "node") input.nodeVersion = "0.0.1";
  if (fault === "system") input.operatingSystem = "ID=other\n";
  if (fault === "lock") {
    const lock = JSON.parse(fs.readFileSync(path.join(input.directory, "package-lock.json")));
    lock.packages["node_modules/transitive"].version = "2.0.0";
    fs.writeFileSync(path.join(input.directory, "package-lock.json"), JSON.stringify(lock));
  }
  if (fault === "dependency") fs.writeFileSync(path.join(input.dependencies, "sample/package.json"), '{"version":"2.0.0"}');
  assert.throws(() => checkEnvironment(input), /differs|Debian/);
  if (fault === "system") assert.equal(input.calls.length, 0);
  else assert(input.calls.some(([command]) => command === "npm"));
});

test("preflight collects concurrent prerequisite failures before blocking a dependent display", async t => {
  const input = fixture(t), normal = input.run;
  input.nodeVersion = "0.0.1";
  fs.writeFileSync(path.join(input.dependencies, "sample/package.json"), '{"version":"2.0.0"}');
  input.run = (command, args) => {
    if (command === "dbus-send") throw Error("system D-Bus unavailable");
    if (command === "flatpak" && args[0] === "info") throw Error("not installed");
    return normal(command, args);
  };
  await assert.rejects(checkPreflight({ ...input, display: () => assert.fail("dependent display must not launch") }), error => {
    assert(error instanceof AggregateError); assert.equal(error.errors.length, 6);
    for (const finding of ["Node version differs", "Prepared dependency differs: sample", "system D-Bus unavailable",
      "org.example.Platform/x86_64/99.01", "org.example.Sdk/x86_64/99.01", "org.example.BaseApp/x86_64/99.02", "BLOCKED Display/sandbox"]) {
      assert(error.message.includes(finding), finding);
    }
    return true;
  });
});

test("missing tools block their probes without hiding independent failures", async t => {
  const input = fixture(t), normal = input.run;
  let displays = 0;
  input.run = (command, args) => {
    if (command === "bash" && ["command -v xvfb-run", "command -v dbus-send", "command -v flatpak"].includes(args.at(-1))) throw Error("tool missing");
    return normal(command, args);
  };
  await assert.rejects(checkPreflight({ ...input, display: async () => { displays++; } }), error => {
    for (const finding of ["FAIL xvfb-run", "FAIL dbus-send", "FAIL flatpak", "BLOCKED System D-Bus", "BLOCKED Flatpak architecture", "BLOCKED Installed Flatpak sdk", "BLOCKED Display/sandbox"]) {
      assert(error.message.includes(finding), finding);
    }
    return true;
  });
  assert.equal(displays, 0, "A missing display prerequisite must prevent launching its probe");
  assert(!input.calls.some(([command]) => command === "dbus-send" || command === "flatpak"));
  assert(input.calls.some(([command]) => command === "flatpak-builder"));
});

test("independent display failure is collected alongside missing Flatpak prerequisites", async t => {
  const input = fixture(t), normal = input.run;
  let displays = 0;
  input.run = (command, args) => {
    if (command === "flatpak" && args[0] === "info") throw Error("not installed");
    return normal(command, args);
  };
  await assert.rejects(checkPreflight({ ...input, display: async () => { displays++; throw Error("display unavailable"); } }), error => {
    assert.equal(error.errors.length, 4);
    assert.match(error.message, /Installed Flatpak runtime/); assert.match(error.message, /Installed Flatpak sdk/);
    assert.match(error.message, /Installed Flatpak base/); assert.match(error.message, /FAIL Display\/sandbox: display unavailable/);
    return true;
  });
  assert.equal(displays, 1);
});

test("invalid package metadata blocks dependent checks but not tool and service checks", async t => {
  const input = fixture(t);
  fs.writeFileSync(path.join(input.directory, "package.json"), "null");
  fs.writeFileSync(path.join(input.directory, "package-lock.json"), "not JSON");
  await assert.rejects(checkPreflight({ ...input, display: () => assert.fail("must not launch") }), error => {
    assert.match(error.message, /FAIL package.json/); assert.match(error.message, /FAIL package-lock.json/);
    assert.match(error.message, /BLOCKED Installed dependency versions/); assert.match(error.message, /BLOCKED Display\/sandbox/);
    return true;
  });
  assert(input.calls.some(([command]) => command === "dbus-send"));
});

test("a passing preflight checks the display once and returns the collected versions", async t => {
  let displays = 0;
  const result = await checkPreflight({ ...fixture(t), display: async () => { displays++; } });
  assert.equal(displays, 1); assert.equal(result.runtimeBranch, "99.01");
});

test("build preflight composes the actual public metadata and icons offline and removes all owned staging", t => {
  const input = fixture(t), normal = input.run;
  let composed = 0, work;
  input.run = (command, args, options) => {
    if (command === "appstreamcli" && args[0] === "compose") {
      composed++; work = options.env.TMPDIR;
      assert(args.includes("compose") && args.includes("--no-net") && args.includes("--print-report=full"));
      assert(!args.some(value => value.includes("icon-policy")), "Default HiDPI requirements must not be weakened");
      const staged = path.join(args.at(-1), "share");
      assert.equal(fs.readFileSync(path.join(staged, "metainfo/io.github.specarchitect.specshell.metainfo.xml"), "utf8"),
        fs.readFileSync(path.join(root, "packaging/flatpak/release/io.github.specarchitect.specshell.metainfo.xml"), "utf8"));
      assert(fs.existsSync(path.join(staged, "applications/io.github.specarchitect.specshell.desktop")));
      assert.equal(fs.readFileSync(path.join(staged, "icons/hicolor/scalable/apps/io.github.specarchitect.specshell.svg"), "utf8"),
        fs.readFileSync(path.join(root, "build/icons/icon.svg"), "utf8"));
      for (const size of [16,24,32,48,64,96,128,256,512]) assert(fs.existsSync(path.join(staged, `icons/hicolor/${size}x${size}/apps/io.github.specarchitect.specshell.png`)));
      assert.equal(fs.statSync(work).mode & 0o777, 0o700);
    }
    return normal(command, args);
  };
  assert.equal(checkEnvironment(input).appstream, "prepared-tool-version");
  assert.equal(composed, 1); assert(!fs.existsSync(work));
});

test("composition failure does not hide independent SDK failures and always removes its staging", t => {
  const input = fixture(t), normal = input.run;
  let work;
  input.run = (command, args, options) => {
    if (command === "appstreamcli" && args[0] === "compose") { work = options.env.TMPDIR; throw Error("SVG decoder unavailable: file-read-error"); }
    if (command === "flatpak" && args[0] === "info") throw Error("not installed");
    return normal(command, args);
  };
  assert.throws(() => checkEnvironment(input), error => {
    for (const text of ["SVG decoder unavailable", "Installed Flatpak runtime", "Installed Flatpak sdk", "Installed Flatpak base"]) assert(error.message.includes(text), text);
    assert.equal(error.errors.length, 4); return true;
  });
  assert(!fs.existsSync(work));
});

test("missing AppStream command blocks composition but not independent SDK checks", t => {
  const input = fixture(t), normal = input.run;
  let compositions = 0;
  input.run = (command, args) => {
    if (command === "bash" && args.at(-1) === "command -v appstreamcli") throw Error("appstreamcli missing");
    if (command === "appstreamcli") compositions++;
    return normal(command, args);
  };
  assert.throws(() => checkEnvironment(input), /BLOCKED AppStream composition/);
  assert.equal(compositions, 0); assert(!fs.existsSync(path.resolve(input.directory, "../internal")));
  assert(input.calls.some(([command, args]) => command === "flatpak" && args[0] === "info"));
});

test("missing composition inputs fail visibly and remove partially staged public assets", t => {
  const input = fixture(t);
  fs.unlinkSync(path.join(input.directory, "build/icons/icon.svg"));
  assert.throws(() => checkEnvironment(input), /AppStream composition:.*ENOENT/);
  assert.deepEqual(fs.readdirSync(path.resolve(input.directory, "../internal")), []);
  assert(!input.calls.some(([command, args]) => command === "appstreamcli" && args[0] === "compose"));
});

for (const fault of ["dbus", "runtime", "sdk", "base"]) test(`missing prerequisite fails without installation or service repair (${fault})`, t => {
  const input = fixture(t), normal = input.run;
  const missing = { runtime: "org.example.Platform", sdk: "org.example.Sdk", base: "org.example.BaseApp" }[fault];
  input.run = (command, args) => {
    if (fault === "dbus" && command === "dbus-send") throw Error("system D-Bus unavailable");
    if (command === "flatpak" && args[0] === "info" && args.at(-1).startsWith(missing + "/")) throw Error("not installed");
    return normal(command, args);
  };
  assert.throws(() => checkEnvironment(input), /D-Bus unavailable|Missing Flatpak prerequisite/);
});

test("user-scope BaseApp is required even if a system copy exists", t => {
  const input = fixture(t), normal = input.run;
  input.run = (command, args) => {
    if (command === "flatpak" && args[0] === "info" && args.at(-1).startsWith("org.example.BaseApp/")) {
      assert(args.includes("--user"), "must not accept the system-owned BaseApp"); throw Error("not installed");
    }
    return normal(command, args);
  };
  assert.throws(() => checkEnvironment(input), /user installation required/);
});

for (const ready of [true, false]) test(`display probe uses isolated data and cleans its process group and profile (ready: ${ready})`, async t => {
  const input = fixture(t);
  let environment, stopped = false;
  const launch = (command, args, options) => {
    assert.equal(command, "xvfb-run"); assert.deepEqual(args.slice(0, 2), ["-a", "/prepared/electron"]);
    assert(!args.some(value => value.includes("--no-sandbox") || value.includes("--remote-debugging")));
    assert.equal(options.detached, true); environment = options.env;
    assert(fs.existsSync(path.dirname(environment.XDG_CONFIG_HOME)));
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    queueMicrotask(() => { child.stdout.emit("data", ready ? "RELEASE_PREFLIGHT_READY\n" : ""); child.emit("close", 0); });
    return child;
  };
  const result = checkDisplay({ ...input, launch, stop: async () => { stopped = true; } });
  if (ready) await result; else await assert.rejects(result, /Display\/sandbox preflight failed/);
  assert(stopped); assert(!fs.existsSync(path.dirname(environment.XDG_CONFIG_HOME)));
});

test("hosted preparation installs locked dependencies before the shared check without linking local dependencies", () => {
  const script = fs.readFileSync(path.join(root, "scripts/prepare-release-env.sh"), "utf8");
  const check = script.indexOf("release-preflight.cjs"), install = script.indexOf("npm ci --ignore-scripts");
  assert(check >= 0 && install >= 0 && install < check);
  assert.doesNotMatch(script, /ln -s|SPECSHELL_NODE_MODULES|SPECSHELL_LIVE_PROFILE|npm test|--no-sandbox/);
});

test("Debian 13 job containers support test preflight without requiring Flatpak SDKs", t => {
  const input = fixture(t);
  const result = checkEnvironment({ ...input, stage: "test" });
  assert.equal(result.stage, "test");
  assert(!input.calls.some(([command]) => ["flatpak", "flatpak-builder", "appstreamcli"].includes(command)));
});

test("unsupported hosted OS versions and unknown preflight stages are rejected", t => {
  const input = fixture(t);
  for (const operatingSystem of ['ID=ubuntu\nVERSION_ID="24.04"\n', 'ID=debian\nVERSION_ID="12"\n']) {
    assert.throws(() => checkEnvironment({ ...input, operatingSystem }), /Debian 13/);
  }
  assert.throws(() => checkEnvironment({ ...input, stage: "other" }), /stage/);
  assert.equal(input.calls.length, 0);
});

test("the renderer probe starts under Electron's default-app loader", () => {
  const filename = path.join(root, "scripts/release-preflight.cjs"), requireHelper = createRequire(filename);
  let started = false;
  const load = name => name !== "electron" ? requireHelper(name) : { app: {
    setName: () => {}, setPath: () => {}, enableSandbox: () => {},
    whenReady: () => { started = true; return new Promise(() => {}); },
  } };
  load.main = {};
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    __filename: filename, __dirname: path.dirname(filename), require: load, module: { exports: {} },
    process: { type: "browser", versions: { electron: "test-version" }, argv: ["electron", filename], env: { XDG_DATA_HOME: "/isolated-probe/data" } },
  });
  assert(started);
});

test("a failed display launch still removes its private profile", async t => {
  const input = fixture(t);
  await assert.rejects(checkDisplay({ ...input, launch: () => { throw Error("display launch unavailable"); }, stop: async () => {} }), /display launch unavailable/);
  assert.deepEqual(fs.readdirSync(path.resolve(input.directory, "../internal")), []);
});

test("display cleanup removes the private profile even when stopping its child fails", async t => {
  const input = fixture(t);
  await assert.rejects(checkDisplay({ ...input, launch: () => { throw Error("launch unavailable"); },
    stop: async () => { throw Error("stop failed"); } }), /stop failed/);
  assert.deepEqual(fs.readdirSync(path.resolve(input.directory, "../internal")), []);
});

test("sandbox-bypassing environment overrides fail before launching Electron", async t => {
  const input = fixture(t), previous = process.env.ELECTRON_DISABLE_SANDBOX;
  process.env.ELECTRON_DISABLE_SANDBOX = "1";
  try {
    await assert.rejects(checkDisplay({ ...input, launch: () => assert.fail("must not launch"), stop: async () => {} }), /Unset ELECTRON_DISABLE_SANDBOX/);
  } finally {
    if (previous === undefined) delete process.env.ELECTRON_DISABLE_SANDBOX;
    else process.env.ELECTRON_DISABLE_SANDBOX = previous;
  }
  assert.deepEqual(fs.readdirSync(path.resolve(input.directory, "../internal")), []);
});

test("interrupted probes clean their process group/profile and restore signal listeners", async t => {
  const input = fixture(t), before = process.listenerCount("SIGTERM");
  let stopped = false;
  await assert.rejects(checkDisplay({ ...input, stop: async () => { stopped = true; }, launch: () => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    queueMicrotask(() => process.emit("SIGTERM"));
    return child;
  } }), /preflight interrupted/);
  assert(stopped); assert.equal(process.listenerCount("SIGTERM"), before);
  assert.deepEqual(fs.readdirSync(path.resolve(input.directory, "../internal")), []);
});

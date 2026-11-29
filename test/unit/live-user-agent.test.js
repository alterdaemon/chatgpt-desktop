const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { observeLiveUserAgent, readLiveUserAgentMode } = require("../helpers/live-user-agent");

const configRoot = "/isolated/config";
const versions = { chrome: "123.4.5.6", electron: "99.8.7" };
const browser = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/123.4.5.6 Safari/537.36";
const native = browser + " specShell/2.0.0 Electron/99.8.7";

function mockSettings(t, read) {
  return t.mock.method(fs, "readFileSync", (filename, encoding) => {
    assert.equal(filename, path.join(configRoot, "specshell", "settings.json"));
    assert.equal(encoding, "utf8");
    return read();
  });
}

function harness(t, mode, runtimeVersions = versions, { nativeAgent = native, observer = observeLiveUserAgent } = {}) {
  let source = JSON.stringify({ userAgentMode: mode, unrelated: "private-settings" });
  const reads = mockSettings(t, () => source);
  const app = new EventEmitter();
  app.userAgentFallback = nativeAgent;
  const switches = new Set();
  app.commandLine = { hasSwitch: name => switches.has(name) };
  const state = { window: nativeAgent, session: nativeAgent, navigator: nativeAgent, debugger: false };
  let listener;
  const wc = {
    getUserAgent: () => state.window,
    session: {
      getUserAgent: () => state.session,
      protocol: { handle: () => assert.fail("Identity observation must not replace the usage protocol handler.") },
      webRequest: {
        onBeforeSendHeaders: (filter, callback) => {
          assert.equal(listener, undefined, "Install exactly one header observer.");
          assert.equal(JSON.stringify(filter), JSON.stringify({ urls: ["https://chatgpt.com/*"] }));
          listener = callback;
        },
      },
    },
    debugger: { isAttached: () => state.debugger },
    executeJavaScript: async (script, userGesture) => {
      assert.equal(userGesture, true);
      return vm.runInNewContext(script, { navigator: { userAgent: state.navigator } });
    },
  };
  const identity = observer(app, configRoot, runtimeVersions);
  assert.equal(listener, undefined);
  app.emit("browser-window-created", {}, { webContents: wc });
  assert.equal(typeof listener, "function", "Install before simulating main.js agent selection and navigation.");
  const expected = mode === "native" ? nativeAgent : browser;
  const select = (agent = expected) => {
    app.userAgentFallback = agent;
    state.window = state.session = state.navigator = agent;
  };
  select();
  return {
    app, state, switches, reads, wc, select,
    setSource: value => { source = value; },
    verify: () => identity.verify(wc),
    send(headers = { "User-Agent": expected }) {
      const details = { requestHeaders: headers, url: "https://chatgpt.com/private-test-path" };
      let callbacks = 0;
      listener(details, response => { assert.equal(JSON.stringify(response), "{}"); callbacks++; });
      assert.equal(callbacks, 1);
      assert.equal(details.requestHeaders, headers, "Never replace request headers.");
    },
  };
}

test("reads only the persisted app mode and normalizes absent, malformed and unknown settings", t => {
  let source;
  mockSettings(t, () => {
    if (source === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return source;
  });
  for (const [value, expected] of [
    [undefined, "browser"], ["{", "browser"], ["null", "browser"], ["[]", "browser"],
    ["{}", "browser"], ['{"userAgentMode":"browser"}', "browser"],
    ['{"userAgentMode":"native"}', "native"], ['{"userAgentMode":" native "}', "browser"],
    ['{"userAgentMode":true}', "browser"], ['{"userAgentMode":"other"}', "browser"],
    ['{"userAgentMode":{"private":"settings"}}', "browser"],
  ]) {
    source = value;
    assert.equal(readLiveUserAgentMode(configRoot), expected);
  }
});

test("unreadable settings fail closed with a fixed error instead of silently substituting browser mode", t => {
  mockSettings(t, () => { throw Object.assign(new Error("private-path"), { code: "EACCES" }); });
  assert.throws(() => readLiveUserAgentMode(configRoot), { message: "Live identity could not read app settings." });
  assert.throws(() => readLiveUserAgentMode(undefined), { message: "Live identity requires an isolated config root." });
});

for (const mode of ["browser", "native"]) {
  test(`${mode} live evidence compares the original runtime identity, actual headers and all active scopes`, async t => {
    const flow = harness(t, mode);
    // Merely matching navigator/window/session cannot stand in for HTTP evidence.
    let report = await flow.verify();
    assert.equal(report.firstRequestObserved, false);
    assert.equal(report.verified, false);
    flow.send();
    report = await flow.verify();
    assert.deepEqual(report, {
      mode, nativeRuntimeIdentity: true, debuggerDetached: true,
      appFallbackMatches: true, windowMatches: true, sessionMatches: true, navigatorMatches: true,
      firstRequestObserved: true, firstRequestMatches: true, firstRequestScopesMatch: true,
      requestsMatch: true, observedWindow: true, verified: true,
    });
    flow.setSource(JSON.stringify({ userAgentMode: mode === "native" ? "browser" : "native" }));
    flow.send({ "uSeR-aGeNt": mode === "native" ? native : browser, Cookie: "private-cookie" });
    assert.equal((await flow.verify()).verified, true);
    assert.equal(flow.reads.mock.callCount(), 1, "Expected mode is frozen from launch settings, not later menu edits.");
    const serialized = JSON.stringify(report);
    for (const secret of [native, browser, "private-test-path", "private-cookie", "private-settings"]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.equal(Object.values(report).every(value => value === mode || typeof value === "boolean"), true);
  });
}

test("native preference cannot silently pass with browser identity in every effective scope", async t => {
  const flow = harness(t, "native");
  flow.select(browser);
  flow.send({ "User-Agent": browser });
  const report = await flow.verify();
  for (const key of ["appFallbackMatches", "windowMatches", "sessionMatches", "navigatorMatches",
    "firstRequestMatches", "firstRequestScopesMatch", "requestsMatch", "verified"]) {
    assert.equal(report[key], false, key);
  }
  assert.equal(report.mode, "native");
});

for (const marker of ["specshell", "specShell"]) for (const mode of ["browser", "native"]) {
  test(`${mode} live evidence handles the ${marker} runtime token`, async t => {
    const flow = harness(t, mode, versions, { nativeAgent: browser + ` ${marker}/2.0.0 Electron/99.8.7` });
    flow.send();
    assert.equal((await flow.verify()).verified, true);
  });
}

for (const marker of ["specshell", "specShell"]) {
  test(`independently rejects ${marker} even when a broken normalizer and all scopes agree`, async t => {
    const observer = vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../helpers/live-user-agent.js"), "utf8") + "\nmodule.exports.observeLiveUserAgent;", {
      module: { exports: {} },
      require: name => name === "../../app-logic" ? {
        ...require("../../app-logic"), getBrowserUserAgent: agent => agent.replace(/\sElectron\/\S+/gi, ""),
      } : require(name),
    });
    const leaked = browser + ` ${marker}/2.0.0`;
    const flow = harness(t, "browser", versions, { nativeAgent: leaked + " Electron/99.8.7", observer });
    flow.select(leaked);
    flow.send({ "User-Agent": leaked });
    const report = await flow.verify();
    assert.equal(report.nativeRuntimeIdentity, true);
    assert.equal(report.firstRequestObserved, true);
    for (const key of ["appFallbackMatches", "windowMatches", "sessionMatches", "navigatorMatches",
      "firstRequestMatches", "firstRequestScopesMatch", "requestsMatch", "verified"]) assert.equal(report[key], false, key);
  });
}

for (const firstHeaders of [{}, { "User-Agent": "wrong-first-agent" }]) {
  test("missing or wrong initial HTTP identity remains a failure after later matching requests", async t => {
    const flow = harness(t, "browser");
    flow.send(firstHeaders);
    flow.send();
    const report = await flow.verify();
    assert.equal(report.firstRequestObserved, true);
    assert.equal(report.firstRequestMatches, false);
    assert.equal(report.requestsMatch, false);
    assert.equal(report.verified, false);
  });
}

test("a later wrong HTTP identity cannot be hidden by a correct first request or final page", async t => {
  const flow = harness(t, "native");
  flow.send();
  flow.send({ "User-Agent": browser });
  flow.send();
  const report = await flow.verify();
  assert.equal(report.firstRequestMatches, true);
  assert.equal(report.navigatorMatches, true);
  assert.equal(report.requestsMatch, false);
  assert.equal(report.verified, false);
});

test("initial scope disagreement cannot be hidden by repairing scopes after navigation", async t => {
  const flow = harness(t, "native");
  flow.state.session = browser;
  flow.send();
  flow.select();
  const report = await flow.verify();
  assert.equal(report.sessionMatches, true);
  assert.equal(report.firstRequestScopesMatch, false);
  assert.equal(report.verified, false);
});

for (const [scope, flag] of [["window", "windowMatches"], ["session", "sessionMatches"], ["navigator", "navigatorMatches"]]) {
  test(`detects independent ${scope} identity drift after readiness`, async t => {
    const flow = harness(t, "native");
    flow.send();
    flow.state[scope] = browser;
    const report = await flow.verify();
    assert.equal(report[flag], false);
    assert.equal(report.verified, false);
  });
}

test("detects application fallback drift and debugger attachment without changing either", async t => {
  const flow = harness(t, "browser");
  flow.send();
  flow.app.userAgentFallback = native;
  assert.equal((await flow.verify()).appFallbackMatches, false);
  flow.select();
  for (const name of ["remote-debugging-port", "remote-debugging-pipe", "inspect", "inspect-brk"]) {
    flow.switches.add(name);
    assert.equal((await flow.verify()).debuggerDetached, false);
    assert.equal((await flow.verify()).verified, false);
    flow.switches.delete(name);
  }
  flow.state.debugger = true;
  assert.equal((await flow.verify()).debuggerDetached, false);
  assert.equal((await flow.verify()).verified, false);
});

test("does not accept runtime version prefixes as the actual runtime version", async t => {
  const flow = harness(t, "native", { chrome: "123.4.5", electron: "99.8" });
  flow.send();
  const report = await flow.verify();
  assert.equal(report.nativeRuntimeIdentity, false);
  assert.equal(report.verified, false);
});

test("user-agent fixture creates a missing scratch parent and removes only its own fixture", () => {
  const source = fs.readFileSync(path.join(__dirname, "../integration/user-agent.electron.spec.js"), "utf8");
  const start = source.indexOf("function instrument(");
  const end = source.indexOf("\nasync function serverFixture(", start);
  assert.ok(start >= 0 && end > start, "The fixture instrumentation must retain a testable source boundary.");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-user-agent-fixture-"));
  try {
    const projectRoot = path.join(temporary, "codebase");
    const internal = path.join(temporary, "internal");
    fs.mkdirSync(projectRoot);
    assert.equal(fs.existsSync(internal), false, "Start with a cold scratch parent, as in a clean checkout.");
    const instrument = vm.runInNewContext(`${source.slice(start, end)}; instrument;`, { fs, path, projectRoot });
    const fixture = instrument();
    const root = path.dirname(fixture.entry);
    assert.equal(fs.statSync(internal).isDirectory(), true);
    assert.equal(path.dirname(root), internal);
    assert.match(path.basename(root), /^performance-fixture-/);
    assert.equal(path.basename(fixture.entry), "main.js");
    assert.equal(fs.statSync(fixture.entry).isFile(), true);
    fixture.remove();
    assert.equal(fs.existsSync(root), false);
    assert.equal(fs.existsSync(internal), true, "Cleanup must preserve the shared scratch parent.");
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("the first window-fixture failure emits bounded structural evidence before cleanup", async () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../integration/windows.electron.spec.js"), "utf8");
  const start = source.indexOf("async function withApp(");
  const end = source.indexOf("\nfunction sessionPolicies(", start);
  assert(start > 0 && end > start);
  const events = [], logs = [];
  const window = { id: 7, isVisible: () => true, isFocused: () => true, isFullScreen: () => false,
    webContents: { isLoading: () => false, isDestroyed: () => false } };
  const BrowserWindow = { getFocusedWindow: () => window, getAllWindows: () => [window] };
  const app = { firstWindow: async () => ({ waitForURL: async () => {} }),
    evaluate: async callback => callback({ BrowserWindow }), close: async () => events.push("app") };
  const state = { windowEvents: [{ event: "focus", id: 7 }], fullscreen: [], failedLoads: [] };
  const withApp = vm.runInNewContext(`(${source.slice(start, end)})`, {
    startFixtureServer: async () => ({ url: "http://127.0.0.1:1234/", close: async () => events.push("server") }),
    createProfile: () => ({ remove: () => events.push("profile") }), instrument: () => "fixture-entry",
    launchApp: async () => app, ready: async () => {}, windowId: async () => 7,
    global: { __windowsFixture: state }, __fixtureMenuDispatches: [{ label: "Full Screen", ownerId: null, focusedId: 7 }],
    console: { error: message => { logs.push(message); events.push("diagnostic"); } },
  });
  await assert.rejects(withApp("fixture.html", {}, async () => { throw new Error("original assertion failed"); }), /original assertion failed/);
  assert.deepEqual(events, ["diagnostic", "app", "server", "profile"]);
  assert.equal(logs.length, 1);
  assert(logs[0].startsWith("WINDOWS_FIXTURE_STATE "));
  const result = JSON.parse(logs[0].slice("WINDOWS_FIXTURE_STATE ".length));
  assert.equal(result.focusedId, 7);
  assert.deepEqual(result.menuDispatches, [{ label: "Full Screen", ownerId: null, focusedId: 7 }]);
  assert.deepEqual(result.events, state.windowEvents);
  assert.doesNotMatch(logs[0], /http|fixture-entry|original assertion/);
});

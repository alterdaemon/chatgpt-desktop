const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { COMPOSER_SELECTOR, inspectLiveReadiness } = require("../helpers/live-composer");
const { findLiveMessages } = require("../helpers/live-message");

test("readiness distinguishes a challenge, an explicit login and a signed-in composer", () => {
  for (const [composer, sidebar, title, login, expected] of [
    [false, false, "Just a moment...", false, "challenge"],
    [true, true, "ChatGPT", true, "signInRequired"],
    [true, true, "ChatGPT", false, "ready"],
    [true, true, "Just a moment", false, "ready"],
  ]) {
    const element = textContent => ({ textContent, getBoundingClientRect: () => ({ width: 100, height: 30 }) });
    const state = vm.runInNewContext(`(${inspectLiveReadiness})(${JSON.stringify(COMPOSER_SELECTOR)})`, {
      location: { hostname: "chatgpt.com" },
      document: {
        title,
        querySelector: selector => selector === "#app-shell-sidebar" && sidebar ? {} : null,
        querySelectorAll: selector => selector === COMPOSER_SELECTOR ? (composer ? [element("")] : []) : (login ? [element("Log in")] : []),
      },
    });
    assert.equal(state[expected], true);
    assert.equal(Object.values(state).every(value => typeof value === "boolean"), true);
  }
});

test("reply detection never accepts the user's echoed smoke marker", () => {
  const user = { textContent: "Reply with exactly LIVE_SMOKE_OK and no other text." };
  const heading = { textContent: "You said:" };
  const document = {
    querySelectorAll: selector => selector.includes("data-message-author-role='user'") ? [user]
      : selector.startsWith("h1") ? [heading] : [],
  };
  assert.equal(vm.runInNewContext(`(${findLiveMessages})().length`, { document }), 0);
  assert.equal(vm.runInNewContext(`(${findLiveMessages})("user").length`, { document }), 1);
});

test("reply detection supports both signed-in role markers and the labeled reply fallback", () => {
  const reply = { textContent: "LIVE_SMOKE_OK" };
  const document = { querySelectorAll: selector => selector.includes("data-message-author-role='assistant'") ? [reply] : [] };
  assert.equal(vm.runInNewContext(`(${findLiveMessages})()[0]`, { document }), reply);
  const heading = { textContent: "ChatGPT said:", parentElement: reply };
  reply.querySelector = () => ({});
  reply.contains = other => other === heading;
  document.body = {};
  document.querySelectorAll = selector => selector.startsWith("h1") ? [heading] : [];
  assert.equal(vm.runInNewContext(`(${findLiveMessages})()[0]`, { document }), reply);
});

test("rich reply detection scopes an assistant heading to its own message, never the user turn", () => {
  const unit = { textContent: "LIVE_SMOKE_OK", querySelector: () => null };
  const heading = { closest: () => unit, textContent: "Assistant" };
  const document = { querySelectorAll: () => [heading] };
  assert.equal(vm.runInNewContext(`(${findLiveMessages})()[0]`, { document }), unit);
  unit.querySelector = () => ({});
  assert.equal(vm.runInNewContext(`(${findLiveMessages})()[0]`, { document }), heading);
});

const settingsSource = fs.readFileSync(path.join(__dirname, "../helpers/live-settings-main.js"), "utf8");
const sidebarStart = settingsSource.indexOf("function inspectSidebarNavigation(");
const sidebarEnd = settingsSource.indexOf("\nlet primaryWindow;", sidebarStart);
assert.ok(sidebarStart >= 0 && sidebarEnd > sidebarStart);

for (const [action, placement] of [["projects", "rail"], ["projects", "menu"], ["projects", "heading"], ["schedule", "rail"]]) test(`live ${action} audit recognizes ${placement} without substituting a section toggle`, () => {
  const listeners = new Set();
  const rect = { width: 100, height: 30, top: 10, left: 10, bottom: 40, right: 110 };
  let destinationVisible = false;
  const destination = action === "projects" ? "builtin:projects" : "builtin:automations";
  const control = {
    id: placement === "menu" ? `fixture-${destination}` : "", disabled: false, parentElement: null,
    getBoundingClientRect: () => rect,
    getAttribute: name => name === "data-sidebar-destination" && placement === "rail" ? destination : null,
    hasAttribute: () => false,
    matches: () => true,
    closest: () => placement === "menu" ? {} : null,
  };
  const reports = vm.runInNewContext(`${settingsSource.slice(sidebarStart, sidebarEnd)}
    const before = inspectSidebarNavigation(${JSON.stringify(action)}, true);
    showDestination();
    [before, inspectSidebarNavigation(${JSON.stringify(action)}, false, true)]`, {
    window: {}, innerHeight: 800, innerWidth: 1280,
    showDestination: () => { destinationVisible = true; },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    document: { querySelectorAll: query => query.includes("data-app-navigation-rail") ? [control]
      : query === "h1" && destinationVisible && placement !== "heading" ? [{ textContent: action === "projects" ? "Projects" : "Scheduled", getBoundingClientRect: () => rect }] : [], elementFromPoint: () => control,
      addEventListener: (_name, listener) => listeners.add(listener), removeEventListener: (_name, listener) => listeners.delete(listener) },
  });
  assert.equal(reports.every(report => report.available), placement !== "heading");
  assert.equal(reports[0].surfaceReady, false);
  assert.equal(reports[1].surfaceReady, placement !== "heading");
  assert.equal(listeners.size, 0, "The audit removes all temporary control listeners.");
});

const resetStart = settingsSource.indexOf('        if (mode === "menu") {');
const resetEnd = settingsSource.indexOf("\n        await wc.executeJavaScript", resetStart);
assert.ok(resetStart >= 0 && resetEnd > resetStart, "The between-check Settings reset must retain a testable source boundary.");

for (const { name, home, composer } of [
  { name: "reaches home with single-entry history", home: true, composer: true },
  { name: "fails when the New Chat reset is unavailable", home: false, composer: false },
  { name: "rejects home without a composer", home: true, composer: false },
  { name: "rejects a composer outside home", home: false, composer: true },
]) test(`Settings reset ${name}`, async () => {
  const actions = [], exits = [];
  const result = {};
  let backCalls = 0;
  let state = { home: false, composer: false };
  const history = { length: 1, back() { backCalls++; } };
  const completed = await vm.runInNewContext(`(async () => {
    ${settingsSource.slice(resetStart, resetEnd)}
    return true;
  })()`, {
    mode: "menu", result,
    wc: { executeJavaScript: async source => vm.runInNewContext(source, { history }) },
    press: async (key, modifiers) => {
      actions.push({ key, modifiers: [...modifiers] });
      state = { home, composer };
    },
    waitFor: async predicate => {
      // A route alone or an editor elsewhere must not end the readiness wait.
      for (const sample of [{ home: true, composer: false }, { home: false, composer: true }, state]) {
        if (predicate(sample)) return sample;
      }
      return state;
    },
    finish: code => exits.push(code),
  });
  assert.deepEqual(actions, [{ key: "O", modifiers: ["control", "shift"] }]);
  assert.equal(history.length, 1);
  assert.equal(backCalls, 0);
  assert.equal(completed, home && composer ? true : undefined);
  assert.deepEqual(exits, home && composer ? [] : [3]);
  assert.equal(result.error, home && composer ? undefined : "new-chat-reset-unavailable");
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../helpers/live-dom-audit-main.js"), "utf8");
const start = source.indexOf("async function auditEdges(");
const end = source.indexOf("\nfunction finish(", start);
assert.ok(start >= 0 && end > start, "The edge helper must retain a testable source boundary.");

test("live audit rejects retained offscreen or non-interactive transcripts", () => {
  const begin = source.indexOf("function activeTranscript()");
  const finish = source.indexOf("\nasync function switchConversation", begin);
  assert.ok(begin >= 0 && finish > begin);
  const element = (top, { small = false, inert = false, disabled = false, pointer = "auto" } = {}) => ({
    parentElement: null,
    getBoundingClientRect: () => ({ top, bottom: top + 500, left: 0, right: 500, width: 500, height: small ? 4 : 500 }),
    closest: () => inert ? {} : null,
    hasAttribute: name => name === "disabled" && disabled,
    getAttribute: () => null,
    style: { display: "block", visibility: "visible", opacity: "1", pointerEvents: pointer },
  });
  const current = element(0);
  const candidates = [element(2000), element(-1000), element(0, { small: true }), element(0, { inert: true }), element(0, { disabled: true }), element(0, { pointer: "none" }), current];
  const selected = vm.runInNewContext(source.slice(begin, finish) + "; activeTranscript()", {
    document: { querySelectorAll: () => candidates }, getComputedStyle: element => element.style, innerHeight: 820, innerWidth: 1280,
  });
  assert.equal(selected, current);
});

for (const { name, overflowing, delayed = false } of [
  { name: "makes a short chat overflow", overflowing: false },
  { name: "preserves an already-scrollable layout", overflowing: true },
  { name: "waits for stored turns before choosing the layout", overflowing: true, delayed: true },
]) test(`live edge audit ${name}`, async () => {
  const sizes = [], zooms = [];
  const state = { hydrated: true, scrollable: overflowing, atBottom: true, atTop: false, nativeAvailable: false, clicks: 0, topCalls: 0 };
  const win = { getBounds: () => ({ width: 1280, height: 820 }), setSize: (...args) => { sizes.push(args); state.scrollable = true; }, setBounds() {} };
  const wc = { getOwnerBrowserWindow: () => win, getZoomFactor: () => 1, setZoomFactor: value => zooms.push(value) };
  let pending = false;
  let snapshots = 0;
  const context = {
    activeTranscript() {}, sleep: async () => {},
    run: async (_wc, script) => {
      if (!script.includes("const button =")) return;
      if (delayed && snapshots++ === 0) return { ...state, hydrated: false, scrollable: false };
      return { ...state };
    },
    press: async (_wc, key, modifiers = []) => {
      if (key === "Escape") return;
      if (key === "G" || modifiers.includes("shift")) {
        pending = false; state.atTop = false; state.atBottom = true; state.nativeAvailable = false; state.clicks++;
      } else if (pending) {
        pending = false; state.atTop = true; state.atBottom = false; state.nativeAvailable = true; state.topCalls++;
      } else pending = true;
    },
  };
  const audit = vm.runInNewContext(source.slice(start, end) + "; auditEdges", context);
  const result = await audit(wc, {});
  assert.equal(result.fromExactBottom, true);
  assert.equal(result.nativeClicks, 1);
  assert.equal(result.shiftedNativeClicks, 1);
  assert.deepEqual(sizes, overflowing ? [] : [[1280, 640]]);
  assert.deepEqual(zooms, overflowing ? [1] : [3, 1]);
});

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const vm = require("vm");

// Exercise the real private generator and selection handler without adding a
// test-only API to the code injected into the remote website.
const source = fs.readFileSync(path.join(__dirname, "../../page-modules/vimium-navigation.js"), "utf8");
const marker = "  const controller = new VimiumNavigationController();";
assert.equal(source.split(marker).length, 2);
const context = { window: {} };
vm.runInNewContext(source.replace(marker, `
  globalThis.hintTest = { createHintCodes, handleHintKeydown: VimiumNavigationController.prototype.handleHintKeydown };
${marker}`), context);
const { createHintCodes, handleHintKeydown } = context.hintTest;

function select(codes, index) {
  const state = {
    hintMode: { input: "" },
    hints: codes.map((code, target) => ({ code, target })),
    activated: [],
    renderHints() {},
    exitHintMode() {},
    activateHint(hint) { this.activated.push(hint.target); },
  };
  for (const key of codes[index]) {
    handleHintKeydown.call(state, { key, preventDefault() {}, stopPropagation() {} });
  }
  return state.activated;
}

for (const [count, index] of [[27, 0], [53, 1]]) {
  test(`completing the early sidebar hint selects it immediately among ${count} targets`, () => {
    const codes = Array.from(createHintCodes(count));
    assert.deepEqual(select(codes, index), [index], `complete label ${codes[index]} must activate exactly once`);
  });
}

test("every supported target count has unique prefix-free labels that all select immediately", () => {
  assert.deepEqual(Array.from(createHintCodes(0)), []);
  for (let count = 1; count <= 420; count++) {
    const codes = Array.from(createHintCodes(count));
    assert.equal(codes.length, count);
    assert.equal(new Set(codes).size, count);
    assert.equal(new Set(codes.map(code => code.length)).size, 1, `uniform labels at ${count}`);
    assert.equal(codes[0].length, count <= 26 ? 1 : 2);
    for (let index = 0; index < count; index++) {
      assert.equal(codes.some((other, target) => target !== index && other.startsWith(codes[index])), false);
      assert.deepEqual(select(codes, index), [index], `target ${index} of ${count}`);
    }
  }
});

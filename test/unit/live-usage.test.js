const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../helpers/live-usage-main.js"), "utf8");
const start = source.indexOf("async function reloadDocument(wc)");
const end = source.indexOf("\nfunction inspect()", start);
assert.ok(start >= 0 && end > start);
const reloadDocument = vm.runInNewContext(`${source.slice(start, end)}; reloadDocument;`);

class Contents extends EventEmitter {
  constructor() {
    super(); this.marker = false; this.loading = false; this.reloaded = false;
    this.started = new Promise(resolve => { this.markStarted = resolve; });
  }
  async executeJavaScript(script) {
    if (script.includes(" = true")) { this.marker = true; return true; }
    return !this.marker;
  }
  reload() { this.reloaded = true; this.loading = true; this.markStarted(); }
  isLoadingMainFrame() { return this.loading; }
}

test("usage reload waits for the actual new document and completed load", async () => {
  const wc = new Contents();
  let resolved = false;
  const pending = reloadDocument(wc).then(value => { resolved = true; return value; });
  await wc.started;
  assert.equal(wc.reloaded, true);
  wc.loading = false;
  await Promise.resolve();
  assert.equal(resolved, false, "an idle old document is not reload completion");
  wc.marker = false;
  wc.emit("did-finish-load");
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { newDocument: true, loadCompleted: true });
});

for (const fault of ["old-document", "still-loading"]) {
  test(`usage reload rejects ${fault} instead of accepting proxy readiness`, async () => {
    const wc = new Contents();
    const pending = reloadDocument(wc);
    await wc.started;
    wc.marker = fault === "old-document";
    wc.loading = fault === "still-loading";
    wc.emit("did-finish-load");
    await assert.rejects(pending, /reload-document-unavailable/);
  });
}

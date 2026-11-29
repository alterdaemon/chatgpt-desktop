const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const { diagnosticPageProbe } = require("../../diagnostics/rendering/preload");
const { sanitize } = require("../../diagnostics/rendering/main");
const { prepareStage, replaceOnce } = require("../../diagnostics/rendering/build");

test("diagnostic payload summaries never contain private values", () => {
  const secret = "PRIVATE_VALUE_MUST_NOT_BE_RECORDED";
  const payload = { title: secret, mapping: { [secret]: { message: {
    id: secret, author: { role: "assistant" }, content: { content_type: "text", parts: [secret] },
    metadata: { model_dil_v2: { code: secret, fallbackMarkdown: secret, fallbackMarkdownVersion: 1 } },
  } } } };
  payload.cycle = payload;
  const summary = diagnosticPageProbe({ payload });
  assert.equal(summary.messages[0].textEqualsFallback, true);
  assert.equal(summary.messages[0].richCode, true);
  assert.ok(!JSON.stringify(summary).includes(secret));
});

test("diagnostic terminal output rejects arbitrary renderer strings and nested fields", () => {
  const secret = "PRIVATE_VALUE_MUST_NOT_BE_RECORDED";
  const output = sanitize({ event: "snapshot", route: secret, href: secret, constructor: secret,
    messages: [{ richCode: true, contentType: secret, text: secret }],
    metadata: [{ fallbackPresent: true, code: secret, id: secret }],
    error: secret, status: Infinity, app: secret,
  });
  assert.deepEqual(output, { event: "snapshot", messages: [{ richCode: true }], metadata: [{ fallbackPresent: true }] });
  assert.ok(!JSON.stringify(output).includes(secret));
});

test("diagnostic staging is isolated, versioned and fails closed when source anchors change", () => {
  const root = path.resolve(__dirname, "../..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-diagnostic-stage-"));
  const source = fs.readFileSync(path.join(root, "main.js"), "utf8");
  try {
    const stage = path.join(temporary, "source");
    const version = prepareStage(root, stage, "renderdiag.99");
    assert.equal(version, require("../../package.json").version + "-renderdiag.99");
    const pkg = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
    assert.equal(pkg.name, "specshell");
    assert.equal(pkg.build.productName, "specShell");
    assert.equal(pkg.build.appId, "io.github.specarchitect.specshell");
    const lock = JSON.parse(fs.readFileSync(path.join(stage, "package-lock.json"), "utf8"));
    assert.deepEqual(pkg.build.linux.extraFiles, [{ from: "packaging/appimage/AppRun", to: "AppRun" }]);
    assert.deepEqual(fs.readFileSync(path.join(stage, "packaging/appimage/AppRun")), fs.readFileSync(path.join(root, "packaging/appimage/AppRun")));
    assert.ok(fs.statSync(path.join(stage, "packaging/appimage/AppRun")).mode & 0o111);
    assert.equal(lock.version, version);
    assert.equal(lock.packages[""].version, version);
    const main = fs.readFileSync(path.join(stage, "main.js"), "utf8");
    for (const name of ["render-diagnostics.js", "render-diagnostic-preload.js"]) assert.ok(pkg.build.files.includes(name));
    for (const name of ["LICENSE", "NOTICE", "BRANDING.md"]) {
      assert.ok(require("../../package.json").build.files.includes(name));
      assert.ok(pkg.build.files.includes(name));
      assert.deepEqual(fs.readFileSync(path.join(stage, name)), fs.readFileSync(path.join(root, name)));
    }
    for (const name of ["TRADEMARKS.md", "build/icons/LICENSE"]) {
      assert.ok(!pkg.build.files.includes(name));
      assert.equal(fs.existsSync(path.join(stage, name)), false);
    }
    assert.ok(!require("../../package.json").build.files.some(file => /diagnostic/.test(file)));
    assert.ok(!main.includes('activeUserAgent = userAgentMode === "native" ? nativeUserAgent : getBrowserUserAgent(nativeUserAgent);'));
    assert.match(main, /app\.userAgentFallback = nativeUserAgent;\s+require\("\.\/render-diagnostics"\)\.install\(\);\s+activeUserAgent = app\.userAgentFallback;\s+app\.userAgentFallback = activeUserAgent;/);
    for (const setting of ["contextIsolation: true", "nodeIntegration: false", "sandbox: true", "devTools: false"]) assert.ok(main.includes(setting));
    const manifest = fs.readFileSync(path.join(stage, "packaging/flatpak/release/io.github.specarchitect.specshell.yml"), "utf8");
    assert.match(manifest, /^app-id: io\.github\.specarchitect\.specshell$/m);
    assert.match(manifest, /^branch: render-diagnostic$/m);
    assert.match(manifest, /^command: specshell$/m);
    assert.ok(manifest.includes("packaging/flatpak/release/specshell /app/bin/specshell"));
    const builder = fs.readFileSync(path.join(stage, "packaging/flatpak/release/build-flatpak.sh"), "utf8");
    assert.ok(builder.includes('"${APP_ID}" render-diagnostic'));
    assert.ok(builder.includes("dist/specshell_${VERSION}_${ARCH}.flatpak"));
    assert.ok(!builder.includes('"${APP_ID}" stable'));
    const launcher = fs.readFileSync(path.join(stage, "packaging/flatpak/release/specshell"), "utf8");
    assert.ok(launcher.includes('APP_ROOT="/app/lib/io.github.specarchitect.specshell"'));
    assert.ok(launcher.includes('APP_BIN="${APP_ROOT}/specshell"'));
    for (const name of [".env", "internal", "config", "data", "cache", "dist", "test"]) assert.equal(fs.existsSync(path.join(stage, name)), false);
    assert.equal(fs.readFileSync(path.join(root, "main.js"), "utf8"), source);
    assert.throws(() => prepareStage(root, path.join(temporary, "invalid"), "../../unsafe"));
    assert.throws(() => replaceOnce("changed source", "missing anchor", "replacement"));
    assert.throws(() => replaceOnce("duplicate duplicate", "duplicate", "replacement"));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

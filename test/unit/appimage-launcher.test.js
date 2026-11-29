const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const launcher = path.join(root, "packaging/appimage/AppRun");

test("AppImage packaging selects the maintained launcher and no sandbox-disabling desktop arguments", () => {
  const pkg = require("../../package.json");
  assert.deepEqual(pkg.build.appImage.executableArgs, []);
  assert.deepEqual(pkg.build.linux.extraFiles, [{ from: "packaging/appimage/AppRun", to: "AppRun" }]);
  assert.ok(fs.statSync(launcher).mode & 0o111);
  assert.doesNotMatch(fs.readFileSync(launcher, "utf8"), /--no-sandbox|unshare|disable.*sandbox/i);
});

for (const explicitAppDir of [false, true]) for (const exitCode of [0, 42]) {
  test(`AppRun preserves arguments and exit status without a failed-probe fallback (APPDIR=${explicitAppDir}, exit=${exitCode})`, () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-apprun-"));
    try {
      const appDir = path.join(temporary, "application with spaces");
      const bin = path.join(temporary, "bin");
      fs.mkdirSync(appDir);
      fs.mkdirSync(bin);
      fs.copyFileSync(launcher, path.join(appDir, "AppRun"));
      const output = path.join(temporary, "arguments");
      const libraries = path.join(temporary, "libraries");
      const probe = path.join(temporary, "probe-called");
      fs.writeFileSync(path.join(appDir, "specshell"), '#!/bin/sh\nprintf "%s\\0" "$@" > "$OUTPUT"\nprintf "%s" "$LD_LIBRARY_PATH" > "$LIBRARIES"\nexit "$APP_EXIT"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(bin, "unshare"), '#!/bin/sh\ntouch "$PROBE"\nexit 1\n', { mode: 0o755 });
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, OUTPUT: output, LIBRARIES: libraries, PROBE: probe,
        APP_EXIT: String(exitCode), LD_LIBRARY_PATH: "/existing/libraries" };
      if (explicitAppDir) env.APPDIR = appDir;
      else delete env.APPDIR;
      const args = ["--diagnose-rendering", "argument with spaces", "https://example.test/path?q=a&b=c"];
      const result = spawnSync("sh", [path.join(appDir, "AppRun"), ...args], { env, encoding: "utf8" });
      assert.equal(result.status, exitCode, result.stderr);
      assert.deepEqual(fs.readFileSync(output, "utf8").split("\0").slice(0, -1), args);
      assert.equal(fs.readFileSync(libraries, "utf8"), `${appDir}/usr/lib:/existing/libraries`);
      assert.equal(fs.existsSync(probe), false);
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  });
}

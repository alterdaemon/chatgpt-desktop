const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { test, expect } = require("@playwright/test");
const { ensureAuthenticatedProfile, profileEnv } = require("../helpers/warm-live-profile");
const { readLiveUserAgentMode } = require("../helpers/live-user-agent");

test("window-local Settings, Home and temporary shortcuts operate the real signed-in UI", async () => {
  const projectRoot = path.resolve(__dirname, "../..");
  const profileRoot = process.env.SPECSHELL_LIVE_PROFILE || path.join(projectRoot, "..", "internal", "specshell-live-profile");
  await ensureAuthenticatedProfile(profileRoot);
  const expectedMode = readLiveUserAgentMode(profileEnv(profileRoot).XDG_CONFIG_HOME);
  expect(["browser", "native"]).toContain(expectedMode);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-settings-audit-"));
  const output = path.join(temporary, "result.json");
  try {
    const status = await new Promise((resolve, reject) => {
      const child = spawn(require("electron"), [path.join(projectRoot, "test/helpers/live-settings-main.js")], {
        env: { ...process.env, ...profileEnv(profileRoot), SETTINGS_AUDIT_OUT: output },
        stdio: "ignore",
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 300000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); resolve(code); });
    });
    expect(fs.existsSync(output), "The debugger-free Settings audit produced no structural result.").toBe(true);
    const result = JSON.parse(fs.readFileSync(output, "utf8"));
    expect(result, `Settings must actually render; a changed URL alone is not success. ${JSON.stringify({ error: result.error, routeEvents: result.routeEvents, backHistoryLength: result.backHistoryLength })}`).toMatchObject({
      menu: true, checks: [{ mode: "shortcut", settingsReady: true }, { mode: "menu", settingsReady: true }],
    });
    expect(result.error).toBeUndefined();
    expect(result.userAgent).toEqual({
      mode: expectedMode, nativeRuntimeIdentity: true, debuggerDetached: true,
      appFallbackMatches: true, windowMatches: true, sessionMatches: true, navigatorMatches: true,
      firstRequestObserved: true, firstRequestMatches: true, firstRequestScopesMatch: true,
      requestsMatch: true, observedWindow: true, verified: true,
    });
    expect(status).toBe(0);
    expect(result.menu).toBe(true);
    expect(result.checks).toHaveLength(2);
    for (const check of result.checks) {
      expect(check.settingsReady, `Settings rendering through ${check.mode}`).toBe(true);
      expect(check.composer).toBe(false);
      expect(check.sameDocument).toBe(true);
      expect(check.zoomPreserved).toBe(true);
      expect(check.fontPreserved).toBe(true);
    }
    expect(result.actions.map(action => action.name)).toEqual([
      "temporary-from-settings", "temporary-off-after-settings", "temporary-on", "temporary-off",
    ]);
    for (const action of result.actions) {
      expect(action.passed, action.name).toBe(true);
      expect(action.sameDocument, action.name).toBe(true);
      expect(action.zoomPreserved, action.name).toBe(true);
      expect(action.fontPreserved, action.name).toBe(true);
    }
    expect(result.navigation.map(check => check.name)).toEqual(["home", "codex"]);
    for (const check of result.navigation) {
      if (check.available) expect(check.clicks, check.name).toBe(1);
      else expect(check.unchanged, `${check.name} is unavailable in this account variant; no substitute action`).toBe(true);
      expect(check.sameDocument).toBe(true);
    }
    expect(result.hintReturns).toHaveLength(2);
    for (const hint of result.hintReturns) {
      if (!hint.available) continue;
      expect(hint).toMatchObject({ home: true, composer: true, sameDocument: true, clicks: 1 });
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

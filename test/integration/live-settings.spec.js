const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { test, expect } = require("@playwright/test");
const { ensureAuthenticatedProfile, profileEnv } = require("../helpers/warm-live-profile");
const { readLiveUserAgentMode } = require("../helpers/live-user-agent");

test("custom window-local shortcuts and shared windows operate the real signed-in UI", async () => {
  const projectRoot = path.resolve(__dirname, "../..");
  const profileRoot = process.env.SPECSHELL_LIVE_PROFILE || path.join(projectRoot, "..", "internal", "specshell-live-profile");
  await ensureAuthenticatedProfile(profileRoot);
  const retainedEnv = profileEnv(profileRoot);
  const expectedMode = readLiveUserAgentMode(retainedEnv.XDG_CONFIG_HOME);
  expect(["browser", "native"]).toContain(expectedMode);
  const internalRoot = path.join(projectRoot, "..", "internal");
  fs.mkdirSync(internalRoot, { recursive: true, mode: 0o700 });
  const temporary = fs.mkdtempSync(path.join(internalRoot, "settings-audit-"));
  const configRoot = path.join(temporary, "config");
  const settingsPath = path.join(configRoot, "specshell", "settings.json");
  const output = path.join(temporary, "result.json");
  // Independently specified test bindings, never obtained from the production
  // defaults/parser. The helper owns its corresponding explicit input events.
  const shortcuts = {
    newWindow: "Control+Alt+N", settings: "Control+Alt+,", home: "Control+Alt+H",
    codex: "Control+Alt+X", projects: "Control+Alt+P", schedule: "Control+Alt+S",
    temporary: "Control+Alt+T",
  };
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true, mode: 0o700 });
    // Copy only the selected non-secret identity preference, not settings,
    // scripts, styles, cookies or credentials from the supplied live profile.
    fs.writeFileSync(settingsPath, JSON.stringify({ userAgentMode: expectedMode, shortcuts }), { mode: 0o600 });
    const status = await new Promise((resolve, reject) => {
      const child = spawn(require("electron"), [path.join(projectRoot, "test/helpers/live-settings-main.js")], {
        env: { ...process.env, ...retainedEnv, XDG_CONFIG_HOME: configRoot, SETTINGS_AUDIT_OUT: output },
        stdio: "ignore",
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 400000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); resolve(code); });
    });
    const savedSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    expect(savedSettings.shortcuts).toEqual(shortcuts);
    expect(savedSettings.userAgentMode).toBe(expectedMode);
    expect(fs.existsSync(output), "The debugger-free Settings audit produced no structural result.").toBe(true);
    const result = JSON.parse(fs.readFileSync(output, "utf8"));
    // Include only structural reports and known fixed categories in failures;
    // the result scratch is removed even when an assertion throws.
    const categories = new Set([
      "projects", "schedule", "verified", "unavailable", "failed", "browser", "native",
      "audit-timeout", "audit-failed", "site-challenge", "sign-in-required", "composer-unavailable",
      "user-agent-identity-mismatch", "new-chat-reset-unavailable", "settings-not-rendered",
    ]);
    const diagnostic = `Debugger-free live audit: ${JSON.stringify({
      error: result.error, userAgent: result.userAgent, newWindowMenu: result.newWindowMenu,
      newWindow: result.newWindow, sidebarNavigation: result.sidebarNavigation,
      windowClose: result.windowClose, shutdown: result.shutdown,
    }, (_key, value) => typeof value === "string" && !categories.has(value) ? undefined : value)}`;
    expect(result, `Settings must actually render; a changed URL alone is not success. ${JSON.stringify({ error: result.error, routeEvents: result.routeEvents, backHistoryLength: result.backHistoryLength })}`).toMatchObject({
      menu: true, checks: [{ mode: "shortcut", settingsReady: true }, { mode: "menu", settingsReady: true }],
    });
    expect(result.error, diagnostic).toBeUndefined();
    expect(result.userAgent, diagnostic).toEqual({
      mode: expectedMode, nativeRuntimeIdentity: true, debuggerDetached: true,
      appFallbackMatches: true, windowMatches: true, sessionMatches: true, navigatorMatches: true,
      firstRequestObserved: true, firstRequestMatches: true, firstRequestScopesMatch: true,
      requestsMatch: true, observedWindow: true, verified: true,
    });
    expect(status, diagnostic).toBe(0);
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
      else {
        expect(check.unchanged, `${check.name} is unavailable in this account variant; no substitute action`).toBe(true);
        test.info().annotations.push({ type: "live-control-unavailable", description: `${check.name}: available-control flow not verified` });
        console.warn(`Live ${check.name} control unavailable; available-control flow not verified.`);
      }
      expect(check.sameDocument).toBe(true);
      expect(check.fontPreserved).toBe(true);
      expect(check.zoomPreserved).toBe(true);
    }
    expect(result.hintReturns).toHaveLength(2);
    for (const hint of result.hintReturns) {
      if (!hint.available) continue;
      expect(hint).toMatchObject({ home: true, composer: true, sameDocument: true, clicks: 1 });
    }
    const unchanged = { documentPreserved: true, routePreserved: true, draftPreserved: true, fontPreserved: true, zoomPreserved: true };
    expect(result.newWindowMenu, diagnostic).toBe(true);
    expect(result.newWindow, diagnostic).toEqual({
      created: 1, total: 2, focused: true, home: true, sharedSession: true, primary: unchanged,
      readiness: { ready: true, composer: true, sidebar: true, challenge: false, signInRequired: false },
      security: { contextIsolation: true, nodeIntegration: false, sandbox: true, processHidden: true, requireHidden: true, debuggerDetached: true },
      identity: { appFallbackMatches: true, windowMatches: true, sessionMatches: true, navigatorMatches: true },
    });
    expect(result.sidebarNavigation.map(check => check.name), diagnostic).toEqual(["projects", "schedule"]);
    for (const check of result.sidebarNavigation) {
      expect(check.primary, `${check.name} must not change the other window. ${diagnostic}`).toEqual(unchanged);
      expect(check.source, diagnostic).toMatchObject({ documentPreserved: true, fontPreserved: true, zoomPreserved: true });
      if (!check.available) {
        expect(check.status, diagnostic).toBe("unavailable");
        expect(check.clicks, diagnostic).toBe(0);
        expect(check.headingClicks, diagnostic).toBe(0);
        expect(check.source, `${check.name} unavailable; no substitute action. ${diagnostic}`).toEqual(unchanged);
        test.info().annotations.push({ type: "live-control-unavailable", description: `${check.name}: available-control flow not verified` });
        console.warn(`Live ${check.name} control unavailable; available-control flow not verified.`);
        continue;
      }
      expect(check, diagnostic).toMatchObject({ status: "verified", surfaceReady: true });
      expect(check, diagnostic).toMatchObject({ clicks: 1, headingClicks: 0 });
    }
    expect(result.windowClose, diagnostic).toEqual({ extraClosed: true, extraDestroyed: true, remaining: 1, primaryAuthenticated: true, primary: unchanged });
    expect(result.shutdown, diagnostic).toEqual({ primaryDestroyed: true, remaining: 0 });
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

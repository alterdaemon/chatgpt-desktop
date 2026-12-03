const fs = require("fs");
const http = require("http");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { createProfile, launchApp, projectRoot, clickMenuItem } = require("../helpers/launch-app");

// Intercept the real production tray assignment and dialog, not a separately
// constructed menu. The pre-main entry exists only in task-owned test storage.
function instrument({ unavailable = false } = {}) {
  const internal = path.join(projectRoot, "../internal");
  fs.mkdirSync(internal, { recursive: true });
  const root = fs.mkdtempSync(path.join(internal, "performance-fixture-"));
  const entry = path.join(root, "main.js");
  fs.writeFileSync(entry, `
    const electron = require("electron");
    const Module = require("module");
    const { EventEmitter } = require("events");
    electron.app.setName("specShell");
    global.__performance = { native: electron.app.userAgentFallback, dialogs: [], response: 0, shows: [], views: [], shortcutAttempts: 0 };
    const instrumentedElectron = Object.create(electron);
    Object.defineProperty(instrumentedElectron, "Tray", { value: class extends EventEmitter {
      constructor() { super(); if (${unavailable}) throw new Error("Fixture tray unavailable"); }
      setContextMenu(menu) { global.__performance.trayMenu = menu; }
      setToolTip(value) { global.__performance.tooltip = value; } setTitle() {}
    } });
    const load = Module._load;
    Module._load = function(name, parent, isMain) {
      return name === "electron" && parent?.filename === ${JSON.stringify(path.join(projectRoot, "main.js"))}
        ? instrumentedElectron : load.call(this, name, parent, isMain);
    };
    electron.globalShortcut.register = () => { global.__performance.shortcutAttempts++; return false; };
    electron.dialog.showMessageBox = async (_window, options) => {
      global.__performance.dialogs.push(options);
      return { response: global.__performance.response };
    };
    electron.app.on("browser-window-created", (_event, win) => {
      const show = win.show.bind(win);
      win.show = () => { global.__performance.shows.push({ content: win.contentView.getVisible() }); show(); };
      const visible = win.contentView.setVisible.bind(win.contentView);
      win.contentView.setVisible = value => { global.__performance.views.push(value); visible(value); };
      win.webContents.on("did-fail-load", (_e, _c, _d, _u, main) => { if (main) global.__performance.failed = true; });
    });
    require(${JSON.stringify(path.join(projectRoot, "main.js"))});
  `);
  return { entry, remove: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function serverFixture({ startup } = {}) {
  const requests = [];
  let releaseHold;
  let failedResponse;
  const rich = { content: "Fixture interactive reply", metadata: { model_dil_v2: {
    code: "fixture-interactive-code", fallbackMarkdown: "Fixture fallback", fallbackMarkdownVersion: 1,
  } } };
  const fallback = { content: "Fixture fallback with useful information", metadata: {} };
  const server = http.createServer((request, response) => {
    const agent = request.headers["user-agent"];
    const native = /(?:Electron|specshell)\//i.test(agent || "");
    requests.push({ path: request.url, agent });
    if (request.url === "/" && native && startup) {
      if (startup === "failed") {
        // Let fixture CDP attach before breaking the real document response.
        response.writeHead(200, { "content-type": "text/html", "content-length": "1000000" });
        response.write("<!doctype html><html><body>");
        failedResponse = response;
      }
      else {
        // Commit an unfinished document so fixture CDP can attach; never finish
        // its first response or fire did-finish-load. Recovery still cannot
        // depend on customization, DOM readiness or a loading deadline.
        response.writeHead(200, { "content-type": "text/html" });
        response.write("<!doctype html><html><body>");
      }
      return;
    }
    if (request.url === "/hold") { releaseHold = () => response.end("completed"); return; }
    if (["/agent", "/history", "/rich"].includes(request.url)) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(request.url === "/agent" ? { agent } : request.url === "/rich" || !native ? rich : fallback));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><html><body><textarea id="draft"></textarea><article id="response"></article><script>
      window.initialAgent = navigator.userAgent; window.documentMarker = {}; window.completed = false;
      // Synthetic website renderer, not a capture of private ChatGPT content.
      window.renderPayload = async endpoint => {
        const payload = await fetch(endpoint).then(response => response.json());
        const root = document.getElementById("response"); root.replaceChildren();
        const text = document.createElement("p"); text.textContent = payload.content; root.append(text);
        if (payload.metadata.model_dil_v2?.code === "fixture-interactive-code") {
          const rich = document.createElement("button"); rich.id = "rich-component"; rich.textContent = "Fixture rich component";
          rich.onclick = () => { rich.textContent = "Fixture interaction preserved"; }; root.append(rich);
        }
        return payload;
      };
    </script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    requests, rich, fallback, url: `http://127.0.0.1:${server.address().port}/`,
    release: () => releaseHold(),
    failStartup: () => failedResponse.destroy(),
    close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); },
  };
}

async function assertIdentity(app, page, fixture, mode) {
  await page.waitForFunction(() => Boolean(window.initialAgent));
  const runtime = await app.evaluate(({ app, BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    const prefs = wc.getLastWebPreferences();
    return { native: global.__performance.native, chrome: process.versions.chrome, electron: process.versions.electron,
      fallback: app.userAgentFallback, window: wc.getUserAgent(), session: wc.session.getUserAgent(),
      security: [prefs.contextIsolation, prefs.nodeIntegration, prefs.sandbox, prefs.webSecurity] };
  });
  const expected = mode === "native" ? runtime.native : runtime.native.replace(/\s(?:Electron|specshell)\/\S+/gi, "");
  expect(runtime.native).toContain(`Electron/${runtime.electron}`);
  expect(expected).toContain(`Chrome/${runtime.chrome}`);
  expect(runtime.fallback).toBe(expected);
  expect(runtime.window).toBe(expected);
  expect(runtime.session).toBe(expected);
  expect(runtime.security).toEqual([true, false, true, true]);
  expect(await page.evaluate(() => window.initialAgent)).toBe(expected);
  expect(await page.evaluate(() => [typeof require, typeof process])).toEqual(["undefined", "undefined"]);
  expect(fixture.requests.at(-1).agent).toBe(expected);
  return expected;
}

async function assertMenus(app, mode, { tray = true } = {}) {
  const menus = await app.evaluate(({ Menu }, tray) => {
    const read = menu => {
      const parent = menu.getMenuItemById("performance-mode");
      return { label: parent.label, enabled: parent.enabled, note: parent.submenu.items.at(-1).label,
        noteEnabled: parent.submenu.items.at(-1).enabled, items: parent.submenu.items.filter(item => item.type === "radio").map(item => ({
        label: item.label, type: item.type, checked: item.checked, enabled: item.enabled,
      })) };
    };
    return [read(Menu.getApplicationMenu()), ...(tray ? [read(global.__performance.trayMenu)] : [])];
  }, tray);
  for (const menu of menus) expect(menu).toEqual({ label: "Performance mode (next launch)", enabled: true,
    note: "Quit (Ctrl+Q) and reopen; not Refresh or closing to tray", noteEnabled: false, items: [
    { label: "Off (default output)", type: "radio", checked: mode === "browser", enabled: true },
    { label: "On (simpler output)", type: "radio", checked: mode === "native", enabled: true },
  ] });
  if (tray) expect(await app.evaluate(() => global.__performance.tooltip)).toBe("specShell");
}

function choose(app, mode, { tray = false, response = 0 } = {}) {
  return app.evaluate(async ({ Menu }, { mode, tray, response }) => {
    global.__performance.response = response;
    const menu = tray ? global.__performance.trayMenu : Menu.getApplicationMenu();
    await menu.getMenuItemById(mode === "native" ? "performance-mode-on" : "performance-mode-off").click();
  }, { mode, tray, response });
}

async function quit(app) {
  await Promise.all([app.waitForEvent("close"), clickMenuItem(app, "Quit").catch(() => {})]);
}

for (const mode of ["browser", "native"]) test(`${mode}: initial HTTP/page/scopes, fetch/XHR, reload/navigation and supplied payloads`, async () => {
  const fixture = await serverFixture();
  const profile = createProfile({ settings: JSON.stringify({ userAgentMode: mode }) });
  const harness = instrument();
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    const agent = await assertIdentity(app, page, fixture, mode);
    expect(fixture.requests[0]).toEqual({ path: "/", agent });
    await assertMenus(app, mode);
    expect(await page.evaluate(() => fetch("/agent").then(r => r.json()))).toEqual({ agent });
    expect(await page.evaluate(() => new Promise(resolve => {
      const xhr = new XMLHttpRequest(); xhr.open("GET", "/agent"); xhr.onload = () => resolve(JSON.parse(xhr.responseText)); xhr.send();
    }))).toEqual({ agent });
    expect(await page.evaluate(() => window.renderPayload("/history"))).toEqual(mode === "native" ? fixture.fallback : fixture.rich);
    await expect(page.locator("#response p")).toHaveText(mode === "native" ? fixture.fallback.content : fixture.rich.content);
    await expect(page.locator("#response p")).toBeVisible();
    await expect(page.locator("#rich-component")).toHaveCount(mode === "native" ? 0 : 1);
    expect(await page.evaluate(() => window.renderPayload("/rich"))).toEqual(fixture.rich);
    await expect(page.locator("#rich-component")).toBeVisible();
    await page.locator("#rich-component").click();
    await expect(page.locator("#rich-component")).toHaveText("Fixture interaction preserved");
    await page.reload();
    expect(await page.evaluate(() => window.initialAgent)).toBe(agent);
    await page.goto(`${fixture.url}next`);
    expect(await page.evaluate(() => window.initialAgent)).toBe(agent);
    expect(fixture.requests.every(request => request.agent === agent)).toBe(true);
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

for (const [name, settings] of [
  ["missing", undefined], ["legacy", '{"zoomFactor":1.25}'], ["malformed", "{"],
  ["unknown", '{"userAgentMode":"custom"}'], ["non-string", '{"userAgentMode":true}'],
]) test(`${name} preference starts Off`, async () => {
  const fixture = await serverFixture();
  const profile = createProfile({ settings });
  const harness = instrument();
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await assertIdentity(app, page, fixture, "browser");
    await assertMenus(app, "browser");
    expect(profile.readSettings().userAgentMode).toBe("browser");
    if (name === "legacy") expect(profile.readSettings().zoomFactor).toBe(1.25);
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

test("menus confirm/cancel, preserve the running document and apply only after full Quit/reopen in both directions", async () => {
  test.setTimeout(60000);
  const fixture = await serverFixture();
  const profile = createProfile({ css: "body { font-family: monospace !important; }" });
  const harness = instrument();
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    let page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    const browser = await assertIdentity(app, page, fixture, "browser");
    await page.waitForFunction(() => getComputedStyle(document.body).fontFamily === "monospace");
    await page.locator("#draft").fill("Unsent fixture draft");
    await page.evaluate(() => { window.originalMarker = window.documentMarker; fetch("/hold").then(() => { window.completed = true; }); });
    await expect.poll(() => fixture.requests.some(request => request.path === "/hold")).toBe(true);
    const before = fs.readFileSync(profile.settingsPath, "utf8");
    await choose(app, "browser");
    expect(await app.evaluate(() => global.__performance.dialogs.length)).toBe(0);
    await choose(app, "native", { response: 0 });
    expect(fs.readFileSync(profile.settingsPath, "utf8")).toBe(before);
    await assertMenus(app, "browser");
    const warning = await app.evaluate(() => global.__performance.dialogs[0]);
    expect(warning).toMatchObject({ title: "Performance mode", type: "warning", buttons: ["Cancel", "Enable"], cancelId: 0, defaultId: 0 });
    for (const phrase of ["simpler output", "rich or interactive information", "sign-in", "not guaranteed", "Quit", "reopen", "Refresh", "tray"]) expect(warning.detail).toContain(phrase);
    const requestCount = fixture.requests.length;
    await choose(app, "native", { tray: true, response: 1 });
    await assertMenus(app, "native");
    expect(profile.readSettings().userAgentMode).toBe("native");
    expect(fixture.requests).toHaveLength(requestCount);
    expect(await page.evaluate(() => ({ same: window.originalMarker === window.documentMarker, completed: window.completed, font: getComputedStyle(document.body).fontFamily, agent: navigator.userAgent })))
      .toEqual({ same: true, completed: false, font: "monospace", agent: browser });
    await expect(page.locator("#draft")).toHaveValue("Unsent fixture draft");
    fixture.release();
    await page.waitForFunction(() => window.completed);
    // Other settings saves must retain the pending choice.
    await clickMenuItem(app, "Spellcheck", { checked: true });
    await clickMenuItem(app, "Save Settings");
    expect(profile.readSettings()).toMatchObject({ userAgentMode: "native", spellCheckEnabled: true });
    await choose(app, "native");
    expect(await app.evaluate(() => global.__performance.dialogs.length)).toBe(2);
    await page.reload();
    await assertIdentity(app, page, fixture, "browser");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(false);
    await clickMenuItem(app, "Show");
    await assertIdentity(app, page, fixture, "browser");
    const recreated = app.waitForEvent("window");
    await app.evaluate(({ app, BrowserWindow }) => { BrowserWindow.getAllWindows()[0].destroy(); app.emit("activate"); });
    page = await recreated;
    await page.waitForURL(fixture.url);
    await assertIdentity(app, page, fixture, "browser");
    await quit(app); app = undefined;
    fixture.requests.length = 0;
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    const native = await assertIdentity(app, page, fixture, "native");
    expect(fixture.requests[0].agent).toBe(native);
    await assertMenus(app, "native");
    await choose(app, "browser");
    await assertMenus(app, "browser");
    expect(await app.evaluate(() => global.__performance.dialogs.length)).toBe(0);
    await page.reload();
    await assertIdentity(app, page, fixture, "native");
    // Returning to the active mode cancels a pending different preference.
    await choose(app, "native", { response: 1 });
    await assertMenus(app, "native");
    await choose(app, "browser", { tray: true });
    await clickMenuItem(app, "Save Settings");
    expect(profile.readSettings().userAgentMode).toBe("browser");
    await quit(app); app = undefined;
    fixture.requests.length = 0;
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await assertIdentity(app, page, fixture, "browser");
    expect(fixture.requests[0].agent).toBe(browser);
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

for (const startup of ["failed", "pending"]) test(`native ${startup} first load exposes recovery without tray or global shortcut`, async () => {
  const fixture = await serverFixture({ startup });
  const profile = createProfile({ settings: '{"userAgentMode":"native"}' });
  const harness = instrument({ unavailable: true });
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    // A renderer page event can itself wait for the unfinished navigation.
    // Recovery belongs to the native frame/menu, not renderer readiness.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    await expect.poll(() => fixture.requests.length).toBeGreaterThan(0);
    if (startup === "failed") {
      fixture.failStartup();
      await expect.poll(() => app.evaluate(() => global.__performance.failed)).toBe(true);
    }
    else expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isLoadingMainFrame())).toBe(true);
    // Reachability is independently established BEFORE invoking a menu action.
    expect(await app.evaluate(({ BrowserWindow, globalShortcut }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return { visible: win.isVisible(), menu: win.isMenuBarVisible(), content: win.contentView.getVisible(),
        tray: Boolean(global.__performance.trayMenu), shortcut: globalShortcut.isRegistered("CommandOrControl+Shift+Space"), attempts: global.__performance.shortcutAttempts > 0 };
    })).toEqual({ visible: true, menu: true, content: false, tray: false, shortcut: false, attempts: true });
    await assertMenus(app, "native", { tray: false });
    await choose(app, "browser");
    expect(profile.readSettings().userAgentMode).toBe("browser");
    await quit(app); app = undefined;
    fixture.requests.length = 0;
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await assertIdentity(app, page, fixture, "browser");
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

for (const mode of ["browser", "native"]) test(`${mode} reveals page content only after customization completes`, async () => {
  const fixture = await serverFixture();
  const profile = createProfile({ settings: JSON.stringify({ userAgentMode: mode }), css: "body { font-family: monospace !important; }", scripts: {
    "gate.js": "new Promise(resolve => { window.releaseCustomization = () => { window.customized = true; resolve(); }; })",
  } });
  const harness = instrument();
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.releaseCustomization));
    expect(await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return { visible: win.isVisible(), content: win.contentView.getVisible() };
    })).toEqual({ visible: mode === "native", content: mode !== "native" });
    await page.evaluate(() => window.releaseCustomization());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return win.isVisible() && win.contentView.getVisible() && !win.isMenuBarVisible();
    })).toBe(true);
    expect(await page.evaluate(() => ({ customized: window.customized, font: getComputedStyle(document.body).fontFamily })))
      .toEqual({ customized: true, font: "monospace" });
    const events = await app.evaluate(() => ({ shows: global.__performance.shows, views: global.__performance.views }));
    expect(events.shows[0].content).toBe(mode !== "native");
    expect(events.views).toEqual(mode === "native" ? [false, true] : []);
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

test("unwritable preference rolls back both menus; Off is available outside the application origin", async () => {
  const fixture = await serverFixture();
  const profile = createProfile();
  const harness = instrument();
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: harness.entry });
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    // Keep the original file intact while inducing a real persistence failure.
    fs.chmodSync(profile.settingsPath, 0o400);
    await choose(app, "native", { response: 1 });
    expect(profile.readSettings().userAgentMode).toBe("browser");
    await assertMenus(app, "browser");
    fs.chmodSync(profile.settingsPath, 0o600);
    await choose(app, "native", { response: 1 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.loadURL("about:blank"));
    await assertMenus(app, "native");
    await choose(app, "browser", { tray: true });
    expect(profile.readSettings().userAgentMode).toBe("browser");
    await assertMenus(app, "browser");
  } finally { await app?.close(); await fixture.close(); profile.remove(); harness.remove(); }
});

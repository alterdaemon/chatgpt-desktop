const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const {
  clickMenuItem, clickZoomItem, createProfile, getZoomFactor, launchApp,
  projectRoot, readExternalOpens, trackExternalOpens,
} = require("../helpers/launch-app");

const CUSTOM_SHORTCUTS = {
  newWindow: "Control+Alt+N", settings: "Control+Alt+,", home: "Alt+H", codex: "Alt+C",
  projects: "Control+Alt+P", schedule: "Alt+Y", temporary: "Control+Alt+T",
};

// Only replace desktop integrations. All windows, input, navigation, session
// policies and injected code still come from the real production entrypoint.
function instrument(profile, { tray = true } = {}) {
  const entry = path.join(profile.configPath, "windows-main.cjs");
  fs.writeFileSync(entry, `
    const electron = require("electron");
    const Module = require("module");
    const { EventEmitter } = require("events");
    const state = global.__windowsFixture = {
      trayAttempts: 0, trays: 0, shortcuts: {}, secondInstances: 0,
      failedLoads: [], fullscreen: [], policyInstalls: {}, windowEvents: [],
    };
    const instrumented = Object.create(electron);
    Object.defineProperty(instrumented, "Tray", { value: class extends EventEmitter {
      constructor() {
        super(); state.trayAttempts++;
        if (!${tray}) throw new Error("Fixture tray unavailable");
        state.trays++;
      }
      setContextMenu(menu) { state.trayMenu = menu; }
      setToolTip() {} setTitle() {} destroy() {}
    } });
    electron.globalShortcut.register = (key, callback) => { state.shortcuts[key] = callback; return true; };
    electron.dialog.showMessageBox = async () => ({ response: 1 });
    electron.app.on("second-instance", () => { state.secondInstances++; });
    const sessions = new WeakSet();
    electron.app.on("browser-window-created", (_event, win) => {
      const id = win.id;
      for (const event of ["show", "hide", "focus", "blur", "closed"]) win.on(event, () => {
        state.windowEvents.push({ event, id, focusedId: electron.BrowserWindow.getFocusedWindow()?.id ?? null, time: Date.now() });
        if (state.windowEvents.length > 50) state.windowEvents.shift();
      });
      const session = win.webContents.session;
      if (!sessions.has(session)) {
        sessions.add(session);
        for (const name of ["setPermissionRequestHandler", "setPermissionCheckHandler", "setDevicePermissionHandler"]) {
          const original = session[name].bind(session);
          session[name] = (...args) => { state.policyInstalls[name] = (state.policyInstalls[name] || 0) + 1; return original(...args); };
        }
      }
      win.webContents.on("did-fail-load", (_event, _code, _description, _url, main) => {
        if (main) state.failedLoads.push(win.id);
      });
      // Record the real request as well as forwarding it: headless X servers
      // need not have a window manager that acknowledges fullscreen changes.
      const fullscreen = win.setFullScreen.bind(win);
      win.setFullScreen = value => { state.fullscreen.push({ id: win.id, value }); fullscreen(value); };
    });
    const load = Module._load;
    Module._load = function(name, parent, isMain) {
      return name === "electron" && parent?.filename === ${JSON.stringify(path.join(projectRoot, "main.js"))}
        ? instrumented : load.call(this, name, parent, isMain);
    };
    require(${JSON.stringify(path.join(projectRoot, "main.js"))});
  `);
  return entry;
}

async function windowId(app, page) {
  const handle = await app.browserWindow(page);
  try { return await handle.evaluate(win => win.id); }
  finally { await handle.dispose(); }
}

async function focus(app, id) {
  await app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    win.show();
    win.focus();
  }, id);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(id);
}

function windowCount(app) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

async function ready(page) {
  await page.waitForFunction(() => window.__windowsReady === true);
}

async function newWindow(app, fixture, owner, { customized = true } = {}) {
  const next = app.waitForEvent("window");
  await clickMenuItem(app, "New Window", undefined, owner);
  const page = await next;
  await page.waitForURL(fixture.url);
  if (customized) await ready(page);
  return { page, id: await windowId(app, page) };
}

// CDP keyboard events never reach Electron's before-input-event handler.
function press(app, id, key, { modifiers = ["control"], repeat = false } = {}) {
  return app.evaluate(({ BrowserWindow }, { id, key, modifiers, repeat }) => new Promise(resolve => {
    const wc = BrowserWindow.fromId(id).webContents;
    wc.once("before-input-event", event => resolve(event.defaultPrevented));
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  }), { id, key, modifiers, repeat });
}

async function route(page, target) {
  await page.evaluate(target => {
    history.pushState(history.state, "", target);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, target);
}

async function withApp(fixtureName, options, run) {
  const fixture = await startFixtureServer(fixtureName);
  const profile = createProfile({
    css: "body { font-family: monospace !important; font-size: 19px !important; }",
    scripts: {
      "99-ready.js": "window.__windowsReady = true; window.__windowDocument ||= {}; window.__windowScriptRuns = (window.__windowScriptRuns || 0) + 1;",
      ...options.scripts,
    },
    settings: JSON.stringify({ zoomFactor: 1.25, vimiumNavigationEnabled: false, trustedNavigationHosts: ["localhost"], ...options.settings }),
  });
  const entry = instrument(profile, options);
  let app;
  try {
    app = await launchApp(profile, fixture.url, { appRoot: entry });
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    if (options.customized !== false) await ready(page);
    await run({ app, page, id: await windowId(app, page), profile, fixture, entry });
  } catch (error) {
    // Capture the first failing fixture run before teardown. Never enable
    // debugger traces or collect authenticated/live page content here.
    if (app) {
      const state = await app.evaluate(({ BrowserWindow }) => ({
        focusedId: BrowserWindow.getFocusedWindow()?.id ?? null,
        windows: BrowserWindow.getAllWindows().map(win => ({
          id: win.id, visible: win.isVisible(), focused: win.isFocused(), fullscreen: win.isFullScreen(),
          loading: win.webContents.isLoading(), destroyed: win.webContents.isDestroyed(),
        })),
        events: global.__windowsFixture.windowEvents,
        menuDispatches: globalThis.__fixtureMenuDispatches || [],
        fullscreenRequests: global.__windowsFixture.fullscreen,
        failedLoads: global.__windowsFixture.failedLoads,
      })).catch(() => ({ unavailable: true }));
      console.error(`WINDOWS_FIXTURE_STATE ${JSON.stringify(state)}`);
    }
    throw error;
  } finally {
    await app?.close().catch(() => {});
    await fixture.close();
    profile.remove();
  }
}

function sessionPolicies(app) {
  return app.evaluate(({ session }) => ({
    installs: global.__windowsFixture.policyInstalls,
    listeners: ["select-hid-device", "select-usb-device", "select-serial-port"].map(name => session.defaultSession.listenerCount(name)),
  }));
}

test("windows share the default session, cookies, persistent storage and a server-proven browser cache", async () => {
  await withApp("chat-actions-fixture.html", {}, async ({ app, page, id, fixture }) => {
    await route(page, "/c/source");
    await page.locator("textarea").fill("Primary unsent draft");
    await page.evaluate(async () => {
      window.__sourceDocument = window.__windowDocument;
      localStorage.setItem("windows-shared", "primary");
      sessionStorage.setItem("windows-draft", "primary");
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("windows-fixture", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("state");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("state", "readwrite");
        transaction.objectStore("state").put("shared persistent value", "marker");
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
      const article = document.createElement("article");
      article.id = "fixture-reply";
      document.body.append(article);
      const stream = new ReadableStream({ start(controller) { window.__replyController = controller; controller.enqueue("First chunk "); } });
      window.__replyDone = false;
      (async () => {
        const reader = stream.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          article.textContent += value;
        }
        window.__replyDone = true;
      })();
    });
    await app.evaluate(async ({ session }, url) => {
      await session.defaultSession.cookies.set({ url, name: "windows-fixture", value: "shared-cookie", httpOnly: true, expirationDate: Date.now() / 1000 + 3600 });
    }, fixture.url);
    const cached = await page.evaluate(url => fetch(url).then(response => response.json()), fixture.cacheUrl);
    expect(cached).toMatchObject({ request: 1, cookie: "windows-fixture=shared-cookie" });
    expect(fixture.cacheRequests).toBe(1);
    const policies = await sessionPolicies(app);
    expect(policies).toEqual({ installs: { setPermissionRequestHandler: 1, setPermissionCheckHandler: 1, setDevicePermissionHandler: 1 }, listeners: [1, 1, 1] });
    let sourceLoads = 0;
    page.on("request", request => { if (request.resourceType() === "document") sourceLoads++; });
    const extra = await newWindow(app, fixture, id);
    await focus(app, extra.id);
    expect(await app.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows().every(win => win.webContents.session === session.defaultSession))).toBe(true);
    expect(await extra.page.evaluate(url => fetch(url).then(response => response.json()), fixture.cacheUrl)).toEqual(cached);
    // Independent server-side evidence, not merely two equal cached bodies.
    expect(fixture.cacheRequests).toBe(1);
    // A distinct URL must reach the server, proving the new renderer sends the
    // shared HttpOnly cookie rather than reading it from the cached response.
    expect(await extra.page.evaluate(url => fetch(url).then(response => response.json()), `${fixture.cacheUrl}?cookie=extra`))
      .toEqual({ request: 2, cookie: "windows-fixture=shared-cookie", agent: cached.agent });
    expect(await extra.page.evaluate(async () => {
      const db = await new Promise(resolve => { const request = indexedDB.open("windows-fixture", 1); request.onsuccess = () => resolve(request.result); });
      const value = await new Promise(resolve => { const request = db.transaction("state").objectStore("state").get("marker"); request.onsuccess = () => resolve(request.result); });
      db.close();
      return { value, local: localStorage.getItem("windows-shared"), draft: sessionStorage.getItem("windows-draft") };
    })).toEqual({ value: "shared persistent value", local: "primary", draft: null });
    await extra.page.evaluate(() => { localStorage.setItem("windows-shared", "extra"); sessionStorage.setItem("windows-draft", "extra"); });
    expect(await page.evaluate(() => [localStorage.getItem("windows-shared"), sessionStorage.getItem("windows-draft")])).toEqual(["extra", "primary"]);
    await extra.page.locator("textarea").fill("Extra unsent draft");
    await expect(page.locator("textarea")).toHaveValue("Primary unsent draft");
    expect(page.url()).toBe(`${fixture.url}c/source`);
    expect(await page.evaluate(() => window.__sourceDocument === window.__windowDocument && !window.__replyDone)).toBe(true);
    expect(await extra.page.evaluate(() => navigator.userAgent)).toBe(cached.agent);
    await extra.page.close();
    await expect.poll(() => windowCount(app)).toBe(1);
    await page.evaluate(() => { window.__replyController.enqueue("Final chunk"); window.__replyController.close(); });
    await page.waitForFunction(() => window.__replyDone);
    await expect(page.locator("#fixture-reply")).toHaveText("First chunk Final chunk");
    expect(sourceLoads).toBe(0);
    const reopened = await newWindow(app, fixture, id);
    expect(await reopened.page.evaluate(() => localStorage.getItem("windows-shared"))).toBe("extra");
    expect(await reopened.page.evaluate(url => fetch(url).then(response => response.json()), fixture.cacheUrl)).toEqual(cached);
    expect(fixture.cacheRequests).toBe(2);
    expect(await sessionPolicies(app)).toEqual(policies);
  });
});

test("asynchronous customization callbacks finish in their own window", async () => {
  await withApp("chat-actions-fixture.html", {
    customized: false,
    scripts: { "01-gate.js": "new Promise(resolve => { window.__releaseInjection = resolve; })" },
  }, async ({ app, page, id, fixture }) => {
    await page.waitForFunction(() => Boolean(window.__releaseInjection));
    const extra = await newWindow(app, fixture, id, { customized: false });
    await extra.page.waitForFunction(() => Boolean(window.__releaseInjection));
    await page.evaluate(() => window.__releaseInjection());
    await ready(page);
    expect(await page.evaluate(() => window.__windowScriptRuns)).toBe(1);
    expect(await extra.page.evaluate(() => window.__windowsReady)).toBeUndefined();
    await expect.poll(() => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), id)).toBe(true);
    await extra.page.evaluate(() => window.__releaseInjection());
    await ready(extra.page);
    expect(await extra.page.evaluate(() => window.__windowScriptRuns)).toBe(1);
    expect(await page.evaluate(() => window.__windowScriptRuns)).toBe(1);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(extra.page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => win.isVisible() && win.contentView.getVisible()))).toBe(true);
  });
});

for (const [binding, key, modifiers, showShortcut] of [
  ["Control+N", "N", ["control"], "CommandOrControl+Shift+Space"],
  ["Control+Alt+N", "N", ["control", "alt"], "Control+Alt+G"],
  ["Control+Shift+?", "?", ["control", "shift"], "CommandOrControl+Shift+Space"],
  ["Control+?", "?", ["control", "shift"], "CommandOrControl+Shift+Space"],
]) test(`New Window and ${binding} create and focus one window without accelerator duplication`, async () => {
  await withApp("chat-actions-fixture.html", { settings: { showShortcut, shortcuts: { newWindow: binding } } }, async ({ app, page, id, fixture }) => {
    expect(await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu().getMenuItemById("new-window");
      return { label: item.label, accelerator: item.accelerator, enabled: item.enabled };
    })).toEqual({ label: "New Window", accelerator: binding, enabled: true });
    await page.locator("textarea").fill("Keep typing here");
    await page.locator("textarea").focus();
    await page.evaluate(() => { window.__sourceDocument = window.__windowDocument; window.__unhandledKeys = 0; addEventListener("keydown", () => { window.__unhandledKeys++; }); });
    const next = app.waitForEvent("window");
    expect(await press(app, id, key, { modifiers })).toBe(true);
    const extraPage = await next;
    await extraPage.waitForURL(fixture.url);
    await ready(extraPage);
    const extraId = await windowId(app, extraPage);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(extraId);
    expect(await windowCount(app)).toBe(2);
    await focus(app, id);
    expect(await press(app, id, key, { modifiers, repeat: true })).toBe(true);
    const additional = ["shift", "alt", "meta"].filter(modifier => !modifiers.includes(modifier));
    for (const modifier of additional) expect(await press(app, id, key, { modifiers: [...modifiers, modifier] })).toBe(false);
    if (binding !== "Control+N") expect(await press(app, id, "N")).toBe(false);
    expect(await app.evaluate(({ BrowserWindow }, { id, key, modifiers }) => {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      BrowserWindow.fromId(id).webContents.emit("before-input-event", event, {
        type: "keyDown", key, control: true, alt: modifiers.includes("alt"), shift: modifiers.includes("shift"), meta: false, isComposing: true,
      });
      return event.defaultPrevented;
    }, { id, key, modifiers })).toBe(false);
    await page.waitForTimeout(200);
    expect(await windowCount(app)).toBe(2);
    expect(await page.evaluate(() => window.__unhandledKeys)).toBe(additional.length + Number(binding !== "Control+N"));
    await expect(page.locator("textarea")).toHaveValue("Keep typing here");
    expect(await page.evaluate(() => window.__sourceDocument === window.__windowDocument)).toBe(true);
    const menuWindow = await newWindow(app, fixture, id);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(menuWindow.id);
    expect(await windowCount(app)).toBe(3);
    expect(await app.evaluate(({ globalShortcut }, binding) => ({
      attempts: Object.keys(global.__windowsFixture.shortcuts),
      registered: [binding, "Control+N", "CommandOrControl+N"].some(key => globalShortcut.isRegistered(key)),
      trays: global.__windowsFixture.trays,
    }), binding)).toEqual({ attempts: [showShortcut], registered: false, trays: 1 });
    if (key === "?") {
      await focus(app, id);
      // Remove only input interception to prove the native shifted-punctuation
      // accelerator activates, independently of the matcher and menu label.
      await app.evaluate(({ BrowserWindow }, id) => {
        const wc = BrowserWindow.fromId(id).webContents;
        wc.__fixtureInputListeners = wc.listeners("before-input-event");
        for (const listener of wc.__fixtureInputListeners) wc.removeListener("before-input-event", listener);
      }, id);
      try {
        const native = app.waitForEvent("window");
        expect(await press(app, id, key, { modifiers })).toBe(false);
        const nativePage = await native;
        await nativePage.waitForURL(fixture.url);
        await ready(nativePage);
        expect(await windowCount(app)).toBe(4);
      } finally {
        await app.evaluate(({ BrowserWindow }, id) => {
          const wc = BrowserWindow.fromId(id).webContents;
          for (const listener of wc.__fixtureInputListeners) wc.on("before-input-event", listener);
          delete wc.__fixtureInputListeners;
        }, id);
      }
    }
  });
});

for (const custom of [false, true]) for (const state of ["sign-in", "failed-load"]) test(`${custom ? "remapped" : "default"} New Window is a native shell action on ${state}`, async () => {
  await withApp("chat-actions-fixture.html", { settings: custom ? { shortcuts: CUSTOM_SHORTCUTS } : {} }, async ({ app, page, id, fixture }) => {
    if (state === "sign-in") {
      await page.goto(`${fixture.altUrl}auth/login`);
      await page.evaluate(() => { document.body.innerHTML = '<form><input aria-label="Sign-in email"></form>'; window.__signInDocument = true; });
    } else {
      await app.evaluate(async ({ BrowserWindow }, { id, url }) => {
        await BrowserWindow.fromId(id).loadURL(url).catch(() => {});
      }, { id, url: `${fixture.url}__specshell-failed-load` });
      await expect.poll(() => app.evaluate(({}, id) => global.__windowsFixture.failedLoads.includes(id), id)).toBe(true);
    }
    await focus(app, id);
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("new-window").enabled)).toBe(true);
    const next = app.waitForEvent("window");
    expect(await press(app, id, "N", { modifiers: custom ? ["control", "alt"] : ["control"] })).toBe(true);
    const extra = await next;
    await extra.waitForURL(fixture.url);
    await ready(extra);
    expect(await windowCount(app)).toBe(2);
    if (state === "sign-in") expect(await page.evaluate(() => window.__signInDocument)).toBe(true);
    const menuWindow = await newWindow(app, fixture, id);
    expect(menuWindow.id).not.toBe(id);
    expect(await windowCount(app)).toBe(3);
  });
});

for (const custom of [false, true]) test(`${custom ? "remapped" : "default"} page shortcuts only change the receiving window`, async () => {
  await withApp("chat-actions-fixture.html", { settings: custom ? { shortcuts: CUSTOM_SHORTCUTS } : {} }, async ({ app, page, id, fixture }) => {
    await route(page, "/c/primary");
    await page.locator("textarea").fill("Primary draft");
    await page.evaluate(() => { window.__sourceDocument = window.__windowDocument; });
    const extra = await newWindow(app, fixture, id);
    await route(extra.page, "/settings/account");
    await focus(app, extra.id);
    await extra.page.locator("input").focus();
    await app.evaluate(({ BrowserWindow }, id) => {
      const wc = BrowserWindow.fromId(id).webContents;
      const execute = wc.executeJavaScript.bind(wc);
      wc.executeJavaScript = (script, ...args) => {
        // Navigation installs no confirmation observer. An unnecessary cleanup
        // round trip must not keep its lock and discard the next shortcut.
        if (script.endsWith(")(undefined, false, undefined, true)")) return new Promise(() => {});
        return execute(script, ...args);
      };
    }, extra.id);
    await press(app, extra.id, custom ? "C" : "X", { modifiers: ["alt"] });
    await expect(extra.page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    await press(app, extra.id, custom ? "H" : "Q", { modifiers: ["alt"] });
    await expect(extra.page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await extra.page.locator("textarea").focus();
    await press(app, extra.id, "T", { modifiers: custom ? ["control", "alt"] : ["control"] });
    await expect(extra.page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    expect(await extra.page.evaluate(() => window.__actionCounts)).toMatchObject({ codex: 1, home: 1, temporary: 1, newChat: 0, submitted: 0 });
    await expect(page.locator("textarea")).toHaveValue("Primary draft");
    expect(page.url()).toBe(`${fixture.url}c/primary`);
    expect(await page.evaluate(() => window.__sourceDocument === window.__windowDocument)).toBe(true);
    expect(await page.evaluate(() => window.__actionCounts)).toMatchObject({ home: 0, codex: 0, temporary: 0, submitted: 0 });
    await focus(app, id);
    await press(app, id, custom ? "C" : "X", { modifiers: ["alt"] });
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    await expect(extra.page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    await press(app, id, "P", { modifiers: custom ? ["control", "alt"] : ["alt"] });
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await press(app, id, custom ? "Y" : "S", { modifiers: ["alt"] });
    await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__actionCounts)).toMatchObject({ projects: 1, schedule: 1, projectsHeading: 0 });
    await expect(extra.page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    expect(await extra.page.evaluate(() => window.__actionCounts)).toMatchObject({ projects: 0, schedule: 0 });
  });
});

test("a pending temporary-chat confirmation keeps its target and does not block another window", async () => {
  await withApp("chat-actions-fixture.html", {}, async ({ app, page, id, fixture }) => {
    await route(page, "/settings/account");
    await page.evaluate(() => { window.__requireConfirmation = true; });
    const extra = await newWindow(app, fixture, id);
    await route(extra.page, "/c/independent");
    await focus(app, id);
    await press(app, id, "T");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await focus(app, extra.id);
    await press(app, extra.id, "X", { modifiers: ["alt"] });
    await expect(extra.page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    await press(app, extra.id, "T");
    await expect(extra.page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    // Resolve in the original renderer without changing native window focus.
    await page.evaluate(() => document.querySelector("#continue").click());
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.evaluate(() => document.querySelector("#continue").click());
    await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    expect(await extra.page.evaluate(() => window.__actionCounts)).toMatchObject({ codex: 1, newChat: 1, temporary: 1 });
    expect(await page.evaluate(() => window.__actionCounts)).toMatchObject({ codex: 0, newChat: 1, temporary: 1 });
    await expect.poll(() => page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
    await expect.poll(() => extra.page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
  });
});

for (const custom of [false, true]) test(`${custom ? "remapped" : "default"} Settings uses the menu owner or focused window and background navigation cannot change enablement`, async () => {
  await withApp("settings-navigation-fixture.html", { settings: custom ? { shortcuts: CUSTOM_SHORTCUTS } : {} }, async ({ app, page, id, fixture }) => {
    await page.locator("#prompt-textarea").fill("Primary draft");
    await page.evaluate(() => { window.__sourceDocument = window.__windowDocument; });
    const extra = await newWindow(app, fixture, id);
    let documentLoads = 0;
    extra.page.on("request", request => { if (request.resourceType() === "document") documentLoads++; });
    await focus(app, id);
    await clickMenuItem(app, "ChatGPT Settings", undefined, extra.id);
    await expect(extra.page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await expect(extra.page.locator('[data-app-shell-main-content-layout="full-bleed"] input')).toBeVisible();
    await expect(page.locator("#prompt-textarea")).toHaveValue("Primary draft");
    expect(await page.evaluate(() => window.__sourceDocument === window.__windowDocument)).toBe(true);
    expect(documentLoads).toBe(0);
    expect(await getZoomFactor(app, extra.id)).toBe(1.25);
    await expect(extra.page.locator("body")).toHaveCSS("font-family", "monospace");
    await extra.page.goBack();
    await focus(app, extra.id);
    await extra.page.locator("#composer-input").focus();
    await press(app, extra.id, ",", { modifiers: custom ? ["control", "alt"] : ["control"] });
    await expect(extra.page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await extra.page.goBack();
    await clickMenuItem(app, "ChatGPT Settings");
    await expect(extra.page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    const enabled = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").enabled);
    await extra.page.goto(fixture.altUrl);
    await focus(app, extra.id);
    await expect.poll(enabled).toBe(false);
    expect(await press(app, extra.id, ",", { modifiers: custom ? ["control", "alt"] : ["control"] })).toBe(false);
    expect(extra.page.url()).toBe(fixture.altUrl);
    await page.goto(`${fixture.url}background-primary`);
    await expect.poll(enabled).toBe(false);
    await focus(app, id);
    await expect.poll(enabled).toBe(true);
    await extra.page.goto(`${fixture.url}background-extra`);
    await ready(extra.page);
    await expect.poll(enabled).toBe(true);
    await focus(app, extra.id);
    await page.goto(fixture.altUrl);
    await expect.poll(enabled).toBe(true);
    await focus(app, id);
    await expect.poll(enabled).toBe(false);
  });
});

test("spellcheck, Vimium and existing shared zoom apply to all current and future windows", async () => {
  await withApp("chat-actions-fixture.html", { settings: { shortcuts: CUSTOM_SHORTCUTS } }, async ({ app, page, id, fixture, profile }) => {
    const extra = await newWindow(app, fixture, id);
    await focus(app, extra.id);
    await clickMenuItem(app, "Spellcheck", { checked: true }, extra.id);
    await clickMenuItem(app, "Vimium-Style Navigation", { checked: true }, extra.id);
    for (const current of [page, extra.page]) {
      await expect(current.locator("textarea")).toHaveAttribute("spellcheck", "true");
      await expect.poll(() => current.evaluate(() => window.__specShellVimiumNavigation.isEnabled())).toBe(true);
    }
    await clickZoomItem(app, "Zoom In", extra.id);
    for (const target of [id, extra.id]) await expect.poll(() => getZoomFactor(app, target)).toBeCloseTo(1.35, 5);
    expect(await press(app, extra.id, "-")).toBe(false);
    for (const target of [id, extra.id]) await expect.poll(() => getZoomFactor(app, target)).toBeCloseTo(1.25, 5);
    await clickZoomItem(app, "Zoom In", extra.id);
    await clickMenuItem(app, "Save Settings", undefined, extra.id);
    expect(profile.readSettings()).toMatchObject({ spellCheckEnabled: true, vimiumNavigationEnabled: true, zoomFactor: 1.35, shortcuts: CUSTOM_SHORTCUTS });
    const future = await newWindow(app, fixture, extra.id);
    await expect(future.page.locator("textarea")).toHaveAttribute("spellcheck", "true");
    expect(await future.page.evaluate(() => window.__specShellVimiumNavigation.isEnabled())).toBe(true);
    expect(await getZoomFactor(app, future.id)).toBeCloseTo(1.35, 5);
    await clickMenuItem(app, "Spellcheck", { checked: false }, id);
    await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }, id);
    for (const current of [page, extra.page, future.page]) {
      await expect(current.locator("textarea")).toHaveAttribute("spellcheck", "false");
      await expect.poll(() => current.evaluate(() => window.__specShellVimiumNavigation.isEnabled())).toBe(false);
    }
  });
});

test("Refresh, close-to-tray and New Window retain startup bindings after an external edit", async () => {
  await withApp("chat-actions-fixture.html", { settings: { showShortcut: "Control+Alt+G", shortcuts: CUSTOM_SHORTCUTS } }, async ({ app, page, id, fixture, profile }) => {
    const edited = { ...CUSTOM_SHORTCUTS, newWindow: "Control+Alt+M", settings: "Control+Alt+O", projects: "Control+Alt+J" };
    fs.writeFileSync(profile.settingsPath, JSON.stringify({ ...profile.readSettings(), shortcuts: edited }));
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), id);
    expect(page.isClosed()).toBe(false);
    expect(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), id)).toBe(false);
    await focus(app, id);
    const refreshed = page.waitForEvent("load");
    await clickMenuItem(app, "Refresh", undefined, id);
    await refreshed;
    await ready(page);
    expect(await press(app, id, "J", { modifiers: ["control", "alt"] })).toBe(false);
    expect(await press(app, id, "P", { modifiers: ["control", "alt"] })).toBe(true);
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect(await press(app, id, "M", { modifiers: ["control", "alt"] })).toBe(false);
    const next = app.waitForEvent("window");
    expect(await press(app, id, "N", { modifiers: ["control", "alt"] })).toBe(true);
    const extra = await next;
    await extra.waitForURL(fixture.url);
    await ready(extra);
    const extraId = await windowId(app, extra);
    await focus(app, extraId);
    expect(await press(app, extraId, "J", { modifiers: ["control", "alt"] })).toBe(false);
    expect(await press(app, extraId, "P", { modifiers: ["control", "alt"] })).toBe(true);
    await expect(extra.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect(await press(app, extraId, "O", { modifiers: ["control", "alt"] })).toBe(false);
    expect(await press(app, extraId, ",", { modifiers: ["control", "alt"] })).toBe(true);
    await expect(extra.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    expect(await app.evaluate(({ Menu }) => ["new-window", "chatgpt-settings"].map(id => Menu.getApplicationMenu().getMenuItemById(id).accelerator))).toEqual(["Control+Alt+N", "Control+Alt+,"]);
    expect(await windowCount(app)).toBe(2);
    await clickMenuItem(app, "Save Settings");
    expect(profile.readSettings()).toMatchObject({ showShortcut: "Control+Alt+G", shortcuts: CUSTOM_SHORTCUTS });
    expect(await app.evaluate(() => Object.keys(global.__windowsFixture.shortcuts))).toEqual(["Control+Alt+G"]);
  });
});

test("Refresh, Hide, Show and Full Screen honor owner/focus before the primary fallback", async () => {
  await withApp("chat-actions-fixture.html", {}, async ({ app, page, id, fixture }) => {
    const extra = await newWindow(app, fixture, id);
    await page.locator("textarea").fill("Primary draft");
    await page.evaluate(() => { window.__refreshMarker = true; });
    await extra.page.evaluate(() => { window.__refreshMarker = true; });
    const loaded = extra.page.waitForEvent("load");
    expect(await clickMenuItem(app, "Refresh", undefined, undefined, { focusedWindowId: extra.id }))
      .toEqual({ label: "Refresh", ownerId: null, focusedId: extra.id });
    await loaded;
    await ready(extra.page);
    expect(await extra.page.evaluate(() => window.__refreshMarker)).toBeUndefined();
    expect(await page.evaluate(() => window.__refreshMarker)).toBe(true);
    await expect(page.locator("textarea")).toHaveValue("Primary draft");
    expect(await clickMenuItem(app, "Hide", undefined, undefined, { focusedWindowId: extra.id }))
      .toEqual({ label: "Hide", ownerId: null, focusedId: extra.id });
    expect(await app.evaluate(({ BrowserWindow }, ids) => ids.map(id => BrowserWindow.fromId(id).isVisible()), [id, extra.id])).toEqual([true, false]);
    expect(await clickMenuItem(app, "Show", undefined, extra.id, { focusedWindowId: id }))
      .toEqual({ label: "Show", ownerId: extra.id, focusedId: id });
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(extra.id);
    expect(await clickZoomItem(app, "Full Screen", undefined, { focusedWindowId: extra.id }))
      .toEqual({ label: "Full Screen", ownerId: null, focusedId: extra.id });
    expect(await app.evaluate(() => global.__windowsFixture.fullscreen.at(-1))).toEqual({ id: extra.id, value: true });
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setFullScreen(false), extra.id);
    expect(await clickZoomItem(app, "Full Screen", extra.id, { focusedWindowId: id }))
      .toEqual({ label: "Full Screen", ownerId: extra.id, focusedId: id });
    expect(await app.evaluate(() => global.__windowsFixture.fullscreen)).toEqual([
      { id: extra.id, value: true }, { id: extra.id, value: false }, { id: extra.id, value: true },
    ]);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setFullScreen(false), extra.id);
    expect(await clickMenuItem(app, "Hide", undefined, extra.id, { focusedWindowId: id }))
      .toEqual({ label: "Hide", ownerId: extra.id, focusedId: id });
    expect(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), id)).toBe(true);
    await app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.hide(); });
    expect(await clickMenuItem(app, "Show", undefined, undefined, { focusedWindowId: null }))
      .toEqual({ label: "Show", ownerId: null, focusedId: null });
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(id);
    expect(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), extra.id)).toBe(false);
  });
});

test("tray/global reveal and a real second executable launch retain one primary and one tray", async () => {
  await withApp("chat-actions-fixture.html", {}, async ({ app, page, id, fixture, profile, entry }) => {
    const extra = await newWindow(app, fixture, id);
    await page.evaluate(() => { document.cookie = "lifecycle=retained; path=/"; });
    await page.evaluate(() => { window.__trayRefresh = true; });
    await extra.page.evaluate(() => { window.__trayRefresh = true; });
    await focus(app, extra.id);
    const refreshed = page.waitForEvent("load");
    await app.evaluate(() => global.__windowsFixture.trayMenu.items.find(item => item.label === "Refresh").click());
    await refreshed;
    await ready(page);
    expect(await page.evaluate(() => window.__trayRefresh)).toBeUndefined();
    expect(await extra.page.evaluate(() => window.__trayRefresh)).toBe(true);
    await focus(app, extra.id);
    await app.evaluate(() => {
      const zoom = global.__windowsFixture.trayMenu.items.find(item => item.label === "Zoom");
      zoom.submenu.items.find(item => item.label === "Full Screen").click();
    });
    expect(await app.evaluate(() => global.__windowsFixture.fullscreen.at(-1))).toEqual({ id, value: true });
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setFullScreen(false), id);
    await app.evaluate(() => global.__windowsFixture.trayMenu.items.find(item => item.label === "Hide").click());
    expect(await app.evaluate(({ BrowserWindow }, ids) => ids.map(id => BrowserWindow.fromId(id).isVisible()), [id, extra.id])).toEqual([false, true]);
    await focus(app, id);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), id);
    expect(page.isClosed()).toBe(false);
    expect(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(), id)).toBe(false);
    await focus(app, extra.id);
    await app.evaluate(({ BrowserWindow }, extraId) => {
      const item = global.__windowsFixture.trayMenu.items.find(item => item.label === "Show");
      item.click(item, BrowserWindow.fromId(extraId));
    }, extra.id);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(id);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).hide(), id);
    await focus(app, extra.id);
    await app.evaluate(() => global.__windowsFixture.shortcuts["CommandOrControl+Shift+Space"]());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(id);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).hide(), id);
    await focus(app, extra.id);
    const child = spawn(require("electron"), [entry], {
      stdio: "ignore",
      env: { ...process.env, NODE_ENV: "test", SPECSHELL_E2E_URL: fixture.url,
        XDG_CONFIG_HOME: path.join(profile.root, "config"), XDG_DATA_HOME: path.join(profile.root, "data"), XDG_CACHE_HOME: path.join(profile.root, "cache") },
    });
    try {
      const exited = new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => resolve(code)); });
      const [exitCode] = await Promise.all([
        exited,
        expect.poll(() => app.evaluate(() => global.__windowsFixture.secondInstances)).toBe(1),
      ]);
      expect(exitCode).toBe(0);
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(id);
      expect(await windowCount(app)).toBe(2);
      expect(await app.evaluate(() => [global.__windowsFixture.trayAttempts, global.__windowsFixture.trays])).toEqual([1, 1]);
      await extra.page.close();
      await expect.poll(() => windowCount(app)).toBe(1);
      expect(await page.evaluate(() => document.cookie)).toContain("lifecycle=retained");
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const stopped = new Promise(resolve => child.once("close", resolve));
        child.kill();
        await stopped;
      }
    }
  });
});

test("without a tray closing the primary promotes its survivor and the final close exits", async () => {
  await withApp("chat-actions-fixture.html", { tray: false }, async ({ app, page, id, fixture }) => {
    const extra = await newWindow(app, fixture, id);
    await Promise.all([page.waitForEvent("close"), app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), id)]);
    expect(await windowCount(app)).toBe(1);
    await extra.page.locator("textarea").fill("Surviving draft");
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).hide(), extra.id);
    await clickMenuItem(app, "Show");
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)).toBe(extra.id);
    await expect(extra.page.locator("textarea")).toHaveValue("Surviving draft");
    expect(await app.evaluate(() => [global.__windowsFixture.trayAttempts, global.__windowsFixture.trays])).toEqual([1, 0]);
    const closed = app.waitForEvent("close");
    app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), extra.id).catch(() => {});
    await closed;
    expect(extra.page.isClosed()).toBe(true);
  });
});

for (const action of ["shortcut", "application menu", "tray menu"]) test(`explicit Quit from ${action} closes extra and hidden primary windows`, async () => {
  await withApp("chat-actions-fixture.html", { settings: { shortcuts: CUSTOM_SHORTCUTS } }, async ({ app, page, id, fixture }) => {
    const extra = await newWindow(app, fixture, id);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).hide(), id);
    await focus(app, extra.id);
    const closed = app.waitForEvent("close");
    if (action === "shortcut") {
      app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.sendInputEvent({ type: "keyDown", keyCode: "Q", modifiers: ["control"] }), extra.id).catch(() => {});
    } else if (action === "application menu") clickMenuItem(app, "Quit", undefined, extra.id).catch(() => {});
    else app.evaluate(() => global.__windowsFixture.trayMenu.items.find(item => item.label === "Quit").click()).catch(() => {});
    await closed;
    expect(page.isClosed()).toBe(true);
    expect(extra.page.isClosed()).toBe(true);
  });
});

for (const mode of ["browser", "native"]) test(`${mode}: extra windows retain security and the active identity despite pending Performance mode`, async () => {
  await withApp("chat-actions-fixture.html", { settings: { userAgentMode: mode } }, async ({ app, page, id, fixture, profile }) => {
    const active = await page.evaluate(() => navigator.userAgent);
    const pending = mode === "browser" ? "native" : "browser";
    await app.evaluate(({ Menu }, pending) => Menu.getApplicationMenu().getMenuItemById(pending === "native" ? "performance-mode-on" : "performance-mode-off").click(), pending);
    await expect.poll(() => profile.readSettings().userAgentMode).toBe(pending);
    const extra = await newWindow(app, fixture, id);
    expect(fixture.initialPageAgents).toEqual([active, active]);
    expect(await extra.page.evaluate(() => navigator.userAgent)).toBe(active);
    const network = await extra.page.evaluate(url => fetch(url).then(response => response.json()), `${fixture.cacheUrl}?mode=${mode}`);
    expect(network.agent).toBe(active);
    expect(await app.evaluate(({ app, BrowserWindow, session }, active) => ({
      fallback: app.userAgentFallback === active,
      shared: BrowserWindow.getAllWindows().every(win => win.webContents.session === session.defaultSession),
      windows: BrowserWindow.getAllWindows().map(win => {
        const wc = win.webContents;
        const prefs = wc.getLastWebPreferences();
        wc.openDevTools();
        return { identity: wc.getUserAgent() === active && wc.session.getUserAgent() === active,
          preferences: [prefs.contextIsolation, prefs.nodeIntegration, prefs.sandbox, prefs.webSecurity],
          devtools: wc.isDevToolsOpened(), bluetooth: wc.listenerCount("select-bluetooth-device") };
      }),
    }), active)).toEqual({ fallback: true, shared: true, windows: [
      { identity: true, preferences: [true, false, true, true], devtools: false, bluetooth: 1 },
      { identity: true, preferences: [true, false, true, true], devtools: false, bluetooth: 1 },
    ] });
    await extra.page.waitForTimeout(200);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win => win.webContents.isDevToolsOpened()))).toBe(false);
    expect(await extra.page.evaluate(() => [typeof require, typeof process, typeof module, typeof globalThis.electron])).toEqual(["undefined", "undefined", "undefined", "undefined"]);
    await trackExternalOpens(app);
    await extra.page.evaluate(() => {
      window.open("https://example.test/extra-popup", "_blank");
      const anchor = document.createElement("a");
      anchor.href = "http://example.test/extra-anchor"; anchor.target = "_blank"; document.body.append(anchor); anchor.click();
      for (const url of ["file:///fixture-denied", "mailto:fixture@example.test", "data:text/html,denied"]) window.open(url, "_blank");
    });
    await expect.poll(() => readExternalOpens(app)).toEqual(["https://example.test/extra-popup", "http://example.test/extra-anchor"]);
    expect(await windowCount(app)).toBe(2);
    await extra.page.evaluate(() => { location.href = "https://untrusted.example.test/extra"; });
    await expect.poll(() => readExternalOpens(app)).toContain("https://untrusted.example.test/extra");
    expect(extra.page.url()).toBe(fixture.url);
    await extra.page.evaluate(() => { location.href = "/redirect-out"; });
    await expect.poll(() => readExternalOpens(app)).toContain("https://untrusted.example.test/redirected");
    expect(extra.page.url()).toBe(fixture.url);
    expect(await extra.page.evaluate(async () => ({
      notifications: await Notification.requestPermission(),
      location: (await navigator.permissions.query({ name: "geolocation" })).state,
    }))).toEqual({ notifications: "granted", location: "denied" });
    await extra.page.evaluate(url => { location.href = url; }, fixture.altUrl);
    await extra.page.waitForURL(fixture.altUrl);
    await extra.page.waitForTimeout(300);
    expect(await extra.page.evaluate(async () => ({
      script: window.__windowsReady === true,
      vimium: Boolean(window.__specShellVimiumNavigation),
      font: getComputedStyle(document.body).fontFamily === "monospace",
      notifications: await Notification.requestPermission(),
      queried: (await navigator.permissions.query({ name: "notifications" })).state,
    }))).toEqual({ script: false, vimium: false, font: false, notifications: "denied", queried: "denied" });
    await extra.page.evaluate(url => { location.href = url; }, fixture.url);
    await extra.page.waitForURL(fixture.url);
    await ready(extra.page);
    await expect(extra.page.locator("body")).toHaveCSS("font-family", "monospace");
    expect(await page.evaluate(() => window.__windowScriptRuns)).toBe(1);
    expect(await sessionPolicies(app)).toEqual({ installs: { setPermissionRequestHandler: 1, setPermissionCheckHandler: 1, setDevicePermissionHandler: 1 }, listeners: [1, 1, 1] });
  });
});

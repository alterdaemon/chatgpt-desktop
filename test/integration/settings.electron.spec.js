const fs = require("fs");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const {
  clickMenuItem,
  clickZoomItem,
  createProfile,
  getZoomFactor,
  launchApp,
} = require("../helpers/launch-app");

test.describe.configure({ mode: "serial" });

const DEFAULT_SHORTCUTS = {
  newWindow: "Control+N",
  settings: "Control+,",
  home: "Alt+Q",
  codex: "Alt+X",
  projects: "Alt+P",
  schedule: "Alt+S",
  temporary: "Control+T",
};
const DEFAULT_SETTINGS = {
  spellCheckEnabled: false,
  showShortcut: "CommandOrControl+Shift+Space",
  zoomFactor: 1,
  vimiumNavigationEnabled: true,
  trustedNavigationHosts: [],
  userAgentMode: "browser",
  shortcuts: DEFAULT_SHORTCUTS,
};

function press(app, key, modifiers, repeat = false) {
  return app.evaluate(({ BrowserWindow }, { key, modifiers, repeat }) => new Promise(resolve => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.once("before-input-event", event => resolve(event.defaultPrevented));
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  }), { key, modifiers, repeat });
}

for (const [name, editor, modifiers, key = ",", binding = "Control+,"] of [
  ["Control+,", "#prompt-textarea", ["control"]],
  ["Control+, in the current composer", "#composer-input", ["control"]],
  ["remapped Control+Alt+,", "#composer-input", ["control", "alt"], ",", "Control+Alt+,"],
  ["remapped shifted punctuation", "#composer-input", ["control", "shift"], "?", "Control+Shift+?"],
  ["remapped implicit shifted punctuation", "#composer-input", ["control", "shift"], "?", "Control+?"],
]) test(`${name} opens actual Settings while typing without a global shortcut`, async () => {
  const fixture = await startFixtureServer("settings-navigation-fixture.html");
  const profile = createProfile({ css: "body { font-family: monospace !important; font-size: 19px !important; }", settings: JSON.stringify({ ...DEFAULT_SETTINGS, zoomFactor: 1.25, shortcuts: { settings: binding } }) });
  const app = await launchApp(profile, fixture.url);
  try {
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await page.evaluate(() => {
      window.__settingsDocumentMarker = true;
      window.__settingsTransitions = 0;
      addEventListener("popstate", () => { window.__settingsTransitions++; });
    });
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      const execute = wc.executeJavaScript.bind(wc);
      wc.__fixtureSettingsCalls = 0;
      wc.executeJavaScript = (script, ...args) => {
        if (script.includes("const target =") && script.includes("/settings/account")) wc.__fixtureSettingsCalls++;
        return execute(script, ...args);
      };
    });
    let documentRequests = 0;
    page.on("request", request => { if (request.resourceType() === "document") documentRequests++; });
    await page.locator(editor).focus();
    expect(await app.evaluate(({ globalShortcut }, binding) => globalShortcut.isRegistered(binding), binding)).toBe(false);
    expect(await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu().getMenuItemById("chatgpt-settings");
      return { accelerator: item.accelerator, enabled: item.enabled };
    })).toEqual({ accelerator: binding, enabled: true });
    expect(await app.evaluate(({ BrowserWindow }, { key, modifiers }) => {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      BrowserWindow.getAllWindows()[0].webContents.emit("before-input-event", event, {
        type: "keyDown", key, code: key === "," ? "Comma" : "Slash", control: true,
        alt: modifiers.includes("alt"), shift: modifiers.includes("shift"), meta: false, isComposing: true,
      });
      return event.defaultPrevented;
    }, { key, modifiers })).toBe(false);
    // CDP keyboard events bypass before-input-event; use Electron's input pipeline.
    expect(await press(app, key, modifiers)).toBe(true);
    await expect(page).toHaveURL(new URL("/settings/account", fixture.url).href);
    await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await expect(page.locator('[data-app-shell-main-content-layout="full-bleed"] input')).toBeVisible();
    await expect(page.locator(editor)).toHaveCount(0);
    expect(await page.evaluate(() => window.__settingsDocumentMarker)).toBe(true);
    expect(documentRequests).toBe(0);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(page.locator("body")).toHaveCSS("font-size", "19px");
    expect(await press(app, key, modifiers, true)).toBe(true);
    expect(await page.evaluate(() => window.__settingsTransitions)).toBe(1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.__fixtureSettingsCalls)).toBe(1);
    await page.goBack();
    await expect(page.locator(editor)).toBeVisible();
    // The old shortcut is not intercepted and must not reopen Settings.
    await app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.sendInputEvent({ type: "keyDown", keyCode: ".", modifiers: ["control"] });
      wc.sendInputEvent({ type: "keyUp", keyCode: ".", modifiers: ["control"] });
    });
    expect(page.url()).toBe(fixture.url);
    expect(await page.evaluate(() => window.__settingsDocumentMarker)).toBe(true);
    if (binding !== "Control+,") {
      expect(await press(app, ",", ["control"])).toBe(false);
      // Model a layout whose unshifted physical Comma produces semicolon.
      expect(await app.evaluate(({ BrowserWindow }) => {
        const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        BrowserWindow.getAllWindows()[0].webContents.emit("before-input-event", event,
          { type: "keyDown", key: ";", code: "Comma", control: true, alt: false, shift: false, meta: false });
        return event.defaultPrevented;
      })).toBe(false);
      expect(page.url()).toBe(fixture.url);
    }
    if (key === "?") {
      await page.evaluate(() => { window.__settingsTransitions = 0; });
      await clickMenuItem(app, "ChatGPT Settings");
      await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
      expect(await page.evaluate(() => window.__settingsTransitions)).toBe(1);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.__fixtureSettingsCalls)).toBe(2);
      await page.goBack();
      await expect(page.locator(editor)).toBeVisible();
      await page.evaluate(() => { window.__settingsTransitions = 0; });
      // Independently exercise Electron's accelerator, not just the input matcher
      // and the menu's displayed string. Restore all listeners even on failure.
      await app.evaluate(({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents;
        wc.__fixtureInputListeners = wc.listeners("before-input-event");
        for (const listener of wc.__fixtureInputListeners) wc.removeListener("before-input-event", listener);
      });
      try {
        await press(app, key, modifiers);
        await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
        expect(await page.evaluate(() => window.__settingsTransitions)).toBe(1);
        expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.__fixtureSettingsCalls)).toBe(3);
      } finally {
        await app.evaluate(({ BrowserWindow }) => {
          const wc = BrowserWindow.getAllWindows()[0].webContents;
          for (const listener of wc.__fixtureInputListeners) wc.on("before-input-event", listener);
          delete wc.__fixtureInputListeners;
        });
      }
      expect(documentRequests).toBe(0);
      expect(await page.evaluate(() => window.__settingsDocumentMarker)).toBe(true);
      expect(await getZoomFactor(app)).toBe(1.25);
      await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    }
  } finally {
    await app.close();
    await fixture.close();
    profile.remove();
  }
});

test("ChatGPT Settings menu fallback opens Settings and is disabled outside the application origin", async () => {
  const fixture = await startFixtureServer("settings-navigation-fixture.html");
  const profile = createProfile({ settings: JSON.stringify({ trustedNavigationHosts: ["localhost"] }) });
  const app = await launchApp(profile, fixture.url);
  try {
    const page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await page.evaluate(() => { window.__settingsDocumentMarker = true; });
    await clickMenuItem(app, "ChatGPT Settings");
    await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__settingsDocumentMarker)).toBe(true);
    await page.goto(fixture.altUrl);
    await expect.poll(() => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").enabled)).toBe(false);
    const prevented = await app.evaluate(({ BrowserWindow }) => new Promise(resolve => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.once("before-input-event", event => resolve(event.defaultPrevented));
      wc.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["control"] });
      wc.sendInputEvent({ type: "keyUp", keyCode: ",", modifiers: ["control"] });
    }));
    expect(prevented).toBe(false);
    expect(page.url()).toBe(fixture.altUrl);
  } finally {
    await app.close();
    await fixture.close();
    profile.remove();
  }
});

test.describe("menus, zoom and spellcheck", () => {
  let app;
  let page;
  let fixture;
  let profile;

  test.beforeAll(async () => {
    fixture = await startFixtureServer();
    profile = createProfile();
    app = await launchApp(profile, fixture.url);
    page = await app.firstWindow();
    await page.waitForURL(fixture.url);
    await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));
  });

  test.afterAll(async () => {
    await app?.close();
    await fixture?.close();
    profile?.remove();
  });

  test("exposes the expected application menu with accelerators", async () => {
    const menu = await app.evaluate(({ Menu }) => {
      const root = Menu.getApplicationMenu().items[0];
      return {
        rootLabel: root.label,
        labels: root.submenu.items.map((item) => item.label),
        newWindow: root.submenu.items.filter((item) => item.id === "new-window")
          .map((item) => ({ label: item.label, accelerator: item.accelerator, enabled: item.enabled })),
        quitAccelerator: root.submenu.items.find((item) => item.label === "Quit").accelerator,
        zoom: root.submenu.items
          .find((item) => item.label === "Zoom")
          .submenu.items.map((item) => ({ label: item.label, accelerator: item.accelerator })),
      };
    });

    expect(menu.rootLabel).toBe("Application");
    expect(menu.labels).toEqual([
      "Show",
      "Hide",
      "New Window",
      "Refresh",
      "ChatGPT Settings",
      "Zoom",
      "Spellcheck",
      "Vimium-Style Navigation",
      "Performance mode (next launch)",
      "Save Settings",
      "About",
      "Help",
      "Quit",
    ]);
    expect(menu.newWindow).toEqual([{ label: "New Window", accelerator: "Control+N", enabled: true }]);
    expect(menu.quitAccelerator).toBe("CommandOrControl+Q");
    expect(menu.zoom).toEqual([
      { label: "Actual", accelerator: null },
      { label: "Zoom In", accelerator: "CommandOrControl+Plus" },
      { label: "Zoom Out", accelerator: "CommandOrControl+-" },
      { label: "Full Screen", accelerator: null },
    ]);
  });

  test("zooms in, out and back to actual size", async () => {
    expect(await getZoomFactor(app)).toBeCloseTo(1, 5);

    await clickZoomItem(app, "Zoom In");
    expect(await getZoomFactor(app)).toBeCloseTo(1.1, 5);

    await clickZoomItem(app, "Zoom In");
    expect(await getZoomFactor(app)).toBeCloseTo(1.2, 5);

    await clickZoomItem(app, "Zoom Out");
    expect(await getZoomFactor(app)).toBeCloseTo(1.1, 5);

    await clickZoomItem(app, "Actual");
    expect(await getZoomFactor(app)).toBeCloseTo(1, 5);
  });

  test("About shows the public specShell identity and current runtime versions", async () => {
    const about = await app.evaluate(({ dialog, Menu, app }) => {
      let shown;
      const original = dialog.showMessageBox;
      dialog.showMessageBox = options => { shown = options; return Promise.resolve({ response: 0 }); };
      try {
        Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === "About").click();
        return { shown, version: app.getVersion(), electron: process.versions.electron };
      } finally { dialog.showMessageBox = original; }
    });
    expect(about.shown.title).toBe("About specShell");
    expect(about.shown.message).toBe("specShell");
    expect(about.shown.detail).toContain(`Version: ${require("../../package.json").version}`);
    expect(about.shown.detail).toContain(`Electron: ${about.electron}`);
  });

  test("clamps zoom to the supported range in both directions", async () => {
    for (let index = 0; index < 25; index += 1) {
      await clickZoomItem(app, "Zoom In");
    }
    expect(await getZoomFactor(app)).toBeCloseTo(3, 5);

    for (let index = 0; index < 40; index += 1) {
      await clickZoomItem(app, "Zoom Out");
    }
    expect(await getZoomFactor(app)).toBeCloseTo(0.5, 5);

    await clickZoomItem(app, "Actual");
    expect(await getZoomFactor(app)).toBeCloseTo(1, 5);
  });

  test("persists the current zoom factor through Save Settings", async () => {
    await clickZoomItem(app, "Zoom In");
    await clickZoomItem(app, "Zoom In");
    await clickMenuItem(app, "Save Settings");

    await expect.poll(() => profile.readSettings().zoomFactor).toBeCloseTo(1.2, 5);

    await clickZoomItem(app, "Actual");
    await clickMenuItem(app, "Save Settings");
    await expect.poll(() => profile.readSettings().zoomFactor).toBeCloseTo(1, 5);
  });

  test("toggles spellcheck through the menu and applies it to the page", async () => {
    expect(await page.locator("#prompt-textarea").getAttribute("spellcheck")).not.toBe("true");

    await clickMenuItem(app, "Spellcheck", { checked: true });
    await expect.poll(() => profile.readSettings().spellCheckEnabled).toBe(true);
    await expect
      .poll(() => page.locator("#prompt-textarea").getAttribute("spellcheck"))
      .toBe("true");

    await clickMenuItem(app, "Spellcheck", { checked: false });
    await expect.poll(() => profile.readSettings().spellCheckEnabled).toBe(false);
    await expect
      .poll(() => page.locator("#prompt-textarea").getAttribute("spellcheck"))
      .toBe("false");
  });

  test("keeps the menu checkbox state in step with the stored settings", async () => {
    await clickMenuItem(app, "Spellcheck", { checked: true });
    await expect
      .poll(() =>
        app.evaluate(({ Menu }) =>
          Menu.getApplicationMenu().items[0].submenu.items.find(
            (item) => item.label === "Spellcheck"
          ).checked
        )
      )
      .toBe(true);

    await clickMenuItem(app, "Spellcheck", { checked: false });
    await expect
      .poll(() =>
        app.evaluate(({ Menu }) =>
          Menu.getApplicationMenu().items[0].submenu.items.find(
            (item) => item.label === "Spellcheck"
          ).checked
        )
      )
      .toBe(false);
  });
});

test.describe("settings file handling at startup", () => {
  let fixture;

  test.beforeAll(async () => {
    fixture = await startFixtureServer();
  });

  test.afterAll(async () => {
    await fixture?.close();
  });

  test("applies a valid settings file on launch", async () => {
    const profile = createProfile({
      settings: JSON.stringify({
        spellCheckEnabled: true,
        showShortcut: "Control+Alt+G",
        zoomFactor: 1.5,
        vimiumNavigationEnabled: false,
      }),
    });
    const app = await launchApp(profile, fixture.url);

    try {
      const page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));

      expect(await getZoomFactor(app)).toBeCloseTo(1.5, 5);
      await expect
        .poll(() => page.evaluate(() => window.__specShellVimiumNavigation.isEnabled()))
        .toBe(false);
      await expect
        .poll(() => page.locator("#prompt-textarea").getAttribute("spellcheck"))
        .toBe("true");
      expect(profile.readSettings()).toEqual({
        ...DEFAULT_SETTINGS, spellCheckEnabled: true, showShortcut: "Control+Alt+G",
        zoomFactor: 1.5, vimiumNavigationEnabled: false,
      });
    } finally {
      await app.close();
      profile.remove();
    }
  });

  test("fills a partial local map, normalizes aliases and defaults only malformed entries", async () => {
    const profile = createProfile({ settings: JSON.stringify({
      showShortcut: "Control+Alt+G", zoomFactor: 1.5,
      shortcuts: { projects: "ctrl+alt+p", temporary: null, unknown: "Alt+U" },
    }) });
    let app;
    try {
      app = await launchApp(profile, fixture.url);
      await (await app.firstWindow()).waitForURL(fixture.url);
      expect(profile.readSettings()).toEqual({
        ...DEFAULT_SETTINGS, showShortcut: "Control+Alt+G", zoomFactor: 1.5,
        shortcuts: { ...DEFAULT_SHORTCUTS, projects: "Control+Alt+P" },
      });
    } finally { await app?.close(); profile.remove(); }
  });

  test("unrelated saves retain the active local map and Quit/edit/relaunch restores replacements", async () => {
    const navigation = await startFixtureServer("settings-navigation-fixture.html");
    const shortcuts = { ...DEFAULT_SHORTCUTS, settings: "Control+Alt+,", projects: "Control+Alt+P" };
    const profile = createProfile({ settings: JSON.stringify({ showShortcut: "Control+Alt+G", shortcuts }) });
    let app;
    try {
      app = await launchApp(profile, navigation.url);
      await (await app.firstWindow()).waitForURL(navigation.url);
      const retained = () => expect(profile.readSettings()).toMatchObject({ showShortcut: "Control+Alt+G", shortcuts });
      retained();
      await clickMenuItem(app, "Spellcheck", { checked: true });
      retained();
      await clickZoomItem(app, "Zoom In");
      retained();
      await clickMenuItem(app, "Vimium-Style Navigation", { checked: false });
      retained();
      await app.evaluate(async ({ Menu, dialog }) => {
        const showMessageBox = dialog.showMessageBox;
        dialog.showMessageBox = async () => ({ response: 1 });
        try { await Menu.getApplicationMenu().getMenuItemById("performance-mode-on").click(); }
        finally { dialog.showMessageBox = showMessageBox; }
      });
      retained();
      await clickMenuItem(app, "Save Settings");
      expect(profile.readSettings()).toEqual({
        ...DEFAULT_SETTINGS, spellCheckEnabled: true, showShortcut: "Control+Alt+G", zoomFactor: expect.any(Number),
        vimiumNavigationEnabled: false, userAgentMode: "native", shortcuts,
      });
      expect(profile.readSettings().zoomFactor).toBeCloseTo(1.1, 5);
      const closed = app.waitForEvent("close");
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: "keyDown", keyCode: "Q", modifiers: ["control"] })).catch(() => {});
      await closed;
      app = null;
      shortcuts.settings = "Control+Alt+O";
      fs.writeFileSync(profile.settingsPath, JSON.stringify({ ...profile.readSettings(), shortcuts }));
      app = await launchApp(profile, navigation.url);
      const page = await app.firstWindow();
      await page.waitForURL(navigation.url);
      retained();
      expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").accelerator)).toBe("Control+Alt+O");
      expect(await press(app, ",", ["control", "alt"])).toBe(false);
      expect(await press(app, "O", ["control", "alt"])).toBe(true);
      await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
      expect(await getZoomFactor(app)).toBeCloseTo(1.1, 5);
    } finally { await app?.close(); await navigation.close(); profile.remove(); }
  });

  test("starts with fresh defaults and leaves populated former directories untouched and unused", async () => {
    const profile = createProfile();
    const formerFiles = {
      "config/chatgpt-desktop/settings.json": JSON.stringify({ zoomFactor: 2, spellCheckEnabled: true, vimiumNavigationEnabled: false, userAgentMode: "native" }),
      "config/chatgpt-desktop/styles/custom.css": "#thread { border-top: 9px solid rgb(9, 8, 7) !important; }",
      "config/chatgpt-desktop/scripts/old.js": "window.__formerCustomization = true;",
      "data/chatgpt-desktop/retained-state": "former-profile-state",
      "cache/chatgpt-desktop/retained-cache": "former-cache-state",
    };
    for (const [name, contents] of Object.entries(formerFiles)) {
      const filename = path.join(profile.root, name);
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, contents);
    }
    const formerState = () => {
      const state = {};
      const visit = filename => {
        const stat = fs.statSync(filename);
        state[path.relative(profile.root, filename)] = {
          mode: stat.mode & 0o777, contents: stat.isDirectory() ? null : fs.readFileSync(filename),
        };
        if (stat.isDirectory()) for (const name of fs.readdirSync(filename)) visit(path.join(filename, name));
      };
      for (const kind of ["config", "data", "cache"]) visit(path.join(profile.root, kind, "chatgpt-desktop"));
      return state;
    };
    const before = formerState();
    let app;
    try {
      app = await launchApp(profile, fixture.url);
      const page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
      await page.waitForFunction(() => window.__specShellVimiumNavigation?.isEnabled());
      expect(profile.readSettings()).toEqual(DEFAULT_SETTINGS);
      expect(await getZoomFactor(app)).toBe(1);
      expect(await page.evaluate(() => window.__formerCustomization)).toBeUndefined();
      await expect(page.locator("#thread")).not.toHaveCSS("border-top-width", "9px");
      expect(await app.evaluate(async ({ app, session }, url) => ({
        name: app.getName(), path: app.getPath("userData"), crashDumps: app.getPath("crashDumps"),
        cookies: (await session.defaultSession.cookies.get({ url })).length,
      }), fixture.url)).toEqual({
        name: "specShell", path: path.join(profile.root, "data", "specshell"),
        crashDumps: path.join(profile.root, "cache", "specshell", "crashpad"), cookies: 0,
      });
      expect(fs.readdirSync(path.join(profile.configPath, "styles"))).toEqual([]);
      expect(fs.readdirSync(path.join(profile.configPath, "scripts"))).toEqual([]);
      await app.close();
      app = null;
      expect(formerState()).toEqual(before);
    } finally { await app?.close(); profile.remove(); }
  });

  test("retains new specshell settings, customizations and persistent profile state across restarts", async () => {
    const profile = createProfile({
      settings: JSON.stringify({ zoomFactor: 1.25, spellCheckEnabled: true, userAgentMode: "browser" }),
      css: "#thread { border-top: 8px solid rgb(3, 2, 1) !important; }",
      scripts: { "persistent.js": "window.__specShellCustomization = true;" },
    });
    const dataPath = path.join(profile.root, "data", "specshell");
    fs.mkdirSync(dataPath, { recursive: true });
    const retained = path.join(dataPath, "retained-state");
    fs.writeFileSync(retained, "existing-state");
    let app;
    try {
      app = await launchApp(profile, fixture.url);
      let page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await page.evaluate(() => localStorage.setItem("specshell-state", "retained"));
      await app.evaluate(async ({ session }, url) => {
        await session.defaultSession.cookies.set({ url, name: "specshell-fixture", value: "retained", httpOnly: true, expirationDate: Date.now() / 1000 + 3600 });
        await session.defaultSession.cookies.flushStore();
        session.defaultSession.flushStorageData();
      }, fixture.url);
      await app.close();
      app = await launchApp(profile, fixture.url);
      page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await page.waitForFunction(() => window.__specShellCustomization === true);
      await expect(page.locator("#thread")).toHaveCSS("border-top-width", "8px");
      expect(await getZoomFactor(app)).toBe(1.25);
      expect(await page.evaluate(() => localStorage.getItem("specshell-state"))).toBe("retained");
      expect(await app.evaluate(async ({ app, session }, url) => ({
        name: app.getName(), path: app.getPath("userData"),
        cookie: (await session.defaultSession.cookies.get({ url, name: "specshell-fixture" }))[0]?.value,
      }), fixture.url)).toEqual({ name: "specShell", path: dataPath, cookie: "retained" });
      expect(profile.readSettings()).toMatchObject({ zoomFactor: 1.25, spellCheckEnabled: true, userAgentMode: "browser" });
      expect(fs.readFileSync(retained, "utf8")).toBe("existing-state");
      for (const root of ["config", "data", "cache"]) expect(fs.existsSync(path.join(profile.root, root, "specshell"))).toBe(true);
    } finally { await app?.close(); profile.remove(); }
  });

  test("recovers from a malformed settings file by rewriting defaults", async () => {
    const profile = createProfile({ settings: "{ this is not json" });
    const app = await launchApp(profile, fixture.url);

    try {
      const page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await expect(page.locator("#thread")).toBeVisible();

      await expect.poll(() => profile.readSettings()).toEqual(DEFAULT_SETTINGS);
    } finally {
      await app.close();
      profile.remove();
    }
  });

  test("clamps an out-of-range persisted zoom factor", async () => {
    const profile = createProfile({ settings: JSON.stringify({ zoomFactor: 99 }) });
    const app = await launchApp(profile, fixture.url);

    try {
      const page = await app.firstWindow();
      await page.waitForURL(fixture.url);
      await expect(page.locator("#thread")).toBeVisible();

      expect(await getZoomFactor(app)).toBeCloseTo(3, 5);
      await expect.poll(() => profile.readSettings().zoomFactor).toBe(3);
    } finally {
      await app.close();
      profile.remove();
    }
  });
});

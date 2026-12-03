const fs = require("fs");
const os = require("os");
const path = require("path");
const { _electron: electron } = require("@playwright/test");

const projectRoot = path.join(__dirname, "..", "..");

// Every spec gets its own XDG root so settings written by one test can never
// leak into another, and so the developer's real profile is never touched.
function createProfile({ css, scripts = {}, settings } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-e2e-"));
  const configPath = path.join(root, "config", "specshell");
  fs.mkdirSync(path.join(configPath, "styles"), { recursive: true });
  fs.mkdirSync(path.join(configPath, "scripts"), { recursive: true });

  if (typeof css === "string") {
    fs.writeFileSync(path.join(configPath, "styles", "custom.css"), css);
  }

  for (const [fileName, source] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(configPath, "scripts", fileName), source);
  }

  if (typeof settings === "string") {
    fs.writeFileSync(path.join(configPath, "settings.json"), settings);
  }

  return {
    root,
    configPath,
    settingsPath: path.join(configPath, "settings.json"),
    readSettings() {
      return JSON.parse(fs.readFileSync(this.settingsPath, "utf8"));
    },
    remove() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function launchApp(profile, fixtureUrl, { appRoot = projectRoot, args = [] } = {}) {
  return electron.launch({
    executablePath: require("electron"),
    args: [appRoot, ...args],
    env: {
      ...process.env,
      NODE_ENV: "test",
      SPECSHELL_E2E_URL: fixtureUrl,
      XDG_CONFIG_HOME: path.join(profile.root, "config"),
      XDG_DATA_HOME: path.join(profile.root, "data"),
      XDG_CACHE_HOME: path.join(profile.root, "cache"),
    },
  });
}

// main.js calls shell.openExternal by property lookup, so replacing the property
// captures every external-open attempt without changing production code.
async function trackExternalOpens(app) {
  await app.evaluate(({ shell }) => {
    globalThis.__externalOpens = [];
    shell.openExternal = (url) => {
      globalThis.__externalOpens.push(url);
      return Promise.resolve();
    };
  });
}

function readExternalOpens(app) {
  return app.evaluate(() => globalThis.__externalOpens || []);
}

function dispatchMenuItem(app, payload) {
  return app.evaluate(({ app, BrowserWindow, Menu }, payload) => {
    const applicationMenu = Menu.getApplicationMenu().items[0].submenu;
    const menu = payload.zoom ? applicationMenu.items.find(entry => entry.label === "Zoom").submenu : applicationMenu;
    const item = menu.items.find(entry => entry.label === payload.label);
    if (!item) {
      throw new Error(`Menu item not found: ${payload.label}`);
    }
    const owner = payload.windowId === undefined ? undefined : BrowserWindow.fromId(payload.windowId);
    if (payload.windowId !== undefined && !owner) throw new Error(`Menu owner not found: ${payload.windowId}`);
    const dispatch = () => {
      const receipt = { label: payload.label, ownerId: owner?.id ?? null, focusedId: BrowserWindow.getFocusedWindow()?.id ?? null };
      if (payload.focusedWindowId !== undefined && receipt.focusedId !== payload.focusedWindowId) return;
      const history = globalThis.__fixtureMenuDispatches ||= [];
      history.push({ ...receipt, time: Date.now() });
      if (history.length > 30) history.shift();
      // Check focus and invoke the real callback in the same main-process turn.
      // Do not turn a focus-fallback test into an explicit-owner test.
      if (owner === undefined) item.click(payload.options);
      else item.click(payload.options || item, owner);
      return receipt;
    };
    if (payload.focusedWindowId === undefined) return dispatch();

    const target = payload.focusedWindowId === null ? null : BrowserWindow.fromId(payload.focusedWindowId);
    if (payload.focusedWindowId !== null && !target) throw new Error(`Focus target not found: ${payload.focusedWindowId}`);
    return new Promise((resolve, reject) => {
      let pending;
      let finished = false;
      const finish = (error, receipt) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        clearImmediate(pending);
        app.removeListener("browser-window-focus", changed);
        app.removeListener("browser-window-blur", changed);
        target?.removeListener("closed", closed);
        if (error) reject(error);
        else resolve(receipt);
      };
      const check = () => {
        if (finished) return;
        try {
          const receipt = dispatch();
          if (receipt) finish(null, receipt);
        } catch (error) { finish(error); }
      };
      // Electron can report the previous window inside its native focus event.
      // Let that event finish, then dispatch once when the getter agrees.
      const changed = () => {
        if (!pending) pending = setImmediate(() => { pending = undefined; check(); });
      };
      const closed = () => finish(new Error(`Focus target closed before ${payload.label}`));
      // Match the focus poll's existing five-second readiness limit; this is a
      // failure deadline, not a settling sleep or a retry of the menu action.
      const timeout = setTimeout(() => finish(new Error(
        `Menu focus not ready for ${payload.label}: expected ${payload.focusedWindowId}, got ${BrowserWindow.getFocusedWindow()?.id ?? null}`
      )), 5000);
      app.on("browser-window-focus", changed);
      app.on("browser-window-blur", changed);
      target?.once("closed", closed);
      try {
        if (target && !target.isVisible()) target.show();
        if (target && BrowserWindow.getFocusedWindow()?.id !== target.id) target.focus();
        check();
      } catch (error) { finish(error); }
    });
  }, payload);
}

// Optional owner IDs retain the checkbox-options calling convention. A focus
// precondition waits on native events and returns the focus/owner at dispatch.
function clickMenuItem(app, label, options, windowId, { focusedWindowId } = {}) {
  return dispatchMenuItem(app, { label, options, windowId, focusedWindowId });
}

function clickZoomItem(app, label, windowId, { focusedWindowId } = {}) {
  return dispatchMenuItem(app, { label, windowId, focusedWindowId, zoom: true });
}

function getZoomFactor(app, windowId) {
  return app.evaluate(({ BrowserWindow }, windowId) => {
    const window = windowId === undefined ? BrowserWindow.getAllWindows()[0] : BrowserWindow.fromId(windowId);
    return window.webContents.getZoomFactor();
  }, windowId);
}

module.exports = {
  clickMenuItem,
  clickZoomItem,
  createProfile,
  getZoomFactor,
  launchApp,
  projectRoot,
  readExternalOpens,
  trackExternalOpens,
};

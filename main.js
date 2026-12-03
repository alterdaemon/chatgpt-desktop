/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

const path = require("path");
const fs = require("fs");
const {
  DEFAULT_SHORTCUTS,
  clampZoomFactor,
  getBrowserUserAgent,
  getChatGPTActionShortcut,
  getInitialUrl,
  getPermissionDecision,
  isAllowedExternalUrl,
  isApplicationUrl,
  isChatGPTSettingsShortcut,
  isNewWindowShortcut,
  isTrustedNavigationUrl,
  loadScriptManifest,
  normalizeSettings,
} = require("./app-logic");
const {
  app,
  BrowserWindow,
  shell,
  globalShortcut,
  Tray,
  Menu,
  nativeImage,
  screen,
  dialog,
} = require("electron");

app.setName("specShell");

let cachedCss = "";
let cachedScripts = [];
let allowQuit = false;
let mainWindow = null;
let tray = null;
let spellCheckEnabled = false;
let zoomFactor = 1;
let vimiumNavigationEnabled = true;
let userAgentMode = "browser";
let userAgentChangePending = false;
let activeUserAgent;
let trustedNavigationHosts = [];
const initialUrl = getInitialUrl(process.env);
const deniedPermissionsLogged = new Set();
const DEFAULT_SHOW_SHORTCUT = "CommandOrControl+Shift+Space";
let showShortcut = DEFAULT_SHOW_SHORTCUT;
let shortcuts = { ...DEFAULT_SHORTCUTS };
const REPO_URL = "https://github.com/specArchitect/specShell";
let cachedVimiumNavigationModule = "";
let cachedSidebarUsageModule = "";
const chatActionsInFlight = new WeakSet();
const securedSessions = new WeakSet();

app.commandLine.appendSwitch("disable-smooth-scrolling");
app.commandLine.appendSwitch("disable-gpu-vsync");
app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
// Window association must use the public ID, independently of the keyring name.
app.commandLine.appendSwitch("class", "io.github.specarchitect.specshell");

// Capture the unmodified runtime identity before selecting the saved startup mode.
const nativeUserAgent = app.userAgentFallback;

function getConfigRoot() {
  return process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config");
}

function getDataRoot() {
  return process.env.XDG_DATA_HOME || path.join(app.getPath("home"), ".local", "share");
}

function getCacheRoot() {
  return process.env.XDG_CACHE_HOME || path.join(app.getPath("home"), ".cache");
}

const configRoot = getConfigRoot();
const dataRoot = getDataRoot();
const cacheRoot = getCacheRoot();
const appConfigPath = path.join(configRoot, "specshell");
const appDataPath = path.join(dataRoot, "specshell");
const stylesPath = path.join(appConfigPath, "styles");
const scriptsPath = path.join(appConfigPath, "scripts");
const settingsPath = path.join(appConfigPath, "settings.json");
const cachePath = path.join(cacheRoot, "specshell");
const crashDumpsPath = path.join(cachePath, "crashpad");
const vimiumNavigationModulePath = path.join(__dirname, "page-modules", "vimium-navigation.js");

app.setPath("userData", appDataPath);
app.setPath("crashDumps", crashDumpsPath);

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.exit(0);
}

function getExternalCssPath() {
  return path.join(stylesPath, "custom.css");
}

function getBundledCssPath() {
  return path.join(__dirname, "custom.css");
}

function ensureAppPaths() {
  for (const dirPath of [appConfigPath, appDataPath, stylesPath, scriptsPath, cachePath, crashDumpsPath]) {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
    } catch {}
  }
}

function loadCssOnce() {
  const externalCss = getExternalCssPath();
  const bundledCss = getBundledCssPath();

  try {
    if (fs.existsSync(externalCss)) {
      cachedCss = fs.readFileSync(externalCss, "utf8");
      return;
    }
  } catch {}

  try {
    cachedCss = fs.readFileSync(bundledCss, "utf8");
  } catch {
    cachedCss = "";
  }
}

function loadScriptsOnce() {
  cachedScripts = loadScriptManifest(scriptsPath);
}

function loadVimiumNavigationModuleOnce() {
  try {
    cachedVimiumNavigationModule = fs.readFileSync(vimiumNavigationModulePath, "utf8");
  } catch {
    cachedVimiumNavigationModule = "";
  }
}

function loadSidebarUsageModuleOnce() {
  try {
    cachedSidebarUsageModule = fs.readFileSync(path.join(__dirname, "page-modules/sidebar-usage.js"), "utf8");
  } catch {
    cachedSidebarUsageModule = "";
  }
}

function applySidebarUsageDisplay(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedSidebarUsageModule || !isOnApplicationPage(window)) return;
  return window.webContents.executeJavaScript(cachedSidebarUsageModule);
}

function loadSettings() {
  try {
    const rawSettings = fs.readFileSync(settingsPath, "utf8");
    const settings = normalizeSettings(JSON.parse(rawSettings), {
      spellCheckEnabled,
      showShortcut,
      shortcuts,
      zoomFactor,
      vimiumNavigationEnabled,
      userAgentMode,
      trustedNavigationHosts,
    });
    trustedNavigationHosts = settings.trustedNavigationHosts;
    spellCheckEnabled = settings.spellCheckEnabled;
    showShortcut = settings.showShortcut;
    shortcuts = settings.shortcuts;
    zoomFactor = settings.zoomFactor;
    vimiumNavigationEnabled = settings.vimiumNavigationEnabled;
    userAgentMode = settings.userAgentMode;
  } catch {}
}

function saveSettings() {
  try {
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          spellCheckEnabled,
          showShortcut,
          shortcuts,
          zoomFactor,
          vimiumNavigationEnabled,
          userAgentMode,
          trustedNavigationHosts,
        },
        null,
        2
      ) + "\n"
    );
    return true;
  } catch {
    return false;
  }
}

function isOnApplicationPage(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return false;
  }

  try {
    return isApplicationUrl(window.webContents.getURL(), initialUrl);
  } catch {
    return false;
  }
}

function getActionWindow(window) {
  if (window && !window.isDestroyed()) return window;
  return BrowserWindow.getFocusedWindow() || (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
}

function handOffToSystemBrowser(url) {
  if (isAllowedExternalUrl(url)) {
    shell.openExternal(url).catch(() => {});
  }
}

function logDeniedPermission(permission) {
  if (!deniedPermissionsLogged.has(permission)) {
    deniedPermissionsLogged.add(permission);
    console.warn(`Denied web permission request: ${permission}`);
  }
}

function installSessionSecurity(window) {
  const { session } = window.webContents;

  window.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
    event.preventDefault();
    callback("");
  });
  if (securedSessions.has(session)) return;
  securedSessions.add(session);

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const granted = getPermissionDecision({
      permission,
      requestingUrl: details && details.requestingUrl,
      topLevelUrl: webContents.getURL(),
      initialUrl,
    });
    if (!granted) {
      logDeniedPermission(permission);
    }
    callback(granted);
  });

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    getPermissionDecision({
      permission,
      requestingUrl: (details && details.requestingUrl) || requestingOrigin,
      topLevelUrl: webContents ? webContents.getURL() : "",
      initialUrl,
    })
  );

  session.setDevicePermissionHandler(() => false);
  session.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on("select-usb-device", (event, details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on("select-serial-port", (event, portList, webContents, callback) => {
    event.preventDefault();
    callback("");
  });
}

function guardNavigation(window) {
  const guard = (event, url) => {
    const target = url || event.url;
    if (isTrustedNavigationUrl(target, { initialUrl, trustedHosts: trustedNavigationHosts })) {
      return;
    }

    event.preventDefault();
    handOffToSystemBrowser(target);
  };

  window.webContents.on("will-navigate", guard);
  window.webContents.on("will-redirect", guard);
}

function temporarilyShowOnAllWorkspaces(window) {
  if (!window || window.isDestroyed() || typeof window.setVisibleOnAllWorkspaces !== "function") {
    return;
  }

  try {
    window.setVisibleOnAllWorkspaces(true);
    setTimeout(() => {
      if (!window.isDestroyed()) {
        try {
          window.setVisibleOnAllWorkspaces(false);
        } catch {}
      }
    }, 1000);
  } catch {}
}

function moveWindowToCurrentDisplay(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  try {
    const currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    moveWindowToDisplay(window, currentDisplay);
  } catch {}
}

function moveWindowToDisplay(window, display) {
  if (!window || window.isDestroyed() || !display) {
    return;
  }

  try {
    const bounds = window.getBounds();
    const workArea = display.workArea;
    const x = Math.round(workArea.x + Math.max(0, (workArea.width - bounds.width) / 2));
    const y = Math.round(workArea.y + Math.max(0, (workArea.height - bounds.height) / 2));

    window.setPosition(x, y);
  } catch {}
}

function revealWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) return;

  const currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  if (!window.isFocused() && window.isVisible()) {
    window.hide();
  }

  if (window.isMinimized()) {
    window.restore();
  }

  moveWindowToDisplay(window, currentDisplay);
  temporarilyShowOnAllWorkspaces(window);
  window.show();

  if (typeof window.moveTop === "function") {
    try {
      window.moveTop();
    } catch {}
  }

  try {
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    } else {
      app.focus();
    }
  } catch {}

  window.focus();
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }

  revealWindow();
}

function requestQuit() {
  allowQuit = true;
  app.quit();
}

function hideWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.hide();
}

function refreshWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.reload();
}

// Serialized into the page only during a shortcut action. No listeners or
// observers remain installed, and no page/account text leaves the renderer.
function inspectChatActionPage(toggleExpected, watchConfirmation, navigationAction, allowNavigationMenu = false) {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  const home = location.pathname === "/";
  const composer = [...document.querySelectorAll("#prompt-textarea, form [role='textbox'][contenteditable='true']")].some(visible);
  const temporary = new URL(location.href).searchParams.get("temporary-chat") === "true";
  const hasDialog = () => [...document.querySelectorAll("[role='dialog'], [role='alertdialog']")].some(element =>
    visible(element) && !(allowNavigationMenu && element.getAttribute("role") === "dialog" && element.querySelector('[data-explore-row="destination"]')));
  const blocked = hasDialog();
  // Resolve the actual navigation control by its accessible name. Never use
  // New Chat, sidebar toggling, a guessed URL, or a fixed screen coordinate.
  const navigationControls = [...document.querySelectorAll("a, button, [role='link'], [role='button'], [role='menuitem']")].filter(element => {
    if (element.closest("article, [data-message-author-role], [data-chatgpt-search-message-ids], form[data-chatgpt-composer]")) return false;
    const navigation = element.closest("nav, aside, [role='navigation'], #app-shell-sidebar");
    const destination = element.getAttribute("data-sidebar-destination") === "builtin:codex";
    return (destination || navigation || !element.closest("main, [role='main']")) && visible(element);
  });
  const navigationControl = action => {
    const destination = { home: "builtin:home", codex: "builtin:codex", projects: "builtin:projects", schedule: "builtin:automations" }[action];
    const controls = navigationControls.filter(element => element.closest("#app-shell-sidebar, [data-app-navigation-rail]") ||
      (action === "codex" && element.getAttribute("data-sidebar-destination") === destination) ||
      (!element.closest("main, [role='main']") && element.closest("[role='menu'], [data-explore-row='destination']")));
    const supplied = controls.find(element => element.getAttribute("data-sidebar-destination") === destination ||
      (element.matches("button") && element.closest("[data-explore-row='destination']") && element.id.endsWith(`-${destination}`)));
    if (supplied || action === "projects" || action === "schedule") return supplied;
    return navigationControls.find(element => {
      const labelledBy = (element.getAttribute("aria-labelledby") || "").split(/\s+/).map(id => document.getElementById(id)?.textContent || "").join(" ");
      const names = [element.getAttribute("aria-label"), element.getAttribute("title"), labelledBy, element.innerText, element.textContent, element.querySelector("svg title")?.textContent];
      return names.some(name => {
        const normalized = (name || "").trim().replace(/\s+/g, " ").toLowerCase();
        if (action === "home") return ["home", "go home", "go to home"].includes(normalized);
        return /^(?:codex|open codex)(?:\s*\(opens in (?:a )?new tab\))?$/.test(normalized);
      });
    });
  };
  const homeControl = navigationControl("home");
  const codexControl = navigationControl("codex");
  let navigationClicked = false;
  let navigationPoint = null;
  if (!blocked && ["home", "codex", "projects", "schedule"].includes(navigationAction)) {
    const control = navigationControl(navigationAction);
    if (control && !control.matches(":disabled") && !control.hasAttribute("disabled") && control.getAttribute("aria-disabled") !== "true") {
      const rect = control.getBoundingClientRect();
      if (control.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
        window.__specShellVimiumNavigation?.exitHintMode?.();
        control.click();
        navigationClicked = true;
      }
    } else if (!control) {
      // Unpinned destinations live in the site's More/Explore menu. Never pin
      // them, toggle a section heading, or replace their action with a URL.
      const navigation = document.querySelector("[data-app-navigation-rail]") || document.querySelector("#app-shell-sidebar");
      const more = [...(navigation?.querySelectorAll("button") || [])].find(element =>
        visible(element) && !element.matches(":disabled") && element.getAttribute("aria-disabled") !== "true" &&
        [element.getAttribute("aria-label"), element.innerText, element.textContent].some(name => /^(?:more|explore)$/i.test((name || "").trim())));
      if (more) {
        const rect = more.getBoundingClientRect();
        if (more.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
          window.__specShellVimiumNavigation?.exitHintMode?.();
          navigationPoint = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
      }
    }
  }
  const watchKey = "__specShellActionConfirmation";
  if (typeof watchConfirmation === "boolean") {
    window[watchKey]?.observer.disconnect();
    delete window[watchKey];
    if (watchConfirmation) {
      const observation = { seen: blocked };
      observation.observer = new MutationObserver(() => { if (hasDialog()) observation.seen = true; });
      observation.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "style", "class", "hidden", "aria-hidden"] });
      window[watchKey] = observation;
    }
  }
  const label = temporary ? "Turn off temporary chat" : "Temporary chat";
  const button = [...document.querySelectorAll("button[aria-label]")].find(element => element.getAttribute("aria-label") === label && visible(element));
  let clicked = false;
  if (typeof toggleExpected === "boolean" && temporary === toggleExpected && composer && !blocked) {
    if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true") {
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (button.contains(top)) {
        button.click();
        clicked = true;
      }
    }
  }
  return { home, composer, temporary, blocked, clicked, togglePresent: Boolean(button), confirmationSeen: window[watchKey]?.seen === true,
    homeControl: Boolean(homeControl), codexControl: Boolean(codexControl), navigationClicked, navigationPoint };
}

async function runChatGPTAction(action, window) {
  if (!isOnApplicationPage(window) || chatActionsInFlight.has(window)) return;
  chatActionsInFlight.add(window);
  let navigationMenuCss;
  const inspect = (expected, watch, navigation) => {
    if (!isOnApplicationPage(window)) throw new Error("Application page unavailable");
    return window.webContents.executeJavaScript(`(${inspectChatActionPage})(${typeof expected === "boolean" ? expected : "undefined"}, ${typeof watch === "boolean" ? watch : "undefined"}, ${JSON.stringify(navigation) || "undefined"}, ${["home", "codex", "projects", "schedule"].includes(action)})`, true);
  };
  // Bounded, action-time waits only; nothing is scheduled while idle.
  const waitFor = async predicate => {
    let deadline = Date.now() + 5000;
    let confirmationSeen = false;
    let state;
    do {
      state = await inspect();
      if (state.blocked || (state.confirmationSeen && !confirmationSeen)) {
        if (!confirmationSeen) deadline = Date.now() + 30000;
        confirmationSeen = true;
      }
      if (!state.blocked && (predicate(state) || confirmationSeen)) {
        return { ...state, cancelled: confirmationSeen && !predicate(state) };
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    return state;
  };
  try {
    let state = await inspect();
    if (state.blocked) return;
    if (["home", "codex", "projects", "schedule"].includes(action)) {
      // Dispatch exactly one existing button action, even on / or a same-URL
      // secondary surface. The site's handler owns routing and confirmations.
      const activation = await inspect(undefined, undefined, action);
      if (activation.navigationPoint) {
        navigationMenuCss = await window.webContents.insertCSS(`
          [data-radix-popper-content-wrapper] { filter: opacity(0) !important; }
          [data-radix-popper-content-wrapper] * { animation: none !important; transition: none !important; }
        `);
        const zoom = window.webContents.getZoomFactor();
        const point = { x: Math.round(activation.navigationPoint.x * zoom), y: Math.round(activation.navigationPoint.y * zoom) };
        window.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1, modifiers: [] });
        window.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1, modifiers: [] });
        const deadline = Date.now() + 3000;
        do {
          const entry = await inspect(undefined, undefined, action);
          if (entry.navigationClicked) return;
          if (entry.blocked) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        console.warn("ChatGPT navigation control unavailable.");
      } else if (!activation.navigationClicked) console.warn("ChatGPT navigation control unavailable.");
      return;
    }
    // Remember even a quickly cancelled dialog between action-time probes.
    await inspect(undefined, true);
    if (!state.home && (!state.composer || !state.togglePresent)) {
      // Only temporary-chat setup needs a new-chat composer. Sidebar actions
      // never take this path.
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "O", modifiers: ["control", "shift"] });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode: "O", modifiers: ["control", "shift"] });
      state = await waitFor(page => page.home && page.composer);
      if (state.blocked || !state.home || !state.composer) return;
    }
    await inspect(undefined, true);
    const previousMode = state.temporary;
    const activation = await inspect(previousMode);
    if (!activation.clicked) return;
    state = await waitFor(page => page.temporary !== previousMode && page.composer && page.togglePresent);
    if (!state.blocked && !state.cancelled && state.temporary === previousMode) {
      console.warn("Temporary chat did not change mode.");
    }
  } catch {
    console.warn("ChatGPT shortcut action unavailable.");
  } finally {
    if (action === "temporary") {
      try { await inspect(undefined, false); } catch {}
    }
    if (navigationMenuCss && !window.isDestroyed()) {
      await window.webContents.removeInsertedCSS(navigationMenuCss).catch(() => {});
    }
    chatActionsInFlight.delete(window);
  }
}

function openChatGPTSettings(window) {
  if (!isOnApplicationPage(window)) return;
  // Use the site's router in the current document. loadURL() would reset zoom
  // and remove injected styling until the new document finishes loading.
  window.webContents.executeJavaScript(`(() => {
    const target = ${JSON.stringify(new URL("/settings/account", initialUrl).href)};
    if (location.href === target) return;
    const state = history.state;
    history.pushState(state, "", target);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  })()`).catch(() => {
    console.error("Failed to open ChatGPT Settings.");
  });
}

function updateChatGPTSettingsMenu(window = getActionWindow()) {
  const item = Menu.getApplicationMenu()?.getMenuItemById("chatgpt-settings");
  if (item) item.enabled = isOnApplicationPage(window);
}

function getCurrentZoomFactor(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return zoomFactor;
  }

  try {
    return window.webContents.getZoomFactor();
  } catch {
    return zoomFactor;
  }
}

function applyZoomFactor(value, window = mainWindow) {
  zoomFactor = clampZoomFactor(value);

  if (!window || window.isDestroyed()) {
    return;
  }

  try {
    window.webContents.setZoomFactor(zoomFactor);
  } catch {}
}

function zoomIn(window) {
  applyZoomFactor(getCurrentZoomFactor(window) + 0.1, window);
}

function zoomOut(window) {
  applyZoomFactor(getCurrentZoomFactor(window) - 0.1, window);
}

function resetZoom(window) {
  applyZoomFactor(1, window);
}

function toggleFullScreen(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.setFullScreen(!window.isFullScreen());
}

function saveCurrentSettings(window = mainWindow) {
  zoomFactor = getCurrentZoomFactor(window);
  saveSettings();
}

function showAbout() {
  dialog.showMessageBox({
    type: "info",
    title: "About specShell",
    message: "specShell",
    detail: [
      `Version: ${app.getVersion()}`,
      `Node: ${process.versions.node}`,
      `V8: ${process.versions.v8}`,
      `Chrome: ${process.versions.chrome}`,
      `Electron: ${process.versions.electron}`,
    ].join("\n"),
    buttons: ["OK"],
  }).catch(() => {});
}

function openHelp() {
  shell.openExternal(REPO_URL);
}

function getZoomSubmenu(trayMenu = false) {
  const target = window => trayMenu ? mainWindow : getActionWindow(window);
  return [
    {
      label: "Actual",
      click: (_item, window) => resetZoom(target(window)),
    },
    {
      label: "Zoom In",
      accelerator: "CommandOrControl+Plus",
      click: (_item, window) => zoomIn(target(window)),
    },
    {
      label: "Zoom Out",
      accelerator: "CommandOrControl+-",
      click: (_item, window) => zoomOut(target(window)),
    },
    {
      label: "Full Screen",
      click: (_item, window) => toggleFullScreen(target(window)),
    },
  ];
}

function getTrayIcon() {
  const iconPath = path.join(__dirname, "build", "icons", "icon.png");
  return nativeImage.createFromPath(iconPath);
}

function applySpellCheckEnabled(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return Promise.resolve();
  }

  const { session } = window.webContents;

  if (typeof session.setSpellCheckerEnabled === "function") {
    session.setSpellCheckerEnabled(spellCheckEnabled);
  }

  if (!isOnApplicationPage(window)) {
    return Promise.resolve();
  }

  return window.webContents
    .executeJavaScript(
      `(() => {
        const enabled = ${spellCheckEnabled ? "true" : "false"};
        const selectors = [
          'textarea',
          'input[type="text"]',
          'input[type="search"]',
          '[contenteditable="true"]',
          '[role="textbox"]'
        ];

        for (const element of document.querySelectorAll(selectors.join(','))) {
          element.spellcheck = enabled;
          element.setAttribute('spellcheck', String(enabled));
        }
      })();`,
      true
    )
    .catch(() => {});
}

function updateSpellCheck(enabled) {
  spellCheckEnabled = enabled;
  saveSettings();
  for (const window of BrowserWindow.getAllWindows()) applySpellCheckEnabled(window).catch(() => {});
  createAppMenu();
  updateTrayMenu();
}

function ensureVimiumNavigationModule(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedVimiumNavigationModule) {
    return Promise.resolve(false);
  }

  return window.webContents.executeJavaScript(
    "Boolean(window.__specShellVimiumNavigation)",
    true
  ).then((installed) => {
    if (installed) {
      return true;
    }

    return window.webContents.executeJavaScript(cachedVimiumNavigationModule, true).then(() => true);
  });
}

function applyVimiumNavigationEnabled(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedVimiumNavigationModule || !isOnApplicationPage(window)) {
    return Promise.resolve();
  }

  const enabledLiteral = vimiumNavigationEnabled ? "true" : "false";

  return ensureVimiumNavigationModule(window).then((installed) => {
    if (!installed) {
      return undefined;
    }

    return window.webContents.executeJavaScript(
      `(() => {
        if (window.__specShellVimiumNavigation) {
          window.__specShellVimiumNavigation.setEnabled(${enabledLiteral});
        }
      })();`,
      true
    );
  });
}

function updateVimiumNavigation(enabled) {
  vimiumNavigationEnabled = enabled;
  saveSettings();
  for (const window of BrowserWindow.getAllWindows()) applyVimiumNavigationEnabled(window).catch(() => {});
  createAppMenu();
  updateTrayMenu();
}

function getTraySpellCheckLabel() {
  return spellCheckEnabled ? "Spellcheck ✓" : "Spellcheck";
}

function getTrayVimiumNavigationLabel() {
  return vimiumNavigationEnabled ? "Vimium-Style Navigation ✓" : "Vimium-Style Navigation";
}

async function updateUserAgentMode(mode, window = mainWindow) {
  if (mode === userAgentMode || userAgentChangePending) return;
  userAgentChangePending = true;
  try {
    if (mode === "native") {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        title: "Performance mode",
        message: "Enable Performance mode?",
        detail: "Requests simpler output from ChatGPT. Some rich or interactive information may differ or be missing, and sign-in may be affected. Simpler output and faster rendering are not guaranteed.\n\nApplies after you fully Quit (Ctrl+Q) and reopen, not Refresh or closing to the tray. Your current chat will not reload.",
        buttons: ["Cancel", "Enable"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return;
    }
    const previous = userAgentMode;
    userAgentMode = mode;
    if (!saveSettings()) {
      userAgentMode = previous;
      console.warn("Unable to save Performance mode preference.");
    }
  } catch {
    console.warn("Performance mode preference unchanged.");
  } finally {
    userAgentChangePending = false;
    createAppMenu();
    updateTrayMenu();
  }
}

function getPerformanceModeSubmenu(trayMenu = false) {
  const target = window => trayMenu ? mainWindow : getActionWindow(window);
  return {
    id: "performance-mode",
    label: "Performance mode (next launch)",
    submenu: [
      { id: "performance-mode-off", label: "Off (default output)", type: "radio", checked: userAgentMode === "browser", click: (_item, window) => updateUserAgentMode("browser", target(window)) },
      { id: "performance-mode-on", label: "On (simpler output)", type: "radio", checked: userAgentMode === "native", click: (_item, window) => updateUserAgentMode("native", target(window)) },
      { type: "separator" },
      { label: "Quit (Ctrl+Q) and reopen; not Refresh or closing to tray", enabled: false },
    ],
  };
}

function createAppMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: "Application",
      submenu: [
        {
          label: "Show",
          click: (_item, window) => revealWindow(getActionWindow(window)),
        },
        {
          label: "Hide",
          click: (_item, window) => hideWindow(getActionWindow(window)),
        },
        {
          id: "new-window",
          label: "New Window",
          accelerator: shortcuts.newWindow,
          click: () => createWindow(),
        },
        {
          label: "Refresh",
          click: (_item, window) => refreshWindow(getActionWindow(window)),
        },
        {
          id: "chatgpt-settings",
          label: "ChatGPT Settings",
          accelerator: shortcuts.settings,
          enabled: isOnApplicationPage(getActionWindow()),
          click: (_item, window) => openChatGPTSettings(getActionWindow(window)),
        },
        {
          label: "Zoom",
          submenu: getZoomSubmenu(),
        },
        {
          label: "Spellcheck",
          type: "checkbox",
          checked: spellCheckEnabled,
          click: (menuItem) => updateSpellCheck(menuItem.checked),
        },
        {
          label: "Vimium-Style Navigation",
          type: "checkbox",
          checked: vimiumNavigationEnabled,
          click: (menuItem) => updateVimiumNavigation(menuItem.checked),
        },
        getPerformanceModeSubmenu(),
        {
          label: "Save Settings",
          click: (_item, window) => saveCurrentSettings(getActionWindow(window)),
        },
        {
          label: "About",
          click: () => showAbout(),
        },
        {
          label: "Help",
          click: () => openHelp(),
        },
        {
          label: "Quit",
          accelerator: "CommandOrControl+Q",
          click: () => requestQuit(),
        },
      ],
    },
  ]);

  Menu.setApplicationMenu(menu);
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "Show",
      click: () => revealWindow(),
    },
    {
      label: "Hide",
      click: () => hideWindow(),
    },
    {
      label: "Refresh",
      click: () => refreshWindow(),
    },
    {
      label: "Zoom",
      submenu: getZoomSubmenu(true),
    },
    {
      label: getTraySpellCheckLabel(),
      click: () => updateSpellCheck(!spellCheckEnabled),
    },
    {
      label: getTrayVimiumNavigationLabel(),
      click: () => updateVimiumNavigation(!vimiumNavigationEnabled),
    },
    getPerformanceModeSubmenu(true),
    {
      label: "Save Settings",
      click: () => saveCurrentSettings(),
    },
    {
      label: "About",
      click: () => showAbout(),
    },
    {
      label: "Help",
      click: () => openHelp(),
    },
    {
      type: "separator",
    },
    {
      label: "Quit",
      click: () => requestQuit(),
    },
  ]);
}

function updateTrayMenu() {
  if (!tray) {
    return;
  }

  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  if (tray) {
    return true;
  }

  try {
    tray = new Tray(getTrayIcon());
    tray.setToolTip("specShell");
    tray.setTitle("specShell");
    updateTrayMenu();
    tray.on("click", () => {
      revealWindow();
    });
    return true;
  } catch (error) {
    tray = null;
    console.warn("Tray integration unavailable in this session:", error);
    return false;
  }
}

function registerGlobalShortcut(accelerator, handler, label) {
  try {
    const registered = globalShortcut.register(accelerator, handler);

    if (!registered) {
      console.warn(`Global shortcut unavailable for ${label}: ${accelerator}`);
    }

    return registered;
  } catch (error) {
    console.warn(`Failed to register global shortcut for ${label}: ${accelerator}`, error);
    return false;
  }
}

async function runCustomizationStep(label, action) {
  try {
    await action();
  } catch (error) {
    console.error(`Failed to apply ${label}:`, error);
  }
}

function createWindow() {
  const nativeStartup = activeUserAgent === nativeUserAgent;
  let initialContentPending = nativeStartup;
  let initialLoadFailed = false;
  let initialShowPending = true;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    autoHideMenuBar: !nativeStartup,
    show: false,
    backgroundColor: "#111111",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: spellCheckEnabled,
      devTools: false,
    },
  });

  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = window;
  window.webContents.setUserAgent(activeUserAgent);
  window.webContents.session.setUserAgent(activeUserAgent);
  if (nativeStartup) {
    window.contentView.setVisible(false);
    window.setMenuBarVisibility(true);
    window.show();
    window.webContents.on("did-start-navigation", event => {
      if (event.isMainFrame && !event.isSameDocument) initialLoadFailed = false;
    });
    window.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) initialLoadFailed = true;
    });
  }

  applySpellCheckEnabled(window);
  applyZoomFactor(zoomFactor, window);

  window.on("close", (e) => {
    if (window === mainWindow && !allowQuit && tray) {
      e.preventDefault();
      window.hide();
    }
  });

  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") {
      return;
    }

    if (isNewWindowShortcut(input, shortcuts.newWindow)) {
      event.preventDefault();
      if (!input.isAutoRepeat) createWindow();
      return;
    }

    const chatAction = getChatGPTActionShortcut(input, shortcuts);
    if (chatAction && isOnApplicationPage(window)) {
      event.preventDefault();
      if (!input.isAutoRepeat) runChatGPTAction(chatAction, window);
      return;
    }

    // Consume repeats as well, so the native accelerator cannot reopen Settings.
    if (isChatGPTSettingsShortcut({ ...input, isAutoRepeat: false }, shortcuts.settings) && isOnApplicationPage(window)) {
      event.preventDefault();
      if (!input.isAutoRepeat) openChatGPTSettings(window);
      return;
    }

    const isQuitShortcut =
      input.key.toLowerCase() === "q" && (input.control || input.meta);

    if (isQuitShortcut) {
      event.preventDefault();
      requestQuit();
    }
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    handOffToSystemBrowser(url);
    return { action: "deny" };
  });

  installSessionSecurity(window);
  guardNavigation(window);

  const injectScripts = async () => {
    if (window.isDestroyed() || cachedScripts.length === 0 || !isOnApplicationPage(window)) {
      return;
    }

    for (const { fileName, script, signature } of cachedScripts) {
      try {
        const shouldRun = await window.webContents.executeJavaScript(`
          (() => {
            const registry = window.__specShellUserScriptRegistry || (window.__specShellUserScriptRegistry = Object.create(null));
            const routeKey = location.href;
            const fileKey = ${JSON.stringify(fileName)};
            const scriptSignature = ${JSON.stringify(signature)};
            const previousRun = registry[fileKey];

            if (previousRun && previousRun.routeKey === routeKey && previousRun.scriptSignature === scriptSignature) {
              return false;
            }

            return { fileKey, routeKey, scriptSignature };
          })();
        `);

        if (!shouldRun) {
          continue;
        }

        await window.webContents.executeJavaScript(script);
        await window.webContents.executeJavaScript(`
          (() => {
            const registry = window.__specShellUserScriptRegistry || (window.__specShellUserScriptRegistry = Object.create(null));
            registry[${JSON.stringify(fileName)}] = {
              routeKey: ${JSON.stringify(shouldRun.routeKey)},
              scriptSignature: ${JSON.stringify(shouldRun.scriptSignature)}
            };
          })();
        `);
      } catch (error) {
        try {
          await window.webContents.executeJavaScript(`
            (() => {
              const registry = window.__specShellUserScriptRegistry;
              if (registry) {
                delete registry[${JSON.stringify(fileName)}];
              }
            })();
          `);
        } catch {}
        console.error(`Failed to execute script ${fileName}:`, error);
      }
    }
  };

  const applyCustomizations = async () => {
    applyZoomFactor(zoomFactor, window);
    await runCustomizationStep("spellcheck", () => applySpellCheckEnabled(window));
    await runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(window));
    await runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(window));

    if (cachedCss && isOnApplicationPage(window)) {
      await runCustomizationStep("custom CSS", () => window.webContents.insertCSS(cachedCss));
    }
    await runCustomizationStep("custom scripts", () => injectScripts());

    revealCustomizedContent();
  };

  const revealCustomizedContent = () => {
    if (window.isDestroyed()) return;
    if (initialContentPending) {
      window.contentView.setVisible(true);
      window.setAutoHideMenuBar(true);
      window.setMenuBarVisibility(false);
      initialContentPending = false;
    }
    if (initialShowPending) {
      initialShowPending = false;
      window.show();
      window.focus();
    }
  };

  window.webContents.on("did-finish-load", () => {
    updateChatGPTSettingsMenu();
    if (initialContentPending && initialLoadFailed) return;
    applyCustomizations().catch(() => {
      revealCustomizedContent();
    });
  });

  window.webContents.on("did-navigate-in-page", () => {
    updateChatGPTSettingsMenu();
    applyZoomFactor(zoomFactor, window);
    runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(window));
    runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(window));
    runCustomizationStep("custom scripts", () => injectScripts());
  });

  window.webContents.on("did-navigate", () => updateChatGPTSettingsMenu());
  // Electron's global focused-window getter can still report the losing window
  // during this event. The event's owner is the authoritative new focus target.
  window.on("focus", () => updateChatGPTSettingsMenu(window));
  window.on("closed", () => {
    if (window === mainWindow) mainWindow = BrowserWindow.getAllWindows().find(other => !other.isDestroyed()) || null;
    updateChatGPTSettingsMenu();
  });

  window.loadURL(initialUrl).catch(() => {});
  return window;
}

app.whenReady().then(() => {
  ensureAppPaths();
  loadSettings();
  activeUserAgent = userAgentMode === "native" ? nativeUserAgent : getBrowserUserAgent(nativeUserAgent);
  app.userAgentFallback = activeUserAgent;
  saveSettings();
  loadCssOnce();
  loadScriptsOnce();
  loadVimiumNavigationModuleOnce();
  loadSidebarUsageModuleOnce();
  createAppMenu();
  createWindow();
  createTray();

  registerGlobalShortcut(showShortcut, () => {
    toggleMainWindow();
  }, "show or hide");

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      revealWindow();
    }
  });
});

app.on("second-instance", () => {
  revealWindow();
});

app.on("before-quit", () => {
  allowQuit = true;
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (!tray) {
    app.quit();
  }
});

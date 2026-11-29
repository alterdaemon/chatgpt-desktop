/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

const path = require("path");
const fs = require("fs");
const {
  clampZoomFactor,
  getBrowserUserAgent,
  getChatGPTActionShortcut,
  getInitialUrl,
  getPermissionDecision,
  isAllowedExternalUrl,
  isApplicationUrl,
  isChatGPTSettingsShortcut,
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
const REPO_URL = "https://github.com/specArchitect/specShell";
let cachedVimiumNavigationModule = "";
let cachedSidebarUsageModule = "";
let chatActionInFlight = false;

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
      zoomFactor,
      vimiumNavigationEnabled,
      userAgentMode,
      trustedNavigationHosts,
    });
    trustedNavigationHosts = settings.trustedNavigationHosts;
    spellCheckEnabled = settings.spellCheckEnabled;
    showShortcut = settings.showShortcut;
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
  window.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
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

function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  if (!mainWindow.isFocused() && mainWindow.isVisible()) {
    mainWindow.hide();
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  moveWindowToDisplay(mainWindow, currentDisplay);
  temporarilyShowOnAllWorkspaces(mainWindow);
  mainWindow.show();

  if (typeof mainWindow.moveTop === "function") {
    try {
      mainWindow.moveTop();
    } catch {}
  }

  try {
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    } else {
      app.focus();
    }
  } catch {}

  mainWindow.focus();
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }

  revealMainWindow();
}

function requestQuit() {
  allowQuit = true;
  app.quit();
}

function hideMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.hide();
}

function refreshMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.reload();
}

// Serialized into the page only during a shortcut action. No listeners or
// observers remain installed, and no page/account text leaves the renderer.
function inspectChatActionPage(toggleExpected, watchConfirmation, navigationAction) {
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
  const hasDialog = () => [...document.querySelectorAll("[role='dialog'], [role='alertdialog']")].some(visible);
  const blocked = hasDialog();
  // Resolve the actual navigation control by its accessible name. Never use
  // New Chat, sidebar toggling, a guessed URL, or a fixed screen coordinate.
  const navigationControls = [...document.querySelectorAll("a, button, [role='link'], [role='button']")].filter(element => {
    if (element.closest("article, [data-message-author-role], [data-chatgpt-search-message-ids], form[data-chatgpt-composer]")) return false;
    const navigation = element.closest("nav, aside, [role='navigation'], #app-shell-sidebar");
    const destination = element.getAttribute("data-sidebar-destination") === "builtin:codex";
    return (destination || navigation || !element.closest("main, [role='main']")) && visible(element);
  });
  const navigationControl = action => {
    // Verified on the actual sidebar DOM: this remains reliable even when the
    // Codex name is carried only by an sr-only child rather than aria-label.
    if (action === "codex") {
      const destination = navigationControls.find(element => element.getAttribute("data-sidebar-destination") === "builtin:codex");
      if (destination) return destination;
    }
    return navigationControls.find(element => {
      const labelledBy = (element.getAttribute("aria-labelledby") || "").split(/\s+/).map(id => document.getElementById(id)?.textContent || "").join(" ");
      const names = [element.getAttribute("aria-label"), element.getAttribute("title"), labelledBy, element.innerText, element.textContent, element.querySelector("svg title")?.textContent];
      return names.some(name => {
        const normalized = (name || "").trim().replace(/\s+/g, " ").toLowerCase();
        return action === "home" ? ["home", "go home", "go to home"].includes(normalized)
          : /^(?:codex|open codex)(?:\s*\(opens in (?:a )?new tab\))?$/.test(normalized);
      });
    });
  };
  const homeControl = navigationControl("home");
  const codexControl = navigationControl("codex");
  let navigationClicked = false;
  if (!blocked && ["home", "codex"].includes(navigationAction)) {
    const control = navigationAction === "home" ? homeControl : codexControl;
    if (control && !control.hasAttribute("disabled") && control.getAttribute("aria-disabled") !== "true") {
      const rect = control.getBoundingClientRect();
      if (control.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
        control.click();
        navigationClicked = true;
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
    homeControl: Boolean(homeControl), codexControl: Boolean(codexControl), navigationClicked };
}

async function runChatGPTAction(action) {
  if (!isOnApplicationPage() || chatActionInFlight) return;
  chatActionInFlight = true;
  const window = mainWindow;
  const inspect = (expected, watch, navigation) => {
    if (window !== mainWindow || !isOnApplicationPage(window)) throw new Error("Application page unavailable");
    return window.webContents.executeJavaScript(`(${inspectChatActionPage})(${typeof expected === "boolean" ? expected : "undefined"}, ${typeof watch === "boolean" ? watch : "undefined"}, ${JSON.stringify(navigation) || "undefined"})`, true);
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
    if (action === "home" || action === "codex") {
      // Dispatch exactly one existing button action, even on / or a same-URL
      // secondary surface. The site's handler owns routing and confirmations.
      const activation = await inspect(undefined, undefined, action);
      if (!activation.navigationClicked) console.warn("ChatGPT navigation control unavailable.");
      return;
    }
    // Remember even a quickly cancelled dialog between action-time probes.
    await inspect(undefined, true);
    if (!state.home && (!state.composer || !state.togglePresent)) {
      // Only temporary-chat setup needs a new-chat composer. Alt+Q/Alt+X never
      // take this path: Home and Codex are separate navigation actions.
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
    try { await inspect(undefined, false); } catch {}
    chatActionInFlight = false;
  }
}

function openChatGPTSettings() {
  if (!isOnApplicationPage()) return;
  // Use the site's router in the current document. loadURL() would reset zoom
  // and remove injected styling until the new document finishes loading.
  mainWindow.webContents.executeJavaScript(`(() => {
    const target = ${JSON.stringify(new URL("/settings/account", initialUrl).href)};
    if (location.href === target) return;
    const state = history.state;
    history.pushState(state, "", target);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  })()`).catch(() => {
    console.error("Failed to open ChatGPT Settings.");
  });
}

function updateChatGPTSettingsMenu() {
  const item = Menu.getApplicationMenu()?.getMenuItemById("chatgpt-settings");
  if (item) item.enabled = isOnApplicationPage();
}

function getCurrentZoomFactor() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return zoomFactor;
  }

  try {
    return mainWindow.webContents.getZoomFactor();
  } catch {
    return zoomFactor;
  }
}

function applyZoomFactor(value) {
  zoomFactor = clampZoomFactor(value);

  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  try {
    mainWindow.webContents.setZoomFactor(zoomFactor);
  } catch {}
}

function zoomIn() {
  applyZoomFactor(getCurrentZoomFactor() + 0.1);
}

function zoomOut() {
  applyZoomFactor(getCurrentZoomFactor() - 0.1);
}

function resetZoom() {
  applyZoomFactor(1);
}

function toggleFullScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.setFullScreen(!mainWindow.isFullScreen());
}

function saveCurrentSettings() {
  zoomFactor = getCurrentZoomFactor();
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

function getZoomSubmenu() {
  return [
    {
      label: "Actual",
      click: () => resetZoom(),
    },
    {
      label: "Zoom In",
      accelerator: "CommandOrControl+Plus",
      click: () => zoomIn(),
    },
    {
      label: "Zoom Out",
      accelerator: "CommandOrControl+-",
      click: () => zoomOut(),
    },
    {
      label: "Full Screen",
      click: () => toggleFullScreen(),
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
  applySpellCheckEnabled().catch(() => {});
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
  applyVimiumNavigationEnabled().catch(() => {});
  createAppMenu();
  updateTrayMenu();
}

function getTraySpellCheckLabel() {
  return spellCheckEnabled ? "Spellcheck ✓" : "Spellcheck";
}

function getTrayVimiumNavigationLabel() {
  return vimiumNavigationEnabled ? "Vimium-Style Navigation ✓" : "Vimium-Style Navigation";
}

async function updateUserAgentMode(mode) {
  if (mode === userAgentMode || userAgentChangePending) return;
  userAgentChangePending = true;
  try {
    if (mode === "native") {
      const { response } = await dialog.showMessageBox(mainWindow, {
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

function getPerformanceModeSubmenu() {
  return {
    id: "performance-mode",
    label: "Performance mode (next launch)",
    submenu: [
      { id: "performance-mode-off", label: "Off (default output)", type: "radio", checked: userAgentMode === "browser", click: () => updateUserAgentMode("browser") },
      { id: "performance-mode-on", label: "On (simpler output)", type: "radio", checked: userAgentMode === "native", click: () => updateUserAgentMode("native") },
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
          click: () => revealMainWindow(),
        },
        {
          label: "Hide",
          click: () => hideMainWindow(),
        },
        {
          label: "Refresh",
          click: () => refreshMainWindow(),
        },
        {
          id: "chatgpt-settings",
          label: "ChatGPT Settings",
          accelerator: "Control+,",
          enabled: isOnApplicationPage(),
          click: () => openChatGPTSettings(),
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
      click: () => revealMainWindow(),
    },
    {
      label: "Hide",
      click: () => hideMainWindow(),
    },
    {
      label: "Refresh",
      click: () => refreshMainWindow(),
    },
    {
      label: "Zoom",
      submenu: getZoomSubmenu(),
    },
    {
      label: getTraySpellCheckLabel(),
      click: () => updateSpellCheck(!spellCheckEnabled),
    },
    {
      label: getTrayVimiumNavigationLabel(),
      click: () => updateVimiumNavigation(!vimiumNavigationEnabled),
    },
    getPerformanceModeSubmenu(),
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
      revealMainWindow();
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
  mainWindow = new BrowserWindow({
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

  mainWindow.webContents.setUserAgent(activeUserAgent);
  mainWindow.webContents.session.setUserAgent(activeUserAgent);
  if (nativeStartup) {
    mainWindow.contentView.setVisible(false);
    mainWindow.setMenuBarVisibility(true);
    mainWindow.show();
    mainWindow.webContents.on("did-start-navigation", event => {
      if (event.isMainFrame && !event.isSameDocument) initialLoadFailed = false;
    });
    mainWindow.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) initialLoadFailed = true;
    });
  }

  applySpellCheckEnabled(mainWindow);
  applyZoomFactor(zoomFactor);

  mainWindow.on("close", (e) => {
    if (!allowQuit && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") {
      return;
    }

    const chatAction = getChatGPTActionShortcut(input);
    if (chatAction && isOnApplicationPage()) {
      event.preventDefault();
      if (!input.isAutoRepeat) runChatGPTAction(chatAction);
      return;
    }

    // Consume repeats as well, so the native accelerator cannot reopen Settings.
    if (isChatGPTSettingsShortcut({ ...input, isAutoRepeat: false }) && isOnApplicationPage()) {
      event.preventDefault();
      if (!input.isAutoRepeat) openChatGPTSettings();
      return;
    }

    const isQuitShortcut =
      input.key.toLowerCase() === "q" && (input.control || input.meta);

    if (isQuitShortcut) {
      event.preventDefault();
      requestQuit();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    handOffToSystemBrowser(url);
    return { action: "deny" };
  });

  installSessionSecurity(mainWindow);
  guardNavigation(mainWindow);

  const injectScripts = async () => {
    if (!mainWindow || mainWindow.isDestroyed() || cachedScripts.length === 0 || !isOnApplicationPage()) {
      return;
    }

    for (const { fileName, script, signature } of cachedScripts) {
      try {
        const shouldRun = await mainWindow.webContents.executeJavaScript(`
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

        await mainWindow.webContents.executeJavaScript(script);
        await mainWindow.webContents.executeJavaScript(`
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
          await mainWindow.webContents.executeJavaScript(`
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
    applyZoomFactor(zoomFactor);
    await runCustomizationStep("spellcheck", () => applySpellCheckEnabled(mainWindow));
    await runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(mainWindow));
    await runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(mainWindow));

    if (cachedCss && isOnApplicationPage()) {
      await runCustomizationStep("custom CSS", () => mainWindow.webContents.insertCSS(cachedCss));
    }
    await runCustomizationStep("custom scripts", () => injectScripts());

    revealCustomizedContent();
  };

  const revealCustomizedContent = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (initialContentPending) {
      mainWindow.contentView.setVisible(true);
      mainWindow.setAutoHideMenuBar(true);
      mainWindow.setMenuBarVisibility(false);
      initialContentPending = false;
    }
    if (!mainWindow.isVisible()) mainWindow.show();
  };

  mainWindow.webContents.on("did-finish-load", () => {
    updateChatGPTSettingsMenu();
    if (initialContentPending && initialLoadFailed) return;
    applyCustomizations().catch(() => {
      revealCustomizedContent();
    });
  });

  mainWindow.webContents.on("did-navigate-in-page", () => {
    updateChatGPTSettingsMenu();
    applyZoomFactor(zoomFactor);
    runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(mainWindow));
    runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(mainWindow));
    runCustomizationStep("custom scripts", () => injectScripts());
  });

  mainWindow.webContents.on("did-navigate", updateChatGPTSettingsMenu);
  mainWindow.on("closed", updateChatGPTSettingsMenu);

  mainWindow.loadURL(getInitialUrl(process.env)).catch(() => {});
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
      revealMainWindow();
    }
  });
});

app.on("second-instance", () => {
  revealMainWindow();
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

// Read-only Settings, sidebar and shared-window regression, with no debugger.
// Emits only structural counts/booleans; never reads account values or sends a prompt.
const fs = require("fs");
const path = require("path");
const { app, BrowserWindow, Menu, session } = require("electron");
const { COMPOSER_SELECTOR, inspectLiveReadiness } = require("./live-composer");
const { observeLiveUserAgent } = require("./live-user-agent");

const output = process.env.SETTINGS_AUDIT_OUT;
if (!output || !["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"].every(key => process.env[key])) {
  throw new Error("Settings audit requires an output path and isolated XDG profile roots.");
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const result = { checks: [], actions: [], navigation: [], hintReturns: [], sidebarNavigation: [] };
app.setName("specShell");
const identity = observeLiveUserAgent(app, process.env.XDG_CONFIG_HOME);
result.routeEvents = [];
let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  for (const window of additionalWindows) {
    if (!window.isDestroyed()) window.destroy();
  }
  fs.writeFileSync(output, JSON.stringify(result));
  app.exit(code);
}
const timeout = setTimeout(() => { result.error = "audit-timeout"; finish(2); }, 380000);

function inspectPage(composerSelector) {
  const visible = element => Boolean(element && element.getBoundingClientRect().width && element.getBoundingClientRect().height);
  const composer = [...document.querySelectorAll(composerSelector)].find(visible);
  const headings = [...document.querySelectorAll("main h1, main h2, main [role='heading']")].filter(visible).length;
  const controls = [...document.querySelectorAll("main input, main select, main [role='switch'], main [role='checkbox']")].filter(visible).length;
  const settingsLinks = [...document.querySelectorAll("main a[href]")].filter(element => {
    try { return visible(element) && new URL(element.href).pathname.startsWith("/settings"); } catch { return false; }
  }).length;
  const settingsRoute = location.pathname === "/settings/account";
  const fullBleed = Boolean(document.querySelector('[data-app-shell-main-content-layout="full-bleed"]'));
  const accountHeading = [...document.querySelectorAll("main h1, main h2")].some(element => visible(element) && element.textContent.trim() === "Account");
  const home = location.pathname === "/";
  const temporary = new URL(location.href).searchParams.get("temporary-chat") === "true";
  const onControl = [...document.querySelectorAll('button[aria-label="Temporary chat"]')].some(visible);
  const offControl = [...document.querySelectorAll('button[aria-label="Turn off temporary chat"]')].some(visible);
  return { composer: Boolean(composer), settingsRoute, fullBleed, headings, controls, settingsLinks,
    home, temporary, onControl, offControl,
    sameDocument: window.__settingsAuditDocument === true,
    settingsReady: settingsRoute && fullBleed && accountHeading && !composer };
}

// Drafts, routes and font names stay in their owning renderer, including when
// another window is inspected. No input, profile setting or account data changes.
function inspectPreservation(composerSelector, remember) {
  const editor = [...document.querySelectorAll(composerSelector)].find(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const draft = editor ? (editor.value ?? editor.innerText ?? "") : null;
  const font = getComputedStyle(document.body).fontFamily;
  if (remember) window.__sharedWindowAudit = { document, route: location.href, draft, font };
  const before = window.__sharedWindowAudit;
  return {
    documentPreserved: Boolean(before && before.document === document),
    routePreserved: Boolean(before && before.route === location.href),
    draftPreserved: Boolean(before && before.draft === draft),
    fontPreserved: Boolean(before && before.font === font),
  };
}

function inspectSidebarNavigation(action, prepare, cleanup) {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 6 && rect.height >= 6 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const destination = action === "projects" ? "builtin:projects" : "builtin:automations";
  const matches = element => element.getAttribute("data-sidebar-destination") === destination ||
    (element.matches("button") && element.closest('[data-explore-row="destination"]') && element.id.endsWith(`-${destination}`));
  const controls = [...document.querySelectorAll('[data-app-navigation-rail] button, #app-shell-sidebar button, [data-explore-row="destination"] button, [role="menuitem"]')].filter(matches);
  if (prepare) {
    const control = controls.find(element => {
      if (!visible(element) || element.disabled || element.getAttribute("aria-disabled") === "true") return false;
      for (let current = element; current; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
      }
      const rect = element.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return top === element || element.contains(top);
    });
    const audit = window.__sidebarNavigationAudit = {
      available: Boolean(control), clicks: 0, headingClicks: 0,
    };
    audit.clickListener = event => {
      const target = event.target instanceof Element ? event.target.closest('button,a,[role="menuitem"]') : null;
      if (!target) return;
      if (matches(target)) { audit.clicks++; audit.available = true; }
      if (target.hasAttribute("data-app-action-sidebar-section-toggle") && target.textContent.trim() === "Projects") audit.headingClicks++;
    };
    document.addEventListener("click", audit.clickListener, true);
  }
  const audit = window.__sidebarNavigationAudit;
  if (cleanup && audit) document.removeEventListener("click", audit.clickListener, true);
  const surfaceReady = [...document.querySelectorAll("h1")]
    .some(element => visible(element) && element.textContent.trim().toLowerCase() === (action === "projects" ? "projects" : "scheduled")) &&
    ![...document.querySelectorAll("#prompt-textarea, [role='textbox'][contenteditable='true']")].some(visible);
  return { available: audit?.available === true, clicks: audit?.clicks || 0, headingClicks: audit?.headingClicks || 0, surfaceReady };
}

let primaryWindow;
const additionalWindows = [];
app.on("browser-window-created", (_event, window) => {
  if (primaryWindow) { additionalWindows.push(window); return; }
  primaryWindow = window;
  const wc = window.webContents;
  const began = Date.now();
  wc.on("did-navigate-in-page", (_event, url) => {
    const pathname = new URL(url).pathname;
    result.routeEvents.push({ ms: Date.now() - began, category: pathname === "/" ? "home" : pathname.startsWith("/settings") ? "settings" : "other" });
  });
  const inspect = (target = wc) => target.executeJavaScript(`({
    ...(${inspectPage})(${JSON.stringify(COMPOSER_SELECTOR)}),
    readiness: (${inspectLiveReadiness})(${JSON.stringify(COMPOSER_SELECTOR)})
  })`, true);
  const waitFor = async (predicate, target = wc) => {
    const deadline = Date.now() + 50000;
    while (Date.now() < deadline) {
      try { const state = await inspect(target); if (predicate(state)) return state; } catch {}
      await delay(250);
    }
    return inspect(target);
  };
  const press = async (key, modifiers = ["control"], target = window) => {
    target.focus();
    target.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
    if (!modifiers.some(modifier => ["control", "alt", "meta"].includes(modifier))) target.webContents.sendInputEvent({ type: "char", keyCode: key, modifiers });
    target.webContents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    await delay(200);
  };
  const preserved = (target, remember = false) => target.executeJavaScript(`(${inspectPreservation})(${JSON.stringify(COMPOSER_SELECTOR)}, ${remember})`);
  const focusComposer = () => wc.executeJavaScript(`(() => {
    const editor = [...document.querySelectorAll(${JSON.stringify(COMPOSER_SELECTOR)})].find(element => element.getBoundingClientRect().height > 0);
    if (editor) editor.focus();
  })()`, true);
  (async () => {
    try {
      const initial = await waitFor(state => state.readiness.ready);
      if (!initial.readiness.ready) {
        result.error = initial.readiness.challenge ? "site-challenge" : initial.readiness.signInRequired ? "sign-in-required" : "composer-unavailable";
        finish(3); return;
      }
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(5); return; }
      const settingsMenu = Menu.getApplicationMenu().getMenuItemById("chatgpt-settings");
      result.menu = Boolean(settingsMenu?.enabled && settingsMenu.accelerator === "Control+Alt+,");
      for (const mode of ["shortcut", "menu"]) {
        if (mode === "menu") {
          // Site New Chat is audit setup only, not proof of the optional Home binding.
          // It needs neither a Back entry nor an available Home control.
          await press("O", ["control", "shift"]);
          const ready = await waitFor(state => state.home && state.composer);
          if (!ready.home || !ready.composer) { result.error = "new-chat-reset-unavailable"; finish(3); return; }
        }
        await wc.executeJavaScript(`(() => {
          window.__settingsAuditDocument = true;
          const editor = [...document.querySelectorAll(${JSON.stringify(COMPOSER_SELECTOR)})].find(element => element.getBoundingClientRect().height > 0);
          editor.focus();
        })()`, true);
        const zoom = wc.getZoomFactor();
        const font = await wc.executeJavaScript("getComputedStyle(document.body).fontFamily");
        window.focus();
        if (mode === "shortcut") {
          // Explicit test input, independent of production shortcut parsing.
          wc.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["control", "alt"] });
          wc.sendInputEvent({ type: "keyUp", keyCode: ",", modifiers: ["control", "alt"] });
        } else {
          require("electron").Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").click();
        }
        const state = await waitFor(state => state.settingsReady);
        result.checks.push({ mode, ...state, zoomPreserved: wc.getZoomFactor() === zoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(font)}`) });
        if (!state.settingsReady) { result.error = "settings-not-rendered"; finish(4); return; }
      }
      const zoom = wc.getZoomFactor();
      const font = await wc.executeJavaScript("getComputedStyle(document.body).fontFamily");
      const checkAction = async (name, key, temporary) => {
        await focusComposer();
        await press(key, ["control", "alt"]);
        const state = await waitFor(page => page.home && page.composer && page.temporary === temporary && (temporary ? page.offControl : page.onControl));
        const passed = state.home && state.composer && state.temporary === temporary && (temporary ? state.offControl : state.onControl);
        result.actions.push({ name, ...state, passed, zoomPreserved: wc.getZoomFactor() === zoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(font)}`) });
        if (!passed) throw new Error("action-not-rendered");
        await delay(200);
      };
      for (const [name, key] of [["home", "H"], ["codex", "X"]]) {
        if (!(await inspect()).settingsReady) {
          await press(",", ["control", "alt"]);
          if (!(await waitFor(page => page.settingsReady)).settingsReady) throw new Error("settings-not-rendered");
        }
        const available = await wc.executeJavaScript(`(() => {
          window.__navigationAuditURL = location.href;
          window.__navigationAuditClicks = 0;
          const name = ${JSON.stringify(name)};
          const control = [...document.querySelectorAll("a,button,[role='button'],[role='link']")].find(el => {
            if (el.closest("main,[role='main'],article") || el.getBoundingClientRect().width < 6 || el.getBoundingClientRect().height < 6) return false;
            return name === "codex" ? el.getAttribute("data-sidebar-destination") === "builtin:codex" : [el.getAttribute("aria-label"),el.getAttribute("title"),el.innerText].some(text => /^(?:home|go home|go to home)$/i.test((text || "").trim()));
          });
          if (!control) return false;
          control.addEventListener("click", () => window.__navigationAuditClicks++, {once:true});
          return true;
        })()`);
        const navigationZoom = wc.getZoomFactor();
        const navigationFont = await wc.executeJavaScript("getComputedStyle(document.body).fontFamily");
        await press(key, ["control", "alt"]);
        const outcome = await wc.executeJavaScript("({clicks:window.__navigationAuditClicks,unchanged:location.href===window.__navigationAuditURL,sameDocument:window.__settingsAuditDocument===true})");
        result.navigation.push({ name, available, ...outcome, zoomPreserved: wc.getZoomFactor() === navigationZoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(navigationFont)}`) });
        if (available ? outcome.clicks !== 1 : !outcome.unchanged) throw new Error("navigation-dispatch-failed");
      }
      await press(",", ["control", "alt"]);
      if (!(await waitFor(page => page.settingsReady)).settingsReady) throw new Error("settings-not-rendered");
      await checkAction("temporary-from-settings", "T", true);
      await checkAction("temporary-off-after-settings", "T", false);
      await checkAction("temporary-on", "T", true);
      await checkAction("temporary-off", "T", false);

      for (const mode of ["f", "F"]) {
        await press(",", ["control", "alt"]);
        if (!(await waitFor(page => page.settingsReady)).settingsReady) throw new Error("settings-not-rendered");
        const available = await wc.executeJavaScript(`(() => {
          const button = document.querySelector("#app-shell-sidebar nav button[role='link']");
          if (!button || !button.getBoundingClientRect().height) return false;
          window.__returnHintClicks = 0;
          button.addEventListener("click", () => window.__returnHintClicks++, {once:true});
          return true;
        })()`);
        if (!available) {
          result.hintReturns.push({ mode, available: false });
          await press("O", ["control", "shift"]); // Audit reset only, never presented as the Home binding.
          await waitFor(page => page.home && page.composer);
          continue;
        }
        await press("Escape", []);
        await press(mode, mode === "F" ? ["shift"] : []);
        const code = await wc.executeJavaScript(`(() => {
          const rect = document.querySelector("#app-shell-sidebar nav button[role='link']").getBoundingClientRect();
          const marker = [...document.querySelectorAll("[data-specshell-hints] > div")].find(el => el.style.display !== "none" && Math.abs(parseFloat(el.style.left) - (rect.left + 4)) < 3 && Math.abs(parseFloat(el.style.top) - (rect.top + 4)) < 3);
          return marker?.getAttribute("data-hint-code") || null;
        })()`);
        if (!code) throw new Error("return-hint-unavailable");
        for (const key of code) await press(key, []);
        const state = await waitFor(page => page.home && page.composer);
        const clicks = await wc.executeJavaScript("window.__returnHintClicks");
        result.hintReturns.push({ mode, available: true, home: state.home, composer: state.composer, sameDocument: state.sameDocument, clicks, codeLength: code.length });
        if (!state.home || !state.composer || clicks !== 1) throw new Error("return-hint-failed");
      }

      if (!(await inspect()).readiness.ready) throw new Error("primary-composer-unavailable");
      await preserved(wc, true);
      const primaryZoom = wc.getZoomFactor();
      const newWindowMenu = Menu.getApplicationMenu().getMenuItemById("new-window");
      result.newWindowMenu = Boolean(newWindowMenu?.enabled && newWindowMenu.label === "New Window" && newWindowMenu.accelerator === "Control+Alt+N");
      if (!result.newWindowMenu) throw new Error("new-window-menu-unavailable");
      await focusComposer();
      await press("N", ["control", "alt"]);
      const creationDeadline = Date.now() + 5000;
      while (!additionalWindows.length && Date.now() < creationDeadline) await delay(100);
      const extra = additionalWindows[0];
      if (!extra) throw new Error("new-window-unavailable");
      const extraWC = extra.webContents;
      const extraState = await waitFor(page => page.readiness.ready || page.readiness.signInRequired, extraWC);
      const preferences = extraWC.getLastWebPreferences();
      const primaryAgent = wc.getUserAgent();
      result.newWindow = {
        created: additionalWindows.length, total: BrowserWindow.getAllWindows().length,
        focused: extra.isFocused(), home: extraState.home, readiness: extraState.readiness,
        sharedSession: extraWC.session === wc.session && wc.session === session.defaultSession,
        primary: { ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom },
        security: {
          contextIsolation: preferences.contextIsolation === true, nodeIntegration: preferences.nodeIntegration === true,
          sandbox: preferences.sandbox === true,
          ...await extraWC.executeJavaScript("({ processHidden: typeof process === 'undefined', requireHidden: typeof require === 'undefined' })"),
          debuggerDetached: !extraWC.debugger.isAttached(),
        },
        identity: {
          appFallbackMatches: app.userAgentFallback === primaryAgent,
          windowMatches: extraWC.getUserAgent() === primaryAgent,
          sessionMatches: extraWC.session.getUserAgent() === primaryAgent,
          navigatorMatches: await extraWC.executeJavaScript(`navigator.userAgent === ${JSON.stringify(primaryAgent)}`),
        },
      };
      if (!extraState.readiness.ready || !extraState.home || additionalWindows.length !== 1 ||
          BrowserWindow.getAllWindows().length !== 2 || !result.newWindow.sharedSession ||
          !result.newWindow.focused || !Object.values(result.newWindow.primary).every(Boolean) ||
          !Object.values(result.newWindow.identity).every(Boolean) || !result.newWindow.security.contextIsolation ||
          result.newWindow.security.nodeIntegration || !result.newWindow.security.sandbox ||
          !result.newWindow.security.processHidden || !result.newWindow.security.requireHidden ||
          !result.newWindow.security.debuggerDetached) throw new Error("new-window-state-failed");

      for (const [name, key] of [["projects", "P"], ["schedule", "S"]]) {
        await press(",", ["control", "alt"], extra);
        if (!(await waitFor(page => page.settingsReady, extraWC)).settingsReady) throw new Error("extra-settings-not-rendered");
        // Settings can replace the normal sidebar with its own navigation.
        // New Chat is audit setup only: the production shortcut still activates
        // only its actual Projects/Schedule control and never takes this path.
        await press("O", ["control", "shift"], extra);
        if (!(await waitFor(page => page.home && page.readiness.ready, extraWC)).readiness.ready) throw new Error("extra-home-not-rendered");
        await preserved(extraWC, true);
        const extraZoom = extraWC.getZoomFactor();
        const sidebar = (prepare = false, cleanup = false) => extraWC.executeJavaScript(`(${inspectSidebarNavigation})(${JSON.stringify(name)}, ${prepare}, ${cleanup})`);
        const before = await sidebar(true);
        await press(key, ["control", "alt"], extra);
        let state = await sidebar();
        const unavailableDeadline = Date.now() + 3500;
        const deadline = Date.now() + 50000;
        while (!state.surfaceReady && Date.now() < deadline && (state.available || Date.now() < unavailableDeadline)) {
          await delay(250);
          state = await sidebar();
        }
        state = await sidebar(false, true);
        const source = { ...await preserved(extraWC), zoomPreserved: extraWC.getZoomFactor() === extraZoom };
        const primary = { ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom };
        const passed = Object.values(primary).every(Boolean) && source.documentPreserved && source.fontPreserved && source.zoomPreserved &&
          state.headingClicks === 0 && (state.available ? !before.surfaceReady && state.surfaceReady && state.clicks === 1 : Object.values(source).every(Boolean));
        result.sidebarNavigation.push({ name, ...state, status: passed ? state.available ? "verified" : "unavailable" : "failed", source, primary });
        if (!passed) throw new Error("sidebar-navigation-failed");
      }

      const closed = new Promise(resolve => extra.once("closed", () => resolve(true)));
      extra.close();
      const extraClosed = await Promise.race([closed, delay(5000).then(() => false)]);
      result.windowClose = {
        extraClosed, extraDestroyed: extra.isDestroyed(), remaining: BrowserWindow.getAllWindows().length,
        primaryAuthenticated: !window.isDestroyed() && (await inspect()).readiness.ready,
        primary: { ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom },
      };
      if (!extraClosed || !extra.isDestroyed() || result.windowClose.remaining !== 1 ||
          !result.windowClose.primaryAuthenticated || !Object.values(result.windowClose.primary).every(Boolean)) throw new Error("extra-window-close-failed");
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(5); return; }
      // Exercise the real Quit path rather than forcing app.exit() on success.
      app.once("will-quit", () => {
        result.shutdown = { primaryDestroyed: window.isDestroyed(), remaining: BrowserWindow.getAllWindows().length };
        clearTimeout(timeout);
        finished = true;
        fs.writeFileSync(output, JSON.stringify(result));
      });
      await press("Q");
    } catch { result.error = "audit-failed"; finish(1); }
  })();
});
require(path.resolve(__dirname, "../../main.js"));

// Read-only Settings, Home and temporary-chat regression, with no debugger.
// Emits only structural counts/booleans; never reads account values or sends a prompt.
const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const { COMPOSER_SELECTOR, inspectLiveReadiness } = require("./live-composer");
const { observeLiveUserAgent } = require("./live-user-agent");

const output = process.env.SETTINGS_AUDIT_OUT;
if (!output || !["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"].every(key => process.env[key])) {
  throw new Error("Settings audit requires an output path and isolated XDG profile roots.");
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const result = { checks: [], actions: [], navigation: [], hintReturns: [] };
app.setName("specShell");
const identity = observeLiveUserAgent(app, process.env.XDG_CONFIG_HOME);
result.routeEvents = [];
let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  fs.writeFileSync(output, JSON.stringify(result));
  app.exit(code);
}
const timeout = setTimeout(() => { result.error = "audit-timeout"; finish(2); }, 280000);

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

app.on("browser-window-created", (_event, window) => {
  const wc = window.webContents;
  const began = Date.now();
  wc.on("did-navigate-in-page", (_event, url) => {
    const pathname = new URL(url).pathname;
    result.routeEvents.push({ ms: Date.now() - began, category: pathname === "/" ? "home" : pathname.startsWith("/settings") ? "settings" : "other" });
  });
  const inspect = () => wc.executeJavaScript(`({
    ...(${inspectPage})(${JSON.stringify(COMPOSER_SELECTOR)}),
    readiness: (${inspectLiveReadiness})(${JSON.stringify(COMPOSER_SELECTOR)})
  })`, true);
  const waitFor = async predicate => {
    const deadline = Date.now() + 50000;
    while (Date.now() < deadline) {
      try { const state = await inspect(); if (predicate(state)) return state; } catch {}
      await delay(250);
    }
    return inspect();
  };
  const press = async (key, modifiers = ["control"]) => {
    window.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
    if (!modifiers.some(modifier => ["control", "alt", "meta"].includes(modifier))) wc.sendInputEvent({ type: "char", keyCode: key, modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    await delay(200);
  };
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
      result.menu = require("electron").Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").enabled;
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
          wc.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["control"] });
          wc.sendInputEvent({ type: "keyUp", keyCode: ",", modifiers: ["control"] });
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
        await press(key);
        const state = await waitFor(page => page.home && page.composer && page.temporary === temporary && (temporary ? page.offControl : page.onControl));
        const passed = state.home && state.composer && state.temporary === temporary && (temporary ? state.offControl : state.onControl);
        result.actions.push({ name, ...state, passed, zoomPreserved: wc.getZoomFactor() === zoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(font)}`) });
        if (!passed) throw new Error("action-not-rendered");
        await delay(200);
      };
      for (const [name, key] of [["home", "Q"], ["codex", "X"]]) {
        if (!(await inspect()).settingsReady) {
          await press(",");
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
        await press(key, ["alt"]);
        const outcome = await wc.executeJavaScript("({clicks:window.__navigationAuditClicks,unchanged:location.href===window.__navigationAuditURL,sameDocument:window.__settingsAuditDocument===true})");
        result.navigation.push({ name, available, ...outcome });
        if (available ? outcome.clicks !== 1 : !outcome.unchanged) throw new Error("navigation-dispatch-failed");
      }
      await press(",");
      if (!(await waitFor(page => page.settingsReady)).settingsReady) throw new Error("settings-not-rendered");
      await checkAction("temporary-from-settings", "T", true);
      await checkAction("temporary-off-after-settings", "T", false);
      await checkAction("temporary-on", "T", true);
      await checkAction("temporary-off", "T", false);

      for (const mode of ["f", "F"]) {
        await press(",");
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
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(5); return; }
      clearTimeout(timeout);
      finish(0);
    } catch { result.error = "audit-failed"; finish(1); }
  })();
});
require(path.resolve(__dirname, "../../main.js"));

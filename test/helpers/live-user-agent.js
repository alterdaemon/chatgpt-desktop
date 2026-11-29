// Read-only identity evidence for the debugger-free live flows. Raw agents,
// request URLs and headers stay in memory; results contain only a mode and booleans.
const fs = require("fs");
const path = require("path");
const { getBrowserUserAgent, normalizeSettings } = require("../../app-logic");

function readLiveUserAgentMode(configRoot) {
  if (!configRoot) throw new Error("Live identity requires an isolated config root.");
  let source;
  try {
    source = fs.readFileSync(path.join(configRoot, "chatgpt-desktop", "settings.json"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Live identity could not read app settings.");
  }
  let userAgentMode;
  try { userAgentMode = JSON.parse(source)?.userAgentMode; } catch {}
  // Never pass unrelated private settings to normalization or return them.
  const mode = normalizeSettings({ userAgentMode }, { userAgentMode: "browser" }).userAgentMode;
  if (mode !== (userAgentMode === "native" ? "native" : "browser")) {
    throw new Error("Live identity mode did not preserve the validated preference.");
  }
  return mode;
}

function observeLiveUserAgent(app, configRoot, versions = process.versions) {
  // Call before requiring the real main.js: its fallback is already selected afterwards.
  const native = app.userAgentFallback;
  const browser = getBrowserUserAgent(native);
  const mode = readLiveUserAgentMode(configRoot);
  const expected = mode === "native" ? native : browser;
  const nativeTokens = native.split(/\s+/);
  const nativeRuntimeIdentity = Boolean(versions.chrome && versions.electron && native !== browser &&
    nativeTokens.includes(`Chrome/${versions.chrome}`) && nativeTokens.includes(`Electron/${versions.electron}`));
  let contents;
  let firstRequestObserved = false;
  let firstRequestMatches = false;
  let firstRequestScopesMatch = false;
  let requestsMatch = true;
  const scopes = wc => ({
    appFallbackMatches: app.userAgentFallback === expected,
    windowMatches: wc.getUserAgent() === expected,
    sessionMatches: wc.session.getUserAgent() === expected,
  });

  app.once("browser-window-created", (_event, window) => {
    contents = window.webContents;
    // No existing live/production helper owns this webRequest event. Install
    // synchronously at window creation, before main.js's first loadURL(). This
    // also observes the usage helper's real net.fetch transport without touching
    // its separate protocol handler or manufacturing an extra request.
    contents.session.webRequest.onBeforeSendHeaders({ urls: ["https://chatgpt.com/*"] }, (details, callback) => {
      const key = Object.keys(details.requestHeaders).find(name => name.toLowerCase() === "user-agent");
      const matches = key !== undefined && details.requestHeaders[key] === expected;
      if (!firstRequestObserved) {
        firstRequestObserved = true;
        firstRequestMatches = matches;
        firstRequestScopesMatch = Object.values(scopes(contents)).every(Boolean);
      }
      requestsMatch = requestsMatch && matches;
      callback({}); // Observe only: never replace a header or cancel a request.
    });
  });

  return {
    async verify(wc) {
      const report = {
        mode,
        nativeRuntimeIdentity,
        debuggerDetached: !app.commandLine.hasSwitch("remote-debugging-port") &&
          !app.commandLine.hasSwitch("remote-debugging-pipe") && !app.commandLine.hasSwitch("inspect") &&
          !app.commandLine.hasSwitch("inspect-brk") && !wc.debugger.isAttached(),
        ...scopes(wc),
        navigatorMatches: await wc.executeJavaScript(`navigator.userAgent === ${JSON.stringify(expected)}`, true),
        firstRequestObserved,
        firstRequestMatches,
        firstRequestScopesMatch,
        requestsMatch,
        observedWindow: wc === contents,
      };
      report.verified = Object.entries(report).every(([name, value]) => name === "mode" || value === true);
      return report;
    },
  };
}

module.exports = { observeLiveUserAgent, readLiveUserAgentMode };

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const {
  DEFAULT_INITIAL_URL,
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
  matchesShortcut,
  normalizeSettings,
  normalizeShortcuts,
  normalizeTrustedHosts,
} = require("../../app-logic");

const defaultShortcuts = {
  newWindow: "Control+N", settings: "Control+,", home: "Alt+Q", codex: "Alt+X",
  projects: "Alt+P", schedule: "Alt+S", temporary: "Control+T",
};
const defaults = {
  spellCheckEnabled: false,
  showShortcut: "CommandOrControl+Shift+Space",
  zoomFactor: 1,
  vimiumNavigationEnabled: true,
  userAgentMode: "browser",
  shortcuts: defaultShortcuts,
};

function withTempDirectory(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-scripts-"));
  try {
    return run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("normalizes valid settings and rejects malformed values", () => {
  assert.deepEqual(
    normalizeSettings(
      {
        spellCheckEnabled: true,
        showShortcut: "  Control+Shift+P  ",
        zoomFactor: 8,
        vimiumNavigationEnabled: false,
      },
      defaults
    ),
    {
      spellCheckEnabled: true,
      showShortcut: "Control+Shift+P",
      zoomFactor: 3,
      vimiumNavigationEnabled: false,
      userAgentMode: "browser",
      shortcuts: defaultShortcuts,
    }
  );
  assert.deepEqual(normalizeSettings({ showShortcut: "", zoomFactor: Number.NaN }, defaults), defaults);
  assert.equal(normalizeSettings({ zoomFactor: 0.1 }, defaults).zoomFactor, 0.5);
});

test("falls back to defaults for non-object settings payloads", () => {
  for (const payload of [null, undefined, 42, "settings", true, []]) {
    assert.deepEqual(normalizeSettings(payload, defaults), defaults, `payload: ${JSON.stringify(payload)}`);
  }
});

test("Performance mode accepts only the two exact identities and defaults to Off", () => {
  for (const mode of ["browser", "native"]) {
    assert.equal(normalizeSettings({ userAgentMode: mode }, defaults).userAgentMode, mode);
  }
  for (const mode of [undefined, null, true, false, 1, {}, [], "", "Native", " native ", "custom"]) {
    assert.equal(normalizeSettings({ userAgentMode: mode }, defaults).userAgentMode, "browser");
  }
  const selected = normalizeSettings({ userAgentMode: "native", spellCheckEnabled: true }, defaults);
  assert.equal(normalizeSettings({ ...selected, zoomFactor: 1.5 }, defaults).userAgentMode, "native");
  assert.equal(defaults.userAgentMode, "browser");
});

test("ignores settings fields that have the wrong type", () => {
  const normalized = normalizeSettings(
    {
      spellCheckEnabled: "true",
      showShortcut: 123,
      zoomFactor: "2",
      vimiumNavigationEnabled: 1,
    },
    defaults
  );

  assert.deepEqual(normalized, defaults);
});

test("rejects blank shortcuts and non-finite zoom factors", () => {
  assert.equal(normalizeSettings({ showShortcut: "   " }, defaults).showShortcut, defaults.showShortcut);
  assert.equal(normalizeSettings({ zoomFactor: Number.POSITIVE_INFINITY }, defaults).zoomFactor, 1);
  assert.equal(normalizeSettings({ zoomFactor: Number.NEGATIVE_INFINITY }, defaults).zoomFactor, 1);
});

test("returns a fresh settings object instead of mutating the defaults", () => {
  const normalized = normalizeSettings({ spellCheckEnabled: true }, defaults);
  normalized.showShortcut = "Control+Alt+Z";
  normalized.shortcuts.projects = "Control+Alt+P";

  assert.notEqual(normalized, defaults);
  assert.equal(defaults.showShortcut, "CommandOrControl+Shift+Space");
  assert.equal(defaults.spellCheckEnabled, false);
  assert.equal(defaults.shortcuts.projects, "Alt+P");
});

test("populates all seven local defaults and merges a partial map", () => {
  for (const payload of [undefined, null, [], "shortcuts", false, 1]) {
    assert.deepEqual(normalizeShortcuts(payload), defaultShortcuts);
  }
  assert.deepEqual(normalizeShortcuts({ projects: "ctrl+alt+p", unknown: "Alt+U" }), {
    ...defaultShortcuts, projects: "Control+Alt+P",
  });
  assert.deepEqual(normalizeShortcuts(Object.create({ projects: "Control+Alt+P" })), defaultShortcuts);
});

test("invalid local fields default individually without discarding valid choices", () => {
  for (const value of [undefined, null, 1, {}, [], "", "  ", "P", "Shift+P", "Control", "Control+Shift",
    "Control+P Control+S", "Control++", "Control+Control+P", "AltGr+P", "Control+F25", "Control+MediaPlayPause"]) {
    assert.deepEqual(normalizeShortcuts({ projects: value, schedule: "Control+Alt+S" }), {
      ...defaultShortcuts, schedule: "Control+Alt+S",
    }, String(value));
  }
});

test("normalizes aliases and ordinary named keys for both matching and menus", () => {
  const map = normalizeShortcuts({
    newWindow: " ctrl + alt + n ", settings: "CTRL+ALT+,", home: "alt+7",
    codex: "meta+shift+x", projects: "cmdorctrl+alt+p", schedule: "alt+f24", temporary: "ctrl+space",
  });
  assert.deepEqual(map, {
    newWindow: "Control+Alt+N", settings: "Control+Alt+,", home: "Alt+7", codex: "Shift+Super+X",
    projects: "CommandOrControl+Alt+P", schedule: "Alt+F24", temporary: "Control+Space",
  });
  for (const [binding, key] of [["Control+Space", " "], ["Alt+Plus", "+"], ["Alt+Enter", "Enter"],
    ["Alt+Esc", "Escape"], ["Alt+Up", "ArrowUp"], ["Alt+PageDown", "PageDown"],
    ["Alt+Delete", "Delete"], ["Alt+F24", "F24"], ["Alt+;", ";"]]) {
    const control = binding.startsWith("Control+");
    assert.equal(matchesShortcut({ type: "keyDown", key, control, alt: !control, shift: key === "+" }, binding), true, binding);
  }
  assert.equal(matchesShortcut({ type: "keyDown", key: "p", alt: true,
    [process.platform === "darwin" ? "meta" : "control"]: true }, map.projects), true);
  assert.equal(matchesShortcut({ type: "keyDown", key: "X", meta: true, shift: true }, map.codex), true);
});

test("duplicate and fixed Quit/zoom conflicts reset only the local map with one warning", t => {
  const warning = t.mock.method(console, "warn", () => {});
  const platformControl = process.platform === "darwin" ? "Super" : "Control";
  for (const shortcuts of [
    { home: "ctrl+alt+p", projects: "CONTROL+ALT+P" },
    { home: `${platformControl}+P`, projects: "CmdOrCtrl+P" },
    { projects: "Control+Alt+Q" }, { projects: "Super+Shift+Q" },
    { projects: "CommandOrControl+Plus" }, { projects: "CommandOrControl+Shift+=" },
    { projects: "CommandOrControl+-" },
    { home: "Alt+!", projects: "Alt+Shift+1" },
    { home: "Alt+Plus", projects: "Alt+Shift+=" },
  ]) {
    const before = warning.mock.callCount();
    const normalized = normalizeSettings({ shortcuts, showShortcut: "Control+Alt+Z", zoomFactor: 1.5 }, defaults);
    assert.deepEqual(normalized.shortcuts, defaultShortcuts);
    assert.equal(normalized.showShortcut, "Control+Alt+Z");
    assert.equal(normalized.zoomFactor, 1.5);
    assert.equal(warning.mock.callCount(), before + 1);
  }
});

test("valid swaps are accepted and normalization never mutates its input", () => {
  const input = { home: "Alt+P", projects: "Alt+Q" };
  const expected = { ...defaultShortcuts, ...input };
  assert.deepEqual(normalizeShortcuts(input), expected);
  assert.deepEqual(input, { home: "Alt+P", projects: "Alt+Q" });
  const first = normalizeShortcuts();
  first.home = "Control+Alt+H";
  assert.deepEqual(normalizeShortcuts(), defaultShortcuts);
});

test("shifted punctuation matches Electron's effective key/modifier combinations", () => {
  for (const [binding, key] of [["Alt+!", "!"], ["Alt+Shift+1", "!"],
    ["Alt+Plus", "+"], ["Alt+Shift+=", "+"], ["Alt+?", "?"], ["Alt+Shift+/", "?"]]) {
    const input = { type: "keyDown", key, alt: true, shift: true };
    assert.equal(matchesShortcut(input, binding), true, binding);
    assert.equal(matchesShortcut({ ...input, control: true }, binding), false, binding);
    assert.equal(matchesShortcut({ ...input, isComposing: true }, binding), false, binding);
  }
  assert.equal(normalizeShortcuts({ projects: "Control+=" }).projects, "Control+=");
});

test("clamps the zoom factor to the supported range", () => {
  assert.equal(clampZoomFactor(1), 1);
  assert.equal(clampZoomFactor(0.5), 0.5);
  assert.equal(clampZoomFactor(3), 3);
  assert.equal(clampZoomFactor(0.4), 0.5);
  assert.equal(clampZoomFactor(-10), 0.5);
  assert.equal(clampZoomFactor(3.5), 3);
  assert.equal(clampZoomFactor(Number.POSITIVE_INFINITY), 3);
  assert.equal(clampZoomFactor(Number.NEGATIVE_INFINITY), 0.5);
  // NaN passes straight through, so callers must screen it first; normalizeSettings does.
  assert.equal(Number.isNaN(clampZoomFactor(Number.NaN)), true);
});

test("removes native app markers without changing the browser or platform version", () => {
  for (const chromeVersion of ["156.0.8078.109", "160.0.1234.5"]) {
    const browser = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
    for (const name of ["specshell", "specShell", "SPECSHELL"]) {
      const native = browser.replace(" Chrome/", ` ${name}/2.0.0-renderdiag.2 Chrome/`) + " Electron/45.5.0";
      assert.equal(getBrowserUserAgent(native), browser);
      assert.equal(getBrowserUserAgent(browser), browser);
      assert.equal(getBrowserUserAgent(getBrowserUserAgent(native)), browser);
    }
    assert.equal(getBrowserUserAgent(browser + " eLeCtRoN/45.5.0 specShell/2.0.0"), browser);
  }
});

test("preserves unrelated user-agent tokens", () => {
  const agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/160.0.0.0 Safari/537.36 OtherElectron/1.0";
  assert.equal(getBrowserUserAgent(agent), agent);
});

test("Settings shortcut accepts Control+comma but not the old Control+period", () => {
  const base = { type: "keyDown", key: ",", code: "Comma", control: true };
  assert.equal(isChatGPTSettingsShortcut(base), true);
  assert.equal(isChatGPTSettingsShortcut({ ...base, code: "KeyM", shift: true }), true);
  assert.equal(isChatGPTSettingsShortcut({ ...base, key: "localized-character" }), true);
  for (const changes of [
    { control: false }, { alt: true }, { meta: true }, { type: "keyUp" }, { isAutoRepeat: true },
    { key: "<", shift: true }, { key: ".", code: "Period" },
  ]) assert.equal(isChatGPTSettingsShortcut({ ...base, ...changes }), false);
});

test("equivalent Settings modifier aliases retain default comma-layout compatibility", () => {
  const binding = normalizeShortcuts({ settings: "CmdOrCtrl+," }).settings;
  const input = { type: "keyDown", key: ";", code: "Comma", control: true };
  if (process.platform !== "darwin") {
    assert.equal(isChatGPTSettingsShortcut(input, binding), true);
    assert.equal(isChatGPTSettingsShortcut({ ...input, key: ",", shift: true }, binding), true);
  } else {
    assert.equal(isChatGPTSettingsShortcut(input, binding), false);
  }
});

test("New Window accepts only Control+N key-downs, including repeats for consumption", () => {
  const base = { type: "keyDown", key: "n", code: "KeyN", control: true };
  assert.equal(isNewWindowShortcut(base), true);
  assert.equal(isNewWindowShortcut({ ...base, key: "N" }), true);
  assert.equal(isNewWindowShortcut({ ...base, code: undefined }), true);
  assert.equal(isNewWindowShortcut({ ...base, isAutoRepeat: true }), true);
  for (const changes of [
    { control: false }, { shift: true }, { alt: true }, { meta: true },
    { control: false, meta: true }, { type: "keyUp" }, { type: "char" }, { isComposing: true },
    { key: "t" }, { key: "localized-character" }, { key: "" }, { key: undefined },
  ]) assert.equal(isNewWindowShortcut({ ...base, ...changes }), false);
});

test("Alt+Q/Home, Alt+X/Codex, Alt+P/Projects, Alt+S/Schedule and Ctrl+T accept only their exact modifiers", () => {
  for (const [key, action, modifier, extra] of [
    ["q", "home", "alt", "control"], ["x", "codex", "alt", "control"],
    ["p", "projects", "alt", "control"], ["s", "schedule", "alt", "control"],
    ["t", "temporary", "control", "alt"],
  ]) {
    const base = { type: "keyDown", key, [modifier]: true };
    assert.equal(getChatGPTActionShortcut(base), action);
    assert.equal(getChatGPTActionShortcut({ ...base, key: key.toUpperCase() }), action);
    // Repeats still match so the input handler can consume them without acting.
    assert.equal(getChatGPTActionShortcut({ ...base, isAutoRepeat: true }), action);
    for (const changes of [
      { [modifier]: false }, { shift: true }, { [extra]: true }, { meta: true },
      { type: "keyUp" }, { isComposing: true }, { key: "," }, { key: "" }, { key: undefined },
    ]) assert.equal(getChatGPTActionShortcut({ ...base, ...changes }), null);
  }
  for (const modifiers of [{control:true}, {alt:true}]) {
    assert.equal(getChatGPTActionShortcut({type:"keyDown",key:"b",...modifiers}), null);
  }
});

test("custom local chords replace defaults with exact modifiers and no IME actions", () => {
  const shortcuts = normalizeShortcuts({ newWindow: "Control+Alt+N", settings: "Control+Alt+,",
    home: "Control+Alt+H", codex: "Control+Alt+X", projects: "Control+Alt+P",
    schedule: "Control+Alt+S", temporary: "Control+Alt+T" });
  const input = { type: "keyDown", key: "p", control: true, alt: true };
  assert.equal(getChatGPTActionShortcut(input, shortcuts), "projects");
  for (const changes of [{ isAutoRepeat: true }, { key: "P" }]) {
    assert.equal(getChatGPTActionShortcut({ ...input, ...changes }, shortcuts), "projects");
  }
  for (const changes of [{ alt: false }, { shift: true }, { meta: true }, { type: "keyUp" }, { isComposing: true }]) {
    assert.equal(getChatGPTActionShortcut({ ...input, ...changes }, shortcuts), null);
  }
  assert.equal(getChatGPTActionShortcut({ type: "keyDown", key: "p", alt: true }, shortcuts), null);
  assert.equal(isNewWindowShortcut({ ...input, key: "n" }, shortcuts.newWindow), true);
  assert.equal(isNewWindowShortcut({ ...input, key: "n", alt: false }, shortcuts.newWindow), false);
  assert.equal(isChatGPTSettingsShortcut({ ...input, key: "," }, shortcuts.settings), true);
  assert.equal(isChatGPTSettingsShortcut({ ...input, key: ",", alt: false, code: "Comma" }, shortcuts.settings), false);
  assert.equal(isChatGPTSettingsShortcut({ ...input, key: ",", isComposing: true }, shortcuts.settings), false);
});

test("exact logical chords are recognized before default Settings compatibility fallbacks", () => {
  for (const [binding, input] of [
    ["Control+Shift+,", { type: "keyDown", key: ",", code: "Comma", control: true, shift: true }],
    ["Control+;", { type: "keyDown", key: ";", code: "Comma", control: true }],
  ]) {
    const shortcuts = normalizeShortcuts({ projects: binding });
    assert.equal(getChatGPTActionShortcut(input, shortcuts), "projects");
    assert.equal(isChatGPTSettingsShortcut(input), true);
  }
  assert.equal(isChatGPTSettingsShortcut({ type: "keyDown", key: ",", control: true }), true);
});

test("allows only supported external URL protocols", () => {
  assert.equal(isAllowedExternalUrl("https://example.test"), true);
  assert.equal(isAllowedExternalUrl("http://example.test"), true);
  assert.equal(isAllowedExternalUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedExternalUrl("file:///tmp/file"), false);
  assert.equal(isAllowedExternalUrl("not a URL"), false);
});

test("rejects every non-web protocol and malformed input", () => {
  for (const rawUrl of [
    "mailto:someone@example.test",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.test/file",
    "chrome://settings",
    "about:blank",
    "ws://example.test",
    "",
    "   ",
    "//example.test",
  ]) {
    assert.equal(isAllowedExternalUrl(rawUrl), false, `expected ${JSON.stringify(rawUrl)} to be rejected`);
  }

  for (const rawUrl of [null, undefined, 42, {}]) {
    assert.equal(isAllowedExternalUrl(rawUrl), false, `expected ${String(rawUrl)} to be rejected`);
  }
});

test("normalizes protocol casing when checking external URLs", () => {
  assert.equal(isAllowedExternalUrl("HTTPS://example.test"), true);
  assert.equal(isAllowedExternalUrl("HtTp://example.test"), true);
  assert.equal(isAllowedExternalUrl("JAVASCRIPT:alert(1)"), false);
});

test("uses a loopback fixture only in test mode", () => {
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "http://127.0.0.1:3456/fixture" }), "http://127.0.0.1:3456/fixture");
  assert.equal(getInitialUrl({ NODE_ENV: "production", SPECSHELL_E2E_URL: "http://127.0.0.1:3456/" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "http://localhost:3456/" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "https://chatgpt.com/" }), DEFAULT_INITIAL_URL);
});

test("requires an explicit loopback port and plain http for the fixture override", () => {
  assert.equal(getInitialUrl({}), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "http://127.0.0.1/" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "https://127.0.0.1:3456/" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "http://127.0.0.2:3456/" }), DEFAULT_INITIAL_URL);
  assert.equal(getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "not a url" }), DEFAULT_INITIAL_URL);
});

test("preserves the fixture path and query when the override is accepted", () => {
  assert.equal(
    getInitialUrl({ NODE_ENV: "test", SPECSHELL_E2E_URL: "http://127.0.0.1:3456/page?route=a#top" }),
    "http://127.0.0.1:3456/page?route=a#top"
  );
});

test("loads sorted JavaScript customization scripts with content signatures", () => {
  withTempDirectory((directory) => {
    fs.writeFileSync(path.join(directory, "b.js"), "window.second = true;");
    fs.writeFileSync(path.join(directory, "a.js"), "window.first = true;");
    fs.writeFileSync(path.join(directory, "ignored.txt"), "ignored");

    const manifest = loadScriptManifest(directory);
    assert.deepEqual(manifest.map((script) => script.fileName), ["a.js", "b.js"]);
    assert.match(manifest[0].signature, /^[a-f0-9]{64}$/);
    assert.notEqual(manifest[0].signature, manifest[1].signature);
  });
});

test("returns an empty manifest for missing or empty script directories", () => {
  assert.deepEqual(loadScriptManifest("/definitely/not/a/real/directory"), []);
  withTempDirectory((directory) => {
    assert.deepEqual(loadScriptManifest(directory), []);
  });
});

test("skips directories and non-JavaScript entries in the script manifest", () => {
  withTempDirectory((directory) => {
    fs.mkdirSync(path.join(directory, "nested.js"));
    fs.writeFileSync(path.join(directory, "nested.js", "inner.js"), "window.inner = true;");
    fs.writeFileSync(path.join(directory, "notes.md"), "# notes");
    fs.writeFileSync(path.join(directory, "styles.css"), "body {}");
    fs.writeFileSync(path.join(directory, "UPPER.JS"), "window.upper = true;");
    fs.writeFileSync(path.join(directory, "real.js"), "window.real = true;");

    // The extension filter is case sensitive, so only "real.js" qualifies.
    assert.deepEqual(loadScriptManifest(directory).map((script) => script.fileName), ["real.js"]);
  });
});

test("gives identical content identical signatures and orders names with localeCompare", () => {
  withTempDirectory((directory) => {
    fs.writeFileSync(path.join(directory, "10-second.js"), "window.same = true;");
    fs.writeFileSync(path.join(directory, "2-first.js"), "window.same = true;");
    fs.writeFileSync(path.join(directory, "a-third.js"), "window.different = true;");

    const manifest = loadScriptManifest(directory);
    assert.deepEqual(manifest.map((script) => script.fileName), ["10-second.js", "2-first.js", "a-third.js"]);
    assert.equal(manifest[0].signature, manifest[1].signature);
    assert.notEqual(manifest[0].signature, manifest[2].signature);
    assert.equal(manifest[0].script, "window.same = true;");
  });
});

const fixtureUrl = "http://127.0.0.1:4010/";

test("normalizes trusted navigation hosts to plain lowercase DNS names", () => {
  assert.deepEqual(normalizeTrustedHosts(["SSO.Example.com", " sso.example.com ", "idp.corp.test"]), [
    "sso.example.com",
    "idp.corp.test",
  ]);
  assert.deepEqual(
    normalizeTrustedHosts([
      "https://evil.test",
      "*.example.com",
      "10.0.0.1",
      "example.com/path",
      "example.com:8443",
      "",
      42,
      null,
      "localhost",
    ]),
    ["localhost"]
  );
  assert.deepEqual(normalizeTrustedHosts("example.com"), []);
});

test("settings keep a validated trusted host list and omit it when absent", () => {
  assert.deepEqual(
    normalizeSettings({ trustedNavigationHosts: ["SSO.Example.com", "10.0.0.1"] }, defaults).trustedNavigationHosts,
    ["sso.example.com"]
  );
  assert.equal("trustedNavigationHosts" in normalizeSettings({}, defaults), false);
});

test("treats only the exact application origin as the application", () => {
  assert.equal(isApplicationUrl("https://chatgpt.com/c/1"), true);
  assert.equal(isApplicationUrl("https://auth.openai.com/"), false);
  assert.equal(isApplicationUrl("http://chatgpt.com/"), false);
  assert.equal(isApplicationUrl("https://sora.chatgpt.com/"), false);
  assert.equal(isApplicationUrl("not a url"), false);
  assert.equal(isApplicationUrl(`${fixtureUrl}x`, fixtureUrl), true);
});

test("allows navigation only to HTTPS trusted hosts and their subdomains", () => {
  const options = { trustedHosts: ["sso.example.com"] };
  for (const url of [
    "https://chatgpt.com/",
    "https://sora.chatgpt.com/",
    "https://auth.openai.com/authorize",
    "https://accounts.google.com/o/oauth2",
    "https://login.microsoftonline.com/",
    "https://appleid.apple.com/auth",
    "https://sso.example.com/login",
    "https://idp.sso.example.com/login",
  ]) {
    assert.equal(isTrustedNavigationUrl(url, options), true, url);
  }

  for (const url of [
    "http://chatgpt.com/",
    "https://evilchatgpt.com/",
    "https://chatgpt.com.example.net/",
    "https://openai.com/",
    "https://example.com/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "mailto:a@b.test",
    "garbage",
  ]) {
    assert.equal(isTrustedNavigationUrl(url, options), false, url);
  }
});

test("accepts plain HTTP trusted hosts only in the loopback test fixture mode", () => {
  const options = { initialUrl: fixtureUrl, trustedHosts: ["localhost"] };
  assert.equal(isTrustedNavigationUrl(`${fixtureUrl}page`, options), true);
  assert.equal(isTrustedNavigationUrl("http://localhost:4011/", options), true);
  assert.equal(isTrustedNavigationUrl("http://example.com/", options), false);
  assert.equal(isTrustedNavigationUrl("http://localhost:4011/", { trustedHosts: ["localhost"] }), false);
});

test("grants only the supported permissions to the top-level application origin", () => {
  const base = { requestingUrl: "https://chatgpt.com/c/1", topLevelUrl: "https://chatgpt.com/" };
  for (const permission of ["media", "notifications", "clipboard-sanitized-write", "fullscreen"]) {
    assert.equal(getPermissionDecision({ ...base, permission }), true, permission);
  }
  for (const permission of ["geolocation", "midi", "display-capture", "clipboard-read", "openExternal", "usb", "unknown"]) {
    assert.equal(getPermissionDecision({ ...base, permission }), false, permission);
  }
  assert.equal(
    getPermissionDecision({ permission: "media", requestingUrl: "https://auth.openai.com/", topLevelUrl: "https://chatgpt.com/" }),
    false
  );
  assert.equal(
    getPermissionDecision({ permission: "media", requestingUrl: "https://chatgpt.com/", topLevelUrl: "https://auth.openai.com/" }),
    false
  );
  assert.equal(
    getPermissionDecision({ permission: "notifications", requestingUrl: "https://ads.example.com/", topLevelUrl: "https://chatgpt.com/" }),
    false
  );
});

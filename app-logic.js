const crypto = require("crypto");
const fs = require("fs");

const DEFAULT_INITIAL_URL = "https://chatgpt.com";
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["https:", "http:"]);

const BUILT_IN_TRUSTED_HOSTS = [
  "chatgpt.com",
  "auth.openai.com",
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "account.live.com",
  "appleid.apple.com",
];
const ALLOWED_PERMISSIONS = new Set([
  "media",
  "notifications",
  "clipboard-sanitized-write",
  "fullscreen",
]);
const HOST_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function normalizeTrustedHosts(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const hosts = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const host = entry.trim().toLowerCase();
    // Reject IP literals, wildcards, schemes, ports and paths: only plain DNS names.
    if (!HOST_PATTERN.test(host) || /^[0-9.]+$/.test(host) || !host.includes(".") && host !== "localhost") {
      continue;
    }
    if (!hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return hosts;
}

function hostMatches(host, entry) {
  return host === entry || host.endsWith(`.${entry}`);
}

function parseUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isApplicationUrl(rawUrl, initialUrl = DEFAULT_INITIAL_URL) {
  const url = parseUrl(rawUrl);
  const application = parseUrl(initialUrl);
  return Boolean(url && application && url.origin === application.origin);
}

function isTrustedNavigationUrl(rawUrl, { initialUrl = DEFAULT_INITIAL_URL, trustedHosts = [] } = {}) {
  const url = parseUrl(rawUrl);
  if (!url) {
    return false;
  }

  if (isApplicationUrl(rawUrl, initialUrl)) {
    return true;
  }

  // Plain HTTP is only accepted when the app itself was pointed at an HTTP
  // loopback fixture, which getInitialUrl() allows under NODE_ENV=test only.
  const application = parseUrl(initialUrl);
  const allowInsecure = Boolean(application && application.protocol === "http:");
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) {
    return false;
  }

  const host = url.hostname.toLowerCase();
  return [...BUILT_IN_TRUSTED_HOSTS, ...trustedHosts].some((entry) => hostMatches(host, entry));
}

function getPermissionDecision({ permission, requestingUrl, topLevelUrl, initialUrl = DEFAULT_INITIAL_URL }) {
  return (
    ALLOWED_PERMISSIONS.has(permission) &&
    isApplicationUrl(requestingUrl, initialUrl) &&
    isApplicationUrl(topLevelUrl, initialUrl)
  );
}

function clampZoomFactor(value) {
  return Math.min(3, Math.max(0.5, value));
}

function getBrowserUserAgent(userAgent) {
  return userAgent.replace(/\s(?:Electron|specshell)\/\S+/gi, "");
}

const DEFAULT_SHORTCUTS = Object.freeze({
  newWindow: "Control+N",
  settings: "Control+,",
  home: "Alt+Q",
  codex: "Alt+X",
  projects: "Alt+P",
  schedule: "Alt+S",
  temporary: "Control+T",
});
const SHORTCUT_MODIFIERS = {
  control: ["control", "Control"], ctrl: ["control", "Control"],
  alt: ["alt", "Alt"], shift: ["shift", "Shift"],
  super: ["meta", "Super"], meta: ["meta", "Super"],
  commandorcontrol: [process.platform === "darwin" ? "meta" : "control", "CommandOrControl"],
  cmdorctrl: [process.platform === "darwin" ? "meta" : "control", "CommandOrControl"],
};
const SHORTCUT_KEYS = Object.fromEntries([
  "Space", "Plus", "Tab", "Return", "Escape", "Backspace", "Delete", "Insert",
  "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown",
].map(key => [key.toLowerCase(), key]));
Object.assign(SHORTCUT_KEYS, { enter: "Return", esc: "Escape", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right" });
// Electron accelerators encode these symbols as Shift plus their base key.
const SHIFTED_SHORTCUT_KEYS = Object.fromEntries([..."~!@#$%^&*()_+{}|:\"<>?"].map((key, index) => [key, "`1234567890-=[]\\;',./"[index]]));

function shortcutKey(value) {
  if (value === " ") return "Space";
  if (value === "+") return "Plus";
  if (typeof value !== "string") return null;
  if (/^[!-~]$/.test(value)) return value.toUpperCase();
  if (/^f(?:[1-9]|1\d|2[0-4])$/i.test(value)) return value.toUpperCase();
  return Object.hasOwn(SHORTCUT_KEYS, value.toLowerCase()) ? SHORTCUT_KEYS[value.toLowerCase()] : null;
}

function parseShortcut(value) {
  if (typeof value !== "string") return null;
  const parts = value.trim().split("+").map(part => part.trim());
  const namedKey = shortcutKey(parts.pop());
  const shiftedKey = SHIFTED_SHORTCUT_KEYS[namedKey === "Plus" ? "+" : namedKey];
  const key = shiftedKey || namedKey;
  const modifiers = { control: "", alt: "", shift: "", meta: "" };
  if (!key || !parts.length) return null;
  for (const part of parts) {
    const modifier = Object.hasOwn(SHORTCUT_MODIFIERS, part.toLowerCase()) && SHORTCUT_MODIFIERS[part.toLowerCase()];
    if (!modifier || modifiers[modifier[0]]) return null;
    modifiers[modifier[0]] = modifier[1];
  }
  if (!modifiers.control && !modifiers.alt && !modifiers.meta) return null;
  const accelerator = [...Object.values(modifiers).filter(Boolean), namedKey].join("+");
  if (shiftedKey) modifiers.shift = "Shift";
  return {
    key,
    ...Object.fromEntries(Object.entries(modifiers).map(([field, label]) => [field, Boolean(label)])),
    accelerator,
  };
}

function matchesShortcut(input, binding) {
  if (input.type !== "keyDown" || input.isComposing) return false;
  const shortcut = parseShortcut(binding);
  const namedKey = shortcutKey(input.key);
  const key = (input.shift && SHIFTED_SHORTCUT_KEYS[namedKey === "Plus" ? "+" : namedKey]) || namedKey;
  return Boolean(shortcut && key === shortcut.key &&
    ["control", "alt", "shift", "meta"].every(field => Boolean(input[field]) === shortcut[field]));
}

function normalizeShortcuts(value) {
  const map = { ...DEFAULT_SHORTCUTS };
  const seen = new Set();
  let conflict = false;
  for (const action of Object.keys(map)) {
    const custom = value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, action) && value[action];
    const chord = parseShortcut(custom) || parseShortcut(map[action]);
    map[action] = chord.accelerator;
    const signature = JSON.stringify([chord.key, chord.control, chord.alt, chord.shift, chord.meta]);
    const quit = chord.key === "Q" && (chord.control || chord.meta);
    const zoomModifier = process.platform === "darwin" ? chord.meta && !chord.control : chord.control && !chord.meta;
    const zoom = zoomModifier && !chord.alt &&
      ((chord.key === "=" && chord.shift) || (chord.key === "-" && !chord.shift));
    if (seen.has(signature) || quit || zoom) conflict = true;
    seen.add(signature);
  }
  if (conflict) {
    console.warn("Conflicting local shortcuts; using the default local bindings.");
    return { ...DEFAULT_SHORTCUTS };
  }
  return map;
}

function isChatGPTSettingsShortcut(input, binding = DEFAULT_SHORTCUTS.settings) {
  if (input.isAutoRepeat || input.isComposing || input.type !== "keyDown") return false;
  if (matchesShortcut(input, binding)) return true;
  const chord = parseShortcut(binding);
  const defaultComma = chord?.key === "," && chord.control && !chord.alt && !chord.shift && !chord.meta;
  return defaultComma && input.control && !input.alt && !input.meta &&
    (input.key === "," || (input.code === "Comma" && !input.shift));
}

function isNewWindowShortcut(input, binding = DEFAULT_SHORTCUTS.newWindow) {
  return matchesShortcut(input, binding);
}

function getChatGPTActionShortcut(input, shortcuts = DEFAULT_SHORTCUTS) {
  return ["home", "codex", "projects", "schedule", "temporary"]
    .find(action => matchesShortcut(input, shortcuts[action])) || null;
}

function normalizeSettings(settings, defaults) {
  const normalized = { ...defaults, shortcuts: normalizeShortcuts(settings && settings.shortcuts) };

  if (!settings || typeof settings !== "object") {
    return normalized;
  }

  if (typeof settings.spellCheckEnabled === "boolean") {
    normalized.spellCheckEnabled = settings.spellCheckEnabled;
  }

  if (typeof settings.showShortcut === "string" && settings.showShortcut.trim()) {
    normalized.showShortcut = settings.showShortcut.trim();
  }

  if (typeof settings.zoomFactor === "number" && Number.isFinite(settings.zoomFactor)) {
    normalized.zoomFactor = clampZoomFactor(settings.zoomFactor);
  }

  if (typeof settings.vimiumNavigationEnabled === "boolean") {
    normalized.vimiumNavigationEnabled = settings.vimiumNavigationEnabled;
  }

  if (settings.userAgentMode === "browser" || settings.userAgentMode === "native") {
    normalized.userAgentMode = settings.userAgentMode;
  }

  if (Object.prototype.hasOwnProperty.call(settings, "trustedNavigationHosts")) {
    normalized.trustedNavigationHosts = normalizeTrustedHosts(settings.trustedNavigationHosts);
  }

  return normalized;
}

function loadScriptManifest(directoryPath) {
  try {
    return fs
      .readdirSync(directoryPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))
      .map((fileName) => {
        const script = fs.readFileSync(`${directoryPath}/${fileName}`, "utf8");
        return {
          fileName,
          script,
          signature: crypto.createHash("sha256").update(script, "utf8").digest("hex"),
        };
      });
  } catch {
    return [];
  }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    return ALLOWED_EXTERNAL_PROTOCOLS.has(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

function getInitialUrl(environment = process.env) {
  if (environment.NODE_ENV !== "test" || !environment.SPECSHELL_E2E_URL) {
    return DEFAULT_INITIAL_URL;
  }

  try {
    const url = new URL(environment.SPECSHELL_E2E_URL);
    if (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port) {
      return url.href;
    }
  } catch {}

  return DEFAULT_INITIAL_URL;
}

module.exports = {
  BUILT_IN_TRUSTED_HOSTS,
  DEFAULT_INITIAL_URL,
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
  matchesShortcut,
  normalizeSettings,
  normalizeShortcuts,
  normalizeTrustedHosts,
};

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { loginFailureMessage, probe, rememberSession } = require("../helpers/warm-login-main");
const { parseSessionCookies } = require("../helpers/live-session");
const { profileIsAuthenticated, warmupFailureDetail } = require("../helpers/warm-live-profile");

test("names blocked sign-ins and expired sessions without recording page or cookie values", async () => {
  const privateValue = "PRIVATE_VALUE_MUST_NOT_BE_RECORDED";
  const inspect = (text, selector = "", title = privateValue, hostname = "auth.openai.com") => probe({
    executeJavaScript: async (source) => vm.runInNewContext(source, {
      location: { hostname },
      document: {
        title,
        body: { innerText: text },
        querySelector: (query) => selector && query.includes(selector) ? {} : null,
      },
    }),
  });

  for (const state of [
    await inspect("Verify you are human " + privateValue),
    await inspect(privateValue, "", "Just a moment..."),
  ]) {
    assert.equal(loginFailureMessage(state), "Cloudflare challenge blocked ChatGPT sign-in during warm-up. Use a non-challenged network.");
    assert.ok(!JSON.stringify(state).includes(privateValue));
  }

  for (const state of [
    await inspect("Check your inbox " + privateValue),
    await inspect("Enter the code sent to your email " + privateValue),
    await inspect(privateValue, "one-time-code"),
  ]) {
    assert.equal(loginFailureMessage(state), "ChatGPT sign-in requires an emailed code. Complete debugger-free assisted verification in the live profile before rerunning the live suite.");
    assert.ok(!JSON.stringify(state).includes(privateValue));
  }

  const generic = await inspect(privateValue);
  assert.equal(loginFailureMessage(generic), "Login did not complete during warm-up.");
  assert.equal(loginFailureMessage(null), "Login did not complete during warm-up.");
  assert.equal(loginFailureMessage(generic, "ChatGPT login form never rendered during warm-up."), "ChatGPT login form never rendered during warm-up.");
  assert.equal((await inspect("Check your inbox", "", "", "chatgpt.com")).emailCode, false);
  assert.ok(Object.values(generic).every((value) => typeof value === "boolean"));
  assert.equal(await probe({ executeJavaScript: async () => { throw new Error(privateValue); } }), null);

  assert.throws(() => parseSessionCookies(JSON.stringify([{
    name: "__Secure-next-auth.session-token",
    value: privateValue,
    domain: ".chatgpt.com",
    expirationDate: 1,
  }])), {
    message: "CHATGPT_TEST_SESSION_COOKIES has expired. Refresh the CI secret from the authenticated live profile.",
  });
});

test("starts the warm-up under Electron's default-app loader", async () => {
  const filename = path.resolve(__dirname, "../helpers/warm-login-main.js");
  const requireHelper = createRequire(filename);
  let loadedElectron = false;
  let exitCode;
  let internalName;
  let userData;
  const requireStub = (id) => {
    if (id !== "electron") return requireHelper(id);
    loadedElectron = true;
    return { app: {
      setName: value => { internalName = value; },
      getPath: () => "/unused-home",
      setPath: (name, value) => { assert.equal(name, "userData"); userData = value; },
      whenReady: () => {
        assert.equal(internalName, "specShell");
        assert.equal(userData, "/unused-home/.local/share/specshell");
        return Promise.resolve();
      },
      exit: (code) => { exitCode = code; },
    } };
  };
  requireStub.main = {};
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    __filename: filename,
    require: requireStub,
    module: { exports: {} },
    process: { argv: ["electron", filename], versions: { electron: "45.5.0" }, env: {} },
    console: { error: () => {} },
  });
  assert.equal(loadedElectron, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(exitCode, 2);
});

test("selects an offered remember-session control without unchecking it or choosing unrelated consent", async () => {
  for (const [label, checked, expected] of [
    ["Remember me", false, 2],
    ["Keep me signed in", false, 2],
    ["Trust this device", false, 2],
    ["Remember me", true, 0],
    ["Subscribe to updates", false, 0],
  ]) {
    const events = [];
    const input = {
      labels: [{ innerText: label }], checked, disabled: false,
      getAttribute: () => null, closest: () => null,
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 20, height: 20 }),
    };
    await rememberSession({
      executeJavaScript: async source => vm.runInNewContext(source, {
        location: { hostname: "auth.openai.com" },
        document: { querySelectorAll: () => [input] },
      }),
      sendInputEvent: event => events.push(event),
    });
    assert.equal(events.length, expected);
    if (expected) assert.deepEqual(events.map(event => event.type), ["mouseDown", "mouseUp"]);
  }
});

test("warm-up failures retain only fixed cause messages, never raw browser diagnostics", () => {
  const privateValue = "PRIVATE_VALUE_MUST_NOT_BE_RECORDED";
  for (const state of [{ challenge: true }, { emailCode: true }, null]) {
    const fixed = "warm-login: " + loginFailureMessage(state);
    assert.equal(warmupFailureDetail(privateValue + "\n" + fixed + "\n"), fixed);
  }
  assert.equal(warmupFailureDetail("warm-login: " + privateValue), "");
  const expired = "warm-login: CHATGPT_TEST_SESSION_COOKIES has expired. Refresh the CI secret from the authenticated live profile.";
  assert.equal(warmupFailureDetail(privateValue + "\n" + expired), expired);
});

test("authentication checks only the new specshell jar and leaves a former jar untouched", () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-profile-unit-"));
  const former = path.join(profile, "data", "chatgpt-desktop", "Cookies");
  const current = path.join(profile, "data", "specshell", "Cookies");
  const cookieName = Buffer.from("next-auth.session-token");
  try {
    fs.mkdirSync(path.dirname(former), { recursive: true });
    fs.writeFileSync(former, cookieName);
    assert.equal(profileIsAuthenticated(profile), false);
    assert.equal(fs.existsSync(path.dirname(current)), false);
    fs.mkdirSync(path.dirname(current), { recursive: true });
    fs.writeFileSync(current, cookieName);
    assert.equal(profileIsAuthenticated(profile), true);
    assert.deepEqual(fs.readFileSync(former), cookieName);
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test("a cold live warm-up creates only its selected private profile root before spawning", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "specshell-private-profile-unit-"));
  const profile = path.join(temporary, "profile");
  const filename = path.resolve(__dirname, "../helpers/warm-live-profile.js");
  const requireHelper = createRequire(filename);
  const module = { exports: {} };
  try {
    vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
      __dirname: path.dirname(filename), module, process: { env: {} },
      require: name => name === "child_process" ? { spawn: () => {
        assert.equal(fs.statSync(profile).mode & 0o777, 0o700);
        throw new Error("Synthetic spawn boundary");
      } } : requireHelper(name),
    });
    await assert.rejects(module.exports.warmLiveProfile(profile, { email: "synthetic", password: "synthetic" }), /Synthetic spawn boundary/);
    assert.deepEqual(fs.readdirSync(temporary), ["profile"]);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

test("authenticated profiles do not need credentials or another warm-up", async () => {
  const filename = path.resolve(__dirname, "../helpers/warm-live-profile.js");
  const requireHelper = createRequire(filename);
  for (const authenticated of [true, false]) {
    let credentialReads = 0;
    let warmups = 0;
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
      __dirname: path.dirname(filename), module, process: { env: {} },
      require: id => {
        if (id === "fs") return {
          readdirSync: () => authenticated ? [{ name: "Cookies", isDirectory: () => false }] : [],
          readFileSync: file => {
            if (path.basename(file) === "Cookies") return Buffer.from("next-auth.session-token");
            credentialReads++;
            throw new Error("Credentials intentionally unavailable");
          },
        };
        if (id === "child_process") return { spawn: () => { warmups++; throw new Error("Unexpected warm-up"); } };
        return requireHelper(id);
      },
    });
    if (authenticated) await module.exports.ensureAuthenticatedProfile("/unused-profile");
    else await assert.rejects(module.exports.ensureAuthenticatedProfile("/unused-profile"), /Missing ChatGPT test credentials/);
    assert.equal(credentialReads, authenticated ? 0 : 1);
    assert.equal(warmups, 0);
  }
});

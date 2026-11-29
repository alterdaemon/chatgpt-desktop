const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp, clickMenuItem, getZoomFactor, trackExternalOpens, readExternalOpens } = require("../helpers/launch-app");

test.describe.configure({ mode: "serial" });
let app, page, profile, fixture;
const overlay = "[data-chatgpt-desktop-hints='true']";
async function press(key, { repeat = false, modifiers = /^[qx]$/i.test(key) ? ["alt"] : ["control"] } = {}) {
  await app.evaluate(({ BrowserWindow }, { key, repeat, modifiers }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  }, { key, repeat, modifiers });
}
async function route(path) {
  await page.evaluate(path => {
    document.querySelector('[role="alertdialog"]')?.remove();
    window.__requireConfirmation = false;
    window.__transitionDelay = 0;
    window.__temporaryUnavailable = false;
    window.__temporaryDisabled = false;
    window.__surface = "chat";
    document.querySelector("#home").hidden = false;
    document.querySelector("#codex").hidden = false;
    document.querySelector("#home").disabled = false;
    document.querySelector("#codex").disabled = false;
    document.querySelector("#busy-controls").replaceChildren();
    history.pushState(history.state, "", path);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    window.__actionCounts = { home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0 };
    window.__actionDocument = true;
  }, path);
}
const counts = () => page.evaluate(() => window.__actionCounts);

test.beforeAll(async () => {
  fixture = await startFixtureServer("chat-actions-fixture.html");
  profile = createProfile({ css: "body { font-family: monospace !important; font-size: 19px !important; }", settings: JSON.stringify({ zoomFactor: 1.25, vimiumNavigationEnabled: false, trustedNavigationHosts: ["localhost"] }) });
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
  await trackExternalOpens(app);
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); profile?.remove(); });
test.beforeEach(async () => {
  // Let the preceding action observe a completed confirmation before the next
  // test replaces its document state with an unrelated route.
  await page.waitForTimeout(150);
  await route("/");
});

for (const path of ["/settings/account", "/projects", "/tasks", "/schedules", "/c/fixture"]) {
  test(`Alt+Q clicks Home, not New Chat, from ${path} while typing without a reload`, async () => {
    await route(path);
    let documents = 0;
    const request = req => { if (req.resourceType() === "document") documents++; };
    page.on("request", request);
    try {
      await page.locator("input, textarea").focus();
      await press("Q");
      await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
      expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
      expect(await getZoomFactor(app)).toBe(1.25);
      await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
      expect(documents).toBe(0);
      expect(await counts()).toMatchObject({ home: 1, newChat: 0, codex: 0, back: 0, pageKeys: 0, submitted: 0 });
    } finally { page.off("request", request); }
  });
}

for (const path of ["/", "/?temporary-chat=true"]) test(`Alt+Q invokes the Home handler even at ${path}, preserving its normal no-op`, async () => {
  await route(path);
  await page.locator("textarea").fill("Unsent fixture draft");
  await press("Q");
  await page.waitForTimeout(200);
  await expect(page.locator("textarea")).toHaveValue("Unsent fixture draft");
  expect(new URL(page.url()).search).toBe(new URL(path, fixture.url).search);
  expect(await counts()).toMatchObject({ home: 1, newChat: 0, temporary: 0, pageKeys: 0 });
});

test("Alt+Q activates Home on a secondary surface whose URL is still /", async () => {
  await page.evaluate(() => { window.__surface = "projects"; dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await press("Q");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ home: 1, newChat: 0, codex: 0 });
});

test("Alt+Q supports an icon-only Home button named by sr-only text", async () => {
  await route("/projects");
  await page.locator("#home").evaluate(el => {
    el.removeAttribute("aria-label");
    el.innerHTML = '<svg aria-hidden="true" width="20" height="20"></svg><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Home</span>';
  });
  try {
    await press("Q");
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ home: 1, newChat: 0 });
  } finally {
    await page.locator("#home").evaluate(el => { el.setAttribute("aria-label", "Home"); el.textContent = "Home"; });
  }
});

test("Alt+X activates only Codex while typing", async () => {
  await page.locator("textarea").fill("Retain until the site's own action handles it");
  await press("X");
  await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ codex: 1, home: 0, newChat: 0, submitted: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await press("Q");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("Alt+X uses the supplied builtin:codex destination even without a text label", async () => {
  await page.locator("#codex span").evaluate(el => { el.textContent = ""; });
  try {
    await press("X");
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ codex: 1, newChat: 0, home: 0 });
  } finally { await page.locator("#codex span").evaluate(el => { el.textContent = "Codex"; }); }
});

test("the supplied Codex control is not lost when the site wraps its rail in main", async () => {
  await page.locator("#codex").evaluate(el => document.querySelector("main").prepend(el));
  try {
    await press("X");
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ codex: 1, newChat: 0 });
  } finally {
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__chatgptDesktopVimiumNavigation));
  }
});

for (const [key, id] of [["Q", "home"], ["X", "codex"]]) test(`${key} never substitutes New Chat or a main-content decoy for a missing navigation control`, async () => {
  await page.locator(`#${id}`).evaluate(el => { el.hidden = true; });
  await page.locator("main").evaluate((el, id) => {
    const decoy = document.createElement("button");
    decoy.setAttribute("aria-label", id === "home" ? "Home" : "Codex");
    decoy.onclick = () => { window.__actionCounts.newChat++; };
    el.append(decoy);
  }, id);
  await press(key);
  await page.waitForTimeout(150);
  expect(await counts()).toMatchObject({ home: 0, codex: 0, newChat: 0 });
});

test("Codex keeps the existing external-window policy", async () => {
  await page.locator("#codex").evaluate(el => {
    el.onclick = () => { window.open("https://example.test/codex", "_blank"); };
  });
  try {
    await press("X");
    await expect.poll(() => readExternalOpens(app)).toContain("https://example.test/codex");
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    // Reload the isolated fixture to restore the site's normal action.
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__chatgptDesktopVimiumNavigation));
    await trackExternalOpens(app);
  }
});

test("Ctrl+B and Alt+B remain website keys", async () => {
  await route("/settings/account");
  await press("B");
  await press("B", { modifiers: ["alt"] });
  expect(await counts()).toMatchObject({ home: 0, codex: 0, newChat: 0, pageKeys: 2 });
});

test("Ctrl+T enables and disables real temporary UI while typing with Vimium disabled", async () => {
  await page.locator("textarea").focus();
  await press("T");
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn off temporary chat", exact: true })).toBeVisible();
  await page.locator("textarea").focus();
  await press("T");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ temporary: 2, home: 0, pageKeys: 0, submitted: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  expect(await readExternalOpens(app)).toEqual([]);
});

for (const path of ["/settings/account", "/projects", "/tasks"]) test(`Ctrl+T opens temporary home from ${path}`, async () => {
  await route(path);
  await press("T");
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ home: 0, newChat: 1, temporary: 1, back: 0 });
});

for (const key of ["Q", "X", "T"]) test(`${key} ignores auto-repeat and additional modifiers`, async () => {
  await route("/settings/account");
  const base = key === "T" ? "control" : "alt";
  const extra = key === "T" ? "alt" : "control";
  // Ctrl/Meta+Alt+Q belong to the existing quit handler, not to navigation.
  // The pure recognition test covers rejection without triggering that action.
  const combinations = key === "Q" ? [[base, "shift"]] : [[base, "shift"], [base, extra], [base, "meta"]];
  for (const modifiers of combinations) await press(key, { modifiers });
  await press(key, { repeat: true });
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ home: 0, codex: 0, newChat: 0, temporary: 0, pageKeys: combinations.length });
});

test("overlapping and repeated temporary input cannot toggle twice", async () => {
  await page.evaluate(() => { window.__transitionDelay = 300; });
  await press("T");
  await press("T");
  await press("T", { repeat: true });
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  await page.waitForTimeout(250);
  expect(await counts()).toMatchObject({ temporary: 1, home: 0 });
});

test("new shortcuts also work with Vimium and an active hint overlay", async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press("T");
    await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
    await page.waitForTimeout(150);
    await route("/settings/account");
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press("Q");
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

for (const key of ["Q", "X", "T"]) test(`${key} preserves website confirmation and cancellation`, async () => {
  await route(key === "T" ? "/?temporary-chat=true" : "/c/fixture");
  await page.locator("textarea").fill("Do not discard");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("textarea")).toHaveValue("Do not discard");
  await page.waitForTimeout(200);
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: key === "X" ? "Codex" : "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ submitted: 0, back: 0 });
  await expect.poll(() => page.evaluate(() => window.__chatgptDesktopActionConfirmation === undefined)).toBe(true);
});

test("temporary shortcut continues after confirming the preliminary Home action", async () => {
  await route("/settings/account");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press("T");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
});

for (const setting of ["__temporaryUnavailable", "__temporaryDisabled"]) test(`unavailable mode control does not fake success: ${setting}`, async () => {
  await page.evaluate(setting => { window[setting] = true; dispatchEvent(new PopStateEvent("popstate")); }, setting);
  await page.locator("textarea").fill("Retain this draft");
  await press("T");
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue("Retain this draft");
  expect(await counts()).toMatchObject({ temporary: 0, home: 0 });
});

test("neither shortcut is registered globally or intercepted on another origin", async () => {
  expect(await app.evaluate(({ globalShortcut }) => ["Alt+Q", "Alt+X", "Control+T"].map(key => globalShortcut.isRegistered(key)))).toEqual([false, false, false]);
  await page.goto(fixture.altUrl);
  for (const key of ["Q", "X", "T"]) {
    const prevented = await app.evaluate(({ BrowserWindow }, key) => new Promise(resolve => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.once("before-input-event", event => resolve(event.defaultPrevented));
      const modifiers = key === "T" ? ["control"] : ["alt"];
      wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    }), key);
    expect(prevented).toBe(false);
  }
  await page.goto(fixture.url);
});

for (const [path, mode, count] of [["/settings/account", "f", 27], ["/projects", "F", 53], ["/tasks", "f", 53]]) test(`busy ${path} return hint activates exactly once with ${mode}`, async () => {
  await route(path);
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.evaluate(count => {
      for (let i = 0; i < count - 1; i++) {
        const button = document.createElement("button");
        button.textContent = `Item ${i}`;
        document.querySelector("#busy-controls").append(button);
      }
    }, count);
    await page.keyboard.press(mode);
    await expect(page.locator(overlay)).toBeVisible();
    const code = await page.evaluate(() => {
      const r = document.querySelector("#back").getBoundingClientRect();
      return [...document.querySelectorAll("[data-chatgpt-desktop-hints] > div")].find(el => Math.abs(parseFloat(el.style.left) - r.left - 4) < 3 && Math.abs(parseFloat(el.style.top) - r.top - 4) < 3)?.getAttribute("data-hint-code");
    });
    expect(code).toHaveLength(2);
    await page.keyboard.type(code);
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
    expect(await counts()).toMatchObject({ back: 1, submitted: 0 });
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

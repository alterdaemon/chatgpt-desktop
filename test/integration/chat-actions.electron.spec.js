const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp, clickMenuItem, getZoomFactor, trackExternalOpens, readExternalOpens } = require("../helpers/launch-app");

test.describe.configure({ mode: "serial" });
let app, page, profile, fixture;
const overlay = "[data-specshell-hints='true']";
async function press(key, { repeat = false, modifiers = /^[qxps]$/i.test(key) ? ["alt"] : ["control"] } = {}) {
  return app.evaluate(({ BrowserWindow }, { key, repeat, modifiers }) => new Promise(resolve => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.once("before-input-event", event => resolve(event.defaultPrevented));
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  }), { key, repeat, modifiers });
}
async function restartWithShortcuts(shortcuts) {
  await app.close();
  fs.writeFileSync(profile.settingsPath, JSON.stringify({ ...profile.readSettings(), shortcuts }));
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
  await trackExternalOpens(app);
}
function modeledInput(input) {
  return app.evaluate(({ BrowserWindow }, input) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    BrowserWindow.getAllWindows()[0].webContents.emit("before-input-event", event, { type: "keyDown", alt: false, control: false, shift: false, meta: false, ...input });
    return event.defaultPrevented;
  }, input);
}
async function route(path) {
  await page.evaluate(path => {
    document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-action-blocker], [data-action-decoy]').forEach(el => { if (el.id !== "navigation-menu") el.remove(); });
    window.__requireConfirmation = false;
    window.__transitionDelay = 0;
    window.__temporaryUnavailable = false;
    window.__temporaryDisabled = false;
    window.__surface = "chat";
    window.__pins = { home: true, codex: true, projects: true, schedule: true };
    window.__menuFormat = "explore";
    window.__menuDelay = 0;
    document.getElementById("navigation-menu").hidden = true;
    for (const id of ["home", "codex", "projects", "projects-heading", "schedule"]) {
      const control = document.querySelector(`#${id}`);
      control.hidden = false;
      control.disabled = false;
      control.removeAttribute("aria-disabled");
    }
    document.querySelector("#projects-heading").setAttribute("aria-expanded", "false");
    document.querySelector("#projects-list").hidden = true;
    document.querySelector("#busy-controls").replaceChildren();
    history.pushState(history.state, "", path);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    window.__actionCounts = { home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 };
    window.__actionDocument = true;
  }, path);
}
const counts = () => page.evaluate(() => window.__actionCounts);
async function navigationFinished() {
  await expect(page.locator("#navigation-menu")).toBeHidden();
  await expect.poll(() => page.locator("#navigation-menu").evaluate(el => getComputedStyle(el).filter)).toBe("none");
}
async function addSidebarDecoys() {
  await page.locator("main").evaluate(el => {
    const navigation = document.createElement("nav");
    navigation.innerHTML = '<button role="button" data-app-action-sidebar-section-toggle>Projects</button><button data-sidebar-destination="builtin:automations">Schedule</button><button>New project</button><button>Create scheduled task</button>';
    for (const button of navigation.querySelectorAll("button")) button.onclick = () => { window.__actionCounts.decoy++; };
    el.append(navigation);
    const section = document.createElement("button");
    section.setAttribute("data-app-action-sidebar-section-toggle", "");
    section.setAttribute("data-action-decoy", "");
    section.textContent = "Projects archive";
    section.onclick = () => { window.__actionCounts.decoy++; };
    document.querySelector("#app-shell-sidebar nav").prepend(section);
    const savedItems = document.createElement("div");
    savedItems.setAttribute("data-action-decoy", "");
    savedItems.setAttribute("role", "group");
    savedItems.setAttribute("aria-label", "Saved projects and chats");
    savedItems.innerHTML = '<a href="/c/saved-projects">Projects</a><button type="button">Projects</button><a href="/c/saved-schedule">Schedule</a><button type="button">Schedule</button>';
    for (const control of savedItems.querySelectorAll("a, button")) control.onclick = event => {
      event.preventDefault();
      window.__actionCounts.decoy++;
    };
    document.querySelector("#app-shell-sidebar nav").prepend(savedItems);
  });
}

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
    await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));
  }
});

test("the Projects heading remains a working manual section toggle rather than the navigation target", async () => {
  await page.locator("#projects-heading").click();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#projects-list")).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 1 });
  await page.locator("#projects-heading").click();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#projects-list")).toBeHidden();
  expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 2 });
});

for (const path of ["/", "/settings/account"]) test(`Alt+P invokes only Projects navigation while typing at ${path} without reloading or toggling the heading`, async () => {
  await route(path);
  await addSidebarDecoys();
  const editor = page.locator("main input, main textarea");
  await editor.fill("Keep this unsent fixture draft");
  let documents = 0;
  const request = req => { if (req.resourceType() === "document") documents++; };
  page.on("request", request);
  try {
    await press("P");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ projects: 1, projectsHeading: 0, schedule: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
    await press("P", { repeat: true });
    await page.waitForTimeout(150);
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
    expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, pageKeys: 0, decoy: 0 });
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(documents).toBe(0);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(page.locator("body")).toHaveCSS("font-size", "19px");
    expect(await readExternalOpens(app)).toEqual([]);
  } finally { page.off("request", request); }
});

for (const path of ["/", "/settings/account", "/projects"]) test(`Alt+S invokes only the actual Schedule action while typing at ${path} without a reload`, async () => {
  await route(path);
  await addSidebarDecoys();
  await page.locator("main input, main textarea").fill("The website owns this draft transition");
  const originalUrl = page.url();
  let documents = 0;
  const request = req => { if (req.resourceType() === "document") documents++; };
  page.on("request", request);
  try {
    await press("S");
    await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ schedule: 1, projects: 0, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
    await press("S", { repeat: true });
    await page.waitForTimeout(150);
    expect(await counts()).toMatchObject({ schedule: 1, projectsHeading: 0, pageKeys: 0, decoy: 0 });
    // This site's action changes its surface without changing the route.
    expect(page.url()).toBe(originalUrl);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(documents).toBe(0);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(page.locator("body")).toHaveCSS("font-size", "19px");
    expect(await readExternalOpens(app)).toEqual([]);
  } finally { page.off("request", request); }
});

for (const format of ["explore", "compact"]) for (const [key, name, heading] of [["Q", "home", "Home"], ["X", "codex", "Codex"], ["P", "projects", "Projects"], ["S", "schedule", "Schedules"]]) {
  test(`Alt+${key} activates unpinned ${name} from the ${format} menu without changing pins or toggling Projects`, async () => {
    await route("/c/fixture");
    await page.evaluate(name => window.__setPinned(name, false), name);
    await page.evaluate(format => { window.__menuFormat = format; window.__menuDelay = format === "compact" ? 150 : 0; }, format);
    const pins = await page.evaluate(() => ({ ...window.__pins }));
    await page.locator("textarea").fill("Unsent fixture draft");
    await press(key);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ [name]: 1, projectsHeading: 0, submitted: 0, decoy: 0 });
    expect(await page.evaluate(() => window.__pins)).toEqual(pins);
    await navigationFinished();
    expect(await page.evaluate(() => window.__menuFlashed)).toBe(false);
    if (format === "compact") expect(await page.evaluate(() => window.__menuMaskObserved)).toBe(true);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    await press(key, { repeat: true });
    expect(await counts()).toMatchObject({ [name]: 1, projectsHeading: 0 });
  });
}

for (const [key, id] of [["P", "projects"], ["S", "schedule"]]) {
  for (const state of ["absent", "hidden", "disabled", "aria-disabled", "covered", "dialog"]) test(`Alt+${key} preserves the view and draft when its sidebar control is ${state}, ignoring exact-name sidebar and main-content decoys`, async () => {
    await route("/c/fixture");
    await addSidebarDecoys();
    await page.locator("textarea").fill("Do not discard or submit this draft");
    const originalUrl = page.url();
    const control = await page.locator(`#${id}`).elementHandle();
    try {
      await control.evaluate((el, state) => {
        if (state === "absent") el.remove();
        else if (state === "hidden") el.hidden = true;
        else if (state === "disabled") el.disabled = true;
        else if (state === "aria-disabled") el.setAttribute("aria-disabled", "true");
        else {
          const blocker = document.createElement("div");
          blocker.setAttribute("data-action-blocker", "");
          if (state === "dialog") {
            blocker.setAttribute("role", "alertdialog");
            blocker.innerHTML = "<h2>Unrelated website dialog</h2><button>Continue</button>";
            blocker.querySelector("button").onclick = () => { window.__actionCounts.decoy++; };
          } else {
            const rect = el.getBoundingClientRect();
            Object.assign(blocker.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, zIndex: "20", background: "white" });
          }
          document.body.append(blocker);
        }
      }, state);
      await press(key);
      await page.waitForTimeout(150);
      await navigationFinished();
      expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 0, schedule: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
      await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
      await expect(page.locator("textarea")).toHaveValue("Do not discard or submit this draft");
      await expect(page.getByRole("region", { name: "Projects", exact: true })).toBeHidden();
      await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
      expect(page.url()).toBe(originalUrl);
      expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
      expect(await readExternalOpens(app)).toEqual([]);
    } finally {
      await control.evaluate(el => {
        if (!el.isConnected) {
          if (el.id === "projects") document.querySelector("#new-chat").before(el);
          else document.querySelector("#app-shell-sidebar nav").append(el);
        }
        el.hidden = false;
        el.disabled = false;
        el.removeAttribute("aria-disabled");
        document.querySelectorAll("[data-action-blocker]").forEach(blocker => blocker.remove());
      });
      await control.dispose();
    }
  });
}

for (const expanded of [false, true]) test(`Alt+P is a safe no-op when only the ${expanded ? "expanded" : "collapsed"} Projects heading is present`, async () => {
  await route("/c/fixture");
  if (expanded) {
    await page.locator("#projects-heading").click();
    await page.evaluate(() => { window.__actionCounts.projectsHeading = 0; });
  }
  await page.locator("textarea").fill("Keep this draft when Projects navigation is absent");
  const originalUrl = page.url();
  const control = await page.locator("#projects").elementHandle();
  try {
    await control.evaluate(el => el.remove());
    await press("P");
    await page.waitForTimeout(150);
    await navigationFinished();
    expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 0, home: 0, codex: 0, schedule: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0 });
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", String(expanded));
    if (expanded) await expect(page.locator("#projects-list")).toBeVisible();
    else await expect(page.locator("#projects-list")).toBeHidden();
    await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
    await expect(page.locator("textarea")).toHaveValue("Keep this draft when Projects navigation is absent");
    expect(page.url()).toBe(originalUrl);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  } finally {
    await control.evaluate(el => document.querySelector("#new-chat").before(el));
    await control.dispose();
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
  await navigationFinished();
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
    await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));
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

for (const key of ["Q", "X", "P", "S", "T"]) test(`${key} ignores auto-repeat and additional modifiers`, async () => {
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
  expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, pageKeys: combinations.length });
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

for (const [key, action] of [["P", "projects"], ["S", "schedule"]]) test(`Alt+${key} works while typing and with active hints when Vimium is enabled`, async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.locator("textarea").fill("Unsent fixture draft");
    await press(key);
    if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, newChat: 0, submitted: 0, pageKeys: 0 });
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
    await route("/");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press(key);
    if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, newChat: 0, submitted: 0, pageKeys: 0 });
    await expect(page.locator(overlay)).toHaveCount(0);
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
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
  await expect.poll(() => page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
});

for (const [key, action] of [["P", "projects"], ["S", "schedule"]]) test(`Alt+${key} preserves its website confirmation and cancellation without unrelated actions`, async () => {
  await route("/c/fixture");
  await page.locator("textarea").fill("Do not discard");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("textarea")).toHaveValue("Do not discard");
  await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Projects", exact: true })).toBeHidden();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  expect(await counts()).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, submitted: 0, pageKeys: 0 });
  await page.waitForTimeout(200);
  await page.locator("textarea").focus();
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#projects-list")).toBeHidden();
  expect(await counts()).toMatchObject({ [action]: 2, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, submitted: 0, pageKeys: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  await expect.poll(() => page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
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

test("page shortcuts are neither registered globally nor intercepted on another origin", async () => {
  expect(await app.evaluate(({ globalShortcut }) => ["Alt+Q", "Alt+X", "Alt+P", "Alt+S", "Control+T"].map(key => globalShortcut.isRegistered(key)))).toEqual([false, false, false, false, false]);
  await page.goto(fixture.altUrl);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.focus();
    window.webContents.focus();
  });
  await page.waitForFunction(() => document.hasFocus());
  for (const [index, key] of ["Q", "X", "P", "S", "T"].entries()) {
    const prevented = await app.evaluate(({ BrowserWindow }, key) => new Promise(resolve => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.once("before-input-event", event => resolve(event.defaultPrevented));
      const modifiers = key === "T" ? ["control"] : ["alt"];
      wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    }), key);
    expect(prevented).toBe(false);
    // Native input is asynchronous; acknowledge each renderer key before
    // sending the next chord rather than only observing before-input-event.
    await expect.poll(counts).toMatchObject({ pageKeys: index + 1 });
  }
  await expect.poll(counts).toMatchObject({ home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, pageKeys: 5 });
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
      return [...document.querySelectorAll("[data-specshell-hints] > div")].find(el => Math.abs(parseFloat(el.style.left) - r.left - 4) < 3 && Math.abs(parseFloat(el.style.top) - r.top - 4) < 3)?.getAttribute("data-hint-code");
    });
    expect(code).toHaveLength(2);
    await page.keyboard.type(code);
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
    expect(await counts()).toMatchObject({ back: 1, submitted: 0 });
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

test("all five remapped page actions replace their old keys, remain local and consume repeats", async () => {
  const actions = [
    ["home", "1", "Q", ["alt"], "Home"],
    ["codex", "2", "X", ["alt"], "Codex"],
    ["projects", "3", "P", ["alt"], "Projects"],
    ["schedule", "4", "S", ["alt"], "Schedules"],
    ["temporary", "5", "T", ["control"], "Temporary chat"],
  ];
  const shortcuts = Object.fromEntries(actions.map(([action, key]) => [action, `Control+Alt+${key}`]));
  await restartWithShortcuts(shortcuts);
  expect(await app.evaluate(({ globalShortcut }, keys) => keys.map(key => globalShortcut.isRegistered(key)), Object.values(shortcuts))).toEqual([false, false, false, false, false]);
  let documents = 0;
  page.on("request", request => { if (request.resourceType() === "document") documents++; });
  for (const [action, key, oldKey, oldModifiers, heading] of actions) {
    await route(action === "home" ? "/projects" : "/");
    await page.locator("main input, main textarea").focus();
    expect(await press(oldKey, { modifiers: oldModifiers })).toBe(false);
    await expect.poll(counts).toMatchObject({ pageKeys: 1 });
    expect(await press(key, { modifiers: ["control", "alt", "shift"] })).toBe(false);
    expect(await modeledInput({ key, control: true, alt: true, isComposing: true })).toBe(false);
    expect(await press(key, { modifiers: ["control", "alt"], repeat: true })).toBe(true);
    expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, schedule: 0, temporary: 0 });
    expect(await press(key, { modifiers: ["control", "alt"] })).toBe(true);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(await press(key, { modifiers: ["control", "alt"], repeat: true })).toBe(true);
    await page.waitForTimeout(150);
    expect(await counts()).toEqual({
      home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0,
      temporary: 0, back: 0, pageKeys: 1, submitted: 0, decoy: 0, [action]: 1,
    });
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  }
  expect(documents).toBe(0);
  expect(await readExternalOpens(app)).toEqual([]);
  await page.goto(fixture.altUrl);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.focus(); win.webContents.focus();
  });
  await page.waitForFunction(() => document.hasFocus());
  for (const [, key] of actions) expect(await press(key, { modifiers: ["control", "alt"] })).toBe(false);
  expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, schedule: 0, temporary: 0, submitted: 0 });
  await page.goto(fixture.url);
});

test("a valid Home/Projects swap assigns each former key to its new action", async () => {
  await restartWithShortcuts({ home: "Alt+P", projects: "Alt+Q" });
  expect(profile.readSettings().shortcuts).toMatchObject({ home: "Alt+P", projects: "Alt+Q" });
  await route("/");
  expect(await press("Q")).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, home: 0, projectsHeading: 0 });
  expect(await press("P")).toBe(true);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, home: 1, newChat: 0, pageKeys: 0 });
});

test("an implicit shifted-punctuation page binding consumes native input and repeats", async () => {
  await restartWithShortcuts({ projects: "Alt+!" });
  await route("/");
  expect(await press("1", { modifiers: ["alt", "shift"] })).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await press("1", { modifiers: ["alt", "shift"], repeat: true })).toBe(true);
  await page.waitForTimeout(150);
  expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, pageKeys: 0 });
});

for (const [binding, input] of [
  ["Control+Shift+,", { key: ",", code: "Comma", control: true, shift: true }],
  ["Control+;", { key: ";", code: "Comma", control: true }],
]) test(`modeled layout: exact Projects ${binding} precedes default Settings comma compatibility`, async () => {
  await restartWithShortcuts({ projects: binding });
  await route("/");
  expect(await modeledInput(input)).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, home: 0, pageKeys: 0 });
  await route("/");
  expect(await press(",")).toBe(true);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await route("/");
  expect(await modeledInput({ key: ":", code: "Comma", control: true })).toBe(true);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 0, home: 0, newChat: 0, temporary: 0 });
});

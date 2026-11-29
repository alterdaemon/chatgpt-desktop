const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp, clickMenuItem } = require("../helpers/launch-app");
test.describe.configure({mode:"serial"});
let app,page,profile,fixture;
test.beforeAll(async()=>{
  fixture=await startFixtureServer("history-edges-fixture.html");
  profile=createProfile();app=await launchApp(profile,fixture.url);page=await app.firstWindow();
});
test.afterAll(async()=>{await app?.close();await fixture?.close();profile?.remove();});
test.beforeEach(async()=>{
  await page.goto(fixture.url);
  await page.waitForFunction(()=>window.__chatgptDesktopVimiumNavigation?.isEnabled());
  await page.locator("#chat").focus();
});
const state=()=>page.evaluate(()=>({first:window.__first,pages:window.__pages,top:document.querySelector("#chat").scrollTop,observers:window.__edgeObservers()}));
for(const delay of [120,1600])test(`gg reaches the real first turn across delayed prepend/anchor cycles (${delay}ms pages)`,async()=>{
  await page.evaluate(delay=>{window.__olderDelay=delay;},delay);
  await page.keyboard.press("g");await page.keyboard.press("g");
  await expect.poll(state,{timeout:15000}).toMatchObject({first:0,pages:3,top:0,observers:0});
  const before=await state();
  await page.waitForTimeout(250);
  expect(await state()).toEqual(before);
});
for (const offset of [0, 1, 120]) for (const context of ["focused", "pointer"]) test(`gg reaches the beginning from bottom minus ${offset}px with ${context} context`, async () => {
  await page.locator("#chat").evaluate((el, offset) => { el.scrollTop = el.scrollHeight - el.clientHeight - offset; }, offset);
  if (context === "pointer") {
    await page.locator("#chat").evaluate(el => el.blur());
    await page.mouse.move(500, 150);
  }
  await page.keyboard.press("g"); await page.keyboard.press("g");
  await expect.poll(state).toMatchObject({ first: 0, pages: 3, top: 0, observers: 0 });
});
test("G invokes the native down-arrow to reveal an unloaded tail",async()=>{
  await page.keyboard.press("G");
  expect(await page.evaluate(()=>window.__bottomClicks)).toBe(1);
  await expect(page.locator("[data-testid='conversation-turn-99']")).toBeVisible();
  expect(await page.locator("#chat").evaluate(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-1)).toBe(true);
  expect((await state()).observers).toBe(0);
});
for (const key of ["G", "Shift+g"]) test(`${key} invokes the native action even at the bottom of the mounted fragment`, async () => {
  await page.locator("#chat").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.keyboard.press(key);
  expect(await page.evaluate(() => window.__bottomClicks)).toBe(1);
  await expect(page.locator("[data-testid='conversation-turn-99']")).toBeVisible();
});
for (const key of ["G", "Shift+g"]) test(`${key} overrides a pending lowercase g sequence`, async () => {
  await page.keyboard.press("g");
  await page.keyboard.press(key);
  expect(await page.evaluate(() => window.__bottomClicks)).toBe(1);
  expect((await state()).pages).toBe(0);
});
for (const edge of ["gg", "G"]) for (const context of ["default", "hovered"]) test(`${edge} uses the conversation, not a rich-content scroller with ${context} context`, async () => {
  await page.evaluate(() => {
    const chat = document.querySelector("#chat");
    chat.style.height = "650px";
    const last = document.querySelector("#content").lastElementChild;
    last.style.height = "700px";
    last.innerHTML = '<div id="rich-scroll" style="height:650px;overflow:auto"><div style="height:1200px">Rich content fixture</div></div>';
    chat.scrollTop = chat.scrollHeight;
    chat.blur();
    document.querySelector("#rich-scroll").scrollTop = 200;
  });
  if (context === "hovered") await page.mouse.move(500, 350);
  if (edge === "gg") {
    await page.keyboard.press("g"); await page.keyboard.press("g");
    await expect.poll(state).toMatchObject({ first: 0, pages: 3, top: 0, observers: 0 });
    expect(await page.locator("#rich-scroll").evaluate(el => el.scrollTop)).toBe(200);
  } else {
    await page.keyboard.press("G");
    expect(await page.evaluate(() => window.__bottomClicks)).toBe(1);
    await expect(page.locator("[data-testid='conversation-turn-99']")).toBeVisible();
  }
});
test("a deliberately focused nested scroller keeps its own edge context", async () => {
  await page.evaluate(() => {
    const chat = document.querySelector("#chat");
    chat.style.height = "650px";
    const last = document.querySelector("#content").lastElementChild;
    last.style.height = "700px";
    last.innerHTML = '<div id="rich-scroll" tabindex="0" style="height:650px;overflow:auto"><div style="height:1200px">Rich content fixture</div></div>';
    chat.scrollTop = chat.scrollHeight;
    chat.blur();
  });
  await page.locator("#rich-scroll").focus();
  const before = (await state()).top;
  await page.keyboard.press("G");
  expect(await page.locator("#rich-scroll").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect((await state()).top).toBe(before);
  expect(await page.evaluate(() => window.__bottomClicks)).toBe(0);
  await page.keyboard.press("g"); await page.keyboard.press("g");
  expect(await page.locator("#rich-scroll").evaluate(el => el.scrollTop)).toBe(0);
  expect((await state()).top).toBe(before);
});
for(const cancel of ["Escape","wheel","route","disabled"])test(`gg cancels and disconnects its observers on ${cancel}`,async()=>{
  await page.evaluate(()=>{window.__olderDelay=500;});
  await page.keyboard.press("g");await page.keyboard.press("g");
  await expect.poll(()=>page.evaluate(()=>window.__edgeObservers())).toBeGreaterThan(0);
  if(cancel==="Escape")await page.keyboard.press("Escape");
  if(cancel==="wheel")await page.locator("#chat").dispatchEvent("wheel",{deltaY:100});
  if(cancel==="route")await page.evaluate(()=>history.pushState({},"","/another-thread"));
  if(cancel==="disabled")await clickMenuItem(app,"Vimium-Style Navigation",{checked:false});
  await expect.poll(()=>page.evaluate(()=>window.__edgeObservers())).toBe(0);
  await page.waitForTimeout(650);
  expect((await state()).pages).toBeLessThanOrEqual(1);
  if(cancel==="disabled")await clickMenuItem(app,"Vimium-Style Navigation",{checked:true});
});
test("sidebar gg/G keep their own context and do not fetch conversation history",async()=>{
  await page.locator("#sidebar").focus();
  await page.keyboard.press("G");
  expect(await page.locator("#sidebar").evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("g");await page.keyboard.press("g");
  expect(await page.locator("#sidebar").evaluate(el=>el.scrollTop)).toBe(0);
  expect(await state()).toMatchObject({pages:0,observers:0});
  expect(await page.evaluate(()=>window.__bottomClicks)).toBe(0);
});

test("an unresponsive history load has a hard deadline and releases every observer",async()=>{
  await page.evaluate(()=>{
    window.__olderDelay=500;
    const timer=window.setTimeout.bind(window);
    window.setTimeout=(fn,ms,...args)=>timer(fn,ms===60000?40:ms,...args);
  });
  await page.keyboard.press("g");await page.keyboard.press("g");
  await page.waitForTimeout(100);
  expect((await state()).observers).toBe(0);
});

test("gg also follows prepends on the rich frontend without ordinal turn markers",async()=>{
  await page.evaluate(()=>{
    for(const el of document.querySelectorAll("article")){el.setAttribute("data-chatgpt-search-message-ids",el.getAttribute("data-testid"));el.removeAttribute("data-testid");}
    const observer=new MutationObserver(()=>{
      for(const el of document.querySelectorAll("article[data-testid]")){el.setAttribute("data-chatgpt-search-message-ids",el.getAttribute("data-testid"));el.removeAttribute("data-testid");}
    });
    observer.observe(document.querySelector("#content"),{childList:true});
  });
  await page.keyboard.press("g");await page.keyboard.press("g");
  await expect.poll(state).toMatchObject({first:0,pages:3,top:0});
  await page.keyboard.press("Escape");
  await expect.poll(()=>page.evaluate(()=>window.__edgeObservers())).toBe(0);
});

const spaState = () => page.evaluate(() => window.__spaHistory.state());
const spaHost = revision => page.evaluate(revision => window.__spaHistory.state().hosts[revision], revision);
const activeSpaTranscript = () => page.locator("[data-fixture-conversation]:not([hidden]) [data-app-action-timeline-scroll]");
const spaActivity = ({ revision, pages, bottomClicks, turns, firstTurn, lastTurn }) => ({ revision, pages, bottomClicks, turns, firstTurn, lastTurn });

async function expectSpaEdge(edge, revision) {
  const before = await spaHost(revision);
  if (edge === "gg") {
    await page.keyboard.press("g"); await page.keyboard.press("g");
    await expect.poll(() => spaHost(revision)).toMatchObject({
      visible: true, first: 0, pages: 3, bottomClicks: 0, turns: 22,
      firstTurn: "conversation-turn-0", lastTurn: "conversation-turn-21", top: 0,
    });
    await expect(activeSpaTranscript().locator("[data-testid='conversation-turn-0']")).toBeVisible();
  } else {
    await page.keyboard.press("G");
    await expect.poll(() => spaHost(revision)).toMatchObject({
      visible: true, pages: 0, bottomClicks: before.bottomClicks + 1, turns: 10,
      firstTurn: "conversation-turn-90", lastTurn: "conversation-turn-99", atBottom: true,
    });
    await expect(activeSpaTranscript().locator("[data-testid='conversation-turn-99']")).toBeVisible();
  }
  await expect.poll(() => page.evaluate(() => window.__edgeObservers())).toBe(0);
}

for (const edge of ["gg", "G"]) test(`${edge} follows the visible transcript through repeated SPA chat switches and scroll-host replacement`, async () => {
  await page.evaluate(() => window.__installChatSwitchFixture());
  await activeSpaTranscript().focus();
  await expectSpaEdge(edge, 0);
  const visited = new Set([0]);
  for (const route of [1, 2, 0, 1, 2]) {
    const before = await spaState();
    await page.locator(`[data-fixture-chat-link='${route}']`).click();
    visited.add(route);
    await expect(activeSpaTranscript()).toBeVisible();
    await expect(page.locator("main [data-app-action-timeline-scroll]")).toHaveCount(visited.size);
    expect(await page.locator("main [data-app-action-timeline-scroll]").first().getAttribute("data-fixture-history-host")).toBe("0");
    await expect.poll(spaState).toMatchObject({ sameDocument: true, activeHost: route });
    // Explicit conversation focus isolates retained-DOM selection from sidebar focus.
    await activeSpaTranscript().focus();
    await expectSpaEdge(edge, route);
    const after = await spaState();
    expect(after.hosts.filter(host => host.visible).map(host => host.revision)).toEqual([route]);
    for (const old of before.hosts.filter(host => host.revision !== route)) {
      expect(spaActivity(after.hosts[old.revision])).toEqual(spaActivity(old));
      expect(after.hosts[old.revision]).toMatchObject({ connected: true, visible: false });
    }
    expect(after.sidebarTop).toBe(0);
  }

  const beforeReplacement = await spaState();
  const revision = await page.evaluate(() => window.__spaHistory.replaceActiveHost());
  expect(revision).toBe(beforeReplacement.hosts.length);
  await activeSpaTranscript().focus();
  await expectSpaEdge(edge, revision);
  const afterReplacement = await spaState();
  for (const old of beforeReplacement.hosts) {
    expect(spaActivity(afterReplacement.hosts[old.revision])).toEqual(spaActivity(old));
  }
  expect(afterReplacement.hosts[beforeReplacement.activeHost]).toMatchObject({ connected: false, visible: false });
  expect(afterReplacement).toMatchObject({ sameDocument: true, activeHost: revision, sidebarTop: 0 });
});

test("a SPA route switch releases the old history jump before its in-flight page arrives", async () => {
  await page.evaluate(() => { window.__installChatSwitchFixture(); window.__olderDelay = 500; });
  await activeSpaTranscript().focus();
  await page.keyboard.press("g"); await page.keyboard.press("g");
  await expect.poll(() => spaHost(0)).toMatchObject({ loading: true, pages: 0 });
  expect((await spaState()).observers).toBeGreaterThan(0);

  // Use the fixture router directly so pointer/click cancellation cannot stand
  // in for route cleanup. This changes both history and the rendered transcript.
  await page.evaluate(() => window.__spaHistory.navigate(1));
  await expect.poll(spaState).toMatchObject({ sameDocument: true, activeHost: 1, observers: 0 });
  await expect.poll(() => spaHost(0)).toMatchObject({
    connected: true, visible: false, loading: false, first: 8, pages: 1, bottomClicks: 0,
  });
  expect(await spaHost(1)).toMatchObject({ visible: true, first: 12, pages: 0, bottomClicks: 0, top: 400 });
  const old = await spaHost(0);
  await activeSpaTranscript().focus();
  await expectSpaEdge("G", 1);
  expect(spaActivity(await spaHost(0))).toEqual(spaActivity(old));
});

test("explicit sidebar edge context stays independent after a SPA chat switch", async () => {
  await page.evaluate(() => window.__installChatSwitchFixture());
  await page.locator("[data-fixture-chat-link='1']").click();
  await page.locator("#sidebar").focus();
  await activeSpaTranscript().hover();
  await expect(page.locator("#sidebar")).toBeFocused();
  await expect.poll(spaState).toMatchObject({ sameDocument: true, activeHost: 1, sidebarTop: 0 });
  await page.keyboard.press("G");
  await expect.poll(() => page.locator("#sidebar").evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("g"); await page.keyboard.press("g");
  expect((await spaState()).sidebarTop).toBe(0);
  expect(await spaHost(0)).toMatchObject({ pages: 0, bottomClicks: 0, turns: 10 });
  expect(await spaHost(1)).toMatchObject({ pages: 0, bottomClicks: 0, turns: 10, top: 400 });
  expect((await spaState()).observers).toBe(0);
});

test("a pending g cannot combine across a clicked SPA chat switch", async () => {
  await page.evaluate(() => window.__installChatSwitchFixture());
  await activeSpaTranscript().focus();
  const started = await page.evaluate(() => performance.now());
  await page.keyboard.press("g");
  await page.locator("[data-fixture-chat-link='1']").click();
  await activeSpaTranscript().focus();
  await page.keyboard.press("g");
  // Establish cancellation before the normal 1500ms sequence expiry can mask it.
  expect(await page.evaluate(started => performance.now() - started, started)).toBeLessThan(1500);
  expect(await spaHost(0)).toMatchObject({ pages: 0, bottomClicks: 0, turns: 10 });
  expect(await spaHost(1)).toMatchObject({
    visible: true, first: 12, pages: 0, bottomClicks: 0, turns: 10, top: 400,
    firstTurn: "conversation-turn-12", lastTurn: "conversation-turn-21",
  });
  expect(await spaState()).toMatchObject({ sameDocument: true, activeHost: 1, observers: 0 });
  // The new route's own second g still completes a normal command.
  await page.keyboard.press("g");
  await expect.poll(() => spaHost(1)).toMatchObject({ first: 0, pages: 3, top: 0 });
  await expect(activeSpaTranscript().locator("[data-testid='conversation-turn-0']")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__edgeObservers())).toBe(0);
});

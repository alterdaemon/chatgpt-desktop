const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp } = require("../helpers/launch-app");

let app, page, profile, fixture;
test.beforeAll(async () => {
  fixture = await startFixtureServer("history-edges-fixture.html");
  profile = createProfile();
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); profile?.remove(); });
test.beforeEach(async () => {
  await page.goto(fixture.url);
  await page.waitForFunction(() => window.__chatgptDesktopVimiumNavigation?.isEnabled());
  await page.locator("#chat").focus();
  await page.evaluate(() => {
    const chat = document.querySelector("#chat");
    for (const row of chat.querySelectorAll("article")) {
      row.setAttribute("data-chatgpt-search-message-ids", row.getAttribute("data-testid"));
      row.removeAttribute("data-testid");
    }
    window.__documentLifetime = {};
    window.__scrollCalls = [];
    const original = chat.scrollTo.bind(chat);
    chat.scrollTo = options => {
      window.__scrollCalls.push({ top: options.top, behavior: options.behavior });
      return original(options);
    };
    chat.scrollTop = chat.scrollHeight;
  });
});
test.afterEach(async () => { await page.keyboard.press("Escape"); });

const gg = async () => { await page.keyboard.press("g"); await page.keyboard.press("g"); };
const top = () => page.locator("#chat").evaluate(el => el.scrollTop);
const calls = () => page.evaluate(() => window.__scrollCalls.length);

test("same-URL scroll-restoration state updates do not erase a pending g sequence", async () => {
  await page.keyboard.press("g");
  await page.evaluate(() => history.replaceState({ scrollRestoration: true }, "", location.href));
  await page.keyboard.press("g");
  await expect.poll(() => page.evaluate(() => ({ first: window.__first, pages: window.__pages, top: document.querySelector("#chat").scrollTop })))
    .toEqual({ first: 0, pages: 3, top: 0 });
});

test("a rich-history jump does not fight later reflow or recycled DOM with the same message keys", async () => {
  await page.evaluate(() => { window.__first = 0; }); // Site has no more older pages; rich DOM has no ordinal first-turn marker.
  await gg();
  await expect.poll(top).toBe(0);
  await page.waitForTimeout(100);
  const settledCalls = await calls();
  const sameDocument = await page.evaluateHandle(() => window.__documentLifetime);
  for (let n = 0; n < 3; n++) {
    await page.evaluate(() => {
      const content = document.querySelector("#content");
      content.firstElementChild.replaceWith(content.firstElementChild.cloneNode(true));
      const tail = document.createElement("div");
      tail.style.height = "20px";
      content.append(tail);
      document.querySelector("#chat").scrollTop = 64;
    });
    await page.waitForTimeout(60);
  }
  expect(await calls(), "scroll/layout notifications are not evidence of another older page").toBe(settledCalls);
  expect(await top()).toBe(64);
  expect(await page.evaluate(marker => marker === window.__documentLifetime, sameDocument)).toBe(true);
  await sameDocument.dispose();
});

test("gg releases native bottom-follow before rich layout grows, without adding scroll corrections", async () => {
  await page.evaluate(() => {
    window.__loading = true;
    window.__first = 0;
    window.__followBottom = true;
    window.__upwardIntents = 0;
    const chat = document.querySelector("#chat"), content = document.querySelector("#content");
    chat.addEventListener("wheel", event => {
      if (event.deltaY < 0) { window.__followBottom = false; window.__upwardIntents++; }
    });
    window.__growRichLayout = () => {
      const tail = document.createElement("div"); tail.style.height = "120px"; content.append(tail);
      if (window.__followBottom) chat.scrollTop = chat.scrollHeight;
    };
    // Control: a raw programmatic top jump does not release the site's follow mode.
    chat.scrollTop = 0;
    window.__growRichLayout();
  });
  expect(await page.locator("#chat").evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1)).toBe(true);
  await page.keyboard.press("k"); await page.keyboard.press("j");
  expect(await page.evaluate(() => window.__upwardIntents)).toBe(0);
  await page.locator("#chat").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await gg();
  await expect.poll(top).toBe(0);
  await page.waitForTimeout(100);
  const settledCalls = await calls();
  await page.evaluate(() => window.__growRichLayout());
  await page.waitForTimeout(150);
  expect(await top()).toBe(0);
  expect(await calls(), "same-key reflow must not cause additional alignment writes").toBe(settledCalls);
  expect(await page.evaluate(() => window.__upwardIntents)).toBe(1);
});

test("gg abandons a transcript replaced synchronously by the site's upward-intent handler", async () => {
  await page.evaluate(() => {
    window.__loading = true;
    const chat = document.querySelector("#chat");
    chat.addEventListener("wheel", () => {
      chat.replaceWith(chat.cloneNode(true));
    }, { once: true });
  });
  await gg();
  expect(await page.evaluate(() => window.__edgeObservers())).toBe(0);
  expect(await calls()).toBe(0);
});

test("gg from the exact bottom does not repeatedly restart the site's smooth scrolling", async () => {
  await page.evaluate(() => {
    window.__first = 0;
    document.querySelector("#chat").style.scrollBehavior = "smooth";
  });
  await gg();
  await expect.poll(top).toBe(0);
  expect(await calls(), "one command must not create a scroll-event feedback loop").toBeLessThanOrEqual(3);
  expect(await page.evaluate(() => window.__scrollCalls.every(call => call.behavior === "instant"))).toBe(true);
});

test("verified older pages still align when React recreates rows but preserves their message keys", async () => {
  await page.evaluate(() => {
    const content = document.querySelector("#content");
    new MutationObserver(() => {
      if (!content.querySelector("article[data-testid]")) return;
      for (const row of content.querySelectorAll("article[data-testid]")) {
        row.setAttribute("data-chatgpt-search-message-ids", row.getAttribute("data-testid"));
        row.removeAttribute("data-testid");
      }
      content.replaceChildren(...[...content.children].map(row => row.cloneNode(true)));
    }).observe(content, { childList: true });
  });
  await gg();
  await expect.poll(() => page.evaluate(() => ({ first: window.__first, pages: window.__pages, top: document.querySelector("#chat").scrollTop })))
    .toEqual({ first: 0, pages: 3, top: 0 });
  await page.waitForTimeout(100);
  const settledCalls = await calls();
  await page.locator("#content").evaluate(el => el.firstElementChild.replaceWith(el.firstElementChild.cloneNode(true)));
  await page.waitForTimeout(100);
  expect(await calls()).toBe(settledCalls);
});

test("gg survives an initially empty transcript hydrating after the command", async () => {
  await page.evaluate(() => {
    window.__loading = true;
    document.querySelector("#content").replaceChildren();
  });
  await gg();
  await page.waitForTimeout(60);
  await page.evaluate(() => {
    document.querySelector("#content").append(...Array.from({ length: 10 }, (_, index) => article(12 + index)));
    window.__loading = false;
    document.querySelector("#chat").scrollTop = 400;
  });
  await expect.poll(() => page.evaluate(() => ({ first: window.__first, pages: window.__pages, top: document.querySelector("#chat").scrollTop })))
    .toEqual({ first: 0, pages: 3, top: 0 });
});

test("gg follows delayed prepend anchoring that occurs after the initial frame burst", async () => {
  await page.evaluate(() => {
    window.__loading = true; // Disable the base fixture's synchronous anchoring path.
    window.__delayedFirst = 12;
    window.__delayedPages = 0;
    let loading = false;
    const chat = document.querySelector("#chat"), content = document.querySelector("#content");
    chat.style.overflowAnchor = "none";
    chat.addEventListener("scroll", () => {
      if (chat.scrollTop > 1 || loading || window.__delayedFirst === 0) return;
      loading = true;
      setTimeout(() => {
        const height = chat.scrollHeight;
        const first = Math.max(0, window.__delayedFirst - 4);
        for (let index = window.__delayedFirst - 1; index >= first; index--) content.prepend(article(index));
        window.__delayedFirst = first;
        window.__delayedPages++;
        // Actual site anchoring is not guaranteed to share the mutation's frame.
        setTimeout(() => { chat.scrollTop += chat.scrollHeight - height; loading = false; }, 120);
      }, 60);
    });
  });
  await gg();
  await expect.poll(() => page.evaluate(() => ({ first: window.__delayedFirst, pages: window.__delayedPages, top: document.querySelector("#chat").scrollTop, observers: window.__edgeObservers() })))
    .toEqual({ first: 0, pages: 3, top: 0, observers: 0 });
  await expect(page.locator("[data-testid='conversation-turn-0']")).toBeVisible();
  expect(await calls()).toBeLessThanOrEqual(20);
});

test("coalesced older pages consume one pending anchor and leave no stale correction credits", async () => {
  await page.evaluate(() => {
    window.__loading = true;
    window.__coalescedFirst = 12;
    window.__coalescedPages = 0;
    window.__coalescedAnchored = false;
    const chat = document.querySelector("#chat"), content = document.querySelector("#content");
    chat.style.overflowAnchor = "none";
    let started = false;
    chat.addEventListener("scroll", () => {
      if (chat.scrollTop > 1 || started) return;
      started = true;
      const height = chat.scrollHeight;
      for (let page = 1; page <= 3; page++) setTimeout(() => {
        const first = window.__coalescedFirst - 4;
        for (let index = window.__coalescedFirst - 1; index >= first; index--) content.prepend(article(index));
        window.__coalescedFirst = first;
        window.__coalescedPages++;
        if (page === 3) setTimeout(() => {
          chat.scrollTop += chat.scrollHeight - height;
          window.__coalescedAnchored = true;
        }, 120);
      }, page * 60);
    });
  });
  await gg();
  await expect.poll(() => page.evaluate(() => ({ first: window.__coalescedFirst, pages: window.__coalescedPages,
    anchored: window.__coalescedAnchored, top: document.querySelector("#chat").scrollTop, observers: window.__edgeObservers() })))
    .toEqual({ first: 0, pages: 3, anchored: true, top: 0, observers: 0 });
  const settledCalls = await calls();
  await page.locator("#chat").evaluate(el => { el.scrollTop = 64; });
  await page.waitForTimeout(100);
  expect(await calls()).toBe(settledCalls);
  expect(await top()).toBe(64);
});

test("gg follows separate outstanding anchors for differently sized older pages without stale corrections", async () => {
  await page.evaluate(() => {
    window.__loading = true;
    window.__separateFirst = 12;
    window.__separatePages = 0;
    window.__separateAnchorsApplied = 0;
    window.__separateAnchorDeltas = [];
    const chat = document.querySelector("#chat"), content = document.querySelector("#content");
    const rowHeights = [70, 130, 90];
    chat.style.overflowAnchor = "none";
    let started = false;
    chat.addEventListener("scroll", () => {
      if (chat.scrollTop > 1 || started) return;
      started = true;
      for (let page = 1; page <= 3; page++) setTimeout(() => {
        const height = chat.scrollHeight, first = window.__separateFirst - 4;
        for (let index = window.__separateFirst - 1; index >= first; index--) {
          const row = article(index);
          row.style.height = `${rowHeights[page - 1]}px`;
          content.prepend(row);
        }
        window.__separateFirst = first;
        window.__separatePages++;
        window.__separateAnchorDeltas.push(chat.scrollHeight - height);
        if (page === 3) requestAnimationFrame(() => requestAnimationFrame(() => {
          // Every prepend is already present before the first delayed write;
          // keep the writes apart so each correction can finish independently.
          window.__separateAnchorDeltas.forEach((delta, index) => setTimeout(() => {
            chat.scrollTop += delta;
            window.__separateAnchorsApplied++;
          }, 120 + index * 180));
        }));
      }, page * 60);
    });
  });
  await gg();
  await expect.poll(() => page.evaluate(() => window.__separateAnchorsApplied)).toBe(3);
  await expect.poll(() => page.evaluate(() => ({ first: window.__separateFirst, pages: window.__separatePages,
    anchorsApplied: window.__separateAnchorsApplied, deltas: window.__separateAnchorDeltas,
    top: document.querySelector("#chat").scrollTop, observers: window.__edgeObservers() })))
    .toEqual({ first: 0, pages: 3, anchorsApplied: 3, deltas: [280, 520, 360], top: 0, observers: 0 });
  expect(await calls()).toBeLessThanOrEqual(20);
  const settledCalls = await calls();
  await page.locator("#chat").evaluate(el => { el.scrollTop = 64; });
  await page.waitForTimeout(100);
  expect(await calls()).toBe(settledCalls);
  expect(await top()).toBe(64);
});

test("pending prepend geometry rejects unrelated movement before its actual anchor arrives", async () => {
  await page.evaluate(() => { window.__loading = true; document.querySelector("#chat").style.overflowAnchor = "none"; });
  await gg();
  await expect.poll(top).toBe(0);
  await page.evaluate(() => {
    for (let index = 11; index >= 8; index--) document.querySelector("#content").prepend(article(index));
  });
  await page.waitForTimeout(100);
  const settledCalls = await calls();
  await page.locator("#chat").evaluate(el => { el.scrollTop = 64; });
  await page.waitForTimeout(100);
  expect(await calls()).toBe(settledCalls);
  expect(await top()).toBe(64);
  await page.locator("#chat").evaluate(el => { el.scrollTop += 400; });
  await expect.poll(top).toBe(0);
  await page.waitForTimeout(100); // Let both authorized correction frames finish.
  expect(await top()).toBe(0);
  expect(await calls()).toBeLessThanOrEqual(settledCalls + 2);
  const correctedCalls = await calls();
  await page.locator("#chat").evaluate(el => { el.scrollTop = 64; });
  await page.waitForTimeout(100);
  expect(await calls()).toBe(correctedCalls);
  expect(await top()).toBe(64);
});

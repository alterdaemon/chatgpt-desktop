// Electron main process for the signed-in DOM audit.
//
// Like warm-login-main.js this runs with NO debugger attached. A Playwright/CDP-attached launch is
// served Cloudflare's "Just a moment..." page by chatgpt.com itself, while the same warmed profile
// reaches the signed-in app when a plain Electron process runs the real main.js and inspects the
// window with executeJavaScript. Keys go through webContents.sendInputEvent so the page sees
// trusted input.
//
// The audit records structure only: tag names, roles, selector match counts and geometry. It never
// reads message text, titles, links or account identifiers, and it never sends a prompt. Opening an
// existing conversation is read-only navigation.
//
// Environment:
//   AUDIT_OUT        path of the JSON result (required)
//   AUDIT_CSS        optional stylesheet to apply on top of the app (same effect as a user custom.css)
//   AUDIT_THEMES     comma list of "light" / "dark" (default "light")
//   AUDIT_CONVERSATION  "1" to also audit an existing conversation page
//   XDG_*            the live profile paths, as for the live suite
const fs = require("fs");
const path = require("path");
const { app, nativeTheme } = require("electron");
const { REQUIRED_ANCHORS } = require("./live-anchors");
const { COMPOSER_SELECTOR, inspectLiveReadiness } = require("./live-composer");
const { observeLiveUserAgent } = require("./live-user-agent");

const projectRoot = path.join(__dirname, "..", "..");
const outPath = process.env.AUDIT_OUT;
const cssPath = process.env.AUDIT_CSS;
const themes = (process.env.AUDIT_THEMES || "light").split(",").map((t) => t.trim()).filter(Boolean);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.setName("specShell");
const identity = observeLiveUserAgent(app, process.env.XDG_CONFIG_HOME);

// ---- runs inside the page ---------------------------------------------------------------------
function auditPage(anchors, withCss) {
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 6 && r.height > 6 && cs.visibility !== "hidden" && cs.display !== "none" &&
      r.bottom >= 0 && r.top <= innerHeight && r.right >= 0 && r.left <= innerWidth;
  };
  const isAvatar = (el) => {
    if (el.tagName === "IMG") return true;
    const r = el.getBoundingClientRect();
    return Math.abs(r.width - r.height) <= 2 && r.width <= 64 && !!el.querySelector("img");
  };
  const landmark = (el) => {
    const parts = [];
    for (let c = el.parentElement; c && c !== document.body && parts.length < 3; c = c.parentElement) {
      if (c.id && !/^[_0-9a-f-]{8,}$|^radix|^--native/i.test(c.id)) parts.push("#" + c.id);
      else if (/^(MAIN|NAV|ASIDE|HEADER|FORM|DIALOG)$/.test(c.tagName)) parts.push(c.tagName.toLowerCase());
    }
    return parts.reverse().join(">");
  };

  const out = { dataTheme: document.documentElement.getAttribute("data-theme") };

  out.anchors = {};
  for (const [name, selector] of Object.entries(anchors)) {
    let count = -1;
    try { count = document.querySelectorAll(selector).length; } catch (e) { count = -1; }
    out.anchors[name] = count;
  }

  // Rounded survivors: visible, non-avatar elements that still have a corner radius.
  const groups = new Map();
  let total = 0;
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (!cs.borderTopLeftRadius || cs.borderTopLeftRadius === "0px") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 14 || r.height < 14 || cs.display === "none" || cs.visibility === "hidden") continue;
    if (isAvatar(el)) continue;
    total++;
    const key = el.tagName.toLowerCase() + (el.getAttribute("role") ? "[" + el.getAttribute("role") + "]" : "") +
      " " + cs.borderTopLeftRadius + " in " + (landmark(el) || "body");
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  out.rounded = { total, groups: Array.from(groups.entries()).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => n + "x " + k) };

  // Wide fade and shadow layers (gradient fills, masks, blurred shadows) on elements or their
  // pseudo-elements. Only layers at least 200px wide are considered, which leaves out the small
  // horizontal text-truncation masks and the shadows of small controls.
  const fadeLayers = [];
  const blurredShadow = /\)\s+-?[\d.]+px\s+-?[\d.]+px\s+([1-9][\d.]*)px/;
  const considerLayer = (el, pseudo) => {
    const cs = getComputedStyle(el, pseudo || null);
    if (pseudo && (cs.content === "none" || cs.content === "normal")) return;
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return;
    const r = el.getBoundingClientRect();
    const wide = pseudo ? parseFloat(cs.width) >= 200 : r.width >= 200;
    if (!wide || r.height < 4) return;
    const kinds = [];
    if (/gradient/.test(cs.backgroundImage)) kinds.push("gradient");
    const maskValue = cs.maskImage !== "none" ? cs.maskImage : cs.webkitMaskImage;
    // A short horizontal mask is a text-truncation fade (sidebar titles), not a layer over content.
    const truncationMask = /to (right|left)/.test(maskValue) && r.height <= 40;
    if (maskValue !== "none" && !truncationMask) kinds.push("mask");
    if (blurredShadow.test(cs.boxShadow)) kinds.push("shadow");
    if (cs.backdropFilter !== "none") kinds.push("backdrop-blur");
    if (!kinds.length) return;
    const slot = el.getAttribute("data-app-action-timeline-scroll") !== null ? "[timeline-scroll]" : "";
    fadeLayers.push(el.tagName.toLowerCase() + (pseudo || "") + slot + " " + kinds.join("+") + " in " + (landmark(el) || "body") +
      " [" + Math.round(r.left) + "," + Math.round(r.top) + " " + Math.round(r.width) + "x" + Math.round(r.height) + "]");
  };
  for (const el of document.querySelectorAll("#root *")) {
    considerLayer(el);
    considerLayer(el, "::before");
    considerLayer(el, "::after");
  }
  out.fadeLayers = fadeLayers.slice(0, 20);

  // Interactive elements in the sidebar, for comparison with the hint run.
  const interactive = "a[href],button,summary,[role='button'],[role='link'],[role='menuitem']";
  const sidebar = document.querySelector("#app-shell-sidebar");
  out.sidebarInteractive = sidebar ? Array.from(sidebar.querySelectorAll(interactive)).filter(visible).length : 0;
  out.sidebarList = (() => {
    const el = document.querySelector("#app-shell-sidebar [data-app-action-sidebar-scroll]");
    return el ? { rect: rect(el), scrollable: el.scrollHeight - el.clientHeight > 8 } : null;
  })();
  out.thread = (() => {
    const el = document.querySelector("main [role='main'], main [data-app-action-timeline-scroll]");
    return el ? { rect: rect(el), scrollable: el.scrollHeight - el.clientHeight > 8 } : null;
  })();
  // Surface colors, so a stylesheet palette rule that stopped matching shows up as a wrong color.
  const bg = (selector) => {
    const el = document.querySelector(selector);
    return el ? getComputedStyle(el).backgroundColor : null;
  };
  out.surfaces = {
    sidebar: bg("#app-shell-sidebar"),
    main: bg("main"),
    composer: bg("form[data-chatgpt-composer] > div"),
    // The solid cover the site paints below the composer; it must match the chat surface or it
    // shows as a band. Null when the page has no thread footer (new-chat page).
    footerCover: (() => {
      const footer = document.querySelector("[data-thread-scroll-footer]");
      const wrapper = footer && footer.parentElement;
      if (!wrapper) return null;
      const cover = getComputedStyle(wrapper, "::after");
      return cover.content === "none" || cover.content === "normal" ? null : cover.backgroundColor;
    })(),
  };
  out.withCss = withCss;
  const usageLabels = [...document.querySelectorAll("[data-specshell-usage-percent]")];
  out.sidebarUsage = {
    scope: "structure-only",
    persistenceVerified: false,
    total: usageLabels.length,
    visible: usageLabels.filter(visible).length,
    valid: usageLabels.every(element => /^(?:100|\d{1,2})%$/.test(element.textContent)),
  };
  return out;
}

function auditHints() {
  const overlay = document.querySelector("[data-specshell-hints='true']");
  if (!overlay) return { total: 0, regions: {} };
  const regions = {};
  let total = 0;
  for (const marker of overlay.children) {
    if (marker.style.display === "none") continue;
    total++;
    const x = parseFloat(marker.style.left), y = parseFloat(marker.style.top);
    const el = document.elementsFromPoint(x + 8, y + 8).find((e) => !overlay.contains(e));
    const region = !el ? "none"
      : el.closest("#app-shell-sidebar, aside") ? "sidebar"
      : el.closest("main header") ? "header"
      : el.closest("form") ? "composer"
      : el.closest("main") ? "thread" : "other";
    regions[region] = (regions[region] || 0) + 1;
  }
  const frameOutlines = [...document.querySelectorAll("main, main [data-app-shell-main-content-layout], main [data-app-action-timeline-scroll]")]
    .filter(element => { const style = getComputedStyle(element); return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0; }).length;
  const siblingFrameRings = [...document.querySelectorAll('main [data-app-action-timeline-scroll] ~ [class*="peer-focus-visible/transcript:ring"]')]
    .filter(element => getComputedStyle(element).boxShadow !== "none").length;
  return { total, regions, frameOutlines, siblingFrameRings };
}
// -----------------------------------------------------------------------------------------------

const evaluate = (wc, fn, ...args) =>
  wc.executeJavaScript(`(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`, true);
const run = (wc, source) => wc.executeJavaScript(source, true);

async function press(wc, key, modifiers = []) {
  wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
  wc.sendInputEvent({ type: "char", keyCode: key, modifiers });
  wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  await sleep(450);
}

async function probe(wc) {
  return run(wc, `(${inspectLiveReadiness})(${JSON.stringify(COMPOSER_SELECTOR)})`)
    .catch(() => ({ challenge: false, ready: false, signInRequired: false }));
}

async function waitReady(wc, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let state = { challenge: false, ready: false };
  while (Date.now() < end) {
    await sleep(2000);
    state = await probe(wc);
    if (state.ready) return state;
  }
  return state;
}

function activeTranscript() {
  return [...document.querySelectorAll("main [data-app-action-timeline-scroll]")].find(element => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 6 || rect.height <= 6 || rect.bottom < 0 || rect.right < 0 || rect.top > innerHeight || rect.left > innerWidth) return false;
    if (element.closest("[inert]") || element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true" || getComputedStyle(element).pointerEvents === "none") return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || +style.opacity <= .01 || current.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  });
}

async function switchConversation(wc, index) {
  // Conversation addresses remain inside the renderer and never enter audit output.
  const point = await run(wc, `(() => {
    const state = window.__edgeAuditNavigation;
    const target = state.destinations[${index}];
    const link = [...document.querySelectorAll('#app-shell-sidebar a[href^="/c/"]')].find(element => element.href === target);
    if (!link) return null;
    state.previous = (${activeTranscript})();
    link.scrollIntoView({ block: "nearest" });
    const rect = link.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  if (!point) throw new Error("conversation-navigation-unavailable");
  wc.sendInputEvent({ type: "mouseMove", ...point });
  wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
  wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const changed = await run(wc, `(() => {
      const state = window.__edgeAuditNavigation, current = (${activeTranscript})();
      return Boolean(state && current && current !== state.previous && location.href === state.destinations[${index}]);
    })()`);
    if (changed) { await sleep(500); return; }
    await sleep(100);
  }
  throw new Error("conversation-navigation-not-rendered");
}

async function auditEdges(wc, progress) {
  const window = wc.getOwnerBrowserWindow();
  const bounds = window.getBounds();
  const zoom = wc.getZoomFactor();
  const inspect = () => run(wc, `(() => {
    const target = (${activeTranscript})();
    const button = [...document.querySelectorAll('main button[aria-label="Scroll to bottom"]')].find(element => element.getBoundingClientRect().width > 0);
    let nativeAvailable = Boolean(button);
    for (let el = button; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || +style.opacity <= .01 || el.getAttribute("aria-hidden") === "true") nativeAvailable = false;
    }
    return { hydrated: Boolean(target?.querySelector("[data-message-author-role='user'], [data-conversation-role='user']") &&
        target?.querySelector("[data-message-author-role='assistant'], [data-conversation-role='assistant']")),
      scrollable: Boolean(target && target.scrollHeight - target.clientHeight > 8),
      atTop: Boolean(target && target.scrollTop <= 1),
      atBottom: Boolean(target && Math.abs(target.scrollHeight - target.clientHeight - target.scrollTop) <= 1.5),
      nativeAvailable, clicks: window.__edgeAuditClicks || 0, topCalls: window.__edgeAuditTopCalls || 0 };
  })()`);
  const wait = async predicate => {
    const deadline = Date.now() + 10000;
    let state;
    do { state = await inspect(); progress.state = state; if (predicate(state)) return state; await sleep(100); } while (Date.now() < deadline);
    throw new Error("conversation-edge-check-failed");
  };
  try {
    // The route and empty scroller can mount before the stored turns arrive.
    // Establish real conversation content before deciding whether it needs zoom.
    progress.stage = "conversation-ready";
    await wait(state => state.hydrated);
    // Only short chats need a layout adjustment to exercise real scrolling.
    // Reflowing an already-long chat can trigger the site's own asynchronous
    // scroll restoration while the edge commands are being measured.
    if (!(await inspect()).scrollable) {
      window.setSize(bounds.width, 640);
      wc.setZoomFactor(3);
      await sleep(1000);
    }
    await run(wc, `(() => {
      const target = (${activeTranscript})();
      if (!target) throw new Error("transcript-unavailable");
      document.activeElement?.blur(); window.getSelection()?.removeAllRanges();
      // The preceding native sidebar click leaves the pointer over that list.
      // Give the transcript explicit focus, as the SPA fixture does, so gg/G
      // test conversation edges rather than the correct sidebar-key context.
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) throw new Error("transcript-focus-unavailable");
      target.scrollTo({ top: target.scrollHeight, behavior: "instant" });
      window.__edgeAuditClicks = 0;
      window.__edgeAuditListener = event => { if (event.target.closest('main button[aria-label="Scroll to bottom"]')) window.__edgeAuditClicks++; };
      document.addEventListener("click", window.__edgeAuditListener, true);
    })()`);
    progress.stage = "initial-bottom";
    await wait(state => state.scrollable && state.atBottom);
    progress.stage = "first-top";
    await press(wc, "g"); await press(wc, "g");
    await wait(state => state.atTop && state.nativeAvailable);
    await sleep(100);
    progress.stage = "top-settle";
    const settledCalls = (await inspect()).topCalls;
    await sleep(800);
    const settled = await inspect();
    if (!settled.atTop || settled.topCalls !== settledCalls) { progress.state = settled; throw new Error("conversation-top-feedback"); }
    progress.stage = "native-bottom";
    await press(wc, "G", ["shift"]);
    await wait(state => state.atBottom && state.clicks === 1);
    progress.stage = "second-top";
    await press(wc, "g"); await press(wc, "g");
    await wait(state => state.atTop && state.nativeAvailable);
    progress.stage = "shifted-bottom";
    await press(wc, "g"); await press(wc, "g", ["shift"]);
    await wait(state => state.atBottom && state.clicks === 2);
    return { fromExactBottom: true, nativeClicks: 1, shiftedNativeClicks: 1, topSettled: true, fullHistoryExhaustionVerified: false };
  } finally {
    await press(wc, "Escape").catch(() => {});
    await run(wc, 'document.removeEventListener("click", window.__edgeAuditListener, true); delete window.__edgeAuditListener; document.activeElement?.blur(); window.getSelection()?.removeAllRanges()').catch(() => {});
    wc.setZoomFactor(zoom);
    window.setBounds(bounds);
    await sleep(300);
  }
}

function finish(result, code) {
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  app.exit(code);
}

// Audits the current page for every requested theme, then measures hints and scrolling once.
async function auditRoute(wc, route, css, progress) {
  const anchors = route === "conversation"
    ? { ...REQUIRED_ANCHORS.common, ...REQUIRED_ANCHORS.conversation }
    : { ...REQUIRED_ANCHORS.common, ...REQUIRED_ANCHORS.home };
  const result = { route, themes: {} };

  for (const theme of themes) {
    nativeTheme.themeSource = theme;
    await sleep(2500);
    result.themes[theme] = await evaluate(wc, auditPage, anchors, Boolean(css));
  }

  // Hints, with Escape first so the composer does not hold editable context.
  await press(wc, "Escape");
  if (route === "conversation") {
    // Reproduce the real regression: a mouse click focuses the transcript,
    // then f switches to :focus-visible and activates a separate peer ring.
    const point = await run(wc, `(() => {
      const el = document.querySelector("main [data-app-action-timeline-scroll]");
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { x: Math.round(rect.left + 20), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    if (point) {
      wc.sendInputEvent({ type: "mouseMove", ...point });
      wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
      wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
      await sleep(150);
    }
    result.transcriptFocused = await run(wc, 'document.activeElement?.matches("[data-app-action-timeline-scroll]") === true');
  }
  await press(wc, "f");
  result.hints = await evaluate(wc, auditHints);
  await press(wc, "Escape");

  if (route === "conversation") {
    result.edges = await auditEdges(wc, progress);
  }

  // Scrolling by pointer: hover the sidebar list and press j, then check which region moved.
  const list = result.themes[themes[0]].sidebarList;
  if (list && list.scrollable) {
    const before = await run(wc, `(() => { const l = document.querySelector("#app-shell-sidebar [data-app-action-sidebar-scroll]"); const t = document.querySelector("main [role='main'], main [data-app-action-timeline-scroll]"); return { list: l.scrollTop, thread: t ? t.scrollTop : 0 }; })()`);
    wc.sendInputEvent({ type: "mouseMove", x: list.rect.x + Math.round(list.rect.w / 2), y: list.rect.y + Math.round(list.rect.h / 2) });
    await sleep(300);
    await press(wc, "j");
    await press(wc, "j");
    const after = await run(wc, `(() => { const l = document.querySelector("#app-shell-sidebar [data-app-action-sidebar-scroll]"); const t = document.querySelector("main [role='main'], main [data-app-action-timeline-scroll]"); return { list: l.scrollTop, thread: t ? t.scrollTop : 0 }; })()`);
    result.sidebarScroll = { before, after, sidebarMoved: after.list > before.list, threadMoved: after.thread !== before.thread };
  } else {
    result.sidebarScroll = null;
  }
  return result;
}

app.on("browser-window-created", (_event, win) => {
  const wc = win.webContents;
  (async () => {
    const result = { startedAt: new Date().toISOString(), routes: [], progress: { stage: "readiness" } };
    try {
      await sleep(8000);
      const state = await waitReady(wc, 75000);
      if (!state.ready) {
        result.requiresLogin = state.signInRequired === true;
        result.error = state.challenge ? "site-challenge" : result.requiresLogin ? "sign-in-required" : "signed-in-app-not-ready";
        finish(result, state.challenge ? 3 : 2);
        return;
      }
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(result, 4); return; }
      await sleep(3000);

      let css = "";
      if (cssPath) {
        css = fs.readFileSync(cssPath, "utf8");
        await wc.insertCSS(css);
        await sleep(600);
      }

      result.progress.stage = "home";
      result.routes.push(await auditRoute(wc, "home", css, result.progress));

      if (process.env.AUDIT_CONVERSATION === "1") {
        const available = await run(wc, `(() => {
          const destinations = [...new Set([...document.querySelectorAll('#app-shell-sidebar a[href^="/c/"]')].map(element => element.href))].slice(0, 3);
          window.__edgeAuditNavigation = { destinations, controller: window.__specShellVimiumNavigation, document: {}, visited: new Set() };
          window.__edgeAuditDocument = window.__edgeAuditNavigation.document;
          window.__edgeAuditTopCalls = 0;
          const original = Element.prototype.scrollTo;
          Element.prototype.scrollTo = function(...args) {
            if (this.matches("[data-app-action-timeline-scroll]") && args[0]?.top === 0) window.__edgeAuditTopCalls++;
            return original.apply(this, args);
          };
          return destinations.length;
        })()`);
        if (available < 3) throw new Error("conversation-navigation-precondition");
        result.chatSwitches = [];
        for (const index of [0, 1, 2, 0]) {
          result.progress.stage = "navigation";
          result.progress.switchOrdinal = result.chatSwitches.length + 1;
          await switchConversation(wc, index);
          const identity = await run(wc, `(() => {
            const state = window.__edgeAuditNavigation;
            state.visited.add(location.href);
            return { sameDocument: window.__edgeAuditDocument === state.document,
              sameController: state.controller === window.__specShellVimiumNavigation, visited: state.visited.size };
          })()`);
          if (result.chatSwitches.length === 0) {
            const route = await auditRoute(wc, "conversation", css, result.progress);
            result.routes.push(route);
            result.chatSwitches.push({ ...identity, ...route.edges });
          } else {
            await press(wc, "Escape");
            result.chatSwitches.push({ ...identity, ...await auditEdges(wc, result.progress) });
          }
        }
        await run(wc, "delete window.__edgeAuditNavigation; delete window.__edgeAuditDocument");
      }
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(result, 4); return; }
      finish(result, 0);
    } catch (error) {
      // Navigation errors can embed private conversation URLs. Never persist them.
      result.error = "audit-operation-failed";
      const categories = ["conversation-navigation-precondition", "conversation-navigation-unavailable", "conversation-navigation-not-rendered", "conversation-edge-check-failed", "conversation-top-feedback", "transcript-unavailable", "transcript-focus-unavailable"];
      result.failureCategory = categories.includes(error.message) ? error.message : "unexpected-operation";
      finish(result, 1);
    }
  })();
});

require(path.join(projectRoot, "main.js"));

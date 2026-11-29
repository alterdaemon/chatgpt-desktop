const fs = require("fs");
const http = require("http");
const path = require("path");
const { test, expect } = require("@playwright/test");
const { prepareStage } = require("../../diagnostics/rendering/build");
const { createProfile, launchApp, projectRoot } = require("../helpers/launch-app");

for (const userAgentMode of ["browser", "native"]) for (const args of [
  [],
  ["--diagnose-browser-agent"],
  ["--diagnose-rendering"],
  ["--diagnose-rendering", "--diagnose-browser-agent"],
]) test(`diagnostic identity ignores saved mode=${userAgentMode}; flags=${args.join(" ") || "none"}; observation stays private and read-only`, async () => {
  const diagnosing = args.includes("--diagnose-rendering");
  const browserAgent = diagnosing && args.includes("--diagnose-browser-agent");
  const initialRequests = [];
  const html = fs.readFileSync(path.join(__dirname, "../fixtures/chat-fixture.html"), "utf8")
    .replace("<head>", "<head><script>window.initialAgent = navigator.userAgent;</script>");
  const server = http.createServer((request, response) => {
    initialRequests.push({ path: request.url, agent: request.headers["user-agent"] });
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const profile = createProfile({ settings: JSON.stringify({ userAgentMode }) });
  const stage = path.join(profile.root, "diagnostic-source");
  let app;
  try {
    prepareStage(projectRoot, stage, "renderdiag.99");
    app = await launchApp(profile, url, { appRoot: stage, args });
    const page = await app.firstWindow();
    await page.waitForURL(url);
    await page.waitForFunction(() => typeof window.initialAgent === "string");
    const agent = await page.evaluate(() => window.initialAgent);
    const runtime = await app.evaluate(({ app, BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      return {
        chrome: process.versions.chrome,
        electron: process.versions.electron,
        fallback: app.userAgentFallback,
        contents: contents.getUserAgent(),
        session: contents.session.getUserAgent(),
        preferences: contents.getLastWebPreferences(),
      };
    });
    expect(agent).toContain(`Chrome/${runtime.chrome}`);
    if (browserAgent) expect(agent).not.toMatch(/(?:Electron|specshell)\//i);
    else expect(agent).toContain(`Electron/${runtime.electron}`);
    expect(runtime.fallback).toBe(agent);
    expect(runtime.contents).toBe(agent);
    expect(runtime.session).toBe(agent);
    expect(await page.evaluate(() => navigator.userAgent)).toBe(agent);
    expect(initialRequests[0]).toEqual({ path: "/", agent });
    expect(runtime.preferences.sandbox).toBe(true);
    expect(runtime.preferences.contextIsolation).toBe(true);
    expect(runtime.preferences.nodeIntegration).toBe(false);
    if (!diagnosing) {
      expect(await page.evaluate(() => Boolean(window.__specShellRenderDiagnostics))).toBe(false);
      return;
    }
    await page.waitForFunction(() => Boolean(window.__specShellRenderDiagnostics));
    const secret = "PRIVATE_VALUE_MUST_NOT_BE_RECORDED";
    const requests = [];
    let affected = false;
    await page.route("https://chatgpt.com/backend-api/**", route => {
      const legacy = route.request().url().includes("/conversation/");
      requests.push({ legacy, method: route.request().method() });
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ messages: [{ id: secret, author: { role: "assistant" },
          content: { content_type: "text", parts: [affected ? "Current selection unavailable" : secret] },
          metadata: affected && !legacy ? {} : { model_dil_v2: { code: secret, fallbackMarkdown: secret, fallbackMarkdownVersion: 1 } },
        }] }) });
    });
    for (const endpoint of ["conversation", "conversations"]) {
      await page.evaluate(async endpoint => {
        window.__specShellRenderDiagnostics.queue.length = 0;
        await fetch(`https://chatgpt.com/backend-api/${endpoint}/00000000-0000-0000-0000-000000000000`).then(r => r.json());
      }, endpoint);
      await page.waitForFunction(() => window.__specShellRenderDiagnostics.queue.some(row => row.event === "response-shape"));
      const rows = await page.evaluate(() => window.__specShellRenderDiagnostics.queue);
      expect(rows.find(row => row.event === "response-shape").messages[0].richCode).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(secret);
    }
    affected = true;
    requests.length = 0;
    await page.evaluate(async () => {
      window.__specShellRenderDiagnostics.queue.length = 0;
      await fetch("https://chatgpt.com/backend-api/conversations/00000000-0000-0000-0000-000000000000").then(r => r.json());
    });
    await page.waitForFunction(() => window.__specShellRenderDiagnostics.queue.some(row => row.transport === "legacy-comparison"));
    const rows = await page.evaluate(() => window.__specShellRenderDiagnostics.queue);
    expect(rows.find(row => row.transport === "fetch").messages[0].richCode).toBe(false);
    expect(rows.find(row => row.transport === "legacy-comparison").messages[0].richCode).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(requests).toEqual([{ legacy: false, method: "GET" }, { legacy: true, method: "GET" }]);
    requests.length = 0;
    await page.evaluate(async () => {
      window.__specShellRenderDiagnostics.queue.length = 0;
      for (const digit of ["1", "2"]) {
        await fetch(`https://chatgpt.com/backend-api/conversations/00000000-0000-0000-0000-00000000000${digit}`).then(r => r.json());
      }
    });
    await page.waitForFunction(() => {
      const rows = window.__specShellRenderDiagnostics.queue;
      return rows.filter(row => row.transport === "fetch").length === 2 && rows.filter(row => row.transport === "legacy-comparison").length === 1;
    });
    // One comparison above plus one here: never more than two per document.
    expect(requests.filter(request => request.legacy)).toHaveLength(1);
    affected = false;
    await page.evaluate(() => new Promise(resolve => {
      window.__specShellRenderDiagnostics.queue.length = 0;
      const request = new XMLHttpRequest();
      request.open("GET", "https://chatgpt.com/backend-api/conversations/00000000-0000-0000-0000-000000000000/messages");
      request.onload = resolve;
      request.send();
    }));
    await page.waitForFunction(() => window.__specShellRenderDiagnostics.queue.some(row => row.transport === "xhr"));
    expect(JSON.stringify(await page.evaluate(() => window.__specShellRenderDiagnostics.queue))).not.toContain(secret);
    await page.evaluate(async () => {
      window.__specShellRenderDiagnostics.queue.length = 0;
      await fetch("https://chatgpt.com/backend-api/conversations/00000000-0000-0000-0000-000000000000", { method: "POST" });
      await fetch("https://chatgpt.com/backend-api/me").then(r => r.json());
    });
    expect(await page.evaluate(() => window.__specShellRenderDiagnostics.queue.some(row => row.event === "response-shape"))).toBe(false);
  } finally {
    await app?.close();
    await new Promise(resolve => server.close(resolve));
    profile.remove();
  }
});

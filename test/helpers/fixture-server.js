const fs = require("fs");
const http = require("http");
const path = require("path");

function startFixtureServer(fixtureName = "chat-fixture.html") {
  const fixturePath = path.join(__dirname, "..", "fixtures", fixtureName);
  const fixture = fs.readFileSync(fixturePath);
  let cacheRequests = 0;
  const initialPageAgents = [];
  const server = http.createServer((request, response) => {
    if (request.url.startsWith("/__specshell-cache")) {
      cacheRequests++;
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "public, max-age=3600",
      });
      response.end(JSON.stringify({
        request: cacheRequests,
        cookie: request.headers.cookie || "",
        agent: request.headers["user-agent"],
      }));
      return;
    }

    if (request.url === "/__specshell-failed-load") {
      request.socket.destroy();
      return;
    }

    // Any path serves the fixture so in-page route changes stay on the origin,
    // but the query/hash still distinguishes routes for the script registry.
    if (request.url.startsWith("/missing")) {
      response.writeHead(404);
      response.end();
      return;
    }

    if (request.url.startsWith("/redirect-out")) {
      response.writeHead(302, { location: "https://untrusted.example.test/redirected" });
      response.end();
      return;
    }

    if (request.url === "/") initialPageAgents.push(request.headers["user-agent"]);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(fixture);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/`,
        // Same server under a different origin, used as a second trusted host.
        altUrl: `http://localhost:${port}/`,
        cacheUrl: `http://127.0.0.1:${port}/__specshell-cache`,
        get cacheRequests() { return cacheRequests; },
        get initialPageAgents() { return [...initialPageAgents]; },
        close: () => new Promise((closeResolve) => server.close(closeResolve)),
      });
    });
  });
}

module.exports = { startFixtureServer };

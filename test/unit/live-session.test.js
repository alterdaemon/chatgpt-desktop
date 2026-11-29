const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parseSessionCookies } = require("../helpers/live-session");
const { loadCredentials } = require("../helpers/warm-live-profile");

test("loads local credentials from workspace internal/.env and preserves environment overrides", (t) => {
  const names = ["CHATGPT_TEST_EMAIL", "CHATGPT_TEST_PASSWORD"];
  const previous = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name];
    else process.env[name] = previous[index];
  }));
  names.forEach((name) => delete process.env[name]);

  const read = t.mock.method(fs, "readFileSync", (filename, encoding) => {
    assert.equal(filename, path.resolve(__dirname, "..", "..", "..", "internal", ".env"));
    assert.equal(encoding, "utf8");
    return "# fixture\nuser= fixture@example.test \npassword= fixture=value= \n";
  });
  assert.deepEqual(loadCredentials(), { email: "fixture@example.test", password: "fixture=value=" });

  process.env.CHATGPT_TEST_EMAIL = "override@example.test";
  assert.deepEqual(loadCredentials(), { email: "override@example.test", password: "fixture=value=" });
  process.env.CHATGPT_TEST_PASSWORD = "override=value";
  assert.deepEqual(loadCredentials(), { email: "override@example.test", password: "override=value" });
  assert.equal(read.mock.callCount(), 2);
});

const cookie = {
  name: "__Secure-next-auth.session-token",
  value: "fixture-session-token",
  domain: ".chatgpt.com",
  expirationDate: Date.now() / 1000 + 3600,
};

test("leaves session bootstrap optional", () => {
  assert.deepEqual(parseSessionCookies(undefined), []);
  assert.deepEqual(parseSessionCookies(""), []);
});

test("normalizes first-party session cookies and ignores unrelated properties", () => {
  const [parsed] = parseSessionCookies(JSON.stringify([{ ...cookie, url: "http://untrusted.example", path: "/other", secure: false }]));
  assert.equal(parsed.url, "https://chatgpt.com/");
  assert.equal(parsed.path, "/");
  assert.equal(parsed.secure, true);
  assert.equal(parsed.httpOnly, true);
  assert.equal(parsed.value, cookie.value);
});

test("accepts host-only and chunked authentication cookies", () => {
  const parsed = parseSessionCookies(JSON.stringify([
    { ...cookie, name: "next-auth.session-token.0", domain: "chatgpt.com" },
    { ...cookie, name: "__Secure-authjs.session-token.1" },
  ]));
  assert.equal(parsed.length, 2);
});

test("preserves the first-party device context without importing challenge or analytics cookies", () => {
  const parsed = parseSessionCookies(JSON.stringify([
    cookie,
    { ...cookie, name: "oai-did", httpOnly: false },
    { ...cookie, name: "oai-sc", httpOnly: true },
  ]));
  assert.equal(parsed[1].httpOnly, false);
  assert.equal(parsed[2].httpOnly, true);
  for (const name of ["cf_clearance", "__cf_bm", "_dd_s"]) {
    assert.throws(() => parseSessionCookies(JSON.stringify([cookie, { ...cookie, name }])));
  }
  assert.throws(() => parseSessionCookies(JSON.stringify([{ ...cookie, name: "oai-did" }])));
});

test("rejects malformed session bootstrap without including its contents in errors", () => {
  for (const source of ["fixture-private-value", "{}", "[]", "[null]"]) {
    assert.throws(() => parseSessionCookies(source), (error) => !error.message.includes("fixture-private-value"));
  }
});

test("rejects unrelated, expired, or invalid cookies without leaking their values", () => {
  for (const invalid of [
    { ...cookie, domain: "chatgpt.com.untrusted.example" },
    { ...cookie, domain: "auth.openai.com" },
    { ...cookie, name: "unrelated-cookie" },
    { ...cookie, value: "" },
    { ...cookie, expirationDate: 1 },
    { ...cookie, expirationDate: "tomorrow" },
  ]) {
    assert.throws(() => parseSessionCookies(JSON.stringify([invalid])), (error) => !error.message.includes(cookie.value));
  }
});

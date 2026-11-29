const assert = require("assert/strict");
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");
const sha256 = text => createHash("sha256").update(text).digest("hex");

test("source license retains complete Apache terms and the original MIT notice", () => {
  // Official apache.org text and cd9ba51:LICENSE, verified independently.
  assert.equal(sha256(read("LICENSE")), "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30");
  const notice = read("NOTICE");
  const original = notice.slice(notice.indexOf("MIT License\n"));
  assert.equal(sha256(original), "c0fc6edebc9e912c3f0286b01e4cc88de93dea320d5d3fba1be48ee5296414c8");
  assert.match(notice, /Copyright \(c\) 2026 alter\.daemon/);
  assert.match(notice, /source contributions from v1\.3\.1 onward are licensed under\s+the Apache License, Version 2\.0/);
  assert.match(notice, /Original v1\.0\.0 wrapper by Stephan Coertzen/);
});

test("README omits removed credits and keeps the requested license section order", () => {
  const readme = read("README.md");
  assert.doesNotMatch(readme, /\bMIT\b/);
  assert.doesNotMatch(readme, /^#{1,6} (?:Developer|Origins|Inspired by)\s*$/m);
  assert.ok(!readme.includes("Stephan Coertzen"));
  assert.ok(!readme.includes(require("../../package.json").author.email));
  assert.match(readme, /Application icons: Copyright \(c\) 2026 alter\.daemon\. All rights reserved\./);
  assert.ok(!readme.includes("(build/icons/LICENSE)"));
  assert.match(readme, /^## License\n\n\[Apache License 2\.0\]\(LICENSE\) — Copyright \(c\) 2026 alter\.daemon/m);
  assert.match(readme, /Copyright \(c\) 2026 alter\.daemon\n\nThird-party components retain their own licenses\.\n\nApplication icons:/);
  assert.ok(readme.trimEnd().endsWith("Application icons: Copyright (c) 2026 alter.daemon. All rights reserved."));
  for (const name of ["LICENSE", "NOTICE", "build/icons/LICENSE"]) assert.ok(fs.existsSync(path.join(root, name)));
});

test("project metadata uses Apache without changing metadata or icon rights", () => {
  const pkg = require("../../package.json");
  const lock = require("../../package-lock.json");
  assert.equal(pkg.license, "Apache-2.0");
  assert.equal(lock.packages[""].license, pkg.license);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  const metainfo = read("packaging/flatpak/release/io.github.alterdaemon.chatgpt-desktop.metainfo.xml");
  assert.match(metainfo, /<project_license>Apache-2\.0<\/project_license>/);
  assert.match(metainfo, /<metadata_license>MIT<\/metadata_license>/);
  assert.ok(metainfo.includes(`<release version="${pkg.version}"`));
  const icons = read("build/icons/LICENSE");
  assert.match(icons, /Copyright \(c\) 2026 alter\.daemon\. All rights reserved\./);
  assert.match(icons, /not covered by the Apache License 2\.0/);
  assert.match(icons, /redistributed unmodified only as part of this\s+application's packages; any other use requires written permission/);
});

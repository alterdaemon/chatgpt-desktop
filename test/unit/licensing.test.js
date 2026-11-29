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
  assert.match(notice, /^Copyright \(c\) 2026 alter\.daemon \(specArchitect\)\nhttps:\/\/github\.com\/alterdaemon$/m);
  assert.equal(notice.slice(0, notice.indexOf("Original v1.0.0 wrapper")), `specShell
Copyright (c) 2026 alter.daemon (specArchitect)
https://github.com/alterdaemon

Source contributions by alter.daemon from v1.3.1 onward are licensed
under the Apache License, Version 2.0.

Legal documents:
- Source license: https://github.com/specArchitect/specShell/blob/main/LICENSE
- Branding and artwork: https://github.com/specArchitect/specShell/blob/main/BRANDING.md

Third-party components retain their respective licenses.

`);
  assert.match(notice, /Original v1\.0\.0 wrapper by Stephan Coertzen/);
});

test("README omits removed credits and keeps the requested license section order", () => {
  const readme = read("README.md");
  assert.doesNotMatch(readme, /\bMIT\b/);
  assert.doesNotMatch(readme, /^#{1,6} (?:Developer|Origins|Inspired by)\s*$/m);
  assert.ok(!readme.includes("Stephan Coertzen"));
  assert.ok(!readme.includes(require("../../package.json").author.email));
  assert.ok(!readme.includes("(build/icons/LICENSE)"));
  assert.match(readme, /^\*Developed by specArchitect\*$/m);
  const author = "[alter.daemon (specArchitect)](https://github.com/alterdaemon)";
  assert.ok(read("CHANGELOG.md").includes(author));
  const license = `[Apache License 2.0](LICENSE) — Copyright (c) 2026 ${author}`;
  const branding = "For use of the specShell name, logo and application icons, see [Branding and artwork](BRANDING.md).";
  assert.ok(readme.trimEnd().endsWith(`## License\n\n${license}\n\nThird-party components retain their own licenses.\n\n${branding}`));
  for (const name of ["LICENSE", "NOTICE", "BRANDING.md"]) assert.ok(fs.existsSync(path.join(root, name)));
});

test("project metadata retains Apache source licensing", () => {
  const pkg = require("../../package.json");
  const lock = require("../../package-lock.json");
  assert.equal(pkg.license, "Apache-2.0");
  assert.equal(lock.packages[""].license, pkg.license);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  const metainfo = read("packaging/flatpak/release/io.github.specarchitect.specshell.metainfo.xml");
  assert.match(metainfo, /<project_license>Apache-2\.0<\/project_license>/);
  assert.match(metainfo, /<metadata_license>MIT<\/metadata_license>/);
  assert.ok(metainfo.includes(`<release version="${pkg.version}"`));
});

test("one combined branding and artwork document is included in packages", () => {
  assert.equal(read("BRANDING.md"), `# Branding and artwork

specShell is developed by specArchitect.

Original specShell logo and application icons:
Copyright (c) 2026 alter.daemon (specArchitect).
All rights reserved.

You may keep the original name, logo and icons when sharing
unmodified releases or making packaging-only changes.

For other modified versions, use your own branding unless
you have permission.

The original artwork is not covered by the Apache License 2.0.
Other uses require written permission.

You may refer to specShell truthfully.

Third-party names, logos and content belong to their
respective owners.

This document does not limit rights under the Apache
License 2.0 or applicable law.
`);
  const pkg = require("../../package.json");
  for (const name of ["LICENSE", "NOTICE", "BRANDING.md"]) assert.ok(pkg.build.files.includes(name));
  for (const name of ["TRADEMARKS.md", "build/icons/LICENSE"]) {
    assert.equal(fs.existsSync(path.join(root, name)), false);
    assert.ok(!pkg.build.files.includes(name));
  }
  const flathub = read("packaging/flatpak/flathub/io.github.specarchitect.specshell.yml");
  for (const name of ["NOTICE", "BRANDING.md"]) assert.ok(flathub.includes(`if [ -f main/${name} ]; then install -Dm644 main/${name}`));
});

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
  assert.match(notice, /source contributions from v1\.3\.1 onward are licensed under\s+the Apache License, Version 2\.0/);
  assert.match(notice, /^https:\/\/github\.com\/specArchitect\/specShell\/blob\/main\/LICENSE$/m);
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
  const branding = "The specShell name, logo, application icons follow the [Trademark Policy](TRADEMARKS.md).";
  assert.ok(readme.trimEnd().endsWith(`## License\n\n${license}\n\nThird-party components retain their own licenses.\n\n${branding}`));
  for (const name of ["LICENSE", "NOTICE", "TRADEMARKS.md", "build/icons/LICENSE"]) assert.ok(fs.existsSync(path.join(root, name)));
});

test("project metadata retains Apache source rights and separate artwork terms", () => {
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
  const icons = read("build/icons/LICENSE");
  assert.match(icons, /Copyright \(c\) 2026 alter\.daemon \(specArchitect\) — All rights reserved\.\nhttps:\/\/github\.com\/alterdaemon/);
  assert.match(icons, /not covered by the Apache License 2\.0/);
  assert.match(icons, /redistributed unmodified only as part of this\s+application's packages; any other use requires written permission/);
});

test("the exact trademark policy is supplied separately from source and artwork licenses", () => {
  assert.equal(read("TRADEMARKS.md"), `# Trademark Policy

The specShell name and logo identify software developed by specArchitect.

Original specShell logo and application icons: Copyright (c) 2026 alter.daemon (specArchitect).

Redistribution of unmodified releases and packaging-only adaptations is permitted with the original branding.

This branding permission does not extend to other modified versions unless otherwise authorized.

Truthful references to specShell are permitted.

Third-party names, logos and content remain the property of their respective rights holders.

This policy does not restrict rights granted under the Apache License 2.0 or applicable law.
`);
  const pkg = require("../../package.json");
  for (const name of ["LICENSE", "NOTICE", "TRADEMARKS.md", "build/icons/LICENSE"]) assert.ok(pkg.build.files.includes(name));
  const notice = read("NOTICE");
  assert.match(notice, /^The specShell name and logo follow the Trademark Policy:\nhttps:\/\/github\.com\/specArchitect\/specShell\/blob\/main\/TRADEMARKS\.md$/m);
  assert.match(notice, /^Original icons and graphics are\nCopyright \(c\) 2026 alter\.daemon \(specArchitect\) — All rights reserved\.$/m);
  assert.match(notice, /^Artwork redistribution terms:\nhttps:\/\/github\.com\/specArchitect\/specShell\/blob\/main\/build\/icons\/LICENSE$/m);
  assert.match(read("build/icons/LICENSE"), /^The specShell name and logo follow the Trademark Policy:\nhttps:\/\/github\.com\/specArchitect\/specShell\/blob\/main\/TRADEMARKS\.md$/m);
  const flathub = read("packaging/flatpak/flathub/io.github.specarchitect.specshell.yml");
  for (const name of ["NOTICE", "TRADEMARKS.md"]) assert.ok(flathub.includes(`if [ -f main/${name} ]; then install -Dm644 main/${name}`));
});

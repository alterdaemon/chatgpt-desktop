const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { changelogEntry, previousRelease, metadata } = require("../../scripts/release-metadata.cjs");

const root = path.resolve(__dirname, "../..");
const pkg = { name: "specshell", version: "8.4.2", build: { linux: { artifactName: "${name}_${version}_${arch}.${ext}" } } };
const commit = "a".repeat(40);
const changelog = "# Changelog\n\n## [8.4.2] - 2024-06-07\n\n### Fixed\n\n- A useful correction.\n\n## [8.4.1] - 2024-06-01\n\n### Added\n\n- Earlier work.\n";
const preceding = { id: 1, tag_name: "v8.4.1", published_at: "2024-06-01T10:00:00Z", draft: false, prerelease: false };
const names = ["specshell_8.4.2_x86_64.AppImage", "specshell_8.4.2_amd64.deb", "specshell_8.4.2_x86_64.flatpak"];
const inputs = () => ({ pkg, lock: { version: pkg.version, packages: { "": { version: pkg.version } } }, changelog,
  metainfo: '<releases><release date="2024-06-07" version="8.4.2"/></releases>',
  repository: "example/project", commit, previousTag: "v8.4.1",
  assets: names.map(name => ({ name, size: 12, digest: "sha256:" + "b".repeat(64) })) });

test("release notes retain the complete current entry and published-tag comparison without delivery literals", () => {
  const result = metadata(inputs());
  assert.equal(result.notes, "## [8.4.2] - 2024-06-07\n\n### Fixed\n\n- A useful correction.\n\n**Changelog**: https://github.com/example/project/blob/v8.4.2/CHANGELOG.md\n\n**Full Changelog**: https://github.com/example/project/compare/v8.4.1...v8.4.2\n");
  assert.equal(result.date, "2024-06-07");
  assert.equal(result.commit, commit);
  assert.deepEqual(result.assets.slice(3).map(asset => asset.name), names.map(name => name + ".sha256"));
  assert.equal(previousRelease([preceding, { ...preceding, tag_name: "v8.4.2", published_at: "2024-06-07" },
    { ...preceding, tag_name: "v9.0.0", draft: true, published_at: "2024-07-01" }], "v8.4.2"), "v8.4.1");
});

test("metadata rejects inconsistent sources, missing packages and malformed release entries", () => {
  for (const change of [
    { lock: { version: "1.0.0", packages: { "": { version: pkg.version } } } },
    { metainfo: '<release version="8.4.2" date="2024-06-08"/>' },
    { metainfo: '<release version="8.4.1" date="2024-06-07"/>' },
    { assets: inputs().assets.slice(1) }, { commit: "not-a-commit" }, { previousTag: "v8.4.2" },
  ]) assert.throws(() => metadata({ ...inputs(), ...change }));
  assert.throws(() => changelogEntry(changelog, "1.0.0"));
  assert.throws(() => changelogEntry(changelog + changelog, pkg.version));
  assert.throws(() => changelogEntry(changelog.replace("2024-06-07", "2024-02-31"), pkg.version));
  assert.throws(() => previousRelease([], "v8.4.2"));
});

// Execute the publication code actually embedded in the workflow. Only gh is
// replaced: the real source/asset/notes checks and publication ordering run.
const workflow = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
const publisher = workflow.match(/          python3 - <<'PY'\n([\s\S]*?)^          PY$/m)?.[1]
  .split("\n").map(line => line.replace(/^          /, "")).join("\n");
assert(publisher, "Publication code was not found in the release workflow");
const downloadDirectory = "release";

function publish({ editManifest, editState, editFiles, existing = false, create = false, customArtifactName = false } = {}) {
  const internal = path.resolve(root, "../internal");
  fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "publish-test-"));
  try {
    fs.mkdirSync(path.join(work, downloadDirectory));
    fs.mkdirSync(path.join(work, "bin"));
    const data = inputs();
    if (customArtifactName) {
      data.pkg = structuredClone(pkg);
      data.pkg.build.deb = { artifactName: "${name}-${version}.${ext}" };
      data.assets = data.assets.map(asset => asset.name.endsWith(".deb") ? { ...asset, name: "specshell-8.4.2.deb" } : asset);
    }
    data.assets = data.assets.map(({ name }) => {
      const bytes = Buffer.from(`package fixture: ${name}`);
      fs.writeFileSync(path.join(work, downloadDirectory, name), bytes);
      return { name, size: bytes.length, digest: "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex") };
    });
    const manifest = metadata(data);
    for (const asset of data.assets) fs.writeFileSync(path.join(work, downloadDirectory, asset.name + ".sha256"), `${asset.digest.slice(7)}  ${asset.name}\n`);
    fs.mkdirSync(path.join(work, "uploads"));
    for (const asset of data.assets) fs.copyFileSync(path.join(work, downloadDirectory, asset.name + ".sha256"), path.join(work, "uploads", asset.name + ".sha256"));
    const current = { id: 2, tag_name: manifest.tag, published_at: "2024-06-07T10:00:00Z", draft: !existing,
      prerelease: false, body: manifest.notes, assets: manifest.assets.map((asset, index) => ({ ...asset, id: 100 + index })),
      html_url: "https://github.com/example/project/releases/tag/v8.4.2" };
    const state = { releases: [preceding, current], current, latest: existing ? current : preceding,
      expected: current, commit, sources: { "package.json": JSON.stringify(data.pkg), "CHANGELOG.md": changelog }, calls: [] };
    if (create) { state.releases = [preceding]; state.current = null; }
    editState?.(state);
    editManifest?.(manifest);
    editFiles?.(path.join(work, downloadDirectory), manifest, state);
    fs.writeFileSync(path.join(work, "state.json"), JSON.stringify(state));
    fs.writeFileSync(path.join(work, downloadDirectory, "release-metadata.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(work, "bin/gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const file = process.env.PUBLISH_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const input = args.includes('--notes-file') ? fs.readFileSync(0, 'utf8') : null;
state.calls.push({args,input});
let result;
if (args[0] === 'api') {
  const request = args.find(arg => arg.startsWith('repos/')).replace('repos/example/project/', '');
  if (request.startsWith('contents/')) {
    const name = request.slice(9).split('?')[0];
    result = {content:Buffer.from(state.sources[name]).toString('base64')};
  } else if (request.startsWith('commits/')) result = {sha:state.commit};
  else if (request === 'releases') result = [state.releases];
  else if (request.startsWith('releases/tags/')) throw Error('Tag-based lookup does not expose drafts');
  else if (request.startsWith('releases/assets/')) {
    const asset = state.current.assets.find(asset => asset.id === Number(request.split('/').at(-1)));
    if (!asset.name.endsWith('.sha256') || !args.includes('Accept: application/octet-stream')) throw Error('Publisher must download only checksum sidecars by asset ID');
    result = fs.readFileSync(process.env.PUBLISH_UPLOADS + '/' + asset.name, 'utf8');
  } else if (request === 'releases/2') {
    if (args.includes('PATCH')) {
      if (!args.includes('draft=false') || !args.includes('make_latest=true')) throw Error('Unsafe publication');
      state.current.draft = false;
      state.latest = state.current;
    }
    result = state.current;
  }
  else if (request === 'releases/latest') result = state.latest;
  else throw Error('Unexpected API request: ' + request);
} else if (args[0] === 'release' && args[1] === 'create') {
  if (state.current || !args.includes('--draft') || !args.includes('--verify-tag')) throw Error('Unsafe creation');
  state.current = {...state.expected,body:input,draft:true};
  state.releases.push(state.current);
  result = state.current.html_url;
} else throw Error('Unexpected command: ' + args.join(' '));
fs.writeFileSync(file,JSON.stringify(state));
process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result));
`, { mode: 0o755 });
    const result = spawnSync("python3", ["-c", publisher], { cwd: work, encoding: "utf8",
      env: { ...process.env, PATH: path.join(work, "bin") + path.delimiter + process.env.PATH,
        GITHUB_REPOSITORY: "example/project", GITHUB_REF_NAME: "v8.4.2", GITHUB_SHA: commit,
        PUBLISH_UPLOADS: path.join(work, "uploads"),
        PUBLISH_STATE: path.join(work, "state.json") } });
    return { ...result, state: JSON.parse(fs.readFileSync(path.join(work, "state.json"), "utf8")) };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

test("publication finds drafts through the release list and uses IDs for checksum downloads and publication", () => {
  for (const existing of [false, true]) {
    const result = publish({ existing });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.state.current.draft, false);
    assert.equal(result.state.current.body, metadata(inputs()).notes);
    assert.equal(result.state.calls.filter(call => call.args[0] === "release" && call.args[1] === "create").length, 0);
    assert.equal(result.state.calls.filter(call => call.args.includes("PATCH")).length, existing ? 0 : 1);
    assert(!result.state.calls.some(call => call.args.some(arg => arg.includes("releases/tags/"))));
    if (!existing) {
      const calls = result.state.calls;
      const checked = calls.findIndex(call => call.args.at(-1) === "repos/example/project/releases");
      const published = calls.findIndex(call => call.args.includes("PATCH"));
      assert(checked > 0 && published > checked);
    }
  }
});

test("publication follows format-specific filenames from the tagged package configuration", () => {
  const result = publish({ customArtifactName: true });
  assert.equal(result.status, 0, result.stderr);
  assert(result.state.current.assets.some(asset => asset.name === "specshell-8.4.2.deb.sha256"));
});

test("new releases upload the checked artifact files once and publish through release IDs", () => {
  const result = publish({ create: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.state.calls.filter(call => call.args[0] === "release" && call.args[1] === "create").length, 1);
  assert.equal(result.state.calls.filter(call => call.args.includes("PATCH")).length, 1);
});

test("an already published release keeps its original bytes when a verification build differs", () => {
  const result = publish({ existing: true, editFiles: (directory, manifest) => {
    const asset = manifest.assets[0];
    const bytes = Buffer.from("A separate, non-reproducible verification build");
    fs.writeFileSync(path.join(directory, asset.name), bytes);
    asset.size = bytes.length;
    asset.digest = "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex");
    const checksum = manifest.assets.find(value => value.name === asset.name + ".sha256");
    const sidecar = Buffer.from(`${asset.digest.slice(7)}  ${asset.name}\n`);
    fs.writeFileSync(path.join(directory, checksum.name), sidecar);
    checksum.size = sidecar.length;
    checksum.digest = "sha256:" + crypto.createHash("sha256").update(sidecar).digest("hex");
  } });
  assert.equal(result.status, 0, result.stderr);
  assert(!result.state.calls.some(call => call.args.includes("PATCH") || call.args[1] === "create"));
});

test("source, manifest and transfer faults stop publication without retries or replacements", () => {
  for (const options of [
    { editManifest: value => { value.notes = "Missing version/date heading"; } },
    { editManifest: value => { value.date = "2024-06-08"; } },
    { editManifest: value => { value.previousTag = "v0.0.1"; } },
    { editManifest: value => { value.assets[0].name = "../untrusted.py"; } },
    { editManifest: value => { value.assets[0].digest = "sha256:" + "0".repeat(64); } },
    { editManifest: value => { value.assets = value.assets.slice(0, 3); } },
    { editFiles: (directory, manifest) => fs.writeFileSync(path.join(directory, manifest.assets[0].name), "tampered transfer") },
    { editFiles: (directory, manifest, state) => {
      const checksum = manifest.assets.find(asset => asset.name.endsWith(".sha256"));
      const bytes = Buffer.from(`${"0".repeat(64)}  ${checksum.name.slice(0, -7)}\n`);
      fs.writeFileSync(path.join(directory, checksum.name), bytes);
      checksum.size = bytes.length;
      checksum.digest = "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex");
      Object.assign(state.current.assets.find(asset => asset.name === checksum.name), checksum);
    } },
    { editState: value => { value.commit = "c".repeat(40); } },
    { editState: value => { value.current.assets[0].digest = "sha256:" + "0".repeat(64); } },
    { editState: value => { value.current.body = "Incorrect public notes"; } },
    { existing: true, editState: value => { value.current.body = "Old autogenerated notes"; } },
    { existing: true, editState: value => { value.latest = preceding; } },
  ]) {
    const result = publish(options);
    assert.notEqual(result.status, 0);
    assert.equal(result.state.calls.filter(call => call.args.includes("PATCH")).length, 0);
    assert(result.state.calls.filter(call => call.args[1] === "create").length <= 1);
  }
});

test("checksum CLI writes exact filename sidecars usable by sha256sum without GitHub access", () => {
  const internal = path.resolve(root, "../internal");
  fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "checksum-test-"));
  try {
    const current = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const files = ["x86_64.AppImage", "amd64.deb", "x86_64.flatpak"].map(suffix => `${current.name}_${current.version}_${suffix}`);
    for (const name of files) fs.writeFileSync(path.join(work, name), Buffer.from([0, 17, 255, 9]));
    const generate = () => spawnSync(process.execPath, [path.join(root, "scripts/release-metadata.cjs"), "--checksums"], {
      encoding: "utf8", env: { ...process.env, PACKAGE_DIRECTORY: work, GITHUB_SHA: "", RELEASE_SHA: "" },
    });
    const result = generate();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n"), files.map(name => name + ".sha256"));
    const taggedChangelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8").replace("### Added", "### Added\n\n- Tagged source marker.");
    const context = { repository: "example/project", commit, previousTag: "v0.0.1", changelog: taggedChangelog };
    const prepared = spawnSync(process.execPath, [path.join(root, "scripts/release-metadata.cjs")], {
      encoding: "utf8", input: JSON.stringify(context), env: { ...process.env, PACKAGE_DIRECTORY: work },
    });
    assert.equal(prepared.status, 0, prepared.stderr);
    const manifest = JSON.parse(prepared.stdout);
    assert.equal(manifest.commit, commit);
    assert.equal(manifest.assets.length, 6);
    assert(manifest.notes.includes("Tagged source marker."));
    const verify = () => spawnSync("sha256sum", ["--check", ...files.map(name => name + ".sha256")], { cwd: work, encoding: "utf8" });
    assert.equal(verify().status, 0);
    fs.writeFileSync(path.join(work, files[0]), "tampered");
    assert.notEqual(verify().status, 0);
    fs.unlinkSync(path.join(work, files[0] + ".sha256"));
    fs.symlinkSync(path.join(work, "absent-target"), path.join(work, files[0] + ".sha256"));
    assert.notEqual(generate().status, 0);
    assert.equal(fs.existsSync(path.join(work, "absent-target")), false);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { packageNames, inspectArtifact } = require("../test/helpers/package-smoke.cjs");

function checksumContents(asset) {
  return `${asset.digest.slice(7)}  ${asset.name}\n`;
}

function changelogEntry(changelog, version) {
  const entries = [...changelog.matchAll(/^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})\s*$/gm)];
  const matching = entries.filter(entry => entry[1] === version);
  assert.equal(matching.length, 1, "Changelog must contain exactly one entry for the current version");
  assert.equal(entries[0], matching[0], "Current version must be first in the changelog");
  const entry = matching[0];
  assert.equal(new Date(entry[2]).toISOString().slice(0, 10), entry[2], "Invalid changelog date");
  return { date: entry[2], body: changelog.slice(entry.index, entries[1]?.index).trim() };
}

function previousRelease(releases, tag) {
  const previous = releases.filter(release => !release.draft && !release.prerelease && release.tag_name !== tag)
    .sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
  assert(previous, "A preceding published stable release is required");
  return previous.tag_name;
}

function metadata({ pkg, lock, changelog, metainfo, repository, commit, previousTag, assets }) {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.version, pkg.version, "Lockfile version differs from package.json");
  assert.equal(lock.packages[""].version, pkg.version, "Lockfile root version differs from package.json");
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  assert.match(commit, /^[a-f0-9]{40}$/);
  const tag = `v${pkg.version}`;
  assert.match(previousTag, /^v\d+\.\d+\.\d+$/);
  assert.notEqual(previousTag, tag);
  const entry = changelogEntry(changelog, pkg.version);
  const release = metainfo.match(/<release\s[^>]*>/)?.[0];
  assert(release, "Release metainfo is missing");
  assert.equal(release.match(/\bversion="([^"]+)"/)?.[1], pkg.version, "Metainfo version differs from package.json");
  assert.equal(release.match(/\bdate="([^"]+)"/)?.[1], entry.date, "Metainfo date differs from changelog");
  assert.deepEqual(assets.map(asset => asset.name).sort(), packageNames(pkg).sort());
  for (const asset of assets) {
    assert(Number.isSafeInteger(asset.size) && asset.size > 0, `Empty package: ${asset.name}`);
    assert.match(asset.digest, /^sha256:[a-f0-9]{64}$/);
  }
  const checksums = assets.map(asset => {
    const bytes = Buffer.from(checksumContents(asset));
    return { name: `${asset.name}.sha256`, size: bytes.length,
      digest: `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}` };
  });
  return { repository, commit, tag, version: pkg.version, date: entry.date, previousTag, assets: [...assets, ...checksums],
    notes: `${entry.body}\n\n**Changelog**: https://github.com/${repository}/blob/${tag}/CHANGELOG.md\n\n**Full Changelog**: https://github.com/${repository}/compare/${previousTag}...${tag}\n` };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const read = name => fs.readFileSync(path.join(root, name), "utf8");
  const pkg = JSON.parse(read("package.json"));
  assert(process.argv.length === 2 || process.argv.length === 3 && process.argv[2] === "--checksums", "Only --checksums is supported");
  const directory = path.resolve(process.env.PACKAGE_DIRECTORY || path.join(root, "dist"));
  const assets = [];
  for (const name of packageNames(pkg)) {
    const { size, sha256 } = await inspectArtifact(path.join(directory, name));
    assets.push({ name, size, digest: `sha256:${sha256}` });
  }
  for (const asset of assets) {
    const output = path.join(directory, `${asset.name}.sha256`);
    const existing = fs.lstatSync(output, { throwIfNoEntry: false });
    assert(!existing || existing.isFile(), "Checksum output must be a regular file");
    fs.writeFileSync(output, checksumContents(asset));
  }
  if (process.argv[2] === "--checksums") {
    for (const asset of assets) console.log(`${asset.name}.sha256`);
    return;
  }
  const repository = process.env.GITHUB_REPOSITORY || new URL(pkg.homepage).pathname.replace(/^\/|\/$/g, "");
  const tag = `v${pkg.version}`;
  assert.equal(process.env.GITHUB_REF_NAME || tag, tag, "Tag differs from package.json");
  const releases = JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", `repos/${repository}/releases`], { encoding: "utf8" })).flat();
  const result = metadata({ pkg, lock: JSON.parse(read("package-lock.json")), changelog: read("CHANGELOG.md"),
    metainfo: read(`packaging/flatpak/release/${pkg.build.appId}.metainfo.xml`), repository,
    commit: process.env.GITHUB_SHA || process.env.RELEASE_SHA, previousTag: previousRelease(releases, tag), assets });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

module.exports = { changelogEntry, previousRelease, metadata, checksumContents };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });

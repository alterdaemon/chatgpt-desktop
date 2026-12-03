const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const appId = "io.github.specarchitect.specshell";
const repository = "https://github.com/specArchitect/specShell";
const read = name => fs.readFileSync(path.join(root, name), "utf8");

for (const track of ["release", "flathub"]) {
  test(`${track} Flatpak identity assets, launchers and helpers agree`, () => {
    const directory = `packaging/flatpak/${track}`;
    const manifest = read(`${directory}/${appId}.yml`);
    const desktop = read(`${directory}/${appId}.desktop`);
    const metainfo = read(`${directory}/${appId}.metainfo.xml`);
    const launcher = read(`${directory}/specshell`);
    const builder = read(`${directory}/build-flatpak.sh`);
    const validator = read(`${directory}/validate-flatpak-assets.sh`);

    assert.ok(manifest.startsWith(`app-id: ${appId}\n`));
    assert.match(manifest, /^command: specshell$/m);
    assert.match(manifest, /^  - name: specshell$/m);
    for (const entry of ["Name=specShell", "Comment=Unofficial desktop client for ChatGPT", "Exec=specshell", `Icon=${appId}`, `StartupWMClass=${appId}`]) {
      assert.ok(desktop.split("\n").includes(entry), entry);
    }
    assert.ok(metainfo.includes(`<id>${appId}</id>`));
    assert.match(metainfo, /<name>specShell<\/name>/);
    assert.match(metainfo, /<summary>Unofficial desktop client for ChatGPT<\/summary>/);
    assert.match(metainfo, /<developer id="io\.github\.specarchitect">\s*<name>specArchitect<\/name>\s*<\/developer>/);
    assert.ok(metainfo.includes(`<launchable type="desktop-id">${appId}.desktop</launchable>`));
    assert.ok(metainfo.includes(`<url type="homepage">${repository}</url>`));
    assert.ok(metainfo.includes(`<url type="bugtracker">${repository}/issues</url>`));
    assert.ok(metainfo.includes("https://raw.githubusercontent.com/specArchitect/specShell/main/.github/assets/flathub-placeholder-screenshot.png"));
    assert.match(metainfo, /<metadata_license>MIT<\/metadata_license>/);
    assert.ok(launcher.includes(`APP_ROOT="/app/lib/${appId}"`));
    assert.ok(launcher.includes('export TMPDIR="${XDG_RUNTIME_DIR}/app/${FLATPAK_ID}"'));
    assert.match(launcher, /exec zypak-wrapper /);
    fs.accessSync(path.join(root, directory, "specshell"), fs.constants.X_OK);

    for (const helper of [builder, validator]) {
      assert.ok(helper.includes(`APP_ID="${appId}"`));
      assert.ok(helper.includes('${SCRIPT_DIR}/${APP_ID}.yml'));
    }
    assert.ok(manifest.includes(`/app/share/applications/${appId}.desktop`));
    assert.ok(manifest.includes(`/app/share/metainfo/${appId}.metainfo.xml`));
    assert.ok(manifest.includes(`/app/share/icons/hicolor/scalable/apps/${appId}.svg`));
    assert.ok(manifest.includes(`/apps/${appId}.png`));
    for (const match of manifest.matchAll(/^\s+path: (.+)$/gm)) {
      assert.ok(fs.existsSync(path.resolve(root, directory, match[1])), `Missing local source: ${match[1]}`);
    }
    assert.deepEqual(fs.readdirSync(path.join(root, directory)).filter(name => /\.(?:yml|desktop|metainfo\.xml)$/.test(name)).sort(),
      [`${appId}.desktop`, `${appId}.metainfo.xml`, `${appId}.yml`].sort());
  });
}

test("active release metadata, executable paths and diagnostic artifact names align", () => {
  const directory = "packaging/flatpak/release";
  const manifest = read(`${directory}/${appId}.yml`);
  const metainfo = read(`${directory}/${appId}.metainfo.xml`);
  const launcher = read(`${directory}/specshell`);
  const builder = read(`${directory}/build-flatpak.sh`);
  const setup = read(`${directory}/setup-flatpak.sh`);
  const diagnosticBuilder = read("diagnostics/rendering/build.js");
  const pkg = JSON.parse(read("package.json"));
  const changelogReleases = [...read("CHANGELOG.md").matchAll(/^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/gm)]
    .map(([, version, date]) => ({ version, date }));
  const metadataReleases = [...metainfo.matchAll(/<release version="([^"]+)" date="([^"]+)"/g)]
    .map(([, version, date]) => ({ version, date }));

  assert.ok(changelogReleases.length > 0, "Changelog must contain dated releases");
  assert.equal(metadataReleases.length, [...metainfo.matchAll(/<release\b/g)].length,
    "Every Flatpak release must have a version and date");
  assert.equal(changelogReleases[0].version, pkg.version, "Changelog must start with the canonical package version");
  // Official Flatpak packaging began with this historical release. Preserve
  // every subsequent changelog entry without pinning the current delivery.
  const firstFlatpakRelease = changelogReleases.findIndex(release => release.version === "1.5.0");
  assert.ok(firstFlatpakRelease >= 0, "Changelog must retain the first Flatpak release");
  assert.deepEqual(metadataReleases, changelogReleases.slice(0, firstFlatpakRelease + 1),
    "Flatpak release versions, dates and complete history must match the changelog");
  for (const [index, release] of changelogReleases.entries()) {
    assert.match(release.version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
    assert.equal(new Date(`${release.date}T00:00:00Z`).toISOString().slice(0, 10), release.date,
      `Invalid release date for ${release.version}`);
    if (index === 0) continue;
    const previous = changelogReleases[index - 1];
    const parts = release.version.split(".").map(Number);
    const difference = previous.version.split(".").map((part, position) => Number(part) - parts[position])
      .find(value => value !== 0);
    assert.ok(difference > 0, `Release versions must be unique and newest first: ${previous.version}, ${release.version}`);
    assert.ok(previous.date >= release.date, `Release dates must be newest first: ${previous.version}, ${release.version}`);
  }
  assert.match(metainfo, /<project_license>Apache-2\.0<\/project_license>/);
  assert.match(metainfo, /Add optional Performance mode, Off by default, applied after fully quitting and reopening\./);
  assert.ok(manifest.includes(`cp -a dist/linux-unpacked/. /app/lib/${appId}/`));
  const installedSources = [...manifest.matchAll(/^\s+- install -Dm(?:755|644) (\S+) /gm)].map(match => match[1]);
  assert.equal(installedSources.length, 4);
  for (const source of installedSources) assert.ok(fs.existsSync(path.join(root, source)), `Missing install source: ${source}`);
  assert.ok(launcher.includes('APP_BIN="${APP_ROOT}/specshell"'));
  assert.ok(launcher.includes('exec zypak-wrapper "${APP_BIN}" --ozone-platform=wayland "$@"'));
  assert.ok(builder.includes('APP_BINARY_PATH="${LINUX_UNPACKED_DIR}/specshell"'));
  assert.ok(builder.includes('BUNDLE_PATH="${ROOT_DIR}/dist/specshell_${VERSION}_${ARCH}.flatpak"'));
  assert.ok(setup.includes(`MANIFEST_PATH="\${SCRIPT_DIR}/${appId}.yml"`));
  assert.ok(diagnosticBuilder.includes(`packaging/flatpak/release/${appId}.yml`));
  assert.ok(diagnosticBuilder.includes('const filename = `specshell_${version}_${arch}.flatpak`;'));
});

test("paused Flathub preparation retains exact historical source, runtime and license inputs", () => {
  const directory = "packaging/flatpak/flathub";
  const manifest = read(`${directory}/${appId}.yml`);
  const metainfo = read(`${directory}/${appId}.metainfo.xml`);
  const builder = read(`${directory}/build-flatpak.sh`);
  const validator = read(`${directory}/validate-flatpak-assets.sh`);
  const explanation = read(`${directory}/README.md`);

  assert.match(manifest, /^runtime-version: "24\.08"$/m);
  assert.match(manifest, /^base-version: "24\.08"$/m);
  assert.match(manifest, /url: https:\/\/github\.com\/alterdaemon\/chatgpt-desktop\/archive\/refs\/tags\/v1\.8\.0\.tar\.gz\n\s+sha256: fb9009bf28c730f851870f7f78ea84303fe89995d03f6479b1aca64dccdc927a\n\s+dest: main/);
  assert.match(manifest, /url: https:\/\/github\.com\/electron\/electron\/releases\/download\/v45\.5\.0\/electron-v45\.5\.0-linux-x64\.zip\n\s+sha256: 36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142\n\s+dest: electron-runtime\n\s+strip-components: 0/);
  assert.ok(manifest.includes("https://api.github.com/repos/specArchitect/specShell/releases/latest"));
  assert.ok(manifest.includes(`${repository}/archive/refs/tags/" + $tag + ".tar.gz"`));
  assert.match(metainfo, /<project_license>MIT<\/project_license>/);
  assert.deepEqual([...metainfo.matchAll(/<release version="([^"]+)" date="([^"]+)"\s*\/>/g)].map(match => [match[1], match[2]]), [
    ["1.8.0", "2026-11-27"], ["1.7.0", "2026-11-27"], ["1.6.0", "2026-11-27"], ["1.5.0", "2026-03-22"],
  ]);
  assert.ok(!metainfo.includes('<release version="2.0.0"'));
  assert.ok(manifest.includes('package["desktopName"] = "io.github.specarchitect.specshell.desktop"'));
  assert.ok(manifest.includes("install -Dm755 specshell /app/bin/specshell"));
  assert.ok(builder.includes('BUNDLE_PATH="${OUTPUT_DIR}/specshell_flathub_${VERSION}_${ARCH}.flatpak"'));
  assert.ok(validator.includes(`expected_url = f"${repository}/archive/refs/tags/v{version}.tar.gz"`));
  for (const check of [
    'if archive_source.get("url") != expected_url:',
    'if len(sha256) != 64 or any(ch not in "0123456789abcdef" for ch in sha256.lower()):',
    'if len(electron_sources) != 1 or electron_sources[0].get("url") != expected_electron_url:',
    'if len(electron_sha256) != 64 or any(ch not in "0123456789abcdef" for ch in electron_sha256.lower()):',
    'if electron_source.get("archive-type") != "zip" or electron_source.get("strip-components") != 0:',
    'if version not in release_versions:',
    'if not screenshot_images:',
    'if parsed.scheme != "https" or not parsed.netloc:',
  ]) assert.ok(validator.includes(check), check);
  assert.match(explanation, /paused, unfinished specShell identity preparation/);
  assert.match(explanation, /not a working or submission-ready 2\.0\.0 package/);
  assert.match(explanation, /will reject the historical source pin/);
});

test("rebranding preserves each Flatpak track's exact sandbox permissions and runtime branches", () => {
  const permissions = {
    release: ["--socket=wayland", "--socket=x11", "--share=ipc", "--device=dri", "--socket=pulseaudio", "--share=network", "--talk-name=org.freedesktop.Notifications"],
    flathub: ["--share=ipc", "--socket=wayland", "--socket=fallback-x11", "--device=dri", "--socket=pulseaudio", "--share=network", "--env=ELECTRON_OZONE_PLATFORM_HINT=auto", "--env=XCURSOR_PATH=/run/host/user-share/icons:/run/host/share/icons"],
  };
  for (const [track, expected] of Object.entries(permissions)) {
    const manifest = read(`packaging/flatpak/${track}/${appId}.yml`);
    const block = manifest.match(/^finish-args:\n([\s\S]*?)^modules:/m);
    assert.ok(block);
    assert.deepEqual(block[1].trim().split("\n").map(line => line.trim().replace(/^- /, "")), expected);
    assert.match(manifest, /^runtime: org\.freedesktop\.Platform$/m);
    assert.match(manifest, /^sdk: org\.freedesktop\.Sdk$/m);
    assert.match(manifest, /^base: org\.electronjs\.Electron2\.BaseApp$/m);
  }
  const release = read(`packaging/flatpak/release/${appId}.yml`);
  assert.match(release, /^runtime-version: "26\.08"$/m);
  assert.match(release, /^base-version: "26\.08"$/m);
});

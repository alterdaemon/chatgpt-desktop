# Flathub Track

> [!NOTE]
> This track is paused, unfinished specShell identity preparation, not a working or submission-ready 2.0.0 package. It still targets the Freedesktop 24.08 runtime, which is end of life, and it is not updated or validated by CI until Flathub work resumes. Do not build or submit it as is.

The historical v1.8.0 archive URL and SHA-256 remain unchanged, as do the Electron 45.5.0 pin, runtime pins, MIT project-license metadata and old release entries. Current identity assets, project/screenshot links and update-checker links use `specArchitect/specShell`; that does not finalize the source inputs. Repository transfer can affect archive bytes: the retained URL/checksum pair is not a claim of fetchability or verified contents.

The strict validator expects the current package version's archive under `https://github.com/specArchitect/specShell`, so it will reject the historical source pin. Do not weaken its version/checksum/runtime checks or invent a 2.0.0 pin to make this draft pass. Identity/metadata structure and helper consistency are the only verification scope of this preparation; full validation, builds, launch checks and submission are deferred.

This directory contains the unfinished Flathub-oriented Flatpak packaging for specShell.

Unlike the release bundle flow in `packaging/flatpak/release/`, this track:

- builds from a checksum-pinned source archive inside `flatpak-builder`
- uses `org.electronjs.Electron2.BaseApp` for shared libraries and Zypak integration, and installs a checksum-pinned official Electron runtime matching `package-lock.json`
- keeps permissions limited to rendering, GPU, audio, networking, and the portal-backed integrations the app currently uses

## Files

- `io.github.specarchitect.specshell.yml` - draft Flathub-oriented manifest with historical source pins
- `specshell` - launcher that runs the app sources with the packaged Electron runtime
- `io.github.specarchitect.specshell.desktop` - desktop entry for the Flathub track
- `io.github.specarchitect.specshell.metainfo.xml` - preliminary AppStream identity with historical license/release metadata
- `validate-flatpak-assets.sh` - validates desktop metadata, metainfo, version pins, and manifest syntax
- `build-flatpak.sh` - builds a local reviewer-style Flatpak bundle in `dist/flathub/`

## Why There Is No `generated-sources.json`

The app currently ships no production `dependencies` in `package.json`. This track pins the app release source archive and the official Electron runtime archive rather than vendoring a separate npm dependency tree. BaseApp provides Zypak and shared libraries, not the Electron executable.

The manifest currently targets `x86_64`, matching the published Linux artifacts.

If the app later gains runtime npm dependencies, add a generated source manifest before submitting updates to Flathub.

## Maintainer Workflow

Resume only with separate authorization to finalize this track. Remaining work:

1. Make sure the app version in `package.json` has a matching upstream Git tag and GitHub release archive.
2. Finalize the actual immutable source archive URL and verified `sha256` in `io.github.specarchitect.specshell.yml` for that tagged release under `specArchitect/specShell`. Review the runtime/SDK/BaseApp branch and install the matching prerequisites; the active release setup helper currently targets 26.08, not this draft's 24.08.
   Re-verify the Electron runtime checksum; if the locked Electron version changes, update its Linux runtime archive URL and official SHA-256 too. The validator checks that version against `package-lock.json`.
3. Update the release entry and project-license metadata in `io.github.specarchitect.specshell.metainfo.xml` to match the finalized source's actual terms, preserve required notices, and replace the placeholder screenshot URL with the reviewer-facing screenshot you want to ship. The conditional `NOTICE` and `TRADEMARKS.md` copies prepare for current sources; finalization must verify those files are actually present and shipped without changing the historical source's license claims prematurely.
4. Validate the Flathub assets:

   ```bash
   npm run validate:flatpak:flathub
   ```

5. Build a local test bundle:

   ```bash
   npm run build:flatpak:flathub
   ```

6. Launch-smoke-test the actual resulting bundle, including its Electron runtime, before preparing a separately authorized Flathub submission.

The repository currently includes a placeholder screenshot asset at `.github/assets/flathub-placeholder-screenshot.png` so AppStream metadata stays complete during development. Replace it with an immutable release or submission screenshot URL before opening the actual Flathub review.

After the intended immutable tag exists, compute and verify a fresh source checksum for its archive (replace the example version with that published tag):

```bash
python3 -c 'import hashlib, urllib.request; url="https://github.com/specArchitect/specShell/archive/refs/tags/v2.0.0.tar.gz"; data=urllib.request.urlopen(url, timeout=30).read(); print(hashlib.sha256(data).hexdigest())'
```

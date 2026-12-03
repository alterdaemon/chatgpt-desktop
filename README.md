<div align="center">

<img src="build/icons/96x96.png" width="96" height="96" alt="specShell logo">

# specShell

[![Tests](https://img.shields.io/github/actions/workflow/status/specArchitect/specShell/release.yml?event=push&label=tests&labelColor=2c3e50)](https://github.com/specArchitect/specShell/actions/workflows/release.yml?query=event%3Apush) [![Build](https://img.shields.io/github/actions/workflow/status/specArchitect/specShell/release.yml?event=push&label=build&labelColor=2c3e50)](https://github.com/specArchitect/specShell/actions/workflows/release.yml?query=event%3Apush) [![Latest release](https://img.shields.io/github/v/release/specArchitect/specShell?color=007ec6&labelColor=2c3e50)](https://github.com/specArchitect/specShell/releases/latest) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-007ec6?labelColor=2c3e50)](LICENSE) [![Platform: Linux](https://img.shields.io/badge/platform-Linux-fcc624?labelColor=2c3e50)](#install)

**The lightweight Linux desktop app for ChatGPT.**

*developed by specArchitect*

</div>

## More than a wrapper

Keep the familiar ChatGPT experience. Add the Linux desktop controls that make it easier to use every day.

| Feature | What you gain |
| --- | --- |
| 🛡️ **Sandboxed Flatpak** | No broad host or home-folder access by default—just the permissions needed to run the app. |
| ⌨️ **Keyboard-first navigation** | Scroll with Vim-style keys, jump through long conversations, and follow links with lettered hints. |
| 🪟 **Desktop control** | Keep ChatGPT close with tray controls and a configurable show/hide shortcut, where your desktop supports them. |
| 🚀 **Quick chat actions** | Open Settings, toggle temporary chat, or use available Home/Codex controls—even while typing. |
| 🎨 **Your look, your workflow** | Add custom CSS and trusted scripts; save your preferred zoom and spellcheck settings. |
| 📊 **Usage at a glance** | See the remaining percentage without hovering when ChatGPT provides its usage meter—no extra requests or idle polling. |
| ⚡ **Optional Performance mode** | Try simpler output for heavy chats. Off by default; next launch only. Content and speed may differ. |

**Flatpak permissions stay focused:** network, X11/Wayland display and IPC, graphics, audio, and notifications. Settings, scripts, and session data stay in the app's sandbox-managed directories.

**Try it:** [Download the latest Linux release](https://github.com/specArchitect/specShell/releases/latest) · [Install the Flatpak bundle](#install-the-flatpak-release-artifact).

> [!NOTE]
> **Why this project is still alive.**
>
> I was about to archive it because of OpenAI's official ChatGPT desktop
> app. After months of using it, I couldn't stand its performance and
> constant bloat. I don't use ChatGPT for coding; other tools do that. I
> use it for research, quick search, reference and exploration, and for
> that I need something fast, lightweight and customizable. For me,
> neither the official app nor the community versions cover that. So I'm
> keeping this a thin wrapper around chatgpt.com, and I'll keep
> maintaining it. **More features are coming.**

What started as a simple Electron wrapper has evolved into a focused desktop shell for ChatGPT: better windowing behavior, tray integration, persistent settings, keyboard-driven navigation, zoom controls, and power-user customization that smooth out rough edges in the browser experience.

The project stays intentionally transparent, Linux-focused, and easy to inspect. If you do not trust prebuilt binaries, review the code and build it yourself.

Supported platforms: Linux (`.AppImage`), Debian stable and Ubuntu (`.deb`), and Flatpak (`.flatpak`).

Releases include a matching `.sha256` file for each package. Download the package and its checksum file into the same directory, then verify with:

```bash
sha256sum -c specshell_*.sha256
```

See the [changelog](CHANGELOG.md) for version history; each release also links to its tagged changelog.

For the best cross-distro compatibility, use the `.AppImage`, which should run on most modern Linux distributions. The `.deb` package is distro-specific and intended for Debian stable and Ubuntu systems on `amd64`.

## Prerequisites (Debian stable / Ubuntu)

```bash
sudo apt update
sudo apt install -y libnss3 libatk-bridge2.0-0 libgtk-3-0 libxss1 libasound2
```

## Install

```bash
npm ci
npx install-electron --no
```

## Flatpak runtime prerequisites

To build either Flatpak track locally, or install the official release bundle, make sure Flatpak, Flatpak Builder, desktop file validation, and AppStream validation tools are available:

```bash
sudo apt update
sudo apt install -y flatpak flatpak-builder desktop-file-utils appstream python3
flatpak remote-add --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
flatpak install --user flathub org.freedesktop.Platform//26.08 org.freedesktop.Sdk//26.08 org.electronjs.Electron2.BaseApp//26.08
```

After the system packages are installed, you can bootstrap the Flatpak remote and runtimes with:

```bash
npm run setup:flatpak
```

By default this installs runtimes for the current user. If you prefer a system-wide install, run `FLATPAK_INSTALL_SCOPE=system npm run setup:flatpak`.

The release bundle flow uses these runtimes. The Flathub packaging track is paused and still pins its own older runtime and Electron version.

## Run the app

```bash
npm start
```

## Install the Flatpak release artifact

Official tagged releases also attach a `.flatpak` bundle alongside the `.AppImage` and `.deb` files.

This release bundle flow is separate from the Flathub packaging track in `packaging/flatpak/flathub/`, which builds from a pinned source archive for review and submission work.

```bash
flatpak install --user ./dist/specshell_<version>_<arch>.flatpak
flatpak run io.github.specarchitect.specshell
```

## First launch

specShell 2.0 is a separate, clean installation. Sign in and configure it independently; it does not import another application's settings, customizations or profile. Existing applications and their data are left untouched.

## Custom CSS

To override the bundled styling, create a file named `custom.css` here:

`~/.config/specshell/styles/custom.css`

The app looks specifically for the filename `custom.css`.

An example stylesheet is available at `resources/examples/styles/custom.css`. It is a starting point: copy it to the path above to use it. It removes rounded corners, applies a monospace font and flattens the composer, and it follows the active theme through `html[data-theme]`. If you copied an earlier version, copy it again after upgrading, because ChatGPT's markup changed and older rules no longer match.

## Power-User Scripts

To run custom JavaScript in the ChatGPT window, place `.js` files here:

`~/.config/specshell/scripts/`

All `.js` files in that directory are executed in alphabetical order.

Scripts run after page load and again on in-page navigation, so they should be safe to execute more than once.

This is an advanced power-user feature intended for altering app behavior. Any `.js` file in `~/.config/specshell/scripts/` runs inside the ChatGPT page and can break typing, sending, navigation, copy/paste, or other UI behavior. Only run scripts you understand and trust.

Script references are listed in `resources/examples/README.md`.

## Data Directories

Persistent Electron profile data is stored under:

`~/.local/share/specshell/`

Crash dump data is stored under:

`~/.cache/specshell/crashpad`

Application settings are stored under:

`~/.config/specshell/settings.json`

These paths respect `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` when set. Inside the Flatpak sandbox, they are `~/.var/app/io.github.specarchitect.specshell/config/specshell/`, `data/specshell/` and `cache/specshell/` respectively. The application's internal name and credential identity are also specShell, with no previous-profile fallback.

Current settings include:

- `spellCheckEnabled`
- `showShortcut`
- `shortcuts`
- `zoomFactor`
- `vimiumNavigationEnabled`

## App Menu and Tray Menu

The application menu and tray menu include:

- `Show`
- `Hide`
- `Refresh`
- `Zoom` submenu with `Actual`, `Zoom In`, `Zoom Out`, and `Full Screen`
- `Spellcheck`
- `Vimium-Style Navigation`
- `Save Settings`
- `About`
- `Help`
- `Quit`

Spellcheck is disabled by default and its state is saved across restarts.

`Save Settings` currently persists app-owned settings such as spellcheck, the global shortcut, and the current zoom factor.

## Global Show/Hide Shortcut

The app supports a configurable global shortcut stored in:

`~/.config/specshell/settings.json`

Default value:

```json
{
  "showShortcut": "CommandOrControl+Shift+Space"
}
```

Behavior:

- If the ChatGPT window is focused, the shortcut hides it.
- If the ChatGPT window is not focused, the shortcut hides it first if needed, then reopens it on the current display and workspace.
- Launching the app again while it is already running reuses the same reveal behavior.

The shortcut value uses Electron accelerator syntax.

On Flatpak desktops, global shortcut registration depends on desktop portal support. If the session does not expose the needed portal APIs, the app still launches normally and keeps the configured `showShortcut` value for later sessions.

## Built-in Keyboard Navigation

`Ctrl+N` opens a new ChatGPT window.

`Ctrl+,` (comma) opens ChatGPT Settings while the app window is focused, including while typing. The Application menu also provides **ChatGPT Settings**. This action is disabled on sign-in pages and is not a system-wide shortcut.

- `Alt+Q`: activate the rail's actual Home button, not New Chat.
- `Alt+X`: activate the sidebar's Codex button using its normal website action.
- `Alt+P`: open Projects.
- `Alt+S`: open Schedule.
- `Ctrl+T`: switch temporary chat on or off. From a non-chat view, return home and enable temporary chat. ChatGPT's own confirmations are preserved.

These shortcuts also work while typing and with Vimium disabled. They are window-local, ignore held-key repeats, and are not intercepted on external sign-in pages. `Ctrl+B` and `Alt+B` are left to the website. If a navigation control is unavailable in the current site layout, its shortcut does not substitute another action.

To change these defaults, fully quit the app, edit the existing `shortcuts` object in `~/.config/specshell/settings.json`, then reopen. For example (keep your other settings):

```json
{
  "shortcuts": {
    "newWindow": "Control+Alt+N",
    "settings": "Control+Alt+,"
  }
}
```

Bindings use Electron accelerator syntax. Missing or invalid entries use defaults; duplicates or Quit/zoom conflicts reset the local shortcut map.

When ChatGPT provides a sidebar usage indicator, its remaining percentage replaces the diamond without requiring hover, in the sidebar's own font. The original hover tooltip remains available; no extra requests are made and nothing runs while the page is idle.

The app includes Vimium-style navigation keys when focus is not inside an input, textarea, select, or contenteditable editor.

- `j` / `k`: scroll down or up by a small step. Keys act on the scrollable area around the focused element, then the one under the mouse pointer, then the main conversation, so hover the sidebar (or focus one of its entries) to scroll the chat list
- `h` / `l`: scroll left or right by a small step
- `d` / `u`: scroll down or up by about half a page
- `gg` / `G`: jump to the beginning or end of the current scrollable view. In conversations, `gg` keeps following older history as it loads; `G` uses the site's Scroll to bottom button when available. Commands follow the active chat after in-page switches; layout changes alone do not restart a jump. Hovering embedded content does not redirect these conversation-edge commands; focus a nested scroller to use its own edges. A history jump can be cancelled with Escape, another key, a wheel/touch/pointer action, navigation, or disabling Vimium. It stops after at most 60 seconds; no polling runs while idle.
- `gi`: focus the main visible input/editor
- `f`: show link hints for visible clickable elements across the whole window, including the sidebar (chats and navigation), the header, the conversation and the composer controls, and follow the selected target in place
- `F`: show link hints across the whole window and try to open anchor targets with alternate follow behavior (`window.open`) when available
- `Esc`: cancel hint mode or leave the active input/editor

Hint labels have one letter for up to 26 targets and two letters for larger sets. Type the complete label to activate it immediately; no extra confirmation key is needed.

These bindings are ignored while you are typing in the ChatGPT prompt or another editable control, so normal text entry is preserved.

You can disable or re-enable this feature from the application menu, the tray menu, or by editing `vimiumNavigationEnabled` in `~/.config/specshell/settings.json`.

## Navigation And Permissions

The app window only navigates to HTTPS pages on `chatgpt.com`, `auth.openai.com`, and the Google, Microsoft and Apple sign-in hosts. Every other link, redirect or new-window request opens in your default browser instead.

If your account signs in through another provider, such as a company single sign-on service, add its host name to `~/.config/specshell/settings.json`:

```json
{
  "trustedNavigationHosts": ["sso.example.com"]
}
```

Entries must be plain host names (no scheme, port, path, wildcard or IP address) and also cover their subdomains.

Only the ChatGPT page can use the microphone, camera, notifications, clipboard writes and fullscreen. All other web permissions are denied, and USB, HID, serial and Bluetooth device access is always denied. Custom CSS, custom scripts and Vimium-style navigation run only on ChatGPT pages, not on sign-in pages.

`Ctrl+Q` quits the app while its window is focused. It is not a system-wide shortcut.

## Display Backend

The app runs on X11 on X11 sessions and natively on Wayland on Wayland sessions, with no options needed. To force X11 on a Wayland session, start the app with `--ozone-platform=x11`. On Wayland, window placement when the window is revealed is decided by the compositor, and the global show/hide shortcut needs a desktop that provides the GlobalShortcuts portal.

Packaged builds store cookies encrypted through the system keyring when one is available. If your desktop asks to unlock a keyring at start, that is the reason.

## Zoom

The app supports manual zoom controls from the app menu and tray menu.

Use `Save Settings` if you want the current zoom level to persist across restarts.

## Tests

Run tests on Linux using the exact Node version in [`.node-version`](.node-version). Install the virtual display server once, then run the full suite:

```bash
sudo apt install -y xvfb
npm ci
npx install-electron --no
npm test
```

`npm test` runs all three suites in order:

- `npm run test:unit` covers settings normalization, zoom clamping, the external URL policy, and user-script manifests. No display or network access is required.
- `npm run test:integration` launches the sandboxed Electron app against a local fixture page and needs no account. It covers custom CSS and user-script injection, application menu actions, zoom limits, spellcheck, settings persistence and recovery from a damaged settings file, the Vimium-style navigation keys and link hint modes, and the renderer security boundaries.
- `npm run test:live` signs in to ChatGPT and checks a real assistant reply. It needs an account and network access.

Account-dependent tests must be named `live-*.spec.js`. The live project selects `**/live-*.spec.js`, and the integration project excludes it, keeping new account tests out of hosted CI. Local `npm test` still runs all three suites.

After building all three Linux packages, `npm run test:packages` checks their launchers, bundled sources, security and shortcut defaults without an account. It needs `xvfb-run`, `xdotool` and the Flatpak prerequisites above; its temporary profiles and private Flatpak installation are cleaned automatically. Set `PACKAGE_DIRECTORY` to check packages outside `dist/`.

Required local unit, fixture, live and package-flow checks remain mandatory. Packaging or launcher changes require affected complete local package checks; reuse valid unaffected results rather than rebuilding or relaunching unchanged packages just to publish. GitHub's quick checks do not replace broad local acceptance.

`npm run build:checksums` independently generates a `.sha256` sidecar for each built package without GitHub access. Each sidecar uses the complete package filename followed by `.sha256`. In CI, manifest generation writes the sidecars in the same hash pass instead of running this command separately.

All required local implementation checks, including applicable live ChatGPT checks, must pass before a direct operator release order authorizes the `v*` tag push starting **Release**: `test -> build -> publish`. Reuse valid unaffected local results; do not skip missing or invalidated checks. All three Actions jobs run on GitHub-hosted Ubuntu 24.04; no self-hosted runners are used.

Hosted tests run the existing fast unit suite and one account-free fixture smoke, not full fixture coverage or live checks. Both badges report the release workflow's push-event status: quick tests, builds, artifact metadata checks and publication verification, not individual-job status or broad local acceptance. CI does not launch-test packages. Old publication-only runs do not count. Branch pushes, pull requests and manual dispatches start no release jobs.

Playwright's test runner and CLI are installed through `@playwright/test`. Fixture-backed checks can use `npx playwright test --project=integration --debug` for interactive diagnosis; real-site live checks remain debugger-free.

Live checks run locally only. They read `CHATGPT_TEST_EMAIL` and `CHATGPT_TEST_PASSWORD`, sign in once in a separate Electron run and retain an ignored profile for later runs. Each passing run sends one short prompt, leaving a conversation in the account's history. Without an account, run `npm run test:unit && npm run test:integration`; applicable application changes and release acceptance still require local live checks.

The optional local `CHATGPT_TEST_SESSION_COOKIES` input can bootstrap isolated sessions using unexpired first-party authentication and device-context cookies, never Cloudflare challenge or analytics cookies. It does not replace the real prompt-and-reply check. Never commit or log session material. No Actions job receives ChatGPT credentials, cookies, profiles or session secrets.

## Build Linux packages

```bash
npm run build:linux
```

Build outputs are generated in `dist/`:
- `.AppImage`
- `.deb`

## Build the GitHub-release Flatpak bundle

```bash
npm run build:flatpak:release
```

This command:

- validates the Flatpak desktop metadata
- reads release Flatpak packaging sources from `packaging/flatpak/release/`
- reuses `dist/linux-unpacked/` when it already exists, otherwise builds the unpacked Electron app there
- stores Flatpak builder cache and checksums in `dist/.flatpak-builder/`
- writes temporary Flatpak build state into `dist/flatpak-build/`
- packages the Flatpak repo into `dist/flatpak-repo/`
- exports a `.flatpak` bundle into `dist/`

`npm run build:flatpak` remains available as an alias for this release-oriented flow.

If you only want to validate the Flatpak metadata and manifest before building, run:

```bash
npm run validate:flatpak:release
```

`npm run validate:flatpak-assets` remains available as an alias for this release-oriented validation step.

Project Flatpak tracks:

- `packaging/flatpak/release/` contains the GitHub-release-oriented Flatpak bundle flow that repackages `dist/linux-unpacked/`.
- `packaging/flatpak/flathub/` contains the Flathub-oriented manifest that installs pinned release sources and an explicit Electron runtime with BaseApp's sandbox integration.

## Build the Flathub Flatpak track

This track remains **paused and unfinished**. Its identity assets are prepared for specShell, but its historical source/checksum, runtime and release metadata are not finalized for 2.0.0. Do not submit it or treat the draft as an installable current release. Full validation, source-pin/runtime finalization, builds and launch checks remain separate work.

After that finalization, its maintained commands are:

```bash
npm run validate:flatpak:flathub
npm run build:flatpak:flathub
```

This track:

- reads Flathub packaging assets from `packaging/flatpak/flathub/`
- downloads the checksum-pinned GitHub release source archive instead of using `dist/linux-unpacked/`
- stages the app's source files under `/app/lib/io.github.specarchitect.specshell/` and runs them with a checksum-pinned official Electron runtime matching `package-lock.json` when finalized
- writes temporary builder state to `dist/flathub-flatpak-build/`
- writes the Flatpak repo to `dist/flathub-flatpak-repo/`
- exports a local test bundle to `dist/flathub/`

Flatpak-specific behavior notes:

- Tray support is best-effort. If the desktop session or sandbox does not allow tray integration, closing the main window quits the app instead of hiding it in the background.
- Global show/hide shortcuts can be unavailable when the desktop portal stack does not expose global shortcut registration.
- App settings, custom CSS, and custom scripts stay inside the Flatpak sandbox's XDG-managed directories rather than using broad home-directory access.

## GitHub Release Flow

Complete all required relevant local implementation checks, reuse valid unaffected results, and review and commit the frozen candidate. Only a direct operator release order authorizes pushing the `v*` tag that starts **Release** (`.github/workflows/release.yml`), with three sequential jobs:

1. **`test`** reuses the existing fast, account-free unit suite and one fixture smoke, without a custom test project or npm wrapper. This is not full local coverage:

```bash
npm run test:unit
npm run test:integration -- test/integration/app.electron.spec.js --grep "uses the isolated fixture while retaining the production window security model"
```

2. **`build`** requires passing tests, then runs the following once and generates the release manifest and checksum sidecars in one hash pass:

```bash
npm run build:linux
npm run build:flatpak:release
```

CI runs no additional fixture/project coverage, live checks or `npm run test:packages`. Preflight checks required tools and sandbox/display readiness; metadata verifies artifact names, sizes and hashes. These checks do not prove packaged application flows. Required broad local acceptance must already pass, with valid unaffected results reused.

3. **`publish`** requires the build, downloads its artifact containing the three packages, three checksum sidecars and manifest, and independently verifies tagged source, complete notes, checksums and API asset sizes/digests before publishing those exact checked bytes as stable/latest. This hosted job treats the artifact as data and executes no repository/build-supplied code with write credentials.

Every job uses GitHub-hosted `ubuntu-24.04`. Test and build use separate clean VMs with pinned checkout/setup-node actions, the exact `.node-version`, npm download caching and fresh locked dependency installs. They share no local dependencies, account profiles or services. Test preparation needs native GUI/display/sandbox prerequisites, not Flatpak SDKs; build additionally installs the release manifest's Flatpak Platform/SDK/user BaseApp.

The Flatpak build includes its matching validation; CI does not separately invoke `npm run build:checksums`. Isolated hosted checkouts leave existing published packages untouched. Do not add an extra local full release rehearsal or second workflow; this does not waive required local implementation checks. Retry only failed or invalidated work with authorization, never automatically.

After required local checks pass, the operator's direct release order permits running `scripts/release.sh` locally to push the approved branch/tag and watch this workflow. No local runner setup is needed or permitted. The command does not run tests/builds, upload packages, use `BUILD_EXEC` or dispatch another workflow. Personal GitHub CLI authorization stays in the local system keyring; Actions uses ephemeral job tokens only.

Hosted `scripts/prepare-release-env.sh test` or `build` guards the hosted environment and release tag/SHA before provisioning, then runs `npm ci --ignore-scripts` and `npx install-electron --no`. Shared offline preflight checks exact Node, installed dependencies, system D-Bus, display and renderer sandbox; only build requires Flatpak prerequisites. It contacts no ChatGPT account and runs no suites/builds. Local checks keep their existing Linux environment.

Notes contain the complete tagged changelog entry with its version/date, a link to the tagged full changelog and a Full Changelog comparison with the preceding published stable tag. Packages are:

- `.AppImage` for most modern Linux distributions
- `.deb` for Debian stable / Ubuntu `amd64`
- `.flatpak` bundle for Flatpak-capable Linux desktops
- one `<complete-package-filename>.sha256` sidecar per package

Ordinary release tags are immutable. Conflicting release data fails rather than being replaced, and failures are not automatically retried. For an existing stable release, the publisher verifies preserved assets and unchanged application/build sources read-only, without replacing assets or republishing; verification-build bytes can differ despite unchanged sources.

Configuration changes do not authorize a release, tag/history changes or CI execution without a separate explicit operator order. The existing `v2.1.2` tag, release and uploaded assets remain unchanged. A test-only run does not verify hosted builds or publication, which require an explicit release order. No release workflow runs on `main`, another branch, a pull request or manual dispatch. The paused Flathub track remains separate.

## Issues

Bug reports and practical feature requests are welcome through GitHub Issues.

Before opening a new issue, please check whether it already exists and include enough detail to reproduce the problem.

This project is Linux-focused, and support and feature work will stay practical and aligned with that scope.

## Disclaimer

This is an unofficial, community project. It is not affiliated with, endorsed by, or sponsored by OpenAI. "OpenAI" and "ChatGPT" are trademarks of OpenAI.

The app only opens the official ChatGPT website (`https://chatgpt.com`) in a desktop window and does not include or redistribute any OpenAI software. Your use of ChatGPT remains subject to OpenAI's terms and policies.

## License

[Apache License 2.0](LICENSE) — Copyright (c) 2026 [alter.daemon (specArchitect)](https://github.com/alterdaemon)

Third-party components retain their own licenses.

For use of the specShell name, logo and application icons, see [Branding and artwork](BRANDING.md).

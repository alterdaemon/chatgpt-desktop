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

For development, use the Node version in [`.node-version`](.node-version).

```bash
npm ci
npx install-electron --no
```

## Flatpak runtime prerequisites

For local Flatpak builds:

```bash
sudo apt install -y flatpak flatpak-builder desktop-file-utils appstream python3
npm run setup:flatpak
```

Setup installs the release manifest's runtimes for the current user.

## Run the app

```bash
npm start
```

## Install the Flatpak release artifact

With Flatpak installed, download the `.flatpak` bundle from the [latest release](https://github.com/specArchitect/specShell/releases/latest), then:

```bash
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
flatpak install --user ./specshell_<version>_<arch>.flatpak
flatpak run io.github.specarchitect.specshell
```

Tray and global shortcuts depend on desktop support. Without a tray, closing the window quits the app.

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

Electron tests need `xvfb` (`sudo apt install -y xvfb`). Choose a suite, or use `npm test` for all three:

```bash
npm run test:unit         # Fast, offline checks
npm run test:integration  # Electron fixtures; no account
npm run test:live         # Real ChatGPT account and network required
```

Live tests run locally without a debugger. Set `CHATGPT_TEST_EMAIL` and `CHATGPT_TEST_PASSWORD` for initial sign-in; later runs reuse the session. Each passing run adds a test conversation. Never commit credentials or profiles.

## Build Linux packages

```bash
npm run build:linux
```

Outputs: `.AppImage` and `.deb` packages in `dist/`.

## Build the GitHub-release Flatpak bundle

```bash
npm run build:flatpak:release
```

Validates metadata and repackages `dist/linux-unpacked/` into a `.flatpak` in `dist/`. The unpacked app is built if missing; rebuild it with `npm run build:linux` after source changes.

After building all three formats, check them and generate checksums:

```bash
npm run test:packages     # Requires xdotool and the Flatpak prerequisites
npm run build:checksums
```

## Build the Flathub Flatpak track

**Paused and unfinished.** The separate source-build track in `packaging/flatpak/flathub/` is not ready for current releases or submission. Use the GitHub-release bundle above.

## GitHub Release Flow

After required local checks pass (including live ChatGPT and applicable package checks), an operator-approved `v*` tag starts one workflow on GitHub-hosted Ubuntu 24.04:

1. **Test:** fast unit suite and one offline fixture smoke. Live and package-launch tests stay local; account credentials and profiles never go to CI.
2. **Build:** AppImage, Debian and release Flatpak packages once, with checksum files.
3. **Publish:** verify and publish those exact artifacts without rebuilding.

For an approved new version committed on `main`, `./scripts/release.sh` pushes its tag and watches the workflow; it requires keyring-backed GitHub CLI authentication. Branch pushes, pull requests and manual dispatches do not start releases.

Both badges show the overall release workflow status, including publication—not individual job status, full local coverage or package-launch acceptance.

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

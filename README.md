# ChatGPT Desktop for Linux (Unofficial)

A Linux desktop app for ChatGPT built to make the web app feel faster, cleaner, and far more usable as a real daily tool.

What started as a simple Electron wrapper has evolved into a focused desktop shell for ChatGPT: better windowing behavior, tray integration, persistent settings, keyboard-driven navigation, zoom controls, and power-user customization that smooth out rough edges in the browser experience.

The project stays intentionally transparent, Linux-focused, and easy to inspect. If you do not trust prebuilt binaries, review the code and build it yourself.

Supported platforms: Linux (`.AppImage`), Debian stable and Ubuntu (`.deb`).

For the best cross-distro compatibility, use the `.AppImage`, which should run on most modern Linux distributions. The `.deb` package is distro-specific and intended for Debian stable and Ubuntu systems on `amd64`.

## Why Use It

- Runs ChatGPT in a dedicated desktop window with tray support and practical app-style behavior
- Improves day-to-day usability with performance tweaks, persistent zoom, saved settings, and a configurable global shortcut
- Adds built-in Vimium-style keyboard navigation for faster movement through the ChatGPT UI
- Supports custom CSS and custom scripts for users who want to tailor the experience further
- Ships as Linux-friendly `.AppImage` and `.deb` packages (flatpak support is planned)

## Developer

- alter.daemon `<4732829+alterdaemon@users.noreply.github.com>`

### Origins
- Inspired by the original 1.0.0 wrapper by Stephan Coertzen

## Prerequisites (Debian stable / Ubuntu)

```bash
sudo apt update
sudo apt install -y libnss3 libatk-bridge2.0-0 libgtk-3-0 libxss1 libasound2
```

## Install

```bash
npm install
```

## Run the app

```bash
npm start
```

## Custom CSS

To override the bundled styling, create a file named `custom.css` here:

`~/.config/chatgpt-desktop/styles/custom.css`

The app looks specifically for the filename `custom.css`.

An example stylesheet is available at `resources/examples/styles/custom.css`.

## Power-User Scripts

To run custom JavaScript in the ChatGPT window, place `.js` files here:

`~/.config/chatgpt-desktop/scripts/`

All `.js` files in that directory are executed in alphabetical order.

Scripts run after page load and again on in-page navigation, so they should be safe to execute more than once.

This is an advanced power-user feature intended for altering app behavior. Any `.js` file in `~/.config/chatgpt-desktop/scripts/` runs inside the ChatGPT page and can break typing, sending, navigation, copy/paste, or other UI behavior. Only run scripts you understand and trust.

Script references are listed in `resources/examples/README.md`.

## Data Directories

Persistent Electron profile data is stored under:

`~/.local/share/chatgpt-desktop/`

Crash dump data is stored under:

`~/.cache/chatgpt-desktop/crashpad`

Application settings are stored under:

`~/.config/chatgpt-desktop/settings.json`

Current settings include:

- `spellCheckEnabled`
- `showShortcut`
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

`~/.config/chatgpt-desktop/settings.json`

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

## Built-in Keyboard Navigation

The app includes Vimium-style navigation keys when focus is not inside an input, textarea, select, or contenteditable editor.

- `j` / `k`: scroll down or up by a small step
- `h` / `l`: scroll left or right by a small step
- `d` / `u`: scroll down or up by about half a page
- `gg` / `G`: jump to the top or bottom of the current scrollable view
- `gi`: focus the main visible input/editor
- `f`: show link hints for visible clickable elements across the current ChatGPT conversation UI, including the main thread, sidebar controls, and header actions, and follow the selected target in place
- `F`: show link hints across the current ChatGPT conversation UI and try to open anchor targets with alternate follow behavior (`window.open`) when available
- `Esc`: cancel hint mode or leave the active input/editor

These bindings are ignored while you are typing in the ChatGPT prompt or another editable control, so normal text entry is preserved.

You can disable or re-enable this feature from the application menu, the tray menu, or by editing `vimiumNavigationEnabled` in `~/.config/chatgpt-desktop/settings.json`.

## Zoom

The app supports manual zoom controls from the app menu and tray menu.

Use `Save Settings` if you want the current zoom level to persist across restarts.

## Build Linux packages

```bash
npm run build:linux
```

Build outputs are generated in `dist/`:
- `.AppImage`
- `.deb`

## GitHub Release Flow

Pushing a version tag (for example `v1.4.1`) triggers the GitHub Actions release workflow, builds Linux artifacts, and publishes a GitHub Release with attached files.

The workflow runs on GitHub-hosted Ubuntu and produces:

- `.AppImage` for most modern Linux distributions
- `.deb` for Debian stable / Ubuntu `amd64`

```bash
git add .
git commit -m "fix: release chatgpt-desktop v1.4.1 with faster targeted UI hint navigation"
git tag v1.4.1
git push origin main
git push origin v1.4.1
```

The tag push is what triggers the release workflow.

## Issues

Bug reports and practical feature requests are welcome through GitHub Issues.

Before opening a new issue, please check whether it already exists and include enough detail to reproduce the problem.

This project is Linux-focused, and support and feature work will stay practical and aligned with that scope.

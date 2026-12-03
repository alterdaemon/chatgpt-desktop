# Changelog

All notable changes to this project will be documented in this file.

## [2.1.3] - 2026-12-04

### Fixed

- Release preflight reports independent prerequisite failures together and identifies checks blocked by missing prerequisites.
- Flatpak builds explicitly install SVG decoding support and check metadata/icon composition before packaging, with complete error explanations on failure.
- Release checks collect fixture-smoke results after unit-test failures without allowing failed checks to reach packaging or publication.
- Explicit release recovery reuses the same unpublished version and tag after repairs, while protecting published releases and verified package files.

## [2.1.2] - 2026-12-03

### Added

- `npm run test:packages` checks built AppImage, Debian and Flatpak packages with isolated profiles and automatic cleanup.
- Release packages include matching `.sha256` files for download verification and a link to the version's full changelog. Generate checksums locally with `npm run build:checksums`.

### Fixed

- Release downloads are launch-checked before publication, and release notes include the complete dated changelog entry.

## [2.1.1] - 2026-12-03

### Added

- Customize shortcuts for New Window, Settings, Home, Codex, Projects, Schedule and Temporary Chat through `shortcuts` in `specshell/settings.json`. Defaults appear automatically; fully quit before editing and reopen to apply changes.
- Missing or invalid bindings use defaults. Duplicate bindings or Quit/zoom conflicts reset the local shortcut map with a warning; blank values do not disable actions.

## [2.1.0] - 2026-12-03

### Added

- **New Window** in the Application menu and `Ctrl+N` open a fresh ChatGPT window for simultaneous chats, sharing the same sign-in, cookies and cache without interrupting existing windows. Additional windows close normally; the original window keeps its tray behavior, and Quit closes every window.
- `Alt+P` opens Projects and `Alt+S` opens Schedule through the site's navigation actions. Both shortcuts act in the focused window, work while typing and with Vimium disabled, and ignore held-key repeats.

## [2.0.0] - 2026-11-29

### Changed

- Renamed the application to **specShell**, developed by **specArchitect**, and moved the project to [specArchitect/specShell](https://github.com/specArchitect/specShell).
- Linux packages and the executable are now named `specshell`; the application and Flatpak ID is `io.github.specarchitect.specshell`.
- specShell is a clean installation with its own `specshell` configuration, data and cache directories and its own credential identity. Sign in and configure it independently; other application profiles are not imported or modified.
- Updated copyright attribution to [alter.daemon (specArchitect)](https://github.com/alterdaemon), with a combined name, logo and artwork notice.
- Added a [Trademark Policy](https://github.com/specArchitect/specShell/blob/v2.0.0/TRADEMARKS.md): unmodified official releases and packaging-only adaptations may retain the name and logo; substantially modified versions need independent branding unless written permission is granted. Truthful references remain permitted, and Apache-2.0 source rights are unchanged.

### Security

- AppImage launchers no longer disable Chromium's sandbox automatically. Startup requires a working sandbox instead of silently weakening isolation.

## [1.11.1] - 2026-11-29

### Added

- Added **Performance mode (next launch)** to the application and tray menus, Off by default. **Off (default output)** keeps the existing output; **On (simpler output)** requests an alternative that may reduce rendering work. The choice takes effect only after fully quitting and reopening, without interrupting the current chat. Rich or interactive information and sign-in compatibility may differ; simpler output, faster rendering and memory savings are not guaranteed.

### Fixed

- `gg` no longer snaps back to the bottom of a long conversation when ChatGPT keeps following newly rendered content.
- `npm test` now works in a fresh checkout without requiring a pre-created temporary directory.

## [1.10.0] - 2026-11-29

### Fixed

- Reduced streaming and scrolling stalls in long conversations when the sidebar usage percentage is visible alongside the example custom stylesheet. Existing custom styles do not need to be replaced.
- Vimium leaves unchanged hint labels alone, and opening or closing hints no longer causes unnecessary sidebar usage refreshes.
- Usage-meter styling now follows ring changes instead of leaving the site's icons permanently hidden.

## [1.9.0] - 2026-11-29

### Added
- `Alt+Q` activates the Home rail button. `Alt+X` activates the sidebar Codex button.
- `Ctrl+T` switches temporary chat on or off using ChatGPT's own controls; from a non-chat view it returns home and enables temporary chat. Website confirmations remain in place. All three shortcuts work while typing and with Vimium disabled, apply only within the focused app, and ignore held-key repeats.

### Fixed
- Vimium hints no longer mix labels such as `A` and `AA`, which made some complete labels impossible to activate. Pages with more than 26 targets now use two letters for every hint. Home/Back clicks and the distinction between `f` and Shift+F are unchanged.
- Fixed the release Flatpak build's validation command.
- `gg` follows older history to the beginning without repeatedly jumping when the page changes layout. `G` activates ChatGPT's Scroll to bottom button. Both work after switching conversations, including when earlier chats remain cached in the page.
- Fixed conversation edge commands choosing embedded scrollable content at the bottom of a chat. `Shift+G` also runs the bottom action when a `g` sequence is pending.

## [1.8.0] - 2026-11-27

### Added
- ChatGPT Settings: `Ctrl+,` (comma) opens Settings while the app window is focused, including while typing, and the Application menu has a **ChatGPT Settings** item (disabled on sign-in pages). Settings opens within the current page, so zoom, fonts and custom styling are kept without a flash.
- Sidebar usage percentage: when ChatGPT shows its sidebar usage indicator, the remaining percentage now replaces the diamond without hovering, in the sidebar's own font. The original hover tooltip still works. It costs nothing while the page is idle (no timer, polling or scroll listener), and the site's animated meter icon is hidden while the percentage is shown.
- Vimium-style link hints now cover the whole window: sidebar (chats and navigation), header, conversation and composer.
- `j`, `k`, `d`, `u`, `gg` and `G` scroll the region you are working in (focused area, then the one under the pointer, then the conversation), so the sidebar chat list can be scrolled from the keyboard.
- `npm run build:diagnostic` builds an isolated diagnostic Flatpak for investigating rendering problems. It is not part of the shipped app.

### Changed
- New original application icon in every size, replacing the previous artwork. The Flatpak launcher icon used to be a different design from the other icons; all packages now share one.
- `gi` prefers the message composer over other editable fields.
- Link hints are collected fresh each time hint mode is entered, so a changed sidebar or menu is never labelled with stale targets.
- Rewrote the example stylesheet (`resources/examples/styles/custom.css`) for the current ChatGPT site. It removes rounded corners (avatars stay circular), the fade overlays on the conversation, composer and sidebar chat list, and the scroll-button shadow. It hides the "ChatGPT can make mistakes" disclaimer and its space, gives the dark theme a black sidebar and near-black chat surface with a slightly lighter composer, and keeps the title bar opaque on conversations only.
- The example stylesheet selects the theme through `html[data-theme]`. If you copied the old example to `~/.config/chatgpt-desktop/styles/custom.css`, copy the new one over it. Rules for elements the site no longer has were removed: the message width limit, the composer grid layout and the tighter message spacing.
- Added tests for link hints, scrolling, Settings, the usage percentage and the example stylesheet in both themes (formatted replies stay visible), plus a live canary that names the selector that stops matching when the site changes.

### Fixed
- The app sends a browser-compatible user agent, so ChatGPT serves interactive responses instead of a text-only fallback.
- Clicking the chat background and pressing `f` no longer draws a focus ring around the conversation, including during hint mode and with an older custom stylesheet.

## [1.7.0] - 2026-11-27

### Security
- Updated Electron from 37 (end of life) to 45, and updated electron-builder and Playwright. All high and critical `npm audit` findings are resolved.
- The main window now navigates only to HTTPS pages on ChatGPT, OpenAI sign-in, Google, Microsoft and Apple sign-in hosts, and hosts listed in the new `trustedNavigationHosts` setting. Any other destination, including server redirects, opens in the system browser instead.
- Web permissions are now denied by default. Only the ChatGPT page can use microphone and camera, notifications, clipboard writes and fullscreen. USB, HID, serial and Bluetooth device access is always denied.
- Custom CSS, custom scripts, Vimium-style navigation and spellcheck adjustments now run only on ChatGPT pages, never on sign-in or other pages.
- Packaged builds disable run-as-Node mode, `NODE_OPTIONS`, Node.js inspector flags and loading app code outside the packaged archive, and encrypt the cookie store.

### Added
- `trustedNavigationHosts` setting for extra HTTPS sign-in hosts, such as a company single sign-on provider.
- Weekly automated dependency update proposals.

### Changed
- The GitHub-release Flatpak now uses the Freedesktop 26.08 runtime and Electron BaseApp. Run `npm run setup:flatpak` to install them.
- On Wayland sessions the app now runs natively on Wayland, and on X11 sessions it runs on X11. Window placement on reveal is chosen by the compositor on Wayland. Use `--ozone-platform=x11` to force X11.
- `Ctrl+Q` now quits only while the app window is focused. It no longer works as a system-wide shortcut.
- Release builds are produced by a least-privilege pipeline: tests, packaging and publishing run as separate jobs and only publishing can write to the repository.
- The Flathub packaging track is paused and no longer updated.

### Notes
- Cookie encryption is a one-way change. Going back to an older packaged version after upgrading may require signing in again.

## [1.6.0] - 2026-11-27

### Added
- A Flathub-oriented Flatpak source-build track with pinned sources, constrained permissions, AppStream metadata, validation, and local bundle generation.
- Automated unit tests and fixture-based Playwright Electron integration tests, run on pull requests, branch pushes, and release builds.
- Integration coverage for custom CSS and user-script injection, menu actions, zoom limits, spellcheck, settings persistence and recovery from a damaged settings file, Vimium-style navigation and link hint modes, and the renderer security boundaries.
- An authenticated smoke test that signs in to ChatGPT and verifies a real assistant reply, reusing a stored session between runs so repeat runs skip the sign-in.

### Changed
- Resumed project maintenance and removed the archived-project notice.
- Updated the supported development and CI runtime to Node 24.
- Documented the Linux build and test workflows.
- Kept application settings, custom CSS, custom scripts, URL policy, and zoom behavior unchanged while moving their pure logic into a testable runtime module.
- Split the test suites so the offline fixture tests and the account-backed ChatGPT check can be run independently.

### Fixed
- Vimium hint activation now dispatches a single click to the selected control.
- Wait for fixture scroll resets to finish before testing Vimium hints, preventing a test-order timing failure.
- Recognize both the current role-based ChatGPT composer and its legacy ID in live smoke tests and login warm-up.
- Recognize current assistant responses without mistaking the smoke prompt for a reply.
- Configure the Electron sandbox helper in Linux CI so live login warm-up can run with sandboxing enabled.
- Allow CI to bootstrap a first-party authenticated test session from an encrypted secret while retaining the mandatory real ChatGPT prompt-and-reply check.
- Support trusted Linux runners for network-dependent CI and release builds without skipping the live checks; pull requests retain hosted runners.
- Include the pinned Electron executable in the Flathub source-build track instead of assuming BaseApp supplies it.

## [1.5.0] - 2026-03-22

### Added
- Official Flatpak packaging assets, metadata, and build scripts under `packaging/flatpak/release/` for producing a sandboxed `.flatpak` bundle.

### Changed
- The release workflow now validates and publishes Flatpak artifacts alongside the existing `.AppImage` and `.deb` packages.
- Tray startup and global show or hide shortcut registration now degrade cleanly when sandboxed desktops or portal integrations do not expose those capabilities.

## [1.4.1] - 2026-03-21

### Changed
- Simplified Vimium-style hint generation around explicit ChatGPT DOM targets for faster, more reliable link hinting across the main conversation area, sidebar controls, and header actions.
- Fixed hint discovery after scrolling or sidebar layout changes so `f` and `F` rebuild targets for the current visible UI instead of using stale positions.
- Improved hint marker placement for cramped header controls and tightened activation handling for custom menu buttons such as the profile/settings menu.

## [1.4.0] - 2026-03-21

### Added
- Built-in Vimium-style keyboard navigation for the ChatGPT view, including `h`, `j`, `k`, `l`, `u`, `d`, `gg`, `G`, and `gi`.
- Link hint mode with `f` and `F` for keyboard-driven activation across the visible ChatGPT UI, including sidebar and chrome controls.

### Changed
- `Esc` now exits the active input/editor so navigation commands can resume immediately.
- Improved built-in keyboard navigation behavior to target the active scrollable view and focus the main prompt only when explicitly requested.
- Moved built-in Vimium-style navigation into a dedicated bundled page module and added a persisted on/off toggle in the app and tray menus.

## [1.3.1] - 2026-03-20

### Added
- `Hide`, `Refresh`, `Zoom`, `Save Settings`, `About`, and `Help` actions to the application menu and tray menu.
- A persisted `zoomFactor` setting in `~/.config/chatgpt-desktop/settings.json`.
- A simple About dialog that shows app, Node, V8, Chrome, and Electron versions.

### Changed
- Reuse the same lightweight menu action set in both the hidden app menu bar and the tray menu.
- Allow the current zoom level to be saved and restored across restarts.

## [1.3.0] - 2026-03-19

### Added
- A spellcheck toggle in the application menu.
- Persisted application settings under `~/.config/chatgpt-desktop/settings.json`, currently used for the spellcheck preference.
- A configurable global `showShortcut` setting for showing or hiding the app from anywhere.

### Changed
- Disable spellcheck by default and allow enabling it from the app menu.
- Apply the spellcheck setting immediately to the active ChatGPT input UI and keep it across restarts.
- Reuse the running instance on second launch and bring the window back through the same fast reveal path.
- Make the global shortcut behave as a focused-window hide toggle and otherwise reopen the app on the current display and workspace.

## [1.2.0] - 2026-03-19

### Added
- Refine the README description and add a short trust-oriented project preamble for users who prefer to inspect and build from source.
- Optional custom JavaScript support from `~/.config/chatgpt-desktop/scripts/`.
- Example customization files and script references under `resources/examples/`.

### Changed
- Limit external custom CSS loading to `~/.config/chatgpt-desktop/styles/custom.css`.
- Execute all user scripts in alphabetical order after page load and in-page navigation.
- Continue loading the app when a user script fails, while logging the script error to the console.

## [1.1.0] - 2026-03-18

### Added
- System tray integration with quick actions to show the app or quit.
- Global `Ctrl+Q` / `Cmd+Q` shortcut for explicit application exit.
- Optional CSS loading support for external or bundled UI customization.
- Automatic creation of config, style, and cache directories on first launch.

### Changed
- Updated the desktop wrapper to open ChatGPT with tray behavior instead of a window-only workflow.
- Improved window lifecycle handling so closing the window hides the app and keeps it available from the tray.
- Disabled Electron DevTools in the packaged app and applied startup flags for smoother runtime behavior.
- Renamed the package to `chatgpt-desktop` and bumped the application version to `1.1.0`.
- Refreshed project metadata in `README.md` and `LICENSE` to reflect current maintainer and credits.
- Moved the preferred user stylesheet location to `~/.config/chatgpt-desktop/styles/custom.css`.
- Stored persistent Electron profile data under `~/.local/share/chatgpt-desktop/` and crash dump data under `~/.cache/chatgpt-desktop/crashpad`.
- Prevented duplicate app launches by revealing the existing window instead of creating a second instance and tray icon.

## [1.0.0] - Initial release

### Added
- Initial Electron desktop wrapper for ChatGPT on Ubuntu/Linux.
- Basic application window with preload support and external link handling.
- Packaging setup with Electron and Electron Builder.

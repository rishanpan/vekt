<p align="center"><img src="icon.png" width="96" alt="Vekt logo"></p>

<h1 align="center">Vekt</h1>

<p align="center"><b>A fast, lightweight code editor with a Rust core.</b><br>
Monaco editing, built-in IntelliSense, VS Code-style extensions, a real terminal and Codemonkey AI in one Tauri app.</p>

<p align="center">
  <a href="https://github.com/rishanpan/vekt/releases/latest">Download</a> ·
  <a href="docs/usage.md">Usage</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/building.md">Building</a>
</p>

![Vekt demo: opening a Rust file, switching themes, the command palette and cargo run in the terminal](docs/demo.gif)

I wanted something that felt like VS Code when I'm editing, but that opens fast and doesn't ship another copy of Chromium. That's what Vekt is. File access, terminals, language servers, Git and key storage happen in Rust, and the UI runs in the webview your OS already ships with.

## Features

- **Monaco editor**: the same editing engine as VS Code, with multi-cursor, minimap, find/replace, split view, breadcrumbs and an outline
- **Built-in IntelliSense (LSP)**: bundled language servers for **Python** (Pyright), **TypeScript / JavaScript**, **JSON**, **HTML** and **CSS**, plus **Rust** via `rust-analyzer` when it is on your PATH — with diagnostics, completions, hover, go-to-definition and rename
- **VS Code-style Extensions**: browse and search **Open VSX** with Installed, Popular and Search tabs; click any extension to inspect its **README**, **Features**, **Changelog** and metadata; install, enable, disable or uninstall extensions directly from the sidebar. Supports colour themes, icon themes and extensions that contribute commands, completions and status items
- **Codemonkey AI panel**: model-agnostic coding assistant powered by **OpenRouter** with API keys stored in your OS keychain (never exposed to the editor webview). Reads and searches workspace files, proposes inline diffs you accept or reject per file, runs terminal commands only after you approve them, and supports Undo to revert files to before a turn — alongside inline ghost-text completions (`Tab` to accept, `Esc` to dismiss)
- **Proper syntax highlighting** through TextMate grammars (Shiki), loaded lazily per language, plus SystemVerilog/Verilog and LaTeX
- **Integrated terminal**: real PTYs via `portable-pty`, several sessions at once, and they keep running when you hide the panel
- **Run button / F5** runs the current file in a fresh terminal
- **Quick open, command palette and workspace search** (`Ctrl+P`, `Ctrl+Shift+P`)
- **Git status** in the explorer and a diff against `HEAD`
- **Built-in viewers** for images, PDFs and SQLite databases
- **7 built-in colour themes** and Material file icons (the default)
- **Session restore**: reopens your folder, tabs and layout
- Save is manual by default, and closing asks about unsaved files

| Terminal | Command palette |
|---|---|
| ![Terminal](docs/screenshots/terminal.png) | ![Command palette](docs/screenshots/command-palette.png) |

## Why Vekt over VS Code?

VS Code is built on [Electron](https://code.visualstudio.com/docs/supporting/faq), so every install bundles Chromium and Node.js and runs a main process, a renderer, an extension host and several helpers. Vekt is a [Tauri 2](https://v2.tauri.app/) app instead: a compiled Rust binary talking to the system webview (WebView2 on Windows, WebKitGTK on Linux).

Measured on the same Linux machine with the same small Rust project open:

| | **Vekt 0.2.0** | **VS Code 1.151.0** |
|---|---|---|
| Linux package (.deb, incl. bundled LSPs & agent) | **86.6 MiB** | 251 MiB |
| Time to window | **≤ 0.5 s** | 1–3 s |
| Memory after 12 s idle (RSS, all processes) | **~0.69 GB** | ~1.9 GB (10 processes) |

<sub>Measured on a Debian test machine (Xvfb at 1440×900, software rendering, no GPU), fresh profiles, no extensions, 3 runs each. Window time is polled in 0.5 s steps. RSS totals count shared pages more than once for both apps. Numbers on a real desktop with a GPU will differ, but the gap comes from the architecture.</sub>

To be fair about the trade-offs: VS Code has a far larger extension ecosystem, debug adapters and remote development. Vekt supports themes, icon themes and extensions that contribute commands, completions and status items, and clearly marks extensions that need webviews or debug adapters. If you want a fast editor with a real terminal, built-in LSP support and an optional AI side panel without Electron overhead, Vekt is the lighter option.

## Themes

Vekt ships with 7 built-in themes: VEKT Dark (the default), Dark Classic, Darcula Inspired, Rose Night, Paper Light, Warm Light and High Contrast. Switch with **Settings** (`Ctrl+,`) or by typing `Theme:` in the command palette. You can also install colour themes and icon packs from Open VSX. The file tree uses Material icons by default; Color and Minimal are still available in Settings.

| VEKT Dark | Dark Classic |
|---|---|
| ![VEKT Dark](docs/screenshots/themes/theme-vekt-dark.png) | ![Dark Classic](docs/screenshots/themes/theme-dark-classic.png) |

| Darcula Inspired | Rose Night |
|---|---|
| ![Darcula Inspired](docs/screenshots/themes/theme-darcula-inspired.png) | ![Rose Night](docs/screenshots/themes/theme-rose-night.png) |

| Paper Light | Warm Light |
|---|---|
| ![Paper Light](docs/screenshots/themes/theme-paper-light.png) | ![Warm Light](docs/screenshots/themes/theme-warm-light.png) |

| High Contrast | |
|---|---|
| ![High Contrast](docs/screenshots/themes/theme-high-contrast.png) | |

## Install

Grab the latest build from [Releases](https://github.com/rishanpan/vekt/releases/latest):

- **Debian/Ubuntu**: `sudo apt install ./Vekt_0.2.0_amd64.deb`
- **Windows 10/11**: build from source below or grab the NSIS installer when posted to Releases (needs WebView2, which Windows 11 already includes)

Bundled language servers (Pyright, TypeScript/JavaScript, JSON/HTML/CSS) and the extension host need Node.js on your `PATH`. Rust IntelliSense uses `rust-analyzer` from your `PATH`. To use Codemonkey, add an OpenRouter API key in **Settings → AI** (stored in your OS keychain).

## Build from source

You need Rust (stable), Node.js 22+ and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```bash
git clone https://github.com/rishanpan/vekt.git
cd vekt
npm install
npm run postinstall    # if npm skipped postinstall (prepares icons, LSPs, agent & extension host)
npm run tauri dev      # run in development
npm run tauri build    # build the installer
npm test               # unit tests
```

More detail in [docs/building.md](docs/building.md).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Quick open file |
| `Ctrl+Shift+P` | Command palette |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save all |
| `F5` | Run current file |
| `Ctrl+`` | Toggle terminal |
| `Ctrl+,` | Settings |

Full list in [docs/usage.md](docs/usage.md).

## Known issues

- Windows installers aren't code-signed, so SmartScreen may warn on first launch.
- Extensions that require VS Code webviews or debug adapters are not supported yet (themes, icon packs, commands, completions and status items work).
- Linux builds are `.deb` only: no AppImage or RPM yet, and no macOS build.
- On Linux desktops without an unlocked Secret Service keychain, saving an OpenRouter key requires an active keyring daemon (such as `gnome-keyring`).

More detail in [docs/known-issues.md](docs/known-issues.md).

## License

Apache-2.0 © Rishan Pancham. Third-party components keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

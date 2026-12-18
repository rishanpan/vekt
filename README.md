<p align="center"><img src="icon.png" width="96" alt="Vekt logo"></p>

<h1 align="center">Vekt</h1>

<p align="center"><b>A fast, lightweight code editor with a Rust core.</b><br>
Monaco editing, a real terminal and Python IntelliSense in an 11 MB installer.</p>

<p align="center">
  <a href="https://github.com/rishanpan/vekt/releases/latest">Download</a> ·
  <a href="docs/usage.md">Usage</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/building.md">Building</a>
</p>

![Vekt demo: opening a Rust file, switching themes, the command palette and cargo run in the terminal](docs/demo.gif)

I wanted something that felt like VS Code when I'm editing, but that opens instantly and doesn't eat a gigabyte of RAM. That's what Vekt is. The heavy lifting (file access, terminals, the language server and Git) happens in Rust, and the UI runs in the webview your OS already ships with, so there's no bundled copy of Chromium.

## Features

- **Monaco editor**: the same editing engine as VS Code, with multi-cursor, minimap, find/replace, split view, breadcrumbs and an outline
- **Proper syntax highlighting** through TextMate grammars (Shiki), loaded lazily per language, plus SystemVerilog/Verilog and LaTeX
- **IntelliSense** for Python, TypeScript, JavaScript, JSON, HTML and CSS from bundled language servers: diagnostics, hover, go-to-definition and rename, plus Rust through rust-analyzer when it is on your PATH
- **Integrated terminal**: real PTYs via `portable-pty`, several sessions at once, and they keep running when you hide the panel
- **Run button / F5** runs the current file in a fresh terminal
- **Quick open, command palette and workspace search** (Ctrl+P, Ctrl+Shift+P)
- **Git status** in the explorer and a diff against HEAD
- **Built-in viewers** for images, PDFs and SQLite databases
- **7 colour themes**, Material file icons (the default), and themes or icon packs from Open VSX (theme data only, no extension code ever runs)
- **Session restore**: reopens your folder, tabs and layout
- Save is manual by default, and closing asks about unsaved files

| Terminal | Command palette |
|---|---|
| ![Terminal](docs/screenshots/terminal.png) | ![Command palette](docs/screenshots/command-palette.png) |

## Why Vekt over VS Code?

VS Code is great, but it's built on [Electron](https://code.visualstudio.com/docs/supporting/faq), which means every install ships its own Chromium and Node.js runtime and runs a main process, a renderer, an extension host and several helpers. Vekt is a [Tauri 2](https://v2.tauri.app/) app instead: a single compiled Rust binary that talks to the system webview (WebView2 on Windows, WebKitGTK on Linux). Less to download, less to load, less sitting in memory.

I measured both on the same machine with the same small Rust project open:

| | **Vekt 0.2.0** | **VS Code 1.151.0** |
|---|---|---|
| Windows installer | **11.0 MB** (NSIS) | — |
| Linux package (.deb) | **13.6 MiB** | 251 MiB |
| Installed size (Linux) | **~40 MB** | ~1,000 MB |
| Time to window | **≤ 0.5 s** | 1–3 s |
| Memory after 12 s idle (RSS, all processes) | **~0.69 GB** | ~1.9 GB (10 processes) |

<sub>Measured on my Linux test machine (Debian, Xvfb at 1440×900, software rendering, no GPU), fresh profiles, no extensions, 3 runs each. Window time is polled in 0.5 s steps, so treat it as a rough number. RSS totals count shared pages more than once for both apps. Numbers on a real desktop with a GPU will be different (likely lower for both), but the gap comes from the architecture, not the setup.</sub>

To be fair about the trade-offs: VS Code has a far larger extension ecosystem and remote development. Vekt runs themes, icon themes and extensions that contribute commands, completions and status items, and refuses the ones that need webviews or debug adapters. If you mostly want a quick, good-looking editor with a terminal and real language support, Vekt is the lighter option.

## Themes

Vekt ships with 7 built-in themes: VEKT Dark (the default), Dark Classic, Darcula Inspired, Rose Night, Paper Light, Warm Light and High Contrast. Switch with **Settings** (Ctrl+,) or by typing `Theme:` in the command palette. You can also add colour themes from Open VSX. The file tree uses Material icons by default; Color and Minimal are still available in Settings.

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

- **Windows 10/11**: `Vekt_0.2.0_x64-setup.exe` (needs WebView2, which Windows 11 already has)
- **Debian/Ubuntu**: `sudo apt install ./Vekt_0.2.0_amd64.deb`

Python IntelliSense needs Node.js on your PATH (Pyright runs on Node), and Python itself if you want to run Python files.

## Build from source

You need Rust (stable), Node.js 22.12+ and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```bash
git clone https://github.com/rishanpan/vekt.git
cd vekt
npm install
node scripts/prepare-icons.mjs && node scripts/prepare-pyright.mjs   # if npm skipped postinstall
npm run tauri dev      # run in development
npm run tauri build    # build the installer
npm test               # unit tests
```

More detail in [docs/building.md](docs/building.md).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| Ctrl+P | Quick open file |
| Ctrl+Shift+P | Command palette |
| Ctrl+S / Ctrl+Shift+S | Save / Save all |
| F5 | Run current file |
| Ctrl+` | Toggle terminal |
| Ctrl+, | Settings |

Full list in [docs/usage.md](docs/usage.md).

## Known issues

- The Windows installer isn't code-signed, so SmartScreen may warn on first launch.
- Only Python gets language-server features (via Pyright, which needs Node.js on PATH). Other languages get highlighting only.
- Linux builds are .deb only: no AppImage or RPM yet, and no macOS build.

More detail in [docs/known-issues.md](docs/known-issues.md).

## License

Apache-2.0 © Rishan Pancham. Third-party components keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

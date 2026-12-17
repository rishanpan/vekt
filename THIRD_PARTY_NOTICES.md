# Third-party dependencies and provenance

- Monaco Editor (Microsoft; MIT): https://github.com/microsoft/monaco-editor — derived from the editor in Code - OSS. The full VS Code workbench is not redistributed here. Package license is provided by npm on install.
- Code - OSS (Microsoft; MIT): https://github.com/microsoft/vscode — architectural reference; no direct checkout or copied workbench files included.
- xterm.js and Fit addon (MIT): https://github.com/xtermjs/xterm.js — actual terminal UI dependencies.
- Material Icon Theme (MIT): https://github.com/material-extensions/vscode-material-icon-theme — original license retained in `licenses/`, script installs assets from package.
- PDF.js (Apache-2.0): https://github.com/mozilla/pdf.js
- Tauri (MIT/Apache-2.0): https://github.com/tauri-apps/tauri
- portable-pty: https://github.com/wezterm/wezterm
- rusqlite: https://github.com/rusqlite/rusqlite
- fflate (MIT): https://github.com/101arrowz/fflate
- A few modules (Monaco worker setup, terminal bridge, icon mapping) are ported from my earlier earlier editor project.

Dependencies are installed from npm/crates.io; this archive does not redistribute their compiled packages. Preserve the installed third-party licenses and notices when redistributing a binary. VS Code is a Microsoft product and its branding and Marketplace are not bundled. IntelliJ is a JetBrains product and its proprietary code and assets are not bundled.

v0.1.2 adds:
- Pyright (Microsoft, MIT): https://github.com/microsoft/pyright — local open-source Python language server, not Pylance. Pyright is copied from its installed npm distribution into generated application resources. Preserve its license and notices.
- Shiki (MIT): https://github.com/shikijs/shiki — lazy TextMate syntax tokenization with JavaScript regex engine. Includes grammar dependencies; retain their package notices and licenses when redistributing.
- Open VSX Registry: https://open-vsx.org/ — public third-party registry API; individual extensions have their own licensing and publisher terms. VEKT does not execute extension programs. Microsoft Marketplace and Pylance are not bundled.

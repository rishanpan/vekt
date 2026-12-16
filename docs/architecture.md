# Architecture

Vekt is a Tauri 2 app. The Rust side owns everything that touches the OS; the frontend is plain JavaScript bundled with Vite and rendered by the system webview.

```
src/                 frontend (Vite, no framework)
  app.js             workbench: explorer, tabs, panels, palette, settings
  editor.js          Monaco setup and workers, extra languages
  textmate.js        Shiki TextMate grammars plugged into Monaco
  lsp.js             LSP client for Pyright (diagnostics, hover, rename...)
  terminal.js        xterm.js sessions bound to native PTYs
  session.js         saves/restores the open folder, tabs and layout
  contributions.js   Open VSX themes and icon packs (data only)
  marketplace.js     Open VSX search
  themes.js          built-in colour themes
src-tauri/src/
  lib.rs             workspace + file commands, Git, SQLite viewer, run
  terminal.rs        PTY sessions (portable-pty)
  lsp.rs             spawns the bundled Pyright over stdio
```

## How the pieces talk

The frontend calls Rust through Tauri commands (`invoke`). Every file command goes through a scope check, so paths have to resolve inside the folder you opened. Files you open from outside the workspace get a separate key and only read/save access.

Terminals are real PTYs. Output is streamed back to xterm.js as raw bytes so multibyte characters split across reads still render correctly. Hiding the panel doesn't kill a session; the trash icon does.

Pyright is copied from `node_modules` into `src-tauri/resources/pyright` at install time and shipped with the app. Rust starts it with Node and pipes JSON-RPC over stdio to `lsp.js`.

Open VSX themes and icon themes are validated and stored as data. Vekt never runs extension code.

## Why Tauri and not Electron

Electron apps bundle Chromium and Node in every install. Tauri uses the webview that's already on the system and a compiled Rust backend, which is where the smaller installer and lower memory use come from.

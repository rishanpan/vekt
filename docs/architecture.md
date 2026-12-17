# Architecture

Vekt is a Tauri 2 app. The Rust side owns everything that touches the OS; the frontend is plain JavaScript bundled with Vite and rendered by the system webview.

```
src/                 frontend (Vite, no framework)
  app.js             workbench: explorer, tabs, panels, palette, settings
  editor.js          Monaco setup and workers, extra languages
  textmate.js        Shiki TextMate grammars plugged into Monaco
  lsp-manager.js     language clients: one server per language, providers per language
  lsp-servers.js     which server runs for a language, and where its program lives
  lsp-roots.js       project root detection and language server settings
  settings-ai.js     key, model and inline completion rows in Settings
  secrets-store.js   pure helpers for the key row
  terminal.js        xterm.js sessions bound to native PTYs
  session.js         saves/restores the open folder, tabs and layout
  contributions.js   Open VSX themes and icon packs (data only)
  marketplace.js     Open VSX search
  themes.js          built-in colour themes
src-tauri/src/
  lib.rs             workspace + file commands, Git, SQLite viewer, run
  terminal.rs        PTY sessions (portable-pty)
  lsp.rs             runs one language server per language over stdio
  secrets.rs         API keys in the OS keychain
  ai.rs              OpenRouter calls, made from Rust so the key never reaches the page
```

## How the pieces talk

The frontend calls Rust through Tauri commands (`invoke`). Every file command goes through a scope check, so paths have to resolve inside the folder you opened. Files you open from outside the workspace get a separate key and only read/save access.

Terminals are real PTYs. Output is streamed back to xterm.js as raw bytes so multibyte characters split across reads still render correctly. Hiding the panel doesn't kill a session; the trash icon does.

Language servers are copied from `node_modules` into `src-tauri/resources` at install time and shipped with the app: Pyright under `resources/pyright`, the TypeScript, HTML, CSS and JSON servers under `resources/lsp`. Rust starts each one with Node and relays JSON-RPC over stdio, one child process per language. Rust Analyzer, clangd and gopls are started from PATH when installed.

API keys live in the OS keychain through `secrets.rs`. The webview only passes a secret name; `ai.rs` reads the key and makes the request, so a script in the page cannot read it.

Open VSX themes and icon themes are validated and stored as data, and the command and keybinding lists of an installed extension are read from its manifest so they can appear in the palette.

## Why Tauri and not Electron

Electron apps bundle Chromium and Node in every install. Tauri uses the webview that's already on the system and a compiled Rust backend, which is where the smaller installer and lower memory use come from.

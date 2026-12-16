# VEKT IDE — v0.1.3

Windows-first Tauri 2 workbench using Microsoft Monaco, xterm.js, native portable-pty and the existing GWEN-derived integration. This release builds on VEKT 0.1.2; it is not a complete Code-OSS fork.

## Run and upgrade

1. Close the old VEKT and stop its development terminal. Extract this archive into a **new folder**. Do not copy old `node_modules`, `dist` or `src-tauri/target`.
2. Install Node.js 22.12+ (or a supported newer LTS), Rust stable, WebView2, Visual Studio Build Tools with Desktop development with C++ (MSVC and Windows SDK), if not already present.
3. Run `RUN-DEV.bat`, or `npm install` followed by `npm run tauri dev`. Postinstall prepares Material icons and packages Pyright resources. `npm run check:deps` validates the installed worker paths and new language dependencies.
4. Open your project if not restored. Python itself must be installed separately; set its executable in Settings > Languages · Python if it is not on PATH. The language server also requires Node on PATH, including in an installed build.
5. Run `VERIFY-WINDOWS.bat` to run dependency, unit, frontend and Rust checks. `BUILD-WINDOWS.bat` attempts the Windows NSIS installer. Complete the native acceptance checklist in QA.md before trusting the release with important work.

Existing project files are not moved or modified by this upgrade. Manual save remains the default. Ctrl+S saves; Ctrl+Shift+S saves all; F5 runs the supported current file; Ctrl+P opens files; Ctrl+Shift+P opens commands; Ctrl+, opens Settings. The top-right green play button runs supported files using a fresh PowerShell terminal. Close confirms unsaved files with Save All and Close / Discard and Close / Cancel.

## What's new in 0.1.3

- Open Editors and the workspace tree are independent, collapsible sections. Click the header or use Enter/Space when focused. Collapsing a section does not close files or affect unsaved changes.
- Section disclosure state is restored with the workspace across application restarts. Earlier session records default to expanded. Switching to a new workspace starts with expanded sections.
- Settings displays the product and release version, without implementation-stack labels. Preview and fallback messages use concise product-oriented wording. Third-party notices and functional dependency information remain in the technical documentation.

## What's new in 0.1.2

- Save indicators in Open Editors and the tab strip are synchronized after saves, edits and reverting to the saved value. Saves are still serialized and compare against disk content.
- Native close button and OS close request share a guarded close procedure; `core:window:allow-destroy` explicitly permits the final native operation. A failed save must leave the window open.
- Python language analysis via local open-source **Pyright**, not the proprietary Microsoft Pylance extension. The bridge implements stdio JSON-RPC, document sync, diagnostics, completion, hover, signature help, definition, references and rename. Rename is limited to already open models, and cross-file definition navigation is limited to the workspace or already opened models. Python analysis starts on workspace Python files; external files are not analyzed. The server is stopped on workspace switch or application close. No native LSP process was exercised in this environment.
- Shiki TextMate grammar adapter with richer token scope colors, lazy language loading, existing Monaco language services and fallback for unsupported grammars. Syntax grammars are not semantic analysis. Imported themes map supported token colors to Monaco; full theme fidelity, inherited and complex selectors are not guaranteed.
- Real public **Open VSX** registry search and VSIX retrieval (not Microsoft's VS Code Marketplace). Import compatible declarative themes and snippets, persist and remove contributions. Executable extension code, extension APIs, extension dependencies and arbitrary grammar contributions are not executed or loaded. The live network path is not yet verified.
- Compact grouped context menu using real Monaco actions and keybindings, with disabled unsupported actions, separators and keyboard navigation. New run affordance and interpreter-safe PowerShell command generation.
- Categorized searchable Settings in the editor surface, with persistent UI/editor preferences, Python executable/analysis setting and terminal profile.

## Retained features and scope

Actual Monaco editor, per-file models, two editor groups (same-model split), breadcrumbs, quick open, search, simple outline, Problems markers, 11 built-in color themes, 3 icon modes, native folder/file drop, workspace and tab restoration, native file CRUD, Git status and HEAD diff, native xterm/PTY (PowerShell/CMD), PDF.js viewing, image viewing, read-only SQLite tables. Language tokenization covers Monaco's registered languages and custom SystemVerilog and LaTeX fallbacks. Monaco workers support JS/TS, JSON, CSS and HTML; Python has the added Pyright integration. Other languages do not have a dedicated language server in this release.

Single-file runners: Python, JavaScript, Ruby, PowerShell, Bash, PHP, Lua, Go, and Java (installed runtimes required). For C/C++, Rust, HDL, TypeScript, multi-file build tasks and debugging, use the terminal; no debugger or task host yet. Existing terminal session limit applies. External files can be opened and saved but not run from the toolbar or restored on startup. Unsaved buffers and terminal sessions are not restored across app restarts. No internal drag-to-move, file watcher, advanced Git or multi-root project system. Deletion is permanent with confirmation. Viewers retain the existing file size limits (8 MiB text, 32 MiB viewer); SQLite is read-only. Third-party executable VS Code extensions need a compatible host that is not included.

## Preview and QA

Open `PREVIEW.html` in a browser to inspect the workbench. It uses sample files, sample terminal output and a read-only editor display; native functions require VEKT. The QA browser harness mocks Tauri and Monaco boundaries and the registry search result. It does not substitute for native Windows tests. `python scripts/make-preview.py` regenerates the preview; `python scripts/browser-qa.py` requires Python Playwright and Chromium (set CHROMIUM if needed). `npm test` runs dependency-free JS unit tests.

In this environment: 24/24 unit tests passed, JavaScript syntax checks passed, and Chromium UI/mocked IPC regressions passed. The npm registry is unreachable and Rust is unavailable, so no complete frontend or native build, real Pyright process, real TextMate execution or live registry request was verified. No installer is included; see QA.md for details.

## Provenance

Monaco and Tauri are actual dependencies. GWEN user-provided terminal and icon integration remains credited in source. No full Microsoft or JetBrains workbench or proprietary assets are redistributed. See THIRD_PARTY_NOTICES.md. VEKT's name has not received trademark clearance.

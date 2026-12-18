# Changelog

## 0.3.1
- Fixed Codemonkey stopping after announcing an edit without emitting a tool call: when an edit request ends with an unfulfilled promise or raw tool-call markup, Codemonkey now adapts/nudges it to actually apply the change
- Fixed Windows verbatim path prefixes (`\\?\`) leaking into Codemonkey commands, workspace paths, and LSP/agent tools
- Fixed the monospace font stack on Codemonkey command rows (`.agent-step-code`) so commands render in crisp monospace instead of falling back to a serif font
- Made local FIM ghost-text completion smoother and faster in both the editor and integrated terminal, preserving matching suggestions across keystrokes and adding subtle fade-in transitions
- Fixed a crash (`Cannot read properties of null (reading 'dir')`) when creating a new file or folder from the Explorer inline input

## 0.3.0
- Local ghost-text completion in the editor and the integrated terminal, powered by Qwen2.5-Coder running locally through llama.cpp: grey suggestions appear after you pause typing, Tab accepts and Escape dismisses
- Qwen2.5-Coder 1.5B is the default model, with 3B as an option. Models are an opt-in download from Settings > AI / Autocomplete, where you can also cancel or delete them and turn editor and terminal completion on or off separately
- A status bar pill shows the local completion state and opens its settings
- Local completion and OpenRouter inline completion are mutually exclusive, so only one suggests at a time

## 0.2.3
- Attach files to Codemonkey with the attach button, drag and drop, or by pasting an image: Markdown, PDF, CSV, PPTX, text, PNG, JPEG, SVG and other common files. Attachments show as removable chips, with thumbnails for images, above the prompt
- Attachments are prepared to keep token use low: large documents are cleaned up and capped, big CSVs keep the header, row count and the first and last rows, SVGs are minified, and images up to 1600 px and 1.5 MB are sent untouched while larger images are resized at high quality
- The Codemonkey header is now exactly as tall as the Explorer header and editor tab bar

## 0.2.2
- Fixed Codemonkey not opening when no folder is open: clicking either Codemonkey button showed an error instead of the panel. The editor is now loaded first, so the panel opens and closes normally on the welcome screen too
- Codemonkey shows its working steps as a Codex-style vertical timeline: file reads, searches, commands and thinking each get a compact single-line row with an icon on a thin rail, and edits show Edited <file> +N -M. Clicking a row expands the highlighted file, output or diff. Allow/Deny and Accept/Reject stay on the step
- A bar above the Codemonkey prompt shows how many files changed with the total +N -M, plus buttons to view or review the changes and accept all pending ones

## 0.2.1
- Added a Codemonkey button to the title bar, just left of the layout toggles, that opens and closes the panel like the activity bar button and stays in sync with it
- Extension details open as a full page in the editor area, with the Extensions list kept in the sidebar
- Codemonkey's icon is drawn in full, and its tool boxes and generated code blocks are syntax highlighted
- Windows NSIS installer (Vekt_0.2.1_x64-setup.exe) is published alongside the Debian package

## 0.2.0
- IntelliSense for TypeScript, JavaScript, JSON, HTML and CSS alongside Python, each in its own bundled language server
- Rust hover, completions and diagnostics via `rust-analyzer` when it is on your PATH, with a single stable server generation per language
- VS Code-style Extensions panel: Open VSX search, Popular and Installed tabs, extension detail view (README, Features, Changelog and metadata), Install, Enable/Disable and Uninstall, plus an extension host for commands, completions and status items
- Codemonkey AI side panel: model-agnostic via OpenRouter, reads and searches workspace files, proposes per-file inline diffs you accept or reject, and runs terminal commands only after approval
- Inline ghost-text completions: Tab accepts and Escape dismisses
- OpenRouter API keys are stored in the OS keychain and never exposed to the editor webview
- Undo after a Codemonkey edit restores files to before that turn, with the undo journal preserved across sessions

## 0.1.5
- Fixed Python completions: Vekt told Pyright it supports workspace folders, which made Pyright stall and never answer, so no suggestions appeared
- Word-based suggestions are on as a fallback, and the status bar says why the Python language server is not running
- The Windows installer uses the Vekt icon and branded sidebar and header images, and the app is named "Vekt"
- The icon.ico now includes 20x20 and 40x40 sizes
- Extensions panel lists colour themes and icon themes first, shows real icons, and installs themes and icon themes; extensions that run code are marked "Not supported in Vekt (runs code)"
- Rename (F2), New file and New folder use an inline input in the explorer; confirm and prompt dialogs are themed
- The trash folder is now .vekt-trash and is hidden from the explorer

## 0.1.4
- Material icon theme is now the default
- Linux and macOS: the terminal shell picker, tabs and Terminal menu list the real shells (your login shell first, then any installed bash, zsh, fish and sh) instead of "PowerShell" and "Command Prompt"

## 0.1.3
- Open Editors and the file tree are separate collapsible sections, and their state is restored with the workspace
- Settings shows the app version

## 0.1.2
- Save indicators in Open Editors and tabs stay in sync after saves, edits and reverts
- Pyright language server bundled for Python
- Shiki TextMate highlighting
- Open VSX themes and icon packs

## 0.1.1
- Compact workbench chrome, menus and settings

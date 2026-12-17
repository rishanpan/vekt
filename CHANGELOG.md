# Changelog

## 0.2.0
- IntelliSense for TypeScript, JavaScript, HTML, CSS and JSON next to Python, each in its own language server, with servers bundled in the app instead of downloaded
- Extensions that supply themes and snippets can be installed, and an extension host runs their commands and completions
- Codemonkey, a coding assistant in a side panel: it reads and searches your files, proposes edits as diffs you accept or reject, and runs shell commands only after you allow them
- Inline completions: the next line appears as grey text when you pause, Tab accepts it and Escape dismisses it
- The OpenRouter key is kept in the system keychain, and no key ever reaches the editor page
- Undo after a Codemonkey change restores the file as it was before that turn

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

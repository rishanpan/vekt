# Using Vekt

## Getting started

Open a folder with **File > Open Folder** or by dropping a folder onto the window. Vekt remembers the folder, open tabs and layout and restores them next time.

## Shortcuts

| Shortcut | Action |
|---|---|
| Ctrl+P | Quick open a file |
| Ctrl+Shift+P | Command palette |
| Ctrl+S | Save |
| Ctrl+Shift+S | Save all |
| F5 | Run the current file |
| Ctrl+` | Toggle the terminal |
| Ctrl+, | Settings |
| Ctrl+F / Ctrl+H | Find / replace (Monaco) |

The green play button in the top right does the same as F5 and runs the file in a fresh terminal.

## Terminal

Use **+** in the terminal panel to start a shell and the dropdown to pick which one. Several sessions can run at once. Closing the panel with X just hides it; the trash icon kills the selected process.

## Python

Python files get diagnostics, hover info, go-to-definition and rename from the bundled Pyright. Node.js must be on your PATH. If Python isn't on PATH, set the interpreter in **Settings > Languages > Python**.

## Themes and icons

Settings has 7 built-in themes and three icon modes. Material icons are the default. You can also install colour and icon themes from Open VSX through the Extensions view. Only theme data is installed.

## Saving

Saving is manual by default. When you close with unsaved files you get Save All and Close, Discard and Close, or Cancel.

## Known issues

See [known-issues.md](known-issues.md).

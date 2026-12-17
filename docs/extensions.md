# Extensions

Vekt installs VS Code packages in the VSIX format. Themes and icon themes are
data and always work. Packages that ship code run inside an extension host, with
a deliberately small part of the VS Code API. Everything below is the honest
picture of what works and what does not.

## How the host runs

- One Node process starts per workspace the first time an extension needs it.
  It loads every enabled extension from the app data folder and lets each one
  ask the page for things over a framed message channel.
- An extension activates when its `activationEvents` match: `*`,
  `onStartupFinished`, `onLanguage:<id>` and `onCommand:<id>`. `onDebug`,
  `workspaceContains` and `onView` are not implemented.
- An extension that throws during activation is deactivated and reported in the
  status bar. It is not restarted automatically.
- `console.log` from an extension goes to stderr, so it can never corrupt the
  protocol stream.

## API surface

Supported, in the order most extensions need it:

| Area | What works |
| --- | --- |
| `commands` | `registerCommand`, `executeCommand` for your own commands, `getCommands`. Your commands appear in the Command Palette as "Extension: <title>" |
| `window` | `showInformationMessage`, `showWarningMessage`, `showErrorMessage`, `showQuickPick`, `showInputBox`, `createOutputChannel`, `createStatusBarItem`, `setStatusBarMessage` |
| `workspace` | `workspaceFolders`, `rootPath`, `name`, `getConfiguration`, `asRelativePath`, `openTextDocument` for open files, `applyEdit` |
| `languages` | `registerCompletionItemProvider`, `registerHoverProvider`, `registerDocumentFormattingEditProvider`, `createDiagnosticCollection` |
| Types | `Uri`, `Position`, `Range`, `Selection`, `Location`, `TextEdit`, `WorkspaceEdit`, `CompletionItem`, `Diagnostic`, `ThemeColor`, `ThemeIcon`, `EventEmitter`, `Disposable` |
| Extension context | `subscriptions`, `globalState`, `workspaceState`, `extensionPath`, `extensionUri`, `asAbsolutePath` |
| `extensions` | `getExtension` and `all`, describing the extensions Vekt loaded |

Messages are shown as Vekt's own toast or dialog. Quick picks and input boxes
use the themed dialog, so an extension cannot draw inside the editor.

## Not supported

- Webviews (`createWebviewPanel`): there is no browser panel to host them.
- Notebooks, debug adapters, tasks, terminal API and source control providers.
- Tree views and custom editors. `registerTreeDataProvider` throws with a
  message saying so.
- Full `vscode.d.ts` parity, and all proposed APIs.
- `onStartupFinished` ordering guarantees: Vekt activates at startup but does
  not promise anything about the workspace being ready beyond the folder.
- Fonts, keybinding contexts, and `when` clauses beyond `onCommand`.
- Remote extension hosts. Vekt only runs local extensions.

## Compatibility, honestly

Extensions are best effort. The ones with themes, snippets, a handful of
commands, and simple completion or hover providers tend to work. Anything that
draws its own UI, drives a debugger or a terminal, or expects a workspace tree
will not. Community extensions are tested ad hoc, one package at a time; there is
no compatibility percentage and no promise that an extension listed as working
keeps working.

## Where things live

- Installed packages: `<app data>/extensions/<publisher>.<name>-<version>/`,
  with `package.json` and an `extension/` folder, the layout VS Code uses.
- Disabling an extension writes a `.disabled` marker in that folder.
- Extension state is stored per workspace in the app's local storage, keyed by
  extension ID, and survives restarts.

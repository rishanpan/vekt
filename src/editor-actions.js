// Supported direct Monaco commands; no fabricated VS Code extension actions.
export const editorMenuGroups = [
  [
    ["Go to Definition", "editor.action.revealDefinition", "F12"],
    ["Go to References", "editor.action.goToReferences", "Shift+F12"],
    ["Peek Definition", "editor.action.peekDefinition", "Alt+F12"],
    ["Find All References", "editor.action.referenceSearch.trigger", "Shift+Alt+F12"],
  ],
  [
    ["Rename Symbol", "editor.action.rename", "F2"],
    ["Change All Occurrences", "editor.action.changeAll", "Ctrl+F2"],
    ["Quick Fix", "editor.action.quickFix", "Ctrl+."],
    ["Format Document", "editor.action.formatDocument", "Shift+Alt+F"],
  ],
  [
    ["Cut", "editor.action.clipboardCutAction", "Ctrl+X"],
    ["Copy", "editor.action.clipboardCopyAction", "Ctrl+C"],
    ["Paste", "editor.action.clipboardPasteAction", "Ctrl+V"],
    ["Select All", "editor.action.selectAll", "Ctrl+A"],
  ],
  [["Command Palette", "vekt.palette", "Ctrl+Shift+P"]],
];
export function actionEnabled(editor, id) {
  if (id === "vekt.palette") return true;
  try {
    return !!editor.getAction(id)?.isSupported();
  } catch {
    return false;
  }
}
export const runners = {
  py: "python",
  rb: "ruby",
  js: "node",
  mjs: "node",
  cjs: "node",
  ps1: "powershell -File",
  sh: "bash",
  php: "php",
  lua: "lua",
  go: "go run",
  java: "java",
};
export function runCommand(path, pythonInterpreter = "") {
  const extension = path.split(".").at(-1).toLowerCase(),
    runner = runners[extension];
  if (!runner || /[\r\n\x00]/.test(path)) return null;
  if (extension === "py" && pythonInterpreter) {
    if (/[\r\n\x00]/.test(pythonInterpreter)) return null;
    return `& '${pythonInterpreter.replace(/'/g, "''")}' './${path.replace(/'/g, "''")}'\r`;
  }
  return `${runner} './${path.replace(/'/g, "''")}'\r`;
}

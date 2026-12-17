// Language servers ship as ordinary npm dependencies and are copied into the
// app's resources by scripts/prepare-lsp.mjs, because they have to run as Node
// programs with their own imports. The frontend only needs their program
// paths, which the Rust side resolves against the resource folder.
export const SERVERS = {
  python: { label: "Pyright", program: "../pyright/langserver.index.js", args: ["--stdio"] },
  typescript: {
    label: "TypeScript",
    program: "typescript-language-server/lib/cli.mjs",
    args: ["--stdio"],
  },
  javascript: {
    label: "TypeScript",
    program: "typescript-language-server/lib/cli.mjs",
    args: ["--stdio"],
  },
  html: {
    label: "HTML",
    program: "vscode-langservers-extracted/lib/html-language-server/node/htmlServerMain.js",
    args: ["--stdio"],
  },
  css: {
    label: "CSS",
    program: "vscode-langservers-extracted/lib/css-language-server/node/cssServerMain.js",
    args: ["--stdio"],
  },
  json: {
    label: "JSON",
    program: "vscode-langservers-extracted/lib/json-language-server/node/jsonServerMain.js",
    args: ["--stdio"],
  },
  // These are not bundled: they are found on PATH, or given a path in Settings.
  rust: { label: "rust-analyzer", program: "rust-analyzer", args: [], onPath: true },
  c: { label: "clangd", program: "clangd", args: [], onPath: true },
  cpp: { label: "clangd", program: "clangd", args: [], onPath: true },
  go: { label: "gopls", program: "gopls", args: [], onPath: true },
};

export function serverFor(languageId) {
  return SERVERS[languageId] || null;
}

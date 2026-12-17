// Copies the bundled language servers out of node_modules and into the app's
// resources. They run as ordinary Node programs, so they must stay unpacked
// and keep their relative imports and dependencies. Pyright has its own step
// and stays under resources/pyright.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const from = (path) => new URL("../node_modules/" + path, import.meta.url);
const to = (path) => new URL("../src-tauri/resources/lsp/" + path, import.meta.url);

const ENTRIES = [
  ["typescript", "typescript", true],
  ["typescript-language-server", "typescript-language-server", true],
  ["vscode-langservers-extracted", "vscode-langservers-extracted", true],
  // The language servers pull in these packages and rely on Node resolution
  // from their own folder, so they travel with them.
  ["core-js", "core-js", false],
  ["@vscode/l10n", "@vscode/l10n", false],
  ["jsonc-parser", "jsonc-parser", false],
  ["regenerator-runtime", "regenerator-runtime", false],
  ["request-light", "request-light", false],
  ["semver", "semver", false],
  ["vscode-css-languageservice", "vscode-css-languageservice", false],
  ["vscode-html-languageservice", "vscode-html-languageservice", false],
  ["vscode-json-languageservice", "vscode-json-languageservice", false],
  ["vscode-languageserver", "vscode-languageserver", false],
  ["vscode-languageserver-protocol", "vscode-languageserver-protocol", false],
  ["vscode-languageserver-textdocument", "vscode-languageserver-textdocument", false],
  ["vscode-languageserver-types", "vscode-languageserver-types", false],
  ["vscode-uri", "vscode-uri", false],
  ["vscode-nls", "vscode-nls", false],
];

// Transitive packages the bundled servers import at runtime. Only what the
// Python, TypeScript, HTML, CSS and JSON servers need ships here.
const EXTRA = [
  "vscode-json-languageservice",
  "vscode-nls",
  "vscode-languageserver",
  "vscode-languageserver-protocol",
  "vscode-languageserver-textdocument",
  "vscode-languageserver-types",
  "vscode-uri",
  "vscode-jsonrpc",
  "vscode-languageclient",
  "markdown-it",
  "entities",
  "linkify-it",
  "mdurl",
  "punycode.js",
  "uc.micro",
  "argparse",
];

const root = fileURLToPath(to(""));
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });

const seen = new Set();
function copyPackage(name) {
  if (seen.has(name)) return;
  seen.add(name);
  const source = fileURLToPath(from(name));
  if (!existsSync(join(source, "package.json"))) return;
  cpSync(source, fileURLToPath(to(name)), {
    recursive: true,
    dereference: true,
    filter: (path) => !/[\\/](test|tests|__tests__|\.github|docs?)[\\/]/.test(path),
  });
}

for (const [name, , required] of ENTRIES) {
  if (required && !existsSync(join(fileURLToPath(from(name)), "package.json")))
    throw Error(`Missing language server package: ${name}. Run npm install again.`);
  copyPackage(name);
}
for (const name of EXTRA) copyPackage(name);

// node_modules makes the copied servers resolve their dependencies locally,
// exactly as they do in a normal install.
rmSync(to("node_modules"), { recursive: true, force: true });
mkdirSync(to("node_modules"), { recursive: true });
for (const name of seen) {
  if (!existsSync(fileURLToPath(to(name)))) continue;
  const target = to("node_modules/" + name);
  mkdirSync(fileURLToPath(new URL(".", target)), { recursive: true });
  cpSync(fileURLToPath(to(name)), fileURLToPath(target), { recursive: true, dereference: true });
}

console.log("Prepared", seen.size, "language server packages in src-tauri/resources/lsp");

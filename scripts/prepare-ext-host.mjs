// Copies the extension host into the app resources with the JSON-RPC library
// it resolves at runtime. The Codemonkey sidecar has its own step, because it
// needs a full dependency tree rather than one package.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../src/ext-host/", import.meta.url));
const target = fileURLToPath(new URL("../src-tauri/resources/ext-host/", import.meta.url));
const jsonrpc = fileURLToPath(new URL("../node_modules/vscode-jsonrpc/", import.meta.url));

if (!existsSync(source)) throw Error("Missing src/ext-host");
if (!existsSync(jsonrpc)) throw Error("Missing vscode-jsonrpc. Run npm install again.");

rmSync(target, { recursive: true, force: true });
mkdirSync(target + "node_modules", { recursive: true });
cpSync(source, target, { recursive: true });
cpSync(jsonrpc, target + "node_modules/vscode-jsonrpc", { recursive: true });

console.log("Prepared the extension host");

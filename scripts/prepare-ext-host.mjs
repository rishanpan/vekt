// Copies the extension host into the app resources with the JSON-RPC library
// it resolves at runtime.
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

// Codemonkey needs the agent core at runtime, exactly as the language servers
// need theirs, so the sidecar ships with the package it imports.
const agent = fileURLToPath(new URL("../src/agent/", import.meta.url));
const agentTarget = fileURLToPath(new URL("../src-tauri/resources/agent/", import.meta.url));
const pi = fileURLToPath(new URL("../node_modules/@mariozechner/pi-coding-agent/", import.meta.url));
if (!existsSync(agent)) throw Error("Missing src/agent");
if (!existsSync(pi)) throw Error("Missing @mariozechner/pi-coding-agent. Run npm install again.");

rmSync(agentTarget, { recursive: true, force: true });
mkdirSync(agentTarget, { recursive: true });
cpSync(agent, agentTarget, { recursive: true });
// The wire module shared with the page and the installed agent core sit above
// the sidecar, so it can resolve both by path at runtime.
const resources = fileURLToPath(new URL("../src-tauri/resources/", import.meta.url));
const withoutBins = (path) => !/[\\/]\.bin[\\/]/u.test(path);
cpSync(fileURLToPath(new URL("../src/agent-wire.js", import.meta.url)), resources + "agent-wire.js");
mkdirSync(resources + "node_modules/@mariozechner", { recursive: true });
cpSync(pi, resources + "node_modules/@mariozechner/pi-coding-agent", {
  recursive: true,
  dereference: true,
  filter: withoutBins,
});
for (const dependency of ["pi-ai", "pi-agent-core", "pi-tui"]) {
  cpSync(
    fileURLToPath(new URL("../node_modules/@mariozechner/" + dependency + "/", import.meta.url)),
    resources + "node_modules/@mariozechner/" + dependency,
    { recursive: true, dereference: true, filter: withoutBins },
  );
}

console.log("Prepared the extension host and the Codemonkey sidecar");

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { createHost } = require("../src/ext-host/host.cjs");

/** A folder shaped like a published extension: main names a file without .js. */
function stubExtension() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vekt-ext-"));
  fs.mkdirSync(path.join(folder, "src"));
  fs.writeFileSync(
    path.join(folder, "src", "extension.js"),
    `const vscode = require("vscode");
const helper = require("./helper");
exports.activate = (context) => {
  context.subscriptions.push(
    vscode.commands.registerCommand("stub.say", (word) => helper.shout(word)),
  );
  return { helper: helper.value };
};
`,
  );
  fs.writeFileSync(
    path.join(folder, "src", "helper.js"),
    `const vscode = require("vscode");
exports.value = typeof vscode.window.createTextEditorDecorationType === "function";
exports.shout = (word) => String(word).toUpperCase();
`,
  );
  fs.writeFileSync(
    path.join(folder, "package.json"),
    JSON.stringify({
      name: "stub",
      publisher: "vekt",
      version: "1.0.0",
      main: "./src/extension",
      activationEvents: ["*"],
      contributes: {
        configuration: {
          properties: {
            "stub.pattern": { type: "string", default: "TODO" },
            "stub.keywords": { type: "array", description: "no default declared" },
          },
        },
      },
    }),
  );
  return folder;
}

test("a main without .js resolves and every file in the extension sees vscode", async () => {
  const folder = stubExtension();
  const sent = [];
  const host = createHost({ write: (text) => sent.push(text), version: "0.2.0" });
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  await host.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "extension/load",
    params: { id: "vekt.stub", folder, manifest },
  });
  const methods = sent.map((text) => text.split("\r\n\r\n")[1]).map((body) => JSON.parse(body));
  assert.ok(
    methods.some((m) => m.method === "extension/activated"),
    "the extension activates despite main having no .js",
  );
  assert.ok(
    methods.some((m) => m.method === "commands/register" && m.params.command === "stub.say"),
    "the command is registered with the page",
  );
  // A helper module two levels in resolved the shim too, so it exposes the decoration API.
  const exports = host.extensions.get("vekt.stub").exports;
  assert.equal(exports.helper, true);
});

test("a setting comes back with its declared default, and an array as an empty array", async () => {
  const folder = stubExtension();
  const host = createHost({ write: () => {}, version: "0.2.0" });
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  await host.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "extension/load",
    params: { id: "vekt.stub", folder, manifest },
  });
  const config = host.shim.api.workspace.getConfiguration("stub");
  assert.equal(config.get("pattern"), "TODO");
  assert.deepEqual(config.get("keywords"), []);
});

test("activation reports the version a language client gates on, not Vekt's own", async () => {
  const host = createHost({ write: () => {}, version: "0.2.0" });
  const [major, minor] = host.shim.api.version.split(".").map(Number);
  assert.ok(major >= 1 && minor >= 52, `expected a VS Code API version, got ${host.shim.api.version}`);
});

test("a section-less getConfiguration returns the namespace tree, as Error Lens reads it", async () => {
  const folder = stubExtension();
  // Error Lens asks getConfiguration().get("errorLens") and reads .enabled off it.
  fs.writeFileSync(
    path.join(folder, "package.json"),
    JSON.stringify({
      name: "stub",
      publisher: "vekt",
      version: "1.0.0",
      main: "./src/extension",
      activationEvents: ["*"],
      contributes: {
        configuration: {
          properties: {
            "lens.enabled": { type: "boolean", default: true },
            "lens.fontSize": { type: "string", default: "1em" },
          },
        },
      },
    }),
  );
  const host = createHost({ write: () => {}, version: "0.2.0" });
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  await host.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "extension/load",
    params: { id: "vekt.stub", folder, manifest },
  });
  const whole = host.shim.api.workspace.getConfiguration().get("lens");
  assert.equal(whole.enabled, true);
  assert.equal(whole.fontSize, "1em");
  assert.equal(host.shim.api.workspace.getConfiguration("lens").get("enabled"), true);
});

test("diagnostics the page feeds in can be read back and are announced", async () => {
  const host = createHost({ write: () => {}, version: "0.2.0" });
  const seen = [];
  host.shim.api.languages.onDidChangeDiagnostics((event) => seen.push(event.uris.length));
  const uri = host.shim.api.Uri.file("/tmp/a.py");
  host.receive(
    Buffer.from(
      (() => {
        const body = JSON.stringify({
          jsonrpc: "2.0",
          method: "diagnostics/feed",
          params: {
            entries: [
              {
                uri: uri.toString(),
                diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, message: "boom", severity: 0 }],
              },
            ],
          },
        });
        return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
      })(),
    ),
  );
  const found = host.shim.api.languages.getDiagnostics(uri);
  assert.equal(found.length, 1);
  assert.equal(found[0].message, "boom");
  assert.deepEqual(seen, [1]);
});

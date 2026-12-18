import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLanguageClients } from "../src/lsp-manager.js";

// A JSON-RPC id has to stay small. rust-analyzer parses an id into an i32 and
// drops any message whose id does not fit, with nothing on stdout, so the
// client sits out its timeout against a server that is running perfectly well.
// Vekt seeded ids from Date.now(), about 1.8e12, for every language.
const I32_MAX = 2 ** 31 - 1;

/**
 * Drives the real client through `attach`, which is the path a Rust file takes
 * when it opens. The transport records the frames the manager would send.
 */
async function startAndRecord() {
  const sent = [];
  const handlers = new Map();
  const clients = createLanguageClients({
    monaco: fakeMonaco(),
    invoke: async (name, args) => {
      if (name === "lsp_send") sent.push(args.message);
      if (name === "lsp_start") sent.generation = args.generation;
      return null;
    },
    listen: async (event, handler) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    status: () => {},
    uriFor: (path) => `file:///tmp/demo/${path}`,
    servers: { rust: { label: "rust-analyzer", program: "rust-analyzer", args: [] } },
    settings: () => ({}),
    exists: (path) => path === "Cargo.toml",
  });
  // start() waits for initialize, which never comes here. The frame it sent is
  // recorded before it settles, which is all this test needs. One attach only:
  // a second one cancels the pending start, because the manager takes a new
  // epoch for each attempt.
  await Promise.race([
    clients.attach(fakeModel()),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  return sent;
}

function fakeMonaco() {
  const provider = () => ({ dispose: () => {} });
  return {
    Uri: {
      parse: (value) => ({ fsPath: String(value).replace(/^file:\/\//, ""), toString: () => value }),
    },
    languages: {
      CompletionItemKind: new Proxy({}, { get: () => 0 }),
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      SymbolKind: new Proxy({}, { get: () => 0 }),
      registerCompletionItemProvider: provider,
      registerHoverProvider: provider,
      registerDefinitionProvider: provider,
      registerReferenceProvider: provider,
      registerDocumentSymbolProvider: provider,
      registerSignatureHelpProvider: provider,
      registerCodeActionProvider: provider,
      registerRenameProvider: provider,
      registerDocumentFormattingEditProvider: provider,
    },
    editor: { getModel: () => null, setModelMarkers: () => {} },
  };
}

function fakeModel() {
  return {
    uri: { toString: () => "file:///tmp/demo/src/main.rs" },
    getLanguageId: () => "rust",
    getVersionId: () => 1,
    getValue: () => "fn main() {}\n",
    getWordUntilPosition: () => ({ word: "", startColumn: 1, endColumn: 1 }),
    onDidChangeContent: () => ({ dispose: () => {} }),
    isDisposed: () => false,
  };
}

/** Runs one initialize frame against a real cargo project and reports the reply. */
function exerciseRealServer(message) {
  const binary = binaryPath();
  if (!binary) return null;
  const project = mkdtempSync(join(tmpdir(), "vekt-lsp-"));
  mkdirSync(join(project, "src"));
  writeFileSync(
    join(project, "Cargo.toml"),
    '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n',
  );
  writeFileSync(join(project, "src/main.rs"), "fn main() {\n    let v = vec![1, 2, 3];\n    v.\n}\n");
  const body = JSON.stringify({ ...message, params: { ...message.params, rootUri: `file://${project}/` } });
  const child = spawn(binary, [], { cwd: project, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  const reply = new Promise((resolve) => {
    let out = "";
    const timer = setTimeout(() => resolve({ answered: false, out }), 8000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes(`"id":${message.id},`) || out.includes(`"id":${message.id}}`)) {
        clearTimeout(timer);
        resolve({ answered: true, out });
      }
    });
  });
  return reply.finally(() => {
    child.kill();
    rmSync(project, { recursive: true, force: true });
  });
}

function binaryPath() {
  const found = spawnSync("sh", ["-c", "command -v rust-analyzer"], { encoding: "utf8" });
  const path = (found.stdout || "").trim();
  return found.status === 0 && path ? path : null;
}

const initialize = (id) => ({
  jsonrpc: "2.0",
  id,
  method: "initialize",
  params: {
    processId: null,
    rootUri: "file:///tmp/demo/",
    capabilities: {},
    clientInfo: { name: "VEKT", version: "0.2.0" },
  },
});

test("the client sends an initialize id small enough for an i32 server", async () => {
  const sent = await startAndRecord();
  const init = sent.find((m) => m.method === "initialize");
  assert.ok(init, "opening a Rust file must send initialize");
  assert.equal(typeof init.id, "number");
  assert.ok(init.id > 0, `ids start at 1, got ${init.id}`);
  assert.ok(init.id <= I32_MAX, `an id must fit in an i32, got ${init.id}`);
  // A Date.now() seed is the bug: it is far outside that range.
  assert.ok(Date.now() > I32_MAX, "Date.now() is out of range, which is why it cannot seed ids");
});

test("the generation token stays inside what the Rust side accepts", async () => {
  const sent = await startAndRecord();
  assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(sent.generation), `bad generation: ${sent.generation}`);
});

test("a real rust-analyzer answers a small id", async (t) => {
  const reply = await exerciseRealServer(initialize(1));
  if (!reply) return t.skip("rust-analyzer is not installed on this machine");
  assert.ok(reply.answered, "a server must answer initialize for id 1");
  assert.match(reply.out, /"capabilities"/);
});

// The regression that hid for three reports. Keep this test: it is the proof
// that an id from Date.now() is unanswerable, so a future refactor cannot
// quietly restore that seed.
test("an id taken from Date.now() gets no answer from the real server", async (t) => {
  const reply = await exerciseRealServer(initialize(Date.now()));
  if (!reply) return t.skip("rust-analyzer is not installed on this machine");
  assert.equal(reply.answered, false, "a large id is dropped in silence");
});

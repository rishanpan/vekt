import { test } from "node:test";
import assert from "node:assert/strict";
import { createLanguageClients } from "../src/lsp-manager.js";

// A minimal Monaco stand-in: it records the providers the manager registers, so
// a test can ask them what the editor would show.
function fakeMonaco() {
  const providers = [];
  const hovers = [];
  return {
    providers,
    hovers,
    monaco: {
      editor: { setModelMarkers: () => {} },
      languages: {
        CompletionItemKind: new Proxy({}, { get: () => 1 }),
        CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
        registerCompletionItemProvider: (_languageId, provider) => {
          providers.push(provider);
          return { dispose() {} };
        },
        registerHoverProvider: (_languageId, provider) => {
          hovers.push(provider);
          return { dispose() {} };
        },
      },
    },
  };
}

const model = (text) => ({
  uri: { toString: () => "file:///w/main.rs" },
  getLanguageId: () => "rust",
  getValue: () => text,
  getVersionId: () => 1,
  isDisposed: () => false,
  onDidChangeContent: () => ({ dispose() {} }),
  getWordUntilPosition: () => ({ word: "", startColumn: 1, endColumn: 1 }),
});

// Suggesting an identifier that happens to be in the buffer is not a language
// server result. Against a loaded rust-analyzer the word list answered with four
// entries labelled "word" and took the popup, while the server's 263 real items
// were never shown, so every user saw a working-looking completion of plain
// words. A language with a live server must be answered by that server alone.
test("a live language server is not shadowed by the word list", async () => {
  const { providers, monaco } = fakeMonaco();
  const text = "fn main() { let cargo = 1; let edition = 2; }";
  const live = model(text);
  // A server that answers every request, so the client reaches "ready" and the
  // file is open against it. Anything it sends for completion is the server's.
  let handler = null;
  const clients = createLanguageClients({
    monaco,
    invoke: async (command, args) => {
      if (command === "lsp_start") {
        setImmediate(() => handler?.({ payload: { lang: "rust", generation: args.generation,
          message: { jsonrpc: "2.0", id: 1, result: { capabilities: {} } } } }));
      }
      return { ok: true };
    },
    listen: async (name, fn) => { if (name === "vekt-lsp") handler = fn; return () => {}; },
    status: () => {},
    uriFor: () => "file:///w/",
    exists: () => true,
    settings: {},
    servers: { rust: { label: "rust-analyzer" } },
  });
  await clients.attach(live);
  const wordProvider = providers[0];
  const res = await wordProvider.provideCompletionItems(live, { lineNumber: 1, column: 1 });
  // With a server live the list is silent, whatever it happens to know.
  assert.deepEqual(res.suggestions, [], "the word list must not answer while a server is live");
  clients.dispose?.();
});

// The fallback exists for the case where no server can run, so it has to be
// populated in exactly that case. Returning before the file was recorded left
// the list empty then, which is the only time it is used.
test("the word list is populated when no server can start", async () => {
  const { providers, monaco } = fakeMonaco();
  const clients = createLanguageClients({
    monaco,
    invoke: async () => {
      throw new Error("Language server not found");
    },
    listen: async () => () => {},
    status: () => {},
    uriFor: () => "file:///w/",
    exists: () => true,
    settings: {},
    servers: { rust: { label: "rust-analyzer" } },
  });
  const text = "fn main() { let cargo = 1; let edition = 2; }";
  await clients.attach(model(text));
  const res = await providers[0].provideCompletionItems(model(text), { lineNumber: 1, column: 1 });
  const labels = res.suggestions.map((s) => s.label);
  assert.ok(labels.includes("cargo"), "words from the open file remain available without a server");
});
// The fallback exists for the case where no server can run, so it has to be
// populated in exactly that case. Returning before the file was recorded left
// the list empty then, which is the only time it is used.

// Three rust-analyzer processes appeared for a single file, each stopping after
// its initialize. Every start built a generation containing Date.now() and a
// ticket, so the registry's idempotence check compared it against the running
// server's and could never match: the next start always killed it and spawned
// another, and frames already in flight were dropped by the generation filter.
// A language must carry one generation, so a start can recognise itself.
test("a language keeps one generation across restarts", async () => {
  const { monaco } = fakeMonaco();
  const starts = [];
  const open = model("fn main() {}");
  monaco.editor.getModels = () => [open];
  const clients = createLanguageClients({
    monaco,
    invoke: async (command, args) => {
      if (command === "lsp_start") starts.push(args.generation);
      return { ok: true };
    },
    listen: async () => () => {},
    status: () => {},
    uriFor: () => "file:///w/",
    exists: () => true,
    settings: {},
    servers: { rust: { label: "rust-analyzer" } },
  });
  await clients.attach(open);
  // A workspace switch stops every server and attaches the open files again.
  await clients.restart();
  assert.ok(starts.length >= 2, `expected a second start, got ${starts.length}`);
  assert.equal(starts[0], starts[1], "the same language keeps one generation across starts");
});

// The listener accepts only the current generation. While a start minted a new
// token every time, a frame from the server that was actually running matched
// nothing and was dropped, which is how a server that had answered initialize
// went silent: its later replies never reached the manager and every request
// waited out its timeout.
test("a reply from the running server is accepted after a restart", async () => {
  const { monaco, hovers } = fakeMonaco();
  const open = model("fn main() {}");
  monaco.editor.getModels = () => [open];
  const handlers = [];
  let current = "";
  let nextId = 100;
  const clients = createLanguageClients({
    monaco,
    invoke: async (command, args) => {
      if (command === "lsp_start") current = args.generation;
      if (command === "lsp_send" && args.message?.method === "textDocument/hover") {
        // Reply using the generation the server was started with.
        const id = args.message.id;
        setImmediate(() => handlers.forEach((h) => h({ payload: { lang: "rust", generation: current,
          message: { jsonrpc: "2.0", id, result: { contents: "pong" } } } })));
      }
      if (command === "lsp_send" && args.message?.method === "initialize") {
        const id = args.message.id;
        setImmediate(() => handlers.forEach((h) => h({ payload: { lang: "rust", generation: args.generation,
          message: { jsonrpc: "2.0", id, result: { capabilities: { hoverProvider: true } } } } })));
      }
      return { ok: true };
    },
    listen: async (name, fn) => { if (name === "vekt-lsp") handlers.push(fn); return () => {}; },
    status: () => {},
    uriFor: () => "file:///w/",
    exists: () => true,
    settings: {},
    servers: { rust: { label: "rust-analyzer" } },
  });
  await clients.attach(open);
  await clients.restart();
  assert.ok(hovers.length > 0, "the server's hover provider is registered");
  // Any registered provider must reach the live server; a restart may add more.
  const hover = await hovers.at(-1).provideHover(open, { lineNumber: 1, column: 1 });
  assert.ok(hover, "a reply from the live server was accepted");
});

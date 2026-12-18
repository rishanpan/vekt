import { test } from "node:test";
import assert from "node:assert/strict";
import { createLanguageClients } from "../src/lsp-manager.js";

// A minimal Monaco stand-in: it records the providers the manager registers, so
// a test can ask them what the editor would show.
function fakeMonaco() {
  const providers = [];
  return {
    providers,
    monaco: {
      editor: { setModelMarkers: () => {} },
      languages: {
        CompletionItemKind: new Proxy({}, { get: () => 1 }),
        CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
        registerCompletionItemProvider: (_languageId, provider) => {
          providers.push(provider);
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

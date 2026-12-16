import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runCommand, actionEnabled, editorMenuGroups } from "../src/editor-actions.js";
import { registryUrl, searchRegistry, downloadContribution } from "../src/marketplace.js";
import {
  cleanTheme,
  cleanSnippets,
  loadContributions,
  saveContributions,
} from "../src/contributions.js";
import { scopeFor } from "../src/textmate.js";
import { createPythonClient } from "../src/lsp.js";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("safe single-file runner: PowerShell quoting, explicit interpreter and unsupported files", () => {
  assert.equal(runCommand("src/it's mine.py"), "python './src/it''s mine.py'\r");
  assert.equal(
    runCommand("a.py", "C:\\User's Files\\python.exe"),
    "& 'C:\\User''s Files\\python.exe' './a.py'\r",
  );
  assert.equal(runCommand("a.go"), "go run './a.go'\r");
  assert.equal(runCommand("a.sv"), null);
  assert.equal(runCommand("a\n.py"), null);
  assert.equal(runCommand("a.py", "bad\npath"), null);
});
test("editor context menu enables real supported actions only", () => {
  const editor = {
    getAction: (id) => (id === "editor.action.rename" ? { isSupported: () => true } : null),
  };
  assert(actionEnabled(editor, "editor.action.rename"));
  assert(!actionEnabled(editor, "editor.action.quickFix"));
  assert(actionEnabled(editor, "vekt.palette"));
  assert.equal(editorMenuGroups.length, 4);
  assert(editorMenuGroups.flat().some((x) => x[0] === "Go to Definition"));
});
test("registry URLs reject lookalike domains and non-API endpoints", () => {
  assert.equal(registryUrl("/api/foo/bar"), "https://open-vsx.org/api/foo/bar");
  assert.equal(
    registryUrl("https://openvsxorg.blob.core.windows.net/resources/test/a.vsix"),
    "https://openvsxorg.blob.core.windows.net/resources/test/a.vsix",
  );
  for (const url of [
    "http://open-vsx.org/api/x",
    "https://open-vsx.org.evil/api/x",
    "https://open-vsx.org/login",
    "https://openvsxorg.blob.core.windows.net/other",
  ])
    assert.throws(() => registryUrl(url));
});
test("Open VSX search builds real encoded query and maps returned data", async () => {
  let requested;
  const results = await searchRegistry("Python & Ruby", {
    fetcher: async (url) => {
      requested = new URL(url);
      return new Response(
        JSON.stringify({
          extensions: [
            {
              namespace: "pub",
              name: "theme",
              displayName: "Theme",
              description: "Desc",
              version: "1",
              downloadCount: 42,
              files: { download: "/api/pub/theme/1/file/a.vsix" },
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(requested.hostname, "open-vsx.org");
  assert.equal(requested.searchParams.get("query"), "Python & Ruby");
  assert.equal(results[0].id, "pub.theme");
  assert.equal(results[0].downloads, 42);
});
test("Open VSX downloader checks metadata and blocks oversized packages", async () => {
  const item = { id: "pub.theme", namespace: "pub", name: "theme" };
  let calls = 0;
  const file = await downloadContribution(item, {
    fetcher: async () =>
      ++calls === 1
        ? new Response(JSON.stringify({ files: { download: "/api/pub/theme/1/file/a.vsix" } }))
        : new Response("vsix"),
  });
  assert.equal(file.name, "pub.theme.vsix");
  assert.equal(await file.text(), "vsix");
  await assert.rejects(
    () =>
      downloadContribution(
        { ...item, download: "/api/pub/theme/1/file/a.vsix" },
        {
          fetcher: async () =>
            new Response("x", { headers: { "content-length": String(21 * 1024 * 1024) } }),
        },
      ),
    /exceeds/,
  );
});
test("theme scopes retain specificity and invalid colors/styles are removed", () => {
  const a = cleanTheme(
    {
      type: "dark",
      tokenColors: [
        {
          scope: "entity.name.function.python,invalid selector",
          settings: { foreground: "#123456", fontStyle: "italic bogus" },
        },
        { scope: "comment", settings: { foreground: "bad" } },
      ],
      colors: { "editor.background": "#111111", "editor.foreground": "bad" },
    },
    "Sample",
  );
  assert.deepEqual(a.rules, [
    { token: "entity.name.function.python", foreground: "123456", fontStyle: "italic" },
  ]);
  assert.deepEqual(a.colors, { "editor.background": "#111111" });
});
test("snippets preserve placeholders and persistence is bounded", () => {
  const a = cleanSnippets(
    { test: { prefix: ["test", "t"], body: ["print(${1:value})", "$0"] } },
    "Example",
    "python",
  );
  assert.equal(a.items.length, 2);
  assert.equal(a.items[0].body, "print(${1:value})\n$0");
  const map = new Map(),
    storage = { getItem: (k) => map.get(k), setItem: (k, v) => map.set(k, v) };
  const list = [{ id: "p.x", name: "X", assets: [a] }];
  saveContributions(storage, list);
  assert.deepEqual(loadContributions(storage), list);
  assert.throws(
    () => saveContributions(storage, [{ value: "x".repeat(1_500_001) }]),
    /storage is full/,
  );
});
test("TextMate adapter uses real innermost useful grammar scope", () => {
  assert.equal(
    scopeFor(["source.python", "meta.function.python", "entity.name.function.python"]),
    "entity.name.function.python",
  );
  assert.equal(
    scopeFor(["source.python", "string.quoted.double.python", "meta.format.python"]),
    "string.quoted.double.python",
  );
  assert.equal(scopeFor(["source.python", "meta.function.python"]), "");
});
test("close permission, close dialog, and dual dirty-indicator synchronization wired in source", () => {
  const cap = JSON.parse(read("src-tauri/capabilities/default.json"));
  assert(cap.permissions.includes("core:window:allow-destroy"));
  const js = read("src/app.js");
  assert.match(js, /await win\.destroy\(\)/);
  assert.match(js, /win\.onCloseRequested\(e=>\{e\.preventDefault\(\)/);
  assert.match(js, /f\.dirty=.*?syncDirty\(f\.path\)/);
  assert.match(read("index.html"), /id="close-dialog"/);
  assert.match(read("index.html"), /id="run-active"/);
});
// Actual JSON-RPC frontend contract, with a deterministic fake server. This
// does not substitute for launching the installed Pyright process.
test("Pyright client initializes, synchronizes edits, publishes diagnostics, completes and stops", async () => {
  const events = new Map(),
    calls = [],
    providers = {},
    markers = [],
    status = [];
  let version = 1,
    text = "a = 1",
    change = () => {},
    generation;
  const uri = { toString: () => "file:///workspace/a.py" };
  const model = {
    uri,
    getLanguageId: () => "python",
    getVersionId: () => version,
    getValue: () => text,
    onDidChangeContent: (fn) => {
      change = fn;
      return {
        dispose() {
          change = () => {};
        },
      };
    },
    isDisposed: () => false,
    getWordUntilPosition: () => ({ startColumn: 1, endColumn: 2 }),
  };
  const langs = {
    CompletionItemKind: { Text: 18, Function: 1 },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
  };
  for (const name of [
    "CompletionItem",
    "Hover",
    "Definition",
    "Reference",
    "SignatureHelp",
    "Rename",
  ])
    langs["register" + name + "Provider"] = (_, p) => {
      providers[name] = p;
      return { dispose() {} };
    };
  const emit = (message) => events.get("vekt-lsp")?.({ payload: { generation, message } });
  const client = createPythonClient({
    monaco: {
      languages: langs,
      Uri: { parse: (x) => x },
      editor: { setModelMarkers: (model, owner, m) => markers.push(m), getModel: () => model },
    },
    listen: async (name, cb) => {
      events.set(name, cb);
      return () => events.delete(name);
    },
    status: (x) => status.push(x),
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "lsp_start") generation = args.generation;
      if (cmd === "lsp_send") {
        const m = args.message;
        if (m.id !== undefined && m.method === "initialize")
          queueMicrotask(() => emit({ jsonrpc: "2.0", id: m.id, result: { capabilities: {} } }));
        if (m.id !== undefined && m.method === "textDocument/completion")
          queueMicrotask(() =>
            emit({
              jsonrpc: "2.0",
              id: m.id,
              result: { items: [{ label: "abs", kind: 3 }], isIncomplete: false },
            }),
          );
      }
    },
  });
  await client.attach(model, "file:///workspace");
  assert(status.includes("Pyright: ready"));
  assert(calls.some((c) => c.args?.message?.method === "textDocument/didOpen"));
  version++;
  text = 'a = "x"';
  change();
  const result = await providers.CompletionItem.provideCompletionItems(model, {
    lineNumber: 1,
    column: 2,
  });
  assert.equal(result.suggestions[0].label, "abs");
  assert.equal(result.suggestions[0].kind, 1);
  assert(
    calls.some(
      (c) =>
        c.args?.message?.method === "textDocument/didChange" &&
        c.args.message.params.contentChanges[0].text === text,
    ),
  );
  emit({
    method: "textDocument/publishDiagnostics",
    params: {
      uri: uri.toString(),
      version,
      diagnostics: [
        {
          message: "Test diagnostic",
          severity: 1,
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        },
      ],
    },
  });
  assert.equal(markers.at(-1)[0].message, "Test diagnostic");
  await client.detach(model);
  assert.deepEqual(markers.at(-1), []);
  await client.stop();
  assert(calls.some((c) => c.cmd === "lsp_stop"));
});

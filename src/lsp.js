// Talks to Pyright over stdio via the Rust side.
let serial = Date.now();
const rangeOf = (r) => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});
const positionOf = (p) => ({ line: p.lineNumber - 1, character: p.column - 1 });
export function createPythonClient({ monaco: m, invoke, listen, status, interpreter = () => "" }) {
  let serverReady = false;
  // Fallback when Pyright is not running: suggest words from the open Python files.
  m.languages.registerCompletionItemProvider("python", {
    triggerCharacters: ["."],
    provideCompletionItems(model, pos) {
      if (serverReady) return { suggestions: [] };
      const word = model.getWordUntilPosition(pos);
      const range = {
        startLineNumber: pos.lineNumber,
        endLineNumber: pos.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const words = new Set();
      for (const other of m.editor.getModels()) {
        if (other.getLanguageId() !== "python") continue;
        for (const w of other.getValue().match(/[A-Za-z_]\w{1,}/g) || []) words.add(w);
      }
      words.delete(word.word);
      return {
        suggestions: [...words].slice(0, 500).map((w) => ({
          label: w,
          kind: m.languages.CompletionItemKind.Text,
          insertText: w,
          range,
          detail: "word",
        })),
      };
    },
  });
  let connection = null,
    starting = null,
    epoch = 0,
    sequence = 0,
    docs = new Map(),
    pending = new Map(),
    providers = [],
    subscriptions = [],
    sendQueue = Promise.resolve();
  const send = (c, message) => {
    const job = sendQueue
      .catch(() => {})
      .then(() => invoke("lsp_send", { generation: c.id, message }));
    sendQueue = job;
    return job;
  };
  const notify = (c, method, params) => send(c, { jsonrpc: "2.0", method, params });
  function request(c, method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Pyright request timed out"));
      }, 12000);
      pending.set(id, { resolve, reject, timer });
      send(c, { jsonrpc: "2.0", id, method, params }).catch((e) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      });
    });
  }
  function reply(c, msg) {
    if (connection !== c) return;
    if (msg.method && msg.id !== undefined) {
      let result = null;
      if (msg.method === "workspace/configuration")
        result = (msg.params?.items || []).map((x) =>
          x.section === "python.analysis"
            ? {
                typeCheckingMode: "basic",
                diagnosticMode: "openFilesOnly",
                autoSearchPaths: true,
                useLibraryCodeForTypes: true,
              }
            : x.section === "python"
              ? {
                  analysis: { typeCheckingMode: "basic" },
                  ...(interpreter() ? { pythonPath: interpreter() } : {}),
                }
              : {},
        );
      else if (msg.method === "workspace/workspaceFolders")
        result = [{ uri: c.root, name: "Workspace" }];
      else if (msg.method === "workspace/applyEdit")
        result = { applied: false, failureReason: "Server-initiated writes are disabled" };
      send(c, { jsonrpc: "2.0", id: msg.id, result }).catch(() => {});
      return;
    }
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      msg.error ? p.reject(Error(msg.error.message || "Pyright error")) : p.resolve(msg.result);
      return;
    }
    if (msg.method === "textDocument/publishDiagnostics") {
      const d = msg.params,
        entry = docs.get(d.uri);
      if (
        !entry ||
        entry.model.isDisposed?.() ||
        (d.version != null && d.version !== entry.model.getVersionId())
      )
        return;
      m.editor.setModelMarkers(
        entry.model,
        "pyright",
        (d.diagnostics || []).map((x) => ({
          ...rangeOf(x.range),
          message: x.message,
          severity: { 1: 8, 2: 4, 3: 2, 4: 1 }[x.severity] || 4,
          source: "Pyright",
          code: String(x.code ?? ""),
        })),
      );
    }
  }
  const uri = (model) => model.uri.toString();
  async function start(root) {
    if (!root) throw Error("Open a workspace for Python analysis");
    if (connection?.ready && connection.root === root) return connection;
    if (starting) return starting;
    const ticket = epoch;
    starting = (async () => {
      const c = { id: ++serial, root, ready: false };
      connection = c;
      status("Pyright: starting");
      try {
        const sub = await listen("vekt-lsp", (e) => {
          if (e.payload.generation === c.id) reply(c, e.payload.message);
        });
        if (ticket !== epoch) {
          sub();
          throw Error("Pyright start cancelled");
        }
        subscriptions.push(sub);
        const ex = await listen("vekt-lsp-exit", (e) => {
          if (e.payload === c.id && connection === c) {
            serverReady = false;
            status("Python language server not running (stopped). Word suggestions only.");
            stop().catch(() => {});
          }
        });
        if (ticket !== epoch) {
          ex();
          throw Error("Pyright start cancelled");
        }
        subscriptions.push(ex);
        await invoke("lsp_start", { generation: c.id });
        if (ticket !== epoch) {
          await invoke("lsp_stop", { generation: c.id });
          throw Error("Pyright start cancelled");
        }
        await request(c, "initialize", {
          processId: null,
          rootUri: root,
          workspaceFolders: [{ uri: root, name: "Workspace" }],
          capabilities: {
            // Do not advertise workspaceFolders: Pyright then stalls and never answers requests.
            workspace: { configuration: true },
            textDocument: {
              completion: {
                completionItem: { snippetSupport: true, documentationFormat: ["plaintext"] },
              },
              hover: { contentFormat: ["plaintext", "markdown"] },
              publishDiagnostics: { versionSupport: true },
              definition: { linkSupport: true },
            },
          },
          clientInfo: { name: "VEKT", version: "0.1.2" },
        });
        if (ticket !== epoch) throw Error("Pyright start cancelled");
        await notify(c, "initialized", {});
        c.ready = true;
        serverReady = true;
        status("Pyright: ready");
        return c;
      } catch (e) {
        if (connection === c) {
          status("Pyright: " + e.message);
          await stop();
        }
        throw e;
      }
    })();
    try {
      return await starting;
    } finally {
      if (ticket === epoch) starting = null;
    }
  }
  async function attach(model, root) {
    if (model.getLanguageId() !== "python") return;
    const key = uri(model);
    if (docs.has(key)) return;
    const c = await start(root);
    if (connection !== c || model.isDisposed?.() || docs.has(key)) return;
    const entry = { model, listener: null, timer: null };
    docs.set(key, entry);
    const sync = () =>
      notify(c, "textDocument/didChange", {
        textDocument: { uri: key, version: model.getVersionId() },
        contentChanges: [{ text: model.getValue() }],
      });
    const opened = notify(c, "textDocument/didOpen", {
      textDocument: {
        uri: key,
        languageId: "python",
        version: model.getVersionId(),
        text: model.getValue(),
      },
    });
    entry.listener = model.onDidChangeContent(() => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = null;
        sync().catch(() => {});
      }, 120);
    });
    entry.flush = () => {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
        return sync();
      }
      return Promise.resolve();
    };
    await opened;
  }
  async function detach(model) {
    if (!model) return;
    const key = uri(model),
      d = docs.get(key);
    if (!d) return;
    docs.delete(key);
    clearTimeout(d.timer);
    d.listener?.dispose();
    m.editor.setModelMarkers(model, "pyright", []);
    if (connection?.ready)
      await notify(connection, "textDocument/didClose", { textDocument: { uri: key } }).catch(
        () => {},
      );
  }
  async function stop() {
    epoch++;
    const c = connection;
    connection = null;
    starting = null;
    for (const d of docs.values()) {
      clearTimeout(d.timer);
      d.listener?.dispose();
      if (!d.model.isDisposed?.()) m.editor.setModelMarkers(d.model, "pyright", []);
    }
    docs.clear();
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("Pyright stopped"));
    }
    pending.clear();
    for (const sub of subscriptions.splice(0)) sub();
    if (c) await invoke("lsp_stop", { generation: c.id }).catch(() => {});
  }
  async function call(model, pos, method, extra = {}) {
    const c = connection,
      d = docs.get(uri(model));
    if (!c?.ready || !d) return null;
    try {
      await d.flush?.();
      return await request(c, method, {
        textDocument: { uri: uri(model) },
        position: positionOf(pos),
        ...extra,
      });
    } catch (e) {
      if (connection === c) status("Pyright: " + e.message);
      return null;
    }
  }
  const location = (x) => ({
    uri: m.Uri.parse(x.targetUri || x.uri),
    range: rangeOf(x.targetSelectionRange || x.range),
  });
  const locations = (x) => (x ? (Array.isArray(x) ? x : [x]).map(location) : []);
  const md = (x) => (typeof x === "string" ? x : x?.value || "");
  providers.push(
    m.languages.registerCompletionItemProvider("python", {
      triggerCharacters: ["."],
      async provideCompletionItems(model, pos) {
        const res = await call(model, pos, "textDocument/completion", {
          context: { triggerKind: 1 },
        });
        const word = model.getWordUntilPosition(pos),
          defaultRange = {
            startLineNumber: pos.lineNumber,
            endLineNumber: pos.lineNumber,
            startColumn: word.startColumn,
            endColumn: word.endColumn,
          };
        return {
          suggestions: (Array.isArray(res) ? res : res?.items || []).map((x) => ({
            label: x.label,
            kind:
              m.languages.CompletionItemKind[
                {
                  1: "Text",
                  2: "Method",
                  3: "Function",
                  4: "Constructor",
                  5: "Field",
                  6: "Variable",
                  7: "Class",
                  8: "Interface",
                  9: "Module",
                  10: "Property",
                  11: "Unit",
                  12: "Value",
                  13: "Enum",
                  14: "Keyword",
                  15: "Snippet",
                  16: "Color",
                  17: "File",
                  18: "Reference",
                  19: "Folder",
                  20: "EnumMember",
                  21: "Constant",
                  22: "Struct",
                  23: "Event",
                  24: "Operator",
                  25: "TypeParameter",
                }[x.kind]
              ] ?? m.languages.CompletionItemKind.Text,
            detail: x.detail,
            documentation: md(x.documentation),
            insertText: x.textEdit?.newText || x.insertText || x.label,
            insertTextRules:
              x.insertTextFormat === 2
                ? m.languages.CompletionItemInsertTextRule.InsertAsSnippet
                : 0,
            range: x.textEdit?.range
              ? rangeOf(x.textEdit.range)
              : x.textEdit?.insert && x.textEdit?.replace
                ? { insert: rangeOf(x.textEdit.insert), replace: rangeOf(x.textEdit.replace) }
                : defaultRange,
            sortText: x.sortText,
            filterText: x.filterText,
            additionalTextEdits: x.additionalTextEdits?.map((e) => ({
              range: rangeOf(e.range),
              text: e.newText,
            })),
          })),
          incomplete: res?.isIncomplete || false,
        };
      },
    }),
  );
  providers.push(
    m.languages.registerHoverProvider("python", {
      async provideHover(model, pos) {
        const x = await call(model, pos, "textDocument/hover");
        if (!x) return null;
        return {
          contents: (Array.isArray(x.contents) ? x.contents : [x.contents]).map((v) => ({
            value: md(v),
          })),
          range: x.range && rangeOf(x.range),
        };
      },
    }),
  );
  providers.push(
    m.languages.registerDefinitionProvider("python", {
      async provideDefinition(model, pos) {
        return locations(await call(model, pos, "textDocument/definition"));
      },
    }),
  );
  providers.push(
    m.languages.registerReferenceProvider("python", {
      async provideReferences(model, pos, context) {
        return locations(
          await call(model, pos, "textDocument/references", {
            context: { includeDeclaration: context.includeDeclaration },
          }),
        );
      },
    }),
  );
  providers.push(
    m.languages.registerSignatureHelpProvider("python", {
      signatureHelpTriggerCharacters: ["(", ","],
      async provideSignatureHelp(model, pos) {
        const x = await call(model, pos, "textDocument/signatureHelp");
        if (!x) return null;
        return {
          value: {
            ...x,
            signatures: x.signatures.map((s) => ({
              ...s,
              documentation: md(s.documentation),
              parameters: (s.parameters || []).map((p) => ({
                ...p,
                documentation: md(p.documentation),
              })),
            })),
          },
          dispose() {},
        };
      },
    }),
  );
  // Refactoring is limited to already open models, so no silent edits to closed or external files.
  providers.push(
    m.languages.registerRenameProvider("python", {
      async provideRenameEdits(model, pos, newName) {
        const x = await call(model, pos, "textDocument/rename", { newName });
        if (!x) return { edits: [], rejectReason: "Pyright did not return rename edits" };
        const edits = [];
        const changes =
          x.documentChanges ||
          Object.entries(x.changes || {}).map(([uri, edits]) => ({ textDocument: { uri }, edits }));
        for (const c of changes) {
          const target = c.textDocument && m.editor.getModel(m.Uri.parse(c.textDocument.uri));
          if (!target)
            return { edits: [], rejectReason: "Open every affected file before renaming" };
          for (const e of c.edits || [])
            edits.push({
              resource: target.uri,
              versionId: target.getVersionId(),
              textEdit: { range: rangeOf(e.range), text: e.newText },
            });
        }
        return { edits };
      },
    }),
  );
  return {
    attach,
    detach,
    stop,
    dispose() {
      for (const p of providers) p.dispose();
      return stop();
    },
  };
}

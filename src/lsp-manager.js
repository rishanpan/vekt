// One language client per language id, driven by the Rust relay. Providers are
// registered once per language, so opening files can never duplicate them.

import { enabledFor, overrideFor, settingKey, detectRoot } from "./lsp-roots.js";

const KIND_NAMES = [
  "Text",
  "Method",
  "Function",
  "Constructor",
  "Field",
  "Variable",
  "Class",
  "Interface",
  "Module",
  "Property",
  "Unit",
  "Value",
  "Enum",
  "Keyword",
  "Snippet",
  "Color",
  "File",
  "Reference",
  "Folder",
  "EnumMember",
  "Constant",
  "Struct",
  "Event",
  "Operator",
  "TypeParameter",
];

const SEVERITY = { 1: 8, 2: 4, 3: 2, 4: 1 };

const text = (x) => (typeof x === "string" ? x : x?.value || "");
const doc = (x) => (Array.isArray(x) ? x.map(text).join("\n\n") : text(x));

/** The program table is handed in, so this module loads without any Node-only imports. */
export function createLanguageClients({ monaco: m, invoke, listen, status, uriFor, exists, settings, servers }) {
  const clients = new Map();
  // One provider set per language id, including the word fallback.
  const providers = new Map();
  const words = new Map();

  const settingsNow = () => (typeof settings === "function" ? settings() : settings || {});
  // uriFor takes a workspace-relative path, so the model URI is the one the
  // editor builds and file lookups line up with it.
  const uriOf = (path) => uriFor(path || "").toString().replace(/\/$/, "");

  /** The filesystem folder behind a file URI, for the server working directory. */
  const pathOf = (uri) => {
    const value = String(uri?.toString() || "");
    let parsed = null;
    try {
      parsed = m.Uri.parse(value).fsPath;
    } catch {
      parsed = null;
    }
    // A host without a real file URI parser still gets a usable path.
    return typeof parsed === "string" && parsed ? parsed : value.replace(/^file:\/\//, "");
  };

  const rangeOf = (r) => ({
    startLineNumber: r.start.line + 1,
    startColumn: r.start.character + 1,
    endLineNumber: r.end.line + 1,
    endColumn: r.end.character + 1,
  });

  const positionOf = (p) => ({ line: p.lineNumber - 1, character: p.column - 1 });

  function rememberWords(model) {
    const languageId = model.getLanguageId();
    const set = words.get(languageId) || new Set();
    for (const w of model.getValue().match(/[A-Za-z_]\w{1,}/g) || []) set.add(w);
    words.set(languageId, set);
  }

  /** Words from every open file keep completion useful when a server is missing. */
  function wordSuggestions(languageId, model, pos) {
    const word = model.getWordUntilPosition(pos);
    const range = {
      startLineNumber: pos.lineNumber,
      endLineNumber: pos.lineNumber,
      startColumn: word.startColumn,
      endColumn: word.endColumn,
    };
    const out = [];
    for (const w of words.get(languageId) || [])
      if (w !== word.word)
        out.push({ label: w, kind: m.languages.CompletionItemKind.Text, insertText: w, range, detail: "word" });
    return out.slice(0, 500);
  }

  function providersFor(languageId) {
    let list = providers.get(languageId);
    if (list) return list;
    list = [];
    providers.set(languageId, list);
    const words = {
      triggerCharacters: ["."],
      // Served by the editor once a server is running, so it must not answer
      // then. It was registered first and unconditionally, and Monaco merges
      // every provider's items: against a loaded rust-analyzer this returned
      // four entries labelled "word" that took the popup, while the server's
      // 263 real items were never shown. The list stays for a language with no
      // server, which is what it was always for.
      provideCompletionItems: (model, pos) => {
        const client = clients.get(languageId);
        if (client?.ready()) return { suggestions: [] };
        return { suggestions: wordSuggestions(languageId, model, pos) };
      },
    };
    // Feature providers are added by the client once a server reports its
    // capabilities; this first entry always exists so the language is known.
    list.push(m.languages.registerCompletionItemProvider(languageId, words));
    return list;
  }

  function createClient(languageId) {
    const server = servers[languageId];
    const report = (state) => status(languageId, server.label, state);
    const waited = new Map();
    const open = new Map();
    const extra = [];
    // JSON-RPC ids start at 1 and count up. They used to start at Date.now(),
    // which is about 1.8e12: rust-analyzer reads an id into an i32 and drops
    // any message whose id does not fit, without an error on stdout, so every
    // request waited for its timeout while the server itself looked healthy.
    let sequence = 0;
    // One generation per language for the life of the client, not per start.
    // It used to include Date.now() and a ticket, so every start built a token
    // the registry had never seen: the Rust idempotence check compared it with
    // the running server's and could never match, so each attach killed the
    // server and spawned another, and the reader of the superseded one had its
    // frames dropped by the generation check below.
    const generation = `lsp-${languageId}-${Math.random().toString(36).slice(2, 10)}`;
    let serverRoot = "";
    let live = null;
    let starting = null;
    let epoch = 0;
    let sending = Promise.resolve();

    const send = (message) => {
      if (!live) return Promise.reject(Error("Language server is not running"));
      const lang = languageId;
      const gen = generation;
      sending = sending
        .catch(() => {})
        .then(() => invoke("lsp_send", { lang, generation: gen, message }));
      return sending;
    };

    const notify = (method, params) => send({ jsonrpc: "2.0", method, params });

    function request(method, params, timeout = 12000) {
      return new Promise((resolve, reject) => {
        if (!live) return reject(Error("Language server is not running"));
        const id = ++sequence;
        const timer = setTimeout(() => {
          waited.delete(id);
          reject(Error(`${server.label} did not answer in time`));
        }, timeout);
        waited.set(id, { resolve, reject, timer });
        send({ jsonrpc: "2.0", id, method, params }).catch((error) => {
          clearTimeout(timer);
          waited.delete(id);
          reject(error);
        });
      });
    }

    function answer(message) {
      let result = null;
      if (message.method === "workspace/configuration")
        result = (message.params?.items || []).map((item) => {
          const section = String(item.section || "");
          if (section.startsWith("python")) return { analysis: { typeCheckingMode: "basic" } };
          return {};
        });
      else if (message.method === "workspace/workspaceFolders") {
        const root = serverRoot;
        result = root ? [{ uri: root.replace(/\/$/, ""), name: "Workspace" }] : null;
      } else if (message.method === "workspace/applyEdit")
        result = { applied: false, failureReason: "Server-initiated writes are disabled" };
      invoke("lsp_send", {
        lang: languageId,
        generation,
        message: { jsonrpc: "2.0", id: message.id, result },
      }).catch(() => {});
    }

    function publish(params) {
      const entry = open.get(params.uri);
      if (!entry || entry.model.isDisposed?.()) return;
      // First diagnostics for a file mean the server has loaded enough of the
      // project to analyse it. Until then a completion request is answered
      // with nothing, so this is what "the server is ready for this file" means.
      if (entry.analysed) entry.analysed();

      if (params.version != null && params.version !== entry.model.getVersionId()) return;
      m.editor.setModelMarkers(
        entry.model,
        "language-server",
        (params.diagnostics || []).map((d) => ({
          ...rangeOf(d.range),
          message: d.message,
          severity: SEVERITY[d.severity] || 4,
          source: server.label,
          code: d.code == null ? "" : String(typeof d.code === "object" ? d.code.value : d.code),
        })),
      );
    }

    function onMessage(message) {
      if (message.id !== undefined && message.method) return answer(message);
      if (message.id !== undefined) {
        const pendingRequest = waited.get(message.id);
        if (!pendingRequest) return;
        clearTimeout(pendingRequest.timer);
        waited.delete(message.id);
        if (message.error) pendingRequest.reject(Error(message.error.message || "Server error"));
        else pendingRequest.resolve(message.result);
        return;
      }
      if (message.method === "textDocument/publishDiagnostics") publish(message.params);
      else if (message.method === "window/showMessage") report(String(message.params?.message || ""));
    }

    function change(entry) {
      return notify("textDocument/didChange", {
        textDocument: { uri: entry.key, version: entry.model.getVersionId() },
        contentChanges: [{ text: entry.model.getValue() }],
      });
    }

    async function attach(model) {
      const key = model.uri.toString();
      if (open.has(key)) return;
      const entry = { key, model, listener: null, timer: null, analysed: null, waitAnalyse: null };
      entry.waitAnalyse = new Promise((resolve) => { entry.analysed = resolve; });
      open.set(key, entry);
      rememberWords(model);
      notify("textDocument/didOpen", {
        textDocument: {
          uri: key,
          languageId: model.getLanguageId(),
          version: model.getVersionId(),
          text: model.getValue(),
        },
      }).catch(() => {});
      entry.listener = model.onDidChangeContent(() => {
        rememberWords(model);
        clearTimeout(entry.timer);
        // Every keystroke is not worth a frame; the last state before a
        // provider asks is what matters.
        entry.timer = setTimeout(() => {
          entry.timer = null;
          change(entry).catch(() => {});
        }, 150);
      });
    }

    function detach(model) {
      const key = model?.uri.toString();
      const entry = key && open.get(key);
      if (!entry) return Promise.resolve();
      open.delete(key);
      clearTimeout(entry.timer);
      entry.listener?.dispose();
      if (!entry.model.isDisposed?.()) m.editor.setModelMarkers(entry.model, "language-server", []);
      if (!live) return Promise.resolve();
      return notify("textDocument/didClose", { textDocument: { uri: key } }).catch(() => {});
    }

    function flush(model) {
      const entry = open.get(model.uri.toString());
      if (!entry?.timer) return Promise.resolve();
      clearTimeout(entry.timer);
      entry.timer = null;
      return change(entry).catch(() => {});
    }

    // A server that has not analysed the file yet answers an empty completion,
    // and the page then shows its own word list, so the user sees a working
    // editor full of words that are not the server's results. Waiting for the
    // first analysis is the difference between no suggestions and real ones:
    // measured against rust-analyzer, the same request returned 0 items
    // immediately after the handshake and 263 once the crate had loaded.
    async function analysed(model, wait) {
      const entry = open.get(model.uri.toString());
      if (!entry?.waitAnalyse) return;
      await Promise.race([
        entry.waitAnalyse,
        new Promise((resolve) => setTimeout(resolve, wait)),
      ]);
    }

    async function call(model, pos, method, extra = {}) {
      if (!live) return null;
      if (!open.has(model.uri.toString())) return null;
      try {
        await flush(model);
        return await request(method, {
          textDocument: { uri: model.uri.toString() },
          position: positionOf(pos),
          ...extra,
        });
      } catch (error) {
        report(error.message);
        return null;
      }
    }

    function completionItem(item, fallback) {
      return {
        label: item.label,
        kind: m.languages.CompletionItemKind[KIND_NAMES[item.kind - 1]] ?? m.languages.CompletionItemKind.Text,
        detail: item.detail,
        documentation: doc(item.documentation),
        insertText: item.textEdit?.newText || item.insertText || item.label,
        insertTextRules:
          item.insertTextFormat === 2 ? m.languages.CompletionItemInsertTextRule.InsertAsSnippet : 0,
        range: item.textEdit?.range
          ? rangeOf(item.textEdit.range)
          : item.textEdit?.insert && item.textEdit?.replace
            ? { insert: rangeOf(item.textEdit.insert), replace: rangeOf(item.textEdit.replace) }
            : fallback,
        sortText: item.sortText,
        filterText: item.filterText,
        data: item.data,
        additionalTextEdits: item.additionalTextEdits?.map((e) => ({
          range: rangeOf(e.range),
          text: e.newText,
        })),
      };
    }

    function locations(x) {
      if (!x) return [];
      return (Array.isArray(x) ? x : [x]).map((item) => ({
        uri: m.Uri.parse(item.targetUri || item.uri),
        range: rangeOf(item.targetSelectionRange || item.range),
      }));
    }

    /** Edits become Monaco operations, and only on files the user has open. */
    function editsOf(workspaceEdit) {
      const groups = workspaceEdit?.documentChanges
        ? workspaceEdit.documentChanges.filter((c) => c.textDocument && c.edits)
        : Object.entries(workspaceEdit?.changes || {}).map(([uri, edits]) => ({
            textDocument: { uri },
            edits,
          }));
      const edits = [];
      for (const group of groups) {
        const target = m.editor.getModel(m.Uri.parse(group.textDocument.uri));
        if (!target) return { edits: [], rejectReason: "Open every affected file first" };
        for (const e of group.edits)
          edits.push({
            resource: target.uri,
            versionId: target.getVersionId(),
            textEdit: { range: rangeOf(e.range), text: e.newText },
          });
      }
      return { edits };
    }

    function register(caps) {
      const list = providersFor(languageId);
      // Not every server lists completionProvider (the JSON server answers the
      // request but omits the capability), so the provider is always registered
      // and a server that returns nothing simply adds no suggestions.
      {
        const trigger = [...new Set([...(caps.completionProvider?.triggerCharacters || []), ".", ":"])];
        list.push(
          m.languages.registerCompletionItemProvider(languageId, {
            triggerCharacters: trigger,
            async provideCompletionItems(model, pos) {
              // Bounded: a server that never reports diagnostics must not leave
              // the popup waiting, and the word list still covers that case.
              await analysed(model, 8000);
              const res = await call(model, pos, "textDocument/completion", { context: { triggerKind: 1 } });
              const word = model.getWordUntilPosition(pos);
              const fallback = {
                startLineNumber: pos.lineNumber,
                endLineNumber: pos.lineNumber,
                startColumn: word.startColumn,
                endColumn: word.endColumn,
              };
              return {
                suggestions: (Array.isArray(res) ? res : res?.items || []).map((i) =>
                  completionItem(i, fallback),
                ),
                incomplete: !!res?.isIncomplete,
              };
            },
            async resolveCompletionItem(item) {
              if (!item.data) return item;
              const full = await request("completionItem/resolve", item.data).catch(() => null);
              if (full?.documentation) item.documentation = doc(full.documentation);
              return item;
            },
          }),
        );
      }
      if (caps.hoverProvider)
        list.push(
          m.languages.registerHoverProvider(languageId, {
            async provideHover(model, pos) {
              const x = await call(model, pos, "textDocument/hover");
              if (!x) return null;
              return {
                contents: (Array.isArray(x.contents) ? x.contents : [x.contents]).map((v) => ({
                  value: text(v),
                })),
                range: x.range && rangeOf(x.range),
              };
            },
          }),
        );
      if (caps.definitionProvider)
        list.push(
          m.languages.registerDefinitionProvider(languageId, {
            async provideDefinition(model, pos) {
              return locations(await call(model, pos, "textDocument/definition"));
            },
          }),
        );
      if (caps.referencesProvider)
        list.push(
          m.languages.registerReferenceProvider(languageId, {
            async provideReferences(model, pos, context) {
              return locations(
                await call(model, pos, "textDocument/references", {
                  context: { includeDeclaration: context.includeDeclaration },
                }),
              );
            },
          }),
        );
      if (caps.documentSymbolProvider)
        list.push(
          m.languages.registerDocumentSymbolProvider(languageId, {
            async provideDocumentSymbols(model) {
              const res = await request("textDocument/documentSymbol", {
                textDocument: { uri: model.uri.toString() },
              }).catch(() => null);
              if (!res) return [];
              const walk = (symbols) =>
                symbols.map((s) => ({
                  name: s.name,
                  detail: s.detail || "",
                  kind: m.languages.SymbolKind[KIND_NAMES[s.kind - 1]] ?? m.languages.SymbolKind.Variable,
                  range: rangeOf(s.range),
                  selectionRange: rangeOf(s.selectionRange || s.range),
                  children: s.children ? walk(s.children) : [],
                }));
              return walk(res);
            },
          }),
        );
      if (caps.signatureHelpProvider)
        list.push(
          m.languages.registerSignatureHelpProvider(languageId, {
            signatureHelpTriggerCharacters: caps.signatureHelpProvider.triggerCharacters || ["(", ","],
            async provideSignatureHelp(model, pos) {
              const x = await call(model, pos, "textDocument/signatureHelp");
              if (!x) return null;
              return {
                value: {
                  ...x,
                  signatures: (x.signatures || []).map((s) => ({
                    ...s,
                    documentation: text(s.documentation),
                    parameters: (s.parameters || []).map((p) => ({ ...p, documentation: text(p.documentation) })),
                  })),
                },
                dispose() {},
              };
            },
          }),
        );
      if (caps.codeActionProvider)
        list.push(
          m.languages.registerCodeActionProvider(languageId, {
            async provideCodeActions(model, range, context) {
              const diagnostics = (context.markers || []).map((mk) => ({
                range: {
                  start: { line: mk.startLineNumber - 1, character: mk.startColumn - 1 },
                  end: { line: mk.endLineNumber - 1, character: mk.endColumn - 1 },
                },
                message: mk.message,
                source: mk.source,
                severity: { 8: 1, 4: 2, 2: 3, 1: 4 }[mk.severity] || 3,
              }));
              const res = await request("textDocument/codeAction", {
                textDocument: { uri: model.uri.toString() },
                range: {
                  start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
                  end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
                },
                context: { diagnostics },
              }).catch(() => null);
              if (!res) return { actions: [], dispose() {} };
              const actions = [];
              for (const item of res) {
                const action = { title: item.title, kind: item.kind, diagnostics: context.markers };
                if (item.edit) action.edit = editsOf(item.edit);
                if (item.command) action.command = { id: "language-server.codeAction", title: item.title, arguments: [item.command] };
                actions.push(action);
              }
              return { actions, dispose() {} };
            },
          }),
        );
      if (caps.renameProvider)
        list.push(
          m.languages.registerRenameProvider(languageId, {
            async provideRenameEdits(model, pos, newName) {
              const x = await call(model, pos, "textDocument/rename", { newName });
              if (!x) return { edits: [], rejectReason: `${server.label} returned no rename edits` };
              return editsOf(x);
            },
          }),
        );
      if (caps.documentFormattingProvider)
        list.push(
          m.languages.registerDocumentFormattingEditProvider(languageId, {
            async provideDocumentFormattingEdits(model) {
              const x = await request("textDocument/formatting", {
                textDocument: { uri: model.uri.toString() },
                options: { tabSize: model.getOptions().tabSize, insertSpaces: true },
              }).catch(() => null);
              return (x || []).map((e) => ({ range: rangeOf(e.range), text: e.newText }));
            },
          }),
        );
      return list;
    }

    async function start(root) {
      if (live) return live;
      if (starting) return starting;
      const ticket = ++epoch;
      starting = (async () => {
        // No marker above the file is a normal state, not a failure: a loose
        // file still gets a server rooted at the open folder.
        if (!root) root = uriOf("");
        if (!root) throw Error("Open a folder first");
        report("starting");
        const incoming = await listen("vekt-lsp", (event) => {
          if (event.payload?.lang === languageId && event.payload?.generation === generation)
            onMessage(event.payload.message);
        });
        extra.push({ dispose: incoming });
        const exits = await listen("vekt-lsp-exit", (event) => {
          if (event.payload?.lang !== languageId || event.payload?.generation !== generation) return;
          report(event.payload.reason === "Language server not found" ? "not found" : "stopped");
          stop().catch(() => {});
        });
        extra.push({ dispose: exits });
        const override = overrideFor(settingsNow(), languageId);
        const parts = override ? override.split(/\s+/) : [];
        await invoke("lsp_start", {
          lang: languageId,
          generation,
          program: parts[0] || server.program || server.bin,
          // An override stands in for the whole command line, so the bundled
          // arguments only apply when the default program is used.
          args: override ? parts.slice(1) : server.args || [],
          cwd: pathOf(root),
        });
        if (ticket !== epoch) {
          await invoke("lsp_stop", { lang: languageId, generation }).catch(() => {});
          throw Error("Language server start cancelled");
        }
        live = { generation };
        serverRoot = root;
        const base = root.endsWith("/") ? root : `${root}/`;
        const init = await request("initialize", {
          processId: null,
          rootUri: base,
          capabilities: {
            // Pyright stalls when workspaceFolders is advertised during
            // initialize, so only configuration support goes out.
            workspace: { configuration: true, workspaceFolders: false },
            textDocument: {
              synchronization: { didSave: true },
              completion: {
                completionItem: { snippetSupport: true, documentationFormat: ["plaintext", "markdown"] },
              },
              hover: { contentFormat: ["plaintext", "markdown"] },
              publishDiagnostics: { versionSupport: true, relatedInformation: true },
              definition: { linkSupport: true },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            },
          },
          clientInfo: { name: "VEKT", version: "0.2.1" },
        });
        if (ticket !== epoch) throw Error("Language server start cancelled");
        // `initialized` is what makes a server read anything after the handshake.
        // A rust-analyzer that never receives it answers `initialize` and then
        // ignores every later frame, which is indistinguishable from a server
        // that hangs. A failed notify is therefore a start failure, not noise.
        try {
          await notify("initialized", {});
        } catch (error) {
          throw Error(`The language server did not accept the handshake: ${error?.message || error}`);
        }
        register(init?.capabilities || {});
        // Files opened while the server was still starting were never sent, so
        // they go out now. This is awaited: a server that is up but has no idea
        // which files exist answers nothing, and that must not look like success.
        for (const entry of [...open.values()]) {
          await notify("textDocument/didOpen", {
            textDocument: {
              uri: entry.key,
              languageId: languageId,
              version: entry.model.getVersionId(),
              text: entry.model.getValue(),
            },
          });
        }
        // Ready means the server has the handshake and the open files, not just
        // that a process exists.
        report("ready");
        return live;
      })().finally(() => {
        if (ticket === epoch) starting = null;
      });
      return starting;
    }

    async function stop() {
      epoch++;
      const gone = live;
      live = null;
      starting = null;
      for (const entry of open.values()) {
        clearTimeout(entry.timer);
        entry.listener?.dispose();
        if (!entry.model.isDisposed?.()) m.editor.setModelMarkers(entry.model, "language-server", []);
      }
      open.clear();
      for (const p of waited.values()) {
        clearTimeout(p.timer);
        p.reject(Error(`${server.label} stopped`));
      }
      waited.clear();
      for (const listener of extra.splice(0)) listener.dispose?.();
      for (const p of providers.get(languageId)?.splice(1) || []) p.dispose?.();
      if (gone) await invoke("lsp_stop", { lang: languageId, generation }).catch(() => {});
    }

    /** LSP text edits as Monaco edits, or null when this server cannot format. */
    async function format(model) {
      if (!live) return null;
      const res = await request("textDocument/formatting", {
        textDocument: { uri: model.uri.toString() },
        options: { tabSize: model.getOptions().tabSize, insertSpaces: true },
      }).catch(() => null);
      if (!Array.isArray(res)) return null;
      return res.map((e) => ({ range: rangeOf(e.range), text: e.newText }));
    }

    return { languageId, server, start, stop, attach, detach, format, ready: () => !!live };
  }

  function clientFor(languageId) {
    let client = clients.get(languageId);
    if (!client) {
      client = createClient(languageId);
      clients.set(languageId, client);
    }
    return client;
  }

  /** Opens or closes a file against its language server. */
  async function attach(model) {
    const languageId = model?.getLanguageId();
    if (!servers[languageId] || !enabledFor(settingsNow(), languageId)) return;
    const base = uriOf("");
    if (!base) return;
    providersFor(languageId);
    const client = clientFor(languageId);
    if (!client.ready()) {
      try {
        // A monorepo gets one server per project folder, identified by the
        // nearest marker file such as tsconfig.json or Cargo.toml.
        await client.start(projectRoot(languageId, model, base));
      } catch (error) {
        status(languageId, client.server.label, error.message || "not running");
        // The file still has to be tracked without a server: remembering its
        // words is what keeps completion useful when none can start, and
        // returning here left that list empty exactly in the case it exists for.
        rememberWords(model);
        return;
      }
    }
    await client.attach(model);
  }

  function projectRoot(languageId, model, base) {
    const rootPath = pathOf(base);
    const filePath = pathOf(model.uri);
    const relative =
      filePath.startsWith(rootPath) && filePath.length > rootPath.length
        ? filePath.slice(rootPath.length).replace(/^[\\/]/, "")
        : "";
    const dir = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "";
    const marker = detectRoot(languageId, dir, exists);
    // `null` means no marker at all: the workspace root is still a usable
    // project root, and a lone file in an empty folder has nothing better.
    // An empty string means the marker is at the root, so the root is the answer.
    const suffix = marker === null ? "" : marker;
    const trimmed = base.replace(/\/$/, "");
    return suffix ? `${trimmed}/${suffix}` : trimmed;
  }

  async function detach(model) {
    await clients.get(model?.getLanguageId())?.detach(model);
  }

  /** Applies the server formatting to a model; returns true when text changed. */
  async function formatModel(model) {
    const languageId = model?.getLanguageId();
    const client = clients.get(languageId);
    if (!client?.ready()) return false;
    const edits = await client.format(model).catch(() => null);
    if (!Array.isArray(edits) || !edits.length) return false;
    const value = model.getValue();
    model.pushEditOperations([], edits, () => null);
    return model.getValue() !== value;
  }

  /** A workspace switch restarts every server against the new folder. */
  async function restart() {
    await stopAll();
    for (const model of m.editor.getModels()) await attach(model);
  }

  async function stopLanguage(languageId) {
    await clients.get(languageId)?.stop();
  }

  async function stopAll() {
    await Promise.all([...clients.values()].map((c) => c.stop().catch(() => {})));
    for (const list of providers.values()) for (const p of list) p.dispose?.();
    providers.clear();
  }

  async function dispose() {
    await stopAll();
    await invoke("lsp_stop_all").catch(() => {});
  }

  return { attach, detach, restart, stopLanguage, stopAll, dispose, formatModel, settingKey, detectRoot };
}

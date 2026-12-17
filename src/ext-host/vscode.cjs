// A small stand-in for the `vscode` module. Every call that needs the editor
// goes out as a request to the page; the editor decides what to show and what
// to apply, so an extension never touches files behind the app's back.
"use strict";

const path = require("node:path");

/** The vscode EventEmitter: an event pairing, plus one fire method. */
class EventEmitter {
  constructor() {
    this._handlers = new Set();
    this.event = (listener) => {
      this._handlers.add(listener);
      return { dispose: () => this._handlers.delete(listener) };
    };
  }
  fire(value) {
    for (const listener of [...this._handlers]) listener(value);
  }
  dispose() {
    this._handlers.clear();
  }
}

/** The VS Code API level this shim implements, so version gates pass honestly. */
const API_VERSION = "1.84.0";

function createShim(send, version, hooks = {}) {
  const request = (method, params) =>
    send({ jsonrpc: "2.0", id: send.nextId(), method, params });

  const disposable = (fn) => ({ dispose: typeof fn === "function" ? fn : () => {} });

  // ---------------------------------------------------------------- helpers

  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
    with(line = this.line, character = this.character) {
      return new Position(line, character);
    }
    translate(lineDelta = 0, characterDelta = 0) {
      return new Position(this.line + lineDelta, this.character + characterDelta);
    }
    isBefore(other) {
      return this.line < other.line || (this.line === other.line && this.character < other.character);
    }
    isEqual(other) {
      return this.line === other.line && this.character === other.character;
    }
    compareTo(other) {
      if (this.isBefore(other)) return -1;
      return this.isEqual(other) ? 0 : 1;
    }
  }

  class Range {
    constructor(startOrLine, startCharOrEnd, endLine, endChar) {
      if (startOrLine instanceof Position) {
        this.start = startOrLine;
        this.end = startCharOrEnd;
      } else {
        this.start = new Position(startOrLine, startCharOrEnd);
        this.end = new Position(endLine, endChar);
      }
      this.isEmpty = this.start.isEqual(this.end);
      this.isSingleLine = this.start.line === this.end.line;
    }
    contains() {
      return false;
    }
  }

  class Selection extends Range {}

  class Uri {
    constructor(scheme, authority, pathValue, query = "", fragment = "") {
      this.scheme = scheme;
      this.authority = authority || "";
      this.path = pathValue || "";
      this.query = query.replace(/^\?/, "");
      this.fragment = fragment.replace(/^#/, "");
    }
    get fsPath() {
      if (this.scheme !== "file") return this.path;
      try {
        return decodeURIComponent(this.path);
      } catch {
        return this.path;
      }
    }
    with(change) {
      return new Uri(
        change.scheme ?? this.scheme,
        change.authority ?? this.authority,
        change.path ?? this.path,
        change.query ?? this.query,
        change.fragment ?? this.fragment,
      );
    }
    toString() {
      const auth = this.authority ? `//${this.authority}` : "//";
      return `${this.scheme}:${auth}${this.path}${this.query ? "?" + this.query : ""}${this.fragment ? "#" + this.fragment : ""}`;
    }
    static file(fsPath) {
      const normalized = String(fsPath).replace(/\\/g, "/");
      const prefixed = normalized.startsWith("/") ? normalized : `/${normalized}`;
      return new Uri("file", "", encodeURI(prefixed).replace(/%3A/gi, ":"));
    }
    static parse(value) {
      const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(String(value));
      if (!match) return new Uri("file", "", String(value));
      return new Uri(match[1].toLowerCase(), match[2], match[3], match[4] || "", match[5] || "");
    }
    static joinPath(base, ...segments) {
      return base.with({ path: path.posix.join(base.path, ...segments) });
    }
  }

  // Text document handed to providers, backed by the page's copy.
  class Document {
    constructor(data) {
      this.uri = Uri.parse(data.uri);
      this.fileName = this.uri.fsPath;
      this.languageId = data.languageId;
      this.version = data.version;
      this._lines = String(data.text).split(/\r\n|\n|\r/);
      this.isUntitled = data.uri.startsWith("untitled:");
    }
    get lineCount() {
      return this._lines.length;
    }
    get eol() {
      return this._eol || 1;
    }
    getText(range) {
      if (!range) return this._lines.join("\n");
      const lines = this._lines.slice(range.start.line, range.end.line + 1);
      if (lines.length === 1) return lines[0].slice(range.start.character, range.end.character);
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, range.end.character);
      lines[0] = lines[0].slice(range.start.character);
      return lines.join("\n");
    }
    lineAt(positionOrLine) {
      const line = typeof positionOrLine === "number" ? positionOrLine : positionOrLine.line;
      const text = this._lines[line] ?? "";
      const range = new Range(line, 0, line, text.length);
      return {
        lineNumber: line,
        text,
        range,
        rangeIncludingLineBreak: range,
        firstNonWhitespaceCharacterIndex: text.length - text.trimStart().length,
        isEmptyOrWhitespace: !text.trim(),
      };
    }
    positionAt(offset) {
      let remaining = offset;
      for (let line = 0; line < this._lines.length; line++) {
        const length = this._lines[line].length + 1;
        if (remaining < length) return new Position(line, remaining);
        remaining -= length;
      }
      return new Position(this._lines.length - 1, this._lines.at(-1).length);
    }
    offsetAt(position) {
      let offset = 0;
      for (let line = 0; line < position.line; line++) offset += this._lines[line].length + 1;
      return offset + position.character;
    }
    getWordRangeAtPosition(position) {
      const text = this._lines[position.line] ?? "";
      const left = text.slice(0, position.character).search(/[\w$]*$/);
      const right = text.slice(position.character).match(/^[\w$]*/)[0];
      if (left < 0 && !right) return undefined;
      const start = position.character - (left < 0 ? 0 : text.slice(0, position.character).length - left);
      return new Range(position.line, start, position.line, position.character + right.length);
    }
  }

  // Editor surface the page fills in: it decides where edits land.
  class TextEditor {
    constructor(data) {
      this.document = data.document;
      this.selection = data.selection || new Selection(0, 0, 0, 0);
      this.selections = [this.selection];
      this.options = { tabSize: 2, insertSpaces: true };
    }
    async edit(callback) {
      const edits = [];
      const builder = {
        insert: (position, text) => edits.push({ range: new Range(position, position), text }),
        replace: (range, text) => edits.push({ range, text }),
        delete: (range) => edits.push({ range, text: "" }),
        setEndOfFile: () => {},
      };
      callback(builder);
      if (!edits.length) return true;
      return send({
        jsonrpc: "2.0",
        id: send.nextId(),
        method: "editor/applyEdits",
        params: { uri: this.document.uri.toString(), edits: edits.map(plainEdit) },
      });
    }
    revealRange() {}
    show() {}
    hide() {}
  }

  const plainRange = (r) =>
    r && {
      start: { line: r.start.line, character: r.start.character },
      end: { line: r.end.line, character: r.end.character },
    };

  const plainEdit = (e) => ({ range: plainRange(e.range), newText: e.newText ?? e.text ?? "" });

  function documentFrom(data) {
    return data ? new Document(data) : undefined;
  }

  // ------------------------------------------------------------------ window

  const outputChannels = new Map();

  const window = {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    // A language client asks the user to reload through this, and it expects a
    // promise for the chosen item, so it resolves like showInformationMessage.
    showNotificationMessage: (title, message, ...items) =>
      request("window/showMessage", { kind: "info", message: [title, message].filter((v) => v !== "").join(": "), items: strings(items) }).then(
        (picked) => (picked === null || picked === undefined ? undefined : picked),
      ),
    showInformationMessage: (message, ...items) => request("window/showMessage", { kind: "info", message, items: strings(items) }),
    showWarningMessage: (message, ...items) => request("window/showMessage", { kind: "warning", message, items: strings(items) }),
    showErrorMessage: (message, ...items) => request("window/showMessage", { kind: "error", message, items: strings(items) }),
    showQuickPick: async (items, options) => {
      const choices = (await items).map((item) =>
        typeof item === "string" ? { label: item } : { label: item.label, description: item.description },
      );
      const picked = await request("window/showQuickPick", {
        items: choices,
        placeHolder: options?.placeHolder || options?.title || "",
      });
      return picked === null || picked === undefined ? undefined : (await items)[picked];
    },
    showInputBox: async (options) =>
      request("window/showInputBox", {
        prompt: options?.prompt || "",
        placeHolder: options?.placeHolder || "",
        value: options?.value || "",
        password: !!options?.password,
      }).then((value) => value ?? undefined),
    /**
     * A decoration type is an identifier plus the style the page draws, so the
     * host keeps no state the page would have to trust: every apply is a request.
     */
    createTextEditorDecorationType(options) {
      const key = `deco-${send.nextId()}`;
      return {
        key,
        ...options,
        dispose: () => send({ jsonrpc: "2.0", method: "decorations/dispose", params: { key } }),
      };
    },
    createOutputChannel(name) {
      const channel = {
        name,
        append: (text) => send({ jsonrpc: "2.0", method: "output/append", params: { name, text } }),
        appendLine: (text) => send({ jsonrpc: "2.0", method: "output/append", params: { name, text: text + "\n" } }),
        clear: () => send({ jsonrpc: "2.0", method: "output/clear", params: { name } }),
        show: () => send({ jsonrpc: "2.0", method: "output/show", params: { name } }),
        hide: () => {},
        dispose: () => outputChannels.delete(name),
      };
      outputChannels.set(name, channel);
      return channel;
    },
    createStatusBarItem(alignment, priority) {
      const item = { id: `status-${send.nextId()}`, text: "", tooltip: "", command: undefined, alignment, priority, visible: false };
      const push = () =>
        send({
          jsonrpc: "2.0",
          method: "status/update",
          params: { id: item.id, text: item.text, tooltip: item.tooltip, command: item.command, visible: item.visible },
        });
      item.show = () => {
        item.visible = true;
        push();
      };
      item.hide = () => {
        item.visible = false;
        push();
      };
      item.dispose = () => send({ jsonrpc: "2.0", method: "status/remove", params: { id: item.id } });
      // A later change to text or tooltip keeps the bar in step.
      for (const key of ["text", "tooltip", "command"]) {
        let value = item[key];
        Object.defineProperty(item, key, {
          get: () => value,
          set: (next) => {
            value = next;
            if (item.visible) push();
          },
        });
      }
      return item;
    },
    setStatusBarMessage(text, timeoutMs) {
      const id = `message-${send.nextId()}`;
      send({ jsonrpc: "2.0", method: "status/update", params: { id, text, visible: true } });
      setTimeout(() => send({ jsonrpc: "2.0", method: "status/remove", params: { id } }), timeoutMs || 4000);
      return disposable(() => send({ jsonrpc: "2.0", method: "status/remove", params: { id } }));
    },
    withProgress: async (_options, task) => task({ report: () => {} }, { isCancellationRequested: false }),
    createWebviewPanel() {
      throw new Error("Webviews are not available; this extension needs a browser panel Vekt does not have.");
    },
    onDidChangeActiveTextEditor: new EventEmitter().event,
    onDidChangeTextEditorSelection: new EventEmitter().event,
    onDidChangeVisibleTextEditors: new EventEmitter().event,
    registerTreeDataProvider() {
      throw new Error("Tree views are not available in this version.");
    },
  };

  const strings = (items) =>
    items
      .flat()
      .map((item) => (typeof item === "string" ? item : item && item.title))
      .filter((item) => typeof item === "string");

  window.activeTextEditor = undefined;
  window.visibleTextEditors = [];

  // --------------------------------------------------------------- commands

  const commands = new Map();

  const commandsApi = {
    registerCommand(command, callback) {
      commands.set(command, callback);
      hooks.onCommand?.(command, callback);
      return disposable(() => {
        commands.delete(command);
        hooks.onCommandRemoved?.(command);
      });
    },
    registerTextEditorCommand(command, callback) {
      return commandsApi.registerCommand(command, (...args) => {
        const editor = window.activeTextEditor;
        if (!editor) return undefined;
        return callback(editor, { insertSnippet: () => {} }, ...args);
      });
    },
    executeCommand(command, ...args) {
      const local = commands.get(command);
      if (local) return local(...args);
      return request("commands/execute", { command, args });
    },
    async getCommands() {
      return [...commands.keys()];
    },
  };

  // -------------------------------------------------------------- workspace

  let folders = [];
  let config = {};

  /** Every default an installed extension declares, keyed by its full setting name. */
  function declaredDefaults() {
    const values = {};
    for (const entry of exposes() || []) {
      const contributed = entry?.packageJSON?.contributes?.configuration;
      for (const block of Array.isArray(contributed) ? contributed : [contributed]) {
        const properties = block?.properties;
        if (!properties) continue;
        for (const [name, meta] of Object.entries(properties)) {
          if (!meta) continue;
          if ("default" in meta) values[name] = meta.default;
          // A declared array with no default is an empty array in VS Code, not
          // undefined; extensions iterate it without a guard.
          else if (meta.type === "array") values[name] = [];
          else if (meta.type === "object") values[name] = {};
        }
      }
    }
    return values;
  }

  const numeric = (key) => /^\d+$/.test(String(key));

  /** `errorLens.fontSize` becomes `{ errorLens: { fontSize } }`, as VS Code returns it. */
  function nested(flat) {
    const tree = {};
    for (const [name, value] of Object.entries(flat)) {
      const parts = name.split(".");
      let node = tree;
      for (const part of parts.slice(0, -1)) {
        if (typeof node[part] !== "object" || node[part] === null) node[part] = {};
        node = node[part];
      }
      const last = parts[parts.length - 1];
      if (node[last] === undefined) node[last] = value;
    }
    return tree;
  }

  function defaultValue(section) {
    const all = declaredDefaults();
    const values = {};
    for (const [name, value] of Object.entries(all)) {
      if (!section) values[name] = value;
      else if (name.startsWith(`${section}.`)) values[name.slice(section.length + 1)] = value;
    }
    return { values, all };
  }


  // One emitter per workspace event; the host fires into these, so a listener
  // registered once keeps working for the life of the extension.
  const workspaceEvents = Object.fromEntries(
    ["configuration", "document", "open", "close", "save", "beforeSave", "folders", "created", "renamed", "deleted", "changed"].map(
      (name) => [name, new EventEmitter()],
    ),
  );

  const workspace = {
    get name() {
      return folders.length ? path.basename(folders[0].uri.fsPath) : "";
    },
    get workspaceFolders() {
      return folders.length ? folders : undefined;
    },
    get rootPath() {
      return folders.length ? folders[0].uri.fsPath : undefined;
    },
    // The page owns the open documents, so this is the list it last sent.
    get textDocuments() {
      return openDocuments;
    },
    getConfiguration(section) {
      const values = section
        ? Object.values(config)
            .map((entry) => entry?.[section])
            .filter((entry) => entry && typeof entry === "object")
            .reduce((all, entry) => ({ ...all, ...entry }), {})
        : {};
      // VS Code serves a setting's declared default when nobody has set it,
      // and extensions treat a missing one as a bug: a pattern with no default
      // reads as a string, so undefined breaks .trim() inside the extension.
      const declared = defaultValue(section);
      // Without a section the keys are full names (errorLens.fontSize), so the
      // tree is built from both the declared defaults and the page's values.
      const flat = section
        ? Object.keys(declared.values).length
          ? declared.values
          : values
        : { ...declared.all, ...Object.assign({}, ...Object.values(config)) };
      return {
        get: (key, fallback) => {
          // With no section, VS Code returns the whole tree, so a caller asking
          // for get("errorLens") gets an object of that namespace, not a scalar.
          if (key === undefined) return nested(flat);
          const own = values[key];
          if (own !== undefined) return own;
          const dotted = section ? `${section}.${key}` : key;
          if (flat[dotted] !== undefined) return flat[dotted];
          if (flat[key] !== undefined) return flat[key];
          // A namespace key ("errorLens") answers with its whole subtree.
          if (!numeric(dotted) && dotted in nested(flat)) return nested(flat)[dotted];
          const all = Object.assign({}, ...Object.values(config));
          const found = all[dotted] ?? all[key];
          if (found !== undefined) return found;
          return fallback;
        },
        has: (key) => workspace.getConfiguration(section).get(key) !== undefined,
        inspect: (key) => ({
          key: section ? `${section}.${key}` : key,
          defaultValue: defaultValue(section).values[key],
        }),
        // A settings toggle inside an extension ("enable highlighting") is an
        // update, so it is stored here and reported to the page that owns the
        // setting file, rather than thrown back at the extension.
        update: (key, value) => {
          if (key === undefined) return Promise.resolve();
          const id = section ? `${section}.${key}` : key;
          values[key] = value;
          send({ jsonrpc: "2.0", method: "config/update", params: { id, value } });
          return Promise.resolve();
        },
      };
    },
    asRelativePath(value) {
      const file = typeof value === "string" ? value : value.fsPath;
      const root = workspace.rootPath;
      if (!root || !file.startsWith(root)) return file;
      return file.slice(root.length).replace(/^[\\/]/, "");
    },
    findFiles() {
      return Promise.reject(new Error("Workspace search from extensions is not available yet."));
    },
    openTextDocument: async (target) => {
      const uri = typeof target === "string" ? target : target.toString();
      return documentFrom(await request("workspace/openDocument", { uri }));
    },
    applyEdit: (edit) => request("workspace/applyEdit", { edits: edit ? editsOf(edit) : [] }),
    // One emitter per event, not a new one per access: an extension subscribes
    // once and the host fires into the same emitter.
    onDidChangeConfiguration: workspaceEvents.configuration.event,
    onDidChangeTextDocument: workspaceEvents.document.event,
    onDidOpenTextDocument: workspaceEvents.open.event,
    onDidCloseTextDocument: workspaceEvents.close.event,
    onDidSaveTextDocument: workspaceEvents.save.event,
    onWillSaveTextDocument: workspaceEvents.beforeSave.event,
    onDidChangeWorkspaceFolders: workspaceEvents.folders.event,
    onDidCreateFiles: workspaceEvents.created.event,
    onDidRenameFiles: workspaceEvents.renamed.event,
    onDidDeleteFiles: workspaceEvents.deleted.event,
    onWillCreateFiles: workspaceEvents.created.event,
    onWillRenameFiles: workspaceEvents.renamed.event,
    onWillDeleteFiles: workspaceEvents.deleted.event,
    // An extension that asks for trust gets a real answer rather than undefined.
    isTrusted: true,
    createFileSystemWatcher: () => ({
      onDidCreate: workspaceEvents.created.event,
      onDidChange: workspaceEvents.changed.event,
      onDidDelete: workspaceEvents.deleted.event,
      dispose() {},
    }),
  };

  function editsOf(edit) {
    const out = [];
    for (const [uri, list] of edit.size !== undefined ? edit._entries || [] : Object.entries(edit)) out.push({ uri, edits: list.map(plainEdit) });
    return out;
  }

  const UriEntries = new Map();
  class WorkspaceEdit {
    constructor() {
      this._entries = [];
    }
    get size() {
      return this._entries.length;
    }
    replace(uri, range, text) {
      this._entries.push({ uri: uri.toString(), edits: [{ range: plainRange(range), newText: text }] });
    }
    insert(uri, position, text) {
      this.replace(uri, new Range(position, position), text);
    }
    delete(uri, range) {
      this.replace(uri, range, "");
    }
    has(uri) {
      return this._entries.some((entry) => entry.uri === uri.toString());
    }
    set(uri, edits) {
      this._entries.push({ uri: uri.toString(), edits: edits.map(plainEdit) });
    }
    entries() {
      return UriEntries;
    }
  }

  // -------------------------------------------------------------- languages

  const selectors = {
    match(selector, document) {
      if (!selector) return false;
      const list = Array.isArray(selector) ? selector : [selector];
      return list.some((entry) => {
        if (typeof entry === "string") return entry === "*" || entry === document.languageId;
        if (entry.language && entry.language !== document.languageId) return false;
        if (entry.scheme && entry.scheme !== document.uri.scheme) return false;
        if (entry.pattern) {
          const name = path.posix.basename(document.uri.path);
          const glob = entry.pattern.startsWith("**/") ? entry.pattern.slice(3) : entry.pattern;
          const expression = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
          if (!expression.test(name) && !expression.test(document.uri.path)) return false;
        }
        return true;
      });
    },
  };

  const provider = (kind) => (selector, providerInstance) => {
    const id = `provider-${send.nextId()}`;
    const list = Array.isArray(selector) ? selector : [selector];
    hooks.onProvider?.({ id, kind, selector: list, instance: providerInstance });
    return disposable(() => hooks.onProviderRemoved?.(id));
  };

  let openDocuments = [];


  const languageDiagnostics = new EventEmitter();
  const diagnostics = {
    event: languageDiagnostics.event,
    all: () => [],
    /** Called by the host when the page reports which documents are open. */
    setDocuments(list) {
      openDocuments = list || [];
    },
    /** Called by the host when the page reports the editor's problems. */
    update(list) {
      diagnostics.all = () => list || [];
      languageDiagnostics.fire({ uris: (list || []).map(([uri]) => uri) });
    },
  };

  const languages = {
    createDiagnosticCollection(name) {
      const store = new Map();
      const push = () =>
        send({
          jsonrpc: "2.0",
          method: "diagnostics/set",
          params: {
            owner: name || "extension",
            entries: [...store].map(([uri, list]) => ({
              uri,
              diagnostics: list.map((d) => ({
                range: plainRange(d.range),
                message: d.message,
                severity: d.severity,
                source: d.source || name || "extension",
              })),
            })),
          },
        });
      return {
        set: (uri, diagnostics) => {
          const key = typeof uri === "string" ? uri : uri.toString();
          if (!diagnostics) store.delete(key);
          else store.set(key, diagnostics);
          push();
        },
        delete: (uri) => {
          store.delete(typeof uri === "string" ? uri : uri.toString());
          push();
        },
        clear: () => {
          store.clear();
          push();
        },
        dispose: () => {
          store.clear();
          push();
        },
      };
    },
    registerCompletionItemProvider: provider("completion"),
    registerHoverProvider: provider("hover"),
    registerDocumentFormattingEditProvider: provider("formatting"),
    registerDocumentSymbolProvider: provider("symbols"),
    // Error Lens reads the editor's problems rather than producing them, so the
    // page pushes its list in and an extension can read and subscribe to it.
    getDiagnostics(uri) {
      const all = diagnostics.all();
      if (uri === undefined) return all;
      const key = typeof uri === "string" ? uri : uri.toString();
      return (all.find(([at]) => at.toString() === key) || [, []])[1];
    },
    onDidChangeDiagnostics: diagnostics.event,
    match() {
      return 0;
    },
  };

  // ------------------------------------------------------------- constants

  const CompletionItemKind = {};
  for (const [index, name] of [
    "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module",
    "Property", "Unit", "Value", "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder",
    "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter",
  ].entries())
    CompletionItemKind[name] = index + 1;

  class CompletionItem {
    constructor(label, kind) {
      this.label = label;
      this.kind = kind;
    }
  }

  class Diagnostic {
    constructor(range, message, severity = 1) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  }

  class ThemeColor {
    constructor(id) {
      this.id = id;
    }
  }

  // Value types. A bundled extension (vscode-languageclient is the common one)
  // subclasses several of these while it loads, so they must exist even when
  // Vekt does not yet render the feature.
  class CodeLens {
    constructor(range, command) {
      this.range = range;
      this.command = command;
    }
    get isResolved() {
      return !!this.command;
    }
  }
  class CodeAction {
    constructor(title, kind) {
      this.title = title;
      this.kind = kind;
    }
  }
  class CodeActionKind {
    constructor(value) {
      this.value = value;
    }
    append(part) {
      return new CodeActionKind(`${this.value}.${part}`);
    }
    intersects(other) {
      return this.value === other.value || other.value.startsWith(`${this.value}.`);
    }
    contains(other) {
      return this.intersects(other);
    }
  }
  CodeActionKind.Empty = new CodeActionKind("");
  CodeActionKind.QuickFix = new CodeActionKind("quickfix");
  CodeActionKind.Refactor = new CodeActionKind("refactor");
  CodeActionKind.RefactorExtract = new CodeActionKind("refactor.extract");
  CodeActionKind.RefactorInline = new CodeActionKind("refactor.inline");
  CodeActionKind.RefactorRewrite = new CodeActionKind("refactor.rewrite");
  CodeActionKind.Source = new CodeActionKind("source");
  CodeActionKind.SourceOrganizeImports = new CodeActionKind("source.organizeImports");
  CodeActionKind.SourceFixAll = new CodeActionKind("source.fixAll");
  class CodeLensList {
    constructor(items = []) {
      this._items = items;
    }
    set items(value) {
      this._items = value || [];
    }
    get items() {
      return this._items;
    }
  }
  class CancellationError extends Error {
    constructor() {
      super("Canceled");
      this.name = "Canceled";
    }
  }
  class LogLevel {
    static fromValue(value) {
      return value;
    }
  }
  class InlayHint {
    constructor(position, label, kind) {
      Object.assign(this, { position, label, kind });
    }
  }
  class SymbolInformation {
    constructor(name, kind, containerName, location) {
      Object.assign(this, { name, kind, containerName, location });
    }
  }
  class DocumentLink {
    constructor(range, target) {
      this.range = range;
      this.target = target;
    }
  }
  class Color {
    constructor(red, green, blue, alpha) {
      Object.assign(this, { red, green, blue, alpha });
    }
  }
  class ColorInformation {
    constructor(range, color) {
      this.range = range;
      this.color = color;
    }
  }
  class FoldingRange {
    constructor(start, end, kind) {
      this.start = start;
      this.end = end;
      this.kind = kind;
    }
  }
  class SelectionRange {
    constructor(range, parent) {
      this.range = range;
      this.parent = parent;
    }
  }
  class SemanticTokensLegend {
    constructor(tokenTypes = [], tokenModifiers = []) {
      this.tokenTypes = tokenTypes;
      this.tokenModifiers = tokenModifiers;
    }
  }
  class SemanticTokens {
    constructor(data, resultId) {
      this.data = data;
      this.resultId = resultId;
    }
  }
  class SemanticTokensEdits {
    constructor(edits, resultId) {
      this.edits = edits;
      this.resultId = resultId;
    }
  }
  class InlineValueText {
    constructor(range, text) {
      this.range = range;
      this.text = text;
    }
  }
  class InlineValueVariableLookup {
    constructor(range, variableName, caseSensitiveLookup = true) {
      Object.assign(this, { range, variableName, caseSensitiveLookup });
    }
  }
  class InlineValueEvaluatableExpression {
    constructor(range, expression) {
      this.range = range;
      this.expression = expression;
    }
  }
  class CallHierarchyItem {
    constructor(kind, name, detail, uri, range, selectionRange) {
      Object.assign(this, { kind, name, detail, uri, range, selectionRange });
    }
  }
  class TypeHierarchyItem {
    constructor(kind, name, detail, uri, range, selectionRange) {
      Object.assign(this, { kind, name, detail, uri, range, selectionRange });
    }
  }
  class TabInputText {
    constructor(uri) {
      this.uri = uri;
    }
  }

  class ThemeIcon {
    constructor(id) {
      this.id = id;
    }
  }

  const StatusBarAlignment = { Left: 1, Right: 2 };

  // `vscode.extensions` only reports the extension itself; nothing else is visible.
  let exposes = () => [];

  const api = {
    // Extensions gate on this as the VS Code API level, not on Vekt's release,
    // so a language client asks for "^1.52.0" and gets a version that satisfies it.
    version: API_VERSION,
    Uri,
    Position,
    Range,
    Selection,
    Location: class Location {
      constructor(uri, range) {
        this.uri = uri;
        this.range = range;
      }
    },
    TextEdit: {
      insert: (position, newText) => ({ range: new Range(position, position), newText }),
      replace: (range, newText) => ({ range, newText }),
      delete: (range) => ({ range, newText: "" }),
    },
    WorkspaceEdit,
    Document, // exported for the host to build providers' documents
    CompletionItem,
    CodeAction,
    CodeActionKind,
    SymbolInformation,
    CancellationError,
    CancellationTokenSource: class CancellationTokenSource {
      constructor() {
        const emitter = new EventEmitter();
        this.token = {
          isCancellationRequested: false,
          onCancellationRequested: emitter.event,
        };
        this._emitter = emitter;
      }
      cancel() {
        this.token.isCancellationRequested = true;
        this._emitter.fire();
      }
      dispose() {
        this._emitter.dispose();
      }
    },
    InlayHint,
    InlayHintKind: { Type: 1, Parameter: 2 },
    CodeLens,
    CodeLensList,
    DocumentLink,
    Color,
    ColorInformation,
    FoldingRange,
    SelectionRange,
    SemanticTokensLegend,
    SemanticTokens,
    SemanticTokensEdits,
    InlineValueText,
    InlineValueVariableLookup,
    InlineValueEvaluatableExpression,
    CallHierarchyItem,
    TypeHierarchyItem,
    TabInputText,
    Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    CompletionItemKind,
    StatusBarAlignment,
    ThemeColor,
    ThemeIcon,
    EndOfLine: { LF: 1, CRLF: 2 },
    EventEmitter,
    Disposable: class Disposable {
      constructor(fn) {
        this._fn = fn;
      }
      dispose() {
        this._fn?.();
      }
      static from(...items) {
        return new api.Disposable(() => items.forEach((item) => item.dispose()));
      }
    },
    DisposableClass: disposable,
    window,
    workspace,
    languages,
    selectors,
    commands: commandsApi,
    env: { appName: "Vekt", language: "en", machineId: "vekt", sessionId: `vekt-${process.pid}` },
    extensions: {
      all: undefined,
    },
    ExtensionKind: { UI: 1, Workspace: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    ConfigurationTargets: [1, 2, 3],
    // Values are VS Code's own, so an extension that compares or stores them keeps working.
    OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
    DecorationRangeBehavior: {
      OpenOpen: 0,
      ClosedClosed: 1,
      OpenClosed: 2,
      ClosedOpen: 3,
    },
    TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
    TextEditorCursorStyle: { Line: 1, Block: 2, Underline: 3, LineThin: 4, BlockOutline: 5, UnderlineThin: 6 },
    TextEditorLineNumbersStyle: { Off: 0, On: 1, Relative: 2 },
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    QuickPickItemKind: { Separator: -1, Default: 0 },
    UIKind: { Desktop: 1, Web: 2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    DiagnosticTag: { Unnecessary: 1, Deprecated: 2 },
    IndentAction: { None: 0, Indent: 1, IndentOutdent: 2, Outdent: 3 },
  };

  // `extensions` needs to answer per extension, so it is wired by the host.
  api.setExtensions = (resolver) => {
    exposes = resolver;
  };
  Object.defineProperty(api.extensions, "all", { get: () => exposes() });

  api.commands.raw = (command) => commands.get(command);

  return { api, documentFrom, disposable, diagnostics, events: workspaceEvents };
}

module.exports = { createShim };

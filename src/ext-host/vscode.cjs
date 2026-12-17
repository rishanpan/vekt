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
    getConfiguration(section) {
      const values = section
        ? Object.values(config)
            .map((entry) => entry?.[section])
            .filter((entry) => entry && typeof entry === "object")
            .reduce((all, entry) => ({ ...all, ...entry }), {})
        : {};
      return {
        get: (key, fallback) => {
          if (key === undefined) return { ...values };
          const own = values[key];
          if (own !== undefined) return own;
          const dotted = section ? `${section}.${key}` : key;
          const all = Object.assign({}, ...Object.values(config));
          return all[dotted] ?? all[key] ?? fallback;
        },
        has: (key) => workspace.getConfiguration(section).get(key) !== undefined,
        inspect: () => undefined,
        update: () =>
          Promise.reject(new Error("Extensions cannot change Vekt settings.")),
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
    onDidChangeConfiguration: new EventEmitter().event,
    onDidChangeTextDocument: new EventEmitter().event,
    onDidOpenTextDocument: new EventEmitter().event,
    onDidCloseTextDocument: new EventEmitter().event,
    onDidSaveTextDocument: new EventEmitter().event,
    onDidChangeWorkspaceFolders: new EventEmitter().event,
    createFileSystemWatcher: () => ({
      onDidCreate: new EventEmitter().event,
      onDidChange: new EventEmitter().event,
      onDidDelete: new EventEmitter().event,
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

  class ThemeIcon {
    constructor(id) {
      this.id = id;
    }
  }

  const StatusBarAlignment = { Left: 1, Right: 2 };

  // `vscode.extensions` only reports the extension itself; nothing else is visible.
  let exposes = () => [];

  const api = {
    version,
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
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    ConfigurationTargets: [1, 2],
  };

  // `extensions` needs to answer per extension, so it is wired by the host.
  api.setExtensions = (resolver) => {
    exposes = resolver;
  };
  Object.defineProperty(api.extensions, "all", { get: () => exposes() });

  api.commands.raw = (command) => commands.get(command);

  return { api, documentFrom, disposable };
}

module.exports = { createShim };

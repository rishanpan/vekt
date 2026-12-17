// Host loop: reads framed messages from the page on stdin, routes requests to
// extensions, and writes replies back on stdout. Everything that is not a
// protocol message goes to stderr, because stdout carries the protocol.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { createRequire } = Module;
const { readFrame, frame, reply, failure, isRequest, isReply, shouldActivate } = require("./protocol.cjs");
const { createShim } = require("./vscode.cjs");

function createHost({ write, version = "0.2.0" }) {
  const pending = new Map();
  const extensions = new Map();
  let sequence = 0;
  let config = {};

  const send = (message) => {
    try {
      write(frame(message));
    } catch (error) {
      process.stderr.write(`Cannot send to the page: ${error.message}\n`);
    }
  };
  send.nextId = () => `ext-${process.pid}-${++sequence}`;

  /** Waits for the page to answer one of our own requests. */
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = send.nextId();
      pending.set(id, resolve);
      send({ jsonrpc: "2.0", id, method, params });
    });

  // The shim reports registrations back here so commands can be routed.
  let current = null;
  const shim = createShim(send, version, {
    onCommand: (command, callback) => {
      current?.commands.set(command, callback);
      send({ jsonrpc: "2.0", method: "commands/register", params: { owner: current?.id, command } });
    },
    onCommandRemoved: (command) => {
      current?.commands.delete(command);
      send({ jsonrpc: "2.0", method: "commands/unregister", params: { owner: current?.id, command } });
    },
    onProvider: (provider) => {
      current?.providers.set(provider.id, provider);
      send({
        jsonrpc: "2.0",
        method: "providers/register",
        params: { owner: current?.id, id: provider.id, kind: provider.kind, selector: provider.selector },
      });
    },
    onProviderRemoved: (id) => {
      current?.providers.delete(id);
      send({ jsonrpc: "2.0", method: "providers/unregister", params: { owner: current?.id, id } });
    },
  });

  installVscodeShim();

  const extensionList = () =>
    [...extensions.values()].map((entry) => ({
      id: entry.id,
      extensionPath: entry.folder,
      isActive: entry.active,
      packageJSON: entry.manifest,
      exports: entry.exports,
      activate: () => Promise.resolve(activate(entry)),
    }));

  shim.api.setExtensions(extensionList);

  /**
   * `vscode` resolves to the shim for extension code only. The page's request
   * is answered through `ask`, so an extension cannot call the editor directly.
   */
  /**
   * An extension splits across files, so every module inside its folder gets the
   * shim, not only the entry: a helper that does require("vscode") must find it
   * too. The folder is compared on the real path, so a nested node_modules in
   * the extension resolves its own dependencies normally.
   */
  function installVscodeShim() {
    const resolveFilename = Module._resolveFilename;
    Module._resolveFilename = function (request, parent, ...rest) {
      if (request === "vscode") {
        const from = parent?.filename || "";
        for (const entry of extensions.values()) {
          if (from.startsWith(entry.folder + path.sep)) return "vscode";
        }
      }
      return resolveFilename.call(this, request, parent, ...rest);
    };
    Module._load = new Proxy(Module._load, {
      apply(target, thisArg, [request, parent, ...rest]) {
        if (request === "vscode") return shim.api;
        return Reflect.apply(target, thisArg, [request, parent, ...rest]);
      },
    });
  }

  function requireFor(entry) {
    const mainScript = resolveMain(entry);
    const base = createRequire(mainScript || path.join(entry.folder, "noop.js"));
    const extensionRequire = (id) => {
      if (id === "vscode") return shim.api;
      return base(id);
    };
    extensionRequire.resolve = base.resolve;
    extensionRequire.cache = base.cache;
    return extensionRequire;
  }

  /**
   * `main` is a Node path, not a file name: published extensions write
   * "./src/extension" for a file called extension.js, and a bare folder means
   * its index.js. Resolved here once so the loader and `require` agree.
   */
  function resolveMain(entry) {
    const main = entry.manifest?.main;
    if (typeof main !== "string" || !main.trim()) return null;
    const base = path.resolve(entry.folder, main.trim());
    if (!base.startsWith(path.resolve(entry.folder))) return null;
    const candidates = [base, `${base}.js`, `${base}.json`, `${base}.node`,
      path.join(base, "index.js"), path.join(base, "index.json")];
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // A missing candidate is the normal case; try the next one.
      }
    }
    return null;
  }

  function stateStore(entry, kind) {
    const values = entry.state[kind];
    return {
      get: (key, fallback) => (key in values ? values[key] : fallback),
      update: (key, value) => {
        values[key] = value;
        send({
          jsonrpc: "2.0",
          method: "state/update",
          params: { extensionId: entry.id, kind, key, value },
        });
        return Promise.resolve();
      },
      keys: () => Object.keys(values),
      setKeysForSync() {},
    };
  }

  function activate(entry) {
    if (entry.active) {
      return entry.exports;
    }
    entry.active = true;
    const context = {
      subscriptions: [],
      extensionPath: entry.folder,
      extensionUri: shim.api.Uri.file(entry.folder),
      globalState: stateStore(entry, "global"),
      workspaceState: stateStore(entry, "workspace"),
      globalStorageUri: shim.api.Uri.file(path.join(entry.folder, "storage")),
      asAbsolutePath: (relative) => path.join(entry.folder, relative),
      extensionMode: 3,
      environmentVariableCollection: { replace() {}, append() {}, clear() {} },
    };
    if (!entry.manifest.main) {
      send({ jsonrpc: "2.0", method: "extension/activated", params: { id: entry.id } });
      return undefined;
    }
    const script = resolveMain(entry);
    if (!script) {
      extensionFailed(
        entry,
        new Error(`Cannot find ${entry.manifest.main} inside the extension folder`),
      );
      return undefined;
    }
    try {
      const module = { exports: {} };
      const wrapper = new Function(
        "exports",
        "require",
        "module",
        "__filename",
        "__dirname",
        fs.readFileSync(script, "utf8"),
      );
      wrapper(module.exports, requireFor(entry), module, script, path.dirname(script));
      const activateFn = module.exports.activate || module.exports;
      if (typeof activateFn === "function") {
        const result = activateFn.call(module.exports, context);
        if (result && typeof result.then === "function")
          result.then(
            (value) => {
              entry.exports = value ?? module.exports;
              send({ jsonrpc: "2.0", method: "extension/activated", params: { id: entry.id } });
            },
            (error) => extensionFailed(entry, error),
          );
        else {
          entry.exports = result ?? module.exports;
          send({ jsonrpc: "2.0", method: "extension/activated", params: { id: entry.id } });
        }
      } else {
        send({ jsonrpc: "2.0", method: "extension/activated", params: { id: entry.id } });
      }
      entry.exports = entry.exports ?? module.exports;
      return entry.exports;
    } catch (error) {
      extensionFailed(entry, error);
      return undefined;
    }
  }

  function extensionFailed(entry, error) {
    entry.active = false;
    send({
      jsonrpc: "2.0",
      method: "extension/error",
      params: { id: entry.id, message: String(error?.stack || error) },
    });
  }

  async function runCommand(command, args) {
    for (const entry of extensions.values()) {
      if (!entry.active || !entry.commands.has(command)) continue;
      try {
        return await entry.commands.get(command)(...(args || []));
      } catch (error) {
        throw new Error(`${entry.id} failed: ${error?.message || error}`);
      }
    }
    throw new Error(`No active extension provides the command ${command}`);
  }

  async function runProvider(params) {
    const { owner, kind, document, position, context } = params;
    const entry = extensions.get(owner);
    if (!entry?.active) return null;
    const doc = shim.documentFrom(document);
    if (!doc) return null;
    const pos = new shim.api.Position(position.line, position.character);
    const matches = [...entry.providers.values()].filter(
      (p) => p.kind === kind && shim.api.selectors.match(p.selector, doc),
    );
    if (kind === "completion") {
      const items = [];
      for (const provider of matches) {
        const found = await provider.instance.provideCompletionItems(doc, pos, undefined, context);
        for (const item of found || [])
          items.push({
            label: item.label,
            kind: item.kind,
            detail: item.detail,
            documentation: item.documentation,
            insertText: item.insertText,
            range: item.range,
          });
      }
      return items;
    }
    if (kind === "hover") {
      for (const provider of matches) {
        const found = await provider.instance.provideHover(doc, pos);
        if (found) return { contents: found.contents, range: found.range };
      }
      return null;
    }
    if (kind === "formatting") {
      for (const provider of matches) {
        const edits = await provider.instance.provideDocumentFormattingEdits(doc, {}, undefined);
        if (edits) return edits;
      }
      return null;
    }
    return null;
  }

  async function handleRequest(message) {
    const { id, method, params } = message;
    try {
      let result = null;
      switch (method) {
        case "extension/load": {
          const entry = {
            id: params.id,
            folder: params.folder,
            manifest: params.manifest,
            state: { global: params.globalState || {}, workspace: params.workspaceState || {} },
            active: false,
            exports: undefined,
            commands: new Map(),
            providers: new Map(),
          };
          extensions.set(entry.id, entry);
          if (shouldActivate(entry.manifest.activationEvents, "*")) activateOwned(entry);
          break;
        }
        case "extension/unload":
          extensions.get(params.id)?.context?.subscriptions?.forEach((item) => item?.dispose?.());
          extensions.delete(params.id);
          break;
        case "extension/activate": {
          const entry = extensions.get(params.id);
          if (!entry) throw new Error("That extension is not loaded");
          activateOwned(entry);
          break;
        }
        case "extension/list":
          result = [...extensions.values()].map((entry) => ({
            id: entry.id,
            active: entry.active,
            commands: [...entry.commands.keys()],
            providers: [...entry.providers.values()].map((p) => ({ id: p.id, kind: p.kind })),
          }));
          break;
        case "config/set":
          config = params.values || {};
          break;
        case "command/execute":
          result = await runCommand(params.command, params.args || []);
          break;
        case "provider/request":
          result = await runProvider(params);
          break;
        case "extension/shutdown":
          for (const entry of extensions.values())
            entry.context?.subscriptions?.forEach((item) => item?.dispose?.());
          break;
        default:
          send(failure(id, `Unknown command: ${method}`));
          return;
      }
      send(reply(id, result ?? null));
    } catch (error) {
      send(failure(id, error?.message || String(error)));
    }
  }

  /** Activation is serialised: `current` marks whose registrations are arriving. */
  function activateOwned(entry) {
    if (entry.active) return entry.exports;
    current = entry;
    try {
      return activate(entry);
    } finally {
      current = null;
    }
  }

  return {
    send,
    ask,
    activate: activateOwned,
    extensions,
    shim,
    receive(buffer) {
      const read = readFrame(buffer);
      if (!read) return null;
      const { message, rest } = read;
      if (isReply(message)) {
        const waiter = pending.get(message.id);
        if (waiter) {
          pending.delete(message.id);
          waiter(message.result ?? null);
        }
      } else if (isRequest(message)) {
        handleRequest(message);
      } else if (message.method === "document/feed") {
        // The page saw a document change, open or save; an extension hears it
        // through the same events VS Code fires.
        const params = message.params || {};
        const document = shim.documentFrom(params.document);
        if (document) {
          shim.diagnostics.setDocuments(params.open || []);
          const event = { document };
          if (params.kind === "open") shim.events?.open.fire(event);
          else if (params.kind === "close") shim.events?.close.fire(event);
          else if (params.kind === "save") shim.events?.save.fire(document);
          else if (params.kind === "change")
            shim.events?.document.fire({
              document,
              reason: params.reason,
              contentChanges: params.changes || [],
            });
        }
      } else if (message.method === "diagnostics/feed") {
        // The page owns the editor's problems; an extension only reads them.
        shim.diagnostics.update(
          (message.params?.entries || []).map((entry) => [
            shim.api.Uri.parse(entry.uri),
            entry.diagnostics || [],
          ]),
        );
      } else if (message.method === "page/event") {
        // Reserved for future events such as document changes.
      }
      return rest;
    },
    handleRequest,
  };
}

module.exports = { createHost };

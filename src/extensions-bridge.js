// The page's side of the extension host: one Node process for the workspace,
// with the extensions' commands, providers and status items folded into the
// workbench. The host never touches the editor directly; it asks, we act.
import { shouldActivate, selectorMatches, takeFrame } from "./extensions-protocol.js";

export function createExtensionBridge({ invoke, listen, monaco: m, ui }) {
  let generation = 0;
  let ready = false;
  let queue = "";
  let sequence = 0;
  const extensions = new Map();
  const commandOwners = new Map();
  const providers = [];
  const stopHooks = [];
  const waiting = new Map();

  // A request resolves through `waiting`; a notification has nobody waiting.
  const send = (message) =>
    invoke("ext_send", { generation, message }).then(
      (value) => value ?? null,
      () => null,
    );

  const notify = (method, params) => send({ jsonrpc: "2.0", method, params });

  const ask = (method, params) =>
    new Promise((resolve) => {
      if (!ready) return resolve(null);
      const id = `page-${++sequence}`;
      waiting.set(id, resolve);
      send({ jsonrpc: "2.0", id, method, params });
    });

  /** Splits incoming text into messages and handles each one. */
  function receive(text) {
    queue += text;
    for (;;) {
      const read = takeFrame(queue);
      if (!read) break;
      queue = read.rest;
      if (read.message) handle(read.message);
    }
    // A runaway header means the stream is corrupt; drop it rather than grow.
    if (queue.length > 1024 * 1024) queue = "";
  }

  async function handle(message) {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && message.method === undefined) {
      const resume = waiting.get(message.id);
      if (resume) {
        waiting.delete(message.id);
        resume(message.result ?? null);
      }
      return;
    }
    if (message.id !== undefined) return answer(message);
    switch (message.method) {
      case "commands/register":
        commandOwners.set(message.params.command, message.params.owner);
        ui.refreshCommands();
        break;
      case "commands/unregister":
        commandOwners.delete(message.params.command);
        ui.refreshCommands();
        break;
      case "providers/register":
        providers.push({
          owner: message.params.owner,
          id: message.params.id,
          kind: message.params.kind,
          selector: message.params.selector,
        });
        break;
      case "providers/unregister": {
        const index = providers.findIndex((p) => p.id === message.params.id);
        if (index >= 0) providers.splice(index, 1);
        break;
      }
      case "status/update":
        ui.setStatusItem(message.params);
        break;
      case "status/remove":
        ui.removeStatusItem(message.params.id);
        break;
      case "output/append":
        ui.appendOutput(message.params.name, message.params.text);
        break;
      case "output/show":
        ui.showOutput(message.params.name);
        break;
      case "output/clear":
        ui.clearOutput(message.params.name);
        break;
      case "diagnostics/set":
        ui.setDiagnostics(message.params.owner, message.params.entries);
        break;
      case "extension/activated": {
        const entry = extensions.get(message.params.id);
        if (entry) entry.active = true;
        ui.refreshCommands();
        break;
      }
      case "state/update": {
        const entry = extensions.get(message.params.extensionId);
        if (entry) entry.state[message.params.kind][message.params.key] = message.params.value;
        break;
      }
      case "extension/error": {
        const entry = extensions.get(message.params.id);
        if (entry) entry.active = false;
        ui.status(`${message.params.id} stopped: ${String(message.params.message).split("\n")[0]}`);
        break;
      }
      case "host/error":
        ui.status(`Extension host: ${message.params.message}`);
        break;
      default:
        break;
    }
  }

  /** The host's requests, always answered so it never waits forever. */
  async function answer(message) {
    const { id, method, params } = message;
    try {
      // The reply carries the result and settles whatever asked for it.
      let result = null;
      if (method === "window/showMessage") {
        ui.message(params.kind, params.message);
      } else if (method === "window/showQuickPick") {
        result = await ui.quickPick(params.items, params.placeHolder);
      } else if (method === "window/showInputBox") {
        result = await ui.inputBox(params);
      } else if (method === "editor/applyEdits") {
        result = await ui.applyEdits(params.uri, params.edits);
      } else if (method === "workspace/applyEdit") {
        result = { applied: await ui.applyWorkspaceEdits(params.edits) };
      } else if (method === "workspace/openDocument") {
        result = await ui.openDocument(params.uri);
      } else {
        fail(id, `Vekt does not support ${method}`);
        return;
      }
      reply(id, result);
    } catch (error) {
      fail(id, error?.message || error);
    }
  }

  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, text) => send({ jsonrpc: "2.0", id, error: { code: -32000, message: String(text) } });

  /** Providers answering for matching open documents, in load order. */
  async function askProviders(kind, model, pos, context) {
    const languageId = model.getLanguageId();
    if (!ready) return [];
    const candidates = providers.filter((p) => p.kind === kind && selectorMatches(p.selector, languageId));
    const live = candidates.filter((p) => extensions.get(p.owner)?.active);
    if (!live.length) return [];
    const document = { uri: model.uri.toString(), languageId, version: model.getVersionId(), text: model.getValue() };
    const answers = [];
    for (const provider of live) {
      const result = await ask("provider/request", {
        owner: provider.owner,
        kind,
        document,
        position: { line: pos.lineNumber - 1, character: pos.column - 1 },
        context: context || {},
      }).catch(() => null);
      if (result) answers.push(result);
    }
    return answers;
  }

  function registerEditorProviders() {
    const disposables = [];
    disposables.push(
      m.languages.registerCompletionItemProvider("*", {
        triggerCharacters: [".", ":", " "],
        async provideCompletionItems(model, pos, context) {
          const answers = await askProviders("completion", model, pos, context);
          const word = model.getWordUntilPosition(pos);
          const range = {
            startLineNumber: pos.lineNumber,
            endLineNumber: pos.lineNumber,
            startColumn: word.startColumn,
            endColumn: word.endColumn,
          };
          const suggestions = [];
          for (const items of answers)
            for (const item of items || [])
              suggestions.push({
                label: item.label,
                kind: item.kind || m.languages.CompletionItemKind.Text,
                detail: item.detail,
                documentation: item.documentation,
                insertText: item.insertText || item.label,
                range,
                sortText: `9${item.label}`,
              });
          return { suggestions };
        },
      }),
    );
    disposables.push(
      m.languages.registerHoverProvider("*", {
        async provideHover(model, pos) {
          for (const result of await askProviders("hover", model, pos)) {
            const contents = Array.isArray(result.contents) ? result.contents : [result.contents];
            return { contents: contents.map((c) => ({ value: typeof c === "string" ? c : c?.value || "" })) };
          }
          return null;
        },
      }),
    );
    disposables.push(
      m.languages.registerDocumentFormattingEditProvider("*", {
        async provideDocumentFormattingEdits(model) {
          for (const edits of await askProviders("formatting", model, { lineNumber: 1, column: 1 }))
            if (Array.isArray(edits))
              return edits.map((e) => ({
                range: {
                  startLineNumber: e.range.start.line + 1,
                  startColumn: e.range.start.character + 1,
                  endLineNumber: e.range.end.line + 1,
                  endColumn: e.range.end.character + 1,
                },
                text: e.newText,
              }));
          return [];
        },
      }),
    );
    stopHooks.push(() => disposables.forEach((d) => d?.dispose?.()));
  }

  /** Starts the host once, then tells it the settings and any startup event. */
  async function start({ settings, event }) {
    if (!ready) {
      generation = Date.now();
      await invoke("ext_start", { generation });
      const off = await listen("vekt-ext", (chunk) => {
        if (chunk.payload?.generation !== generation) return;
        // Rust parses the frame, so a message arrives as an object; a raw
        // framed string is still accepted for an older host.
        if (chunk.payload.message) handle(chunk.payload.message);
        else receive(chunk.payload.text);
      });
      const exit = await listen("vekt-ext-exit", (event) => {
        if (event.payload?.generation !== generation) return;
        ready = false;
        ui.status(`Extension host stopped: ${event.payload.reason}`);
      });
      stopHooks.push(off, exit);
      ready = true;
      registerEditorProviders();
    }
    if (settings) await notify("config/set", { values: settings });
    if (event) await activateFor(event);
  }

  async function activateFor(event) {
    if (!ready) return;
    for (const entry of extensions.values()) {
      if (entry.active || !shouldActivate(entry.manifest.activationEvents, event)) continue;
      await ask("extension/activate", { id: entry.id });
    }
    ui.refreshCommands();
  }

  /** Loads one installed extension into the host, if the host is running. */
  async function load(info, folder, manifest, state) {
    if (!ready) return false;
    const result = await ask("extension/load", {
      id: info.id,
      folder,
      manifest,
      globalState: state?.global || {},
      workspaceState: state?.workspace || {},
    });
    extensions.set(info.id, {
      id: info.id,
      folder,
      manifest,
      active: false,
      state: state || { global: {}, workspace: {} },
    });
    return result !== null;
  }

  async function unload(id) {
    extensions.delete(id);
    for (const [command, owner] of [...commandOwners]) if (owner === id) commandOwners.delete(command);
    for (let i = providers.length - 1; i >= 0; i--) if (providers[i].owner === id) providers.splice(i, 1);
    if (ready) await ask("extension/unload", { id });
    ui.refreshCommands();
  }

  /** Runs an extension command; the page only calls it for commands it lists. */
  async function executeCommand(command, args = []) {
    if (!ready || !commandOwners.has(command)) return null;
    return ask("command/execute", { command, args });
  }

  const commandList = () => [...commandOwners.entries()];

  async function stop() {
    ready = false;
    for (const hook of stopHooks.splice(0)) hook?.dispose?.();
    await invoke("ext_stop").catch(() => {});
  }

  return {
    start,
    stop,
    load,
    unload,
    activateFor,
    executeCommand,
    commandList,
    syncSettings: (values) => notify("config/set", { values }),
    descriptors: () => [...extensions.values()].map((e) => ({ id: e.id, active: e.active, manifest: e.manifest })),
    receive,
  };
}

export { takeFrame };

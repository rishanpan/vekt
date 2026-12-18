import { prepareTurn } from "./agent-attachments.js";
import { decode, drainLines, maxLineBytes, maxPromptBytes, validAttachments } from "./agent-wire.js";

const turnOnly = new Set([
  "text_delta", "thinking_delta", "tool_start", "tool_update", "tool_end",
  "diff_proposed", "awaiting_approval", "turn_end",
]);
let lastGeneration = 0;

function nextGeneration() {
  lastGeneration = Math.max(lastGeneration + 1, Date.now());
  return lastGeneration;
}

export function createAgentClient({ invoke, listen, workspace, onChange, watchdogMs = 150000 }) {
  let connection = null;
  let active = null;
  let model = "";
  let mode = "approval";
  let effort = "off";
  let supportedParameters;
  const modelCapabilities = new Map();
  let buffer = "";
  let timer = null;
  let sequence = 0;
  let turnSequence = 0;
  const messages = [];
  const approvals = new Set();
  const client = {
    start, stop, prompt, abort, approve, acceptHunks, rejectHunks,
    undo, setModel, newSession, receive, messages,
    configure(options = {}) {
      mode = options.mode === "persistent" ? "persistent" : "approval";
      effort = ["off", "low", "medium", "high"].includes(options.effort) ? options.effort : "off";
      supportedParameters = options.supportedParameters;
    },
    capabilitiesFor: (id) => modelCapabilities.get(String(id).replace(/^openrouter\//, "")),
    currentModel: () => model,
    status: "",
    onChange,
    isRunning: () => active !== null,
  };

  function notify() {
    client.onChange?.({ messages, running: active !== null });
  }

  function append(entry) {
    messages.push({ id: "m" + ++sequence, ...entry });
    notify();
  }

  function errorText(error) {
    return String(error?.message || error || "Codemonkey failed.");
  }

  function bounded(promise, message) {
    let timeout;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), watchdogMs);
      }),
    ]).finally(() => clearTimeout(timeout));
  }

  function clearTimer() {
    clearTimeout(timer);
    timer = null;
  }

  function finish() {
    clearTimer();
    const turn = active;
    active = null;
    client.status = "";
    turn?.settle();
    approvals.clear();
    for (const entry of messages) {
      if (entry.role === "tool") {
        entry.done = true;
        entry.approval = null;
      }
    }
    notify();
  }

  function release(c) {
    for (const off of c.listeners.splice(0)) off?.();
  }

  function retire(c = connection) {
    if (!c || connection !== c) return Promise.resolve();
    connection = null;
    buffer = "";
    release(c);
    // Generation checking prevents a late stop from killing a replacement.
    if (!c.requested) return Promise.resolve();
    return bounded(Promise.resolve().then(() =>
      invoke("agent_stop", { generation: c.generation })
    ), "Codemonkey stop timed out.").catch(() => {});
  }

  function armWatchdog() {
    clearTimer();
    if (!active) return;
    const turn = active;
    // A visible approval is user input, not a stalled provider request.
    const delay = approvals.size ? 10 * 60 * 1000 + watchdogMs : watchdogMs;
    timer = setTimeout(() => {
      if (active !== turn) return;
      void retire();
      finish();
      append({
        role: "error",
        text: "Codemonkey sent no progress for " + Math.ceil(delay / 1000) +
          " seconds. The sidecar was stopped. Send again to retry.",
      });
    }, delay);
  }

  async function send(message, c = connection) {
    if (!c || connection !== c || !c.started) return false;
    try {
      const write = bounded(c.writes.then(() => {
        if (connection !== c) return;
        return invoke("agent_send", { generation: c.generation, message });
      }), "Codemonkey command timed out.");
      c.writes = write.catch(() => {});
      await write;
      return connection === c;
    } catch (error) {
      if (connection === c) {
        void retire(c);
        finish();
        append({ role: "error", text: errorText(error) });
      }
      return false;
    }
  }

  function delta(kind, text) {
    if (!text) return;
    const role = kind === "thinking_delta" ? "thinking" : "assistant";
    const last = messages.at(-1);
    if (last?.role === role) {
      last.text += text;
      notify();
    } else {
      append({ role, text });
    }
  }

  function line(text) {
    const message = decode(text, "fromHost");
    if (!message) return;
    if (message.turnId != null && message.turnId !== active?.id) return;
    if (turnOnly.has(message.type) && !active) return;
    if (active && (turnOnly.has(message.type) || message.type === "error"))
      armWatchdog();

    const tool = message.toolCallId == null ? null : [...messages].reverse().find((m) =>
      m.role === "tool" && m.id === message.toolCallId);
    switch (message.type) {
      case "text_delta":
      case "thinking_delta":
        delta(message.type, message.text);
        break;
      case "tool_start":
        client.status = "";
        append({
          role: "tool",
          id: message.toolCallId,
          tool: message.tool,
          title: String(message.tool || "tool"),
          args: message.args,
          output: "",
          done: false,
          approval: null,
        });
        break;
      case "tool_update":
        if (tool) tool.output = message.text;
        else if (!message.toolCallId) client.status = message.text;
        notify();
        break;
      case "tool_end":
        approvals.delete(message.toolCallId);
        if (tool) {
          tool.done = true;
          tool.approval = null;
          tool.isError = !!message.isError;
        }
        armWatchdog();
        notify();
        break;
      case "diff_proposed":
        append({
          role: "diff",
          toolCallId: message.toolCallId,
          files: message.files || (message.path ? [{
            path: message.path, before: message.before, after: message.after, hunks: message.hunks,
          }] : []),
          text: tool?.title || "Proposed change",
          automatic: !!message.automatic,
        });
        break;
      case "awaiting_approval":
        if (message.resolved) {
          approvals.delete(message.toolCallId);
          if (tool) tool.approval = null;
        } else {
          approvals.add(message.toolCallId);
          if (tool) tool.approval = {
            toolCallId: message.toolCallId,
            kind: message.kind || "command",
            command: message.command,
            path: message.path,
          };
        }
        armWatchdog();
        notify();
        break;
      case "model_set":
        model = message.model;
        if (message.capabilities) modelCapabilities.set(model, message.capabilities);
        notify();
        break;
      case "notice":
        append({ role: "note", text: message.text });
        break;
      case "undo_done":
        append({
          role: "note",
          text: message.files?.length ? "Reverted " + message.files.length + " file(s)" : "Nothing to undo",
        });
        break;
      case "session_started":
        if (message.model) model = message.model;
        if (message.capabilities) modelCapabilities.set(model, message.capabilities);
        append({ role: "note", text: "New session" });
        break;
      case "turn_end":
        finish();
        break;
      case "error":
        append({ role: "error", text: message.message });
        break;
    }
  }

  function receive(text) {
    buffer += String(text);
    const { lines, rest } = drainLines(buffer);
    buffer = rest;
    if (buffer.length > maxLineBytes) {
      void retire();
      finish();
      append({ role: "error", text: "Codemonkey sent an oversized protocol line." });
      buffer = "";
      return;
    }
    for (const item of lines) line(item);
  }

  async function start(nextModel = model) {
    if (nextModel) model = nextModel;
    if (connection) return connection.ready;
    const c = { generation: nextGeneration(), listeners: [], started: false, requested: false, writes: Promise.resolve() };
    connection = c;
    buffer = "";
    c.ready = (async () => {
      try {
        const attach = async (name, handler) => {
          await bounded(Promise.resolve(listen(name, (event) => {
            if (connection === c && event.payload?.generation === c.generation)
              handler(event.payload);
          })).then((off) => {
            if (connection === c) c.listeners.push(off);
            else off?.();
          }), "Codemonkey event listener timed out.");
        };
        await attach("vekt-agent", (payload) => {
          try { receive(payload.text); }
          catch (error) {
            void retire(c);
            finish();
            append({ role: "error", text: "Codemonkey protocol error: " + errorText(error) });
          }
        });
        if (connection !== c) return false;
        await attach("vekt-agent-exit", (payload) => {
          void retire(c);
          finish();
          const stderr = Array.isArray(payload.stderr) ? payload.stderr.join("\n") : payload.stderr;
          append({
            role: "error",
            text: "Codemonkey stopped: " + (payload.reason || "Sidecar exited") +
              (stderr ? "\n" + stderr : ""),
          });
        });
        if (connection !== c) return false;
        c.requested = true;
        // Tauri serializes Result<(), String>::Ok as null, not true.
        await bounded(invoke("agent_start", { generation: c.generation, model, workspace }),
          "Codemonkey startup timed out.");
        if (connection !== c) return false;
        c.started = true;
        return true;
      } catch (error) {
        if (connection === c) {
          void retire(c);
          finish();
          append({ role: "error", text: errorText(error) });
        }
        return false;
      }
    })();
    return c.ready;
  }

  async function prompt(text, files = []) {
    const clean = String(text || "").trim();
    if (!clean && !files.length) return false;
    if (active) {
      append({ role: "note", text: "Codemonkey is still answering the last message" });
      return false;
    }
    const attachments = files.length ? prepareTurn(files) : undefined;
    if (attachments && !validAttachments(attachments)) throw new Error("Check attachment names, sizes and formats.");
    const command = { type: "prompt", text: clean, turnId: "t" + ++turnSequence, mode, effort, supportedParameters };
    if (attachments) command.attachments = attachments;
    if (new TextEncoder().encode(JSON.stringify(command)).length > maxPromptBytes)
      throw new Error("Message too large. Send fewer files or shorten your prompt.");
    let settle;
    const settled = new Promise((resolve) => { settle = resolve; });
    const turn = { id: command.turnId, settle };
    active = turn;
    client.status = "Generating response";
    const user = { role: "user", text: clean };
    if (attachments) user.attachments = files.map(({ name, size, type, thumbnail }) =>
      ({ name, size, type, thumbnail }));
    append(user);
    armWatchdog();
    if (!(await Promise.race([start(), settled.then(() => false)])) || active !== turn) return false;
    const sent = await Promise.race([
      send(command),
      settled.then(() => false),
    ]);
    if (!sent && active === turn) {
      finish();
      append({ role: "error", text: "Could not send the Codemonkey prompt." });
    }
    return sent;
  }

  async function abort() {
    if (!active) return;
    const turnId = active.id;
    const c = connection;
    finish();
    append({ role: "note", text: "Stopped" });
    if (c?.started) await send({ type: "abort", turnId }, c);
    else void retire(c);
  }

  async function decide(type, toolCallId, decision, hunks) {
    if (!active || !approvals.has(toolCallId)) return false;
    return send({ type, toolCallId, decision, hunks, turnId: active.id });
  }

  function approve(id, decision) { return decide("approve", id, decision); }
  function acceptHunks(id, hunks) { return decide("accept_hunks", id, "allow", hunks); }
  function rejectHunks(id) { return decide("reject_hunks", id, "deny"); }

  async function undo() {
    if (active) return false;
    if (!connection?.started) {
      append({ role: "note", text: "Nothing to undo" });
      return false;
    }
    return send({ type: "undo" });
  }

  async function setModel(next) {
    if (active) return false;
    const c = connection;
    if (!c) {
      model = next;
      return true;
    }
    if (!await c.ready || connection !== c) return false;
    return send({ type: "set_model", model: next }, c);
  }

  async function newSession() {
    const c = connection;
    messages.length = 0;
    finish();
    if (c?.started) await send({ type: "new_session" }, c);
    else void retire(c);
  }

  async function stop() {
    const stopping = retire();
    finish();
    await stopping;
  }

  return client;
}

// There can be more than one conversation per workspace, but only one at a
// time: a second panel talks to the same session. The sidecar keeps its own
// copy so a reloaded page still finds its history.
import { decode, drainLines } from "./agent-wire.js";

/** Messages that only make sense while a turn is running. */
const turnOnly = new Set(["text_delta", "thinking_delta", "tool_update"]);

export function createAgentClient({ invoke, listen, workspace, onChange }) {
  let generation = 0;
  let running = false;
  let buffer = "";
  let turnText = "";
  let started = false;
  const messages = [];
  const pending = new Map();
  let sequence = 0;

  const notify = () => onChange?.({ messages, running });

  const send = (message) =>
    invoke("agent_send", { generation, message }).then(
      () => true,
      (error) => {
        append({ role: "error", text: String(error?.message || error) });
        return false;
      },
    );

  function append(entry) {
    messages.push({ id: `m${++sequence}`, ...entry });
    notify();
  }

  function delta(kind, text) {
    if (!text) return;
    const last = messages.at(-1);
    if (last?.role === "assistant" && kind === "text_delta") last.text += text;
    else append({ role: kind === "thinking_delta" ? "thinking" : "assistant", text });
    notify();
  }

  /** One line from the sidecar becomes one visible change in the panel. */
  function line(text) {
    const message = decode(text, "fromHost");
    if (!message) return;
    // A late delta after Stop would keep drawing into a finished turn.
    if (!running && turnOnly.has(message.type)) return;
    switch (message.type) {
      case "text_delta":
        delta("text_delta", message.text);
        break;
      case "thinking_delta":
        delta("thinking_delta", message.text);
        break;
      case "tool_start":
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
      case "tool_update": {
        const tool = messages.find((m) => m.id === message.toolCallId);
        if (tool) tool.output = message.text;
        notify();
        break;
      }
      case "tool_end": {
        const tool = messages.find((m) => m.id === message.toolCallId);
        if (tool) tool.done = true;
        notify();
        break;
      }
      case "diff_proposed": {
        const entry = messages.find((m) => m.id === message.toolCallId) || null;
        append({
          role: "diff",
          toolCallId: message.toolCallId,
          files: message.files || [],
          text: entry ? entry.title : "Proposed change",
        });
        break;
      }
      case "awaiting_approval": {
        const tool = messages.find((m) => m.id === message.toolCallId);
        if (message.resolved) {
          if (tool) tool.approval = null;
        } else if (tool) {
          tool.approval = { toolCallId: message.toolCallId, kind: message.kind || "command", command: message.command };
        }
        notify();
        break;
      }
      case "model_set":
        append({ role: "note", text: `Model: ${message.model}` });
        break;
      case "undo_done":
        append({ role: "note", text: message.files?.length ? `Reverted ${message.files.length} file(s)` : "Nothing to undo" });
        break;
      case "session_started":
        append({ role: "note", text: "New session" });
        break;
      case "turn_end":
        running = false;
        pending.clear();
        turnText = "";
        notify();
        break;
      case "error":
        append({ role: "error", text: message.message });
        break;
      default:
        break;
    }
  }

  function receive(text) {
    buffer += text;
    const { lines, rest } = drainLines(buffer);
    buffer = rest;
    for (const item of lines) line(item);
  }

  async function start(model) {
    if (started) return true;
    generation = Date.now();
    // The sidecar writes session_started while createSession runs, which is
    // before agent_start returns, so the listeners are attached first or that
    // line and any early output are lost.
    const off = await listen("vekt-agent", (event) => {
      if (event.payload?.generation === generation) receive(event.payload.text);
    });
    const exit = await listen("vekt-agent-exit", (event) => {
      if (event.payload?.generation !== generation) return;
      running = false;
      append({ role: "error", text: `Codemonkey stopped: ${event.payload.reason}` });
    });
    pending.clear();
    pending.set("listeners", [off, exit]);
    const ok = await invoke("agent_start", { generation, model, workspace }).catch((error) => {
      append({ role: "error", text: String(error?.message || error) });
      return false;
    });
    if (!ok) {
      off?.();
      exit?.();
      pending.clear();
      return false;
    }
    started = true;
    return true;
  }

  async function prompt(text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    // Silence here is what makes a stuck panel look dead, so a send during a
    // live turn says why it was ignored instead of returning quietly.
    if (running) {
      append({ role: "note", text: "Codemonkey is still answering the last message" });
      notify();
      return;
    }
    append({ role: "user", text: clean });
    running = true;
    notify();
    // A rejected write must not leave the panel waiting for a turn that was
    // never sent: reset the state so the user can send again.
    if (!(await send({ type: "prompt", text: clean }))) {
      running = false;
      notify();
    }
  }

  async function abort() {
    if (!running) return;
    running = false;
    await send({ type: "abort" });
    append({ role: "note", text: "Stopped" });
    notify();
  }

  const approve = (toolCallId, decision) => send({ type: "approve", toolCallId, decision });
  const acceptHunks = (toolCallId) => send({ type: "accept_hunks", toolCallId });
  const rejectHunks = (toolCallId) => send({ type: "reject_hunks", toolCallId });
  const undo = () => send({ type: "undo" });
  const setModel = (model) => send({ type: "set_model", model });
  const newSession = async () => {
    messages.length = 0;
    notify();
    await send({ type: "new_session" });
  };

  async function stop() {
    started = false;
    running = false;
    for (const listener of pending.get("listeners") || []) listener?.();
    pending.clear();
    await invoke("agent_stop").catch(() => {});
  }

  return {
    start,
    stop,
    prompt,
    abort,
    approve,
    acceptHunks,
    rejectHunks,
    undo,
    setModel,
    newSession,
    receive,
    messages,
    isRunning: () => running,
  };
}


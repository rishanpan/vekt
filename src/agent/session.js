// One conversation with the model, with workspace mutations behind approval.
import { AuthStorage, ModelRegistry, SessionManager, createAgentSession } from "@mariozechner/pi-coding-agent";
import { createJournal } from "./journal.js";
import { createApprovals } from "./approvals.js";
import { fileTools, readOnlyTools, shellTool } from "./tools.js";

const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const TEMPLATE_MODEL = "deepseek/deepseek-v4-flash";

function resolveModel(registry, id) {
  const wanted = String(id || DEFAULT_MODEL).trim().replace(/^openrouter\//, "");
  const models = registry.getAll().filter((m) =>
    m.provider === "openrouter" && !(m.cost?.input < 0));
  const known = models.find((m) => m.id === wanted);
  if (known) return known;
  if (!/^[\w.-]+\/[\w./:-]+$/.test(wanted))
    throw new Error("Unknown OpenRouter model: " + wanted);
  const template = models.find((m) => m.id === TEMPLATE_MODEL);
  if (!template) throw new Error("The OpenRouter model template is missing from Codemonkey.");
  return { ...template, id: wanted, name: wanted };
}

function friendlyError(error) {
  const value = error?.message || error?.errorMessage || error?.error || error;
  const text = typeof value === "string" ? value : value?.message || "Codemonkey could not finish that turn.";
  if (/no api key/i.test(text)) return "Add an OpenRouter key in Settings > AI before using Codemonkey.";
  if (/\b402\b|insufficient credit/i.test(text)) return "The OpenRouter account has no credit left.";
  if (/\b401\b|\b403\b|invalid api key|unauthor/i.test(text))
    return "OpenRouter rejected the key. Save a valid key in Settings > AI.";
  return text;
}

export async function createSession({ root, key, model, emit, trace = () => {} }) {
  const journal = createJournal();
  const approvals = createApprovals({
    onSettled: (toolCallId) => emit({ type: "awaiting_approval", toolCallId, resolved: true }),
  });
  const auth = AuthStorage.inMemory();
  const apiKey = String(key || "").trim();
  if (apiKey) auth.setRuntimeApiKey("openrouter", apiKey);
  const registry = ModelRegistry.inMemory(auth);
  const state = {
    model: model || DEFAULT_MODEL,
    session: null,
    running: false,
    cancelled: false,
    failure: null,
    output: false,
  };

  function reportFailure(error) {
    if (state.cancelled || state.failure) return;
    state.failure = new Error(friendlyError(error));
    emit({ type: "error", message: state.failure.message });
  }

  async function review({ toolCallId, path, before, after, tool }) {
    if (state.cancelled || !state.running) return "deny";
    await journal.remember(path);
    if (state.cancelled || !state.running) return "deny";
    const decision = approvals.ask(toolCallId);
    emit({ type: "diff_proposed", toolCallId, path, before: before ?? "", after, tool });
    emit({ type: "awaiting_approval", toolCallId, path, tool, kind: "diff" });
    return decision;
  }

  function onEvent(event) {
    if (state.cancelled || !state.running) return;
    if (event.type === "message_update") {
      const inner = event.assistantMessageEvent;
      if (inner?.type === "text_delta" || inner?.type === "thinking_delta") {
        if (inner.type === "text_delta" && inner.delta) state.output = true;
        emit({ type: inner.type, text: inner.delta });
      } else if (inner?.type === "error") reportFailure(inner.error);
      return;
    }
    if (event.type === "tool_execution_start") {
      state.output = true;
      emit({ type: "tool_start", toolCallId: event.toolCallId, tool: event.toolName, args: event.args });
    } else if (event.type === "tool_execution_update") {
      emit({ type: "tool_update", toolCallId: event.toolCallId, text: String(event.partialResult ?? "") });
    } else if (event.type === "tool_execution_end") {
      emit({ type: "tool_end", toolCallId: event.toolCallId, tool: event.toolName, isError: !!event.isError });
    } else if (event.type === "message_end" && event.message?.stopReason === "error") {
      reportFailure(event.message.errorMessage || "OpenRouter returned an error.");
    }
  }

  function checkModel(session, resolved) {
    const actual = session.model;
    if (actual && (actual.id !== resolved.id || actual.provider !== resolved.provider))
      throw new Error("Codemonkey selected a different model than requested: " + actual.id);
  }

  async function open() {
    const resolved = resolveModel(registry, state.model);
    trace("opening session: " + resolved.provider + "/" + resolved.id);
    const tools = [
      ...readOnlyTools(root),
      ...fileTools(root, review),
      shellTool(root, { approvals, emit }),
    ];
    const created = await createAgentSession({
      cwd: root,
      model: resolved,
      authStorage: auth,
      modelRegistry: registry,
      sessionManager: SessionManager.inMemory(),
      noTools: "all",
      customTools: tools,
    });
    try {
      checkModel(created.session, resolved);
      if (state.cancelled) {
        created.session.dispose();
        return;
      }
      created.session.subscribe(onEvent);
      state.session = created.session;
      state.model = resolved.id;
      trace("session opened");
    } catch (error) {
      created.session.dispose();
      throw error;
    }
  }

  async function prompt(text) {
    const clean = String(text || "").trim();
    if (!clean) throw new Error("Enter a message first.");
    if (state.running) throw new Error("Codemonkey is still working on the last message.");
    state.running = true;
    state.cancelled = false;
    state.failure = null;
    state.output = false;
    approvals.reset();
    try {
      if (!apiKey) throw new Error("No API key found for openrouter.");
      if (!state.session) await open();
      if (state.cancelled) return;
      trace("prompt entered");
      await state.session.prompt(clean);
      trace("prompt settled");
      if (state.cancelled) return;
      if (state.failure) throw state.failure;
      if (!state.output) throw new Error("Codemonkey returned no text or tool activity.");
    } catch (error) {
      if (!state.cancelled) throw new Error(friendlyError(error));
    } finally {
      state.running = false;
      approvals.denyAll();
    }
  }

  async function abort() {
    state.cancelled = true;
    approvals.denyAll();
    await state.session?.abort();
  }

  async function approve(toolCallId, decision) {
    if (!approvals.answer(toolCallId, decision))
      emit({ type: "error", message: "That approval is no longer waiting.", nonTerminal: true });
  }

  async function undo() {
    const files = await journal.restore();
    emit({ type: "undo_done", files: files.map((f) => f.path) });
  }

  async function setModel(id) {
    const next = resolveModel(registry, id);
    if (state.session) {
      await state.session.setModel(next);
      checkModel(state.session, next);
    }
    state.model = next.id;
    emit({ type: "model_set", model: state.model });
  }

  function dispose() {
    approvals.denyAll();
    state.cancelled = true;
    state.session?.dispose();
    state.session = null;
  }

  async function newSession() {
    dispose();
    state.running = false;
    journal.clear();
    emit({ type: "session_started", model: state.model });
  }

  await newSession();
  return {
    prompt, abort, approve,
    acceptHunks: (id) => approve(id, "allow"),
    rejectHunks: (id) => approve(id, "deny"),
    undo, setModel, newSession, dispose,
  };
}
